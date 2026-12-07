// Scheduled emails are kept in a JSON file: DATA_DIR/jobs.json (default ./data/jobs.json).
// Note: on free hosting without a persistent disk (e.g. Render free), this file is
// wiped when the server restarts or redeploys.
const fs = require('fs');
const path = require('path');

let filePath = null;
let getAll = () => [];
let writing = Promise.resolve();

async function init(getAllJobs) {
  getAll = getAllJobs;
  const dir = process.env.DATA_DIR || path.join(__dirname, 'data');
  fs.mkdirSync(dir, { recursive: true });
  filePath = path.join(dir, 'jobs.json');
  return 'json file: ' + filePath;
}

async function loadAll() {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return [];
  }
}

// Writes are queued so two saves never write the file at the same time.
function writeFile() {
  writing = writing
    .then(async () => {
      const tmp = filePath + '.tmp';
      await fs.promises.writeFile(tmp, JSON.stringify(getAll(), (k, v) => (k === 'cancelRequested' ? undefined : v)));
      await fs.promises.rename(tmp, filePath);
    })
    .catch((e) => console.error('[store]', e.message));
  return writing;
}

const save = () => writeFile();
const remove = () => writeFile();

module.exports = { init, loadAll, save, remove };
