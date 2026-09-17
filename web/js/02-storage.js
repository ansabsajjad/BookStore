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
   ========================================================================== */

const TABLES = ['books','sales','suppliers','purchases','customers','payments','returns'];

function attrStr(v){ return String(v).replace(/\\/g,'\\\\').replace(/'/g,"\\'"); }

function uid(){
  if(crypto.randomUUID) return crypto.randomUUID();
  // fallback for older webviews
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c=>{
    const r = Math.random()*16|0, v = c === 'x' ? r : (r&0x3|0x8);
    return v.toString(16);
  });
}

/* ---------- IndexedDB ---------- */
const IDB_NAME = 'bookstore-local', IDB_VER = 1;
let _idb = null;
function idbOpen(){
  if(_idb) return Promise.resolve(_idb);
  return new Promise((resolve, reject)=>{
    const req = indexedDB.open(IDB_NAME, IDB_VER);
    req.onupgradeneeded = ()=>{
      const d = req.result;
      if(!d.objectStoreNames.contains('cache'))  d.createObjectStore('cache');
      if(!d.objectStoreNames.contains('outbox')) d.createObjectStore('outbox', {keyPath:'seq', autoIncrement:true});
    };
    req.onsuccess = ()=>{ _idb = req.result; resolve(_idb); };
    req.onerror   = ()=>reject(req.error);
  });
}
function idbRun(store, mode, fn){
  return idbOpen().then(d=>new Promise((resolve, reject)=>{
    const tx = d.transaction(store, mode);
    let req;
    try{ req = fn(tx.objectStore(store)); }catch(e){ reject(e); return; }
    tx.oncomplete = ()=>resolve(req ? req.result : undefined);
    tx.onerror    = ()=>reject(tx.error);
    tx.onabort    = ()=>reject(tx.error);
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

/* ---------- local snapshot ---------- */
const DEFAULT_SETTINGS = {
  storeName:'My Bookstore', phone:'', address:'',
  footer:'Thank you for your purchase!', currency:'Rs.', receiptSize:'thermal', logo:'',
  creditDays:14, reminderDays:3, returnDays:30
};

async function persistLocal(){
  try{ await cachePut('db', JSON.parse(JSON.stringify(db))); }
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
      settings: Object.assign({}, DEFAULT_SETTINGS, saved.settings || {})
    };
    currentReceiptSize = db.settings.receiptSize;
    return true;
  }catch(e){ console.warn('local load failed', e); return false; }
}
async function clearLocal(){
  try{ await cacheDel('db'); await cacheDel('user'); await outboxClear(); }catch(e){}
}

/* ---------- row mappers (app shape -> database shape) ---------- */
const bookRow = b => ({
  id:b.id, user_id:currentUser.id, title:b.title, author:b.author||'', isbn:b.isbn||'',
  category:b.category||'', cost:b.cost||0, price:b.price||0, stock:b.stock||0,
  reorder_level: b.reorderLevel!=null ? b.reorderLevel : 3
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
const settingsRow = () => {
  const row = {
    user_id:currentUser.id, store_name:db.settings.storeName, phone:db.settings.phone,
    address:db.settings.address, footer:db.settings.footer, currency:db.settings.currency,
    receipt_size:db.settings.receiptSize, logo:db.settings.logo
  };
  /* Only send the credit columns to a database that actually has them —
     otherwise every settings save would be refused on an un-migrated project. */
  if(creditSchemaOk){
    row.default_credit_days = db.settings.creditDays;
    row.reminder_lead_days  = db.settings.reminderDays;
    row.return_window_days  = db.settings.returnDays;
  }
  return row;
};

