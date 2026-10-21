/* Bookstore Manager - Sign in and out, session restore, and the loaders that pull each table
   ---------------------------------------------------------------------------
   Part of the app, split out of one long file so each area is readable on its
   own. These are plain scripts, not modules: they all share one global scope
   and are loaded in numbered order by index.html, so a name declared here is
   visible to every file after it. That is why the order must not be changed -
   and why nothing here may be renamed without checking the others.
*/

/* ---------- Auth ---------- */
async function doLogin(){
  const email = document.getElementById('loginEmail').value.trim();
  const password = document.getElementById('loginPassword').value;
  const errBox = document.getElementById('login-error');
  errBox.textContent = '';
  if(!email || !password){ errBox.textContent = 'Enter email and password'; return; }
  if(!navigator.onLine){
    errBox.textContent = 'You need a connection to sign in. Once signed in, this device works offline.';
    return;
  }
  let data, error;
  try{ ({ data, error } = await sb.auth.signInWithPassword({ email, password })); }
  catch(e){ errBox.textContent = 'Could not reach the server. Check your connection.'; return; }
  if(error){ errBox.textContent = error.message; return; }

  /* The local copy (and its queue) belongs to whoever signed in last. That is
     normally the same person signing back in after an expired session — then
     everything is kept and the queue goes up. A DIFFERENT account must not
     inherit it: its rows are stamped with the other account's id. */
  let cached = null;
  try{ cached = await cacheGet('user'); }catch(e){}
  if(cached && cached.id && cached.id !== data.user.id){
    let pending = 0;
    try{ pending = await outboxCount(); }catch(e){}
    if(pending){
      const ok = await askConfirm({
        title: 'Switch account and lose unsynced work?',
        message: 'This device still holds <b>' + pending + ' unsynced change' + (pending===1?'':'s') + '</b> from '
                 + '<b>' + escapeHtml(cached.email || 'another account') + '</b>. Signing in as a different account erases them. '
                 + 'To keep them, cancel and sign in as ' + escapeHtml(cached.email || 'that account') + '.',
        confirmText: 'Erase and switch'
      });
      if(!ok){
        try{ await sb.auth.signOut(); }catch(e){}
        errBox.textContent = 'Sign in as ' + (cached.email || 'the previous account') + ' to send the ' + pending + ' saved change' + (pending===1?'':'s') + '.';
        return;
      }
    }
    await clearLocal();
    db = { books:[], sales:[], suppliers:[], purchases:[], customers:[], payments:[], returns:[], settings: Object.assign({}, DEFAULT_SETTINGS) };
    cart = [];
  }

  currentUser = data.user;
  await cachePut('user', { id: currentUser.id, email: currentUser.email });
  await afterLogin();
}

async function doLogout(){
  let pending = 0;
  try{ pending = await outboxCount(); }catch(e){}
  if(pending){
    const ok = await askConfirm({
      title: 'Sign out with unsynced work?',
      message: '<b>' + pending + ' change' + (pending===1?'':'s') + '</b> on this device have not reached the server yet. '
               + 'Signing out erases the local copy and loses them.',
      confirmText: 'Sign out anyway'
    });
    if(!ok) return;
  }
  try{ await sb.auth.signOut(); }catch(e){}
  await clearLocal();
  currentUser = null;
  db = { books:[], sales:[], suppliers:[], purchases:[], customers:[], payments:[], returns:[], settings: Object.assign({}, DEFAULT_SETTINGS) };
  document.getElementById('app-root').classList.remove('ready');
  document.getElementById('login-screen').classList.remove('hidden');
  document.getElementById('loginPassword').value = '';
}

async function afterLogin(){
  reauthShown = false;
  if(lastSyncError === 'auth') lastSyncError = '';
  document.getElementById('login-error').textContent = '';
  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('app-root').classList.add('ready');
  await loadLocal();          // show the cached copy straight away, connection or not
  init();
  renderAll();
  updateSyncBadge();
  syncNow();                  // catch up in the background
}

async function checkExistingSession(){
  let session = null;
  try{
    const { data } = await sb.auth.getSession();
    session = data && data.session;
  }catch(e){ /* offline: fall through to the cached user below */ }

  if(session){
    currentUser = session.user;
    try{ await cachePut('user', { id: currentUser.id, email: currentUser.email }); }catch(e){}
  } else {
    // No live session. If this device has signed in before and the token has
    // simply not been refreshable offline, keep working from the local copy.
    let cached = null;
    try{ cached = await cacheGet('user'); }catch(e){}
    if(cached && cached.id && !navigator.onLine) currentUser = { id: cached.id, email: cached.email };
  }
  if(currentUser) await afterLogin();
}

/* ---------- Data loaders (Supabase) ----------
   Each loader writes into `into` (the sync engine passes a fresh object and
   swaps it in only when it is safe; db is the default for any other caller). */

/* Supabase hands back at most 1000 rows per request (less if the project is
   set lower), and says nothing about the rest. A shop passes 1000 sales
   quickly, after which older bills — and the dues worked out from them —
   would silently disappear. So read page after page until one comes back
   empty. The id tiebreak keeps the paging stable when two rows share a date. */
async function fetchAllRows(table, orderCol, ascending){
  const PAGE = 1000;
  const out = [];
  for(let from = 0; ; ){
    const { data, error } = await sb.from(table).select('*')
      .order(orderCol, { ascending })
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1);
    if(error) throw error;
    if(!data || !data.length) break;
    out.push(...data);
    from += data.length;
  }
  return out;
}
async function refreshSettings(into = db){
  /* Deliberately not maybeSingle(): on a database left over from the old schema
     this table can hold more than one row per user, and maybeSingle() throws on
     that, which used to take the whole sync down with it. */
  let { data: rows, error } = await sb.from('settings').select('*').eq('user_id', currentUser.id).limit(1);
  if(error) throw error;
  let data = (rows && rows[0]) || null;
  if(!data){
    const res = await sb.from('settings').insert({ user_id: currentUser.id }).select();
    if(res.error) throw res.error;
    data = (res.data && res.data[0]) || null;
  }
  if(data){
    into.settings = {
      storeName: data.store_name || 'My Bookstore',
      phone: data.phone || '',
      address: data.address || '',
      footer: data.footer || 'Thank you for your purchase!',
      currency: data.currency || 'Rs.',
      receiptSize: data.receipt_size || 'thermal',
      logo: data.logo || '',
      /* The three below arrived with the credit feature. A database that has
         not had the migration run yet returns undefined for them, so they fall
         back to the defaults instead of turning into NaN. */
      creditDays:   data.default_credit_days != null ? Number(data.default_credit_days) : 14,
      reminderDays: data.reminder_lead_days  != null ? Number(data.reminder_lead_days)  : 3,
      returnDays:   data.return_window_days  != null ? Number(data.return_window_days)  : 30
    };
  }
}

async function refreshBooks(into = db){
  const data = await fetchAllRows('books', 'title', true);
  into.books = (data||[]).map(b=>({
    id: b.id, title: b.title, author: b.author, isbn: b.isbn, category: b.category,
    cost: Number(b.cost)||0, price: Number(b.price)||0, stock: b.stock||0,
    reorderLevel: b.reorder_level!=null ? b.reorder_level : 3
  }));
}

async function refreshSales(into = db){
  const data = await fetchAllRows('sales', 'sale_date', false);
  into.sales = (data||[]).map(s=>({
    id: s.id, receiptNo: s.receipt_no, date: s.sale_date, customer: s.customer, phone: s.phone,
    customerId: s.customer_id,
    items: s.items, subtotal: Number(s.subtotal), discType: s.disc_type, discInput: Number(s.disc_input),
    discPct: Number(s.disc_pct), discAmt: Number(s.disc_amt), taxPct: Number(s.tax_pct),
    taxAmt: Number(s.tax_amt), total: Number(s.total), payment: s.payment,
    dueDate: s.due_date || null
  }));
}

async function refreshSuppliers(into = db){
  const data = await fetchAllRows('suppliers', 'name', true);
  into.suppliers = (data||[]).map(s=>({ id:s.id, name:s.name, contact:s.contact, phone:s.phone, notes:s.notes }));
}

async function refreshPurchases(into = db){
  const { data, error } = await sb.from('purchases').select('*').order('purchase_date', {ascending:false}).limit(50);
  if(error) throw error;
  into.purchases = (data||[]).map(p=>({
    id:p.id, supplierId:p.supplier_id, bookId:p.book_id, bookTitle:p.book_title,
    qty:p.qty, costEach:Number(p.cost_each), date:p.purchase_date, notes:p.notes
  }));
}

async function refreshCustomers(into = db){
  const data = await fetchAllRows('customers', 'name', true);
  into.customers = (data||[]).map(c=>({
    id:c.id, name:c.name, phone:c.phone, email:c.email,
    creditDays: c.credit_days != null ? Number(c.credit_days) : null
  }));
}

async function refreshPayments(into = db){
  const data = await fetchAllRows('payments', 'paid_on', false);
  into.payments = (data||[]).map(p=>({
    id:p.id, customerId:p.customer_id, saleId:p.sale_id, amount:Number(p.amount)||0,
    date:p.paid_on, method:p.method||'', note:p.note||''
  }));
}

async function refreshReturns(into = db){
  const data = await fetchAllRows('returns', 'return_date', false);
  into.returns = (data||[]).map(r=>({
    id:r.id, saleId:r.sale_id, customerId:r.customer_id, date:r.return_date,
    items:r.items||[], amount:Number(r.amount)||0, refundMode:r.refund_mode||'ledger', note:r.note||''
  }));
}

