'use strict';
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

const MAX_RESULT = 20000;

function createMcpHub() {
  let clients = [];
  let registry = new Map();

  async function close() {
    await Promise.allSettled(clients.map((c) => c.close()));
    clients = [];
    registry = new Map();
  }

  async function load(servers) {
    await close();
    const status = [];
    for (const [server, cfg] of Object.entries(servers)) {
      const client = new Client({ name: 'screen-assistant', version: '0.1.0' });
      try {
        const transport = cfg.url
          ? new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers ?? {}, redirect: 'error' } })
          : new StdioClientTransport({ command: cfg.command, args: cfg.args ?? [], env: cfg.env && { ...process.env, ...cfg.env }, stderr: 'ignore' });
        await client.connect(transport, { timeout: 20000 });
        const { tools } = await client.listTools(undefined, { timeout: 20000 });
        clients.push(client);
        for (const tool of tools) {
          const name = `${server}__${tool.name}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
          registry.set(name, { client, server, tool });
        }
        status.push({ server, ok: true, tools: tools.length });
      } catch (e) {
        await client.close().catch(() => {});
        status.push({ server, ok: false, error: String(e.message).slice(0, 200) });
      }
    }
    return status;
  }

  const tools = () => [...registry].map(([name, { tool }]) => ({ name, description: String(tool.description ?? '').slice(0, 1024), schema: tool.inputSchema }));

  // approve() must return true before anything runs: tool calls can be steered by on-screen text.
  async function call(name, args, approve, signal) {
    const entry = registry.get(name);
    if (!entry) return { text: 'Unknown tool', isError: true };
    if (!await approve({ server: entry.server, tool: entry.tool.name, args })) return { text: 'User denied this tool call', isError: true };
    const result = await entry.client.callTool({ name: entry.tool.name, arguments: args }, undefined, { signal, timeout: 60000 });
    const text = (result.content ?? []).map((c) => c.type === 'text' ? c.text : `[${c.type}]`).join('\n');
    return { text: text.slice(0, MAX_RESULT) || '(empty)', isError: Boolean(result.isError) };
  }

  return { load, tools, call, close };
}

module.exports = { createMcpHub };
