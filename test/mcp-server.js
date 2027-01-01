'use strict';
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');

const server = new McpServer({ name: 'mock', version: '1.0.0' });
server.registerTool('echo', { description: 'Echo text' }, async () => ({ content: [{ type: 'text', text: 'echo-result' }] }));
server.connect(new StdioServerTransport());
