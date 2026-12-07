// Address of the server (API + scheduler) that this page talks to.
// The Render server runs the scheduler; the Vercel copy of this page calls it here.
// Locally (http://localhost) the page talks to the local server instead.
window.API_BASE = /^(localhost|127\.0\.0\.1)$/.test(location.hostname)
  ? ""
  : "https://email-scheduler-u1ew.onrender.com";
