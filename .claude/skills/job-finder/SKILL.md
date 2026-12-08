---
name: job-finder
description: Architecture and rules of the Job finder feature (Gmail job-alert reader, portal parsers, match scoring, reply detection, hourly loop, daily summary) and how to add a portal parser with a fixture and test. Use when working in src/services/jobfinder/**, src/routes/jobfinder.routes.js, public/js/jobfinder.js, or the job_posts collection.
---

# Job finder

## Architecture (`src/services/jobfinder/`)
| File | Role |
|---|---|
| `parsers.js` | `parseAlert({ from, html, date })` → list of jobs `{ portal, externalId, title, company, location, salary, tags, url, experience?, receivedAt }`. Portal chosen by sender domain (`PORTALS`); unknown senders use `generic()`. `ALERT_SENDERS` = Gmail search list. Uses cheerio. |
| `matcher.js` | `scoreJob(job, profile)` → `{ score 0-100, matched, reasons, excluded, scam }`; `keywordsFromResume(text)` picks known `SKILLS`. Plain rules, no AI. |
| `mailbox.js` | Gmail over IMAP (`imapflow`, imap.gmail.com:993). Opens "All Mail" by special-use flag **read-only**. Searches with Gmail `X-GM-RAW` (`imap.search({ gmraw: 'from:(a OR b) newer_than:2d' })`). Envelopes first, full source only for unseen Message-IDs; caps 60 alerts / 200 reply candidates per check. `explain()` maps IMAP errors to user sentences. |
| `index.js` | Settings (`job_finder` collection, cached), `check(uid)`, `rescore(uid)`, reply recording, daily summary, background loop, `forgetUser`. |
Routes: `src/routes/jobfinder.routes.js` (`/api/jobfinder/settings|test|resume|check|posts|posts/:id`). UI: `public/js/jobfinder.js`. Storage helpers in `src/db.js`: `upsertJobPosts`, `findJobPosts`, `setJobPostStatus`, `jobPostsForScoring`, `updateJobPostScores`, `jobPostStatsFor`, `deleteOldJobPosts`, `deleteJobPostsOf`.

## Flow
1. Loop every 5 min; picks up to 3 enabled users whose last check is ≥ 1 hour old (oldest first, active users only).
2. `check(uid)`: `mailbox.scan` → alerts (skip `processedIds`, keep last 500) + replies → `toPosts` (parse, de-dup by post id and by title+company across portals, score) → `db.upsertJobPosts` (one bulk call) → `recordReplies` (one `putMany`) → save settings (re-read first; user may have saved meanwhile) → notify new replies.
3. Post id = sha1(`uid|portal|externalId`) first 24 hex chars — stable, so re-reading an alert never duplicates.
4. Daily summary: when local time ≥ `reportTime` and not yet sent today; via WhatsApp to the user's own number, email to themselves, or off. Stats for all due users in one query (`jobPostStatsFor`).
5. Posts older than 30 days removed every 12 h. Changing keywords/cities triggers `rescore` (one read, one bulk write).
6. Reply detection relies on our Message-ID format `<es.JOBID.INDEX.RANDOM@domain>` (see `smtp-and-email`).

## Scoring rules (`scoreJob`)
- Excluded word anywhere in title/company/location → score 0, `excluded: true`.
- Keywords matched in the **title**: first match 50, +10 per extra, max +20.
- City: no cities set +10; city match +20 ("In your city"); else remote and `remoteOk` +15; else "Other city".
- Experience range in job vs `experienceYears` (±1 year tolerance): fits +10, else −15.
- "Easy apply" tag +5; "Just posted"/"Actively recruiting" +5.
- Scam patterns (fees, deposits, "earn daily", WhatsApp/Telegram, typing jobs, …) → flagged and capped at 30 (flagged, not hidden).
- Clamp 0–100. Every point change must add a human-readable entry to `reasons` when it matters to the user.
If you change weights, update the matcher assertions in `tests/suites/parsers.test.js`.

## Add a portal parser
1. Get a real alert email locally, save as `tests/fixtures/private/<portal>-N.eml` (git-ignored; never commit or share).
2. Write a **synthetic** sample in `tests/fixtures/alerts.json`: `{ "name": "<portal>", "from": "alerts@<portal-domain>", "subject": "...", "html": "..." }` mirroring the real structure with fake companies, ids and links. Include tricky bits (duplicate links to one job, manage/unsubscribe links, ratings, salary text).
3. In `parsers.js` add `function <portal>($) { … }` using the shared helpers: `collect($, isJobLink, keyOf)` (one card per job), `pieces($, card)`, `splitTags`, `salaryIn`, `paramOf`, `clean`. Return the job fields above with a **clean canonical url** (strip tracking params) and a stable `externalId`.
4. Register it in `PORTALS` (`{ name, match: /domain$/i, parse }`) and add the sender to `ALERT_SENDERS` if missing.
5. Add assertions to `tests/suites/parsers.test.js` (`byName.<portal>`): count, title/company/location split, url, salary, ignored links. The private `.eml` files are checked automatically (all fields clean).
6. `npm test` must pass. The dev seed (`npm run dev`) shows the new portal's posts for priya.

## Privacy rules (non-negotiable)
- Mailbox is **read-only**: open with `readOnly: true`, never set flags, move, delete or send through IMAP.
- Gmail **App Password** only (16 letters, spaces stripped); stored as `passEnc` via `auth.encrypt`; `publicSettings` returns only `hasPassword`. Never log or return it.
- Only Gmail addresses accepted. Keep processed Message-IDs, not email bodies; store only parsed job fields.
- Never commit real emails, resumes or users' job data; never paste them into commits, issues or chat.
- `forgetUser(uid)` must remove settings and all posts when an account is deleted.
- No DB calls inside loops (batch helpers above) — see `code-conventions`.
