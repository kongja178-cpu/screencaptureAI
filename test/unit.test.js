'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startBridge, requestCapture } = require('../src/lib/bridge');
const { checkUrl, keySlot, envKey, parseMcp, checkSettings } = require('../src/lib/config');
const { createHistory } = require('../src/lib/history');
const { chat, buildHistory, listModels, sse } = require('../src/lib/providers');
const { createMcpHub } = require('../src/lib/mcp');
const { startMock } = require('./mock');

const servers = { mock: { command: process.execPath, args: [path.join(__dirname, 'mcp-server.js')] } };

test('URL rules', () => {
  assert.equal(checkUrl('https://api.example.com/v1/'), 'https://api.example.com/v1');
  assert.ok(checkUrl('http://localhost:11434/v1'));
  for (const bad of ['http://example.com', 'file:///etc/passwd', 'javascript:alert(1)', 'https://u:p@example.com', '', "' OR 1=1--"]) {
    assert.throws(() => checkUrl(bad), undefined, bad);
  }
});

test('keys are bound to their host', () => {
  assert.notEqual(keySlot('custom', 'https://a.example'), keySlot('custom', 'https://b.example'));
  const env = { DEEPSEEK_API_KEY: 'x' };
  assert.equal(envKey('deepseek', 'https://api.deepseek.com', env), 'x');
  assert.equal(envKey('deepseek', 'https://other.example', env), '');
});

test('settings and MCP validation', () => {
  assert.throws(() => checkSettings({ provider: '__proto__' }));
  assert.throws(() => checkSettings({ provider: 'openai', model: '<script>' }));
  assert.throws(() => checkSettings({ provider: 'custom' }));
  assert.deepEqual(parseMcp(''), {});
  for (const bad of ['{', '[1]', '{"../x":{"command":"a"}}', '{"a":{}}', '{"a":{"url":"http://example.com"}}', '{"a":{"command":"x","args":[1]}}', 'x'.repeat(20001)]) {
    assert.throws(() => parseMcp(bad), undefined, bad.slice(0, 40));
  }
});

test('SSE parser survives split chunks', async () => {
  const enc = new TextEncoder();
  const out = [];
  for await (const e of sse([enc.encode('data: {"a"'), enc.encode(':1}\n\ndata: [DONE]\n'), enc.encode('data: {"a":2}')])) out.push(e.a);
  assert.deepEqual(out, [1, 2]);
});

for (const kind of ['openai', 'anthropic']) {
  test(`${kind}: image, streaming, MCP tool loop, follow-up`, async (t) => {
    const mock = await startMock();
    const hub = createMcpHub();
    t.after(async () => { mock.close(); await hub.close(); });
    assert.deepEqual(await hub.load(servers), [{ server: 'mock', ok: true, tools: 1 }]);
    const history = [];
    let out = '';
    const approved = [];
    const base = {
      kind, history, apiKey: 'test-key', model: 'mock-a', baseUrl: kind === 'openai' ? mock.url : mock.origin,
      tools: hub.tools(), onText: (d) => { out += d; },
      callTool: (n, a) => hub.call(n, a, async (info) => { approved.push(info.tool); return true; }),
    };
    await chat({ ...base, text: 'use tool', image: 'QUJD' });
    assert.deepEqual(approved, ['echo']);
    assert.match(out, kind === 'openai' ? /echo-result/ : /Claude ok/);
    assert.match(JSON.stringify(mock.requests[0].body), /QUJD/);
    assert.match(JSON.stringify(mock.requests[1].body), /echo-result/);
    const length = history.length;
    await chat({ ...base, text: 'follow up' });
    assert.ok(history.length > length);
    assert.deepEqual((await listModels(base)), ['mock-a', 'mock-b']);
  });
}

test('denied tool does not run; failed turn leaves history unchanged', async (t) => {
  const mock = await startMock();
  const hub = createMcpHub();
  t.after(async () => { mock.close(); await hub.close(); });
  await hub.load(servers);
  const result = await hub.call('mock__echo', {}, async () => false);
  assert.ok(result.isError);
  assert.doesNotMatch(result.text, /echo-result/);
  assert.ok((await hub.call('nope', {}, async () => true)).isError);
  const history = [];
  await assert.rejects(chat({ kind: 'openai', baseUrl: mock.url, model: 'mock-fail', history, text: 'hi', onText() {} }), /401/);
  assert.equal(history.length, 0);
});

test('capture bridge: token required, closed app reported', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-bridge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await assert.rejects(requestCapture(dir), /not running/);
  let grabs = 0;
  const stop = startBridge(dir, async () => { grabs++; return 'QUJD'; });
  const file = path.join(dir, 'bridge.json');
  while (!fs.existsSync(file)) await new Promise((r) => setTimeout(r, 10));
  assert.equal(await requestCapture(dir), 'QUJD');
  const info = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const token of ['0'.repeat(64), 'short', 'x'.repeat(500)]) {
    fs.writeFileSync(file, JSON.stringify({ ...info, token }));
    await assert.rejects(requestCapture(dir));
  }
  assert.equal(grabs, 1);
  stop();
  fs.writeFileSync(file, JSON.stringify(info));
  await assert.rejects(requestCapture(dir), /not running/);
});

test('history: encrypted, sorted, limited, survives damage, rejects path tricks', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-hist-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'history');
  const crypt = { encrypt: (s) => Buffer.from(s).toString('base64'), decrypt: (s) => Buffer.from(s, 'base64').toString(), limit: 3 };
  const history = createHistory(dir, crypt);
  assert.deepEqual(history.list(), []);
  const id = (n) => `00000000-0000-4000-8000-00000000000${n}`;
  let now = 1000;
  t.mock.method(Date, 'now', () => now++);
  history.save({ id: id(1), image: 'QUJD', turns: [{ question: '', answer: '## Port **443** tertutup' }] });
  for (const n of [2, 3]) history.save({ id: id(n), image: null, turns: [{ question: `q${n}`, answer: 'a' }] });
  assert.deepEqual(history.list().map((c) => c.title), ['q3', 'q2', 'Port 443 tertutup']);
  history.save({ id: id(4), image: null, turns: [{ question: 'x'.repeat(200), answer: 'a' }] });
  assert.equal(history.list().length, 3);
  assert.equal(history.list()[0].title.length, 80);
  assert.throws(() => history.open(id(1)));
  fs.writeFileSync(path.join(dir, `${id(2)}.chat`), 'damaged');
  assert.deepEqual(createHistory(dir, crypt).list().map((c) => c.id), [id(4), id(3)]);
  for (const bad of ['../settings', '..\\..\\x', '', null, {}]) {
    assert.throws(() => history.open(bad));
    assert.throws(() => history.remove(bad));
  }
  history.clear();
  assert.deepEqual(history.list(), []);
  assert.equal(fs.existsSync(dir), false);
});

test('saved chat can continue on another provider', () => {
  const turns = [{ question: '', answer: 'a1' }, { question: 'q2', answer: 'a2' }];
  const claude = buildHistory('anthropic', turns, 'QUJD');
  assert.deepEqual(claude.map((m) => m.role), ['user', 'assistant', 'user', 'assistant']);
  assert.equal(claude[0].content[0].source.data, 'QUJD');
  assert.equal(claude[2].content, 'q2');
  assert.match(buildHistory('openai', turns, 'QUJD')[0].content[0].image_url.url, /QUJD/);
});

test('broken MCP server is reported, not fatal', async () => {
  const hub = createMcpHub();
  const [status] = await hub.load({ bad: { command: 'definitely-not-a-program' } });
  assert.equal(status.ok, false);
  await hub.close();
});
