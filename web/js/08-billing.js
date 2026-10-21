/* Bookstore Manager - The till: cart, credit side of the bill, completing a sale, receipts
   ---------------------------------------------------------------------------
   Part of the app, split out of one long file so each area is readable on its
   own. These are plain scripts, not modules: they all share one global scope
   and are loaded in numbered order by index.html, so a name declared here is
   visible to every file after it. That is why the order must not be changed -
   and why nothing here may be renamed without checking the others.
*/

/* ---------- Billing ---------- */
function renderBillSearch(){
  const q = document.getElementById('billSearch').value.toLowerCase().trim();
  const box = document.getElementById('billSearchResults');
  box.innerHTML='';
  if(!q){ return; }
  const matches = db.books.filter(b=>
    b.title.toLowerCase().includes(q) || (b.author||'').toLowerCase().includes(q) || (b.isbn||'').toLowerCase().includes(q)
  ).slice(0,8);
  if(matches.length===0){
    box.innerHTML = '<p class="muted">No matching books found.</p>';
    return;
  }
  matches.forEach(b=>{
    const div = document.createElement('div');
    div.className='cart-line';
    div.innerHTML = `
      <span class="name">${escapeHtml(b.title)} <span class="muted">by ${escapeHtml(b.author||'Unknown')} — Stock: ${b.stock}</span></span>
      <span>${money(b.price)}</span>
      <button class="small btn" onclick="addToCart('${attrStr(b.id)}')" ${b.stock<=0?'disabled':''}>${b.stock<=0?'Out of stock':'Add'}</button>
    `;
    box.appendChild(div);
  });
}

function addToCart(bookId){
  const b = db.books.find(x=>x.id===bookId);
  if(!b || b.stock<=0) return;
  const existing = cart.find(c=>c.bookId===bookId);
  if(existing){
    if(existing.qty < b.stock) existing.qty++;
    else toast('No more stock available');
  } else {
    cart.push({bookId:b.id, title:b.title, code:b.isbn||'', price:b.price, cost:b.cost||0, qty:1});
  }
  renderCart();
}

function updateQty(bookId, qty){
  const b = db.books.find(x=>x.id===bookId);
  qty = parseInt(qty)||1;
  if(qty<1) qty=1;
  if(b && qty>b.stock){ qty=b.stock; toast('Max stock reached'); }
  const c = cart.find(c=>c.bookId===bookId);
  if(c) c.qty=qty;
  renderCart();
}

function removeFromCart(bookId){
  cart = cart.filter(c=>c.bookId!==bookId);
  renderCart();
}

function clearCart(){
  cart=[];
  document.getElementById('custName').value='';
  document.getElementById('custPhone').value='';
  document.getElementById('discountType').value='percent';
  document.getElementById('discountValue').value='';
  document.getElementById('taxPct').value='';
  document.getElementById('amtReceived').value='';
  document.getElementById('dueDate').value='';
  applyDiscountMode();
  renderCart();
  refreshClears();
}

function renderCart(){
  const box = document.getElementById('cartLines');
  box.innerHTML='';
  document.getElementById('cartCount').textContent = cart.reduce((s,c)=>s+c.qty,0)+' items';
  if(cart.length===0){
    box.innerHTML = '<p class="muted">No items added yet. Search above to add books.</p>';
  } else {
    cart.forEach(c=>{
      const div = document.createElement('div');
      div.className='cart-line';
      div.innerHTML = `
        <span class="name">${escapeHtml(c.title)}</span>
        <input type="number" min="1" value="${c.qty}" onchange="updateQty('${attrStr(c.bookId)}', this.value)">
        <span>${money(c.price*c.qty)}</span>
        <button class="small btn danger" onclick="removeFromCart('${attrStr(c.bookId)}')">✕</button>
      `;
      box.appendChild(div);
    });
  }
  const subtotal = cart.reduce((s,c)=>s+c.price*c.qty,0);
  const disc = getDiscount(subtotal);
  const discAmt = disc.amt;
  const taxPct = parseFloat(document.getElementById('taxPct').value)||0;
  const taxAmt = (subtotal-discAmt)*taxPct/100;
  const total = subtotal-discAmt+taxAmt;
  const cur = db.settings.currency;
  const hint = document.getElementById('discountHint');
  if(disc.input>0 && disc.type==='fixed' && disc.input>subtotal){
    hint.innerHTML = 'Capped at bill subtotal (' + money(subtotal) + ')';
  } else if(disc.input>0 && disc.type==='percent' && disc.input>100){
    hint.innerHTML = 'Capped at 100%';
  } else if(disc.amt>0){
    hint.innerHTML = disc.type==='fixed'
      ? '= '+disc.pct.toFixed(1)+'% off'
      : '= ' + money(disc.amt) + ' off';
  } else {
    hint.innerHTML = '&nbsp;';
  }
  document.getElementById('sumSubtotal').textContent = money(subtotal);
  document.getElementById('sumDiscount').textContent = '-' + money(discAmt);
  document.getElementById('sumTax').textContent = '+' + money(taxAmt);
  document.getElementById('sumTotal').textContent = money(total);
  renderBillCredit(total);
}

/* ---------- the credit half of the billing screen ---------- */

/* Phones match in one normalised form, so "0300-1234567" or "+92 300 1234567"
   typed at the till finds the customer saved as "0300 1234567". Exact text
   still matches too, so an old record with an odd number is never lost. */
function samePhone(a, b){
  if(!a || !b) return false;
  return samePhoneKey(a, b) || String(a).trim() === String(b).trim();
}

/* Mirrors exactly how completeSale() finds the customer, so the balance shown
   on screen belongs to the same person the sale will be filed under. */
function billingCustomer(){
  const name  = (document.getElementById('custName')?.value || '').trim();
  const phone = phoneFromField('custPhone');
  if(!name) return null;
  return (phone ? db.customers.find(c => samePhone(c.phone, phone))
                : db.customers.find(c => c.name.toLowerCase() === name.toLowerCase())) || null;
}

function fillReceivedFull(){
  const total = cart.reduce((s,c) => s + c.price*c.qty, 0);
  const disc = getDiscount(total);
  const taxPct = parseFloat(document.getElementById('taxPct').value) || 0;
  const bill = round2(total - disc.amt + (total - disc.amt)*taxPct/100);
  const cust = billingCustomer();
  const prev = cust ? customerBalance(cust.id) : 0;
  setNum('amtReceived', Math.max(0, round2(bill + prev)));
  renderCart();
}

function renderBillCredit(total){
  const box = document.getElementById('creditLines');
  if(!box) return;
  if(!creditSchemaOk){
    /* The database has not had the credit migration run. Rather than quietly
       accept a part payment that could never be stored, say so plainly. */
    box.innerHTML = '<div class="prev-due">Credit sales are switched off until supabase-credit-migration.sql has been run.</div>';
    const r = document.getElementById('amtReceived'); if(r){ r.value = ''; r.disabled = true; }
    const d = document.getElementById('dueDate');     if(d){ d.value = ''; d.disabled = true; }
    const b = document.getElementById('payAllBtn');   if(b){ b.disabled = true; }
    return;
  }
  ['amtReceived','dueDate','payAllBtn'].forEach(id=>{ const e = document.getElementById(id); if(e) e.disabled = false; });
  const cust = billingCustomer();
  const prev = cust ? customerBalance(cust.id) : 0;   // + owes you, − you owe him
  const payable = round2(total + prev);
  const received = isBlank('amtReceived') ? Math.max(0, payable) : round2(numVal('amtReceived', 0));
  const remaining = round2(payable - received);

  const dueEl = document.getElementById('dueDate');
  const hint = document.getElementById('dueHint');
  /* The due date only matters when something is left unpaid, and it is filled
     in for you from the customer's term (or the store default) unless you have
     typed one yourself. */
  if(dueEl){
    dueEl.disabled = remaining <= 0.005;
    if(remaining > 0.005 && !dueEl.value) dueEl.value = defaultDueDate(cust);
    hint.textContent = remaining > 0.005
      ? creditDaysFor(cust) + ' days from today' + (cust && cust.creditDays != null ? ' (' + cust.name + '’s own term)' : ' (store default)')
      : 'Nothing left owing on this bill.';
  }

  const lines = [];
  if(prev > 0.005)  lines.push('<div class="prev-due">Previous balance: <span>' + money(prev) + '</span></div>');
  if(prev < -0.005) lines.push('<div class="prev-credit">Credit on account: <span>-' + money(-prev) + '</span></div>');
  if(Math.abs(prev) > 0.005) lines.push('<div class="grand">Total payable: <span>' + money(Math.max(0, payable)) + '</span></div>');
  if(!isBlank('amtReceived')) lines.push('<div>Received: <span>' + money(received) + '</span></div>');
  if(remaining > 0.005) lines.push('<div class="prev-due">Remaining: <span>' + money(remaining) + '</span></div>');
  else if(remaining < -0.005) lines.push('<div class="prev-credit">Change / credit: <span>' + money(-remaining) + '</span></div>');
  box.innerHTML = lines.join('');

  const rh = document.getElementById('receivedHint');
  if(rh){
    rh.textContent = !cust && remaining > 0.005
      ? 'Enter a customer name — an unpaid bill has to belong to somebody.'
      : prev > 0.005
        ? 'Includes ' + money(prev) + ' of earlier dues. Leave blank to take the lot.'
        : 'Leave blank if he is paying the bill in full.';
  }
  refreshClears();
}

/* One sale at a time. completeSale() waits on the local database several
   times before it clears the cart, so a quick double-click (or Enter pressed
   twice) used to ring the same cart up as two bills and take the stock off
   twice. The second call is ignored while the first is still running. */
let saleInProgress = false;
async function completeSale(){
  if(saleInProgress) return;
  saleInProgress = true;
  const btn = document.querySelector('button[onclick="completeSale()"]');
  if(btn) btn.disabled = true;
  try{ await ringUpSale(); }
  finally{
    saleInProgress = false;
    if(btn) btn.disabled = false;
  }
}

async function ringUpSale(){
  if(cart.length===0){ toast('Add items to the bill first'); return; }
  // validate stock
  for(const c of cart){
    const b = db.books.find(x=>x.id===c.bookId);
    if(!b || c.qty>b.stock){ toast('Stock issue with '+c.title); return; }
  }
  const subtotal = cart.reduce((s,c)=>s+c.price*c.qty,0);
  const disc = getDiscount(subtotal);
  const discPct = disc.pct;
  const discAmt = disc.amt;
  const discType = disc.type;
  const discInput = disc.input;
  const taxPct = parseFloat(document.getElementById('taxPct').value)||0;
  const taxAmt = (subtotal-discAmt)*taxPct/100;
  const total = subtotal-discAmt+taxAmt;

  const custNameInput = document.getElementById('custName').value.trim();
  const custPhoneInput = phoneFromField('custPhone');

  /* A phone that belongs to a saved customer is accepted as it is (older
     records may predate these checks); a new one has to be a real number. */
  if(custPhoneInput && !db.customers.some(c => samePhone(c.phone, custPhoneInput))){
    const phoneErr = phoneProblem(custPhoneInput);
    if(phoneErr){ toast(phoneErr); document.getElementById('custPhone').focus(); return; }
  }

  /* ---- credit side of the bill ---- */
  const existingCust = billingCustomer();
  const prevBalance  = existingCust ? customerBalance(existingCust.id) : 0;
  const payable      = round2(total + prevBalance);
  const received     = isBlank('amtReceived') ? Math.max(0, payable) : round2(numVal('amtReceived', 0));
  const remaining    = round2(payable - received);

  if(remaining > 0.005 && !custNameInput){
    toast('Enter a customer name — an unpaid bill has to belong to somebody');
    document.getElementById('custName').focus();
    return;
  }
  if(received < 0){ toast('Amount received cannot be negative'); return; }

  let customerId = null;
  if(custNameInput){
    let existing = custPhoneInput ? db.customers.find(c=>samePhone(c.phone, custPhoneInput))
                                   : db.customers.find(c=>c.name.toLowerCase()===custNameInput.toLowerCase());
    if(existing){
      customerId = existing.id;
    } else {
      const created = { id: uid(), name: custNameInput, phone: custPhoneInput, email:'' };
      db.customers.push(created);
      customerId = created.id;
      await mutate('customers','upsert', customerRow(created));
    }
  }

  const now = new Date();   // one moment for both, so the number matches the printed date
  const sale = {
    id: uid(),
    receiptNo: nextReceiptNo(now),
    date: now.toISOString(),
    customer: custNameInput || 'Walk-in customer',
    phone: custPhoneInput,
    customerId,
    items: cart.map(c=>({bookId:c.bookId, code:c.code||'', title:c.title, price:c.price, cost:c.cost||0, qty:c.qty})),
    subtotal, discType, discInput, discPct, discAmt,
    taxPct, taxAmt, total,
    payment: document.getElementById('paymentMethod').value,
    /* A due date is stamped whenever the bill itself was not settled in cash at
       the till. That is also what pulls the sale into the receivables ledger. */
    dueDate: (creditSchemaOk && customerId && received < round2(total) - 0.005)
               ? (document.getElementById('dueDate').value || defaultDueDate(existingCust))
               : null
  };

  db.sales.unshift(sale);
  await mutate('sales','upsert', saleRowFor(sale));

  /* Money actually taken. Anything over what was payable is change handed
     back across the counter, so it is not recorded as a payment. */
  const applied = round2(Math.min(received, Math.max(0, payable)));
  if(creditSchemaOk && customerId && applied > 0.005){
    const pay = {
      id: uid(), customerId, saleId: sale.id, amount: applied, date: sale.date,
      method: sale.payment,
      note: 'Received with bill #' + sale.receiptNo
    };
    db.payments.unshift(pay);
    await mutate('payments','upsert', paymentRow(pay));
  }

  // stock comes off the local copy, then goes into the outbox with everything else
  for(const c of cart){
    const b = db.books.find(x=>x.id===c.bookId);
    if(b){
      b.stock = Math.max(0, b.stock - c.qty);
      await mutate('books','upsert', bookRow(b));
    }
  }

  const nowLow = cart
    .map(c=>db.books.find(x=>x.id===c.bookId))
    .filter(b=>b && isLowStock(b));
  if(nowLow.length){
    setTimeout(()=>toast('⚠️ Low stock: ' + nowLow.map(b=>b.title+' ('+b.stock+' left, '+stockStatus(b).pctLeft+'%)').join(', ')), 2000);
  }
  renderInventory();
  renderSales();
  renderCustomers();
  renderDues();
  if(remaining > 0.005){
    const due = sale.dueDate || document.getElementById('dueDate').value;
    setTimeout(()=>toast(money(remaining) + ' left on account' + (due ? ' — due ' + fmtDate(due) : '')), 900);
  }
  showReceipt(sale);
  clearCart();
}

/* Receipt numbers are minted here, not by the database, so a sale rung up with
   no connection still prints a number. Format:

       20261021-170905-K7Q
       date     time   till

   The date and time are the moment of the sale (the till's own clock), and the
   last part is a short code fixed to this device. Two tills — online or
   offline — can never hand out the same number, even in the same second,
   because their codes differ. Within one till, a second bill in the same
   second gets -2, -3 … on the end. Old numbers (1001, 1002 …) stay as they are. */
const DEVICE_CODE_KEY = 'bookstore-device-code';
const DEVICE_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // no 0/O or 1/I — easy to read back over the phone
let _deviceCode = null;
function deviceCode(){
  if(_deviceCode) return _deviceCode;
  let code = '';
  try{ code = localStorage.getItem(DEVICE_CODE_KEY) || ''; }catch(e){}
  if(!/^[A-Z2-9]{3}$/.test(code)){
    const bytes = new Uint8Array(3);
    try{ crypto.getRandomValues(bytes); }catch(e){ for(let i=0;i<3;i++) bytes[i] = Math.floor(Math.random()*256); }
    code = Array.from(bytes, b => DEVICE_CODE_CHARS[b % DEVICE_CODE_CHARS.length]).join('');
    try{ localStorage.setItem(DEVICE_CODE_KEY, code); }catch(e){}   // signing out does not touch this
  }
  return _deviceCode = code;
}

function nextReceiptNo(when){
  const d = when instanceof Date ? when : new Date();
  const p = n => String(n).padStart(2, '0');
  const base = d.getFullYear() + p(d.getMonth()+1) + p(d.getDate())
             + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds())
             + '-' + deviceCode();
  const taken = new Set(db.sales.map(s => String(s.receiptNo)));
  if(!taken.has(base)) return base;
  for(let n = 2; ; n++) if(!taken.has(base + '-' + n)) return base + '-' + n;
}

/* ---------- Receipt ---------- */

/* What to print under the total when a bill is on credit. Worked out fresh
   every time the receipt is drawn, so a reprint shows where the account
   actually stands today rather than a figure frozen at the till. */
function receiptCredit(sale){
  if(!sale.customerId) return null;
  const L = customerLedger(sale.customerId);
  const bill = L.bills.find(b => b.sale.id === sale.id);
  if(!bill) return null;
  const received = round2(db.payments.filter(p => p.saleId === sale.id).reduce((t,p) => t + p.amount, 0));
  const returned = round2(db.returns.filter(r => r.saleId === sale.id && r.refundMode === 'ledger')
                                    .reduce((t,r) => t + r.amount, 0));
  const accountTotal = round2(L.outstanding - L.credit);
  const earlier = round2(accountTotal - bill.outstanding);
  if(isZero(received) && isZero(returned) && isZero(accountTotal) && isZero(bill.outstanding)) return null;
  return { received, returned, billOutstanding: bill.outstanding, earlier, accountTotal, dueDate: sale.dueDate };
}

function receiptMetaDate(d){
  const dt = new Date(d);
  return dt.toLocaleDateString() + ' ' + dt.toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'});
}

/* A4 / regular printer — full-page document layout */
function buildReceiptA4HTML(sale){
  const cur = db.settings.currency;
  const s = db.settings;
  const money = n => cur + fmtAmount(n);

  // "ISBN / Code" for the line: stored on the sale line, else looked up from the book
  // by id, else (older sales that saved neither) matched back by title.
  const codeOf = it => {
    if(it.code) return it.code;
    const byId = it.bookId!=null ? db.books.find(b=>b.id===it.bookId) : null;
    if(byId && byId.isbn) return byId.isbn;
    const byTitle = db.books.find(b=>b.title===it.title);
    if(byTitle && byTitle.isbn) return byTitle.isbn;
    return '—';
  };

  const rows = sale.items.map(it=>`
    <tr>
      <td class="qty">${it.qty}</td>
      <td class="code">${escapeHtml(String(codeOf(it)))}</td>
      <td class="desc">${escapeHtml(it.title)}</td>
      <td class="num">${fmtAmount(it.price)}</td>
      <td class="num">${money(it.price*it.qty)}</td>
    </tr>`).join('');

  const sumRow = (label, value, cls='') =>
    `<tr class="${cls}"><td class="spacer" colspan="3"></td><td>${label}</td><td class="num">${value}</td></tr>`;
  const cr = receiptCredit(sale);
  const sumRows = [
    sumRow('Subtotal', money(sale.subtotal)),
    sale.discAmt>0 ? sumRow('Discount '+(sale.discType==='fixed'?'(flat)':'('+(+sale.discPct).toFixed(sale.discPct%1?1:0)+'%)'), '-'+money(sale.discAmt)) : '',
    sale.taxPct ? sumRow('Tax ('+sale.taxPct+'%)', '+'+money(sale.taxAmt)) : '',
    sumRow('Total', money(sale.total), 'grand'),
    cr ? sumRow('Received', '-'+money(cr.received)) : '',
    cr && cr.returned ? sumRow('Returned goods', '-'+money(cr.returned)) : '',
    cr ? sumRow('Balance on this bill', money(cr.billOutstanding)) : '',
    cr && !isZero(cr.earlier) ? sumRow(cr.earlier > 0 ? 'Other unpaid bills' : 'Credit on account',
                                       (cr.earlier > 0 ? '' : '-') + money(Math.abs(cr.earlier))) : '',
    cr && !isZero(cr.earlier) ? sumRow(cr.accountTotal >= 0 ? 'TOTAL DUE' : 'CREDIT IN HAND',
                                       money(Math.abs(cr.accountTotal)), 'grand') : ''
  ].join('');

  return `
  <div class="a4-doc">
    <div class="a4-head">
      <div class="a4-from">
        ${s.logo?`<img class="a4-logo" src="${s.logo}">`:''}
        <div class="a4-company">${escapeHtml(s.storeName)}</div>
        ${s.address?`<div class="a4-sub">${escapeHtml(s.address)}</div>`:''}
        ${s.phone?`<div class="a4-sub">Ph: ${escapeHtml(s.phone)}</div>`:''}
      </div>
      <div class="a4-title">Receipt</div>
    </div>

    <div class="a4-meta">
      <div class="a4-to">
        <div class="a4-lbl">To</div>
        <div class="a4-name">${escapeHtml(sale.customer || 'Walk-in customer')}</div>
        ${sale.phone?`<div class="a4-sub">${escapeHtml(sale.phone)}</div>`:''}
      </div>
      <table class="a4-fields">
        <tr><th>Receipt #</th><td>${escapeHtml(String(sale.receiptNo))}</td></tr>
        <tr><th>Receipt Date</th><td>${receiptMetaDate(sale.date)}</td></tr>
        <tr><th>Payment</th><td>${escapeHtml(sale.payment||'')}</td></tr>
        ${sale.dueDate ? `<tr><th>Payment Due By</th><td>${fmtDate(sale.dueDate)}</td></tr>` : ''}
      </table>
    </div>

    <table class="a4-items">
      <thead>
        <tr><th class="qty num">QTY</th><th class="code">Code</th><th>Description</th><th class="num">Unit Price</th><th class="num">Amount</th></tr>
      </thead>
      <tbody>${rows}</tbody>
      <tfoot>${sumRows}</tfoot>
    </table>

    ${s.footer && s.footer.trim() ? `<div class="a4-terms">
      <div class="a4-lbl">Terms and Conditions</div>
      <div class="a4-note">${escapeHtml(s.footer)}</div>
    </div>` : ''}
  </div>`;
}

function buildReceiptHTML(sale){
  const cur = db.settings.currency;
  const s = db.settings;
  const dateStr = new Date(sale.date).toLocaleString();
  let itemsHtml = sale.items.map(it=>`
    <div class="r-row"><span>${escapeHtml(it.title)} x${it.qty}</span><span>${money(it.price*it.qty)}</span></div>
  `).join('');
  return `
    <div class="r-center">
      ${s.logo?`<img src="${s.logo}" style="max-width:120px; max-height:70px; display:block; margin:0 auto 8px;">`:''}
      <strong>${escapeHtml(s.storeName)}</strong><br>
      ${s.address?escapeHtml(s.address)+'<br>':''}
      ${s.phone?'Ph: '+escapeHtml(s.phone)+'<br>':''}
    </div>
    <div class="r-line"></div>
    <div class="r-row"><span>Receipt #</span><span>${sale.receiptNo}</span></div>
    <div class="r-row"><span>Date</span><span>${dateStr}</span></div>
    <div class="r-row"><span>Customer</span><span>${escapeHtml(sale.customer)}</span></div>
    ${sale.phone?`<div class="r-row"><span>Phone</span><span>${escapeHtml(sale.phone)}</span></div>`:''}
    <div class="r-line"></div>
    ${itemsHtml}
    <div class="r-line"></div>
    <div class="r-row"><span>Subtotal</span><span>${money(sale.subtotal)}</span></div>
    ${sale.discAmt>0?`<div class="r-row"><span>Discount ${sale.discType==='fixed'?'(flat)':'('+(+sale.discPct).toFixed(sale.discPct%1?1:0)+'%)'}</span><span>-${money(sale.discAmt)}</span></div>`:''}
    ${sale.taxPct?`<div class="r-row"><span>Tax (${sale.taxPct}%)</span><span>+${money(sale.taxAmt)}</span></div>`:''}
    <div class="r-line"></div>
    <div class="r-row" style="font-weight:bold; font-size:16px;"><span>TOTAL</span><span>${money(sale.total)}</span></div>
    <div class="r-row"><span>Payment</span><span>${escapeHtml(sale.payment)}</span></div>
    ${(()=>{ const cr = receiptCredit(sale); if(!cr) return '';
      return `<div class="r-line"></div>
        <div class="r-row"><span>Received</span><span>${money(cr.received)}</span></div>
        ${cr.returned?`<div class="r-row"><span>Returned goods</span><span>-${money(cr.returned)}</span></div>`:''}
        <div class="r-row"><span>Balance this bill</span><span>${money(cr.billOutstanding)}</span></div>
        ${!isZero(cr.earlier)?`<div class="r-row"><span>${cr.earlier>0?'Other unpaid bills':'Credit on account'}</span><span>${cr.earlier>0?'':'-'}${money(Math.abs(cr.earlier))}</span></div>
        <div class="r-row" style="font-weight:bold;"><span>${cr.accountTotal>=0?'TOTAL DUE':'CREDIT IN HAND'}</span><span>${money(Math.abs(cr.accountTotal))}</span></div>`:''}
        ${sale.dueDate?`<div class="r-row"><span>Due by</span><span>${fmtDate(sale.dueDate)}</span></div>`:''}`;
    })()}
    <div class="r-line"></div>
    <div class="r-center">${escapeHtml(s.footer).replace(/\n/g,'<br>')}</div>
  `;
}

let activeSale = null;
function paintReceipt(){
  const paper = document.getElementById('receipt-paper');
  const isA4 = currentReceiptSize==='a4';
  paper.innerHTML = isA4 ? buildReceiptA4HTML(activeSale) : buildReceiptHTML(activeSale);
  paper.className = isA4 ? 'a4-preview' : '';
  const ps = document.getElementById('pageSizeStyle');
  if(ps) ps.textContent = isA4 ? '@page{size:A4; margin:14mm;}' : '@page{size:80mm auto; margin:3mm;}';
}
function showReceipt(sale){
  activeSale = sale;
  currentReceiptSize = db.settings.receiptSize;
  paintReceipt();
  document.getElementById('receipt-modal').classList.add('show');
}
function toggleReceiptSize(){
  if(!activeSale) return;
  currentReceiptSize = currentReceiptSize==='a4' ? 'thermal' : 'a4';
  paintReceipt();
}
function closeReceipt(){
  document.getElementById('receipt-modal').classList.remove('show');
  activeSale=null;
}
function reprintSale(receiptNo){
  const sale = db.sales.find(s=>String(s.receiptNo)===String(receiptNo));
  if(sale) showReceipt(sale); else toast('Receipt #'+receiptNo+' not found');
}

