'use strict';
// Synthetic OpenAI-compatible and Anthropic endpoints on loopback, for tests only.
const http = require('node:http');

const MARKDOWN = [
  'Port 443 tertutup di firewall, jadi koneksi **timeout** & bukan ditolak.', '## Perbaikan',
  '1. Cek rule dengan `iptables -L`', '2. Buka port:', '',
  '```bash', 'sudo iptables -A INPUT -p tcp --dport 443 -j ACCEPT', 'curl -v https://app.example.com', '```', '',
  '| Gejala | Arti |', '|---|---|', '| Timeout | Paket dibuang firewall |', '| Refused | Service mati |', '',
  '[docs](javascript:alert(1)) <img src=x onerror=alert(1)>',
].join('\n');

function startMock() {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : null;
    requests.push({ url: req.url, headers: req.headers, body });
    const sendSse = (events) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const e of events) res.write(`${e.type ? `event: ${e.type}\n` : ''}data: ${JSON.stringify(e)}\n\n`);
      res.end();
    };
    if (req.url.startsWith('/v1/models')) return res.end(JSON.stringify({ data: [{ id: 'mock-b' }, { id: 'mock-a' }] }));
    if (req.url.startsWith('/v1/messages')) {
      const done = body.messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result'));
      const block = done || !body.tools ? { type: 'text', text: '' } : { type: 'tool_use', id: 'tu_1', name: body.tools[0].name, input: {} };
      const delta = block.type === 'text' ? { type: 'text_delta', text: 'Claude ok' } : { type: 'input_json_delta', partial_json: '{"text":"hi"}' };
      return sendSse([
        { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: block },
        { type: 'content_block_delta', index: 0, delta },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: block.type === 'text' ? 'end_turn' : 'tool_use' }, usage: { output_tokens: 1 } },
        { type: 'message_stop' },
      ]);
    }
    const last = body.messages.at(-1);
    const text = JSON.stringify(last.content);
    if (body.model === 'mock-fail') { res.writeHead(401); return res.end('bad key'); }
    if (body.model === 'mock-slow') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      return res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
    }
    if (last.role === 'tool') return sendSse([{ choices: [{ delta: { content: `Tool said: ${last.content}` } }] }]);
    if (text.includes('markdown please')) return sendSse([{ choices: [{ delta: { content: MARKDOWN } }] }]);
    if (text.includes('use tool') && body.tools) {
      return sendSse([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: body.tools[0].function.name, arguments: '{"text":' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"hello"}' } }] } }] },
      ]);
    }
    sendSse(['Answer: ', '<script>alert(1)</script>', ' 42'].map((content) => ({ choices: [{ delta: { content } }] })));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${server.address().port}/v1`,
    origin: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => { server.closeAllConnections(); server.close(); },
  })));
}

module.exports = { startMock };
