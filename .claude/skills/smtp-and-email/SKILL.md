---
name: smtp-and-email
description: How Email Scheduler sends mail - shared vs custom SMTP, SSRF guard, allowed/blocked ports on Render, friendly SMTP error mapping, Brevo setup, daily quotas, traceable Message-IDs and SMTP password encryption. Use when touching src/services/mailer.js, src/services/scheduler.js, src/lib/netguard.js, the Email configuration UI, or debugging "email not sending".
---

# SMTP and email sending

## Files
- `src/services/mailer.js` — settings, transports, test, error mapping, daily counters, `contextFor(user)`
- `src/services/scheduler.js` — picks due jobs, sends, builds the Message-ID, retries
- `src/lib/netguard.js` — `resolvePublicHost(host)` SSRF guard
- `src/routes/account.routes.js` — `/api/settings` (save/test SMTP), `/api/usage`
- `src/config.js` — `SMTP`, `MAIL_FROM`, `MAIL_SENDERS`, `SHARED_DAILY_LIMIT`, `CUSTOM_DAILY_LIMIT_MAX`, `SMTP_ALLOWED_PORTS`, `SMTP_BLOCKED_PORTS`, `ALLOW_PRIVATE_SMTP_FOR_TESTS`
- UI: `public/js/account.js` (Email configuration modal, blocked-port note)

## Two sending modes
1. **Shared** (`mode: 'default'`): the admin's account from env (`SMTP_HOST/PORT/SECURE/USER/PASS`, `MAIL_FROM`, extra verified senders in `MAIL_SENDERS`). Only the super admin and users with `allowDefault` (`canUseShared`). Quota key `shared`, limit `MAIL_DAILY_LIMIT` (default 300) — one pool for everyone on it.
2. **Custom** (`mode: 'custom'`): the user's own SMTP saved in `user_settings`. Quota key `u:<userId>`, limit `min(user dailyLimit, CUSTOM_DAILY_LIMIT_MAX)`.

Always go through `mailer.contextFor(user)` → `{ kind, transport, quotaKey, limit, from(job) }`, check `mailer.remaining(ctx)`, and call `mailer.addUsed(ctx.quotaKey, n)` after sending. Never build a nodemailer transport elsewhere.

## Daily limits
- Counter docs in `daily_usage` with id `<quotaKey>:<YYYY-MM-DD>`; the day is in `APP_TIMEZONE` (default Asia/Kolkata).
- At the limit the scheduler pauses the job and continues the next day — it does not fail it.
- Admin list uses `summariesFor(users)` (one pass, no per-user queries).

## Custom SMTP safety
- Ports: only `SMTP_ALLOWED_PORTS` = 25, 465, 587, 2525 (`cleanSmtpInput` rejects others).
- SSRF guard: `buildCustomTransport` calls `resolvePublicHost(host)`, which refuses localhost, private/loopback/link-local/CGNAT/multicast IPv4 and IPv6, and **pins** the checked IP (connect to the IP, `tls.servername` = original host). Never bypass it. `ALLOW_PRIVATE_SMTP_FOR_TESTS=true` (tests/dev only; forced off in production/Render) skips it so the fake SMTP on 127.0.0.1 works.
- TLS: `secure` = `'ssl'` or port 465 in `auto`; otherwise `requireTLS` (except port 25 / tests) so the password is never sent in clear. `minVersion: TLSv1.2`.
- Header injection: `fromName` must not contain `< > "` or line breaks (`hasUnsafeHeaderChars`).
- Timeouts: connection/greeting 15s, socket 60s.
- Transports are cached per user and rebuilt when `updatedAt` changes; call `forgetTransport(uid)` after settings change/delete.

## Render free plan blocks ports
- Render free blocks outgoing 25, 465 and 587. **Only 2525 works live.** So Gmail/Outlook/Zoho SMTP cannot work from the live server.
- `SMTP_BLOCKED_PORTS` defaults to `25,465,587` when `RENDER` is set (override by env). It is exposed as `smtpBlockedPorts` in `/api/config`; the Email configuration modal shows a note.
- Recommended provider: **Brevo** (free, 300/day): host `smtp-relay.brevo.com`, port `2525`, security STARTTLS/auto, user = Brevo SMTP login, password = Brevo SMTP key (not the account password). The From address must be a verified sender in Brevo. Other 2525 options: SendGrid, Mailgun, SMTP2GO.

## Friendly errors
`explainSmtpError(error, smtp)` → `{ field, message }` where `field` is the form box to mark (`host`, `port`, `pass`, or null):
- blocked port + timeout/connection error → "hosting provider blocks it, use 2525 …"
- `EDNS/ENOTFOUND/EAI_AGAIN` → host; `ECONNREFUSED/ETIMEDOUT/ECONNECTION/ESOCKET` → port; `EAUTH`/`535` → pass (mention Gmail App Password)
- own validation errors (no code) pass through with `error.field`
When you meet a new raw error in logs, add a mapping here instead of showing raw nodemailer text. The route returns `{ field, error }` and the UI calls `UI.setFieldError(field, …)`.

## Traceable Message-ID (do not change the format)
`scheduler.messageIdFor(job, index, from)` → `<es.JOBID.INDEX.RANDOM@domain>` (domain = sender's domain; RANDOM = 8 hex chars). `index` 0 for a single send, recipient index for "separate" bulk sends.
Job finder reply detection (`src/services/jobfinder/mailbox.js`) matches `/<es\.([\w-]{6,64})\.(\d+)\.\w+@/` in In-Reply-To/References to attach replies to the job. Changing the format breaks reply tracking — update both places and the tests together if you ever must.

## Passwords never leave the server
- SMTP passwords are stored only as `smtp.passEnc` = `auth.encrypt(pass)` (AES-256-GCM, key derived from `SESSION_SECRET`). Decrypt only right before building a transport.
- `publicSettings()` returns `hasPassword: true/false`, never the password or `passEnc`. Empty password on save = keep the old one (only if host and user did not change).
- Do not log passwords, transports' auth, or full settings objects.
- Changing `SESSION_SECRET` makes every saved password unreadable — never do it.

## Checklist for mail changes
- [ ] Goes through `contextFor` / `remaining` / `addUsed`
- [ ] No new port or host path that skips `resolvePublicHost`
- [ ] New error codes mapped in `explainSmtpError`
- [ ] Nothing returns `pass`/`passEnc` to the browser
- [ ] `npm test` passes (fake SMTP on 2525 receives the mail; see `testing`)
- [ ] Remember live = port 2525 only when advising users
