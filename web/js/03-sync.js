/* Bookstore Manager - The outbox, the sync engine, the status pill, and the in-memory db itself
   ---------------------------------------------------------------------------
   Part of the app, split out of one long file so each area is readable on its
   own. These are plain scripts, not modules: they all share one global scope
   and are loaded in numbered order by index.html, so a name declared here is
   visible to every file after it. That is why the order must not be changed -
   and why nothing here may be renamed without checking the others.
*/

/* ---------- the outbox ----------
   type 'upsert'    -> insert or update that one row
   type 'delete'    -> delete that one row by id
   type 'stock'     -> add or subtract from one book's stock (row: {id, bookId, delta, reason})
   type 'deleteAll' -> wipe the whole table for this user (only from older
                       versions of the app; erasing is now done online, directly) */

/* Bumped synchronously by every local change. The sync engine compares it
   before and after a pull: if anything changed locally while the pull was in
   flight, the pulled copy is stale and is thrown away instead of overwriting
   the change (which used to make a fresh sale vanish and let its receipt
   number be handed out twice). */
let mutationEpoch = 0;

/* Saves one or more changes that belong together (a sale, its payment and its
   stock moves) in a single local transaction, then queues them for the
   server. If the device cannot save — storage full, private window — the
   in-memory copy is put back to what was last saved, the user is told, and
   the error is thrown so the caller does not print a receipt for a sale
   that does not exist. */
async function mutateMany(ops){
  if(!ops || !ops.length) return;
  mutationEpoch++;
  bumpData();
  const at = Date.now();
  const rows = ops.map(o => ({ table:o.table, type:o.type, row:o.row, at }));
  try{
    await commitLocal(rows);
  }catch(e){
    console.error('local save failed', e);
    toast('Could not save on this device (' + ((e && e.message) || 'storage error') + '). Nothing was recorded — free up space or check the browser settings, then try again.', { ms: 9000, now: true });
    await loadLocal();
    renderAll();
    throw e;
  }
  updateSyncBadge();
  scheduleSync();
}
function mutate(table, type, row){ return mutateMany([{ table, type, row }]); }

/* ---------- sync ---------- */
let syncing = false, syncTimer = null, lastSyncError = '';
const FULL_PULL_EVERY = 10 * 60 * 1000;   // a full download catches deletions made on other devices
let syncMeta = { userId:null, wm:{}, lastFull:0 };

function scheduleSync(delay){
  clearTimeout(syncTimer);
  syncTimer = setTimeout(()=>syncNow(), delay == null ? 600 : delay);
}

function looksOffline(err){
  if(!navigator.onLine) return true;
  const m = String(err && (err.message || err) || '').toLowerCase();
  return m.includes('fetch') || m.includes('network') || m.includes('timeout')
      || m.includes('connection') || m.includes('load failed');
}

/* The server refused because of WHO is asking, not WHAT was sent: the sign-in
   has expired or is missing. The change itself is fine, so it must stay in the
   queue until the user signs in again — never be dropped. */
function looksLikeAuth(err, status){
  if(!err) return false;
  const st   = status || err.status || err.statusCode;
  const code = String(err.code || '');
  const m    = String(err.message || err).toLowerCase();
  return st === 401 || st === 403
      || code === 'PGRST301' || code === 'PGRST302' || code === '42501'
      || m.includes('jwt') || m.includes('row-level security') || m.includes('permission denied')
      || m.includes('not authenticated') || m.includes('invalid claim') || m.includes('refresh token');
}

/* Makes sure there is a live session before anything is sent or pulled.
   Without one, Row Level Security makes every read come back EMPTY (which a
   pull would then copy over the local data) and every delete silently match
   nothing. Returns 'ok', 'offline' or 'auth'. */
async function ensureSession(){
  try{
    const { data } = await sb.auth.getSession();
    if(data && data.session && data.session.user && currentUser && data.session.user.id === currentUser.id) return 'ok';
    if(data && data.session && data.session.user && currentUser && data.session.user.id !== currentUser.id) return 'auth';
  }catch(e){ if(looksOffline(e)) return 'offline'; }
  try{
    if(!sb.auth.refreshSession) return 'auth';
    const { data, error } = await sb.auth.refreshSession();
    if(error) return looksOffline(error) ? 'offline' : 'auth';
    if(data && data.session && data.session.user && currentUser && data.session.user.id === currentUser.id) return 'ok';
    return 'auth';
  }catch(e){ return looksOffline(e) ? 'offline' : 'auth'; }
}

/* Puts the sign-in screen up WITHOUT wiping anything: the local copy and the
   queue stay exactly as they are and go up once the same account signs in.
   Not done in the middle of a bill — the cashier finishes it first and the
   next sync tick asks again. */
let reauthShown = false;
async function needSignIn(){
  lastSyncError = 'auth';
  updateSyncBadge();
  if(reauthShown) return;
  if(typeof cart !== 'undefined' && cart.length){
    toast('Your sign-in has expired — finish this bill, then sign in again. Nothing is lost.');
    return;
  }
  reauthShown = true;
  let pending = 0;
  try{ pending = await outboxCount(); }catch(e){}
  const err = document.getElementById('login-error');
  if(err) err.textContent = 'Your sign-in has expired. Sign in again to continue'
    + (pending ? ' — ' + pending + ' change' + (pending===1?'':'s') + ' saved on this device will then be sent.' : '.');
  const email = document.getElementById('loginEmail');
  if(email && currentUser && currentUser.email && !email.value) email.value = currentUser.email;
  document.getElementById('app-root').classList.remove('ready');
  document.getElementById('login-screen').classList.remove('hidden');
}

/* ---------- sending one queued change ---------- */
/* null until we know; false once the server says adjust_stock() does not
   exist (the improvements migration has not been run yet). Checked again on
   every launch, so running the migration later just starts working. */
let stockRpcOk = null;
let stockRpcWarned = false;
function isMissingFunction(err){
  const c = String((err && err.code) || ''), m = String((err && err.message) || '').toLowerCase();
  return c === 'PGRST202' || c === '42883' || (m.includes('adjust_stock') && (m.includes('could not find') || m.includes('does not exist')));
}
async function sendStock(op){
  const r = op.row;
  if(stockRpcOk !== false){
    const res = await sb.rpc('adjust_stock', { p_move_id: r.id, p_book_id: r.bookId, p_delta: r.delta, p_reason: r.reason || null });
    if(!res.error){ stockRpcOk = true; return res; }
    if(!isMissingFunction(res.error)) return res;
    stockRpcOk = false;
    if(!stockRpcWarned){
      stockRpcWarned = true;
      console.warn('adjust_stock() not found — run supabase-improvements-migration.sql. Falling back to sending the whole stock count.');
    }
  }
  /* Fallback (old behaviour) until the migration is run: send this till's own
     count. Correct with one till; with several, the last to sync wins. */
  const b = db.books.find(x => x.id === r.bookId);
  if(!b) return { error:null };     // book deleted here since — nothing to send
  return sb.from('books').update({ stock: Math.max(0, Math.trunc(Number(b.stock)||0)) }).eq('id', r.bookId);
}
async function sendOp(op){
  if(op.type === 'delete')    return sb.from(op.table).delete().eq('id', op.row.id);
  if(op.type === 'deleteAll') return sb.from(op.table).delete().eq('user_id', currentUser.id);
  if(op.type === 'stock')     return sendStock(op);
  return sb.from(op.table).upsert(op.row);
}

/* A change refused because something it points at is missing on the server
   (code 23503). Usually fixable without the user:
     · the customer exists here but never reached the server (or another till
       deleted him) -> send the customer again, then the change;
     · the customer is gone for good -> keep the sale or return, drop only the
       link (the name stays printed on the bill);
     · the bill a payment was taken against is gone -> keep the payment as a
       payment on account.
   Returns the successful result, or null when it could not be repaired. */
async function repairAndRetry(op, error){
  if(String((error && error.code) || '') !== '23503' || op.type !== 'upsert') return null;
  const row = Object.assign({}, op.row);
  const retry = async () => { const r = await sb.from(op.table).upsert(row); return r && !r.error ? r : null; };
  if(row.customer_id){
    const c = db.customers.find(x => x.id === row.customer_id);
    if(c){
      const rc = await sb.from('customers').upsert(customerRow(c));
      if(rc && !rc.error){ const ok = await retry(); if(ok) return ok; }
    }
    if(op.table === 'sales' || op.table === 'returns'){
      row.customer_id = null;
      const ok = await retry();
      if(ok){
        const local = (op.table === 'sales' ? db.sales : db.returns).find(x => x.id === row.id);
        if(local){ local.customerId = null; bumpData(); }
        return ok;
      }
    }
  }
  if(op.table === 'payments' && row.sale_id){
    row.sale_id = null;
    const ok = await retry();
    if(ok){ const p = db.payments.find(x => x.id === row.id); if(p){ p.saleId = null; bumpData(); } return ok; }
  }
  if(op.table === 'purchases' && (row.book_id || row.supplier_id)){
    row.book_id = db.books.some(b => b.id === row.book_id) ? row.book_id : null;
    row.supplier_id = db.suppliers.some(s => s.id === row.supplier_id) ? row.supplier_id : null;
    const ok = await retry(); if(ok) return ok;
  }
  return null;
}

/* Returns true when the queue is empty (everything sent, or set aside as
   rejected and reported), false when sending has to wait. A change the
   server refuses for a data reason is never deleted: it is moved to the
   'rejected' store, where Settings › Sync can retry, download or discard it. */
async function pushOutbox(){
  const ops = await outboxAll();
  let rejected = 0, firstReason = '';
  for(const op of ops){
    let error = null, status = 0;
    try{
      const res = await sendOp(op);
      error = res && res.error; status = res && res.status;
    }catch(e){ error = e; }

    if(error){
      if(looksOffline(error)){ lastSyncError = 'offline'; return false; }
      // Expired / missing sign-in: keep this op and everything after it.
      if(looksLikeAuth(error, status)){ lastSyncError = 'auth'; return false; }
      let fixed = null;
      try{ fixed = await repairAndRetry(op, error); }catch(e){ if(looksOffline(e)){ lastSyncError = 'offline'; return false; } }
      if(!fixed){
        console.warn('sync: change refused', op.table, op.type, error.message || error);
        await rejectedAdd({ table:op.table, type:op.type, row:op.row, at:op.at, rejectedAt:Date.now(),
                            error: String(error.message || error), code: String(error.code || '') });
        rejected++;
        if(!firstReason) firstReason = op.table + ': ' + (error.message || 'refused');
      }
    }
    await outboxDel(op.seq);
    updateSyncBadge();
  }
  if(rejected){
    toast(rejected + ' change' + (rejected === 1 ? ' was' : 's were') + ' refused by the server (' + firstReason + '). '
          + 'They are kept in Settings › Sync, where you can retry or download them.', { ms: 9000, now: true });
    if(typeof renderRejected === 'function') renderRejected();
  }
  lastSyncError = '';
  return true;
}

/* False until we have seen the payments table answer. Until the credit
   migration has been run those tables do not exist, and the app has to keep
   selling normally rather than taking the whole sync down with it. */
let creditSchemaOk = true;
let creditSchemaWarned = false;

/* ---------- pulling ----------
   A FULL pull reads every table and replaces the local copy — that is the
   only way to notice rows deleted on another device, so it runs at sign-in,
   on "Sync now", and every 10 minutes. In between, a DELTA pull asks only for
   rows changed since the newest updated_at already seen (the server's clock,
   never this device's) and merges them in by id. Everything lands in `into`,
   a fresh object, and is only swapped into db when that is safe. */
const PULL_SPECS = [
  { key:'books',     table:'books',     order:'title',         asc:true,  map:r=>bookFromRow(r),     sort:(a,b)=>String(a.title).localeCompare(String(b.title)) },
  { key:'sales',     table:'sales',     order:'sale_date',     asc:false, map:r=>saleFromRow(r),     sort:(a,b)=>new Date(b.date) - new Date(a.date) },
  { key:'suppliers', table:'suppliers', order:'name',          asc:true,  map:r=>supplierFromRow(r), sort:(a,b)=>String(a.name).localeCompare(String(b.name)) },
  { key:'purchases', table:'purchases', order:'purchase_date', asc:false, map:r=>purchaseFromRow(r), sort:(a,b)=>new Date(b.date) - new Date(a.date) },
  { key:'customers', table:'customers', order:'name',          asc:true,  map:r=>customerFromRow(r), sort:(a,b)=>String(a.name).localeCompare(String(b.name)) },
  { key:'payments',  table:'payments',  order:'paid_on',       asc:false, map:r=>paymentFromRow(r),  sort:(a,b)=>new Date(b.date) - new Date(a.date), credit:true },
  { key:'returns',   table:'returns',   order:'return_date',   asc:false, map:r=>returnFromRow(r),   sort:(a,b)=>new Date(b.date) - new Date(a.date), credit:true }
];

async function pullTable(spec, into, full, wm){
  const since = full ? null : (wm[spec.table] || null);
  const rows = await fetchAllRows(spec.table, spec.order, spec.asc, since);
  let maxU = wm[spec.table] || null, maxT = maxU ? Date.parse(maxU) : -Infinity;
  rows.forEach(r => { const t = r.updated_at ? Date.parse(r.updated_at) : NaN; if(isFinite(t) && t > maxT){ maxT = t; maxU = r.updated_at; } });
  const mapped = rows.map(spec.map);
  if(!since){
    into[spec.key] = mapped;                       // server already sorted it
  } else if(mapped.length){
    const byId = new Map((db[spec.key] || []).map(x => [x.id, x]));
    mapped.forEach(x => byId.set(x.id, x));
    into[spec.key] = [...byId.values()].sort(spec.sort);
  }                                                // nothing new: keep db's array
  if(maxU) wm[spec.table] = maxU;
}

async function pullSettings(into, full, wm){
  /* Deliberately not maybeSingle(): on a database left over from the old schema
     this table can hold more than one row per user, and maybeSingle() throws on
     that, which used to take the whole sync down with it. A delta pull only
     asks for the row if it changed, so the logo is not downloaded every minute. */
  const delta = !full && wm.settings;
  let q = sb.from('settings').select('*').eq('user_id', currentUser.id);
  if(delta) q = q.gt('updated_at', wm.settings);
  let { data: rows, error } = await q.limit(1);
  if(error) throw error;
  let data = (rows && rows[0]) || null;
  if(!data && !delta){
    const res = await sb.from('settings').insert({ user_id: currentUser.id }).select();
    if(res.error) throw res.error;
    data = (res.data && res.data[0]) || null;
  }
  if(data){
    into.settings = settingsFromRow(data);
    if(data.updated_at) wm.settings = data.updated_at;
  }
}

async function pullAll(into, full){
  const wm = full ? {} : Object.assign({}, syncMeta.wm || {});
  await pullSettings(into, full, wm);
  for(const spec of PULL_SPECS.filter(s => !s.credit)) await pullTable(spec, into, full, wm);
  try{
    for(const spec of PULL_SPECS.filter(s => s.credit)) await pullTable(spec, into, full, wm);
    creditSchemaOk = true;
  }catch(e){
    if(looksOffline(e)) throw e;
    if(looksLikeAuth(e)) throw e;
    creditSchemaOk = false;
    console.warn('credit tables unavailable — run supabase-credit-migration.sql', e.message || e);
    if(!creditSchemaWarned){
      creditSchemaWarned = true;
      toast('Dues and returns need one more database step — run supabase-credit-migration.sql');
    }
  }
  return wm;
}

/* Returns true when this device and the server agree: everything sent and a
   fresh copy pulled in. */
async function syncNow(manual, opts){
  opts = opts || {};
  if(syncing || !currentUser) return false;
  if(!navigator.onLine){ updateSyncBadge(); if(manual) toast('No connection — your changes are saved here and will sync later'); return false; }
  syncing = true; updateSyncBadge();
  let pushed = false, committed = false;
  try{
    if(syncMeta.userId !== currentUser.id) syncMeta = { userId: currentUser.id, wm:{}, lastFull:0 };
    const full = !!(manual || opts.full || !syncMeta.lastFull || (Date.now() - syncMeta.lastFull) > FULL_PULL_EVERY);
    const session = await ensureSession();
    if(session === 'offline'){ lastSyncError = 'offline'; }
    else if(session === 'auth'){ syncing = false; await needSignIn(); return false; }
    else {
      const epoch = mutationEpoch;
      pushed = await pushOutbox();
      if(!pushed && lastSyncError === 'auth'){ syncing = false; await needSignIn(); return false; }
      if(pushed){
        const fresh = {};
        const wm = await pullAll(fresh, full);
        const pending = await outboxCount();
        // Checked and applied in one synchronous step: nothing can slip in between.
        if(pending === 0 && mutationEpoch === epoch){
          Object.assign(db, fresh);
          bumpData();
          syncMeta = { userId: currentUser.id, wm, lastFull: full ? Date.now() : syncMeta.lastFull };
          committed = true;
        } else {
          scheduleSync(1500);   // something changed meanwhile — push it, then pull again
        }
      }
    }
    if(committed){
      await persistLocal();
      try{ await cachePut('syncMeta', syncMeta); await cachePut('lastSync', Date.now()); }catch(e){}
      renderAll();
      if(typeof maybeSnapshot === 'function') maybeSnapshot();
    }
  }catch(e){
    if(looksLikeAuth(e)){ syncing = false; await needSignIn(); return false; }
    lastSyncError = looksOffline(e) ? 'offline' : (e.message || 'sync failed');
    if(manual && lastSyncError !== 'offline') toast('Sync problem: ' + lastSyncError, { ms: 7000 });
  }
  syncing = false;
  updateSyncBadge();
  if(manual && pushed && committed && lastSyncError === '') toast('Everything is synced');
  return committed;
}

/* Waits for any sync already running, then runs a full one. */
async function syncFully(){
  for(let i = 0; syncing && i < 300; i++) await new Promise(r => setTimeout(r, 100));
  return syncNow(false, { full:true });
}

async function loadSyncMeta(){
  try{
    const m = await cacheGet('syncMeta');
    if(m && currentUser && m.userId === currentUser.id) syncMeta = { userId:m.userId, wm:m.wm || {}, lastFull:m.lastFull || 0 };
    else syncMeta = { userId: currentUser ? currentUser.id : null, wm:{}, lastFull:0 };
  }catch(e){}
  syncMeta.lastFull = 0;   // first sync after opening the app is always a full one
}

/* ---------- status pill ---------- */
async function updateSyncBadge(){
  const el = document.getElementById('syncBadge');
  if(!el) return;
  let pending = 0, refused = 0;
  try{ pending = await outboxCount(); }catch(e){}
  try{ refused = await rejectedCount(); }catch(e){}
  el.classList.remove('is-synced','is-pending','is-offline','is-working','is-error');
  if(syncing){
    el.classList.add('is-working'); el.textContent = 'Syncing…';
  } else if(!navigator.onLine){
    el.classList.add('is-offline');
    el.textContent = pending ? 'Offline · ' + pending + ' waiting' : 'Offline';
  } else if(pending){
    el.classList.add('is-pending'); el.textContent = pending + ' waiting to sync';
  } else if(lastSyncError === 'auth'){
    el.classList.add('is-error'); el.textContent = 'Sign in needed';
  } else if(refused){
    el.classList.add('is-error'); el.textContent = refused + ' refused';
  } else if(lastSyncError && lastSyncError !== 'offline'){
    el.classList.add('is-error'); el.textContent = 'Sync problem';
  } else {
    el.classList.add('is-synced'); el.textContent = 'Synced';
  }
  el.title = lastSyncError === 'auth'
    ? 'Your sign-in has expired. Sign in again to send what is saved on this device.'
    : pending
    ? pending + ' change' + (pending === 1 ? '' : 's') + ' saved on this device, not yet sent to the server'
    : refused
      ? refused + ' change' + (refused === 1 ? ' was' : 's were') + ' refused by the server — see Settings › Sync'
      : (lastSyncError && lastSyncError !== 'offline')
        ? 'Last sync problem: ' + lastSyncError
        : 'Everything on this device is on the server';
  const s = document.getElementById('syncState');
  if(s) s.textContent = el.textContent;
}

function renderAll(){
  populateBillingBookList();
  renderInventory();
  renderBillSearch();
  renderCart();
  renderSuppliers();
  renderPurchases();
  renderCustomers();
  renderSales();
  renderDues();
  renderDashboard();
  loadSettingsForm();
  applyStoreHeader();
  refreshClears();
  if(typeof renderRejected === 'function') renderRejected();
  if(typeof renderBackups === 'function') renderBackups();
}

window.addEventListener('online',  ()=>{ updateSyncBadge(); scheduleSync(300); });
window.addEventListener('offline', ()=>updateSyncBadge());
/* Every minute while the window is in view; a hidden or minimised window does
   not sync (it catches up the moment it is looked at again). */
setInterval(()=>{ if(currentUser && navigator.onLine && !document.hidden) syncNow(); }, 60000);
document.addEventListener('visibilitychange', ()=>{
  if(!document.hidden && currentUser && navigator.onLine) scheduleSync(300);
});

/* ---------- Local cache (populated from Supabase) ---------- */
let db = {
  books: [],
  sales: [],
  suppliers: [],
  purchases: [],
  customers: [],
  payments: [],
  returns: [],
  settings: Object.assign({}, DEFAULT_SETTINGS)
};

let cart = []; // {bookId, title, price, qty}
let currentReceiptSize = db.settings.receiptSize;
