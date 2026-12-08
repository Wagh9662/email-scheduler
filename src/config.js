// All settings in one place. Values come from environment variables (Render → Environment, or .env locally).
require('dotenv').config();
const path = require('path');

const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v !== undefined ? Number(v) : d);
const bool = (v, d) => (v === undefined || v === '' ? d : String(v).toLowerCase() === 'true');

module.exports = {
  PORT: num(process.env.PORT, 3000),
  PUBLIC_DIR: path.join(__dirname, '..', 'public'),
  IS_PROD: process.env.NODE_ENV === 'production' || !!process.env.RENDER,

  // Sign-in
  INVITE_CODE: process.env.INVITE_CODE || '',              // empty = registration closed
  TOKEN_DAYS: 7,

  // Who may call the API from a browser (comma separated). Empty = same site only.
  ALLOWED_ORIGINS: String(process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  // This server's own public address, for links in emails. Render sets RENDER_EXTERNAL_URL by itself.
  // Without it the Host header is used, which a client can fake, so set one of these in production.
  PUBLIC_URL: String(process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, ''),

  // Shared mail account (the admin's Brevo / Gmail). Only the admin, and users the admin allows, may use it.
  SMTP: {
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: num(process.env.SMTP_PORT, 465),
    secure: bool(process.env.SMTP_SECURE, true),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
  },
  MAIL_FROM: process.env.MAIL_FROM || process.env.SMTP_USER || '',
  MAIL_SENDERS: String(process.env.MAIL_SENDERS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean),
  SHARED_DAILY_LIMIT: num(process.env.MAIL_DAILY_LIMIT, 300),
  CUSTOM_DAILY_LIMIT_MAX: num(process.env.CUSTOM_DAILY_LIMIT_MAX, 2000),
  APP_TZ: process.env.APP_TIMEZONE || 'Asia/Kolkata',

  // Custom SMTP: only these ports, never private / internal addresses (stops SSRF through the "SMTP host" box).
  SMTP_ALLOWED_PORTS: [25, 465, 587, 2525],
  // Ports the host blocks for outgoing mail (Render's free plan blocks 25, 465 and 587). Comma separated.
  SMTP_BLOCKED_PORTS: String(process.env.SMTP_BLOCKED_PORTS ?? (process.env.RENDER ? '25,465,587' : '')).split(',').map(Number).filter(Boolean),
  // Local testing only (a fake SMTP on this PC). Ignored in production.
  ALLOW_PRIVATE_SMTP_FOR_TESTS: process.env.ALLOW_PRIVATE_SMTP_FOR_TESTS === 'true' && !(process.env.NODE_ENV === 'production' || process.env.RENDER),

  // Messages
  MAX_FILES: 10,
  MAX_TOTAL_MB: num(process.env.MAX_TOTAL_MB, 10),
  // Attachments of a user's scheduled / running messages kept in the database at once (the free database is 512 MB).
  ATTACHMENT_QUOTA_MB: num(process.env.ATTACHMENT_QUOTA_MB, 50),
  MAX_RECIPIENTS: num(process.env.MAX_RECIPIENTS, 1000),
  MAX_TOGETHER: 50,
  MAX_SUBJECT: 255,
  MAX_BODY_CHARS: 200000,
  MAX_ACTIVE_JOBS_PER_USER: num(process.env.MAX_ACTIVE_JOBS_PER_USER, 200),
  MAX_TEMPLATES: 100,
  SEND_DELAY_MS: num(process.env.SEND_DELAY_MS, 1500),
  WA_MAX_PER_JOB: num(process.env.WA_MAX_PER_JOB, 100),
  BLOCKED_EXT: new Set(['.exe', '.bat', '.cmd', '.com', '.msi', '.scr', '.vbs', '.js', '.jse', '.wsf',
    '.ps1', '.jar', '.apk', '.dll', '.reg', '.hta', '.cpl', '.lnk']),

  // Scheduler: different users run in parallel, one job per user at a time.
  CHECK_EVERY_MS: 5000,
  MAX_PARALLEL_JOBS: num(process.env.MAX_PARALLEL_JOBS, 10),
  UPLOAD_BUDGET_MB: num(process.env.UPLOAD_BUDGET_MB, 60), // total size of uploads processed at the same time
};
