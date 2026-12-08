/* Bookstore Manager - Small shared helpers: numbers, money, escaping
   ---------------------------------------------------------------------------
   Part of the app, split out of one long file so each area is readable on its
   own. These are plain scripts, not modules: they all share one global scope
   and are loaded in numbered order by index.html, so a name declared here is
   visible to every file after it. That is why the order must not be changed -
   and why nothing here may be renamed without checking the others.
*/

/* ---------- Utils ---------- */
/* A blank numeric field means "the placeholder value", not NaN. */
function numVal(id, fallback){
  const el = document.getElementById(id);
  const raw = (el && el.value != null ? el.value : '').trim();
  if(raw === '') return fallback;
  const n = parseFloat(raw);
  return isFinite(n) ? n : fallback;
}
function isBlank(id){
  const el = document.getElementById(id);
  return !el || String(el.value).trim() === '';
}
/* show a real 0 as an empty field so the grey placeholder reads instead */
function setNum(id, v){
  const el = document.getElementById(id);
  if(el) el.value = (v === 0 || v === null || v === undefined || v === '') ? '' : v;
}

/* Money is grouped the South Asian way — 3,11,400.00 rather than 311,400.00 —
   and always to two decimals. Kept in one place so every screen, the receipt
   and the invoice agree. The CSV export deliberately does NOT use this: the
   separators would break the columns. */
function fmtAmount(n){
  const v = Number(n);
  return (isFinite(v) ? v : 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2, maximumFractionDigits: 2
  });
}
/* The currency symbol is already restricted to plain characters when it is
   saved or loaded (cleanCurrency); it is escaped here as well because money()
   is dropped straight into HTML all over the app. */
function money(n){ return escapeHtml(db.settings.currency) + fmtAmount(n); }
/* The same, for plain text (messages, textContent) — never put into HTML. */
function moneyText(n){ return db.settings.currency + fmtAmount(n); }

/* Accepts anything — numbers, null, undefined — so a hand-edited or imported
   record with a numeric title can never crash a screen. */
function escapeHtml(str){
  if(str === null || str === undefined) return '';
  return String(str).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
}
/* For an id or other value dropped into a CSS selector. */
function cssId(v){
  const s = String(v == null ? '' : v);
  return (window.CSS && CSS.escape) ? CSS.escape(s) : s.replace(/["\\\]\[]/g, '\\$&');
}

/* ---------- Long tables: 100 rows at a time ----------
   Inventory, Sales History, Customers and Purchases show the first 100 rows
   and a "Show more" row at the bottom. Searching or changing a filter starts
   again from the top. */
const PAGE_SIZE = 100;
const pageLimits = {};
function pageLimit(view){ return pageLimits[view] || PAGE_SIZE; }
function resetPage(view){ pageLimits[view] = PAGE_SIZE; }
function moreRowHTML(view, total, cols){
  const left = total - pageLimit(view);
  if(left <= 0) return '';
  return '<tr class="more-row"><td colspan="' + cols + '"><button class="btn secondary small" type="button" onclick="showMoreRows(\'' + view + '\')">'
       + 'Show ' + Math.min(left, PAGE_SIZE) + ' more <span class="muted">(' + left + ' not shown)</span></button></td></tr>';
}
function showMoreRows(view){
  pageLimits[view] = pageLimit(view) + PAGE_SIZE;
  renderViewNow(view);
}

/* Search boxes wait for a short pause in typing instead of redrawing a long
   table on every key. */
const _debounceTimers = {};
function debounce(key, fn, ms){
  clearTimeout(_debounceTimers[key]);
  _debounceTimers[key] = setTimeout(fn, ms == null ? 150 : ms);
}


/* ---------- Date ranges (Dashboard, Sales History) ----------
   Each page has its own picker: All time · Today · 7 Days · 30 Days · 1 Year ·
   Custom. "7 Days" means today plus the six days before it, counted from
   midnight, so a sale at 09:00 six days ago is in and the range never cuts a
   day in half. Custom uses that page's From/To date boxes, both inclusive.
   The choice is remembered per page on this device. */
const RANGE_KEYS = ['all','today','7d','30d','1y','custom'];
const RANGE_DAYS = { today:1, '7d':7, '30d':30, '1y':365 };
const RANGE_NAMES = { all:'all time', today:'today', '7d':'last 7 days', '30d':'last 30 days', '1y':'last 12 months' };
const rangeState = { sales:'all', dash:'all' };
Object.keys(rangeState).forEach(scope=>{
  try{
    const v = localStorage.getItem('bookstore-range-' + scope);
    if(RANGE_KEYS.includes(v)) rangeState[scope] = v;
  }catch(e){}
});

function startOfDay(d){ const x = new Date(d); x.setHours(0,0,0,0); return x; }
function dateInputValue(d){
  const p = n => String(n).padStart(2,'0');
  return d.getFullYear() + '-' + p(d.getMonth()+1) + '-' + p(d.getDate());
}

/* {start, end} as Dates, either may be null (= open-ended). */
function rangeBounds(scope){
  const key = rangeState[scope] || 'all';
  if(key === 'all') return { start:null, end:null };
  if(key === 'custom'){
    const from = document.getElementById(scope + 'From')?.value;
    const to   = document.getElementById(scope + 'To')?.value;
    return { start: from ? new Date(from + 'T00:00:00') : null,
             end:   to   ? new Date(to   + 'T23:59:59.999') : null };
  }
  const start = startOfDay(new Date());
  start.setDate(start.getDate() - (RANGE_DAYS[key] - 1));
  return { start, end:null };
}
function inBounds(b, when){
  if(!b.start && !b.end) return true;
  const d = new Date(when);
  if(isNaN(d)) return false;
  if(b.start && d < b.start) return false;
  if(b.end && d > b.end) return false;
  return true;
}
function rangeLabel(scope){
  const key = rangeState[scope] || 'all';
  if(key !== 'custom') return RANGE_NAMES[key];
  const from = document.getElementById(scope + 'From')?.value;
  const to   = document.getElementById(scope + 'To')?.value;
  const f = v => new Date(v + 'T00:00:00').toLocaleDateString(undefined, { day:'2-digit', month:'short', year:'numeric' });
  if(from && to) return f(from) + ' – ' + f(to);
  if(from) return 'from ' + f(from);
  if(to) return 'up to ' + f(to);
  return 'all time';
}

function paintRange(scope){
  const key = rangeState[scope];
  document.querySelectorAll('.range-filter[data-scope="' + scope + '"] button[data-range]').forEach(b=>{
    b.setAttribute('aria-pressed', b.dataset.range === key ? 'true' : 'false');
  });
  const custom = document.getElementById(scope + 'Custom');
  if(custom) custom.hidden = key !== 'custom';
}
function rerenderRange(scope){
  if(scope === 'sales') renderSales();
  else if(scope === 'dash') renderDashboard();
}
function setRange(scope, key){
  if(!RANGE_KEYS.includes(key)) return;
  rangeState[scope] = key;
  try{ localStorage.setItem('bookstore-range-' + scope, key); }catch(e){}
  /* Picking Custom with empty boxes starts from the last 30 days, so the
     page never jumps to "everything" just because nothing is typed yet. */
  if(key === 'custom'){
    const from = document.getElementById(scope + 'From');
    const to   = document.getElementById(scope + 'To');
    if(from && to && !from.value && !to.value){
      const t = new Date(), f = new Date(); f.setDate(f.getDate() - 29);
      from.value = dateInputValue(f); to.value = dateInputValue(t);
    }
  }
  if(typeof resetPage === 'function') resetPage(scope === 'dash' ? 'dashboard' : scope);
  paintRange(scope);
  rerenderRange(scope);
  if(typeof refreshClears === 'function') refreshClears();
}
function initRangeFilters(){
  document.querySelectorAll('.range-filter[data-scope]').forEach(g=>{
    const scope = g.dataset.scope;
    g.addEventListener('click', e=>{
      const b = e.target.closest('button[data-range]');
      if(b) setRange(scope, b.dataset.range);
    });
    paintRange(scope);
  });
}

/* ---------- Phone numbers ----------
   Phone boxes show a fixed +92 in front, and staff type only the rest:
   exactly 10 digits, shown as "300 1234567" — the space appears by itself
   as soon as the third digit is typed. A leading 0, or a pasted
   "+92 300 1234567" / "0300-1234567", is tidied up automatically, and
   anything past the 10th digit is ignored. Saved as "+92 300 1234567".
   phoneKey() turns every spelling of the same number into one form
   (03001234567), so "+92 300 1234567" and an older "0300-1234567" record are
   the same person. */
const PHONE_CC = '+92';
function phoneKey(v){
  let d = String(v||'').replace(/\D/g,'');
  if(d.startsWith('0092')) d = '0' + d.slice(4);
  else if(String(v||'').trim().startsWith('+') && d.startsWith('92')) d = '0' + d.slice(2);
  return d;
}
/* The part after +92, digits only: "0300-1234567" / "+92 300 1234567" -> "3001234567". */
function phoneLocalDigits(v){
  const raw = String(v||'').trim();
  let d = raw.replace(/\D/g,'');
  if(raw.startsWith('+') || d.startsWith('0092')) d = d.replace(/^(00)?92/, '');
  else if(d.length > 10 && d.startsWith('92')) d = d.slice(2);
  return d.replace(/^0+/, '');
}
const PHONE_DIGITS = 10;
function formatLocalPhone(d){
  d = String(d||'').slice(0, PHONE_DIGITS);
  return d.length > 3 ? d.slice(0,3) + ' ' + d.slice(3) : d;
}
/* What a phone box holds, as it will be saved: "+92 300 1234567", or '' when empty. */
function phoneFromField(id){
  const el = document.getElementById(id);
  const d = phoneLocalDigits(el ? el.value : '');
  return d ? PHONE_CC + ' ' + formatLocalPhone(d) : '';
}
/* Puts a saved number into a phone box (the +92 is already shown beside it). */
function setPhoneField(id, stored){
  const el = document.getElementById(id);
  if(!el) return;
  el.value = formatLocalPhone(phoneLocalDigits(stored));
  if(typeof refreshClears === 'function') refreshClears();
}
/* Returns '' when the number is fine, otherwise a message saying what is wrong. */
function phoneProblem(v){
  const raw = String(v||'').trim();
  if(!raw) return '';
  if(!/^\+?[\d\s\-().]+$/.test(raw)) return 'Phone number can only contain digits.';
  if(raw.startsWith('+') && !raw.replace(/\s/g,'').startsWith('+92')) return 'Only Pakistani numbers (+92) are supported.';
  const d = phoneLocalDigits(raw);
  if(!d) return 'Enter the number after +92, e.g. 300 1234567.';
  if(d.length < PHONE_DIGITS) return 'Phone number is too short — type exactly 10 digits after +92, e.g. 300 1234567.';
  if(d.length > PHONE_DIGITS) return 'Phone number is too long — type exactly 10 digits after +92, e.g. 300 1234567.';
  return '';
}
function samePhoneKey(a, b){
  const ka = phoneKey(a), kb = phoneKey(b);
  if(ka && ka === kb) return true;
  const la = phoneLocalDigits(a), lb = phoneLocalDigits(b);
  return !!la && la === lb;
}
/* Live formatting for a phone box: digits only, at most 10, a typed leading
   0 dropped, and "300 1234567" spacing added the moment the 3rd digit goes
   in. Backspace still works naturally: deleting back to 3 digits takes the
   space away with it instead of putting it straight back. The caret stays
   where it was relative to the digits, so editing in the middle works too. */
function guardPhoneInput(id){
  const el = document.getElementById(id);
  if(!el || el.dataset.phoneGuard) return;
  el.dataset.phoneGuard = '1';
  el.setAttribute('inputmode', 'numeric');
  el.removeAttribute('maxlength');   // a pasted "+92 300 1234567" must arrive whole to be tidied
  el.addEventListener('input', e=>{
    const before = el.value;
    const caret  = el.selectionStart == null ? before.length : el.selectionStart;
    const deleting = !!(e && e.inputType && e.inputType.startsWith('delete'));

    /* digits to the left of the caret, after the same tidying as the whole value */
    let d = phoneLocalDigits(before).slice(0, PHONE_DIGITS);
    const leftRaw = before.slice(0, caret);
    let left = leftRaw.replace(/\D/g,'');
    const dropped = before.replace(/\D/g,'').length - phoneLocalDigits(before).length;   // leading 0 / 92 removed
    left = Math.max(0, Math.min(d.length, left.length - dropped));

    let v = formatLocalPhone(d);
    if(d.length === 3 && !deleting) v += ' ';            // space appears with the 3rd digit
    if(v !== before) el.value = v;

    let pos = left + (left > 3 || (left === 3 && v.length > 3) ? 1 : 0);
    if(left === d.length) pos = v.length;                 // typing at the end stays at the end
    try{ el.setSelectionRange(pos, pos); }catch(err){}
  });
  el.addEventListener('blur', ()=>{
    const tidy = formatLocalPhone(phoneLocalDigits(el.value));
    if(tidy !== el.value){ el.value = tidy; el.dispatchEvent(new Event('change', {bubbles:true})); }
  });
}
