# Bookstore Manager

One codebase, two ways to run it:

- **Web** — `web/` is deployed to Vercel. Installable from Chrome or Edge ("Install app").
- **Windows** — `src-tauri/` wraps the *same* `web/` folder into an `.exe`, and updates itself from GitHub Releases.

Change something in `web/` and both get it: the web app on the next deploy, the desktop app on its next release.

```
web/                  the app — this is the whole frontend
  index.html            the page
  app.css               the styles
  js/01..15-*.js        the logic, loaded in numbered order (plain scripts, one shared scope)
  sw.js                 service worker: caches the app so it opens offline
  manifest.webmanifest  makes it installable
  vendor/supabase.js    bundled, not from a CDN — the app must start with no internet
  fonts/  icons/
src-tauri/            the Windows desktop shell
scripts/              build helpers (version from the git tag, service-worker version)
.github/workflows/    builds and publishes the installer on a version tag
supabase-*.sql        the database
```

---

## 1. Database

Run these in the Supabase SQL editor, in this order:

1. `supabase-schema.sql` — creates the tables. It **drops and recreates** them, so only run it on a new project (or one whose data you are happy to lose).
2. `supabase-credit-migration.sql` — payments, returns and due dates. Additive, safe on live data.
3. `supabase-improvements-migration.sql` — shared stock (`adjust_stock()` + `stock_moves`), rules the database enforces (no negative prices, amounts or stock; quantities of at least 1), and indexes for the sync. Additive, safe on live data, safe to run twice.

The app keeps working if 2 or 3 have not been run yet: without 2 there are no credit sales; without 3 stock falls back to the old "whole number" behaviour (fine with one till).

Things worth knowing about the data:

- Keys are `uuid`, minted by the app, because a till that is offline has to create rows without asking the server for a number.
- `receipt_no` is text, made by the app from the date and time of the sale plus a short code fixed to each device, e.g. `20261021-170905-K7Q`. Two tills can never mint the same number, online or offline, even in the same second; a second bill in the same second on one till gets `-2`. It is also unique per user in the database.
- Every table has `updated_at`, stamped by a trigger with the server's clock.
- Stock is never sent as a total. A sale sends "−1", a return "+1", a restock "+20": the server adds them up in `adjust_stock()`, and every movement is recorded in `stock_moves` with its reason. Each movement has its own id, so one re-sent after a dropped connection is applied once.

---

## 2. How offline works

The app never talks to Supabase to answer a question. It reads from an in-memory copy that is mirrored into **IndexedDB**, so everything renders instantly and works with the network unplugged.

Every change is saved in **one local step**: the in-memory copy, the IndexedDB copy and the **outbox** (the queue of changes for the server) are written together, so a sale, its payment and its stock moves are either all saved or — if the device's storage fails — none of them, and the cashier is told.

The sync engine drains the outbox whenever there is a connection — on launch, when the network comes back, every 60 seconds while the window is in view, and when you press **Sync now** in Settings. It always pushes the queue *before* pulling, and a pull is thrown away if anything changed on the till while it ran, so nothing done here can be overwritten by it.

Pulling is cheap: every minute only rows changed since the last sync are downloaded. A full download (which is how deletions made on another device are noticed) runs at sign-in, on **Sync now**, and every 10 minutes.

If the server **refuses** a change, it is not thrown away. Simple cases are repaired automatically (for example a sale for a customer that another till deleted: the customer is sent again). Anything else is moved to **Settings › Sync › Refused by the server**, where it can be retried, downloaded or discarded.

The pill in the header tells you where you stand: `Synced`, `3 waiting to sync`, `Offline · 3 waiting`, `Syncing…`, `Sign in needed`, `2 refused`.

**Signing in needs a connection the first time on each device.** After that the session is remembered and the app opens straight into the till with no internet. If the sign-in expires, the sign-in screen comes back with everything on the device kept; signing in as the same account sends it all.

**Signing out wipes the local copy.** If anything is still waiting or was refused, it warns you first and says how much would be lost.

### Several tills

With `supabase-improvements-migration.sql` run, several tills can sell at once, online or offline: stock is added up, receipt numbers never clash, and payments and returns are separate rows that never overwrite each other. Edits to the same book or customer on two tills at once are still "last one to sync wins".

---

## 3. Backups

- **Automatic, on each device:** once a day, after a successful sync, a full copy is kept in the device's own storage (the last 7 days). Settings › Backup & Restore lists them, with **Restore** and **Download**.
- **By hand:** **Export Backup (JSON)** downloads everything. **Restore from Backup File** brings a file back: every record keeps its id, so restoring the same file twice changes nothing, records that already exist are replaced by the backup's version, and nothing else is deleted. Incomplete records are skipped and counted. Older backups (from before records had uuid ids) can only bring back their books, and books already in the inventory are left alone.
- **Erase Data** only works online. It first sends everything waiting on the device and takes a backup, then erases directly on the server, and only says "erased" once the server has done it.
- For protection that does not depend on any device, turn on Supabase's own backups (point-in-time recovery) for the project.

---

## 4. Web deployment (Vercel)

`vercel.json` sets the site root to `web/` and runs `node scripts/stamp-sw.mjs` as the build command. Push to `main` and Vercel serves the new version.

The build step gives the service worker a new version name on every deploy (the commit hash), so there is nothing to bump by hand. Installed copies download the new version in the background and show **"A new version of the app is ready — Update now"**; otherwise it takes over the next time the app is opened. The whole app is always served as one version, so a deploy can never leave new and old files running together.

`/bookstore.html` redirects to `/` so old bookmarks keep working.

---

## 5. Windows app

### One-time setup

You need [Node](https://nodejs.org), [Rust](https://rustup.rs) and the Visual Studio C++ build tools. Then:

```bash
npm install
```

**Generate the update signing key** — this is what proves an update really came from you:

```bash
npm run keygen
```

It prints a public key and writes a private key. Then:

1. Paste the **public** key into `src-tauri/tauri.conf.json` → `plugins.updater.pubkey`.
2. In GitHub → Settings → Secrets and variables → Actions, add:
   - `TAURI_SIGNING_PRIVATE_KEY` — the contents of the private key file
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` — the password you chose (add it even if empty)
3. In GitHub → Settings → Actions → Workflow permissions, pick **Read and write permissions**.

Keep the private key somewhere safe. Losing it means installed copies can no longer verify updates and everyone has to reinstall by hand.

### Build locally

```bash
npm run dev      # opens the app with live reload
npm run build    # produces the installer
```

The installer lands in `src-tauri/target/release/bundle/nsis/`.

### Release an update

```bash
git tag v1.0.5
git push BookStore v1.0.5
```

That is all. GitHub Actions takes the version from the tag (`scripts/sync-version.mjs` writes it into `tauri.conf.json`, `Cargo.toml` and `package.json` on the build machine — nothing to edit by hand), builds the installer, signs it, and publishes it with `latest.json`. Tags must look like `v1.2.3`.

Installed copies check for it a few seconds after they start. If no bill has been started yet, the update installs and the app restarts straight away; if a bill is open, a banner offers **"Restart & update"** instead, so the app never restarts in the middle of a sale. With no connection the check fails quietly and the app opens as usual.

---

## 6. Notes

- The Supabase publishable key in `web/js/01-config.js` is meant to be public. Row Level Security is what protects the data — every policy restricts rows to `auth.uid()`.
- The desktop build runs no content security policy on purpose: Tauri injects nonces when a CSP is set, which would disable the inline `onclick` handlers the app uses. Nothing remote is loaded, and everything shown on screen is escaped.
- The service worker is skipped inside the desktop app, which already runs from local files.
- At the till, a barcode scanner (or typing an ISBN and pressing Enter) adds the book straight to the bill; **F9** completes the sale.
