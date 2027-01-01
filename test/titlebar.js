'use strict';
// Checks that the window buttons stand out from the title bar in both themes. Captures only the app's own window.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');

(async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-bar-'));
  const env = { ...process.env, SCREEN_ASSISTANT_DATA: data };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..')], env, colorScheme: null });
  await app.firstWindow();
  let failed = false;
  for (const theme of ['system', 'dark', 'light', 'dark']) {
    const result = await app.evaluate(async ({ BrowserWindow, desktopCapturer, nativeTheme }, t) => {
      nativeTheme.themeSource = t;
      const win = BrowserWindow.getAllWindows()[0];
      win.restore();
      win.showInactive();
      await new Promise((r) => setTimeout(r, 1200));
      const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1040, height: 1440 } });
      const own = sources.find((s) => s.id === win.getMediaSourceId());
      if (!own) return { error: 'own window not captured', minimized: win.isMinimized(), visible: win.isVisible(), id: win.getMediaSourceId(), count: sources.length };
      const { width, height } = own.thumbnail.getSize();
      const strip = own.thumbnail.crop({ x: Math.round(width * 0.75), y: Math.round(height * 0.012), width: Math.floor(width * 0.23), height: Math.round(height * 0.035) });
      const px = strip.toBitmap();
      const lum = [];
      for (let i = 0; i < px.length; i += 4) lum.push(0.114 * px[i] + 0.587 * px[i + 1] + 0.299 * px[i + 2]);
      const background = [...lum].sort((a, b) => a - b)[lum.length >> 1];
      return { dark: nativeTheme.shouldUseDarkColors, background: Math.round(background), contrast: Math.round(Math.max(...lum.map((v) => Math.abs(v - background)))), png: own.thumbnail.toPNG().toString('base64') };
    }, theme);
    const { png, ...info } = result;
    if (png && process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, `bar-${theme}.png`), Buffer.from(png, 'base64'));
    const ok = info.contrast > 100;
    failed ||= !ok;
    console.log(ok ? 'PASS' : 'FAIL', '|', theme, '|', JSON.stringify(info));
  }
  await app.close();
  fs.rmSync(data, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
