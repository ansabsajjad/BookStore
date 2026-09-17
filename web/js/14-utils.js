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
function money(n){ return db.settings.currency + fmtAmount(n); }

function escapeHtml(str){
  if(!str) return '';
  return str.replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
}

