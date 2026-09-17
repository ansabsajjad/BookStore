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
   type 'deleteAll' -> wipe the whole table for this user                      */
async function mutate(table, type, row){
  await outboxAdd({table, type, row, at: Date.now()});
  await persistLocal();
  updateSyncBadge();
  scheduleSync();
}

/* ---------- sync ---------- */
let syncing = false, syncTimer = null, lastSyncError = '';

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

async function pushOutbox(){
  const ops = await outboxAll();
  const dropped = [];
  for(const op of ops){
    let error = null;
    try{
      if(op.type === 'delete'){
        ({ error } = await sb.from(op.table).delete().eq('id', op.row.id));
      } else if(op.type === 'deleteAll'){
        ({ error } = await sb.from(op.table).delete().eq('user_id', currentUser.id));
      } else {
        ({ error } = await sb.from(op.table).upsert(op.row));
      }
    }catch(e){ error = e; }

    if(error){
      if(looksOffline(error)){ lastSyncError = 'offline'; return false; }
      // A data-level rejection would jam the queue forever, so the op is dropped
      // — but never quietly: the change is gone and the user has to know.
      console.warn('sync: dropped op', op.table, op.type, error.message || error);
      dropped.push(op.table + ': ' + (error.message || 'rejected'));
    }
    await outboxDel(op.seq);
    updateSyncBadge();
  }
  if(dropped.length){
    lastSyncError = dropped[0];
    toast('The server rejected a change — ' + dropped[0]);
    return true;
  }
  lastSyncError = '';
  return true;
}

/* False until we have seen the payments table answer. Until the credit
   migration has been run those tables do not exist, and the app has to keep
   selling normally rather than taking the whole sync down with it. */
let creditSchemaOk = true;
let creditSchemaWarned = false;

async function pullAll(){
  await refreshSettings();
  await refreshBooks();
  await refreshSales();
  await refreshSuppliers();
  await refreshPurchases();
  await refreshCustomers();
  try{
    await refreshPayments();
    await refreshReturns();
    creditSchemaOk = true;
  }catch(e){
    if(looksOffline(e)) throw e;
    creditSchemaOk = false;
    console.warn('credit tables unavailable — run supabase-credit-migration.sql', e.message || e);
    if(!creditSchemaWarned){
      creditSchemaWarned = true;
      toast('Dues and returns need one more database step — run supabase-credit-migration.sql');
    }
  }
}

async function syncNow(manual){
  if(syncing || !currentUser) return;
  if(!navigator.onLine){ updateSyncBadge(); if(manual) toast('No connection — your changes are saved here and will sync later'); return; }
  syncing = true; updateSyncBadge();
  let pushed = false;
  try{
    pushed = await pushOutbox();
    if(pushed){ await pullAll(); await cachePut('lastSync', Date.now()); }
    await persistLocal();
    renderAll();
  }catch(e){
    lastSyncError = looksOffline(e) ? 'offline' : (e.message || 'sync failed');
    if(manual && lastSyncError !== 'offline') toast('Sync problem: ' + lastSyncError);
  }
  syncing = false;
  updateSyncBadge();
  if(manual && pushed && lastSyncError === '') toast('Everything is synced');
}

/* ---------- status pill ---------- */
async function updateSyncBadge(){
  const el = document.getElementById('syncBadge');
  if(!el) return;
  let pending = 0;
  try{ pending = await outboxCount(); }catch(e){}
  el.classList.remove('is-synced','is-pending','is-offline','is-working');
  if(syncing){
    el.classList.add('is-working'); el.textContent = 'Syncing…';
  } else if(!navigator.onLine){
    el.classList.add('is-offline');
    el.textContent = pending ? 'Offline · ' + pending + ' waiting' : 'Offline';
  } else if(pending){
    el.classList.add('is-pending'); el.textContent = pending + ' waiting to sync';
  } else if(lastSyncError && lastSyncError !== 'offline'){
    el.classList.add('is-error'); el.textContent = 'Sync problem';
  } else {
    el.classList.add('is-synced'); el.textContent = 'Synced';
  }
  el.title = pending
    ? pending + ' change' + (pending === 1 ? '' : 's') + ' saved on this device, not yet sent to the server'
    : (lastSyncError && lastSyncError !== 'offline')
      ? 'The server refused the last change: ' + lastSyncError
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
}

window.addEventListener('online',  ()=>{ updateSyncBadge(); scheduleSync(300); });
window.addEventListener('offline', ()=>updateSyncBadge());
setInterval(()=>{ if(currentUser && navigator.onLine) syncNow(); }, 60000);

/* ---------- Local cache (populated from Supabase) ---------- */
let db = {
  books: [],
  sales: [],
  suppliers: [],
  purchases: [],
  customers: [],
  payments: [],
  returns: [],
  settings: {
    storeName: 'My Bookstore',
    phone: '',
    address: '',
    footer: 'Thank you for your purchase!',
    currency: 'Rs.',
    receiptSize: 'thermal',
    logo: '',
    creditDays: 14,
    reminderDays: 3,
    returnDays: 30
  }
};

let cart = []; // {bookId, title, price, qty}
let currentReceiptSize = db.settings.receiptSize;

