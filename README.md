# Email Scheduler

A web page where you fill in **To / CC / BCC / Subject / Message / Attachments**, pick a **date and time**, and the email goes out at that time.
It handles bulk sends too (for example 500 recipients): each person gets their own copy and nobody sees the other addresses.

## Run on your computer

```bash
npm install
copy .env.example .env      # then open .env and fill in your mail details
npm start
```
Open http://localhost:3000

### Gmail setup
1. Turn on 2-Step Verification on the Google account.
2. Create an App Password at https://myaccount.google.com/apppasswords.
3. Put the email in `SMTP_USER` and the 16-character app password in `SMTP_PASS`.

The top of the page shows "✅ Sending from …" when the connection works.

## Bulk sending (500+ recipients)
- Paste the addresses into **To**, or use **Load list from CSV / TXT** (it pulls every email address it finds in the file).
- Tick **Send separately to each recipient**. The page ticks it for you when there are more than 50 addresses, and the server refuses a list that size without it.
- Emails go out one at a time, 1.5 seconds apart (`SEND_DELAY_MS`). 500 emails take about 13 minutes.
- **CC and BCC get one copy only**, with the first email, not 500 copies.
- The list shows progress (e.g. 230/500) and which addresses failed. **Stop sending** stops the rest.
- After 5 errors in a row (usually a daily limit) the job pauses and tries again in 10 minutes. It continues from where it stopped and never resends to the people who already got it.

**Daily limits:** a free Gmail account can send to about **500 recipients a day**, so 500 people plus CC will hit the limit. For regular bulk sends, use **Google Workspace** (2,000 a day) or a sending service with SMTP (Brevo, SendGrid, Amazon SES, Mailgun). For those, only `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` and `SMTP_PASS` change.

## Put it live (Render)
1. Push this folder to a GitHub repository. `.env` is git-ignored, so your password is not uploaded.
2. On https://render.com choose **New → Blueprint** and select the repository. It reads `render.yaml`.
3. Fill in the environment variables (the same values as in `.env`). **Set `APP_USER` / `APP_PASSWORD`.** Without them anyone who finds the URL can send email from your account.
4. Deploy. You get a URL like `https://email-scheduler-xxxx.onrender.com`.

Notes:
- Use a **paid plan (Starter)**. The free plan sleeps when nobody is using it, so scheduled emails would not go out on time. It also has no disk, so scheduled emails would be lost on restart.
- Some hosts block SMTP ports 465/587 on cheap or free plans. If the status shows a connection timeout, use a sending service on port **2525** (Brevo, SendGrid and Mailgun support it) or run the app on a VPS.

Any Node 18+ host works (Railway, a VPS with `pm2`, etc.). Keep the `DATA_DIR` folder on persistent storage.
