'use strict';
// One encrypted file per conversation: { id, title, updated, image, turns: [{ question, answer }] }.
const fs = require('node:fs');
const path = require('node:path');

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function titleOf({ turns: [first] }) {
  const text = (first.question || first.answer).replace(/[#*`_>|]/g, '').replace(/\s+/g, ' ').trim();
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

function createHistory(dir, { encrypt, decrypt, limit = 100 }) {
  let index = null; // id -> { id, title, updated }

  function fileOf(id) {
    if (typeof id !== 'string' || !ID.test(id)) throw new Error('Obrolan tidak ditemukan');
    return path.join(dir, `${id}.chat`);
  }

  function open(id) {
    try { return JSON.parse(decrypt(fs.readFileSync(fileOf(id), 'utf8'))); } catch { throw new Error('Obrolan tidak bisa dibuka'); }
  }

  function load() {
    if (index) return index;
    index = new Map();
    let names = [];
    try { names = fs.readdirSync(dir); } catch { /* nothing saved yet */ }
    for (const name of names.filter((n) => n.endsWith('.chat'))) {
      try {
        const { id, title, updated } = open(name.slice(0, -5));
        index.set(id, { id, title, updated });
      } catch { /* skip a damaged file, keep the rest usable */ }
    }
    return index;
  }

  const list = () => [...load().values()].sort((a, b) => b.updated - a.updated);

  function remove(id) {
    fs.rmSync(fileOf(id), { force: true });
    load().delete(id);
  }

  function save({ id, image, turns }) {
    const file = fileOf(id);
    const chat = { id, title: titleOf({ turns }), updated: Date.now(), image, turns };
    const data = encrypt(JSON.stringify(chat));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${file}.tmp`, data, { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
    load().set(id, { id, title: chat.title, updated: chat.updated });
    for (const old of list().slice(limit)) remove(old.id);
  }

  function clear() {
    fs.rmSync(dir, { recursive: true, force: true });
    index = new Map();
  }

  return { list, open, save, remove, clear };
}

module.exports = { createHistory };
