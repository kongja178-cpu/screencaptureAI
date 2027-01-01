'use strict';
/* global renderMarkdown, copyButton */
const $ = (id) => document.getElementById(id);
let settings;
let answer = null; // { node, text } while a reply is streaming
let running = false;
let paint = 0;

const status = (text, isError = false) => { $('status').textContent = text; $('status').className = isError ? 'error' : ''; };

async function call(channel, arg) {
  const res = await window.api.invoke(channel, arg);
  if (res.error) { status(res.error, true); return null; }
  return res;
}

// Follow the answer only while the reader is already at the bottom.
function follow(change) {
  const box = $('chat');
  const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  change();
  if (atEnd) box.scrollTop = box.scrollHeight;
}

function div(className, text = '') {
  const node = document.createElement('div');
  node.className = className;
  node.textContent = text;
  return node;
}

function setRunning(value) {
  running = value;
  $('stop').hidden = !value;
  $('sendBtn').hidden = value;
  $('capture').disabled = $('upload').disabled = value;
}

function resize() {
  $('question').style.height = 'auto';
  $('question').style.height = `${$('question').scrollHeight}px`;
}

function takeQuestion() {
  const text = $('question').value.trim();
  $('question').value = '';
  resize();
  return text;
}

// view: 'chat', 'settings' or 'history'
function show(view) {
  for (const [id, button, label] of [['settings', 'toggle', 'Pengaturan'], ['history', 'historyBtn', 'Riwayat']]) {
    const open = view === id;
    $(id).hidden = !open;
    $(button).textContent = open ? 'Kembali' : label;
    $(button).setAttribute('aria-expanded', String(open));
  }
  $('chat').hidden = $('askForm').hidden = view !== 'chat';
}

function fillHistory(list) {
  $('noHistory').hidden = list.length > 0;
  $('deleteAll').hidden = !list.length;
  $('chats').replaceChildren(...list.map(({ id, title, updated }) => {
    const item = document.createElement('li');
    const open = document.createElement('button');
    open.className = 'open';
    const name = document.createElement('span');
    name.textContent = title;
    const time = document.createElement('span');
    time.textContent = new Date(updated).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
    open.append(name, time);
    open.onclick = () => openChat(id);
    const remove = document.createElement('button');
    remove.textContent = 'Hapus';
    remove.setAttribute('aria-label', `Hapus ${title}`);
    remove.onclick = async () => {
      const res = await call('history:delete', id);
      if (!res) return;
      fillHistory(res.data.list);
      if (res.data.active) showEmpty();
      status('Obrolan dihapus');
    };
    item.append(open, remove);
    return item;
  }));
}

async function openChat(id) {
  const res = await call('history:open', id);
  if (!res) return;
  const { image, turns } = res.data;
  if (image) showImage(image); else { showEmpty(); $('empty').hidden = true; }
  for (const { question, answer: text } of turns) {
    const { turn, node } = addTurn(question);
    finishTurn(turn, node, text);
  }
  show('chat');
  status('');
  $('chat').scrollTop = $('chat').scrollHeight;
  $('question').focus();
}

function showEmpty() {
  $('log').replaceChildren();
  $('shot').hidden = true;
  $('empty').hidden = false;
}

function addTurn(text) {
  const question = div('user', text || 'Jawab yang ada di layar');
  const turn = div('turn');
  const node = div('ai');
  turn.append(node);
  $('log').append(question, turn);
  return { question, turn, node };
}

function finishTurn(turn, node, text) {
  renderMarkdown(node, text);
  turn.append(copyButton(() => text));
}

async function ask(text) {
  if (running) return;
  show('chat');
  setRunning(true);
  status('Menunggu jawaban');
  $('empty').hidden = true;
  const { question, turn, node } = addTurn(text);
  $('chat').scrollTop = $('chat').scrollHeight;
  answer = { node, text: '' };
  const res = await call('ask', text);
  clearTimeout(paint);
  paint = 0;
  answer = null;
  if (res?.data.text) {
    follow(() => finishTurn(turn, node, res.data.text));
  } else {
    turn.remove();
  }
  if (res) status(res.data.warning ?? '', Boolean(res.data.warning));
  else {
    question.remove();
    $('question').value = text;
    resize();
    if (!$('log').childElementCount && $('shot').hidden) showEmpty();
  }
  setRunning(false);
}

function showImage(url) {
  show('chat');
  $('log').replaceChildren();
  $('empty').hidden = true;
  $('preview').src = $('zoomed').src = url;
  $('shot').hidden = false;
}

function showCapture(url) {
  showImage(url);
  ask(takeQuestion());
}

// Unlike a capture, an attached picture waits for Enter so a question can be typed first.
async function attach(file) {
  if (running) { status('Tunggu jawaban selesai atau klik Hentikan', true); return; }
  const res = await call('attach', await file.arrayBuffer());
  if (!res) return;
  showImage(res.data);
  status('Gambar siap. Tekan Enter untuk langsung dijawab, atau tulis pertanyaan dulu.');
  $('question').focus();
}

function fill(data) {
  settings = data;
  const select = $('provider');
  if (!select.options.length) for (const [id, p] of Object.entries(data.presets)) select.add(new Option(p.label, id));
  select.value = data.provider;
  for (const id of ['baseUrl', 'model', 'mcp']) $(id).value = data[id];
  $('apiKey').value = '';
  $('apiKey').placeholder = data.hasKey ? 'Tersimpan. Isi untuk mengganti' : 'Belum ada key';
  $('deleteKey').disabled = !data.hasKey;
  const { label } = data.presets[data.provider];
  $('target').textContent = label;
  $('current').textContent = $('current').title = data.model ? `${label}, ${data.model}` : `${label}, model belum dipilih`;
  $('setup').hidden = data.hasKey || ['ollama', 'custom'].includes(data.provider);
  if (!data.hotkeyOk) $('hotkey').textContent = 'Hotkey Ctrl+Shift+Space sedang dipakai aplikasi lain. Gunakan tombol Tangkap layar.';
}

$('toggle').onclick = () => show($('settings').hidden ? 'settings' : 'chat');
$('historyBtn').onclick = async () => {
  if (!$('history').hidden) { show('chat'); return; }
  const res = await call('history:list');
  if (!res) return;
  fillHistory(res.data);
  status('');
  show('history');
};
$('deleteAll').onclick = async () => {
  const res = await call('history:clear');
  if (!res?.data) return;
  fillHistory(res.data);
  showEmpty();
  status('Semua obrolan dihapus');
};
$('setup').onclick = () => { show('settings'); $('apiKey').focus(); };
$('provider').onchange = () => {
  const preset = settings.presets[$('provider').value];
  $('baseUrl').value = preset.baseUrl;
  $('model').value = preset.model;
  $('apiKey').value = '';
  $('apiKey').placeholder = 'Isi bila belum tersimpan';
  $('models').replaceChildren();
};
$('settings').onsubmit = async (e) => {
  e.preventDefault();
  status('Menyimpan');
  const res = await call('settings:save', Object.fromEntries(['provider', 'baseUrl', 'model', 'apiKey', 'mcp'].map((id) => [id, $(id).value])));
  if (!res) return;
  const { settings: saved, mcpStatus } = res.data;
  fill(saved);
  const mcp = (mcpStatus ?? []).map((s) => s.ok ? `${s.server}: ${s.tools} tool` : `${s.server} gagal: ${s.error}`).join('; ');
  status(`Tersimpan. ${mcp}`, (mcpStatus ?? []).some((s) => !s.ok));
};
$('listModels').onclick = async () => {
  status('Mengambil daftar model dari pengaturan yang tersimpan');
  const res = await call('models:list');
  if (!res) return;
  $('models').replaceChildren(...res.data.map((m) => new Option(m, m)));
  status(`${res.data.length} model tersedia. Klik kolom Model untuk memilih.`);
};
$('deleteKey').onclick = async () => {
  const res = await call('key:delete');
  if (res) { fill(res.data); status('Key untuk provider ini dihapus.'); }
};

$('capture').onclick = async () => {
  const res = await call('capture');
  if (res?.data) showCapture(res.data);
};
$('upload').onclick = () => $('file').click();
$('file').onchange = () => {
  const [file] = $('file').files;
  if (file) attach(file);
  $('file').value = '';
};
document.addEventListener('paste', (e) => {
  const file = [...e.clipboardData.files].find((f) => f.type.startsWith('image/'));
  if (!file || $('chat').hidden) return;
  e.preventDefault();
  attach(file);
});
$('clear').onclick = async () => {
  await call('clear');
  show('chat');
  showEmpty();
  status('');
  $('question').focus();
};
$('stop').onclick = () => call('stop');
$('shot').onclick = () => $('zoom').showModal();
$('closeZoom').onclick = () => $('zoom').close();
$('askForm').onsubmit = (e) => { e.preventDefault(); if (!running) ask(takeQuestion()); };
$('question').oninput = resize;
$('question').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('askForm').requestSubmit(); }
};

window.api.on('hotkey', showCapture);
window.api.on('delta', (text) => {
  if (!answer) return;
  answer.text += text;
  // Re-parse at most every 50 ms so long answers stay smooth.
  paint ||= setTimeout(() => { paint = 0; if (answer) follow(() => renderMarkdown(answer.node, answer.text)); }, 50);
});
window.api.on('tool', (name) => status(`Menjalankan tool ${name}`));
window.api.on('external', () => status(`Layar diambil lewat MCP pukul ${new Date().toLocaleTimeString('id-ID')}`));
window.api.on('failed', (message) => status(message, true));

call('settings:get').then((res) => { if (res) fill(res.data); });
