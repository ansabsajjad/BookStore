/* Bookstore Manager - Sales history and its filters
   ---------------------------------------------------------------------------
   Part of the app, split out of one long file so each area is readable on its
   own. These are plain scripts, not modules: they all share one global scope
   and are loaded in numbered order by index.html, so a name declared here is
   visible to every file after it. That is why the order must not be changed -
   and why nothing here may be renamed without checking the others.
*/

/* ---------- Sales History ---------- */
/* The range picker above the table (All time · Today · 7 Days · 30 Days ·
   1 Year · Custom) and the search box decide what is listed, totalled and
   exported. Search matches the receipt number, the customer's name, his
   phone (any way it is written) or a book on the bill. */
function getFilteredSales(){
  const b = rangeBounds('sales');
  const q = (document.getElementById('salesSearch')?.value || '').trim().toLowerCase();
  const qCode = q.replace(/[\s#]/g, '');
  const qPhone = q.replace(/\D/g, '').replace(/^(0092|92|0)/, '');
  return db.sales.filter(s => {
    if(!inBounds(b, s.date)) return false;
    if(!q) return true;
    if(String(s.receiptNo).toLowerCase().replace(/\s/g,'').includes(qCode)) return true;
    if(String(s.customer || '').toLowerCase().includes(q)) return true;
    if(qPhone.length >= 3 && phoneLocalDigits(s.phone).includes(qPhone)) return true;
    return (s.items || []).some(it => String(it.title || '').toLowerCase().includes(q));
  });
}

function clearSalesFilter(){
  document.getElementById('salesFrom').value='';
  document.getElementById('salesTo').value='';
  const q = document.getElementById('salesSearch'); if(q) q.value = '';
  resetPage('sales');
  setRange('sales', 'all');
}

/* A CSV that opens cleanly in Excel:
     · every field quoted, so commas in dates or names never split a column;
     · dates as 2026-10-21 17:09 (no comma, sorts correctly);
     · phones as 0300 1234567, which Excel keeps as text;
     · anything starting with = + - @ gets a leading apostrophe, so a name like
       "=HYPERLINK(...)" is shown as text and never run as a formula;
     · a byte-order mark so Urdu names come through intact. */
function csvCell(v){
  let s = v == null ? '' : String(v);
  if(/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}
function csvDate(iso){
  const d = new Date(iso);
  if(isNaN(d)) return '';
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth()+1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function csvPhone(v){
  const d = phoneLocalDigits(v);
  if(!d) return '';
  return d.length === 10 ? '0' + d.slice(0,3) + ' ' + d.slice(3) : '0' + d;
}
function buildSalesCSV(rows){
  const idx = ledgerIndex();
  const st = ledgerState();
  const header = ['Receipt #','Date','Customer','Phone','Items','Subtotal','Discount','Tax','Total','Payment method','Status','Returned'];
  const lines = [header.map(csvCell).join(',')];
  rows.forEach(s=>{
    const itemsStr = (s.items||[]).map(i=>`${i.title} x${i.qty}`).join('; ');
    const entry = idx.get(s.id);
    const returned = round2((st.returnsBySale.get(s.id) || []).reduce((t,r)=>t+r.amount, 0));
    lines.push([
      s.receiptNo, csvDate(s.date), s.customer || '', csvPhone(s.phone), itemsStr,
      (Number(s.subtotal)||0).toFixed(2), (Number(s.discAmt)||0).toFixed(2), (Number(s.taxAmt)||0).toFixed(2),
      (Number(s.total)||0).toFixed(2), s.payment || '', entry ? entry.status.label : 'Paid', returned ? returned.toFixed(2) : ''
    ].map(csvCell).join(','));
  });
  return '﻿' + lines.join('\r\n');
}

function exportSalesCSV(){
  const rows = getFilteredSales().sort((a,b)=>new Date(a.date)-new Date(b.date));
  if(rows.length===0){ toast('No sales in this range'); return; }
  const blob = new Blob([buildSalesCSV(rows)], {type:'text/csv;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href=url;
  a.download = 'sales-' + (rangeState.sales === 'all' ? 'all' : rangeState.sales) + '-' + dateInputValue(new Date()) + '.csv';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url), 2000);
}

function renderSales(){ requestView('sales'); requestView('dashboard'); }
function _renderSales(){
  const tbody = document.getElementById('salesTableBody');
  if(!tbody) return;
  const filtered = getFilteredSales();
  const sorted = [...filtered].sort((a,b)=>new Date(b.date)-new Date(a.date));
  const idx = ledgerIndex();
  const st = ledgerState();
  tbody.innerHTML = sorted.slice(0, pageLimit('sales')).map(s=>{
    const entry = idx.get(s.id);
    const status = entry ? entry.status : { label:'Paid', cls:'ok' };
    const outstanding = entry ? entry.outstanding : 0;
    const returned = round2((st.returnsBySale.get(s.id) || []).reduce((t,r)=>t+r.amount,0));
    return `<tr>
      <td>#${escapeHtml(String(s.receiptNo))}</td>
      <td>${new Date(s.date).toLocaleDateString()} ${new Date(s.date).toLocaleTimeString()}</td>
      <td>${escapeHtml(s.customer)}</td>
      <td>${(s.items||[]).reduce((n,i)=>n+i.qty,0)} items${returned?' <span class="muted">· '+money(returned)+' returned</span>':''}</td>
      <td>${money(s.total)}</td>
      <td><span class="pill ${status.cls}">${escapeHtml(status.label)}</span>${outstanding>0.005?'<div class="muted">'+money(outstanding)+' open</div>':''}<div class="muted">${escapeHtml(s.payment||'')}</div></td>
      <td class="nowrap">
        <button class="small btn secondary" onclick="reprintSale('${attrStr(s.receiptNo)}')">Reprint</button>
        <button class="small btn secondary" onclick="openReturnModal('${attrStr(s.id)}')">Return</button>
        ${s.customerId?`<button class="small btn" onclick="openPayModal('${attrStr(s.customerId)}')">Payment</button>`:''}
      </td>
    </tr>`;
  }).join('') + moreRowHTML('sales', sorted.length, 7)
    || `<tr><td colspan="7" class="muted">${db.sales.length ? 'No sales match this range or search.' : 'No sales yet.'}</td></tr>`;

  /* Totals for the range. Returns are counted by the day they came back —
     the same rule as the Dashboard — so both screens agree for any range. */
  const totalRevenue = round2(filtered.reduce((t,x)=>t+(x.total||0),0));
  const b = rangeBounds('sales');
  const searching = !!(document.getElementById('salesSearch')?.value || '').trim();
  const ids = new Set(filtered.map(x => x.id));
  const returnedHere = round2(db.returns
    .filter(r => inBounds(b, r.date) && (!searching || ids.has(r.saleId)))
    .reduce((t,r)=>t+r.amount,0));
  document.getElementById('salesSummary').textContent =
    `${filtered.length} sales • ${moneyText(totalRevenue)} billed`
    + (returnedHere ? ` • ${moneyText(returnedHere)} returned • ${moneyText(round2(totalRevenue - returnedHere))} net` : '')
    + ' (' + rangeLabel('sales') + (searching ? ', filtered' : '') + ')';
}
registerView('sales', 'sales', _renderSales);
