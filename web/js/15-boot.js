/* Bookstore Manager - Service worker registration and the start-up calls. Must load last.
   ---------------------------------------------------------------------------
   Part of the app, split out of one long file so each area is readable on its
   own. These are plain scripts, not modules: they all share one global scope
   and are loaded in numbered order by index.html, so a name declared here is
   visible to every file after it. That is why the order must not be changed -
   and why nothing here may be renamed without checking the others.
*/

/* The service worker caches the app shell so it opens with no connection.
   It is skipped inside the desktop build, which already runs from local files. */
const isDesktopApp = !!(window.__TAURI_INTERNALS__ || window.__TAURI__) || /tauri\.localhost$/.test(location.hostname);
if('serviceWorker' in navigator && !isDesktopApp && location.protocol.indexOf('http') === 0){
  window.addEventListener('load', ()=>{
    navigator.serviceWorker.register('sw.js').catch(err=>console.warn('service worker not registered', err));
  });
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
document.getElementById('loginEmail').addEventListener('keydown', e=>{ if(e.key==='Enter') doLogin(); });
document.getElementById('loginPassword').addEventListener('keydown', e=>{ if(e.key==='Enter') doLogin(); });
checkExistingSession();
