'use strict';
const { app, BrowserWindow, globalShortcut, desktopCapturer, screen, ipcMain, safeStorage, dialog, session, nativeTheme, nativeImage } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { PRESETS, keySlot, envKey, parseMcp, checkSettings } = require('./lib/config');
const { chat, buildHistory, listModels } = require('./lib/providers');
const { createMcpHub } = require('./lib/mcp');
const { createHistory } = require('./lib/history');
const { startBridge } = require('./lib/bridge');

const HOTKEY = 'CommandOrControl+Shift+Space';
const PAGE = path.join(__dirname, 'renderer', 'index.html');
// Must match the Start menu shortcut, or Windows shows two taskbar icons.
app.setAppUserModelId('screencaptureAI');
if (process.env.SCREEN_ASSISTANT_DATA) app.setPath('userData', process.env.SCREEN_ASSISTANT_DATA);

let win;
let busy = null; // AbortController of the running request
let shot = null; // captured but not yet sent
let talk; // open conversation: { id, image, turns, target, messages }
let saved;
let hotkeyOk = false;
let stopBridge;
const hub = createMcpHub();

const file = () => path.join(app.getPath('userData'), 'settings.json');
function readStore() {
  try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return {}; }
}
function writeStore(store) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(store, null, 2), { mode: 0o600 });
}
function encrypt(value) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Enkripsi OS tidak tersedia; pakai environment variable');
  return safeStorage.encryptString(value).toString('base64');
}
function decrypt(value) {
  try { return value ? safeStorage.decryptString(Buffer.from(value, 'base64')) : ''; } catch { return ''; }
}

function current() {
  const store = readStore();
  const provider = store.provider || 'deepseek';
  const baseUrl = store.baseUrl || PRESETS[provider].baseUrl;
  const model = store.model ?? PRESETS[provider].model;
  const apiKey = (baseUrl && decrypt(store.keys?.[keySlot(provider, baseUrl)])) || (baseUrl && envKey(provider, baseUrl)) || '';
  return { provider, kind: PRESETS[provider].kind, baseUrl, model, apiKey };
}

// The key itself never goes back to the renderer.
function publicSettings() {
  const { apiKey, kind, ...rest } = current();
  return { ...rest, hasKey: Boolean(apiKey), mcp: decrypt(readStore().mcp), presets: PRESETS, hotkeyOk };
}

const send = (channel, data) => { if (win && !win.isDestroyed()) win.webContents.send(channel, data); };
const reset = () => { talk = { id: crypto.randomUUID(), image: null, turns: [], target: '', messages: [] }; shot = null; };

// show() alone leaves a minimized window in the taskbar.
function bringUp() {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// Keeps the assistant out of the picture. `focus` false restores the window without stealing focus.
async function grab(focus) {
  const covering = win.isVisible() && !win.isMinimized();
  if (covering) win.hide();
  try {
    await new Promise((r) => setTimeout(r, 200));
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const width = Math.min(1600, Math.round(display.size.width * display.scaleFactor));
    const height = Math.round(width * display.size.height / display.size.width);
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height } });
    const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
    if (!source || source.thumbnail.isEmpty()) throw new Error('Gagal menangkap layar');
    return source.thumbnail.toJPEG(80).toString('base64');
  } finally {
    if (focus) bringUp();
    else if (covering) win.showInactive();
  }
}

async function capture() {
  if (busy) return;
  const image = await grab(true);
  reset();
  shot = image;
  return `data:image/jpeg;base64,${shot}`;
}

// Pasted or uploaded picture. Decoding and re-encoding here also proves it really is an image.
function attach(bytes) {
  if (busy) throw new Error('Masih memproses jawaban sebelumnya');
  if (!(bytes instanceof ArrayBuffer) || !bytes.byteLength || bytes.byteLength > 20 * 1024 * 1024) throw new Error('Ukuran gambar maksimal 20 MB');
  let image = nativeImage.createFromBuffer(Buffer.from(bytes));
  if (image.isEmpty()) throw new Error('File bukan gambar PNG atau JPEG yang valid');
  const { width, height } = image.getSize();
  if (Math.max(width, height) > 1600) image = image.resize(width >= height ? { width: 1600, quality: 'best' } : { height: 1600, quality: 'best' });
  reset();
  shot = image.toJPEG(85).toString('base64');
  return `data:image/jpeg;base64,${shot}`;
}

async function captureForMcp() {
  const image = await grab(false);
  send('external');
  return image;
}

async function approve({ server, tool, args }) {
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning', buttons: ['Tolak', 'Izinkan sekali'], defaultId: 0, cancelId: 0,
    title: 'Izin tool MCP', message: `AI ingin menjalankan ${server} → ${tool}`,
    detail: JSON.stringify(args, null, 2).slice(0, 2000),
  });
  return response === 1;
}

async function ask(text) {
  if (busy) throw new Error('Masih memproses jawaban sebelumnya');
  const { kind, baseUrl, model, apiKey, provider } = current();
  if (!model) throw new Error('Pilih model di Pengaturan');
  if (!apiKey && provider !== 'ollama' && provider !== 'custom') throw new Error('API key belum diisi (Pengaturan)');
  if (!shot && !talk.turns.length && !text) throw new Error('Tangkap layar atau ketik pertanyaan dulu');
  // Kept locally: "new chat" may replace `talk` while this answer is still arriving.
  const mine = talk;
  const image = shot;
  const target = `${provider}|${baseUrl}|${model}`;
  if (mine.target !== target) Object.assign(mine, { target, messages: buildHistory(kind, mine.turns, mine.image) });
  busy = new AbortController();
  const { signal } = busy;
  // Returned as the IPC reply: streamed events may arrive after it, so it is the authoritative text.
  let full = '';
  try {
    await chat({
      kind, baseUrl, model, apiKey, history: mine.messages, text, image, signal,
      tools: hub.tools(),
      callTool: (name, args) => { send('tool', name); return hub.call(name, args, approve, signal); },
      onText: (delta) => { full += delta; send('delta', delta); },
    });
  } catch (e) {
    if (!signal.aborted) throw e;
    mine.target = ''; // the stopped turn is not in `messages`; rebuild them next time
  } finally {
    busy = null;
  }
  if (!full.trim()) return { text: '' };
  if (image) { mine.image = image; if (talk === mine) shot = null; }
  mine.turns.push({ question: text, answer: full });
  try { saved.save(mine); } catch (e) { return { text: full, warning: `Riwayat tidak tersimpan: ${e.message}` }; }
  return { text: full };
}

function idle() {
  if (busy) throw new Error('Tunggu jawaban selesai atau klik Hentikan');
}

function openChat(id) {
  idle();
  const { image, turns } = saved.open(id);
  reset();
  Object.assign(talk, { id, image, turns });
  return { image: image && `data:image/jpeg;base64,${image}`, turns };
}

function deleteChat(id) {
  idle();
  saved.remove(id);
  const active = talk.id === id;
  if (active) reset();
  return { list: saved.list(), active };
}

async function deleteAllChats() {
  idle();
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning', buttons: ['Batal', 'Hapus semua'], defaultId: 0, cancelId: 0,
    title: 'Hapus riwayat', message: 'Hapus semua obrolan yang tersimpan?', detail: 'Obrolan yang dihapus tidak bisa dikembalikan.',
  });
  if (response !== 1) return null;
  idle();
  saved.clear();
  reset();
  return [];
}

// Only our own page may call IPC; errors come back as plain messages.
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (event.senderFrame.url !== pathToFileURL(PAGE).href) return { error: 'forbidden' };
    try { return { data: await fn(...args) }; } catch (e) { return { error: String(e.message).slice(0, 500) }; }
  });
}

async function save(input) {
  const next = checkSettings(input);
  const servers = parseMcp(input.mcp);
  const store = { ...readStore(), ...next };
  const key = String(input.apiKey || '').trim();
  if (key.length > 500 || /\s/.test(key)) throw new Error('API key tidak valid');
  if (key) store.keys = { ...store.keys, [keySlot(next.provider, next.baseUrl)]: encrypt(key) };
  const mcpText = String(input.mcp || '').trim();
  const changed = mcpText !== decrypt(store.mcp);
  if (changed && Object.values(servers).some((s) => s.command)) {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['Batal', 'Jalankan'], defaultId: 0, cancelId: 0,
      title: 'Server MCP lokal', message: 'Server MCP berikut akan menjalankan program di komputer ini:',
      detail: Object.values(servers).filter((s) => s.command).map((s) => [s.command, ...(s.args ?? [])].join(' ')).join('\n').slice(0, 2000),
    });
    if (response !== 1) throw new Error('Dibatalkan');
  }
  store.mcp = mcpText ? encrypt(mcpText) : '';
  writeStore(store);
  return { settings: publicSettings(), mcpStatus: changed ? await hub.load(servers) : null };
}

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(async () => {
  saved = createHistory(path.join(app.getPath('userData'), 'history'), { encrypt, decrypt });
  reset();
  session.defaultSession.setPermissionRequestHandler((_wc, permission, done) => done(permission === 'clipboard-sanitized-write'));
  const bar = () => ({ color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#edebe6' : '#1f1d1a', height: 40 });
  win = new BrowserWindow({
    title: 'screencaptureAI', icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
    width: 520, height: 720, minWidth: 400, minHeight: 420, alwaysOnTop: true, autoHideMenuBar: true,
    titleBarStyle: 'hidden', titleBarOverlay: bar(), backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1a18' : '#fbfaf8',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  nativeTheme.on('updated', () => { if (!win.isDestroyed()) win.setTitleBarOverlay(bar()); });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  handle('settings:get', publicSettings);
  handle('settings:save', save);
  handle('key:delete', () => {
    const store = readStore();
    const { provider, baseUrl } = current();
    if (baseUrl) delete store.keys?.[keySlot(provider, baseUrl)];
    writeStore(store);
    return publicSettings();
  });
  handle('models:list', () => {
    const settings = current();
    if (!settings.baseUrl) throw new Error('Simpan base URL dulu');
    return listModels(settings);
  });
  handle('capture', capture);
  handle('attach', attach);
  handle('ask', (text) => ask(String(text ?? '').slice(0, 8000).trim()));
  handle('history:list', () => saved.list());
  handle('history:open', openChat);
  handle('history:delete', deleteChat);
  handle('history:clear', deleteAllChats);
  handle('stop', () => busy?.abort());
  handle('clear', () => { busy?.abort(); reset(); });

  hotkeyOk = globalShortcut.register(HOTKEY, () => {
    capture().then((url) => url && send('hotkey', url)).catch((e) => { bringUp(); send('failed', e.message); });
  });
  await win.loadFile(PAGE);
  stopBridge = startBridge(app.getPath('userData'), captureForMcp);
  try { await hub.load(parseMcp(decrypt(readStore().mcp))); } catch (e) { send('failed', e.message); }
});

app.on('second-instance', () => { if (win) bringUp(); });
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { globalShortcut.unregisterAll(); stopBridge?.(); hub.close(); });
