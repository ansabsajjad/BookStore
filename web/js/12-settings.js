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
  if(file.size > 500*1024){ toast('Please use a smaller image (under 500KB)'); return; }
  const reader = new FileReader();
  reader.onload = async e => {
    db.settings.logo = e.target.result;
    document.getElementById('logoPreview').src = db.settings.logo;
    document.getElementById('logoPreview').style.display='block';
    await mutate('settings','upsert', settingsRow());
    toast('Logo saved');
  };
  reader.readAsDataURL(file);
}

async function removeLogo(){
  db.settings.logo = '';
  document.getElementById('logoPreview').style.display='none';
  document.getElementById('setLogoFile').value='';
  await mutate('settings','upsert', settingsRow());
  toast('Logo removed');
}
async function saveSettings(){
  db.settings.storeName = document.getElementById('setStoreName').value.trim() || 'My Bookstore';
  db.settings.phone = document.getElementById('setPhone').value.trim();
  db.settings.address = document.getElementById('setAddress').value.trim();
  db.settings.footer = document.getElementById('setFooter').value.trim();
  db.settings.currency = document.getElementById('setCurrency').value.trim() || 'Rs.';
  db.settings.receiptSize = document.getElementById('setReceiptSize').value;
  const whole = (id, fallback) => { const n = Math.trunc(numVal(id, fallback)); return isFinite(n) && n >= 0 ? n : fallback; };
  db.settings.creditDays   = whole('setCreditDays', 14);
  db.settings.reminderDays = whole('setReminderDays', 3);
  db.settings.returnDays   = whole('setReturnDays', 30);

  await mutate('settings','upsert', settingsRow());
  settingsDirty = false;
  applyStoreHeader();
  renderInventory();
  renderCart();
  renderSales();
  renderDues();
  toast('Settings saved');
}

/* ---------- Backup (export/import still useful as an extra safety copy) ---------- */
function exportData(){
  const blob = new Blob([JSON.stringify(db,null,2)], {type:'application/json'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href=url;
  a.download = 'bookstore-backup-'+new Date().toISOString().slice(0,10)+'.json';
  a.click();
  URL.revokeObjectURL(url);
}
async function importData(evt){
  const file = evt.target.files[0];
  if(!file) return;
  const proceed = await askConfirm({
    kind: 'neutral',
    title: 'Import this backup?',
    message: 'The books in this file are added to your inventory as new entries. Nothing already there is replaced.',
    confirmText: 'Import'
  });
  if(!proceed) return;
  const reader = new FileReader();
  reader.onload = async e => {
    try{
      const imported = JSON.parse(e.target.result);
      if(!imported.books){ toast('Invalid backup file'); return; }
      for(const b of imported.books){
        const created = {
          id: uid(), title: b.title, author: b.author||'', isbn: b.isbn||'',
          category: b.category||'', cost: b.cost||0, price: b.price||0, stock: b.stock||0,
          reorderLevel: b.reorderLevel!=null ? b.reorderLevel : 3
        };
        db.books.push(created);
        await mutate('books','upsert', bookRow(created));
      }
      renderInventory();
      populateBillingBookList();
      toast('Backup imported');
    }catch(err){ toast('Could not read file'); }
  };
  reader.readAsText(file);
}
/* ---------- Selective erase ---------- */
/* Order matters on delete: rows that point at other rows go first. */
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
  await mutate('settings','upsert', settingsRow());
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
  btn.disabled = true;
  btn.textContent = 'Erasing…';

  const failed = [];
  const del = async key => {
    const t = WIPE_TARGETS.find(x=>x.key===key);
    db[key] = [];
    await mutate(t.table, 'deleteAll', {});
  };

  /* Payments and returns hang off bills, so erasing the bills has to take them
     with it — an orphaned payment would show up as credit out of nowhere. */
  if(keys.includes('payments') || keys.includes('sales') || keys.includes('customers')){
    db.returns = [];  await mutate('returns','deleteAll', {});
    db.payments = []; await mutate('payments','deleteAll', {});
  }
  if(keys.includes('sales')) await del('sales');
  if(keys.includes('purchases')) await del('purchases');
  if(keys.includes('books')) await del('books');
  if(keys.includes('suppliers')) await del('suppliers');
  if(keys.includes('customers')) await del('customers');
  if(keys.includes('settings')) await resetSettingsToDefaults();

  if(keys.includes('books')) clearCart();
  renderInventory();
  renderBillSearch();
  renderCart();
  renderSales();
  renderSuppliers();
  renderPurchases();
  renderCustomers();
  renderDues();
  renderDashboard();

  closeWipeModal();
  if(failed.length){
    toast('Could not erase: ' + failed.join(', '));
  } else {
    const done = keys.map(k=>WIPE_TARGETS.find(t=>t.key===k).label);
    toast(done.length === WIPE_TARGETS.length ? 'All data erased' : 'Erased: ' + done.join(', '));
  }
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
document.addEventListener('keydown', e=>{
  if(e.key === 'Escape' && confirmResolve) closeConfirm(false);
});

/* Same dismissal rules for the payment and return sheets: click the backdrop
   or press Escape and nothing is recorded. */
['pay-modal','return-modal'].forEach(id=>{
  const m = document.getElementById(id);
  if(m) m.addEventListener('click', e=>{ if(e.target.id === id){ id === 'pay-modal' ? closePayModal() : closeReturnModal(); } });
});
document.addEventListener('keydown', e=>{
  if(e.key !== 'Escape') return;
  if(document.getElementById('pay-modal')?.classList.contains('show')) closePayModal();
  else if(document.getElementById('return-modal')?.classList.contains('show')) closeReturnModal();
});

