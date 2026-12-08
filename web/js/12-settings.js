/* Bookstore Manager - Settings, backup, selective erase, and the confirm dialog
   ---------------------------------------------------------------------------
   Part of the app, split out of one long file so each area is readable on its
   own. These are plain scripts, not modules: they all share one global scope
   and are loaded in numbered order by index.html, so a name declared here is
   visible to every file after it. That is why the order must not be changed -
   and why nothing here may be renamed without checking the others.
*/

/* ---------- Settings ---------- */
/* True while the Settings form holds edits the user has not saved. A pull that
   lands mid-typing must not repaint the fields underneath them. */
let settingsDirty = false;

function loadSettingsForm(force){
  if(settingsDirty && !force) return;
  return loadSettingsFormNow();
}

function loadSettingsFormNow(){
  document.getElementById('setStoreName').value = db.settings.storeName;
  document.getElementById('setPhone').value = db.settings.phone;
  document.getElementById('setAddress').value = db.settings.address;
  document.getElementById('setFooter').value = db.settings.footer;
  document.getElementById('setCurrency').value = db.settings.currency;
  document.getElementById('setReceiptSize').value = db.settings.receiptSize;
  document.getElementById('setCreditDays').value = db.settings.creditDays;
  document.getElementById('setReminderDays').value = db.settings.reminderDays;
  document.getElementById('setReturnDays').value = db.settings.returnDays;
  const preview = document.getElementById('logoPreview');
  if(db.settings.logo){ preview.src = db.settings.logo; preview.style.display='block'; }
  else { preview.style.display='none'; }
  refreshClears();
}

function handleLogoUpload(evt){
  const file = evt.target.files[0];
  if(!file) return;
  if(!/^image\/(png|jpe?g|gif|webp|bmp)$/i.test(file.type)){ toast('Please choose a PNG, JPG, GIF or WebP image'); evt.target.value=''; return; }
  if(file.size > 500*1024){ toast('Please use a smaller image (under 500KB)'); evt.target.value=''; return; }
  const reader = new FileReader();
  reader.onload = async e => {
    const logo = cleanLogo(e.target.result);
    if(!logo){ toast('That file could not be used as a logo'); return; }
    db.settings.logo = logo;
    document.getElementById('logoPreview').src = db.settings.logo;
    document.getElementById('logoPreview').style.display='block';
    await mutate('settings','upsert', settingsRow(true));
    toast('Logo saved');
  };
  reader.readAsDataURL(file);
}

async function removeLogo(){
  db.settings.logo = '';
  document.getElementById('logoPreview').style.display='none';
  document.getElementById('setLogoFile').value='';
  await mutate('settings','upsert', settingsRow(true));
  toast('Logo removed');
}
async function saveSettings(){
  db.settings.storeName = document.getElementById('setStoreName').value.trim() || 'My Bookstore';
  db.settings.phone = document.getElementById('setPhone').value.trim();
  db.settings.address = document.getElementById('setAddress').value.trim();
  db.settings.footer = document.getElementById('setFooter').value.trim();
  const typedCurrency = document.getElementById('setCurrency').value.trim();
  db.settings.currency = cleanCurrency(typedCurrency);
  if(typedCurrency && typedCurrency !== db.settings.currency){
    document.getElementById('setCurrency').value = db.settings.currency;
    toast('Currency symbol saved as “' + db.settings.currency + '” (up to 6 characters, no < > " \' & symbols)');
  }
  db.settings.receiptSize = document.getElementById('setReceiptSize').value;
  const whole = (id, fallback) => { const n = Math.trunc(numVal(id, fallback)); return isFinite(n) && n >= 0 ? n : fallback; };
  db.settings.creditDays   = whole('setCreditDays', 14);
  db.settings.reminderDays = whole('setReminderDays', 3);
  db.settings.returnDays   = whole('setReturnDays', 30);

  await mutate('settings','upsert', settingsRow(false));
  settingsDirty = false;
  applyStoreHeader();
  renderInventory();
  renderCart();
  renderSales();
  renderDues();
  renderDashboard();
  toast('Settings saved');
}

/* ---------- Backup & restore ----------
   The export is the whole local copy in the app's own shape, tagged so a
   later import knows what it is reading. Import RESTORES: every record keeps
   its id, so importing the same file twice changes nothing the second time,
   and a record that already exists is replaced by the backup's version.
   Everything is checked first — anything incomplete is skipped and counted,
   never half-imported. Older backups (from before records had ids like
   "a1b2c3…") can only bring back their books; those are matched against the
   existing inventory by ISBN or title so nothing is doubled. */
function backupPayload(src){
  const d = src || db;
  return {
    app: 'bookstore-manager', format: 2, exportedAt: new Date().toISOString(),
    account: currentUser ? currentUser.email : '',
    data: { books:d.books, sales:d.sales, suppliers:d.suppliers, purchases:d.purchases,
            customers:d.customers, payments:d.payments, returns:d.returns, settings:d.settings }
  };
}
function downloadJSON(obj, name){
  const blob = new Blob([JSON.stringify(obj, null, 2)], {type:'application/json'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(()=>URL.revokeObjectURL(url), 2000);
}
function exportData(){
  downloadJSON(backupPayload(), 'bookstore-backup-' + dateInputValue(new Date()) + '.json');
  try{ localStorage.setItem('bookstore-last-export', String(Date.now())); }catch(e){}
}

const txt = v => v == null ? '' : String(v);
const nonNeg = (v, d=0) => { const n = Number(v); return isFinite(n) && n >= 0 ? n : d; };
const isoOr = (v, d) => { const t = Date.parse(v); return isFinite(t) ? new Date(t).toISOString() : d; };
/* Each cleaner returns a safe record or null (skipped). */
const IMPORT_CLEAN = {
  books: b => {
    const title = txt(b.title).trim();
    if(!title) return null;
    return { id: b.id, title, author: txt(b.author), isbn: txt(b.isbn), category: txt(b.category),
             cost: round2(nonNeg(b.cost)), price: round2(nonNeg(b.price)), stock: Math.trunc(nonNeg(b.stock)),
             reorderLevel: Math.trunc(nonNeg(b.reorderLevel != null ? b.reorderLevel : b.reorder_level, 3)) };
  },
  customers: c => {
    const name = txt(c.name).trim();
    if(!name || !isUuid(c.id)) return null;
    const cd = c.creditDays != null ? Number(c.creditDays) : null;
    return { id:c.id, name, phone: txt(c.phone), email: txt(c.email), creditDays: (cd != null && isFinite(cd) && cd >= 0) ? Math.trunc(cd) : null };
  },
  suppliers: s => {
    const name = txt(s.name).trim();
    if(!name || !isUuid(s.id)) return null;
    return { id:s.id, name, contact: txt(s.contact), phone: txt(s.phone), notes: txt(s.notes) };
  },
  sales: s => {
    if(!isUuid(s.id) || !s.receiptNo || !Array.isArray(s.items) || !s.items.length) return null;
    const items = s.items.map(it => ({ bookId: isUuid(it.bookId) ? it.bookId : null, code: txt(it.code), title: txt(it.title) || 'Item',
                                       price: round2(nonNeg(it.price)), cost: round2(nonNeg(it.cost)), qty: Math.trunc(nonNeg(it.qty)) }))
                         .filter(it => it.qty > 0);
    if(!items.length) return null;
    return { id:s.id, receiptNo: txt(s.receiptNo), date: isoOr(s.date, null), customer: txt(s.customer) || 'Walk-in customer',
             phone: txt(s.phone), customerId: isUuid(s.customerId) ? s.customerId : null, items,
             subtotal: round2(nonNeg(s.subtotal)), discType: s.discType === 'fixed' ? 'fixed' : 'percent', discInput: nonNeg(s.discInput),
             discPct: nonNeg(s.discPct), discAmt: round2(nonNeg(s.discAmt)), taxPct: nonNeg(s.taxPct), taxAmt: round2(nonNeg(s.taxAmt)),
             total: round2(nonNeg(s.total)), payment: txt(s.payment) || 'Cash', dueDate: s.dueDate ? txt(s.dueDate).slice(0,10) : null };
  },
  purchases: p => {
    if(!isUuid(p.id) || !(Number(p.qty) > 0)) return null;
    return { id:p.id, supplierId: isUuid(p.supplierId) ? p.supplierId : null, bookId: isUuid(p.bookId) ? p.bookId : null,
             bookTitle: txt(p.bookTitle), qty: Math.trunc(Number(p.qty)), costEach: round2(nonNeg(p.costEach)),
             date: isoOr(p.date, new Date().toISOString()), notes: txt(p.notes) };
  },
  payments: p => {
    if(!isUuid(p.id) || !isUuid(p.customerId) || !(Number(p.amount) > 0)) return null;
    return { id:p.id, customerId:p.customerId, saleId: isUuid(p.saleId) ? p.saleId : null, amount: round2(Number(p.amount)),
             date: isoOr(p.date, new Date().toISOString()), method: txt(p.method), note: txt(p.note) };
  },
  returns: r => {
    if(!isUuid(r.id) || !isUuid(r.saleId) || !Array.isArray(r.items) || !(Number(r.amount) >= 0)) return null;
    return { id:r.id, saleId:r.saleId, customerId: isUuid(r.customerId) ? r.customerId : null, date: isoOr(r.date, new Date().toISOString()),
             items: r.items.map(it => ({ idx: Math.trunc(nonNeg(it.idx)), bookId: isUuid(it.bookId) ? it.bookId : null, title: txt(it.title),
                                         price: round2(nonNeg(it.price)), qty: Math.trunc(nonNeg(it.qty)), condition: it.condition === 'damaged' ? 'damaged' : 'good' })),
             amount: round2(Number(r.amount)), refundMode: r.refundMode === 'cash' ? 'cash' : 'ledger', note: txt(r.note) };
  }
};
const IMPORT_ORDER = ['customers','suppliers','books','sales','purchases','payments','returns'];
const IMPORT_LABELS = { customers:'customers', suppliers:'suppliers', books:'books', sales:'sales', purchases:'purchases', payments:'payments', returns:'returns' };

/* Works out what restoring `src` would do, without changing anything. */
function planRestore(src){
  const data = (src && src.data) ? src.data : src;
  if(!data || typeof data !== 'object' || !Array.isArray(data.books)) return { error: 'This is not a Bookstore Manager backup file.' };
  const plan = { tables:{}, skipped:{}, legacyBooks:false, settings:null, counts:{} };
  const legacy = !data.books.some(b => isUuid(b && b.id));
  plan.legacyBooks = legacy;
  IMPORT_ORDER.forEach(t => {
    const rows = Array.isArray(data[t]) ? data[t] : [];
    const out = [], seen = new Set();
    let skipped = 0;
    rows.forEach(r => {
      if(!r || typeof r !== 'object'){ skipped++; return; }
      if(t === 'books' && !isUuid(r.id)){
        // an older backup: give it a new id unless the same book is already here
        const clean = IMPORT_CLEAN.books(Object.assign({}, r, { id: uid() }));
        if(!clean){ skipped++; return; }
        const code = normCode(clean.isbn);
        const dup = db.books.find(b => (code && normCode(b.isbn) === code) || String(b.title).toLowerCase() === clean.title.toLowerCase())
                 || out.find(b => (code && normCode(b.isbn) === code) || b.title.toLowerCase() === clean.title.toLowerCase());
        if(dup){ skipped++; return; }
        out.push(clean); return;
      }
      if(t !== 'books' && legacy){ skipped++; return; }   // old ids cannot be linked back up
      const clean = IMPORT_CLEAN[t](r);
      if(!clean || seen.has(clean.id)){ skipped++; return; }
      seen.add(clean.id); out.push(clean);
    });
    plan.tables[t] = out; plan.skipped[t] = skipped;
  });
  if(data.settings && typeof data.settings === 'object' && !legacy) plan.settings = cleanSettings(data.settings);
  return plan;
}

async function applyRestore(plan){
  const ops = [];
  const pushRows = (t, rows, toRow) => {
    const list = db[t];
    const byId = new Map(list.map((x,i) => [x.id, i]));
    rows.forEach(r => {
      if(byId.has(r.id)) list[byId.get(r.id)] = r; else list.push(r);
      ops.push({ table:t, type:'upsert', row: toRow(r) });
    });
  };
  pushRows('customers', plan.tables.customers, customerRow);
  pushRows('suppliers', plan.tables.suppliers, supplierRow);
  pushRows('books',     plan.tables.books,     b => bookRow(b, true));   // a restore puts the backup's stock back
  pushRows('sales',     plan.tables.sales,     saleRowFor);
  pushRows('purchases', plan.tables.purchases, purchaseRow);
  if(creditSchemaOk){
    pushRows('payments', plan.tables.payments, paymentRow);
    pushRows('returns',  plan.tables.returns,  returnRow);
  }
  if(plan.settings){
    db.settings = plan.settings;
    currentReceiptSize = db.settings.receiptSize;
    ops.push({ table:'settings', type:'upsert', row: settingsRow(true) });
  }
  db.books.sort((a,b)=>String(a.title).localeCompare(String(b.title)));
  db.sales.sort((a,b)=>new Date(b.date)-new Date(a.date));
  db.customers.sort((a,b)=>String(a.name).localeCompare(String(b.name)));
  await mutateMany(ops);
  settingsDirty = false;
  loadSettingsForm(true);
  renderAll();
  return ops.length;
}

async function restoreFrom(src, label){
  const plan = planRestore(src);
  if(plan.error){ toast(plan.error, { ms: 6000 }); return; }
  const lines = IMPORT_ORDER.filter(t => plan.tables[t].length || plan.skipped[t])
    .map(t => '<li>' + plan.tables[t].length + ' ' + IMPORT_LABELS[t]
               + (plan.skipped[t] ? ' <span class="muted">(' + plan.skipped[t] + ' skipped' + (t === 'books' && plan.legacyBooks ? ' — already in stock or incomplete' : ' — incomplete') + ')</span>' : '') + '</li>');
  const total = IMPORT_ORDER.reduce((n,t) => n + plan.tables[t].length, 0);
  if(!total && !plan.settings){ toast('Nothing in this backup can be restored — every record was incomplete or is already here', { ms: 7000 }); return; }
  const ok = await askConfirm({
    kind: 'neutral',
    title: 'Restore ' + escapeHtml(label || 'this backup') + '?',
    message: 'This will bring back:<ul style="margin:8px 0 0; padding-left:18px; text-align:left;">' + lines.join('') + '</ul>'
           + (plan.settings ? '<p style="margin:8px 0 0;">Store settings and logo are restored too.</p>' : '')
           + (plan.legacyBooks
               ? '<p style="margin:8px 0 0;">This is an older backup: only its books can be restored, and books already in your inventory are left alone.</p>'
               : '<p style="margin:8px 0 0;">Records that already exist are replaced by the backup\'s version. Nothing else is deleted, and restoring the same backup twice changes nothing.</p>')
           + (!creditSchemaOk && (plan.tables.payments.length || plan.tables.returns.length) ? '<p class="low" style="margin:8px 0 0;">Payments and returns are left out until supabase-credit-migration.sql has been run.</p>' : ''),
    confirmText: 'Restore'
  });
  if(!ok) return;
  try{
    const n = await applyRestore(plan);
    toast('Restored ' + n + ' record' + (n === 1 ? '' : 's') + ' — they will sync to the server now', { ms: 6000 });
  }catch(e){ /* mutateMany has already said what went wrong and put things back */ }
}

async function importData(evt){
  const file = evt.target.files[0];
  evt.target.value = '';      // choosing the same file again must fire again
  if(!file) return;
  let parsed;
  try{ parsed = JSON.parse(await file.text()); }
  catch(err){ toast('Could not read that file — it is not a JSON backup', { ms: 6000 }); return; }
  await restoreFrom(parsed, file.name);
}

/* ---------- Automatic daily backups (on this device) ----------
   Once a day, after a successful sync, a full copy of the data is kept in
   this device's own storage; the last 7 are kept. They protect against a
   mistake on the server (an erase, a bad import, a lost project) and can be
   restored or downloaded from Settings › Backup & Restore. They are tagged
   with the account and never offered to anyone else signed in here. */
const BACKUPS_KEPT = 7;
let snapshotBusy = false;
async function maybeSnapshot(force){
  if(!currentUser || snapshotBusy) return;
  const has = TABLES.some(t => (db[t] || []).length);
  if(!has) return;
  const day = dateInputValue(new Date());
  const key = currentUser.id + ':' + day;
  snapshotBusy = true;
  try{
    const all = (await backupAll()).filter(b => b.userId === currentUser.id);
    if(!force && all.some(b => b.key === key)) return;
    await backupPut({ key, userId: currentUser.id, day, at: Date.now(),
                      counts: Object.fromEntries(TABLES.map(t => [t, (db[t]||[]).length])),
                      payload: backupPayload() });
    const mine = (await backupAll()).filter(b => b.userId === currentUser.id).sort((a,b) => b.at - a.at);
    for(const old of mine.slice(BACKUPS_KEPT)) await backupDel(old.key);
    renderBackups();
  }catch(e){ console.warn('daily backup skipped', e); }
  finally{ snapshotBusy = false; }
}
async function renderBackups(){
  const box = document.getElementById('backupList');
  if(!box || !currentUser) return;
  let mine = [];
  try{ mine = (await backupAll()).filter(b => b.userId === currentUser.id).sort((a,b) => b.at - a.at); }catch(e){}
  box.innerHTML = mine.length
    ? '<div class="table-wrap"><table><thead><tr><th>Day</th><th>Taken</th><th>Contents</th><th></th></tr></thead><tbody>'
      + mine.map(b => `<tr>
          <td>${escapeHtml(b.day)}</td>
          <td>${new Date(b.at).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})}</td>
          <td class="muted">${b.counts.books} books · ${b.counts.sales} sales · ${b.counts.customers} customers</td>
          <td class="nowrap">
            <button class="small btn secondary" type="button" onclick="restoreBackup('${attrStr(b.key)}')">Restore</button>
            <button class="small btn secondary" type="button" onclick="downloadBackup('${attrStr(b.key)}')">Download</button>
          </td></tr>`).join('')
      + '</tbody></table></div>'
    : '<p class="muted">The first automatic backup is taken after the next successful sync.</p>';
}
async function findBackup(key){
  const b = (await backupAll()).find(x => x.key === key && currentUser && x.userId === currentUser.id);
  if(!b) toast('That backup is no longer on this device');
  return b;
}
async function restoreBackup(key){ const b = await findBackup(key); if(b) await restoreFrom(b.payload, 'the backup from ' + b.day); }
async function downloadBackup(key){ const b = await findBackup(key); if(b) downloadJSON(b.payload, 'bookstore-auto-backup-' + b.day + '.json'); }

/* ---------- Changes the server refused ---------- */
async function renderRejected(){
  const card = document.getElementById('rejectedCard');
  if(!card) return;
  let list = [];
  try{ list = await rejectedAll(); }catch(e){}
  card.hidden = !list.length;
  if(!list.length) return;
  const what = op => op.type === 'stock' ? 'stock ' + (op.row.delta > 0 ? '+' : '') + op.row.delta
                   : op.type === 'delete' ? 'delete' : op.type === 'deleteAll' ? 'erase all' : 'save';
  document.getElementById('rejectedCount').textContent = list.length + ' change' + (list.length === 1 ? '' : 's');
  document.getElementById('rejectedBody').innerHTML = list.slice(0, 50).map(op => `<tr>
      <td>${new Date(op.rejectedAt || op.at).toLocaleString()}</td>
      <td>${escapeHtml(op.table)} · ${escapeHtml(what(op))}</td>
      <td class="muted">${escapeHtml(op.row && (op.row.receipt_no || op.row.title || op.row.name || op.row.id) || '')}</td>
      <td class="muted">${escapeHtml(op.error)}</td>
    </tr>`).join('') + (list.length > 50 ? `<tr><td colspan="4" class="muted">…and ${list.length - 50} more (Download has them all)</td></tr>` : '');
}
async function retryRejected(){
  const list = await rejectedAll();
  if(!list.length) return;
  for(const op of list){
    await outboxAdd({ table:op.table, type:op.type, row:op.row, at:op.at || Date.now() });
    await rejectedDel(op.seq);
  }
  renderRejected(); updateSyncBadge();
  toast('Sending ' + list.length + ' change' + (list.length === 1 ? '' : 's') + ' again…');
  scheduleSync(100);
}
async function downloadRejected(){
  const list = await rejectedAll();
  downloadJSON({ app:'bookstore-manager', kind:'refused-changes', exportedAt:new Date().toISOString(), changes:list },
               'bookstore-refused-changes-' + dateInputValue(new Date()) + '.json');
}
async function discardRejected(){
  const n = await rejectedCount();
  if(!n) return;
  const ok = await askConfirm({
    title: 'Discard ' + n + ' refused change' + (n === 1 ? '' : 's') + '?',
    message: 'They will be removed from this device for good. Download them first if you might need them.',
    confirmText: 'Discard'
  });
  if(!ok) return;
  await rejectedClear();
  renderRejected(); updateSyncBadge();
  toast('Refused changes discarded');
}

/* ---------- Selective erase ----------
   Erasing is done ONLINE and DIRECTLY on the server, after everything on this
   device has been sent — never queued. A queued erase used to wipe whatever
   other tills had recorded by the time it finally arrived, and "erased" was
   shown before anything had actually happened. Order matters: rows that
   point at other rows go first. */
const WIPE_TARGETS = [
  { key:'books', table:'books', label:'Inventory (books)',
    desc:'Every book record, with its stock level, prices and reorder point.',
    count:()=>db.books.length },
  { key:'sales', table:'sales', label:'Sales history & statistics',
    desc:'All receipts, plus the revenue, profit and dashboard figures calculated from them.',
    count:()=>db.sales.length },
  { key:'payments', table:'payments', label:'Payments, dues & returns',
    desc:'Every payment received, every return, and therefore every outstanding balance. Bills stay, but they will all read as unpaid.',
    count:()=>db.payments.length + db.returns.length },
  { key:'purchases', table:'purchases', label:'Purchase / restock history',
    desc:'Recorded restocks from suppliers. Current stock levels stay as they are.',
    count:()=>db.purchases.length },
  { key:'suppliers', table:'suppliers', label:'Suppliers',
    desc:'Supplier contact records. Kept purchases stay, but lose their supplier link.',
    count:()=>db.suppliers.length },
  { key:'customers', table:'customers', label:'Customers',
    desc:'Saved customer names and phone numbers. Names already on past receipts stay.',
    count:()=>db.customers.length },
  { key:'settings', table:null, label:'Store settings & logo',
    desc:'Resets store name, address, phone, currency, receipt footer, paper size and logo to defaults.',
    count:()=>null }
];

function wipeData(){
  document.getElementById('wipeOpts').innerHTML = WIPE_TARGETS.map(t=>{
    const c = t.count();
    return `<label class="wipe-opt">
      <input type="checkbox" class="wipe-check" value="${t.key}" onchange="updateWipeButton()">
      <span>
        <span class="wipe-name">${escapeHtml(t.label)}${c!==null?` <span class="wipe-count">(${c} record${c===1?'':'s'})</span>`:''}</span>
        <span class="wipe-desc">${escapeHtml(t.desc)}</span>
      </span>
    </label>`;
  }).join('');
  document.getElementById('wipeSelectAll').checked = false;
  document.getElementById('wipeConfirmText').value = '';
  const note = document.getElementById('wipeOnlineNote');
  if(note) note.hidden = navigator.onLine;
  updateWipeButton();
  document.getElementById('wipe-modal').classList.add('show');
}

function closeWipeModal(){ document.getElementById('wipe-modal').classList.remove('show'); }

function selectedWipeKeys(){
  return Array.from(document.querySelectorAll('.wipe-check:checked')).map(c=>c.value);
}

function wipeToggleAll(on){
  document.querySelectorAll('.wipe-check').forEach(c=>{ c.checked = on; });
  updateWipeButton();
}

function updateWipeButton(){
  const keys = selectedWipeKeys();
  const typed = document.getElementById('wipeConfirmText').value.trim().toUpperCase() === 'ERASE';
  const btn = document.getElementById('wipeGoBtn');
  btn.disabled = !(keys.length && typed);
  btn.textContent = keys.length ? `Erase Selected (${keys.length})` : 'Erase Selected';
  document.getElementById('wipeSelectAll').checked = keys.length === WIPE_TARGETS.length;
}

async function resetSettingsToDefaults(){
  db.settings = Object.assign({}, DEFAULT_SETTINGS);
  const { error } = await sb.from('settings').upsert(settingsRow(true));
  if(error) throw error;
  currentReceiptSize = db.settings.receiptSize;
  settingsDirty = false;
  loadSettingsForm(true);
  applyStoreHeader();
  return true;
}

async function runWipe(){
  const keys = selectedWipeKeys();
  if(!keys.length) return;
  const btn = document.getElementById('wipeGoBtn');
  const done = msg => { btn.disabled = false; updateWipeButton(); if(msg) toast(msg, { ms: 8000 }); };
  if(!navigator.onLine){ done('Erasing needs an internet connection, so it happens on the server and every device at once. Connect and try again.'); return; }
  btn.disabled = true;
  btn.textContent = 'Sending pending changes…';

  /* 1. everything on this device goes up first, so nothing queued here can
        come back after the erase, and the server copy is complete */
  await maybeSnapshot(true);                 // and a safety copy of what is about to go
  const synced = await syncFully();
  const pending = await outboxCount();
  if(!synced || pending){ done('Could not sync first (' + (lastSyncError || pending + ' changes still waiting') + '). Nothing was erased.'); return; }
  if(await ensureSession() !== 'ok'){ done('Your sign-in needs renewing before erasing. Nothing was erased.'); return; }

  /* 2. erase on the server, directly */
  btn.textContent = 'Erasing…';
  const tables = [];
  if(keys.includes('payments') || keys.includes('sales') || keys.includes('customers')) tables.push('returns', 'payments');
  ['sales','purchases','books','suppliers','customers'].forEach(k => { if(keys.includes(k)) tables.push(k); });
  const failed = [], erased = [];
  for(const t of tables){
    if((t === 'returns' || t === 'payments') && !creditSchemaOk){ erased.push(t); continue; }
    const { error } = await sb.from(t).delete().eq('user_id', currentUser.id);
    if(error){ failed.push(t + ' (' + (error.message || 'refused') + ')'); break; }   // stop: later tables depend on earlier ones
    erased.push(t);
  }
  if(!failed.length && keys.includes('books')){
    try{ await sb.from('stock_moves').delete().eq('user_id', currentUser.id); }catch(e){}   // only exists after the improvements migration
  }
  if(!failed.length && keys.includes('settings')){
    try{ await resetSettingsToDefaults(); erased.push('settings'); }catch(e){ failed.push('settings (' + (e.message || 'refused') + ')'); }
  }

  /* 3. reload what is left from the server */
  if(erased.includes('books')) clearCart();
  await syncFully();
  renderAll();
  closeWipeModal();
  btn.disabled = false;
  const labels = keys.filter(k => k === 'settings' ? erased.includes('settings') : erased.includes(WIPE_TARGETS.find(t=>t.key===k).table))
                     .map(k => WIPE_TARGETS.find(t=>t.key===k).label);
  if(failed.length) toast('Could not erase: ' + failed.join(', ') + (labels.length ? '. Erased: ' + labels.join(', ') : '. Nothing was erased.'), { ms: 9000 });
  else toast(labels.length === WIPE_TARGETS.length ? 'All data erased' : 'Erased: ' + labels.join(', '), { ms: 5000 });
}

/* ---------- Confirmation dialog ----------
   Replaces window.confirm, which some webviews (including the desktop build)
   suppress, and which cannot be styled. Resolves true only on the confirm
   button; Escape, the backdrop and Cancel all resolve false. */
const CONFIRM_ICONS = {
  danger:'<path d="M4 7h16"/><path d="M9.5 7V5.2A1.2 1.2 0 0 1 10.7 4h2.6a1.2 1.2 0 0 1 1.2 1.2V7"/><path d="M6.5 7l.8 12.1A1.9 1.9 0 0 0 9.2 21h5.6a1.9 1.9 0 0 0 1.9-1.9L17.5 7"/><path d="M10.5 11v6M13.5 11v6"/>',
  neutral:'<circle cx="12" cy="12" r="9"/><path d="M12 8h.01M11 12h1v5h1"/>'
};

let confirmResolve = null;
function askConfirm(opts){
  const modal = document.getElementById('confirm-modal');
  if(!modal) return Promise.resolve(window.confirm(opts.message || 'Are you sure?'));
  const box = modal.querySelector('.confirm-box');
  const kind = opts.kind === 'neutral' ? 'neutral' : 'danger';
  box.classList.toggle('is-neutral', kind === 'neutral');
  document.getElementById('confirmIcon').innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'
    + CONFIRM_ICONS[kind] + '</svg>';
  document.getElementById('confirmTitle').textContent = opts.title || 'Are you sure?';
  document.getElementById('confirmText').innerHTML = opts.message || '';
  const okBtn = document.getElementById('confirmOk');
  okBtn.textContent = opts.confirmText || 'Delete';
  okBtn.className = 'btn ' + (kind === 'neutral' ? '' : 'danger');
  const cancelBtn = document.getElementById('confirmCancel');
  cancelBtn.textContent = opts.cancelText || 'Cancel';
  /* alertOnly: a notice with a single OK button (e.g. why something cannot be deleted). */
  cancelBtn.style.display = opts.alertOnly ? 'none' : '';
  modal.classList.add('show');
  setTimeout(()=>okBtn.focus(), 0);
  return new Promise(resolve=>{ confirmResolve = resolve; });
}
function closeConfirm(answer){
  const modal = document.getElementById('confirm-modal');
  if(modal) modal.classList.remove('show');
  const resolve = confirmResolve;
  confirmResolve = null;
  if(resolve) resolve(!!answer);
}
document.getElementById('confirmOk').addEventListener('click', ()=>closeConfirm(true));
document.getElementById('confirmCancel').addEventListener('click', ()=>closeConfirm(false));
document.getElementById('confirm-modal').addEventListener('click', e=>{
  if(e.target.id === 'confirm-modal') closeConfirm(false);
});

/* Same dismissal rules for the payment and return sheets: click the backdrop
   and nothing is recorded. (Escape is handled for every dialog in one place,
   13-widgets.js, so it only ever closes the one on top.) */
['pay-modal','return-modal'].forEach(id=>{
  const m = document.getElementById(id);
  if(m) m.addEventListener('click', e=>{ if(e.target.id === id){ id === 'pay-modal' ? closePayModal() : closeReturnModal(); } });
});

