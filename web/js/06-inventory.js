/* Bookstore Manager - Books, suppliers and restocking
   ---------------------------------------------------------------------------
   Part of the app, split out of one long file so each area is readable on its
   own. These are plain scripts, not modules: they all share one global scope
   and are loaded in numbered order by index.html, so a name declared here is
   visible to every file after it. That is why the order must not be changed -
   and why nothing here may be renamed without checking the others.
*/

/* ---------- Inventory ---------- */
/* Reorder alert level follows the stock quantity: the placeholder shows 20% of
   whatever stock was just typed, and a blank field saves exactly that. Typing a
   number overrides it, and the typed value is left alone from then on. */
const REORDER_PCT = 0.20;

function suggestedReorder(){
  const stock = Math.trunc(numVal('fStock', 0));
  if(!(stock > 0)) return 3;                       // no stock yet: keep the old default
  return Math.max(1, Math.round(stock * REORDER_PCT));
}

function updateReorderSuggestion(){
  const field = document.getElementById('fReorder');
  if(!field) return;
  const n = suggestedReorder();
  field.placeholder = String(n);
  const hint = document.getElementById('reorderHint');
  if(!hint) return;
  const hasStock = Math.trunc(numVal('fStock', 0)) > 0;
  hint.innerHTML = (isBlank('fReorder') && hasStock)
    ? 'Leaving this blank uses ' + n + ' (20% of stock)'
    : '&nbsp;';
}

function resetForm(){
  document.getElementById('editId').value='';
  delete document.getElementById('editId').dataset.stockBase;
  document.getElementById('fTitle').value='';
  document.getElementById('fAuthor').value='';
  document.getElementById('fIsbn').value='';
  document.getElementById('fCategory').value='';
  document.getElementById('fCost').value='';
  document.getElementById('fPrice').value='';
  document.getElementById('fStock').value='';
  document.getElementById('fReorder').value='';
  document.getElementById('invFormTitle').textContent='Add New Book';
  updateReorderSuggestion();
  refreshClears();
}

async function saveBook(){
  const title = document.getElementById('fTitle').value.trim();
  const price = numVal('fPrice', 0);
  const stock = Math.trunc(numVal('fStock', 0));
  const reorderLevel = Math.trunc(numVal('fReorder', suggestedReorder()));  // blank = the suggested 20%
  if(!title){ toast('Title is required'); return; }
  if(isBlank('fPrice') || price<=0){ toast('Selling price is required'); return; }
  const editId = document.getElementById('editId').value;
  const book = {
    title,
    author: document.getElementById('fAuthor').value.trim(),
    isbn: document.getElementById('fIsbn').value.trim(),
    category: document.getElementById('fCategory').value.trim(),
    cost: numVal('fCost', 0),
    price,
    stock,
    reorderLevel
  };
  if(stock < 0){ toast('Stock cannot be negative'); return; }
  if(editId){
    const existing = db.books.find(x=>x.id===editId);
    if(!existing){ toast('That book is no longer in the list'); return; }
    /* The stock box is NOT written back as a number. Books may have been sold
       (here or on another till) while the form was open, so only the change
       the user typed — new value minus the value the form was opened with —
       is applied, on top of whatever the stock is now. */
    const base = Number(document.getElementById('editId').dataset.stockBase);
    const delta = isFinite(base) ? stock - base : 0;
    const { stock: _typed, ...details } = book;
    Object.assign(existing, details);
    const ops = [{ table:'books', type:'upsert', row: bookRow(existing) }];
    if(delta){
      existing.stock = Math.max(0, existing.stock + delta);
      ops.push(stockOp(existing.id, delta, 'adjust'));
    }
    await mutateMany(ops);
    toast(delta ? 'Book updated — stock ' + (delta > 0 ? '+' : '') + delta + ', now ' + existing.stock : 'Book updated');
  } else {
    const created = Object.assign({ id: uid() }, book);
    db.books.push(created);
    db.books.sort((a,b)=>String(a.title).localeCompare(String(b.title)));
    await mutate('books','upsert', bookRow(created, true));
    toast('Book added');
  }
  resetForm();
  renderInventory();
  populateBillingBookList();
}

function editBook(id){
  const b = db.books.find(x=>x.id===id);
  if(!b) return;
  document.getElementById('editId').value=b.id;
  document.getElementById('fTitle').value=b.title;
  document.getElementById('fAuthor').value=b.author;
  document.getElementById('fIsbn').value=b.isbn;
  document.getElementById('fCategory').value=b.category;
  setNum('fCost', b.cost);
  setNum('fPrice', b.price);
  setNum('fStock', b.stock);
  document.getElementById('editId').dataset.stockBase = String(b.stock);
  document.getElementById('fReorder').value = b.reorderLevel;
  updateReorderSuggestion();
  document.getElementById('invFormTitle').textContent='Edit Book';
  window.scrollTo(0,0);
  refreshClears();
}

async function deleteBook(id){
  const b = db.books.find(x=>x.id===id);
  const ok = await askConfirm({
    title: 'Delete this book?',
    message: b ? '<b>' + escapeHtml(b.title) + '</b> will be removed from your inventory. '
                 + 'Past sales that include it are not affected.'
               : 'This book will be removed from your inventory.',
    confirmText: 'Delete book'
  });
  if(!ok) return;
  if(document.getElementById('editId').value === id) resetForm();
  db.books = db.books.filter(b=>b.id!==id);
  cart = cart.filter(c=>c.bookId!==id);
  await mutate('books','delete', { id });
  renderInventory();
  renderCart();
  populateBillingBookList();
}

/* ---------- Suppliers ---------- */
function resetSupplierForm(){
  document.getElementById('supEditId').value='';
  document.getElementById('supName').value='';
  document.getElementById('supContact').value='';
  document.getElementById('supPhone').value='';
  document.getElementById('supNotes').value='';
  document.getElementById('supFormTitle').textContent='Add Supplier';
  refreshClears();
}

async function saveSupplier(){
  const name = document.getElementById('supName').value.trim();
  if(!name){ toast('Supplier name is required'); return; }
  const phone = phoneFromField('supPhone');
  const phoneErr = phoneProblem(phone);
  if(phoneErr){ toast(phoneErr); document.getElementById('supPhone').focus(); return; }
  const editId = document.getElementById('supEditId').value;
  const row = {
    name,
    contact: document.getElementById('supContact').value.trim(),
    phone,
    notes: document.getElementById('supNotes').value.trim()
  };
  if(editId){
    const existing = db.suppliers.find(x=>x.id===editId);
    if(!existing){ toast('That supplier is no longer in the list'); return; }
    Object.assign(existing, row);
    await mutate('suppliers','upsert', supplierRow(existing));
  } else {
    const created = Object.assign({ id: uid() }, row);
    db.suppliers.push(created);
    await mutate('suppliers','upsert', supplierRow(created));
  }
  toast('Supplier saved');
  resetSupplierForm();
  renderSuppliers();
  populateBillingBookList();
}

function editSupplier(id){
  const s = db.suppliers.find(x=>x.id===id);
  if(!s) return;
  document.getElementById('supEditId').value=s.id;
  document.getElementById('supName').value=s.name;
  document.getElementById('supContact').value=s.contact||'';
  setPhoneField('supPhone', s.phone||'');
  document.getElementById('supNotes').value=s.notes||'';
  document.getElementById('supFormTitle').textContent='Edit Supplier';
  window.scrollTo(0,0);
  refreshClears();
}

async function deleteSupplier(id){
  const sup = db.suppliers.find(x=>x.id===id);
  const ok = await askConfirm({
    title: 'Delete this supplier?',
    message: (sup ? '<b>' + escapeHtml(sup.name) + '</b>' : 'This supplier')
             + ' will be removed. Recorded purchases stay, but lose their supplier link.',
    confirmText: 'Delete supplier'
  });
  if(!ok) return;
  db.suppliers = db.suppliers.filter(x=>x.id!==id);
  db.purchases.forEach(p=>{ if(p.supplierId===id) p.supplierId = null; });
  await mutate('suppliers','delete', { id });
  renderSuppliers();
  renderPurchases();
  populateBillingBookList();
}

function renderSuppliers(){
  const tbody = document.getElementById('supTableBody');
  if(!tbody) return;
  tbody.innerHTML = db.suppliers.map(s=>`
    <tr>
      <td>${escapeHtml(s.name)}</td>
      <td>${escapeHtml(s.contact||'-')}</td>
      <td>${escapeHtml(s.phone||'-')}</td>
      <td>
        <button class="small btn secondary" onclick="editSupplier('${attrStr(s.id)}')" aria-label="Edit ${escapeHtml(s.name)}">Edit</button>
        <button class="small btn danger" onclick="deleteSupplier('${attrStr(s.id)}')">Delete</button>
      </td>
    </tr>`).join('');
}

/* ---------- Purchases / Restocking ---------- */
async function recordPurchase(){
  const bookTitle = document.getElementById('purBookSearch').value.trim();
  const qty = Math.trunc(numVal('purQty', 1));            // blank = the placeholder's 1
  const costEach = round2(numVal('purCost', NaN));
  const supplierId = document.getElementById('purSupplier').value || null;
  const notes = document.getElementById('purNotes').value.trim();
  if(!bookTitle){ toast('Pick the book being restocked'); document.getElementById('purBookSearch').focus(); return; }
  if(!(qty > 0)){ toast('Quantity must be at least 1'); document.getElementById('purQty').focus(); return; }
  /* A blank cost used to be saved as 0, which then made every later sale of
     the book look like pure profit. It is required now. */
  if(isBlank('purCost') || !isFinite(costEach) || costEach < 0){ toast('Enter the cost price paid for each copy'); document.getElementById('purCost').focus(); return; }
  const book = db.books.find(b=>String(b.title).toLowerCase()===bookTitle.toLowerCase());
  if(!book){ toast('No matching book found in inventory — add it first, or check the spelling'); return; }

  const purchase = {
    id: uid(), supplierId: supplierId || null, bookId: book.id, bookTitle: book.title,
    qty, costEach, date: new Date().toISOString(), notes
  };
  /* Cost price becomes the average of what is on the shelf and what just came
     in: 10 copies at 100 plus 10 at 150 cost 125 each, not 150. (A book with
     no stock, or no cost recorded yet, simply takes the new price.) */
  const onShelf = Math.max(0, Number(book.stock) || 0);
  const oldCost = Number(book.cost) || 0;
  book.cost = (onShelf > 0 && oldCost > 0) ? round2((onShelf * oldCost + qty * costEach) / (onShelf + qty)) : costEach;
  book.stock = onShelf + qty;
  db.purchases.unshift(purchase);
  await mutateMany([
    { table:'purchases', type:'upsert', row: purchaseRow(purchase) },
    { table:'books', type:'upsert', row: bookRow(book) },
    stockOp(book.id, qty, 'restock')
  ]);

  renderInventory();
  renderPurchases();
  populateBillingBookList();
  document.getElementById('purBookSearch').value='';
  document.getElementById('purQty').value='';
  document.getElementById('purCost').value='';
  document.getElementById('purNotes').value='';
  toast('Purchase recorded — stock now ' + book.stock + ', average cost ' + moneyText(book.cost));
}

function renderPurchases(){ requestView('purchases'); }
function _renderPurchases(){
  const tbody = document.getElementById('purTableBody');
  if(!tbody) return;
  const sups = new Map(db.suppliers.map(s => [s.id, s]));
  const all = db.purchases;
  tbody.innerHTML = all.slice(0, pageLimit('purchases')).map(p=>{
    const supplier = sups.get(p.supplierId);
    return `<tr>
      <td>${new Date(p.date).toLocaleDateString()}</td>
      <td>${escapeHtml(p.bookTitle||'-')}</td>
      <td>${escapeHtml(supplier?supplier.name:'-')}</td>
      <td>${p.qty}</td>
      <td>${money(p.costEach)}</td>
    </tr>`;
  }).join('') + moreRowHTML('purchases', all.length, 5)
    || '<tr><td colspan="5" class="muted">No purchases recorded yet.</td></tr>';
}
registerView('purchases', 'suppliers', _renderPurchases);


/* ---------- Inventory table (moved here from 07-customers.js) ---------- */
function renderInventory(){ requestView('inventory'); requestView('dashboard'); }
function _renderInventory(){
  const q = (document.getElementById('invSearch')?.value||'').toLowerCase();
  const catFilter = document.getElementById('invCategoryFilter')?.value||'';
  const tbody = document.getElementById('invTableBody');
  if(!tbody) return;
  populateCategoryOptions();
  const filtered = db.books.filter(b=>
    (!q || String(b.title).toLowerCase().includes(q) || String(b.author||'').toLowerCase().includes(q) || String(b.isbn||'').toLowerCase().includes(q))
    && (!catFilter || b.category===catFilter)
  ).sort((a,b)=>String(a.title).localeCompare(String(b.title)));

  tbody.innerHTML = filtered.slice(0, pageLimit('inventory')).map(b=>{
    const low = isLowStock(b);
    return `<tr>
      <td>${escapeHtml(b.title)}</td>
      <td>${escapeHtml(b.author||'-')}</td>
      <td>${escapeHtml(b.category||'-')}</td>
      <td>${money(b.price)}</td>
      <td class="${low?'low':''}">${b.stock}${low?' ⚠':''}</td>
      <td class="nowrap">
        <button class="small btn secondary" onclick="editBook('${attrStr(b.id)}')" aria-label="Edit ${escapeHtml(b.title)}">Edit</button>
        <button class="small btn danger" onclick="deleteBook('${attrStr(b.id)}')" aria-label="Delete ${escapeHtml(b.title)}">Delete</button>
      </td>
    </tr>`;
  }).join('') + moreRowHTML('inventory', filtered.length, 6)
    || `<tr><td colspan="6" class="muted">${db.books.length ? 'No books match this search.' : 'No books yet — add the first one above.'}</td></tr>`;
  document.getElementById('invSummary').textContent = `${db.books.length} titles • ${db.books.reduce((s,b)=>s+b.stock,0)} units in stock`;
}
registerView('inventory', 'inventory', _renderInventory);

function populateBillingBookList(){
  const dl = document.getElementById('allBooksList');
  if(dl) dl.innerHTML = db.books.map(b=>`<option value="${escapeHtml(b.title)}">`).join('');
  const supSel = document.getElementById('purSupplier');
  if(supSel){
    const cur = supSel.value;
    supSel.innerHTML = '<option value="">-- none --</option>' + db.suppliers.map(s=>`<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join('');
    supSel.value = cur;
  }
}
