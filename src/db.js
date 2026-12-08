// Data storage: MongoDB only (MONGODB_URI is required).
// Small collections are mirrored in memory so reads never hit the database in a loop;
// every write goes straight to MongoDB. Attachment files are NOT kept in memory.

// Collection names (one place, used everywhere through db.C.*)
const C = Object.freeze({
  USERS: 'users',
  JOBS: 'jobs',
  TEMPLATES: 'templates',
  USER_SETTINGS: 'user_settings',
  DAILY_USAGE: 'daily_usage',
});
const ATTACHMENTS = 'attachments';
const CACHED = Object.values(C);

let mongoDb = null;
const cache = Object.fromEntries(CACHED.map((name) => [name, new Map()]));

const toStored = (doc) => JSON.parse(JSON.stringify(doc, (key, value) => (key === 'cancelRequested' || key === '_id' ? undefined : value)));
const collection = (name) => {
  if (!mongoDb) throw new Error('Database is not connected.');
  return mongoDb.collection(name);
};

async function init() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set. Add your MongoDB Atlas connection string.');
  const { MongoClient } = require('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20000, maxPoolSize: 50 });
  await client.connect();
  mongoDb = client.db(process.env.MONGODB_DB || 'email_scheduler');
  await Promise.all([...CACHED, ATTACHMENTS].map((name) => collection(name).createIndex({ id: 1 }, { unique: true })));
  await Promise.all([
    collection(C.JOBS).createIndex({ userId: 1, status: 1 }),
    collection(C.USERS).createIndex({ email: 1 }),
    collection(C.DAILY_USAGE).createIndex({ date: 1 }),
  ]);
  const loaded = await Promise.all(CACHED.map((name) => collection(name).find({}, { projection: { _id: 0 } }).toArray()));
  CACHED.forEach((name, index) => loaded[index].forEach((doc) => cache[name].set(doc.id, doc)));
  return `mongodb (${mongoDb.databaseName})`;
}

// ---------- reads (memory) ----------
const all = (name) => [...cache[name].values()];
const get = (name, id) => cache[name].get(id) || null;
const find = (name, predicate) => all(name).filter(predicate);

// ---------- writes ----------
async function put(name, doc) {
  return (await putMany(name, [doc]))[0];
}
// Saves several documents with ONE database call.
async function putMany(name, docs) {
  if (!docs.length) return docs;
  for (const doc of docs) {
    if (!doc || !doc.id) throw new Error('db.putMany needs documents with an id');
    cache[name].set(doc.id, doc);
  }
  await collection(name).bulkWrite(
    docs.map((doc) => ({ replaceOne: { filter: { id: doc.id }, replacement: toStored(doc), upsert: true } })),
    { ordered: false },
  );
  return docs;
}
async function del(name, id) {
  return delMany(name, [id]);
}
async function delMany(name, ids) {
  if (!ids.length) return;
  ids.forEach((id) => cache[name].delete(id));
  await collection(name).deleteMany({ id: { $in: ids.map(String) } });
}

// ---------- attachment files (kept out of memory) ----------
async function putFile(id, buffer) {
  await collection(ATTACHMENTS).replaceOne({ id }, { id, data: buffer, size: buffer.length, createdAt: new Date() }, { upsert: true });
}
// Reads several attachment files with ONE database call.
async function getFiles(ids) {
  if (!ids.length) return new Map();
  const docs = await collection(ATTACHMENTS).find({ id: { $in: ids.map(String) } }).toArray();
  return new Map(docs.map((doc) => [doc.id, Buffer.from(doc.data.buffer || doc.data)]));
}
async function delFiles(ids) {
  if (!ids.length) return;
  await collection(ATTACHMENTS).deleteMany({ id: { $in: ids.map(String) } });
}

// Removes everything in the connected database (used only by the automated tests on the test database).
async function dropDatabaseForTests() {
  if (!/_test$/.test(mongoDb.databaseName)) throw new Error('Refusing to drop a non-test database.');
  await mongoDb.dropDatabase();
}

module.exports = {
  C, init, all, get, find, put, putMany, del, delMany, putFile, getFiles, delFiles, dropDatabaseForTests,
};
