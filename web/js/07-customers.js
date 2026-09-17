/* Bookstore Manager - The customers tab
   ---------------------------------------------------------------------------
   Part of the app, split out of one long file so each area is readable on its
   own. These are plain scripts, not modules: they all share one global scope
   and are loaded in numbered order by index.html, so a name declared here is
   visible to every file after it. That is why the order must not be changed -
   and why nothing here may be renamed without checking the others.
*/

/* ---------- Customers ---------- */
function renderCustomers(){
  const tbody = document.getElementById('custTableBody');
  if(!tbody) return;
  const q = (document.getElementById('custSearch')?.value||'').toLowerCase();
  const rows = db.customers.filter(c=>!q || c.name.toLowerCase().includes(q) || (c.phone||'').includes(q)).map(c=>{
    const orders = db.sales.filter(s=>s.customerId===c.id);
    const totalSpent = orders.reduce((s,o)=>s+o.total,0);
    const bal = customerBalance(c.id);
    const balCell = isZero(bal) ? '<span class="muted">—</span>'
                  : bal > 0 ? '<strong class="low">' + money(bal) + '</strong>'
                            : '<span class="pill ok">' + money(-bal) + ' credit</span>';
    return `<tr data-cust-row="${c.id}">
      <td>${escapeHtml(c.name)}</td>
      <td>${escapeHtml(c.phone||'-')}</td>
      <td>${money(totalSpent)}</td>
      <td>${orders.length}</td>
      <td>${balCell}</td>
      <td class="nowrap">
        <a class="link-btn" onclick="viewCustomerHistory('${attrStr(c.id)}')">View Purchases</a>
        ${bal > 0.005 ? `<button class="small btn" onclick="openPayModal('${attrStr(c.id)}')">Receive Payment</button>` : ''}
      </td>
    </tr>`;
  });
  tbody.innerHTML = rows.join('') || '<tr><td colspan="6" class="muted">No customers yet — they\'re added automatically when you complete a sale with a name.</td></tr>';
  populateBillingBookList();
}

function viewCustomerHistory(customerId){
  const c = db.customers.find(x=>x.id===customerId);
  if(!c) return;
  const cur = db.settings.currency;
  const orders = db.sales
    .filter(s=>s.customerId===customerId)
    .sort((a,b)=>new Date(b.date)-new Date(a.date));

  if(orders.length===0){ toast('No purchases yet for '+c.name); return; }

  // one purchase -> go straight to its receipt
  if(orders.length===1){ showReceipt(orders[0]); return; }

  // close any panel that is already open
  const panelId = 'cust-exp-'+customerId;
  const already = document.getElementById(panelId);
  document.querySelectorAll('#custTableBody tr.expand-row').forEach(r=>r.remove());
  if(already) return;   // second click collapses it

  const anchor = document.querySelector('#custTableBody tr[data-cust-row="'+customerId+'"]');
  if(!anchor) return;

  const tr = document.createElement('tr');
  tr.className = 'expand-row';
  tr.id = panelId;
  tr.innerHTML = `<td colspan="6">
    <div class="muted" style="margin-bottom:8px;">${escapeHtml(c.name)} — ${orders.length} purchases · ${money(orders.reduce((t,o)=>t+o.total,0))} total</div>
    <div class="table-wrap"><table>
      <thead><tr><th>Receipt #</th><th>Date</th><th>Items</th><th>Total</th><th></th></tr></thead>
      <tbody>
        ${orders.map(o=>`<tr>
          <td>#${escapeHtml(String(o.receiptNo))}</td>
          <td>${new Date(o.date).toLocaleDateString()} ${new Date(o.date).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})}</td>
          <td>${o.items.reduce((n,i)=>n+i.qty,0)}</td>
          <td>${money(o.total)}</td>
          <td><button class="small btn secondary" onclick="reprintSale('${attrStr(o.receiptNo)}')">View Receipt</button></td>
        </tr>`).join('')}
      </tbody>
    </table></div>
  </td>`;
  anchor.insertAdjacentElement('afterend', tr);
}

function renderInventory(){
  const q = (document.getElementById('invSearch')?.value||'').toLowerCase();
  const catFilter = document.getElementById('invCategoryFilter')?.value||'';
  const tbody = document.getElementById('invTableBody');
  tbody.innerHTML='';
  populateCategoryOptions();
  const filtered = db.books.filter(b=>
    (!q || b.title.toLowerCase().includes(q) || (b.author||'').toLowerCase().includes(q) || (b.isbn||'').toLowerCase().includes(q))
    && (!catFilter || b.category===catFilter)
  ).sort((a,b)=>a.title.localeCompare(b.title));

  filtered.forEach(b=>{
    const low = isLowStock(b);
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${escapeHtml(b.title)}</td>
      <td>${escapeHtml(b.author||'-')}</td>
      <td>${escapeHtml(b.category||'-')}</td>
      <td>${money(b.price)}</td>
      <td class="${low?'low':''}">${b.stock}${low?' ⚠':''}</td>
      <td>
        <button class="small btn secondary" onclick="editBook('${attrStr(b.id)}')">Edit</button>
        <button class="small btn danger" onclick="deleteBook('${attrStr(b.id)}')">Delete</button>
      </td>`;
    tbody.appendChild(tr);
  });
  document.getElementById('invSummary').textContent = `${db.books.length} titles • ${db.books.reduce((s,b)=>s+b.stock,0)} units in stock`;
  renderDashboard();
}

function populateBillingBookList(){
  const dl = document.getElementById('allBooksList');
  if(dl) dl.innerHTML = db.books.map(b=>`<option value="${escapeHtml(b.title)}">`).join('');
  const supSel = document.getElementById('purSupplier');
  if(supSel){
    const cur = supSel.value;
    supSel.innerHTML = '<option value="">-- none --</option>' + db.suppliers.map(s=>`<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('');
    supSel.value = cur;
  }
}

