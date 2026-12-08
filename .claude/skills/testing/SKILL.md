---
name: testing
description: How to run and extend Email Scheduler's tests (npm test with in-memory MongoDB and fake SMTP, HTTP and unit suites, fixtures) and the npm run dev playground. Use before any release, after changing server or parser code, or when adding a test suite or fixture.
---

# Testing

## Run everything
```bash
npm test          # node tests/run.js
```
- Exit code 0 and `All N tests passed.` = green. **All tests must pass before `npm run release` / any deploy.**
- Takes a while on first run (mongodb-memory-server downloads a MongoDB binary once).

What `tests/run.js` does:
- MongoDB: `TEST_MONGODB_URI` if set (e.g. CI service), else an **in-memory MongoDB** (`mongodb-memory-server`). DB name `email_scheduler_test`, dropped before every suite.
- Mail: fake SMTP server (`tests/helpers/fake-smtp.js`, `smtp-server`) on **127.0.0.1:2525** — 2525 because user SMTP is restricted to ports 25/465/587/2525. If 2525 is busy (e.g. `npm run dev` is running) it reuses that one.
- HTTP suites (`http: true`) get a **fresh database and a fresh `server.js` process** each, on `TEST_PORT` (default 4999), so rate limits start at zero. Server log is printed if it contains unhandled/TypeError/ReferenceError.
- Env for server and suites: `NODE_ENV=test`, `ALLOW_PRIVATE_SMTP_FOR_TESTS=true`, `SEND_DELAY_MS=300`, `INVITE_CODE=JOIN2026`, admin `admin@test.local` / `Admin@123`. Suites receive `BASE_URL`, `TEST_ADMIN_USER`, `TEST_ADMIN_PASSWORD`, `TEST_ADMIN_NAME`.

Current suites (`tests/suites/`): `api.test.mjs` (HTTP, auth/emails/settings/admin/security), `invite.test.mjs` (HTTP, invite links), `jobfinder.test.js` (service on the test DB, Gmail stubbed), `parsers.test.js` (alert parsers + matcher, no DB).

## Add a suite
1. Create `tests/suites/<name>.test.js` (CommonJS) or `.mjs` (top-level await, handy for HTTP).
2. Use the shared pattern:
   ```js
   let pass = 0, fail = 0;
   const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  -> ' + extra : ''}`); };
   // ... tests ...
   console.log(`\n${pass} passed, ${fail} failed`);
   process.exit(fail ? 1 : 0);
   ```
   The runner parses exactly `N passed, M failed`; if it is missing, the suite counts as failed.
3. Register it in the `SUITES` array in `tests/run.js`: `{ name: 'Readable name', file: 'suites/<name>.test.js', http: true }` (`http: true` only if it calls the API via `BASE_URL`).
4. Non-HTTP suites that need the DB call `await db.init()` themselves (they get `MONGODB_URI` from the runner). Stub network services by replacing module functions (e.g. `mailbox.scan = async () => …`) before requiring the code that uses them.
5. Test names are plain English sentences describing the behaviour.
6. Never point a suite at the live server or live database.

## Fixtures
- **Synthetic** job-alert emails: `tests/fixtures/alerts.json` — array of `{ name, from, subject, html }`, made-up companies/links. Safe to commit. Used by parsers, jobfinder suites and the dev seed.
- **Private real emails**: `tests/fixtures/private/*.eml` — real alert emails with personal data. Git-ignored (`.gitignore`), **never commit, never copy to the GitHub clone, never paste contents into chats, issues or commits**. `parsers.test.js` checks them only when the folder exists (otherwise prints "real-email checks skipped").
- When a real email exposes a parser bug: reproduce it with a minimal **synthetic** sample in `alerts.json`, fix the parser, add an assertion.

## Dev playground
```bash
npm run dev       # node tests/dev-server.js -> http://localhost:3999 (DEV_PORT to change)
```
- In-memory MongoDB + fake SMTP on 2525 + the real `server.js`, seeded with demo data; all thrown away on Ctrl+C.
- Logins: `admin@test.local` / `Admin@123` (super admin), `priya@example.com` / `Demo@1234` (custom SMTP, templates, scheduled emails, Job finder posts), `kuldeep@example.com` / `Demo@1234` (inactive).
- Use it for UI checks (see `ui-design-system`) and manual API tries. Emails go to the fake SMTP, nothing real is sent.

## Before release checklist
- [ ] `npm test` → all suites `ok`, exit 0
- [ ] New behaviour has at least one assertion
- [ ] UI changes checked in `npm run dev` at 1366x860 and 390x844
- [ ] No private fixtures or `.env` staged anywhere
