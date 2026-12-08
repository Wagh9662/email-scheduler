// "My documents": a user's saved files (resume, cover letter) that can be attached to any message.
// Metadata is in the cached `documents` collection; the bytes are stored like attachment files (db.putFile).
// When a message uses a document, its bytes are COPIED into the job's own attachment files, so sending,
// cancelling or deleting messages never touches the saved document.
const crypto = require('crypto');
const path = require('path');
const db = require('../db');
const { str, safeId, fieldError: err } = require('../lib/validate');

const MAX_DOCUMENTS = 3;
const MAX_DOCUMENT_MB = 5;
const MAX_DOCUMENT_BYTES = MAX_DOCUMENT_MB * 1024 * 1024;
const MAX_PER_MESSAGE = 3;
// Allowed types: extension -> content type and the first bytes every real file of that type starts with.
const TYPES = {
  '.pdf': { contentType: 'application/pdf', magic: Buffer.from('%PDF') },
  '.doc': { contentType: 'application/msword', magic: Buffer.from([0xd0, 0xcf, 0x11, 0xe0]) },
  '.docx': { contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', magic: Buffer.from([0x50, 0x4b, 0x03, 0x04]) },
};

const documentsOf = (userId) => db.find(db.C.DOCUMENTS, (doc) => doc.userId === userId)
  .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
const publicDocument = ({ userId, fileId, ...rest }) => rest;
const bytesOf = (userId) => documentsOf(userId).reduce((sum, doc) => sum + (doc.size || 0), 0);
// File ids of every saved document (attachment clean-up must never delete these).
const allFileIds = () => new Set(db.all(db.C.DOCUMENTS).map((doc) => doc.fileId));

const isAllowedName = (name) => Object.prototype.hasOwnProperty.call(TYPES, path.extname(String(name || '')).toLowerCase());

const MAX_NAME = 120;
// The name a document is saved under (check and save use the same one): at most MAX_NAME characters; a long
// name is shortened before its extension, so ".pdf" is never cut off.
function documentName(originalName) {
  const name = str(originalName, 1000).trim();
  if (name.length <= MAX_NAME) return name;
  const extension = path.extname(name);
  if (!extension || extension.length > 10) return name.slice(0, MAX_NAME);
  return name.slice(0, MAX_NAME - extension.length).trim() + extension;
}

// Checks an uploaded file (multer memory file). Returns an error object or null.
function checkUpload(userId, file) {
  if (!file) return err('document', 'Choose a PDF, DOC or DOCX file (max 5 MB).');
  const name = documentName(file.originalname);
  const type = TYPES[path.extname(name).toLowerCase()];
  if (!name || /[\\/\0\r\n]/.test(name) || !type) return err('document', 'Only PDF, DOC or DOCX files can be saved.');
  if (!file.size) return err('document', 'The file is empty.');
  if (file.size > MAX_DOCUMENT_BYTES) return err('document', `The file is larger than ${MAX_DOCUMENT_MB} MB.`);
  if (!file.buffer.subarray(0, type.magic.length).equals(type.magic)) return err('document', `"${name}" is not a real ${path.extname(name).slice(1).toUpperCase()} file.`);
  if (documentsOf(userId).length >= MAX_DOCUMENTS) return err('document', `You can save at most ${MAX_DOCUMENTS} documents. Delete one first.`);
  return null;
}

// Saves an uploaded file as a document of the user (after checkUpload).
async function save(userId, file) {
  const name = documentName(file.originalname);
  const doc = {
    id: crypto.randomUUID(), userId, name, contentType: TYPES[path.extname(name).toLowerCase()].contentType,
    size: file.size, fileId: crypto.randomUUID(), createdAt: new Date().toISOString(),
  };
  await db.putFile(doc.fileId, file.buffer);
  try {
    await db.put(db.C.DOCUMENTS, doc);
  } catch (error) {
    // db.put already cached the document; take it out with the file so nothing points at missing data.
    await Promise.all([db.delFiles([doc.fileId]), db.del(db.C.DOCUMENTS, doc.id)]).catch(() => {});
    throw error;
  }
  return doc;
}

// Deletes documents and their files (one call each) and drops them from the owners' templates.
async function remove(docs) {
  const gone = new Set(docs.map((doc) => doc.id));
  const templates = db.find(db.C.TEMPLATES, (template) => (template.documentIds || []).some((id) => gone.has(id)))
    .map((template) => ({ ...template, documentIds: template.documentIds.filter((id) => !gone.has(id)) }));
  await db.delFiles(docs.map((doc) => doc.fileId));
  await db.delMany(db.C.DOCUMENTS, docs.map((doc) => doc.id));
  await db.putMany(db.C.TEMPLATES, templates);
}
const forgetUser = (userId) => remove(documentsOf(userId));

// Reads `documentIds` from a request: a JSON array, a JSON array in text, or a comma list. Returns ids or null.
function parseIds(value) {
  if (value === undefined || value === null || value === '') return [];
  let list = value;
  if (typeof value === 'string') {
    const text = value.trim();
    if (text.startsWith('[')) {
      try { list = JSON.parse(text); } catch { return null; }
    } else list = text.split(',');
  }
  if (!Array.isArray(list)) return null;
  const ids = list.map((item) => (typeof item === 'string' ? item.trim() : item)).filter((item) => item !== '');
  if (ids.some((id) => !safeId(id))) return null;
  return [...new Set(ids)];
}

// Validates documentIds against the user's own documents. Returns { docs } or { error }.
function ownedDocuments(userId, value) {
  const ids = parseIds(value);
  if (!ids) return { error: err('documentIds', 'Invalid document list.') };
  if (ids.length > MAX_PER_MESSAGE) return { error: err('documentIds', `Attach at most ${MAX_PER_MESSAGE} saved documents.`) };
  const docs = ids.map((id) => db.get(db.C.DOCUMENTS, id));
  if (docs.some((doc) => !doc || doc.userId !== userId)) return { error: err('documentIds', 'A selected document was not found. Refresh and try again.') };
  return { docs };
}

// The chosen documents as upload-like files ({ originalname, size, mimetype, buffer }), read with ONE query,
// so they go through the same checks and storage as uploaded attachments.
async function filesFor(userId, value) {
  const { docs, error } = ownedDocuments(userId, value);
  if (error) return { error };
  if (!docs.length) return { files: [] };
  const buffers = await db.getFiles(docs.map((doc) => doc.fileId));
  if (docs.some((doc) => !buffers.has(doc.fileId))) return { error: err('documentIds', 'A saved document file is missing. Upload it again.') };
  return { files: docs.map((doc) => ({ originalname: doc.name, size: doc.size, mimetype: doc.contentType, buffer: buffers.get(doc.fileId) })) };
}

module.exports = {
  MAX_DOCUMENTS, MAX_DOCUMENT_BYTES, MAX_PER_MESSAGE, isAllowedName, documentName,
  documentsOf, publicDocument, bytesOf, allFileIds, checkUpload, save, remove, forgetUser, parseIds, ownedDocuments, filesFor,
};
