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
/* Bumped synchronously by every local change. The sync engine compares it
   before and after a pull: if anything changed locally while the pull was in
   flight, the pulled copy is stale and is thrown away instead of overwriting
   the change (which used to make a fresh sale vanish and let its receipt
   number be handed out twice). */
let mutationEpoch = 0;

async function mutate(table, type, row){
  mutationEpoch++;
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

/* Returns true when the queue is empty (everything sent, or rejected for a
   data reason and reported), false when sending has to wait. */
async function pushOutbox(){
  const ops = await outboxAll();
  const dropped = [];
  for(const op of ops){
    let error = null, status = 0;
    try{
      let res;
      if(op.type === 'delete'){
        res = await sb.from(op.table).delete().eq('id', op.row.id);
      } else if(op.type === 'deleteAll'){
        res = await sb.from(op.table).delete().eq('user_id', currentUser.id);
      } else {
        res = await sb.from(op.table).upsert(op.row);
      }
      error = res && res.error; status = res && res.status;
    }catch(e){ error = e; }

    if(error){
      if(looksOffline(error)){ lastSyncError = 'offline'; return false; }
      // Expired / missing sign-in: keep this op and everything after it.
      if(looksLikeAuth(error, status)){ lastSyncError = 'auth'; return false; }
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

/* Pulls everything into `into` (a fresh object), never straight into db, so a
   half-finished pull can never leave the screen showing a mix of old and new. */
async function pullAll(into){
  await refreshSettings(into);
  await refreshBooks(into);
  await refreshSales(into);
  await refreshSuppliers(into);
  await refreshPurchases(into);
  await refreshCustomers(into);
  try{
    await refreshPayments(into);
    await refreshReturns(into);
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
}

async function syncNow(manual){
  if(syncing || !currentUser) return;
  if(!navigator.onLine){ updateSyncBadge(); if(manual) toast('No connection — your changes are saved here and will sync later'); return; }
  syncing = true; updateSyncBadge();
  let pushed = false;
  try{
    const session = await ensureSession();
    if(session === 'offline'){ lastSyncError = 'offline'; }
    else if(session === 'auth'){ syncing = false; await needSignIn(); return; }
    else {
      const epoch = mutationEpoch;
      pushed = await pushOutbox();
      if(!pushed && lastSyncError === 'auth'){ syncing = false; await needSignIn(); return; }
      if(pushed){
        const fresh = {};
        await pullAll(fresh);
        const pending = await outboxCount();
        // Checked and applied in one synchronous step: nothing can slip in between.
        if(pending === 0 && mutationEpoch === epoch){
          Object.assign(db, fresh);
          await cachePut('lastSync', Date.now());
        } else {
          scheduleSync(1500);   // something changed meanwhile — push it, then pull again
        }
      }
    }
    await persistLocal();
    renderAll();
  }catch(e){
    if(looksLikeAuth(e)){ syncing = false; await needSignIn(); return; }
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
  } else if(lastSyncError && lastSyncError !== 'offline'){
    el.classList.add('is-error'); el.textContent = 'Sync problem';
  } else {
    el.classList.add('is-synced'); el.textContent = 'Synced';
  }
  el.title = lastSyncError === 'auth'
    ? 'Your sign-in has expired. Sign in again to send what is saved on this device.'
    : pending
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

