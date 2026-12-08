# Email Scheduler

Schedule emails and WhatsApp messages, with attachments, for many users.

- **Email:** To / CC / BCC, subject, message, attachments, a send time, and an optional daily repeat. Bulk sends of 500+ people, where each person gets their own copy.
- **Accounts:** people register with an invite code. Each user adds their own SMTP account (Gmail, Outlook, Brevo, Zoho or any other) under **Email configuration**.
- **WhatsApp:** each user links their own number with a QR code or a phone pairing code.
- **Super admin:** sees the user list with search, filter and pages. The admin can turn users on or off, allow the shared email account, or delete a user. The admin cannot see or change anyone's password.
- **History and templates:** sent history, saved templates and email lists, a job-application template, and an "emails left today" counter.

## Folder layout

```
server.js              start-up: database, web server, scheduler, watchdog, WhatsApp
src/
  config.js            all settings, read from environment variables
  db.js                MongoDB collections and indexes
  auth.js              users, passwords (scrypt), login tokens, encryption of SMTP passwords
  app.js               Express app: security middleware and routes
  middleware/          HTTPS, security headers, CORS, rate limits, upload limits, auth
  routes/              auth, emails, templates, account (settings/password/usage), whatsapp, admin
  services/            mailer, jobs, scheduler, whatsapp (+ waAuthState: WhatsApp logins kept in MongoDB), watchdog
  services/jobfinder/  Gmail job-alert reader: parsers, matcher, mailbox (IMAP, read-only), hourly loop
  lib/                 input validation, SMTP host safety check
scripts/release.js     stamps a new version before a deploy
public/                the web app (also served by Vercel)
  index.html, help.html, sw.js, manifest.webmanifest
  css/  js/  assets/icons/
```

## Run on your computer

```bash
npm install
copy .env.example .env      # then fill in MONGODB_URI, APP_PASSWORD, SESSION_SECRET, INVITE_CODE
npm start
```

Open http://localhost:3000. Log in as the admin (`APP_USER` / `APP_PASSWORD`), or register with the invite code.

## Put it live

**Backend on Render (free):**
1. Push this folder to GitHub. `.env` is git-ignored.
2. On Render choose **New → Blueprint** and pick the repository. It reads `render.yaml`.
3. Fill in `MONGODB_URI`, `APP_USER`, `APP_PASSWORD` and `INVITE_CODE`. Add the shared SMTP values if you want them. `SESSION_SECRET` is generated for you. Do not change it later.
4. In MongoDB Atlas **Network Access**, allow only Render's outbound IP addresses. You find them under the Render service → **Connect → Outbound**.
5. The free plan sleeps when idle. Create a job on cron-job.org that opens `https://<your-app>.onrender.com/health` every 5 minutes, so scheduled messages go out on time.

**Frontend on Vercel:** run `npm run release` first (it stamps a new version so open apps show *New version available*), then deploy the `public/` folder. `public/js/config.js` points the page at the Render URL. Put the Vercel URL in `ALLOWED_ORIGINS`.

## Job finder

Each user can connect their Gmail (with a **Gmail App Password**, read-only over IMAP). Every hour the app:

1. reads new **job-alert emails** from Naukri, LinkedIn, Indeed, Foundit and other portals. Unknown portals use a generic reader;
2. turns them into one list, removes duplicates, and gives each job a **match score** from the user's roles/skills (which can be filled from a resume PDF), cities, experience and "hide" words, with the reason shown;
3. flags likely **fake jobs** (registration fees, "earn daily", etc.);
4. spots **replies** to applications sent from this app. Every email gets a traceable `Message-ID`;
5. sends a **daily summary** to the user's own WhatsApp or email.

Applying stays one tap: **Open & apply** opens the job on the portal, and **Email HR** prefills the compose form.

Nothing in the mailbox is changed (it is opened read-only), and the App Password is stored encrypted.

## Admin login

The super admin logs in with `APP_USER` (an email address works) and `APP_PASSWORD`. After logging in, the admin can change the password under **Change password**. To reset a forgotten admin password, set a new `APP_PASSWORD` on Render: the new value replaces the old one.

## Updates

Every deploy should start with `npm run release`. It updates `public/version.json` and the version links. The web app, the installed app and the Android app check this file every few minutes and when the user returns to the app. If a newer version is live, they show an **Update now** prompt.

## Limits and safety

- Daily email limits apply per user. Sending pauses at the limit and continues the next day.
- Rate limits cover login, registration, sending and SMTP tests. Uploads are capped (10 files / 10 MB per message). Unsafe file types (.exe, .bat, .js …) are blocked.
- SMTP passwords are stored encrypted (AES-256-GCM) and are never sent back to the browser.
- The server only connects to public SMTP hosts on ports 25, 465, 587 and 2525.
- A watchdog restarts stuck jobs, watches memory, and removes finished jobs after 30 days. `/api/admin/health` shows its status.
