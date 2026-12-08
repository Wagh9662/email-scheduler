// A local SMTP server for tests: accepts any login, stores nothing on disk, counts and remembers recent messages.
// Test suites run in other processes, so the full text of the last messages is also served over HTTP on the next
// port (SMTP 2525 -> http://127.0.0.1:2526/messages?to=someone@x.com), e.g. to read a password reset link.
const http = require('http');
const { SMTPServer } = require('smtp-server');

const KEEP_HEADERS = 500;
const KEEP_FULL_TEXT = 50; // full messages are bigger (attachments), so fewer are kept

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
}

// GET /messages[?to=address] -> newest first: [{ to, receivedAt, text }]
function messagesApi(messages) {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/messages') { res.writeHead(404).end(); return; }
    const to = String(url.searchParams.get('to') || '').toLowerCase();
    const matching = messages.filter((message) => !to || message.to.includes(to)).reverse();
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(matching));
  });
}

async function startFakeSmtp(port = 2525) {
  const received = []; // headers only, kept for counting
  const messages = []; // full text of the last KEEP_FULL_TEXT messages
  const server = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS'],
    secure: false,
    logger: false,
    onAuth(auth, session, done) { done(null, { user: auth.username }); },
    onData(stream, session, done) {
      let data = '';
      stream.on('data', (chunk) => { data += chunk; });
      stream.on('end', () => {
        const to = session.envelope.rcptTo.map((r) => r.address.toLowerCase());
        received.push({ to, headers: data.split(/\r?\n\r?\n/)[0] });
        if (received.length > KEEP_HEADERS) received.shift();
        messages.push({ to, receivedAt: new Date().toISOString(), text: data });
        if (messages.length > KEEP_FULL_TEXT) messages.shift();
        done();
      });
    },
  });
  await listen(server, port);
  const api = messagesApi(messages);
  // The HTTP view is a test convenience: if its port is taken, SMTP still works and suites that need it will say so.
  const apiStarted = await listen(api, port + 1).then(() => true, () => false);
  return {
    received,
    messages,
    close: async () => {
      if (apiStarted) await new Promise((resolve) => api.close(resolve));
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

module.exports = { startFakeSmtp };
