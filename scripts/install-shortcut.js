'use strict';
// Adds screencaptureAI to the current user's Start menu. Run with: npm run shortcut
const { app, shell } = require('electron');
const path = require('node:path');

const root = path.join(__dirname, '..');
const link = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'screencaptureAI.lnk');
const ok = shell.writeShortcutLink(link, 'create', {
  target: process.execPath,
  args: `"${root}"`,
  cwd: root,
  icon: path.join(root, 'assets', 'icon.ico'),
  iconIndex: 0,
  appUserModelId: 'screencaptureAI',
  description: 'Tanya AI tentang isi layar',
});
console.log(ok ? `Shortcut: ${link}` : 'Gagal membuat shortcut');
app.exit(ok ? 0 : 1);
