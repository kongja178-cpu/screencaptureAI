'use strict';
// marked only parses; nodes are built by hand with text content, so model output can never become live HTML.
const BLOCK_TAGS = { paragraph: 'p', blockquote: 'blockquote', strong: 'strong', em: 'em', del: 'del' };

// Decodes entities such as &amp;. The leading "." keeps the HTML parser from dropping leading spaces.
const plain = (text) => new DOMParser().parseFromString(`.${String(text).replaceAll('<', '&lt;')}`, 'text/html').body.textContent.slice(1);

function el(tag, ...children) {
  const node = document.createElement(tag);
  node.append(...children);
  return node;
}

function copyButton(getText) {
  const button = el('button', 'Salin');
  button.type = 'button';
  button.onclick = async () => {
    try { await navigator.clipboard.writeText(getText()); button.textContent = 'Tersalin'; } catch { button.textContent = 'Gagal menyalin'; }
    setTimeout(() => { button.textContent = 'Salin'; }, 1500);
  };
  return button;
}

function toNode(token) {
  const inner = () => (token.tokens ?? []).map(toNode);
  switch (token.type) {
    case 'space': case 'def': return '';
    case 'heading': return el('h2', ...inner());
    case 'hr': case 'br': return el(token.type);
    case 'codespan': return el('code', token.text);
    case 'code': {
      const box = el('div', el('pre', el('code', token.text)), copyButton(() => token.text));
      box.className = 'code';
      return box;
    }
    case 'list': {
      const list = el(token.ordered ? 'ol' : 'ul', ...token.items.map(toNode));
      if (token.ordered && token.start > 1) list.start = token.start;
      return list;
    }
    case 'list_item': return el('li', ...inner());
    case 'checkbox': return token.checked ? '[x] ' : '[ ] ';
    case 'table': {
      const row = (cells, tag) => el('tr', ...cells.map((c) => el(tag, ...c.tokens.map(toNode))));
      const box = el('div', el('table', el('thead', row(token.header, 'th')), el('tbody', ...token.rows.map((r) => row(r, 'td')))));
      box.className = 'table';
      return box;
    }
    // Links and images are shown as text with their address; nothing is fetched or opened.
    case 'link': case 'image': return token.text === token.href ? token.href : `${plain(token.text)} (${token.href})`;
    case 'text': return token.tokens ? el('span', ...inner()) : plain(token.text);
    default: return BLOCK_TAGS[token.type] ? el(BLOCK_TAGS[token.type], ...inner()) : token.raw;
  }
}

// eslint-disable-next-line no-unused-vars
function renderMarkdown(target, text) {
  target.replaceChildren(...marked.lexer(text).map(toNode));
}
