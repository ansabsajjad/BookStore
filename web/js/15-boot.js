/* Bookstore Manager - Service worker registration, updates, and the start-up calls. Must load last.
   ---------------------------------------------------------------------------
   Part of the app, split out of one long file so each area is readable on its
   own. These are plain scripts, not modules: they all share one global scope
   and are loaded in numbered order by index.html, so a name declared here is
   visible to every file after it. That is why the order must not be changed -
   and why nothing here may be renamed without checking the others.
*/

/* ---------- Update banner (shared by the website and the desktop app) ---------- */
function showUpdateBanner(text, buttonText, onClick){
  const bar = document.getElementById('updateBanner');
  if(!bar) return;
  bar.innerHTML = '<span>' + escapeHtml(text) + '</span>'
    + '<button class="btn small" type="button" id="updateBannerBtn">' + escapeHtml(buttonText) + '</button>'
    + '<button class="link-btn" type="button" id="updateBannerLater">Later</button>';
  bar.hidden = false;
  document.getElementById('updateBannerBtn').onclick = onClick;
  document.getElementById('updateBannerLater').onclick = ()=>{ bar.hidden = true; };
}
/* Never restart in the middle of a bill. */
function safeToRestart(){
  if(typeof saleInProgress !== 'undefined' && saleInProgress) return false;
  if(typeof cart !== 'undefined' && cart.length) return false;
  if(document.querySelector('#receipt-modal.show, #confirm-modal.show, #pay-modal.show, #return-modal.show, #cust-modal.show, #wipe-modal.show')) return false;
  return true;
}

/* ---------- Website: the service worker ----------
   It caches the whole app as one version, so a deploy can never leave a mix
   of old and new files running together. A new version is downloaded in the
   background; the banner then offers to switch to it (the page reloads), and
   otherwise it simply takes over the next time the app is opened. It is
   skipped inside the desktop build, which already runs from local files. */
const isDesktopApp = !!(window.__TAURI_INTERNALS__ || window.__TAURI__) || /tauri\.localhost$/.test(location.hostname);
if('serviceWorker' in navigator && !isDesktopApp && location.protocol.indexOf('http') === 0){
  window.addEventListener('load', ()=>{
    navigator.serviceWorker.register('sw.js').then(reg=>{
      const offer = worker => {
        if(!worker || !navigator.serviceWorker.controller) return;   // first install: nothing to replace
        showUpdateBanner('A new version of the app is ready.', 'Update now', ()=>{
          if(!safeToRestart()){ toast('Finish or clear the current bill first, then update'); return; }
          worker.postMessage('skipWaiting');
        });
      };
      if(reg.waiting) offer(reg.waiting);
      reg.addEventListener('updatefound', ()=>{
        const w = reg.installing;
        if(w) w.addEventListener('statechange', ()=>{ if(w.state === 'installed') offer(w); });
      });
      setInterval(()=>{ reg.update().catch(()=>{}); }, 30 * 60 * 1000);
    }).catch(err=>console.warn('service worker not registered', err));
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', ()=>{
      if(reloading) return;
      reloading = true;
      location.reload();
    });
  });
}

/* ---------- Desktop app: updates ----------
   The desktop shell (src-tauri/src/main.rs) no longer installs updates on its
   own — it used to restart the app in the middle of a sale. It is asked here
   instead: right after start-up an update is installed straight away if no
   bill has been started; otherwise a banner offers "Restart & update" for
   when the counter is quiet. */
async function desktopInvoke(cmd){
  const t = window.__TAURI_INTERNALS__;
  if(!t || typeof t.invoke !== 'function') throw new Error('desktop bridge unavailable');
  return t.invoke(cmd);
}
async function checkDesktopUpdate(){
  if(!isDesktopApp || !navigator.onLine) return;
  let version = null;
  try{ version = await desktopInvoke('check_update'); }catch(e){ console.warn('update check skipped:', e); return; }
  if(!version) return;
  const install = async ()=>{
    if(!safeToRestart()){ toast('Finish or clear the current bill first, then update'); return; }
    toast('Downloading update ' + version + ' — the app restarts by itself when it is ready', { ms: 15000, now: true });
    try{ await desktopInvoke('install_update'); }
    catch(e){ toast('Update failed: ' + ((e && e.message) || e) + '. It will be offered again next time.', { ms: 8000 }); }
  };
  if(safeToRestart() && performance.now() < 90000) install();
  else showUpdateBanner('Update ' + version + ' is ready.', 'Restart & update', install);
}

/* The confirm dialog sits inside #app-root in the markup, which is hidden
   while the sign-in screen is up. Lift it to the top level so it can also be
   asked from there (switching account with unsynced work). Its listeners
   travel with it; its styles hang off its own id, not its parent. */
(()=>{ const cm = document.getElementById('confirm-modal');
       if(cm && cm.parentElement !== document.body) document.body.appendChild(cm); })();

initCombos();
initRangeFilters();
guardPhoneInput('custPhone');
guardPhoneInput('custFormPhone');
guardPhoneInput('supPhone');
enhanceClears();
paintThemeButton();
updateSyncBadge();
decorateTables();
document.addEventListener('keydown', billingShortcut);
document.getElementById('toast')?.addEventListener('click', hideToast);
document.getElementById('loginEmail').addEventListener('keydown', e=>{ if(e.key==='Enter') doLogin(); });
document.getElementById('loginPassword').addEventListener('keydown', e=>{ if(e.key==='Enter') doLogin(); });
checkExistingSession();
setTimeout(checkDesktopUpdate, 4000);
