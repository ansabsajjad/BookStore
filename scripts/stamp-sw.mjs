/* Gives the service worker a new version name on every deploy.
   --------------------------------------------------------------------------
   web/sw.js caches the whole app under one version name. If that name stays
   the same, browsers that already have the app installed never pick up a new
   deploy. Vercel runs this as the build command (see vercel.json): it writes
   the commit hash (or, outside Vercel, the current time) into sw.js in place
   of __BUILD_ID__. Nothing is committed back — only the deployed copy changes.

   Run by hand to see what it would do:
       node scripts/stamp-sw.mjs
*/

import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'web/sw.js';
const id = (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 12)
        || new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);

const src = readFileSync(FILE, 'utf8');
if(!src.includes('__BUILD_ID__')){
  console.log(`${FILE} has no __BUILD_ID__ placeholder (already stamped?) — left as it is.`);
  process.exit(0);
}
writeFileSync(FILE, src.replace(/__BUILD_ID__/g, id));
console.log(`Service worker version set to ${id}.`);
