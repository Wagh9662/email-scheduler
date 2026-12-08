---
name: code-conventions
description: The owner's coding rules for Email Scheduler - naming, folder structure, no duplicate code, no database queries inside loops, BSON Date storage, security checklist, English UI text, Hinglish communication, and tool gotchas. Use for any code change in this repository, and when reviewing code.
---

# Code conventions (owner's rules)

## Communication
- Talk to the owner in **Hinglish** (Roman Hindi + English), short and clear. Example: "Fix ho gaya, tests pass ho rahe hain. Deploy karna hai to bolo."
- All **UI text, code, comments, commit messages and docs in plain English**.

## Folder structure (put code where it belongs)
```
server.js                 start-up only
src/config.js             every setting from env (one place)
src/db.js                 MongoDB access, collection names (db.C.*), cache, batch helpers
src/auth.js               users, scrypt passwords, tokens, encrypt/decrypt
src/app.js                Express wiring
src/middleware/           security.js: HTTPS, headers, CORS, rate limits, upload budget, auth, errors
src/routes/<area>.routes.js   thin HTTP layer: validate input, call a service, return JSON
src/services/             business logic (mailer, jobs, scheduler, whatsapp, watchdog, jobfinder/)
src/lib/                  small pure helpers (validate.js, netguard.js)
public/                   index.html, help.html, sw.js, manifest, version.json
public/js/  public/css/  public/assets/
scripts/  tests/
```
New route file → mount in `src/app.js`. New front-end file → `<script src="js/x.js?v=…">` in `index.html` + `SHELL` in `public/sw.js`.

## Naming and style
- Clear, full names (`recipientCount`, `settingsById`), not `x`, `tmp`, `d2`. Functions are verbs (`cleanSettings`, `sendDueReports`).
- CommonJS on the server, IIFE modules + `window.UI`/`ES()` on the client; vanilla JS, no new frameworks or build steps.
- A one-line comment above each function/block says *why/what*, in plain English.
- Small focused functions; reuse helpers in `src/lib/validate.js` (`str`, `isValidEmail`, `parseList`, `safeId`, `cleanName`, `fieldError`) and `public/js/ui.js` (`esc`, `icon`, `openModal`, `setFieldError`, …).

## No duplicate code
- Before writing a helper, search (`Grep`) for an existing one. Shared logic goes to `src/lib/` or `public/js/ui.js`.
- One source of truth: collection names in `db.C`, settings in `config.js`, password rules from `/api/config`.

## No database queries inside loops (hard rule)
- Never `await db.put/get/collection().find…` per item in a `for`/`map`. Batch:
  - writes: `db.putMany(name, docs)` (one `bulkWrite`), `db.delMany(name, ids)`
  - reads: `$in` queries (`getFiles(ids)`, `getWaAuth(uid, keys)`), `jobPostStatsFor(userIds, since)`
  - job posts: `upsertJobPosts`, `updateJobPostScores` (bulk)
- Small collections (`users`, `jobs`, `templates`, `user_settings`, `daily_usage`, `job_finder`) are **mirrored in memory**: read them with `db.get/all/find` (sync, free). Writes go to MongoDB immediately.
- **Not cached**: `job_posts`, `attachments`, `wa_auth` — always query them with batched calls. Do not add large/growing collections to the cache.
- Build lookups once (`new Map(list.map(x => [x.id, x]))`) instead of `find` inside a loop.

## Variables
- No shadowed variables: inner loop/callback names must differ from outer ones (`for (const job of jobs) jobs.forEach((job) …)` is wrong). No reused single letters across nested scopes.
- `const` by default; `let` only when reassigned.

## Dates
- Every date is stored in MongoDB as a **real BSON Date**. `db.js` converts automatically: fields ending in `At` or `Until` (ISO strings) and the `date` day key (`YYYY-MM-DD` → midnight UTC). Inside the app they are ISO strings.
- So: name date fields `...At` / `...Until`, set them with `new Date().toISOString()`. Never store epoch numbers or locale strings. Non-cached collections (e.g. `job_posts`) must also be written through `db.js` helpers that apply `toStored()` (or pass real `Date` objects) — never raw ISO strings via `collection()` elsewhere.
- User-facing day boundaries use `config.APP_TZ` (Asia/Kolkata).

## Security checklist (every change)
- [ ] Rate limit on any new public, login-like, sending or expensive endpoint (`limits.*` in `security.js`).
- [ ] IDs from params/body pass `safeId()`; strings capped with `str(v, max)`; objects never passed straight into queries (NoSQL injection).
- [ ] Every resource lookup checks ownership (`doc.userId === req.user.id`) or `requireAdmin`.
- [ ] User/external data in `innerHTML` is escaped with `esc()` / `UI.esc()`; prefer `textContent`.
- [ ] CORS stays an allow-list (`ALLOWED_ORIGINS`); no `*`. CSP: no inline scripts, no external script hosts.
- [ ] Secrets only in env (`.env` locally, Render env live); never in code, logs, responses or commits. Passwords returned as `hasPassword` only; stored with `auth.encrypt`.
- [ ] Outbound connections to user-given hosts go through `resolvePublicHost` (SSRF).
- [ ] Error responses are friendly sentences (`{ field, error }`); no stack traces or internals.
- [ ] Uploads: size/type limits respected (`BLOCKED_EXT`, `MAX_TOTAL_MB`, `uploadSlot`).

## Tool gotchas
- Bash heredocs (`cat <<EOF`) and `sed` mangle backslashes and `$` — **use Write/Edit for any code with regex, `\`, or template literals**.
- Windows host: PowerShell and Git Bash are both available; use absolute paths with quotes (the folder name has a space: `d:\E-mail trigger`).
- The local folder is not the git repo for publishing — see `release-and-deploy`.

## Done means
- [ ] `npm test` passes; new behaviour has a test (`testing`)
- [ ] UI checked at desktop and phone size (`ui-design-system`)
- [ ] Owner told in Hinglish what changed and what to check
