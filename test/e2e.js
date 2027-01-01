'use strict';
// Drives the real app against local mocks with an isolated profile. No real keys or providers.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { execFileSync, spawn } = require('node:child_process');
const { _electron } = require('playwright-core');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { startMock } = require('./mock');

const root = path.join(__dirname, '..');
const shots = process.env.SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), 'sa-shots-'));
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-data-'));
const results = [];
let debug;
let windowState;
const check = async (name, fn) => {
  try { await fn(); results.push(['PASS', name]); console.log('PASS |', name); } catch (e) { results.push(['FAIL', name]); console.log('FAIL |', name, '|', e.message.split('\n')[0]); if (debug) console.log(name, await debug());
    if (windowState) console.log(await windowState()); }
};

const pressHotkey = () => execFileSync('powershell', ['-NoProfile', '-Command', "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^+ ')"]);

(async () => {
  const mock = await startMock();
  const env = { ...process.env, SCREEN_ASSISTANT_DATA: data };
  delete env.DEEPSEEK_API_KEY;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ executablePath: require('electron'), args: [root], env, colorScheme: null });
  const errors = [];
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  debug = () => page.evaluate(() => JSON.stringify({ status: document.getElementById('status').textContent, chat: [...document.querySelectorAll('#log > *')].map((e) => e.className + ':' + e.textContent) }));
  windowState = async () => JSON.stringify({
    page: await page.evaluate(() => document.visibilityState),
    ...await app.evaluate(({ BrowserWindow, powerMonitor }) => {
      const w = BrowserWindow.getAllWindows()[0];
      return { visible: w.isVisible(), minimized: w.isMinimized(), focused: w.isFocused(), session: powerMonitor.getSystemIdleState(60) };
    }),
  });
  const status = () => page.textContent('#status');
  const waitStatus = (re) => page.waitForFunction((s) => new RegExp(s).test(document.getElementById('status').textContent), re.source, { timeout: 15000 });
  const save = async (fields) => {
    if (await page.isHidden('#settings')) await page.click('#toggle');
    for (const [id, value] of Object.entries(fields)) {
      if (id === 'provider') await page.selectOption('#provider', value);
      else await page.fill(`#${id}`, value);
    }
    await page.evaluate(() => { document.getElementById('status').textContent = ''; });
    await page.click('#settings button[type=submit]');
    await page.waitForFunction(() => !/^(|Menyimpan)$/.test(document.getElementById('status').textContent), null, { timeout: 20000 });
  };
  const send = async (text) => {
    await page.fill('#question', text);
    await page.press('#question', 'Enter');
  };
  const idle = () => page.waitForSelector('#stop', { state: 'hidden', timeout: 15000 });

  await check('First run: DeepSeek default, setup prompt opens settings, hotkey registered', async () => {
    await page.waitForSelector('#setup', { state: 'visible' });
    await page.screenshot({ path: path.join(shots, '0-empty.png') });
    await page.click('#setup');
    assert.equal(await page.inputValue('#provider'), 'deepseek');
    assert.equal(await page.inputValue('#model'), 'deepseek-flash');
    assert.ok(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('CommandOrControl+Shift+Space')));
    await page.screenshot({ path: path.join(shots, '1-settings.png') });
  });
  await check('Real screen capture returns a JPEG (content not inspected)', async () => {
    const size = await app.evaluate(async ({ desktopCapturer }) => {
      const [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 800, height: 450 } });
      return source.thumbnail.isEmpty() ? 0 : source.thumbnail.toJPEG(80).length;
    });
    assert.ok(size > 1000);
  });
  // Tests use the real clipboard; put the user's content back at the end.
  await app.evaluate(async ({ clipboard }) => {
    globalThis.saved = {};
    for (const item of await clipboard.read()) {
      for (const type of item.types.filter((t) => ['text/plain', 'text/html', 'image/png'].includes(t))) globalThis.saved[type] = await item.getType(type);
    }
  });
  // Replace the screen with a synthetic picture so no real screen content enters the test.
  await app.evaluate(({ desktopCapturer, nativeImage }) => {
    const image = nativeImage.createFromBitmap(Buffer.alloc(320 * 180 * 4, 180), { width: 320, height: 180 });
    desktopCapturer.getSources = async () => [{ display_id: '', thumbnail: image }];
  });
  await check('Ask without capture or text is rejected', async () => {
    await page.click('#toggle');
    await page.click('#sendBtn');
    await waitStatus(/API key|Tangkap/);
  });
  await check('Invalid base URL rejected (http, non-localhost)', async () => {
    await save({ provider: 'custom', baseUrl: 'http://example.com/v1', model: 'mock-a' });
    assert.match(await status(), /https/);
  });
  await check('Dangerous model name and bad MCP JSON rejected', async () => {
    await save({ baseUrl: mock.url, model: '<script>' });
    assert.match(await status(), /model tidak valid/);
    await save({ model: 'mock-a', mcp: "' OR 1=1--" });
    assert.match(await status(), /JSON/);
  });
  const mcp = JSON.stringify({ mcpServers: { mock: { command: process.execPath, args: [path.join(__dirname, 'mcp-server.js')] } } });
  await check('Local MCP server needs confirmation; cancel saves nothing', async () => {
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); });
    await save({ mcp });
    assert.match(await status(), /Dibatalkan/);
  });
  await check('Save custom provider, encrypted key, MCP loads', async () => {
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
    await save({ mcp, apiKey: 'sk-test-synthetic-123' });
    assert.match(await status(), /mock: 1 tool/);
    const stored = fs.readFileSync(path.join(data, 'settings.json'), 'utf8');
    assert.doesNotMatch(stored, /sk-test-synthetic|mcp-server\.js/);
    assert.equal(await page.inputValue('#apiKey'), '');
  });
  await check('List models', async () => {
    await page.click('#listModels');
    await waitStatus(/2 model/);
    await page.click('#toggle');
  });
  await check('Capture button: preview, image sent, answer streams, HTML not executed', async () => {
    await page.click('#capture');
    await page.waitForSelector('#preview', { state: 'visible' });
    await page.waitForFunction(() => document.querySelector('.ai')?.textContent.endsWith(' 42'), null, { timeout: 15000 });
    await idle();
    assert.match(await page.textContent('.ai'), /Answer: <script>alert\(1\)<\/script> 42/);
    assert.equal(await page.locator('#chat script').count(), 0);
    const req = mock.requests.filter((r) => r.body).at(-1);
    assert.match(JSON.stringify(req.body), /data:image\/jpeg;base64/);
    assert.equal(req.headers.authorization, 'Bearer sk-test-synthetic-123');
    await page.screenshot({ path: path.join(shots, '2-answer.png') });
  });
  await check('Markdown: code, table, list, copy; links and HTML stay inert', async () => {
    await send('markdown please');
    await page.waitForSelector('.ai table');
    await idle();
    assert.equal(await page.locator('.ai ol li').count(), 2);
    assert.equal(await page.locator('.ai img, .ai a, .ai script').count(), 0);
    assert.match(await page.locator('.ai').last().textContent(), /timeout & bukan/);
    await page.click('.code button');
    await page.waitForFunction(() => document.querySelector('.code button').textContent === 'Tersalin');
    assert.match(await app.evaluate(({ clipboard }) => clipboard.readText()), /^sudo iptables/);
    for (const theme of ['light', 'dark']) {
      await app.evaluate(({ nativeTheme }, t) => { nativeTheme.themeSource = t; }, theme);
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(shots, `5-${theme}.png`) });
    }
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(27, 26, 24)');
    await page.click('#toggle');
    await page.screenshot({ path: path.join(shots, '7-dark-settings.png') });
    await page.click('#toggle');
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'system'; });
  });
  await check('Screenshot zoom opens and closes with Escape', async () => {
    await page.click('#shot');
    await page.waitForSelector('#zoom', { state: 'visible' });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#zoom', { state: 'hidden' });
  });
  await check('Global hotkey (real keypress): capture + auto answer', async () => {
    await page.click('#clear');
    pressHotkey();
    await page.waitForSelector('#preview', { state: 'visible' });
    await page.waitForFunction(() => document.querySelector('.ai')?.textContent.endsWith(' 42'), null, { timeout: 15000 });
    await idle();
  });
  const lastBody = () => JSON.stringify(mock.requests.filter((r) => r.body).at(-1).body);
  const sent = () => mock.requests.filter((r) => r.body).length;
  await check('Paste after Print Screen: image waits, then sent with the typed question', async () => {
    await page.click('#clear');
    await app.evaluate(({ clipboard, ClipboardItem, nativeImage }) => {
      const png = nativeImage.createFromBitmap(Buffer.alloc(2400 * 900 * 4, 90), { width: 2400, height: 900 }).toPNG();
      return clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
    });
    const before = sent();
    await page.focus('#question');
    await page.keyboard.press('Control+V');
    await waitStatus(/Gambar siap/);
    assert.equal(await page.evaluate(() => document.getElementById('preview').naturalWidth), 1600);
    assert.equal(sent(), before);
    await page.screenshot({ path: path.join(shots, '9-paste.png') });
    await send('apa arti menu ini');
    await page.waitForFunction(() => document.querySelector('.ai')?.textContent.endsWith(' 42'));
    await idle();
    assert.match(lastBody(), /data:image\/jpeg;base64.*apa arti menu ini/);
  });
  await check('Plain text paste still works', async () => {
    await app.evaluate(({ clipboard }) => clipboard.writeText('teks biasa'));
    await page.focus('#question');
    await page.keyboard.press('Control+V');
    assert.equal(await page.inputValue('#question'), 'teks biasa');
    await page.fill('#question', '');
  });
  await check('Upload: valid PNG accepted, fake and oversized files rejected', async () => {
    await page.click('#clear');
    await page.setInputFiles('#file', { name: 'x.png', mimeType: 'image/png', buffer: Buffer.from('<script>alert(1)</script>') });
    await waitStatus(/bukan gambar/);
    const big = path.join(data, 'big.png');
    fs.writeFileSync(big, Buffer.alloc(20 * 1024 * 1024 + 1));
    await page.setInputFiles('#file', big);
    await waitStatus(/20 MB/);
    assert.ok(await page.isHidden('#preview'));
    const png = await app.evaluate(({ nativeImage }) => nativeImage.createFromBitmap(Buffer.alloc(64 * 64 * 4, 200), { width: 64, height: 64 }).toPNG().toString('base64'));
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#upload')]);
    await chooser.setFiles({ name: 'ok.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await waitStatus(/Gambar siap/);
    await page.press('#question', 'Enter');
    await page.waitForFunction(() => document.querySelector('.ai')?.textContent.endsWith(' 42'));
    await idle();
    assert.match(lastBody(), /data:image\/jpeg;base64/);
  });
  const minimized = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized());
  const minimize = async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(await minimized(), true);
  };
  const waitRestored = async () => {
    for (let i = 0; i < 50 && await minimized(); i++) await new Promise((r) => setTimeout(r, 200));
    assert.equal(await minimized(), false);
  };
  await check('Hotkey works while minimized and brings the answer up', async () => {
    await page.click('#clear');
    await minimize();
    pressHotkey();
    await waitRestored();
    await page.waitForFunction(() => document.querySelector('.ai')?.textContent.endsWith(' 42'));
    await idle();
  });
  await check('Opening it again from the menu restores the running window', async () => {
    await minimize();
    spawn(require('electron'), [root], { env, stdio: 'ignore' });
    await waitRestored();
    assert.equal(await page.title(), 'screencaptureAI');
  });
  await check('App as MCP server: Claude-style client gets the screenshot', async () => {
    const client = new Client({ name: 'e2e', version: '1.0.0' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'src', 'mcp-server.js')], env }));
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name), ['capture_screen']);
    const { content } = await client.callTool({ name: 'capture_screen', arguments: {} });
    await client.close();
    assert.equal(content[0].mimeType, 'image/jpeg');
    assert.equal(Buffer.from(content[0].data, 'base64').subarray(0, 2).toString('hex'), 'ffd8');
    await waitStatus(/lewat MCP/);
    assert.ok(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()));
  });
  await check('MCP tool call: approved runs', async () => {
    await send('please use tool');
    await idle();
    assert.match(await page.locator('.ai').last().textContent(), /echo-result/);
  });
  await check('MCP tool call: denied does not run', async () => {
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); });
    await send('use tool again');
    await idle();
    assert.match(await page.locator('.ai').last().textContent(), /denied/);
  });
  await check('Clear empties chat and preview', async () => {
    await page.click('#clear');
    await page.waitForSelector('#preview', { state: 'hidden' });
    assert.equal(await page.locator('.user, .ai').count(), 0);
  });
  await check('History: list, reopen with image, continue with full context', async () => {
    await page.click('#capture');
    await page.waitForFunction(() => document.querySelector('.ai')?.textContent.endsWith(' 42'));
    await idle();
    await send('pertanyaan riwayat');
    await page.waitForFunction(() => [...document.querySelectorAll('.ai')].filter((n) => n.textContent.endsWith(' 42')).length === 2);
    await idle();
    await page.click('#clear');
    await page.click('#historyBtn');
    await page.waitForSelector('#chats li');
    await page.screenshot({ path: path.join(shots, '10-history.png') });
    await page.click('#chats li:first-child .open');
    await page.waitForSelector('#preview', { state: 'visible' });
    assert.deepEqual(await page.locator('.user').allTextContents(), ['Jawab yang ada di layar', 'pertanyaan riwayat']);
    await send('lanjutkan');
    await page.waitForFunction(() => [...document.querySelectorAll('.ai')].filter((n) => n.textContent.endsWith(' 42')).length === 3);
    await idle();
    assert.match(lastBody(), /data:image\/jpeg;base64.*Answer.*pertanyaan riwayat.*Answer.*lanjutkan/);
  });
  await check('History files are encrypted', async () => {
    const dir = path.join(data, 'history');
    const files = fs.readdirSync(dir);
    assert.ok(files.length > 0);
    for (const f of files) {
      const raw = fs.readFileSync(path.join(dir, f), 'utf8');
      assert.doesNotMatch(raw + Buffer.from(raw, 'base64').toString('latin1'), /pertanyaan riwayat|"turns"/);
    }
  });
  await check('History survives a page reload; delete one; cancel then confirm delete all', async () => {
    await page.reload();
    await page.click('#historyBtn');
    await page.waitForSelector('#chats li');
    const count = await page.locator('#chats li').count();
    await page.click('#chats li:first-child button:last-child');
    await waitStatus(/Obrolan dihapus/);
    assert.equal(await page.locator('#chats li').count(), count - 1);
    await page.click('#deleteAll'); // dialog stub answers 0 = cancel here
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#chats li').count(), count - 1);
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
    await page.click('#deleteAll');
    await waitStatus(/Semua obrolan dihapus/);
    assert.ok(await page.isVisible('#noHistory'));
    await page.click('#historyBtn');
  });
  await check('Stop cancels a running stream; partial answer is kept in history', async () => {
    await save({ model: 'mock-slow' });
    await page.click('#toggle');
    await send('slow one');
    await page.waitForFunction(() => document.querySelector('.ai')?.textContent === 'partial');
    await page.click('#stop');
    await idle();
    assert.equal(await page.locator('.ai').textContent(), 'partial');
    await page.click('#historyBtn');
    await page.waitForFunction(() => document.querySelector('#chats .open span')?.textContent === 'slow one');
    await page.click('#historyBtn');
  });
  await check('API error shown, question restored', async () => {
    await save({ model: 'mock-fail' });
    await page.click('#toggle');
    await send('will fail');
    await waitStatus(/API 401/);
    assert.equal(await page.inputValue('#question'), 'will fail');
    await page.screenshot({ path: path.join(shots, '3-error.png') });
  });
  await check('Settings persist; delete key works', async () => {
    await page.reload();
    await page.waitForFunction(() => document.getElementById('model').value === 'mock-fail');
    await page.click('#toggle');
    await page.click('#deleteKey');
    await waitStatus(/dihapus/);
    assert.equal(await page.getAttribute('#apiKey', 'placeholder'), 'Belum ada key');
  });
  await check('Narrow window: no horizontal overflow', async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(360, 420));
    assert.ok(await page.evaluate(() => { const h = document.querySelector('header'); return h.scrollWidth <= h.clientWidth; }));
    await page.waitForTimeout(300);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: path.join(shots, '4-narrow.png') });
    await page.click('#toggle');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: path.join(shots, '6-narrow-chat.png') });
  });
  await check('No console errors', async () => assert.deepEqual(errors, []));

  await app.evaluate(async ({ clipboard, ClipboardItem }) => {
    if (Object.keys(globalThis.saved).length) await clipboard.write([new ClipboardItem(globalThis.saved)]);
    else clipboard.clear();
  });
  await app.close();
  mock.close();
  fs.rmSync(data, { recursive: true, force: true });
  console.log('screenshots:', shots);
  process.exit(results.some((r) => r[0] === 'FAIL') ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
