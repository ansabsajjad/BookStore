/* Bookstore Manager - Sales history and its filters
   ---------------------------------------------------------------------------
   Part of the app, split out of one long file so each area is readable on its
   own. These are plain scripts, not modules: they all share one global scope
   and are loaded in numbered order by index.html, so a name declared here is
   visible to every file after it. That is why the order must not be changed -
   and why nothing here may be renamed without checking the others.
*/

/* ---------- Sales History ---------- */
function getFilteredSales(){
  const from = document.getElementById('salesFrom')?.value;
  const to = document.getElementById('salesTo')?.value;
  return db.sales.filter(s=>{
    const d = new Date(s.date);
    if(from && d < new Date(from+'T00:00:00')) return false;
    if(to && d > new Date(to+'T23:59:59')) return false;
    return true;
  });
}

function clearSalesFilter(){
  document.getElementById('salesFrom').value='';
  document.getElementById('salesTo').value='';
  renderSales();
  refreshClears();
}

function exportSalesCSV(){
  const rows = getFilteredSales().sort((a,b)=>new Date(a.date)-new Date(b.date));
  if(rows.length===0){ toast('No sales in this range'); return; }
  const header = ['Receipt #','Date','Customer','Phone','Items','Subtotal','Discount','Tax','Total','Payment'];
  const lines = [header.join(',')];
  rows.forEach(s=>{
    const itemsStr = s.items.map(i=>`${i.title} x${i.qty}`).join('; ').replace(/"/g,"'");
    lines.push([
      s.receiptNo, new Date(s.date).toLocaleString(), `"${(s.customer||'').replace(/"/g,"'")}"`,
      s.phone||'', `"${itemsStr}"`, s.subtotal.toFixed(2), s.discAmt.toFixed(2),
      s.taxAmt.toFixed(2), s.total.toFixed(2), s.payment
    ].join(','));
  });
  const blob = new Blob([lines.join('\n')], {type:'text/csv'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href=url;
  a.download = 'sales-'+new Date().toISOString().slice(0,10)+'.csv';
  a.click();
  URL.revokeObjectURL(url);
}

function renderSales(){
  const tbody = document.getElementById('salesTableBody');
  tbody.innerHTML='';
  const filtered = getFilteredSales();
  const sorted = [...filtered].sort((a,b)=>new Date(b.date)-new Date(a.date));
  const idx = ledgerIndex();
  sorted.forEach(s=>{
    const entry = idx.get(s.id);
    const st = entry ? entry.status : { label:'Paid', cls:'ok' };
    const outstanding = entry ? entry.outstanding : 0;
    const returned = db.returns.filter(r=>r.saleId===s.id).reduce((t,r)=>t+r.amount,0);
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>#${s.receiptNo}</td>
      <td>${new Date(s.date).toLocaleDateString()} ${new Date(s.date).toLocaleTimeString()}</td>
      <td>${escapeHtml(s.customer)}</td>
      <td>${s.items.reduce((n,i)=>n+i.qty,0)} items${returned?' <span class="muted">· '+money(returned)+' returned</span>':''}</td>
      <td>${money(s.total)}</td>
      <td><span class="pill ${st.cls}">${escapeHtml(st.label)}</span>${outstanding>0.005?'<div class="muted">'+money(outstanding)+' open</div>':''}</td>
      <td class="nowrap">
        <button class="small btn secondary" onclick="reprintSale('${attrStr(s.receiptNo)}')">Reprint</button>
        <button class="small btn secondary" onclick="openReturnModal('${attrStr(s.id)}')">Return</button>
        ${s.customerId?`<button class="small btn" onclick="openPayModal('${attrStr(s.customerId)}')">Payment</button>`:''}
      </td>
    `;
    tbody.appendChild(tr);
  });
  const totalRevenue = filtered.reduce((s,x)=>s+x.total,0);
  const ids = new Set(filtered.map(s=>s.id));
  const returnedHere = round2(db.returns.filter(r=>ids.has(r.saleId)).reduce((t,r)=>t+r.amount,0));
  document.getElementById('salesSummary').textContent =
    `${filtered.length} sales • ${money(totalRevenue)} billed`
    + (returnedHere ? ` • ${money(returnedHere)} returned • ${money(round2(totalRevenue - returnedHere))} net` : '')
    + ' (in current filter)';
  renderDashboard();
}


