// Stamps a new release version into the web app before deploying.
// Run: node scripts/release.js   (or npm run release)
// It updates, in one go:
//   public/version.json           -> what open apps compare against ("New version available" prompt)
//   <meta name="app-version">     -> the version this page was built as
//   ?v=... on css/js links        -> browsers fetch the new files instead of cached ones
//   CACHE name in public/sw.js    -> the service worker drops the old offline copy
const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, '..', 'public');
const file = (name) => path.join(PUBLIC, name);

// Version from the date and time in India, e.g. 2026.12.08-1432
const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
}).formatToParts(new Date()).map(({ type, value }) => [type, value]));
const version = `${parts.year}.${parts.month}.${parts.day}-${parts.hour}${parts.minute}`;

function update(name, edit) {
  const before = fs.readFileSync(file(name), 'utf8');
  const after = edit(before);
  if (after === before) throw new Error(`Nothing to update in ${name}`);
  fs.writeFileSync(file(name), after);
}

const stampLinks = (html) => html.replace(/((?:href|src)="(?:css|js)\/[\w-]+\.(?:css|js))\?v=[\w.-]+"/g, `$1?v=${version}"`);
update('index.html', (html) => stampLinks(html).replace(/(<meta name="app-version" content=")[^"]*(")/, `$1${version}$2`));
update('help.html', stampLinks);
update('sw.js', (js) => js.replace(/const CACHE = 'es-shell-[^']*';/, `const CACHE = 'es-shell-${version}';`));
fs.writeFileSync(file('version.json'), `${JSON.stringify({ version }, null, 2)}\n`);

console.log(`Release version ${version}`);
