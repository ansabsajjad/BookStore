/* Bookstore Manager - Start-up, tab switching, toasts, the store header, combo boxes, discounts
   ---------------------------------------------------------------------------
   Part of the app, split out of one long file so each area is readable on its
   own. These are plain scripts, not modules: they all share one global scope
   and are loaded in numbered order by index.html, so a name declared here is
   visible to every file after it. That is why the order must not be changed -
   and why nothing here may be renamed without checking the others.
*/

/* ---------- Init ---------- */
function init(){
  document.getElementById('todayDate').textContent = new Date().toLocaleDateString(undefined,{weekday:'short',year:'numeric',month:'short',day:'numeric'});
  /* Listeners are wired once per page load. init() runs again after every
     sign-in (including signing back in after an expired session), and wiring
     them twice would make every keystroke repaint twice. */
  if(!init.wired){
    init.wired = true;
    document.querySelectorAll('.tab-btn').forEach(b=>b.addEventListener('click',()=>switchTab(b.dataset.tab)));
    document.getElementById('billSearch').addEventListener('input', renderBillSearch);
    document.getElementById('discountValue').addEventListener('input', renderCart);
    document.getElementById('discountType').addEventListener('change', onDiscountTypeChange);
    document.getElementById('taxPct').addEventListener('input', renderCart);
    /* Anything that changes who the bill is for, or how much has been handed
       over, repaints the previous-balance block underneath the totals. */
    ['custName','custPhone','amtReceived'].forEach(id=>{
      const el = document.getElementById(id);
      if(el){ el.addEventListener('input', renderCart); el.addEventListener('change', renderCart); }
    });
    document.getElementById('payAmount')?.addEventListener('input', updatePayPreview);
    document.getElementById('duesSearch')?.addEventListener('input', renderDues);
    ['setStoreName','setPhone','setAddress','setFooter','setCurrency','setReceiptSize',
     'setCreditDays','setReminderDays','setReturnDays'].forEach(id=>{
      const el = document.getElementById(id);
      if(el){
        el.addEventListener('input',  ()=>{ settingsDirty = true; });
        el.addEventListener('change', ()=>{ settingsDirty = true; });
      }
    });
    document.getElementById('fStock').addEventListener('input', updateReorderSuggestion);
    document.getElementById('fReorder').addEventListener('input', updateReorderSuggestion);
  }
  updateReorderSuggestion();
  applyDiscountMode();
  loadSettingsForm();
  applyStoreHeader();
  renderInventory();
  renderCart();
  renderSuppliers();
  renderPurchases();
  renderCustomers();
  renderSales();
  renderDues();
  populateBillingBookList();
}

function switchTab(tab){
  document.querySelectorAll('.tab-btn').forEach(b=>b.classList.toggle('active', b.dataset.tab===tab));
  document.querySelectorAll('.tab-pane').forEach(p=>p.style.display='none');
  document.getElementById('tab-'+tab).style.display='block';
  const btn = document.querySelector('.tab-btn[data-tab="'+tab+'"]');
  const title = btn ? (btn.dataset.title || btn.textContent.trim()) : '';
  const h = document.getElementById('pageTitle'); if(h) h.textContent = title;
  const c = document.getElementById('crumbNow'); if(c) c.textContent = title;
  window.scrollTo(0, 0);
}

function toast(msg){
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(()=>t.classList.remove('show'), 1800);
}

function applyStoreHeader(){
  document.getElementById('storeTitle').textContent = db.settings.storeName;
  document.title = db.settings.storeName;
  const av = document.getElementById('userAvatar');
  if(av){
    av.textContent = (db.settings.storeName || 'BM').trim().split(/\s+/).slice(0,2)
      .map(w=>w[0]).join('').toUpperCase() || 'BM';
  }
  const nm = document.getElementById('userName');
  const em = document.getElementById('userEmail');
  if(nm) nm.textContent = db.settings.storeName || 'Signed in';
  if(em) em.textContent = (currentUser && currentUser.email) || '\u00a0';
  applyDiscountMode();
}

/* ---------- Dropdown / combo box ---------- */
const comboSources = {
  custName: () => db.customers.map(c=>c.name).filter(Boolean).sort((a,b)=>a.localeCompare(b)),
  fCategory: () => [...new Set(db.books.map(b=>(b.category||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b))
};

/* what happens when a value is picked from a given combo's list */
const comboOnSelect = {
  custName: (val) => {
    const c = db.customers.find(x => (x.name||'').trim().toLowerCase() === val.trim().toLowerCase());
    const phone = document.getElementById('custPhone');
    if(c && phone) setPhoneField('custPhone', c.phone || '');   // switching customer never leaves a stale number
  }
};

function initCombos(){
  document.querySelectorAll('.combo').forEach(box=>{
    if(box.dataset.ready) return;
    box.dataset.ready = '1';

    const input  = box.querySelector('input');
    const list   = box.querySelector('.combo-list');
    const toggle = box.querySelector('.combo-toggle');
    let filter = '', active = -1, items = [], silent = false;

    function paint(){
      const src = comboSources[box.dataset.combo];
      const all = src ? [...new Set(src())] : [];
      const q = filter.toLowerCase().trim();
      items = all.filter(o => !q || o.toLowerCase().includes(q));
      if(items.length === 0){
        list.innerHTML = all.length
          ? '<div class="combo-note">No match — press Enter to use what you typed</div>'
          : '<div class="combo-note">Nothing saved yet — just type a new one</div>';
        active = -1;
        return;
      }
      if(active >= items.length) active = items.length-1;
      list.innerHTML = items.map((o,i)=>
        `<div class="combo-option${i===active?' active':''}" role="option" data-i="${i}">${escapeHtml(o)}</div>`
      ).join('');
    }
    function open(f){ filter = f||''; paint(); box.classList.add('open'); }
    function close(){ box.classList.remove('open'); active = -1; }
    function choose(val){
      silent = true;                       // our own events must not re-open the list
      input.value = val;
      const after = comboOnSelect[box.dataset.combo];
      if(after) after(val);
      input.dispatchEvent(new Event('input', {bubbles:true}));
      input.dispatchEvent(new Event('change', {bubbles:true}));
      silent = false;
      close();
    }
    function scrollActive(){
      const el = list.querySelector('.combo-option.active');
      if(el && el.scrollIntoView) el.scrollIntoView({block:'nearest'});
    }

    input.addEventListener('focus', ()=>{ active=-1; open(''); });
    input.addEventListener('click', ()=>{ if(!box.classList.contains('open')){ active=-1; open(''); } });
    input.addEventListener('input', ()=>{ if(silent) return; active=-1; open(input.value); });
    input.addEventListener('blur', ()=>setTimeout(close, 150));

    toggle.addEventListener('mousedown', e=>{
      e.preventDefault();
      if(box.classList.contains('open')){ close(); }
      else { input.focus(); active=-1; open(''); }
    });

    list.addEventListener('mousedown', e=>{
      const opt = e.target.closest('.combo-option');
      if(!opt) return;
      e.preventDefault();
      choose(items[Number(opt.dataset.i)]);
    });

    input.addEventListener('keydown', e=>{
      if(e.key === 'ArrowDown' || e.key === 'ArrowUp'){
        e.preventDefault();
        if(!box.classList.contains('open')){ open(input.value); return; }
        if(!items.length) return;
        active += (e.key === 'ArrowDown' ? 1 : -1);
        if(active < 0) active = items.length - 1;
        if(active >= items.length) active = 0;
        paint(); scrollActive();
      } else if(e.key === 'Enter'){
        if(box.classList.contains('open') && active >= 0 && items[active] !== undefined){
          e.preventDefault();
          choose(items[active]);
        } else { close(); }
      } else if(e.key === 'Escape'){
        close();
      }
    });
  });
}
document.addEventListener('mousedown', e=>{
  if(!e.target.closest('.combo')) document.querySelectorAll('.combo.open').forEach(b=>b.classList.remove('open'));
});

/* ---------- Low stock (fixed reorder level OR <= 20% of everything ever stocked) ---------- */
const LOW_STOCK_PCT = 0.20;
let _soldMapCache = {src:null, len:-1, map:{}};
function getSoldMap(){
  if(_soldMapCache.src===db.sales && _soldMapCache.len===db.sales.length) return _soldMapCache.map;
  const m = {};
  db.sales.forEach(sale=>(sale.items||[]).forEach(i=>{
    if(i.bookId!=null) m[i.bookId] = (m[i.bookId]||0) + (i.qty||0);
  }));
  _soldMapCache = {src:db.sales, len:db.sales.length, map:m};
  return m;
}
/* baseline = units still on the shelf + units ever sold = everything that ever came in */
function stockStatus(b){
  const sold = getSoldMap()[b.id] || 0;
  const baseline = b.stock + sold;
  const pctLeft = baseline>0 ? Math.round(b.stock/baseline*100) : 100;
  const pctThreshold = Math.ceil(baseline * LOW_STOCK_PCT);
  const byLevel = b.stock <= b.reorderLevel;
  const byPct = sold>0 && baseline>0 && b.stock <= pctThreshold;
  return {low: byLevel||byPct, byLevel, byPct, pctLeft, baseline, sold};
}
function isLowStock(b){ return stockStatus(b).low; }

/* ---------- Categories (auto-remembered from existing books) ---------- */
function populateCategoryOptions(){
  const cats = [...new Set(db.books.map(b=>(b.category||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
  const filter = document.getElementById('invCategoryFilter');
  if(filter){
    const current = filter.value;
    filter.innerHTML = '<option value="">All Categories</option>' + cats.map(c=>`<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    if(cats.includes(current)) filter.value = current;
  }
}

/* ---------- Discount (percent or fixed amount) ---------- */
function applyDiscountMode(){
  const type = document.getElementById('discountType').value;
  const input = document.getElementById('discountValue');
  document.getElementById('discountFixedOpt').textContent = 'Fixed (' + db.settings.currency + ')';
  if(type==='fixed'){
    input.removeAttribute('max');
    input.placeholder = 'Amount off';
  } else {
    input.setAttribute('max','100');
    input.placeholder = '0 - 100';
  }
}

function onDiscountTypeChange(){
  applyDiscountMode();
  renderCart();
}

// Returns {type, input, pct, amt} for the given subtotal.
function getDiscount(subtotal){
  const type = document.getElementById('discountType').value;
  let val = parseFloat(document.getElementById('discountValue').value);
  if(!isFinite(val) || val<0) val = 0;
  let pct, amt;
  if(type==='fixed'){
    amt = Math.min(val, subtotal);          // never discount more than the bill
    pct = subtotal>0 ? amt/subtotal*100 : 0;
  } else {
    pct = Math.min(val, 100);
    amt = subtotal*pct/100;
  }
  return {type, input:val, pct, amt};
}

