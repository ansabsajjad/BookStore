/* Bookstore Manager - Supabase client and the signed-in user
   ---------------------------------------------------------------------------
   Part of the app, split out of one long file so each area is readable on its
   own. These are plain scripts, not modules: they all share one global scope
   and are loaded in numbered order by index.html, so a name declared here is
   visible to every file after it. That is why the order must not be changed -
   and why nothing here may be renamed without checking the others.
*/

/* ---------- Supabase setup ---------- */
const SUPABASE_URL = 'https://gnanyzxhoybwerbyfjgk.supabase.co';
const SUPABASE_KEY = 'sb_publishable_PduoEKeCwv2zBW9SCVZ-DA_Ps4L63ji';
/* If the library somehow fails to load, the app still opens and works on its
   local copy — every server call just reports itself as offline. */
const sb = window.supabase
  ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth:{ persistSession:true, autoRefreshToken:true } })
  : (()=>{
      const dead = { message:'Supabase library unavailable (network)' };
      const q = { select:()=>q, insert:()=>q, update:()=>q, upsert:()=>q, delete:()=>q, eq:()=>q,
                  order:()=>q, limit:()=>q, range:()=>q, gte:()=>q, gt:()=>q, maybeSingle:async()=>({data:null,error:dead}),
                  then:r=>r({data:null,error:dead}) };
      return { auth:{ getSession:async()=>({data:{session:null}}), signInWithPassword:async()=>({error:dead}), signOut:async()=>{} },
               from:()=>q, rpc:async()=>({data:null,error:dead}) };
    })();

let currentUser = null;

