// Security for every request: HTTPS only, safe headers, CORS for known sites only,
// rate limits, login check and an error handler that never leaks internals.
const config = require('../config');
const auth = require('../auth');

// ---------- HTTPS + headers ----------
function httpsOnly(req, res, next) {
  if (config.IS_PROD && req.headers['x-forwarded-proto'] === 'http') {
    return res.redirect(301, `https://${req.headers.host}${req.originalUrl}`);
  }
  next();
}
function securityHeaders(req, res, next) {
  if (config.IS_PROD) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.set('Cross-Origin-Opener-Policy', 'same-origin');
  res.set('Content-Security-Policy', [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:",
    "connect-src 'self' https:", "font-src 'self'", "object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'", "form-action 'self'",
  ].join('; '));
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  next();
}

// ---------- CORS: only our own site(s) may call the API from a browser ----------
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
// Origins we would put into a link inside an email. Unlike CORS this does NOT trust the Host header,
// because a script can send any Host and would then receive a link pointing at its own site.
const isTrustedOrigin = (origin) => !!origin && (config.ALLOWED_ORIGINS.includes(origin)
  || origin === config.PUBLIC_URL || (!config.IS_PROD && LOCAL_ORIGIN.test(origin)));

// Where links in emails should point: the page the request came from if we know it, otherwise our own site.
function linkOrigin(req) {
  const origin = req.headers.origin;
  if (isTrustedOrigin(origin)) return origin;
  return config.ALLOWED_ORIGINS[0] || config.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
}

function cors(req, res, next) {
  const origin = req.headers.origin;
  if (origin) {
    const allowed = origin === `https://${req.headers.host}` || isTrustedOrigin(origin);
    if (!allowed) {
      if (req.method === 'OPTIONS' || req.path.startsWith('/api/')) return res.status(403).json({ error: 'Origin not allowed.' });
    } else {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.set('Access-Control-Max-Age', '600');
    }
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
}

// ---------- rate limits (in memory, per key, sliding window) ----------
function rateLimit({ windowMs, max, key, message }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
  }, Math.max(windowMs, 60000)).unref();
  return (req, res, next) => {
    const k = key(req);
    const now = Date.now();
    let h = hits.get(k);
    if (!h || h.reset <= now) { h = { count: 0, reset: now + windowMs }; hits.set(k, h); }
    h.count++;
    if (h.count > max) {
      res.set('Retry-After', String(Math.ceil((h.reset - now) / 1000)));
      return res.status(429).json({ error: message || 'Too many requests. Please slow down and try again shortly.' });
    }
    next();
  };
}
const byIp = (req) => req.ip || 'unknown';
const byUser = (req) => (req.user ? req.user.id : byIp(req));
// Same normalising as auth.normalizeEmail, so "A@x.com " and "a@x.com" share one counter.
const byEmail = (req) => `email:${String((req.body && req.body.email) || '').trim().toLowerCase().slice(0, 254)}`;
const RESET_LIMIT_MESSAGE = 'Too many reset requests. Try again in an hour.';

const limits = {
  login: rateLimit({ windowMs: 15 * 60000, max: 10, key: byIp, message: 'Too many sign-in attempts. Try again in 15 minutes.' }),
  inviteLookup: rateLimit({ windowMs: 10 * 60000, max: 30, key: byIp, message: 'Too many invite checks. Try again later.' }),
  register: rateLimit({ windowMs: 60 * 60000, max: 5, key: byIp, message: 'Too many sign-ups from this network. Try again later.' }),
  // Forgot password: per network, and per address so one inbox cannot be flooded from many networks.
  // The same answer for every address, so the limit does not reveal whether an account exists.
  resetByIp: rateLimit({ windowMs: 60 * 60000, max: 5, key: byIp, message: RESET_LIMIT_MESSAGE }),
  resetByEmail: rateLimit({ windowMs: 60 * 60000, max: 3, key: byEmail, message: RESET_LIMIT_MESSAGE }),
  api: rateLimit({ windowMs: 60000, max: 240, key: byUser }),
  send: rateLimit({ windowMs: 60000, max: 20, key: byUser, message: 'Too many messages scheduled in a minute. Wait a moment.' }),
  smtpTest: rateLimit({ windowMs: 10 * 60000, max: 8, key: byUser, message: 'Too many test attempts. Try again in a few minutes.' }),
  waLink: rateLimit({ windowMs: 10 * 60000, max: 10, key: byUser, message: 'Too many WhatsApp link attempts. Try again later.' }),
  documentUpload: rateLimit({ windowMs: 10 * 60000, max: 20, key: byUser, message: 'Too many uploads. Try again in a few minutes.' }),
  // Saving Job finder settings can rescore every saved post: a few saves a minute are plenty.
  jobFinderSettings: rateLimit({ windowMs: 60000, max: 10, key: byUser, message: 'Too many saves in a minute. Wait a moment and try again.' }),
};

// Uploads are held in memory while they are saved, so the total size being processed at once is capped
// (UPLOAD_BUDGET_MB). Small uploads pass straight through; when the budget is full, requests wait in line
// (up to UPLOAD_WAIT_MS) instead of failing.
const UPLOAD_WAIT_MS = 20000;
const UPLOAD_BUDGET_BYTES = config.UPLOAD_BUDGET_MB * 1024 * 1024;
const MAX_REQUEST_BYTES = (config.MAX_TOTAL_MB + 3) * 1024 * 1024;
let bytesInFlight = 0;
const uploadQueue = []; // { bytes, start }

function drainUploadQueue() {
  while (uploadQueue.length && bytesInFlight + uploadQueue[0].bytes <= UPLOAD_BUDGET_BYTES) {
    const waiting = uploadQueue.shift();
    bytesInFlight += waiting.bytes;
    waiting.start();
  }
}
function uploadSlot(req, res, next) {
  const declared = Number(req.headers['content-length']) || MAX_REQUEST_BYTES;
  if (declared > MAX_REQUEST_BYTES) return res.status(413).json({ field: 'attachments', error: `Attachments are larger than ${config.MAX_TOTAL_MB} MB in total.` });
  const bytes = Math.max(declared, 16 * 1024);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    bytesInFlight -= bytes;
    drainUploadQueue();
  };
  const begin = () => {
    if (res.headersSent || req.destroyed) return release();
    res.on('finish', release);
    res.on('close', release);
    next();
  };
  if (!uploadQueue.length && bytesInFlight + bytes <= UPLOAD_BUDGET_BYTES) {
    bytesInFlight += bytes;
    return begin();
  }
  const entry = { bytes, start: () => { clearTimeout(timer); begin(); } };
  const timer = setTimeout(() => {
    const index = uploadQueue.indexOf(entry);
    if (index >= 0) uploadQueue.splice(index, 1);
    if (!res.headersSent) res.status(503).json({ error: 'The server is busy. Please try again in a few seconds.' });
  }, UPLOAD_WAIT_MS);
  uploadQueue.push(entry);
}

// ---------- sign-in ----------
function requireAuth(req, res, next) {
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const user = token ? auth.userFromToken(token) : null;
  if (!user) return res.status(401).json({ error: 'Please log in.' });
  req.user = user;
  next();
}
function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'superadmin') return res.status(403).json({ error: 'Only the admin can do this.' });
  next();
}

// ---------- errors ----------
function notFound(req, res) {
  res.status(404).json({ error: 'Not found.' });
}
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) return res.status(400).json({ error: 'Invalid request.' });
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large.' });
  console.error('[error]', req.method, req.path, err && err.message);
  if (res.headersSent) return;
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
}

module.exports = { httpsOnly, securityHeaders, cors, linkOrigin, limits, uploadSlot, requireAuth, requireAdmin, notFound, errorHandler };
