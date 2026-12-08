// WhatsApp (Baileys) login state stored in MongoDB instead of files, so a linked WhatsApp
// survives server restarts and redeploys (free hosts wipe their disk on every restart).
const { initAuthCreds, BufferJSON, proto } = require('@whiskeysockets/baileys');
const db = require('../db');

const toText = (value) => JSON.stringify(value, BufferJSON.replacer);
const fromText = (text) => JSON.parse(text, BufferJSON.reviver);

async function useMongoAuthState(uid) {
  const saved = await db.getWaAuth(uid, ['creds']);
  const creds = saved.has('creds') ? fromText(saved.get('creds')) : initAuthCreds();

  const state = {
    creds,
    keys: {
      // type e.g. 'pre-key', 'session', 'app-state-sync-key'; ids of that type. One database read for all ids.
      get: async (type, ids) => {
        const found = await db.getWaAuth(uid, ids.map((id) => `${type}-${id}`));
        const result = {};
        for (const id of ids) {
          const text = found.get(`${type}-${id}`);
          if (!text) continue;
          let value = fromText(text);
          if (type === 'app-state-sync-key' && value) value = proto.Message.AppStateSyncKeyData.fromObject(value);
          result[id] = value;
        }
        return result;
      },
      // data: { type: { id: value | null } }. One database write for everything.
      set: async (data) => {
        const entries = [];
        for (const [type, values] of Object.entries(data)) {
          for (const [id, value] of Object.entries(values || {})) entries.push([`${type}-${id}`, value ? toText(value) : null]);
        }
        await db.setWaAuth(uid, entries);
      },
    },
  };
  const saveCreds = () => db.setWaAuth(uid, [['creds', toText(state.creds)]]);
  return { state, saveCreds };
}

module.exports = { useMongoAuthState };
