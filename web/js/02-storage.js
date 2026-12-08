/* Bookstore Manager - IndexedDB, the local snapshot, and app-shape <-> database-shape mappers
   ---------------------------------------------------------------------------
   Part of the app, split out of one long file so each area is readable on its
   own. These are plain scripts, not modules: they all share one global scope
   and are loaded in numbered order by index.html, so a name declared here is
   visible to every file after it. That is why the order must not be changed -
   and why nothing here may be renamed without checking the others.
*/

/* ============================================================================
   LOCAL-FIRST DATA LAYER
   ----------------------------------------------------------------------------
   Every read comes from memory, every write lands in memory + IndexedDB first
   and is queued in an outbox. The outbox is replayed against Supabase whenever
   a connection is available, so the till keeps selling with no internet at all.

   IndexedDB stores
     cache     the whole local copy ('db'), the signed-in user, sync bookkeeping
     outbox    changes waiting to go to the server, in the order they were made
     rejected  changes the server refused, kept so they can be retried or
               downloaded instead of silently disappearing
     backups   one automatic snapshot per day, the last 7 kept
   ========================================================================== */

const TABLES = ['books','sales','suppliers','purchases','customers','payments','returns'];

/* For a value placed inside an inline handler such as onclick="fn('…')".
   Two layers of escaping: first as a JavaScript string (backslash, quote,
   line breaks), then as an HTML attribute — so neither a " nor an entity like
   &#39; can break out of the attribute or the string. */
function attrStr(v){
  const js = String(v == null ? '' : v)
    .replace(/\\/g,'\\\\').replace(/'/g,"\\'")
    .replace(/\r/g,'\\r').replace(/\n/g,'\\n').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
  return js.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

function uid(){
  if(crypto.randomUUID) return crypto.randomUUID();
  // fallback for older webviews
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c=>{
    const r = Math.random()*16|0, v = c === 'x' ? r : (r&0x3|0x8);
    return v.toString(16);
  });
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = v => typeof v === 'string' && UUID_RE.test(v);

/* ---------- IndexedDB ---------- */
const IDB_NAME = 'bookstore-local', IDB_VER = 2;
let _idb = null;
function idbOpen(){
  if(_idb) return Promise.resolve(_idb);
  return new Promise((resolve, reject)=>{
    const req = indexedDB.open(IDB_NAME, IDB_VER);
    req.onupgradeneeded = ()=>{
      const d = req.result;
      if(!d.objectStoreNames.contains('cache'))    d.createObjectStore('cache');
      if(!d.objectStoreNames.contains('outbox'))   d.createObjectStore('outbox',   {keyPath:'seq', autoIncrement:true});
      if(!d.objectStoreNames.contains('rejected')) d.createObjectStore('rejected', {keyPath:'seq', autoIncrement:true});
      if(!d.objectStoreNames.contains('backups'))  d.createObjectStore('backups',  {keyPath:'key'});
    };
    req.onsuccess = ()=>{
      _idb = req.result;
      /* another tab opening a newer version must not be blocked by this one */
      _idb.onversionchange = ()=>{ try{ _idb.close(); }catch(e){} _idb = null; };
      resolve(_idb);
    };
    req.onerror   = ()=>reject(req.error);
    req.onblocked = ()=>console.warn('IndexedDB upgrade is waiting for another tab to close');
  });
}
function idbRun(store, mode, fn){
  return idbOpen().then(d=>new Promise((resolve, reject)=>{
    const tx = d.transaction(store, mode);
    let req;
    try{ req = fn(tx.objectStore(store)); }catch(e){ reject(e); return; }
    tx.oncomplete = ()=>resolve(req ? req.result : undefined);
    tx.onerror    = ()=>reject(tx.error);
    tx.onabort    = ()=>reject(tx.error || new Error('local save aborted'));
  }));
}
const cacheGet  = k     => idbRun('cache','readonly',  os=>os.get(k));
const cachePut  = (k,v) => idbRun('cache','readwrite', os=>os.put(v,k));
const cacheDel  = k     => idbRun('cache','readwrite', os=>os.delete(k));
const outboxAdd = op    => idbRun('outbox','readwrite',os=>os.add(op));
const outboxAll = ()    => idbRun('outbox','readonly', os=>os.getAll());
const outboxDel = seq   => idbRun('outbox','readwrite',os=>os.delete(seq));
const outboxCount = ()  => idbRun('outbox','readonly', os=>os.count());
const outboxClear = ()  => idbRun('outbox','readwrite',os=>os.clear());
const rejectedAdd   = op  => idbRun('rejected','readwrite',os=>os.add(op));
const rejectedAll   = ()  => idbRun('rejected','readonly', os=>os.getAll());
const rejectedDel   = seq => idbRun('rejected','readwrite',os=>os.delete(seq));
const rejectedCount = ()  => idbRun('rejected','readonly', os=>os.count());
const rejectedClear = ()  => idbRun('rejected','readwrite',os=>os.clear());
const backupPut = b   => idbRun('backups','readwrite',os=>os.put(b));
const backupAll = ()  => idbRun('backups','readonly', os=>os.getAll());
const backupDel = key => idbRun('backups','readwrite',os=>os.delete(key));

/* One change made of several rows — a sale with its payment and its stock
   moves, a return with its restocks — is written to the outbox AND to the
   local copy in a single IndexedDB transaction. Either all of it is saved or
   none of it is, so a crash or a full disk can never leave half a sale. */
function commitLocal(ops){
  return idbOpen().then(d=>new Promise((resolve, reject)=>{
    let tx;
    try{ tx = d.transaction(['outbox','cache'], 'readwrite'); }catch(e){ reject(e); return; }
    try{
      const out = tx.objectStore('outbox');
      ops.forEach(op => out.add(op));
      tx.objectStore('cache').put(db, 'db');      // structured clone — no JSON round trip
    }catch(e){ try{ tx.abort(); }catch(_){} reject(e); return; }
    tx.oncomplete = ()=>resolve();
    tx.onerror    = ()=>reject(tx.error);
    tx.onabort    = ()=>reject(tx.error || new Error('local save aborted'));
  }));
}

/* ---------- local snapshot ---------- */
const DEFAULT_SETTINGS = {
  storeName:'My Bookstore', phone:'', address:'',
  footer:'Thank you for your purchase!', currency:'Rs.', receiptSize:'thermal', logo:'',
  creditDays:14, reminderDays:3, returnDays:30
};

/* Anything shown on screen or printed has to be safe however it got into the
   database (another device, an import, a hand edit). The currency symbol is
   dropped into a lot of HTML, so it is kept to plain characters; the logo must
   be an actual image data URL. */
function cleanCurrency(v){
  const c = String(v == null ? '' : v).replace(/[<>"'&`\\]/g,'').trim().slice(0, 6);
  return c || 'Rs.';
}
function cleanLogo(v){
  const s = String(v || '');
  return /^data:image\/(png|jpe?g|gif|webp|bmp|svg\+xml);base64,[A-Za-z0-9+/=\s]+$/i.test(s) ? s : '';
}
function cleanSettings(s){
  const o = Object.assign({}, DEFAULT_SETTINGS, s || {});
  o.currency = cleanCurrency(o.currency);
  o.logo = cleanLogo(o.logo);
  o.receiptSize = o.receiptSize === 'a4' ? 'a4' : 'thermal';
  ['creditDays','reminderDays','returnDays'].forEach(k=>{
    const n = Number(o[k]); o[k] = isFinite(n) && n >= 0 ? Math.trunc(n) : DEFAULT_SETTINGS[k];
  });
  ['storeName','phone','address','footer'].forEach(k=>{ o[k] = o[k] == null ? '' : String(o[k]); });
  if(!o.storeName.trim()) o.storeName = DEFAULT_SETTINGS.storeName;
  return o;
}

/* Bumped whenever the data changes in any way (a local change, a pull, a
   restore). Anything that is expensive to work out — balances, dues — is
   cached against it and recalculated only when it moves. */
let dataVersion = 0;
function bumpData(){ dataVersion++; }

async function persistLocal(){
  try{ await cachePut('db', db); }
  catch(e){ console.warn('local save failed', e); }
}
async function loadLocal(){
  try{
    const saved = await cacheGet('db');
    if(!saved) return false;
    db = {
      books: saved.books || [], sales: saved.sales || [], suppliers: saved.suppliers || [],
      purchases: saved.purchases || [], customers: saved.customers || [],
      payments: saved.payments || [], returns: saved.returns || [],
      settings: cleanSettings(saved.settings)
    };
    currentReceiptSize = db.settings.receiptSize;
    bumpData();
    return true;
  }catch(e){ console.warn('local load failed', e); return false; }
}
/* Signing out wipes this device's copy of the data and its queues. The daily
   backups are kept (each is tagged with its account and only ever offered to
   that account), so a sign-out by mistake is not the end of the world. */
async function clearLocal(){
  try{ await cacheDel('db'); await cacheDel('user'); await cacheDel('syncMeta'); await outboxClear(); await rejectedClear(); }catch(e){}
}

/* ---------- row mappers (app shape -> database shape) ----------
   bookRow leaves stock OUT unless asked. Stock only ever changes on the server
   by adding or subtracting (see the 'stock' outbox op), so that two tills
   selling the same book can never overwrite each other's count. The full
   number is only sent when a book is first created or restored from a backup. */
const bookRow = (b, withStock) => {
  const row = {
    id:b.id, user_id:currentUser.id, title:b.title, author:b.author||'', isbn:b.isbn||'',
    category:b.category||'', cost:b.cost||0, price:b.price||0,
    reorder_level: b.reorderLevel!=null ? b.reorderLevel : 3
  };
  if(withStock) row.stock = Math.max(0, Math.trunc(Number(b.stock)||0));
  return row;
};
/* One stock movement: +n (restock, return, correction) or −n (a sale). The
   id makes it idempotent — the server applies each movement exactly once,
   even if the till resends it after a dropped connection. */
const stockOp = (bookId, delta, reason) => ({
  table:'books', type:'stock', row:{ id: uid(), bookId, delta: Math.trunc(delta), reason: reason || '' }
});
const supplierRow = s => ({
  id:s.id, user_id:currentUser.id, name:s.name, contact:s.contact||'', phone:s.phone||'', notes:s.notes||''
});
const customerRow = c => {
  const row = { id:c.id, user_id:currentUser.id, name:c.name, phone:c.phone||'', email:c.email||'' };
  if(creditSchemaOk) row.credit_days = c.creditDays!=null ? c.creditDays : null;
  return row;
};
const paymentRow = p => ({
  id:p.id, user_id:currentUser.id, customer_id:p.customerId, sale_id:p.saleId||null,
  amount:p.amount, paid_on:p.date, method:p.method||'', note:p.note||''
});
const returnRow = r => ({
  id:r.id, user_id:currentUser.id, sale_id:r.saleId, customer_id:r.customerId||null,
  return_date:r.date, items:r.items, amount:r.amount, refund_mode:r.refundMode||'ledger', note:r.note||''
});
const purchaseRow = p => ({
  id:p.id, user_id:currentUser.id, supplier_id:p.supplierId||null, book_id:p.bookId||null,
  book_title:p.bookTitle||'', qty:p.qty, cost_each:p.costEach, purchase_date:p.date, notes:p.notes||''
});
const saleRowFor = s => Object.assign(creditSchemaOk ? { due_date:s.dueDate || null } : {}, {
  id:s.id, user_id:currentUser.id, receipt_no:String(s.receiptNo), sale_date:s.date,
  customer:s.customer, phone:s.phone||'', customer_id:s.customerId||null, items:s.items,
  subtotal:s.subtotal, disc_type:s.discType, disc_input:s.discInput, disc_pct:s.discPct,
  disc_amt:s.discAmt, tax_pct:s.taxPct, tax_amt:s.taxAmt, total:s.total, payment:s.payment
});
/* The logo is a few hundred KB, so it is only sent when it actually changed
   (upload, removal, reset, restore) — not with every settings save. */
const settingsRow = (withLogo) => {
  const row = {
    user_id:currentUser.id, store_name:db.settings.storeName, phone:db.settings.phone,
    address:db.settings.address, footer:db.settings.footer, currency:db.settings.currency,
    receipt_size:db.settings.receiptSize
  };
  if(withLogo) row.logo = db.settings.logo || '';
  /* Only send the credit columns to a database that actually has them —
     otherwise every settings save would be refused on an un-migrated project. */
  if(creditSchemaOk){
    row.default_credit_days = db.settings.creditDays;
    row.reminder_lead_days  = db.settings.reminderDays;
    row.return_window_days  = db.settings.returnDays;
  }
  return row;
};

/* ---------- row mappers (database shape -> app shape) ---------- */
const num = (v, d=0) => { const n = Number(v); return isFinite(n) ? n : d; };
const bookFromRow = b => ({
  id: b.id, title: b.title == null ? '' : String(b.title), author: b.author == null ? '' : String(b.author),
  isbn: b.isbn == null ? '' : String(b.isbn), category: b.category == null ? '' : String(b.category),
  cost: num(b.cost), price: num(b.price), stock: Math.trunc(num(b.stock)),
  reorderLevel: b.reorder_level!=null ? Math.trunc(num(b.reorder_level, 3)) : 3
});
const saleFromRow = s => ({
  id: s.id, receiptNo: s.receipt_no, date: s.sale_date, customer: s.customer, phone: s.phone,
  customerId: s.customer_id,
  items: Array.isArray(s.items) ? s.items : [], subtotal: num(s.subtotal), discType: s.disc_type, discInput: num(s.disc_input),
  discPct: num(s.disc_pct), discAmt: num(s.disc_amt), taxPct: num(s.tax_pct),
  taxAmt: num(s.tax_amt), total: num(s.total), payment: s.payment,
  dueDate: s.due_date || null
});
const supplierFromRow = s => ({ id:s.id, name:s.name, contact:s.contact, phone:s.phone, notes:s.notes });
const purchaseFromRow = p => ({
  id:p.id, supplierId:p.supplier_id, bookId:p.book_id, bookTitle:p.book_title,
  qty:Math.trunc(num(p.qty)), costEach:num(p.cost_each), date:p.purchase_date, notes:p.notes
});
const customerFromRow = c => ({
  id:c.id, name:c.name == null ? '' : String(c.name), phone:c.phone, email:c.email,
  creditDays: c.credit_days != null ? num(c.credit_days, null) : null
});
const paymentFromRow = p => ({
  id:p.id, customerId:p.customer_id, saleId:p.sale_id, amount:num(p.amount),
  date:p.paid_on, method:p.method||'', note:p.note||''
});
const returnFromRow = r => ({
  id:r.id, saleId:r.sale_id, customerId:r.customer_id, date:r.return_date,
  items:Array.isArray(r.items) ? r.items : [], amount:num(r.amount), refundMode:r.refund_mode||'ledger', note:r.note||''
});
const settingsFromRow = d => cleanSettings({
  storeName: d.store_name || 'My Bookstore',
  phone: d.phone || '',
  address: d.address || '',
  footer: d.footer == null ? 'Thank you for your purchase!' : d.footer,
  currency: d.currency || 'Rs.',
  receiptSize: d.receipt_size || 'thermal',
  logo: d.logo || '',
  /* The three below arrived with the credit feature. A database that has
     not had the migration run yet returns undefined for them, so they fall
     back to the defaults instead of turning into NaN. */
  creditDays:   d.default_credit_days != null ? Number(d.default_credit_days) : 14,
  reminderDays: d.reminder_lead_days  != null ? Number(d.reminder_lead_days)  : 3,
  returnDays:   d.return_window_days  != null ? Number(d.return_window_days)  : 30
});
