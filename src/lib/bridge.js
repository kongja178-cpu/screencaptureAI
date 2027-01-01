'use strict';
// Local link between the running app and its MCP server process. The app writes a fresh
// pipe name and token to its own profile folder at every start.
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const TIMEOUT = 15000;
const infoFile = (dir) => path.join(dir, 'bridge.json');

function startBridge(dir, grab) {
  const id = crypto.randomUUID();
  const token = crypto.randomBytes(32).toString('hex');
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\screen-assistant-${id}` : path.join(dir, 'bridge.sock');
  if (process.platform !== 'win32') fs.rmSync(pipe, { force: true });
  const server = net.createServer((socket) => {
    let input = '';
    socket.setEncoding('utf8');
    socket.setTimeout(TIMEOUT, () => socket.destroy());
    socket.on('error', () => {});
    socket.on('data', async (chunk) => {
      input += chunk;
      if (input.length > 200) return socket.destroy();
      if (!input.endsWith('\n')) return;
      const given = Buffer.from(input.trim());
      input = '';
      if (given.length !== token.length || !crypto.timingSafeEqual(given, Buffer.from(token))) return socket.destroy();
      let reply;
      try { reply = { image: await grab() }; } catch (e) { reply = { error: String(e.message).slice(0, 200) }; }
      socket.end(JSON.stringify(reply));
    });
  });
  server.on('error', () => {});
  server.listen(pipe, () => fs.writeFileSync(infoFile(dir), JSON.stringify({ pipe, token }), { mode: 0o600 }));
  return () => { server.close(); fs.rmSync(infoFile(dir), { force: true }); };
}

function requestCapture(dir) {
  const closed = new Error('screencaptureAI is not running. Ask the user to open it.');
  let info;
  try { info = JSON.parse(fs.readFileSync(infoFile(dir), 'utf8')); } catch { return Promise.reject(closed); }
  return new Promise((resolve, reject) => {
    let output = '';
    const socket = net.connect(info.pipe, () => socket.write(`${info.token}\n`));
    socket.setEncoding('utf8');
    socket.setTimeout(TIMEOUT, () => socket.destroy(new Error('Screen capture timed out')));
    socket.on('error', (e) => reject(['ENOENT', 'ECONNREFUSED'].includes(e.code) ? closed : e));
    socket.on('data', (chunk) => { output += chunk; });
    socket.on('close', () => {
      try {
        const reply = JSON.parse(output);
        if (reply.image) resolve(reply.image); else reject(new Error(reply.error));
      } catch { reject(new Error('screencaptureAI refused the request')); }
    });
  });
}

module.exports = { startBridge, requestCapture };
