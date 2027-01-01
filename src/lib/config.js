'use strict';
const PRESETS = {
  deepseek: { label: 'DeepSeek', kind: 'openai', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', env: 'DEEPSEEK_API_KEY' },
  anthropic: { label: 'Anthropic Claude', kind: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-6', env: 'ANTHROPIC_API_KEY' },
  openai: { label: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', model: '', env: 'OPENAI_API_KEY' },
  gemini: { label: 'Google Gemini', kind: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: '', env: 'GEMINI_API_KEY' },
  openrouter: { label: 'OpenRouter', kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: '', env: 'OPENROUTER_API_KEY' },
  ollama: { label: 'Ollama (lokal)', kind: 'openai', baseUrl: 'http://localhost:11434/v1', model: '', env: '' },
  custom: { label: 'Custom (OpenAI-compatible)', kind: 'openai', baseUrl: '', model: '', env: 'CUSTOM_API_KEY' },
};

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

// HTTPS only, except loopback: keys and screenshots must not travel in clear text.
function checkUrl(value) {
  let url;
  try { url = new URL(String(value)); } catch { throw new Error('URL tidak valid'); }
  const ok = url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname));
  if (!ok || url.username || url.password) throw new Error('URL harus https (http hanya untuk localhost), tanpa kredensial');
  return url.href.replace(/\/+$/, '');
}

// A saved key is bound to provider + origin so it is never sent to another host.
const keySlot = (provider, baseUrl) => `${provider}|${new URL(baseUrl).origin}`;

function envKey(provider, baseUrl, env = process.env) {
  const preset = PRESETS[provider];
  if (!preset?.env || provider !== 'custom' && new URL(baseUrl).origin !== new URL(preset.baseUrl).origin) return '';
  return provider === 'custom' ? '' : env[preset.env] || '';
}

function parseMcp(text) {
  if (!String(text || '').trim()) return {};
  if (text.length > 20000) throw new Error('Konfigurasi MCP terlalu besar');
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Konfigurasi MCP bukan JSON valid'); }
  const servers = data?.mcpServers ?? data;
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (!isObj(servers)) throw new Error('Format MCP: {"mcpServers": {"nama": {...}}}');
  for (const [name, s] of Object.entries(servers)) {
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(name)) throw new Error('Nama server MCP hanya huruf, angka, _ atau - (maks 32)');
    if (!isObj(s)) throw new Error(`Server "${name}" tidak valid`);
    if (s.url) checkUrl(s.url);
    else if (typeof s.command !== 'string' || !s.command) throw new Error(`Server "${name}" butuh "command" atau "url"`);
    if (s.args && !(Array.isArray(s.args) && s.args.every((a) => typeof a === 'string'))) throw new Error(`"args" server "${name}" harus array string`);
  }
  return servers;
}

function checkSettings(input) {
  const provider = String(input?.provider || '');
  if (!Object.hasOwn(PRESETS, provider)) throw new Error('Provider tidak dikenal');
  const baseUrl = checkUrl(input.baseUrl || PRESETS[provider].baseUrl);
  const model = String(input.model || '').trim();
  if (model.length > 200 || /[\s<>]/.test(model)) throw new Error('Nama model tidak valid');
  return { provider, baseUrl, model };
}

module.exports = { PRESETS, checkUrl, keySlot, envKey, parseMcp, checkSettings };
