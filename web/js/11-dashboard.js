/* Bookstore Manager - Stat tiles and the dashboard
   ---------------------------------------------------------------------------
   Part of the app, split out of one long file so each area is readable on its
   own. These are plain scripts, not modules: they all share one global scope
   and are loaded in numbered order by index.html, so a name declared here is
   visible to every file after it. That is why the order must not be changed -
   and why nothing here may be renamed without checking the others.
*/

/* Dashboard tiles — a line icon in a tinted square, AquaVista style. */
const STAT_ICONS = {
  'book':'<path d="M4 4.5A2 2 0 0 1 6 2.5h13v15H6a2 2 0 0 0-2 2z"/><path d="M4 19.5a2 2 0 0 0 2 2h13v-4"/>',
  'stack':'<path d="M12 3l9 4.5-9 4.5-9-4.5z"/><path d="M3 12l9 4.5 9-4.5"/><path d="M3 16.5L12 21l9-4.5"/>',
  'wallet':'<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H18a2 2 0 0 1 2 2v1"/><path d="M3 7.5v9A2.5 2.5 0 0 0 5.5 19H19a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2H5.5"/><circle cx="16.5" cy="14" r="1.2"/>',
  'tag':'<path d="M3 12.5V5a2 2 0 0 1 2-2h7.5a2 2 0 0 1 1.4.6l6.5 6.5a2 2 0 0 1 0 2.8l-7.5 7.5a2 2 0 0 1-2.8 0L3.6 13.9A2 2 0 0 1 3 12.5z"/><circle cx="8" cy="8" r="1.4"/>',
  'receipt':'<path d="M6 3h12a1 1 0 0 1 1 1v17l-3-2-3 2-3-2-3 2V4a1 1 0 0 1 1-1z"/><path d="M9 8.5h6M9 12.5h6"/>',
  'trend':'<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
  'coins':'<ellipse cx="12" cy="6" rx="8" ry="3.2"/><path d="M4 6v5c0 1.8 3.6 3.2 8 3.2s8-1.4 8-3.2V6"/><path d="M4 11v5c0 1.8 3.6 3.2 8 3.2s8-1.4 8-3.2v-5"/>',
  'sun':'<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.2 4.2l1.5 1.5M18.3 18.3l1.5 1.5M2 12h2M20 12h2M4.2 19.8l1.5-1.5M18.3 5.7l1.5-1.5"/>',
  'calendar':'<rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  'alert':'<path d="M12 3.5l9 16H3z"/><path d="M12 9.5v4.5M12 17h.01"/>'
};
function statCardHTML(s){
  const icon = STAT_ICONS[s.icon] || STAT_ICONS.book;
  return `<div class="stat-card ${s.cls||''}">
      <div class="stat-text">
        <div class="stat-label">${s.label}</div>
        <div class="stat-value">${s.value}</div>
        ${s.sub ? `<div class="stat-sub">${s.sub}</div>` : ''}
      </div>
      <div class="stat-tile" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${icon}</svg></div>
    </div>`;
}

/* ---------- Dashboard ---------- */
function renderDashboard(){
  const cur = db.settings.currency;
  const books = db.books;
  /* The range picker on "Sales Performance" decides which sales and returns
     count towards Total Sales, Revenue, Profit and Top Sellers. Stock, money
     owed, low stock and the fixed Today / This Month tiles ignore it. */
  const B = rangeBounds('dash');
  const sales = db.sales.filter(s => inBounds(B, s.date));
  const returnsInRange = db.returns.filter(r => inBounds(B, r.date));
  const rangeName = rangeLabel('dash');

  const totalTitles = books.length;
  const totalStockUnits = books.reduce((s,b)=>s+b.stock,0);
  const stockValueCost = books.reduce((s,b)=>s+b.stock*b.cost,0);
  const stockValueRetail = books.reduce((s,b)=>s+b.stock*b.price,0);
  const lowStock = books.filter(isLowStock).sort((a,b)=>stockStatus(a).pctLeft-stockStatus(b).pctLeft || a.stock-b.stock);

  const now = new Date();
  const todayStr = now.toDateString();
  const thisMonth = now.getMonth(), thisYear = now.getFullYear();

  let totalRevenue=0, totalDiscount=0, totalCOGS=0, todayRevenue=0, monthRevenue=0, todayCount=0, monthCount=0;
  const sellerCounts = {};
  db.sales.forEach(s=>{
    const d = new Date(s.date);
    const isToday = d.toDateString()===todayStr;
    const isMonth = d.getMonth()===thisMonth && d.getFullYear()===thisYear;
    if(isToday){ todayRevenue += s.total||0; todayCount++; }
    if(isMonth){ monthRevenue += s.total||0; monthCount++; }
  });
  sales.forEach(s=>{
    totalRevenue += s.total||0;
    totalDiscount += s.discAmt||0;
    (s.items||[]).forEach(it=>{
      totalCOGS += (it.cost||0)*it.qty;
      sellerCounts[it.title] = (sellerCounts[it.title]||0) + it.qty;
    });
  });
  /* Goods that came back were never really sold, so they come off revenue.
     Their cost has to come back out of cost-of-goods too — but only for the
     copies that went back on the shelf. A damaged copy is money genuinely
     lost, so its cost stays in and the profit figure shows the hit. */
  const returnsTotal = round2(returnsInRange.reduce((t,r) => t + r.amount, 0));
  let returnedCost = 0, damagedCost = 0;
  returnsInRange.forEach(r => {
    const sale = db.sales.find(s => s.id === r.saleId);
    (r.items||[]).forEach(it => {
      const cost = (it.cost != null ? it.cost
                   : (sale && sale.items[it.idx] ? (sale.items[it.idx].cost || 0) : 0)) * it.qty;
      if(it.condition === 'good') returnedCost += cost; else damagedCost += cost;
    });
  });
  returnedCost = round2(returnedCost);
  damagedCost = round2(damagedCost);
  const netRevenue = round2(totalRevenue - returnsTotal);
  const netCOGS = round2(totalCOGS - returnedCost);
  const R = receivables();

  const grossProfit = netRevenue - totalDiscount - netCOGS; // revenue after discount and returns, minus the cost of what actually stayed sold
  const isLoss = grossProfit < 0;

  const mainStats = [
    {label:'Titles in Inventory', value: totalTitles, icon:'book'},
    {label:'Total Stock (units)', value: totalStockUnits, icon:'stack', cls:'cyan'},
    {label:'Stock Value (at cost)', value: money(stockValueCost), icon:'wallet'},
    {label:'Stock Value (at retail)', value: money(stockValueRetail), cls:'good', icon:'tag'},
  ];
  document.getElementById('statGridMain').innerHTML = mainStats.map(statCardHTML).join('');

  const salesStats = [
    {label:'Total Sales', value: sales.length, sub: rangeName, icon:'receipt'},
    {label:'Total Revenue', value: money(netRevenue), sub: returnsTotal ? 'after '+money(returnsTotal)+' returned' : rangeName, cls:'good', icon:'trend'},
    {label: isLoss?'Net Loss':'Gross Profit', value: money(Math.abs(grossProfit)), sub: damagedCost ? money(damagedCost)+' written off damaged' : rangeName, cls: isLoss?'warn':'good', icon:'coins'},
    {label:"Today's Revenue", value: money(todayRevenue), sub:`${todayCount} sale${todayCount===1?'':'s'}`, icon:'sun', cls:'cyan'},
    {label:"This Month's Revenue", value: money(monthRevenue), sub:`${monthCount} sale${monthCount===1?'':'s'}`, icon:'calendar'},
    {label:'Money Owed to You', value: money(R.totalOutstanding), sub: R.overdue ? money(R.overdue)+' overdue' : 'nothing overdue', cls: R.overdue?'warn':'good', icon:'wallet'},
    {label:'Low Stock Items', value: lowStock.length, cls: lowStock.length?'warn':'good', icon:'alert'},
  ];
  document.getElementById('statGridSales').innerHTML = salesStats.map(statCardHTML).join('');

  const lowBody = document.getElementById('lowStockBody');
  lowBody.innerHTML = lowStock.slice(0,10).map(b=>{
    const st = stockStatus(b);
    return `<tr><td>${escapeHtml(b.title)}</td><td class="low">${b.stock}</td><td class="low">${st.pctLeft}%</td></tr>`;
  }).join('');
  document.getElementById('lowStockEmpty').style.display = lowStock.length? 'none':'block';

  const topSellers = Object.entries(sellerCounts).sort((a,b)=>b[1]-a[1]).slice(0,10);
  const topBody = document.getElementById('topSellersBody');
  topBody.innerHTML = topSellers.map(([title,qty])=>`<tr><td>${escapeHtml(title)}</td><td>${qty}</td></tr>`).join('');
  const topEmpty = document.getElementById('topSellersEmpty');
  topEmpty.style.display = topSellers.length? 'none':'block';
  topEmpty.textContent = db.sales.length ? 'No sales in this range.' : 'No sales yet.';
  const capTop = document.getElementById('topSellersCaption');
  if(capTop) capTop.textContent = '· ' + rangeName;
  const capDash = document.getElementById('dashRangeCaption');
  if(capDash) capDash.textContent = '· ' + rangeName;

  const dueBanner = document.getElementById('duesDashBanner');
  if(dueBanner){
    const late = R.alerts.filter(a => a.status.key === 'overdue' || a.status.key === 'today');
    dueBanner.innerHTML = late.length
      ? `<div class="banner">🔔 <strong>${money(R.overdue)}</strong> to collect from ${new Set(late.map(a=>a.customer.id)).size} customer${new Set(late.map(a=>a.customer.id)).size>1?'s':''}: ${
          late.slice(0,4).map(a => escapeHtml(a.customer.name) + ' ' + money(a.bill.outstanding) + ' (' + a.status.label + ')').join(' · ')
        }${late.length>4?'…':''} &nbsp;<a class="link-btn" onclick="switchTab('dues')">Open Dues</a></div>`
      : '';
  }

  const banner = document.getElementById('reorderBanner');
  if(banner){
    banner.innerHTML = lowStock.length
      ? `<div class="banner">⚠️ <strong>${lowStock.length} book${lowStock.length>1?'s':''}</strong> need restocking (at or below the reorder level, or down to ${Math.round(LOW_STOCK_PCT*100)}% of stock ever held): ${lowStock.slice(0,6).map(b=>escapeHtml(b.title)+' ('+b.stock+' left · '+stockStatus(b).pctLeft+'%)').join(', ')}${lowStock.length>6?'…':''}</div>`
      : '';
  }
}

