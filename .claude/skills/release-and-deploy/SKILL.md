---
name: release-and-deploy
description: How to release and deploy Email Scheduler - npm run release version stamping, copying files into the separate GitHub clone, Render manual deploy of the backend, Vercel deploy of public/, post-deploy checks and live-safety rules. Use only when the owner asks to release, push to GitHub, or deploy, or when explaining how updates reach users.
---

# Release and deploy

Only do this when the owner explicitly asks. Never on your own initiative.

## Where things live
- **Local working folder** `d:\E-mail trigger` — NOT a git repo for the product (do not run git here for publishing).
- **GitHub** `Wagh9662/email-scheduler` — a **separate clone** elsewhere on disk. Files are copied into it, then committed and pushed there.
- **Backend**: Render web service `email-scheduler` (`render.yaml`, Node, free plan) → `https://email-scheduler-u1ew.onrender.com`. **Auto-deploy is off**.
- **Frontend**: Vercel project serving `public/` → `https://email-scheduler-psi-ochre.vercel.app` (must be in `ALLOWED_ORIGINS`). `public/js/config.js` points the page at the Render URL (localhost uses same origin).
- **Database**: MongoDB Atlas; Network Access allows only Render's outbound IP ranges (so local machines cannot reach live data — that is intended).

## 1. Pre-flight
- [ ] `npm test` passes (see `testing`). No release with a failing test.
- [ ] UI changes checked at 1366x860 and 390x844 (see `ui-design-system`).
- [ ] New JS/CSS files are listed in `SHELL` in `public/sw.js` and linked in `index.html` with `?v=…`.

## 2. Stamp the version
```bash
npm run release     # node scripts/release.js
```
It writes one version (`YYYY.MM.DD-HHMM`, India time) into:
- `public/version.json` — what open apps poll (`public/js/update.js`, every 5 min and on focus)
- `<meta name="app-version">` and every `css/…`/`js/…` `?v=` link in `index.html` and `help.html`
- `const CACHE = 'es-shell-…'` in `public/sw.js` — new service worker drops the old offline copy
Result: web, installed PWA and the Android wrapper show **"New version available → Update now"**. The script throws "Nothing to update in …" if a pattern is missing — fix the markup, do not bypass it. Run it once per deploy, after all edits.

## 3. Copy into the GitHub clone
Copy only these (preserve paths):
- `server.js`, `package.json`, `package-lock.json`, `render.yaml`, `.env.example`, `.gitignore`, `README.md`
- `src/**`, `scripts/**`
- `public/**` **except** `*.apk` (`public/download/*.apk`)
- `tests/**` **except** `tests/fixtures/private/`
- `.claude/skills/**`
Never copy: `.env`, `data/`, `node_modules/`, `.playwright-mcp/`, `android-app*/`, logs, private fixtures. Files deleted locally must be deleted in the clone too. Review `git status`/`git diff` in the clone, then commit and push (only when asked).

## 4. Deploy order
- If the frontend needs **new or changed API endpoints, deploy the backend first**, wait until it is live, then the frontend. Old frontend + new backend must keep working (additive API changes).
- **Render**: dashboard → service → **Manual Deploy → "Deploy latest commit"**. Watch the log until `Email scheduler on port …`. Free plan sleeps; a cron-job.org ping of `/health` every 5 minutes keeps it awake.
- **Vercel**: from a folder already linked to the Vercel project (has `.vercel/`) containing the `public/` contents: `npx vercel --prod`. `public/vercel.json` sets no-cache for `sw.js`, `version.json`, HTML, manifest and the `assetlinks.json` rewrite — keep it.

## 5. Verify after deploy
```bash
curl -s https://email-scheduler-u1ew.onrender.com/health        # {"ok":true,...}
curl -s https://email-scheduler-u1ew.onrender.com/api/config    # expected fields, e.g. smtpBlockedPorts [25,465,587]
curl -s https://email-scheduler-psi-ochre.vercel.app/version.json  # equals the stamped version
```
Then open the live site, log in with the owner's own account, and confirm the update prompt / new version and the changed feature. Report results to the owner.

## Live-safety rules
- **Never run destructive or bulk tests against live users or the live database** (no registering spam users, no mass sends, no deletes). Testing happens in `npm test` / `npm run dev`.
- **`SESSION_SECRET` must never change** — it signs logins and encrypts saved SMTP and Gmail App Passwords; changing it logs everyone out and makes every saved password unreadable.
- Secrets live only in Render env vars / local `.env`. Never commit them, never print them.
- Live SMTP works only on port 2525 (Render blocks 25/465/587) — see `smtp-and-email`.
- Canary / staged rollout is a pending idea; build it only when the owner asks.
