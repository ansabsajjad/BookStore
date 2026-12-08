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
    /* A barcode scanner types the code and presses Enter. */
    document.getElementById('billSearch').addEventListener('keydown', e=>{
      if(e.key === 'Enter'){ e.preventDefault(); addFromSearch(); }
    });
    /* Long lists wait for a pause in typing, and start again from the top. */
    const searchBox = (id, view) => document.getElementById(id)?.addEventListener('input', ()=>
      debounce(id, ()=>{ resetPage(view); renderViewNow(view); }));
    searchBox('invSearch', 'inventory');
    searchBox('custSearch', 'customers');
    searchBox('salesSearch', 'sales');
    searchBox('duesSearch', 'dues');
    document.getElementById('invCategoryFilter')?.addEventListener('change', ()=>{ resetPage('inventory'); renderViewNow('inventory'); });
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

/* ---------- Views that only draw while they are on screen ----------
   Every change used to redraw the dashboard, the whole inventory, the whole
   sales history, the customers and the dues — five times over for a single
   sale. Now a screen that is not showing is only marked "out of date" and is
   drawn once, when it is opened; a screen that IS showing is redrawn once at
   the end of the current step, however many times it was asked. */
let activeTab = 'dashboard';
const VIEWS = {};
const dirtyViews = new Set(), queuedViews = new Set();
let viewFlushPending = false;
function registerView(name, tab, fn){ VIEWS[name] = { tab, fn }; dirtyViews.add(name); }
function requestView(name){
  const v = VIEWS[name];
  if(!v) return;
  if(activeTab !== v.tab){ dirtyViews.add(name); return; }
  queuedViews.add(name);
  if(!viewFlushPending){ viewFlushPending = true; Promise.resolve().then(flushViews); }
}
function flushViews(){
  viewFlushPending = false;
  const list = [...queuedViews];
  queuedViews.clear();
  list.forEach(renderViewNow);
}
function renderViewNow(name){
  const v = VIEWS[name];
  if(!v) return;
  dirtyViews.delete(name); queuedViews.delete(name);
  try{ v.fn(); }catch(e){ console.error('could not draw ' + name, e); }
}

function switchTab(tab){
  activeTab = tab;
  [...dirtyViews].forEach(n => { if(VIEWS[n] && VIEWS[n].tab === tab) renderViewNow(n); });
  document.querySelectorAll('.tab-btn').forEach(b=>b.classList.toggle('active', b.dataset.tab===tab));
  document.querySelectorAll('.tab-pane').forEach(p=>p.style.display='none');
  document.getElementById('tab-'+tab).style.display='block';
  const btn = document.querySelector('.tab-btn[data-tab="'+tab+'"]');
  const title = btn ? (btn.dataset.title || btn.textContent.trim()) : '';
  const h = document.getElementById('pageTitle'); if(h) h.textContent = title;
  const c = document.getElementById('crumbNow'); if(c) c.textContent = title;
  window.scrollTo(0, 0);
}

/* ---------- Messages ----------
   Shown long enough to read (about 55ms a character, 2.6s to 8s) and never
   cut short by the next one: a message that arrives while another has only
   just appeared waits its turn — except an error (opts.now), which is shown
   at once. Click a message to dismiss it. */
let toastTimer = null, toastShownAt = 0;
const toastQueue = [];
function toast(msg, opts){
  opts = opts || {};
  const t = document.getElementById('toast');
  if(!t) return;
  if(t.classList.contains('show') && Date.now() - toastShownAt < 1500 && !opts.now){
    if(toastQueue.length < 3 && !toastQueue.some(q => q.msg === msg) && t.textContent !== msg) toastQueue.push({ msg, opts });
    return;
  }
  showToastNow(msg, opts);
}
function showToastNow(msg, opts){
  const t = document.getElementById('toast');
  if(!t) return;
  t.textContent = msg;
  t.classList.add('show');
  toastShownAt = Date.now();
  clearTimeout(toastTimer);
  const ms = (opts && opts.ms) || Math.min(8000, Math.max(2600, String(msg).length * 55));
  toastTimer = setTimeout(hideToast, ms);
}
function hideToast(){
  const t = document.getElementById('toast');
  clearTimeout(toastTimer);
  if(t) t.classList.remove('show');
  const next = toastQueue.shift();
  if(next) setTimeout(() => showToastNow(next.msg, next.opts), 250);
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
  document.querySelectorAll('.cur-label').forEach(el => { el.textContent = db.settings.currency; });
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

