/* Bookstore Manager - Dues, payments and returns
   ---------------------------------------------------------------------------
   Part of the app, split out of one long file so each area is readable on its
   own. These are plain scripts, not modules: they all share one global scope
   and are loaded in numbered order by index.html, so a name declared here is
   visible to every file after it. That is why the order must not be changed -
   and why nothing here may be renamed without checking the others.
*/

/* ==========================================================================
   CREDIT, DUES AND RETURNS
   --------------------------------------------------------------------------
   Nothing here stores "how much has been paid" as a number that gets edited.
   Every event is its own row — a bill, a payment, a return — and what a
   customer owes is worked out by adding them up. Two rows can never disagree
   about a running total, which is what makes this safe when the till has been
   offline and replays a queue of changes later.

   Payments and returns always settle the OLDEST unpaid bill first.
   ========================================================================== */

const DAY_MS = 86400000;

function round2(n){ return Math.round((Number(n)||0) * 100) / 100; }
function isZero(n){ return Math.abs(Number(n)||0) < 0.005; }

function today0(){ const d = new Date(); d.setHours(0,0,0,0); return d; }
function dateOnly(v){ if(!v) return null; const d = new Date(v); if(isNaN(d)) return null; d.setHours(0,0,0,0); return d; }
function isoDate(d){ const p = n => String(n).padStart(2,'0'); return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate()); }
function addDays(d, n){ const x = new Date(d.getTime()); x.setDate(x.getDate()+n); return x; }
function fmtDate(v){ const d = dateOnly(v); return d ? d.toLocaleDateString(undefined,{day:'2-digit',month:'short',year:'numeric'}) : '—'; }
function daysUntil(v){ const d = dateOnly(v); return d ? Math.round((d - today0())/DAY_MS) : null; }

/* How long this customer gets by default. His own term wins over the store's. */
function creditDaysFor(customer){
  const own = customer && customer.creditDays;
  const n = (own != null && own !== '') ? Number(own) : Number(db.settings.creditDays);
  return isFinite(n) && n >= 0 ? n : 14;
}
function defaultDueDate(customer){ return isoDate(addDays(today0(), creditDaysFor(customer))); }

/* ---------- Worked out once, reused until the data changes ----------
   Balances used to be recalculated from scratch for every row of every table
   — every sale checked against every payment and return — several times per
   sale. Now the lookups are built once per change of data (dataVersion, see
   02-storage.js) and each customer's ledger is kept until something moves. */
let _ledgerCache = null;
function ledgerState(){
  const key = dataVersion + '|' + db.sales.length + '|' + db.payments.length + '|' + db.returns.length
            + '|' + db.customers.length + '|' + isoDate(today0()) + '|' + db.settings.reminderDays;
  const c = _ledgerCache;
  if(c && c.key === key && c.sales === db.sales && c.payments === db.payments && c.returns === db.returns && c.customers === db.customers) return c;
  const push = (m, k, v) => { if(k == null) return; const a = m.get(k); if(a) a.push(v); else m.set(k, [v]); };
  const paidSales = new Set(), returnsBySale = new Map(), paymentsByCustomer = new Map(),
        ledgerReturnsByCustomer = new Map(), salesByCustomer = new Map();
  db.payments.forEach(p => { if(p.saleId) paidSales.add(p.saleId); push(paymentsByCustomer, p.customerId, p); });
  db.returns.forEach(r => { push(returnsBySale, r.saleId, r); if(r.refundMode === 'ledger') push(ledgerReturnsByCustomer, r.customerId, r); });
  db.sales.forEach(s => push(salesByCustomer, s.customerId, s));
  _ledgerCache = { key, sales:db.sales, payments:db.payments, returns:db.returns, customers:db.customers,
                   paidSales, returnsBySale, paymentsByCustomer, ledgerReturnsByCustomer, salesByCustomer,
                   ledgers:new Map(), receivables:null, ledgerIdx:null };
  return _ledgerCache;
}

/* A sale joins the receivables ledger only if it was rung up to a named
   customer AND something has been recorded against it — a due date, a payment
   or a return. Sales made before this feature existed have none of those, so
   they stay exactly as they were instead of suddenly reading as unpaid. */
function isLedgerSale(s){
  if(!s.customerId) return false;
  if(s.dueDate) return true;
  const st = ledgerState();
  return st.paidSales.has(s.id) || st.returnsBySale.has(s.id);
}

/* A bill with no due date and no payment recorded against it was settled in
   full at the till (bills from before the credit feature, or rung up while it
   was switched off). Such a bill only enters the ledger because something came
   back on it, and it must not suddenly read as owed: it starts settled, and a
   return taken onto the account becomes credit. */
function settledAtTill(s){ return !s.dueDate && !ledgerState().paidSales.has(s.id); }

/* The whole position for one customer: every bill with what is still open on
   it, plus any credit left over after the oldest bills have been settled. */
function customerLedger(customerId){
  const st = ledgerState();
  const memo = st.ledgers.get(customerId);
  if(memo) return memo;
  let tillPaid = 0;
  const bills = (st.salesByCustomer.get(customerId) || [])
    .filter(isLedgerSale)
    .sort((a,b) => new Date(a.date) - new Date(b.date))
    .map(s => {
      const paidHere = settledAtTill(s);
      if(paidHere) tillPaid += s.total;
      return { sale:s, gross: s.total, outstanding: paidHere ? 0 : s.total, paidAtTill: paidHere };
    });

  const received = round2((st.paymentsByCustomer.get(customerId) || []).reduce((t,p) => t + p.amount, 0));
  const returned = round2((st.ledgerReturnsByCustomer.get(customerId) || []).reduce((t,r) => t + r.amount, 0));

  let credit = round2(received + returned);
  for(const b of bills){
    const use = Math.min(credit, b.outstanding);
    b.outstanding = round2(b.outstanding - use);
    credit = round2(credit - use);
  }

  const outstanding = round2(bills.reduce((t,b) => t + b.outstanding, 0));
  const L = {
    bills, received, returned, credit,
    outstanding,
    settledAtTill: round2(tillPaid),
    billed: round2(bills.reduce((t,b) => t + b.gross, 0)),
    open: bills.filter(b => !isZero(b.outstanding))
  };
  st.ledgers.set(customerId, L);
  return L;
}

/* What a customer owes right now. Negative means the store owes him. */
function customerBalance(customerId){
  const L = customerLedger(customerId);
  return round2(L.outstanding - L.credit);
}

function dueStatus(bill){
  if(isZero(bill.outstanding)) return { key:'paid', label:'Paid', cls:'ok' };
  const due = bill.sale.dueDate;
  if(!due) return { key:'open', label:'Unpaid', cls:'warn', days:null };
  const d = daysUntil(due);
  if(d < 0)  return { key:'overdue', label: (-d) + ' day' + (d === -1 ? '' : 's') + ' overdue', cls:'bad', days:d };
  if(d === 0) return { key:'today', label:'Due today', cls:'bad', days:d };
  if(d <= Number(db.settings.reminderDays || 0)) return { key:'soon', label:'Due in ' + d + ' day' + (d === 1 ? '' : 's'), cls:'warn', days:d };
  return { key:'open', label:'Due ' + fmtDate(due), cls:'', days:d };
}

/* Every customer with something outstanding or something on credit, plus a
   flat list of the individual bills that need chasing. Recomputed on every
   render and entirely from local data, so it works with no connection. */
function receivables(){
  const st = ledgerState();
  if(st.receivables) return st.receivables;
  const customers = [], alerts = [];
  let totalOutstanding = 0, overdue = 0, dueSoon = 0, creditHeld = 0;

  db.customers.forEach(c => {
    const L = customerLedger(c.id);
    if(isZero(L.outstanding) && isZero(L.credit) && !L.bills.length) return;
    totalOutstanding = round2(totalOutstanding + L.outstanding);
    creditHeld = round2(creditHeld + L.credit);
    L.open.forEach(b => {
      const st = dueStatus(b);
      if(st.key === 'overdue' || st.key === 'today'){ overdue = round2(overdue + b.outstanding); alerts.push({ customer:c, bill:b, status:st }); }
      else if(st.key === 'soon'){ dueSoon = round2(dueSoon + b.outstanding); alerts.push({ customer:c, bill:b, status:st }); }
    });
    if(!isZero(L.outstanding) || !isZero(L.credit)) customers.push({ customer:c, ledger:L });
  });

  alerts.sort((a,b) => (a.status.days == null ? 1 : a.status.days) - (b.status.days == null ? 1 : b.status.days));
  customers.sort((a,b) => b.ledger.outstanding - a.ledger.outstanding);
  return st.receivables = { customers, alerts, totalOutstanding, overdue, dueSoon, creditHeld };
}

/* Every ledger bill keyed by sale id, worked out once per render rather than
   per row — each lookup otherwise walks that customer's whole history. */
function ledgerIndex(){
  const st = ledgerState();
  if(st.ledgerIdx) return st.ledgerIdx;
  const map = new Map();
  const seen = new Set();
  db.sales.forEach(s => {
    if(!s.customerId || seen.has(s.customerId)) return;
    seen.add(s.customerId);
    customerLedger(s.customerId).bills.forEach(b =>
      map.set(b.sale.id, { outstanding: b.outstanding, status: dueStatus(b) }));
  });
  return st.ledgerIdx = map;
}

/* How much of the returned goods on a sale has already come back, per line. */
function returnedQtyMap(saleId){
  const map = {};
  (ledgerState().returnsBySale.get(saleId) || []).forEach(r => {
    (r.items||[]).forEach(it => { map[it.idx] = (map[it.idx]||0) + (Number(it.qty)||0); });
  });
  return map;
}

/* ---------- Dues tab ---------- */
/* The red count on the Dues menu item is kept up to date on every screen;
   the Dues page itself is only drawn while it is open. */
function renderDues(){ updateDuesBadge(); requestView('dues'); requestView('dashboard'); }
function updateDuesBadge(){
  const badge = document.getElementById('duesNavBadge');
  if(!badge) return;
  const n = receivables().alerts.filter(a => a.status.key === 'overdue' || a.status.key === 'today').length;
  badge.textContent = n ? String(n) : '';
  badge.style.display = n ? 'inline-flex' : 'none';
}
function _renderDues(){
  const statsEl = document.getElementById('duesStats');
  if(!statsEl) return;
  const R = receivables();

  statsEl.innerHTML = [
    { label:'Outstanding', value: money(R.totalOutstanding), sub: R.customers.filter(x=>!isZero(x.ledger.outstanding)).length + ' customer(s)', icon:'wallet', cls: R.totalOutstanding > 0 ? 'warn' : 'good' },
    { label:'Overdue', value: money(R.overdue), sub:'past the promised date', icon:'alert', cls: R.overdue > 0 ? 'warn' : 'good' },
    { label:'Due soon', value: money(R.dueSoon), sub:'within ' + db.settings.reminderDays + ' day(s)', icon:'calendar', cls:'cyan' },
    { label:'Credit held', value: money(R.creditHeld), sub:'paid ahead or returned', icon:'coins' }
  ].map(statCardHTML).join('');

  const banner = document.getElementById('duesBanner');
  if(banner){
    const late = R.alerts.filter(a => a.status.key === 'overdue' || a.status.key === 'today');
    banner.innerHTML = late.length
      ? `<div class="banner">🔔 <strong>${late.length} bill${late.length>1?'s':''}</strong> need collecting: ${
          late.slice(0,5).map(a => escapeHtml(a.customer.name) + ' — ' + money(a.bill.outstanding) + ' (#' + escapeHtml(String(a.bill.sale.receiptNo)) + ', ' + a.status.label + ')').join(' · ')
        }${late.length>5 ? '…' : ''}</div>`
      : '';
  }

  const alertBody = document.getElementById('duesAlertBody');
  alertBody.innerHTML = R.alerts.map(a => `<tr>
    <td>#${escapeHtml(String(a.bill.sale.receiptNo))}</td>
    <td>${escapeHtml(a.customer.name)}${a.customer.phone ? ' <span class="muted">· ' + escapeHtml(a.customer.phone) + '</span>' : ''}</td>
    <td>${fmtDate(a.bill.sale.date)}</td>
    <td>${fmtDate(a.bill.sale.dueDate)}</td>
    <td>${money(a.bill.outstanding)}</td>
    <td><span class="pill ${a.status.cls}">${escapeHtml(a.status.label)}</span></td>
    <td class="nowrap">
      <button class="small btn" onclick="openPayModal('${attrStr(a.customer.id)}')">Receive Payment</button>
      <button class="small btn secondary" onclick="reprintSale('${attrStr(a.bill.sale.receiptNo)}')">Receipt</button>
    </td>
  </tr>`).join('');
  document.getElementById('duesAlertEmpty').style.display = R.alerts.length ? 'none' : 'block';
  document.getElementById('duesAlertCount').textContent = R.alerts.length
    ? R.alerts.length + ' bill' + (R.alerts.length === 1 ? '' : 's')
    : '';

  const q = (document.getElementById('duesSearch')?.value || '').toLowerCase();
  const rows = R.customers.filter(x => !q || x.customer.name.toLowerCase().includes(q) || (x.customer.phone||'').includes(q));
  document.getElementById('duesTableBody').innerHTML = rows.map(x => {
    const L = x.ledger;
    const bal = round2(L.outstanding - L.credit);
    const balCell = isZero(bal) ? '<span class="pill ok">Settled</span>'
                  : bal > 0 ? '<strong class="low">' + money(bal) + '</strong>'
                            : '<span class="pill ok">' + money(-bal) + ' credit</span>';
    return `<tr data-dues-row="${escapeHtml(x.customer.id)}">
      <td>${escapeHtml(x.customer.name)}</td>
      <td>${escapeHtml(x.customer.phone || '-')}</td>
      <td>${L.bills.length}</td>
      <td>${money(L.billed)}</td>
      <td>${money(L.received + L.settledAtTill)}</td>
      <td>${balCell}</td>
      <td class="nowrap">
        <button class="small btn" onclick="openPayModal('${attrStr(x.customer.id)}')">Receive Payment</button>
        <button type="button" class="link-btn" onclick="toggleDuesDetail('${attrStr(x.customer.id)}')">Statement</button>
      </td>
    </tr>`;
  }).join('') || '<tr><td colspan="7" class="muted">Nobody owes anything. 🎉</td></tr>';
  updateDuesBadge();
}
registerView('dues', 'dues', _renderDues);

/* A full statement for one customer — every bill, payment and return in date
   order, so you can read out exactly how a balance was arrived at. */
function toggleDuesDetail(customerId){
  const c = db.customers.find(x => x.id === customerId);
  if(!c) return;
  const panelId = 'dues-exp-' + customerId;
  const already = document.getElementById(panelId);
  document.querySelectorAll('#duesTableBody tr.expand-row').forEach(r => r.remove());
  if(already) return;

  const anchor = document.querySelector('#duesTableBody tr[data-dues-row="' + cssId(customerId) + '"]');
  if(!anchor) return;

  const L = customerLedger(customerId);
  const events = [];
  L.bills.forEach(b => {
    events.push({ date:b.sale.date, what:'Bill #' + b.sale.receiptNo, detail: b.sale.items.reduce((n,i)=>n+i.qty,0) + ' item(s)' + (b.sale.dueDate ? ' · due ' + fmtDate(b.sale.dueDate) : ''), debit:b.gross, credit:0 });
    if(b.paidAtTill) events.push({ date:b.sale.date, what:'Paid at till', detail:'settled in full when the bill was rung up', debit:0, credit:b.gross });
  });
  db.payments.filter(p => p.customerId === customerId).forEach(p => events.push({ date:p.date, what:'Payment', detail:(p.method||'') + (p.note ? ' · ' + p.note : ''), debit:0, credit:p.amount }));
  db.returns.filter(r => r.customerId === customerId && r.refundMode === 'ledger').forEach(r => events.push({ date:r.date, what:'Return', detail:(r.items||[]).map(i => i.title + ' x' + i.qty).join(', '), debit:0, credit:r.amount }));
  events.sort((a,b) => new Date(a.date) - new Date(b.date));

  let run = 0;
  const bal = round2(L.outstanding - L.credit);
  const tr = document.createElement('tr');
  tr.className = 'expand-row';
  tr.id = panelId;
  tr.innerHTML = `<td colspan="7">
    <div class="muted" style="margin-bottom:8px;">${escapeHtml(c.name)} — statement. Payments and returns settle the oldest bill first.</div>
    <div class="table-wrap"><table>
      <thead><tr><th>Date</th><th>Entry</th><th>Details</th><th>Charged</th><th>Paid / returned</th><th>Balance</th></tr></thead>
      <tbody>
        ${events.map(e => { run = round2(run + e.debit - e.credit); return `<tr>
          <td>${fmtDate(e.date)}</td>
          <td>${escapeHtml(e.what)}</td>
          <td class="muted">${escapeHtml(e.detail || '')}</td>
          <td>${e.debit ? money(e.debit) : ''}</td>
          <td>${e.credit ? money(e.credit) : ''}</td>
          <td>${money(run)}</td>
        </tr>`; }).join('')}
      </tbody>
      <tfoot><tr><th colspan="5" style="text-align:right;">${bal >= 0 ? 'Balance owing' : 'Credit on account'}</th><th>${money(Math.abs(bal))}</th></tr></tfoot>
    </table></div>
  </td>`;
  anchor.insertAdjacentElement('afterend', tr);
}

/* ---------- Receive payment ---------- */
let payCustomerId = null;

function openPayModal(customerId){
  const c = db.customers.find(x => x.id === customerId);
  if(!c){ toast('Customer not found'); return; }
  payCustomerId = customerId;
  const L = customerLedger(customerId);
  const bal = round2(L.outstanding - L.credit);

  document.getElementById('payWho').innerHTML = escapeHtml(c.name)
    + (c.phone ? ' · ' + escapeHtml(c.phone) : '')
    + '<br>' + (bal > 0
        ? 'Owes <strong>' + money(bal) + '</strong> across ' + L.open.length + ' bill' + (L.open.length === 1 ? '' : 's')
        : bal < 0 ? 'Has <strong>' + money(-bal) + '</strong> credit on account'
                  : 'Nothing outstanding');

  document.getElementById('payAmount').value = bal > 0 ? bal.toFixed(2) : '';
  document.getElementById('payAmount').placeholder = bal > 0 ? bal.toFixed(2) : '0.00';
  document.getElementById('payDate').value = isoDate(today0());
  document.getElementById('payMethod').value = 'Cash';
  document.getElementById('payNote').value = '';
  updatePayPreview();
  refreshClears();
  document.getElementById('pay-modal').classList.add('show');
  setTimeout(() => document.getElementById('payAmount').focus(), 60);
}

function closePayModal(){
  document.getElementById('pay-modal').classList.remove('show');
  payCustomerId = null;
}

function updatePayPreview(){
  if(!payCustomerId) return;
  const L = customerLedger(payCustomerId);
  const bal = round2(L.outstanding - L.credit);
  const amt = round2(numVal('payAmount', 0));
  const after = round2(bal - amt);
  const el = document.getElementById('payAfter');

  let lines = '';
  if(amt > 0){
    let left = amt;
    const applied = [];
    for(const b of L.open){
      if(left <= 0) break;
      const use = Math.min(left, b.outstanding);
      applied.push('#' + b.sale.receiptNo + ' ' + money(use));
      left = round2(left - use);
    }
    if(applied.length) lines = 'Settles ' + applied.join(', ') + (left > 0 ? ' · ' + money(left) + ' left as credit' : '');
    else lines = 'Held as ' + money(amt) + ' credit on account';
  }
  el.innerHTML = (lines ? escapeHtml(lines) + '<br>' : '')
    + (after > 0 ? 'Still owing afterwards: <strong>' + money(after) + '</strong>'
      : after < 0 ? 'Credit afterwards: <strong>' + money(-after) + '</strong>'
      : '<strong>Fully settled.</strong>');
}

async function savePayment(){
  if(!payCustomerId) return;
  if(!creditSchemaOk){ toast('Run supabase-credit-migration.sql first — payments cannot be saved yet'); return; }
  const amount = round2(numVal('payAmount', 0));
  if(!(amount > 0)){ toast('Enter an amount'); return; }
  const dateStr = document.getElementById('payDate').value;
  const when = dateStr ? new Date(dateStr + 'T12:00:00').toISOString() : new Date().toISOString();

  const pay = {
    id: uid(), customerId: payCustomerId, saleId: null, amount,
    date: when,
    method: document.getElementById('payMethod').value,
    note: document.getElementById('payNote').value.trim()
  };
  db.payments.unshift(pay);
  await mutate('payments','upsert', paymentRow(pay));

  const bal = customerBalance(payCustomerId);
  closePayModal();
  renderDues(); renderCustomers(); renderSales(); renderDashboard();
  toast(bal > 0 ? 'Payment recorded — ' + money(bal) + ' still owing'
      : bal < 0 ? 'Payment recorded — ' + money(-bal) + ' credit on account'
                : 'Payment recorded — account settled');
}

/* ---------- Returns ---------- */
let returnSale = null;

/* The most cash that can be handed back on this bill: what was actually paid
   on it, less anything already refunded. A bill still owed in full has had
   nothing paid on it, so a return there can only come off the account —
   handing over cash as well would let the customer keep the money AND still
   owe nothing. */
function cashRefundableOn(sale){
  const rets = ledgerState().returnsBySale.get(sale.id) || [];
  const cashBack   = rets.filter(r => r.refundMode === 'cash').reduce((t,r) => t + r.amount, 0);
  const ledgerBack = rets.filter(r => r.refundMode === 'ledger').reduce((t,r) => t + r.amount, 0);
  if(!sale.customerId || !isLedgerSale(sale)) return round2(Math.max(0, sale.total - cashBack - ledgerBack));
  const bill = customerLedger(sale.customerId).bills.find(b => b.sale.id === sale.id);
  if(!bill) return round2(Math.max(0, sale.total - cashBack - ledgerBack));
  return round2(Math.max(0, bill.gross - bill.outstanding - ledgerBack - cashBack));
}

function openReturnModal(saleId){
  const sale = db.sales.find(s => s.id === saleId);
  if(!sale){ toast('Sale not found'); return; }
  returnSale = sale;

  const already = returnedQtyMap(sale.id);
  const cust = sale.customerId ? db.customers.find(c => c.id === sale.customerId) : null;

  document.getElementById('returnWho').innerHTML =
    'Bill <strong>#' + escapeHtml(String(sale.receiptNo)) + '</strong> · ' + fmtDate(sale.date)
    + ' · ' + escapeHtml(sale.customer || 'Walk-in customer');

  const age = Math.abs(daysUntil(sale.date) || 0);
  const win = Number(db.settings.returnDays || 0);
  const warn = document.getElementById('returnWindowWarn');
  warn.innerHTML = (win > 0 && age > win)
    ? '<div class="banner">This bill is ' + age + ' days old — past your ' + win + '-day return window. You can still accept it.</div>'
    : '';

  document.getElementById('returnBody').innerHTML = sale.items.map((it, idx) => {
    const done = already[idx] || 0;
    const left = Math.max(0, it.qty - done);
    return `<tr>
      <td>${escapeHtml(it.title)}</td>
      <td>${it.qty}</td>
      <td>${done || '—'}</td>
      <td><input type="number" class="ret-qty" data-idx="${idx}" min="0" max="${left}" step="1" value="0" ${left ? '' : 'disabled'} oninput="updateReturnTotal()"></td>
      <td><select class="ret-cond" data-idx="${idx}" ${left ? '' : 'disabled'} onchange="updateReturnTotal()">
            <option value="good">Good (restock)</option>
            <option value="damaged">Damaged (write off)</option>
          </select></td>
      <td class="ret-value" data-idx="${idx}">${money(0)}</td>
    </tr>`;
  }).join('');

  document.getElementById('returnNote').value = '';
  document.getElementById('returnMode').value = sale.customerId ? 'ledger' : 'cash';
  document.getElementById('returnModeRow').style.display = sale.customerId ? '' : 'none';
  updateReturnTotal();
  refreshClears();
  document.getElementById('return-modal').classList.add('show');
}

function closeReturnModal(){
  document.getElementById('return-modal').classList.remove('show');
  returnSale = null;
}

function collectReturnLines(){
  if(!returnSale) return [];
  const already = returnedQtyMap(returnSale.id);
  const lines = [];
  document.querySelectorAll('#returnBody .ret-qty').forEach(inp => {
    const idx = Number(inp.dataset.idx);
    const it = returnSale.items[idx];
    /* The max= on the input is only a hint the browser may or may not enforce,
       so the real cap is applied here: never more than were sold, less
       whatever has already come back on an earlier return. */
    const left = Math.max(0, it.qty - (already[idx] || 0));
    const qty = Math.min(left, Math.max(0, Math.trunc(Number(inp.value) || 0)));
    if(qty !== Math.max(0, Math.trunc(Number(inp.value) || 0))) inp.value = String(qty);
    if(!qty) return;
    const cond = document.querySelector('#returnBody .ret-cond[data-idx="' + idx + '"]').value;
    lines.push({ idx, bookId: it.bookId, title: it.title, price: it.price, qty, condition: cond,
                 cost: it.cost || 0, value: round2(it.price * qty) });
  });
  return lines;
}

function updateReturnTotal(){
  if(!returnSale) return;
  const lines = collectReturnLines();
  document.querySelectorAll('#returnBody .ret-value').forEach(td => { td.textContent = money(0); });
  lines.forEach(l => {
    const td = document.querySelector('#returnBody .ret-value[data-idx="' + l.idx + '"]');
    if(td) td.textContent = money(l.value);
  });
  const gross = round2(lines.reduce((t,l) => t + l.value, 0));
  /* The bill's own discount comes off the refund too, otherwise a returned
     book would hand back more than was ever paid for it. */
  const share = returnSale.subtotal > 0 ? (returnSale.total / returnSale.subtotal) : 1;
  const refund = round2(gross * share);
  document.getElementById('returnTotal').textContent = money(refund);
  document.getElementById('returnGrossNote').textContent = (share < 0.999 || share > 1.001)
    ? 'List value ' + money(gross) + ', adjusted to what was actually charged on this bill.'
    : '';

  const el = document.getElementById('returnEffect');
  const mode = document.getElementById('returnMode').value;
  if(!refund){ el.textContent = 'Enter the quantities coming back.'; return; }
  if(mode === 'cash'){
    const cap = cashRefundableOn(returnSale);
    el.innerHTML = refund > cap + 0.005
      ? '<span class="low">Only <strong>' + money(cap) + '</strong> was paid on this bill, so at most that can be handed back in cash.'
        + (returnSale.customerId ? ' Choose “Credit on account” to take the rest off what he owes.' : '') + '</span>'
      : 'You hand back <strong>' + money(refund) + '</strong> in cash.';
  } else {
    const bal = customerBalance(returnSale.customerId);
    const after = round2(bal - refund);
    el.innerHTML = 'Comes off what he owes: <strong>' + money(bal) + '</strong> → <strong>'
                 + (after >= 0 ? money(after) + '</strong> owing' : money(-after) + '</strong> credit on account');
  }
  const restocking = lines.filter(l => l.condition === 'good').reduce((t,l) => t + l.qty, 0);
  const damaged = lines.filter(l => l.condition === 'damaged').reduce((t,l) => t + l.qty, 0);
  el.innerHTML += '<br>' + restocking + ' copy(ies) back into stock'
               + (damaged ? ', ' + damaged + ' written off as damaged' : '') + '.';
}

async function saveReturn(){
  if(!returnSale) return;
  if(!creditSchemaOk){ toast('Run supabase-credit-migration.sql first — returns cannot be saved yet'); return; }
  const lines = collectReturnLines();
  if(!lines.length){ toast('Enter the quantities coming back'); return; }

  const gross = round2(lines.reduce((t,l) => t + l.value, 0));
  const share = returnSale.subtotal > 0 ? (returnSale.total / returnSale.subtotal) : 1;
  const refund = round2(gross * share);
  const mode = returnSale.customerId ? document.getElementById('returnMode').value : 'cash';
  if(mode === 'cash'){
    const cap = cashRefundableOn(returnSale);
    if(refund > cap + 0.005){
      toast('Only ' + moneyText(cap) + ' was paid on this bill — that is the most that can be refunded in cash.'
            + (returnSale.customerId ? ' Choose “Credit on account” instead.' : ''), { ms: 8000 });
      return;
    }
  }

  const ok = await askConfirm({
    kind:'neutral',
    title:'Record this return?',
    message: lines.map(l => l.qty + ' × ' + escapeHtml(l.title)).join(', ') + ' — ' + money(refund)
             + (mode === 'cash' ? ', refunded in cash.' : ', taken off the customer’s account.'),
    confirmText:'Record Return'
  });
  if(!ok) return;

  const ret = {
    id: uid(), saleId: returnSale.id, customerId: returnSale.customerId || null,
    date: new Date().toISOString(),
    items: lines.map(l => ({ idx:l.idx, bookId:l.bookId, title:l.title, price:l.price, qty:l.qty, condition:l.condition })),
    amount: refund, refundMode: mode,
    note: document.getElementById('returnNote').value.trim()
  };
  /* the return and its restocks are saved together, or not at all */
  const ops = [{ table:'returns', type:'upsert', row: returnRow(ret) }];
  for(const l of lines){
    if(l.condition !== 'good' || !l.bookId) continue;
    const b = db.books.find(x => x.id === l.bookId);
    if(b){ b.stock = b.stock + l.qty; ops.push(stockOp(b.id, l.qty, 'return')); }
  }
  db.returns.unshift(ret);
  await mutateMany(ops);

  const saleId = returnSale.id;
  closeReturnModal();
  renderInventory(); renderSales(); renderCustomers(); renderDues(); renderDashboard();
  const sale = db.sales.find(s => s.id === saleId);
  toast(mode === 'cash' ? 'Return recorded — refund ' + money(refund) + ' in cash'
                        : 'Return recorded — ' + money(refund) + ' off the account');
  if(sale) showReceipt(sale);
}

