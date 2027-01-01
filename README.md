# screencaptureAI

Tekan **Ctrl+Shift+Space** di aplikasi mana pun: layar ditangkap, dikirim ke AI pilihan, jawaban tampil streaming.

## Jalankan
Butuh Node.js 22+.

    npm install
    npm start

Agar muncul di menu Start: `npm run shortcut`, lalu cari **screencaptureAI**. Jalankan lagi bila folder dipindah.

## Konfigurasi
Buka **Pengaturan**, pilih provider, isi API key, **Simpan**.

| Provider | Catatan |
|---|---|
| DeepSeek (default) | `deepseek-flash` mendukung gambar; `deepseek-v4-pro` tidak |
| Anthropic Claude | default `claude-opus-5-6` |
| OpenAI, Gemini, OpenRouter | klik **Ambil daftar model** (setelah Simpan), pilih model yang mendukung gambar |
| Ollama / Custom | endpoint OpenAI-compatible; http hanya untuk localhost |

Key tersimpan terenkripsi (Electron safeStorage / Windows DPAPI). Alternatif: environment variable (lihat `.env.example`; file `.env` tidak dibaca otomatis, set variabelnya di sistem). Env hanya dipakai untuk base URL resmi provider.

## Server MCP
Format sama dengan Claude Desktop:

    {"mcpServers": {
      "lokal": {"command": "node", "args": ["C:/path/server.js"]},
      "remote": {"url": "https://mcp.example.com/mcp", "headers": {"Authorization": "Bearer YOUR_TOKEN"}}
    }}

Setiap pemanggilan tool meminta izin. Server `command` menjalankan program di komputer Anda, jadi hanya pakai yang tepercaya. OAuth untuk server remote belum didukung.

## Tempel atau unggah gambar
Tekan Print Screen (atau Win+Shift+S), klik jendela aplikasi, **Ctrl+V**, lalu Enter. Cocok untuk menu yang hilang saat mouse pindah. Tombol **Unggah** menerima PNG/JPEG sampai 20 MB.

## Dipakai dari Claude Code
Aplikasi ini juga MCP server dengan satu tool, `capture_screen` (monitor tempat kursor):

    claude mcp add --scope user screen-assistant -- node "C:/path/screen-assistant/src/mcp-server.js"

Aplikasi harus sedang terbuka; menutupnya memutus akses. Gambar dikirim ke Anthropic lewat Claude Code. Lepas dengan `claude mcp remove --scope user screen-assistant`.

## Keamanan dan batasan
- Jalur aplikasi ke MCP server memakai named pipe lokal dengan token acak baru setiap aplikasi dibuka.
- Seluruh isi layar (monitor tempat kursor) dikirim ke provider. Tutup data sensitif/rahasia sebelum menekan hotkey, dan ikuti kebijakan perusahaan soal data ke AI eksternal.
- Teks di layar bisa mencoba mengarahkan AI (prompt injection). Periksa argumen sebelum mengizinkan tool.
- Riwayat (100 obrolan terbaru, termasuk gambarnya) disimpan terenkripsi di profil aplikasi, tidak dikirim ke mana pun kecuali obrolannya dilanjutkan. Hapus lewat **Riwayat**. Markdown dirender tanpa HTML dari model; link tampil sebagai teks dan tidak bisa dibuka.
- Baru diuji di Windows. Belum ada installer.

## Test
    npm test       # unit + integrasi (mock lokal)
    npm run e2e    # menjalankan aplikasi asli; menekan hotkey sungguhan, jangan mengetik saat berjalan

Referensi ide: seeva-ai-assistant, AIOverlayAgent, screenshot_mcp_server, windows-computer-use-mcp.

## QA terakhir (2026-12-28)
11/11 unit. E2E terhadap mock lokal: 28/29 pada putaran terakhir; skenario jendela sempit gagal karena jendela tes terminimize, dan lolos di putaran sebelumnya. Server MCP produksi belum diuji.
