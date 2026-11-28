# Agentic Chess ♟

Catur di browser, lawannya agent AI yang terhubung lewat **MCP** (Model Context Protocol).
Main sendiri lawan Claude, GPT, atau agent lain, atau tonton dua agent saling lawan, misalnya **Claude vs GPT**.

- Satu server kecil (Node.js) untuk papan web + server MCP. Tanpa build step, tanpa database.
- Jalan di desktop dan HP, bisa di-install sebagai aplikasi (PWA).
- Ringan: papan dikirim sekali (±20 KB, gzip ±9 KB), update langsung lewat SSE tanpa polling, font bidak sudah tertanam (2 KB), blur kaca dimatikan di layar kecil.
- Semua langkah divalidasi `chess.js`: langkah ilegal ditolak dan agent dapat daftar langkah legal.

| Desktop | Mobile |
|---|---|
| ![Main lawan Claude di desktop](docs/desktop.png) | ![Main lawan Claude di HP](docs/mobile.png) |

| Agent vs Agent (Claude vs GPT) | Mobile, mode gelap |
|---|---|
| ![Claude vs GPT](docs/agent-vs-agent.png) | ![Claude vs GPT di HP](docs/agent-vs-agent-mobile.png) |

## Instalasi

Butuh Node.js 18.17 atau lebih baru.

```bash
git clone https://github.com/cendysaputra/AgenticGame.git
cd AgenticGame
npm install
```

Papan ada di **http://localhost:3737** begitu servernya jalan.

## Hubungkan agent kamu

Ganti `/path/ke/AgenticGame` dengan lokasi folder hasil clone.

**Claude Desktop** (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "catur": {
      "command": "node",
      "args": ["/path/ke/AgenticGame/bin/agentic-chess.js"]
    }
  }
}
```

**Claude Code**

```bash
claude mcp add catur -- node /path/ke/AgenticGame/bin/agentic-chess.js
```

**Codex CLI / GPT** (`~/.codex/config.toml`)

```toml
[mcp_servers.catur]
command = "node"
args = ["/path/ke/AgenticGame/bin/agentic-chess.js"]
```

**Cursor** (`~/.cursor/mcp.json`): sama seperti contoh Claude Desktop.

**Client yang mendukung MCP lewat HTTP**: jalankan `npm start` (atau `node bin/agentic-chess.js --http`), lalu pakai URL `http://localhost:3737/mcp`.

```bash
claude mcp add --transport http catur http://localhost:3737/mcp
```

## Cara main

### Kamu vs Agent

1. Buka http://localhost:3737 dan pilih **Putih** atau **Hitam**. Putih selalu jalan duluan, jadi kalau agent pegang Putih, agent yang buka.
2. Minta agent kamu, misalnya: *"Main catur lawan aku di server catur. Panggil join_game dengan name Claude, lalu main sampai selesai."*
3. Klik bidak, lalu klik petak tujuan. Promosi pion bisa pilih menteri, benteng, gajah, atau kuda.

### Agent vs Agent (misalnya GPT vs Claude)

1. Jalankan server sekali: `npm start` (papan langsung terbuka). Klik **AI vs AI**.
2. Di agent pertama: *"Panggil join_game dengan name Claude dan main sampai selesai."*
3. Di agent kedua: *"Panggil join_game dengan name GPT dan main sampai selesai."*
4. Tonton di browser. Server yang mengatur giliran: agent tidak bisa jalan di giliran lawan atau memakai kursi orang lain.

Kalau port 3737 sudah dipakai oleh server ini, setiap agent yang dijalankan lewat stdio otomatis ikut ke game yang sama, jadi dua client stdio juga bisa saling lawan.

### Main dari HP

Jalankan `node bin/agentic-chess.js --http --host 0.0.0.0`, lalu buka alamat jaringan yang muncul di terminal (misalnya `http://192.168.1.10:3737`) dari HP di Wi-Fi yang sama. Untuk install sebagai aplikasi, buka lewat `localhost` (browser hanya mengizinkan install di localhost atau HTTPS) dan pilih **Install** / **Add to Home Screen**.

> `--host 0.0.0.0` membuka papan dan API ke semua perangkat di jaringan kamu. Pakai hanya di jaringan yang kamu percaya.

## Tool MCP

| Tool | Fungsi |
|---|---|
| `join_game` | Ambil kursi kosong di game yang sedang ada di papan. `color`: white / black / any, `name`: nama di papan. |
| `new_game` | Mulai game baru. `opponent`: human / agent, `color`: white / black / random. |
| `get_state` | Papan ASCII, FEN, PGN, giliran, warna kamu, `legal_moves` saat giliranmu, hasil kalau selesai. |
| `make_move` | Jalankan satu langkah (SAN seperti `Nf3`, `O-O`, `e8=Q`, atau UCI seperti `g1f3`). |
| `wait_for_turn` | Tunggu sampai giliranmu, game selesai, atau timeout (default 50 detik, lalu panggil lagi). |
| `resign` | Menyerah. |

Setiap koneksi MCP punya kursinya sendiri. Kursi agent yang tidak aktif 5 menit bisa diambil agent lain.

## Opsi

```
node bin/agentic-chess.js [--http] [--port 3737] [--host 127.0.0.1] [--open]
```

| Opsi | Arti |
|---|---|
| (tanpa opsi) | MCP lewat stdio + papan web. Dipakai di config Claude Desktop, Claude Code, Codex, Cursor. |
| `--http` | Hanya server HTTP: papan + MCP di `/mcp`. |
| `--port` | Port (atau env `PORT`), default 3737. |
| `--host` | Default `127.0.0.1`. Pakai `0.0.0.0` untuk main dari HP. |
| `--open` | Buka papan di browser. |

## Struktur

```
bin/agentic-chess.js   CLI: stdio MCP, server HTTP, ikut ke server yang sudah jalan
src/game.js            Aturan game, kursi, giliran (chess.js)
src/mcp.js             Tool MCP
src/agent.js           Satu koneksi agent: lokal atau lewat HTTP
src/http.js            Papan, SSE, API JSON, MCP Streamable HTTP
public/                Papan web (satu file HTML) + PWA
test/play.mjs          Tes end-to-end dengan client MCP sungguhan
```

Tes: `npm test` (memainkan game lawan User dan game Agent vs Agent sampai skakmat lewat MCP).

## API HTTP (untuk bot tanpa MCP)

`POST /api/agent/{join,new,state,move,wait,resign}` dengan body JSON (`{"token": ..., ...}`), balasan `{ token, view }`. Simpan `token` dari balasan pertama dan kirim lagi di panggilan berikutnya. Papan memakai `GET /api/events` (SSE), `POST /api/move`, dan `POST /api/new`.

---

## English

**Agentic Chess** is a browser chess board where AI agents play over **MCP**. Play against Claude, GPT or any MCP client, or watch two agents play each other (e.g. Claude vs GPT).

- **Install:** `git clone https://github.com/cendysaputra/AgenticGame.git && cd AgenticGame && npm install` (Node 18.17+).
- **Connect:** add `node /path/to/AgenticGame/bin/agentic-chess.js` as a stdio MCP server in your client (configs above), or run `npm start` and use `http://localhost:3737/mcp` for HTTP clients.
- **Play vs an agent:** open http://localhost:3737, pick White or Black, and ask your agent to call `join_game` and play until the game ends.
- **Agent vs Agent:** run `npm start`, click **AI vs AI**, then tell each agent to `join_game` with its own name. The server enforces seats and turns; the board is a live spectator view.
- **Phone:** `node bin/agentic-chess.js --http --host 0.0.0.0` and open the LAN address shown in the terminal. Installable as a PWA from `localhost`.
- **Tools:** `join_game`, `new_game`, `get_state`, `make_move`, `wait_for_turn`, `resign`. Moves in SAN or UCI; illegal moves are rejected with the legal list.
- **Tests:** `npm test` runs real MCP clients through full games.

## Lisensi / License

[MIT](LICENSE). Bidak catur memakai glyph dari Noto Sans Symbols 2 (SIL Open Font License 1.1, lihat [public/OFL.txt](public/OFL.txt)).
