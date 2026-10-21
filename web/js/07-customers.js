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
        <button class="small btn secondary" onclick="openCustomerModal('${attrStr(c.id)}')">Edit</button>
        <button class="small btn danger" onclick="deleteCustomer('${attrStr(c.id)}')">Delete</button>
        <a class="link-btn" onclick="viewCustomerHistory('${attrStr(c.id)}')">View Purchases</a>
        ${bal > 0.005 ? `<button class="small btn" onclick="openPayModal('${attrStr(c.id)}')">Receive Payment</button>` : ''}
      </td>
    </tr>`;
  });
  tbody.innerHTML = rows.join('') || '<tr><td colspan="6" class="muted">No customers yet — use + Add Customer, or they\'re added automatically when you complete a sale with a name.</td></tr>';
  populateBillingBookList();
}

/* ---------- Add / Edit customer ----------
   Same record billing creates on its own, so a customer added here is picked
   up at the till by phone (or by name when no phone is given). Phone numbers
   are compared in one form, so "0300-1234567", "0300 1234567" and
   "+92 300 1234567" are the same number. */
let editingCustomerId = null;
let savingCustomer = false;

function openCustomerModal(customerId){
  const c = customerId ? db.customers.find(x => x.id === customerId) : null;
  if(customerId && !c){ toast('Customer not found'); return; }
  editingCustomerId = c ? c.id : null;
  document.getElementById('custModalTitle').textContent = c ? 'Edit Customer' : 'Add Customer';
  document.getElementById('custFormSave').textContent  = c ? 'Save Changes' : 'Save Customer';
  document.getElementById('custFormName').value  = c ? c.name : '';
  setPhoneField('custFormPhone', c ? (c.phone || '') : '');
  document.getElementById('custFormEmail').value = c ? (c.email || '') : '';
  const credit = document.getElementById('custFormCreditDays');
  credit.value = c && c.creditDays != null ? c.creditDays : '';
  credit.placeholder = 'Store default (' + (db.settings.creditDays != null ? db.settings.creditDays : 14) + ' days)';
  /* Credit days need the credit migration; without it the column does not exist. */
  document.getElementById('custFormCreditWrap').style.display = creditSchemaOk ? '' : 'none';
  document.getElementById('custFormError').textContent = '';
  document.getElementById('cust-modal').classList.add('show');
  setTimeout(() => document.getElementById('custFormName').focus(), 0);
  if(typeof refreshClears === 'function') refreshClears();
}

function closeCustomerModal(){
  document.getElementById('cust-modal').classList.remove('show');
  editingCustomerId = null;
}

async function saveCustomer(){
  if(savingCustomer) return;
  const err   = document.getElementById('custFormError');
  const name  = document.getElementById('custFormName').value.trim().replace(/\s+/g,' ');
  const phone = phoneFromField('custFormPhone');
  const email = document.getElementById('custFormEmail').value.trim();
  const creditRaw = document.getElementById('custFormCreditDays').value.trim();
  err.textContent = '';

  if(!name){ err.textContent = 'Enter the customer\'s name.'; document.getElementById('custFormName').focus(); return; }
  const phoneErr = phoneProblem(phone);
  if(phoneErr){ err.textContent = phoneErr; document.getElementById('custFormPhone').focus(); return; }
  if(email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){ err.textContent = 'That email address does not look right.'; document.getElementById('custFormEmail').focus(); return; }
  let creditDays = null;
  if(creditSchemaOk && creditRaw !== ''){
    creditDays = parseInt(creditRaw, 10);
    if(!isFinite(creditDays) || creditDays < 0 || creditDays > 3650){ err.textContent = 'Credit days must be a whole number from 0 to 3650.'; return; }
  }

  const others = db.customers.filter(c => c.id !== editingCustomerId);
  if(phone){
    const clash = others.find(c => samePhoneKey(c.phone, phone));
    if(clash){ err.textContent = clash.name + ' already has this phone number.'; return; }
  } else {
    const clash = others.find(c => !c.phone && c.name.toLowerCase() === name.toLowerCase());
    if(clash){ err.textContent = 'A customer called ' + clash.name + ' with no phone already exists — add a phone number to tell them apart.'; return; }
  }

  savingCustomer = true;
  try{
    let c = editingCustomerId ? db.customers.find(x => x.id === editingCustomerId) : null;
    const isNew = !c;
    if(isNew){
      c = { id: uid(), name, phone, email, creditDays };
      db.customers.push(c);
    } else {
      c.name = name; c.phone = phone; c.email = email;
      if(creditSchemaOk) c.creditDays = creditDays;
    }
    db.customers.sort((a,b) => a.name.localeCompare(b.name));
    await mutate('customers', 'upsert', customerRow(c));
    closeCustomerModal();
    renderCustomers();
    renderDues();
    toast(isNew ? 'Customer added — ' + name : 'Customer updated — ' + name);
  } finally {
    savingCustomer = false;
  }
}

/* ---------- Delete customer ----------
   Only a customer with no history at all can be deleted. Anything else would
   change the books:
     - money still owed           -> the dues and "Money Owed to You" would drop it
     - credit held on account     -> money the shop owes him would vanish
     - bills                      -> his purchases would lose their link to him
     - payments                   -> the database deletes them WITH the customer,
                                     so revenue collected would disappear
     - returns                    -> refunds would lose their link to him
   Every reason that applies is listed, so the user knows exactly what to clear. */
function customerDeleteBlockers(customerId){
  const reasons = [];
  const L = customerLedger(customerId);
  const owes = round2(L.outstanding - L.credit);
  if(owes > 0.005) reasons.push('Has <b>' + money(owes) + '</b> in uncleared dues' + (L.open && L.open.length ? ' across ' + L.open.length + ' bill' + (L.open.length === 1 ? '' : 's') : '') + '. Receive the payment first.');
  if(owes < -0.005) reasons.push('Has <b>' + money(-owes) + '</b> credit on account that the shop still owes.');
  const bills = db.sales.filter(s => s.customerId === customerId);
  if(bills.length) reasons.push('Has <b>' + bills.length + ' bill' + (bills.length === 1 ? '' : 's') + '</b> (' + money(bills.reduce((t,s) => t + (s.total||0), 0)) + ') in Sales History. Deleting would unlink them from this customer.');
  const pays = db.payments.filter(p => p.customerId === customerId);
  if(pays.length) reasons.push('Has <b>' + pays.length + ' payment record' + (pays.length === 1 ? '' : 's') + '</b> (' + money(pays.reduce((t,p) => t + (p.amount||0), 0)) + '). These would be erased and change your revenue and dues figures.');
  const rets = db.returns.filter(r => r.customerId === customerId);
  if(rets.length) reasons.push('Has <b>' + rets.length + ' return' + (rets.length === 1 ? '' : 's') + '</b> on record.');
  return reasons;
}

async function deleteCustomer(customerId){
  const c = db.customers.find(x => x.id === customerId);
  if(!c){ toast('Customer not found'); return; }

  const reasons = customerDeleteBlockers(customerId);
  if(reasons.length){
    await askConfirm({
      kind: 'neutral',
      title: 'Can\'t delete ' + c.name,
      message: 'This customer can\'t be deleted because it would change your records:'
             + '<ul style="margin:8px 0 0; padding-left:18px; text-align:left;">'
             + reasons.map(r => '<li style="margin:4px 0;">' + r + '</li>').join('')
             + '</ul>',
      confirmText: 'OK',
      alertOnly: true
    });
    return;
  }

  const ok = await askConfirm({
    title: 'Delete this customer?',
    message: '<b>' + escapeHtml(c.name) + '</b>' + (c.phone ? ' (' + escapeHtml(c.phone) + ')' : '')
           + ' has no bills, payments or dues, and will be removed from your customer list.',
    confirmText: 'Delete customer'
  });
  if(!ok) return;
  /* checked again: a sale could have been rung up for him while the dialog was open */
  if(customerDeleteBlockers(customerId).length){ toast(c.name + ' now has activity and can\'t be deleted'); renderCustomers(); return; }

  db.customers = db.customers.filter(x => x.id !== customerId);
  await mutate('customers', 'delete', { id: customerId });
  document.querySelectorAll('#custTableBody tr.expand-row').forEach(r => r.remove());
  renderCustomers();
  renderDues();
  toast('Customer deleted — ' + c.name);
}

/* Backdrop click, Escape and Enter for the customer sheet. */
(()=>{
  const m = document.getElementById('cust-modal');
  if(!m) return;
  m.addEventListener('click', e => { if(e.target.id === 'cust-modal') closeCustomerModal(); });
  /* Say what is wrong with the phone as soon as the box is left, not only on Save. */
  document.getElementById('custFormPhone')?.addEventListener('blur', e => {
    const msg = phoneProblem(phoneFromField('custFormPhone'));
    const box = document.getElementById('custFormError');
    if(msg) box.textContent = msg; else if(/phone|number|digits|\+/i.test(box.textContent)) box.textContent = '';
  });
  m.addEventListener('keydown', e => { if(e.key === 'Enter' && e.target.tagName === 'INPUT'){ e.preventDefault(); saveCustomer(); } });
  document.addEventListener('keydown', e => { if(e.key === 'Escape' && m.classList.contains('show')) closeCustomerModal(); });
})();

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

