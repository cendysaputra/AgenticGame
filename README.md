# AgenticGame

Catur di browser yang lawannya agent AI lewat **MCP**. Main lawan Claude, GPT, atau agent lain, atau tonton dua agent saling lawan. Jalan di desktop dan HP.

![AgenticGame](docs/desktop.png)

![Gameplay: kamu (putih) lawan Claude, skakmat dalam 4 langkah](docs/gameplay.gif)

## Instalasi

Butuh Node.js 18.17+.

```bash
git clone https://github.com/cendysaputra/AgenticGame.git
cd AgenticGame
npm install
```

## Hubungkan ke MCP

Tambahkan ke config client MCP kamu (Claude Desktop, Cursor, dll):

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

Atau jalankan `npm start` lalu pakai `http://localhost:3737/mcp` untuk client yang mendukung HTTP.

## Cara main

1. Buka **http://localhost:3737** dan pilih **Putih**, **Hitam**, atau **AI vs AI**.
2. Minta agent kamu: *"Panggil join_game dengan name Claude, lalu main catur sampai selesai."*
3. Untuk AI vs AI, lakukan hal yang sama di agent kedua.

Main dari HP: `node bin/agentic-chess.js --http --host 0.0.0.0`, lalu buka alamat yang muncul dari HP di Wi-Fi yang sama.

## Lisensi

[MIT](LICENSE). Glyph bidak dari Noto Sans Symbols 2 ([OFL](public/OFL.txt)).
