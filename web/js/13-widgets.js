/* Bookstore Manager - Theme, the clear (x) buttons, and responsive tables
   ---------------------------------------------------------------------------
   Part of the app, split out of one long file so each area is readable on its
   own. These are plain scripts, not modules: they all share one global scope
   and are loaded in numbered order by index.html, so a name declared here is
   visible to every file after it. That is why the order must not be changed -
   and why nothing here may be renamed without checking the others.
*/

/* ---------- Theme (light / dark) ---------- */
/* Light unless this device has explicitly been switched to dark. The
   operating system's own setting is deliberately not consulted — a shop
   counter should not change colour because Windows decided it was evening. */
function currentScheme(){
  return document.documentElement.classList.contains('theme-dark') ? 'dark' : 'light';
}
function paintThemeButton(){
  const btn = document.getElementById('themeBtn');
  if(!btn) return;
  const dark = currentScheme() === 'dark';
  btn.textContent = dark ? '☀️' : '🌙';
  const label = dark ? 'Switch to light theme' : 'Switch to dark theme';
  btn.setAttribute('aria-label', label);
  btn.title = label;
}
function toggleTheme(){
  const next = currentScheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.classList.toggle('theme-dark', next === 'dark');
  document.documentElement.classList.toggle('theme-light', next === 'light');
  const m = document.querySelector('meta[name="color-scheme"]'); if(m) m.content = next;
  const t = document.querySelector('meta[name="theme-color"]'); if(t) t.content = next === 'dark' ? '#0a1722' : '#fafafa';
  try{ localStorage.setItem('color-scheme', next); }catch(e){}
  paintThemeButton();
}

/* ==========================================================================
   CLEAR (×) BUTTONS
   --------------------------------------------------------------------------
   Every field you can type into gets a small cross to empty it in one click.
   Deliberately NOT given one:
     · checkboxes, radios and the logo file picker — there is nothing to clear
     · fixed-choice dropdowns (payment method, paper size, refund type) —
       emptying them would leave the bill in a state it cannot be saved in.
       A dropdown that has a real "nothing" option, like All Categories, does
       get one, and the cross puts it back to that.
     · the quantity steppers in the bill lines and the returns table — the
       cross would crowd a 76px box, and removing a line is what the ✕ beside
       it is already for.
   Clearing fires the same input and change events typing does, so every
   screen that watches a field reacts exactly as if you had deleted it by hand.
   ========================================================================== */

const CLEAR_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const CLEAR_SKIP_TYPES = new Set(['file','checkbox','radio','hidden','submit','button','image','range','color']);

function clearableFields(){
  return [...document.querySelectorAll('input, select, textarea')].filter(el=>{
    if(el.dataset.noClear === '1') return false;
    if(el.closest('.cart-line') || el.closest('#returnBody')) return false;
    if(el.tagName === 'INPUT' && CLEAR_SKIP_TYPES.has((el.getAttribute('type')||'text').toLowerCase())) return false;
    // a dropdown only gets one if "nothing chosen" is a state it actually has
    if(el.tagName === 'SELECT') return [...el.options].some(o => o.value === '');
    return true;
  });
}

function enhanceClears(){
  clearableFields().forEach(el=>{
    if(el.dataset.clearReady === '1') return;
    el.dataset.clearReady = '1';

    const combo = el.closest('.combo');
    const type = (el.getAttribute('type')||'').toLowerCase();
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'field-clear';
    btn.tabIndex = -1;
    btn.title = 'Clear';
    btn.setAttribute('aria-label', 'Clear this field');
    btn.innerHTML = CLEAR_ICON;

    el.classList.add('has-clear');
    if(combo){
      btn.classList.add('past-toggle');
      combo.appendChild(btn);
    } else {
      /* A dropdown's arrow is painted by the browser at the far right and will
         not move, so the cross goes to the left of it. A date field's calendar
         button does follow the padding, so there the cross can sit flush at
         the edge like every other field and the calendar tucks in beside it. */
      if(el.tagName === 'SELECT') btn.classList.add('past-native');
      if(el.tagName === 'TEXTAREA') btn.classList.add('at-top');
      const wrap = document.createElement('span');
      wrap.className = 'field-clear-wrap';
      el.parentNode.insertBefore(wrap, el);
      wrap.appendChild(el);
      wrap.appendChild(btn);
    }

    // mousedown would blur the field first, which closes a combo before the click lands
    btn.addEventListener('mousedown', e => e.preventDefault());
    btn.addEventListener('click', ()=>{
      el.value = '';
      el.dispatchEvent(new Event('input',  {bubbles:true}));
      el.dispatchEvent(new Event('change', {bubbles:true}));
      try{ el.focus(); }catch(e){}
      refreshClears();
    });
    el._clearBtn = btn;
  });
  refreshClears();
}

function refreshClears(){
  document.querySelectorAll('[data-clear-ready="1"]').forEach(el=>{
    const btn = el._clearBtn;
    if(!btn) return;
    btn.classList.toggle('show', String(el.value || '') !== '' && !el.disabled && !el.readOnly);
  });
}

document.addEventListener('input',  refreshClears);
document.addEventListener('change', refreshClears);

/* ---------- Tables ----------
   Copies each column's header onto its cells so narrow screens can show the
   tables as labelled cards, and keeps the table roles intact while they do. */
function decorateTables(){
  document.querySelectorAll('.table-wrap table').forEach(table=>{
    const heads = [...table.querySelectorAll('thead th')].map(th=>th.textContent.trim());
    table.setAttribute('role','table');
    table.querySelectorAll('thead, tbody, tfoot').forEach(g=>g.setAttribute('role','rowgroup'));
    table.querySelectorAll('tr').forEach(tr=>tr.setAttribute('role','row'));
    table.querySelectorAll('th').forEach(th=>th.setAttribute('role','columnheader'));
    table.querySelectorAll('tbody tr').forEach(tr=>{
      [...tr.children].forEach((td,i)=>{
        td.setAttribute('role','cell');
        td.setAttribute('data-label', td.colSpan > 1 ? '' : (heads[i] || ''));
      });
    });
  });
}
let tableDecorTimer = null;
new MutationObserver(()=>{
  clearTimeout(tableDecorTimer);
  tableDecorTimer = setTimeout(decorateTables, 0);
}).observe(document.body, {childList:true, subtree:true});

