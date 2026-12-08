-- ============================================================================
--  Bookstore Manager — stock moves, data rules and indexes
--  Run this ONCE in the Supabase SQL editor, AFTER supabase-schema.sql and
--  supabase-credit-migration.sql.
--
--  Additive and safe on a live database: nothing is dropped, no existing row
--  is changed, and it can be run again without harm.
--
--  What it adds
--  ------------
--  1. Stock that several tills can share.
--     Until now every sale sent the book's whole stock number ("now 9"), so two
--     tills selling the same book offline both sent 9 and one sale was lost.
--     Now a sale sends "minus 1" and the server adds it up. Each movement has
--     its own id and is recorded in stock_moves, so a movement re-sent after a
--     dropped connection is applied exactly once. stock_moves is also a full
--     history of why every book's stock changed (sale, return, restock, edit).
--     The app keeps working before this is run — it just falls back to the old
--     whole-number behaviour until adjust_stock() exists.
--
--  2. Rules the database enforces itself: no negative prices, costs, stock,
--     totals or payments, quantities of at least 1, tax between 0 and 100%.
--     They are added NOT VALID, so they apply to everything written from now
--     on without failing on any odd row already in the table.
--
--  3. Indexes for the sync (rows changed since …) and for the links between
--     tables, so they stay fast as the history grows.
-- ============================================================================

-- ------------------------------------------------------------ 1. stock ------
create table if not exists stock_moves (
  id          uuid primary key,                       -- minted by the till, one per movement
  user_id     uuid not null default auth.uid(),
  book_id     uuid,
  delta       integer not null,                       -- +n came in, −n went out
  reason      text,                                   -- 'sale' | 'return' | 'restock' | 'adjust'
  created_at  timestamptz not null default now()
);
create index if not exists stock_moves_user_idx on stock_moves (user_id, created_at desc);
create index if not exists stock_moves_book_idx on stock_moves (book_id);

alter table stock_moves enable row level security;
drop policy if exists "own stock moves" on stock_moves;
create policy "own stock moves" on stock_moves for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Adds p_delta to one book's stock (never below 0) and returns the new stock.
-- Idempotent: the same p_move_id is only ever applied once.
create or replace function adjust_stock(p_move_id uuid, p_book_id uuid, p_delta integer, p_reason text default null)
returns integer
language plpgsql
security invoker            -- runs as the signed-in user, so Row Level Security still applies
set search_path = public
as $$
declare
  new_stock integer;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  insert into stock_moves (id, user_id, book_id, delta, reason)
  values (p_move_id, auth.uid(), p_book_id, p_delta, p_reason)
  on conflict (id) do nothing;

  if not found then          -- this movement was already applied earlier
    select stock into new_stock from books where id = p_book_id and user_id = auth.uid();
    return new_stock;
  end if;

  update books
     set stock = greatest(0, stock + p_delta)
   where id = p_book_id and user_id = auth.uid()
  returning stock into new_stock;

  return new_stock;          -- null if the book has been deleted meanwhile
end;
$$;

revoke all on function adjust_stock(uuid, uuid, integer, text) from public;
revoke all on function adjust_stock(uuid, uuid, integer, text) from anon;
grant execute on function adjust_stock(uuid, uuid, integer, text) to authenticated;

-- ------------------------------------------------------------ 2. rules ------
do $$
declare r record;
begin
  for r in
    select * from (values
      ('books',     'books_price_nonneg',      'price >= 0'),
      ('books',     'books_cost_nonneg',       'cost >= 0'),
      ('books',     'books_stock_nonneg',      'stock >= 0'),
      ('books',     'books_reorder_nonneg',    'reorder_level is null or reorder_level >= 0'),
      ('books',     'books_title_present',     'length(btrim(title)) > 0'),
      ('purchases', 'purchases_qty_positive',  'qty > 0'),
      ('purchases', 'purchases_cost_nonneg',   'cost_each >= 0'),
      ('sales',     'sales_amounts_nonneg',    'subtotal >= 0 and total >= 0 and disc_amt >= 0 and tax_amt >= 0'),
      ('sales',     'sales_tax_pct_range',     'tax_pct >= 0 and tax_pct <= 100'),
      ('sales',     'sales_items_array',       'jsonb_typeof(items) = ''array'''),
      ('payments',  'payments_amount_positive','amount > 0'),
      ('returns',   'returns_amount_nonneg',   'amount >= 0'),
      ('returns',   'returns_refund_mode',     'refund_mode in (''ledger'', ''cash'')'),
      ('customers', 'customers_credit_days',   'credit_days is null or credit_days >= 0'),
      ('customers', 'customers_name_present',  'length(btrim(name)) > 0')
    ) as t(tbl, name, expr)
  loop
    if to_regclass('public.' || r.tbl) is not null
       and not exists (select 1 from pg_constraint where conname = r.name) then
      execute format('alter table %I add constraint %I check (%s) not valid', r.tbl, r.name, r.expr);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------- 3. indexes ------
-- "rows changed since …" — used by the sync every minute
alter table books     add column if not exists updated_at timestamptz not null default now();
alter table sales     add column if not exists updated_at timestamptz not null default now();
alter table suppliers add column if not exists updated_at timestamptz not null default now();
alter table purchases add column if not exists updated_at timestamptz not null default now();
alter table customers add column if not exists updated_at timestamptz not null default now();
create index if not exists books_user_updated_idx     on books     (user_id, updated_at);
create index if not exists sales_user_updated_idx     on sales     (user_id, updated_at);
create index if not exists suppliers_user_updated_idx on suppliers (user_id, updated_at);
create index if not exists purchases_user_updated_idx on purchases (user_id, updated_at);
create index if not exists customers_user_updated_idx on customers (user_id, updated_at);
create index if not exists payments_user_updated_idx  on payments  (user_id, updated_at);
create index if not exists returns_user_updated_idx   on returns   (user_id, updated_at);

-- the links between tables (deleting a customer or a sale would otherwise scan whole tables)
create index if not exists sales_customer_idx      on sales     (customer_id);
create index if not exists purchases_book_idx      on purchases (book_id);
create index if not exists purchases_supplier_idx  on purchases (supplier_id);
create index if not exists payments_sale_idx       on payments  (sale_id);
create index if not exists returns_customer_idx    on returns   (customer_id);

-- ============================================================================
--  Check it worked — run on its own:
--
--    select proname from pg_proc where proname = 'adjust_stock';
--      must return one row. Nothing back means this file did not run.
-- ============================================================================
