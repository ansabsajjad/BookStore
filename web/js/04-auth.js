/* Bookstore Manager - Sign in and out, session restore, and the loaders that pull each table
   ---------------------------------------------------------------------------
   Part of the app, split out of one long file so each area is readable on its
   own. These are plain scripts, not modules: they all share one global scope
   and are loaded in numbered order by index.html, so a name declared here is
   visible to every file after it. That is why the order must not be changed -
   and why nothing here may be renamed without checking the others.
*/

/* ---------- Auth ---------- */
async function doLogin(){
  const email = document.getElementById('loginEmail').value.trim();
  const password = document.getElementById('loginPassword').value;
  const errBox = document.getElementById('login-error');
  errBox.textContent = '';
  if(!email || !password){ errBox.textContent = 'Enter email and password'; return; }
  if(!navigator.onLine){
    errBox.textContent = 'You need a connection to sign in. Once signed in, this device works offline.';
    return;
  }
  let data, error;
  try{ ({ data, error } = await sb.auth.signInWithPassword({ email, password })); }
  catch(e){ errBox.textContent = 'Could not reach the server. Check your connection.'; return; }
  if(error){
    /* supabase-js hands back a network failure as an error, not a throw, and its
       message is the browser's bare "Failed to fetch" — meaningless to a shop owner. */
    const netFail = error.name === 'AuthRetryableFetchError' || /failed to fetch|networkerror|load failed/i.test(error.message || '');
    errBox.textContent = netFail
      ? 'Could not reach the server. Check your internet connection and try again.'
      : error.message;
    return;
  }

  /* The local copy (and its queue) belongs to whoever signed in last. That is
     normally the same person signing back in after an expired session — then
     everything is kept and the queue goes up. A DIFFERENT account must not
     inherit it: its rows are stamped with the other account's id. */
  let cached = null;
  try{ cached = await cacheGet('user'); }catch(e){}
  if(cached && cached.id && cached.id !== data.user.id){
    let pending = 0;
    try{ pending = await outboxCount(); }catch(e){}
    if(pending){
      const ok = await askConfirm({
        title: 'Switch account and lose unsynced work?',
        message: 'This device still holds <b>' + pending + ' unsynced change' + (pending===1?'':'s') + '</b> from '
                 + '<b>' + escapeHtml(cached.email || 'another account') + '</b>. Signing in as a different account erases them. '
                 + 'To keep them, cancel and sign in as ' + escapeHtml(cached.email || 'that account') + '.',
        confirmText: 'Erase and switch'
      });
      if(!ok){
        try{ await sb.auth.signOut(); }catch(e){}
        errBox.textContent = 'Sign in as ' + (cached.email || 'the previous account') + ' to send the ' + pending + ' saved change' + (pending===1?'':'s') + '.';
        return;
      }
    }
    await clearLocal();
    db = { books:[], sales:[], suppliers:[], purchases:[], customers:[], payments:[], returns:[], settings: Object.assign({}, DEFAULT_SETTINGS) };
    cart = [];
    bumpData();
  }

  currentUser = data.user;
  await cachePut('user', { id: currentUser.id, email: currentUser.email });
  await afterLogin();
}

async function doLogout(){
  let pending = 0, refused = 0;
  try{ pending = await outboxCount(); }catch(e){}
  try{ refused = await rejectedCount(); }catch(e){}
  if(pending || refused){
    const parts = [];
    if(pending) parts.push('<b>' + pending + ' change' + (pending===1?'':'s') + '</b> on this device have not reached the server yet');
    if(refused) parts.push('<b>' + refused + ' change' + (refused===1?' was':'s were') + ' refused</b> by the server and are only kept here (Settings › Sync)');
    const ok = await askConfirm({
      title: 'Sign out with unsynced work?',
      message: parts.join(', and ') + '. Signing out erases the local copy and loses them.',
      confirmText: 'Sign out anyway'
    });
    if(!ok) return;
  }
  try{ await sb.auth.signOut(); }catch(e){}
  await clearLocal();
  currentUser = null;
  db = { books:[], sales:[], suppliers:[], purchases:[], customers:[], payments:[], returns:[], settings: Object.assign({}, DEFAULT_SETTINGS) };
  cart = [];
  bumpData();
  syncMeta = { userId:null, wm:{}, lastFull:0 };
  document.getElementById('app-root').classList.remove('ready');
  document.getElementById('login-screen').classList.remove('hidden');
  document.getElementById('loginPassword').value = '';
}

async function afterLogin(){
  reauthShown = false;
  if(lastSyncError === 'auth') lastSyncError = '';
  document.getElementById('login-error').textContent = '';
  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('app-root').classList.add('ready');
  await loadLocal();          // show the cached copy straight away, connection or not
  await loadSyncMeta();
  init();
  renderAll();
  updateSyncBadge();
  syncNow();                  // catch up in the background
}

async function checkExistingSession(){
  let session = null;
  try{
    const { data } = await sb.auth.getSession();
    session = data && data.session;
  }catch(e){ /* offline: fall through to the cached user below */ }

  if(session){
    currentUser = session.user;
    try{ await cachePut('user', { id: currentUser.id, email: currentUser.email }); }catch(e){}
  } else {
    // No live session. If this device has signed in before and the token has
    // simply not been refreshable offline, keep working from the local copy.
    let cached = null;
    try{ cached = await cacheGet('user'); }catch(e){}
    if(cached && cached.id && !navigator.onLine) currentUser = { id: cached.id, email: cached.email };
  }
  if(currentUser) await afterLogin();
}

/* ---------- Data loader (Supabase) ----------
   Supabase hands back at most 1000 rows per request (less if the project is
   set lower), and says nothing about the rest. A shop passes 1000 sales
   quickly, after which older bills — and the dues worked out from them —
   would silently disappear. So read page after page until one comes back
   empty. The id tiebreak keeps the paging stable when two rows share a date.
   With `since`, only rows changed at or after that server timestamp are read
   (the delta pull in 03-sync.js). */
async function fetchAllRows(table, orderCol, ascending, since){
  const PAGE = 1000;
  const out = [];
  for(let from = 0; ; ){
    let q = sb.from(table).select('*');
    if(since) q = q.gte('updated_at', since);
    const { data, error } = await q
      .order(orderCol, { ascending })
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1);
    if(error) throw error;
    if(!data || !data.length) break;
    out.push(...data);
    from += data.length;
  }
  return out;
}
