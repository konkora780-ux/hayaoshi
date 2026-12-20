const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const server = http.createServer((req, res) => {
  let file = '';
  if (req.url === '/intro-spotify.js' || req.url === '/qrcode.js') {
    fs.readFile(path.join(__dirname, req.url.slice(1)), (err, data) => {
      if (err) { res.writeHead(500); res.end('Error'); return; }
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      res.end(data);
    });
    return;
  }
  // ルール説明の音声（VOICEVOX:ずんだもん）。英数字とハイフンの名前だけ許可して、他のファイルは読ませない
  const voice = req.url.match(/^\/voice\/([a-z0-9-]+)\.mp3$/);
  if (voice) {
    fs.readFile(path.join(__dirname, 'voice', voice[1] + '.mp3'), (err, data) => {
      if (err) { res.writeHead(404); res.end('Not found'); return; }
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'public, max-age=86400' });
      res.end(data);
    });
    return;
  }
  if (req.url === '/' || req.url === '/host') {
    file = path.join(__dirname, 'host.html');
  } else if (req.url.startsWith('/intro')) {
    file = path.join(__dirname, 'intro.html');
  } else if (req.url.startsWith('/guest')) {
    file = path.join(__dirname, 'guest.html');
  } else {
    res.writeHead(404); res.end('Not found'); return;
  }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(500); res.end('Error'); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (file.endsWith('intro.html')) {   // 右下の「更新」に、ファイルの更新日時（＝公開した日時）を日本時間で入れる
      const t = new Date(fs.statSync(file).mtime).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      data = data.toString().replace('{{UPDATED}}', t);
    }
    res.end(data);
  });
});

const wss = new WebSocketServer({ server });

let state = {
  phase: 'waiting',
  players: {},
  pressOrder: [],
};

// 参加者の色（20色。白い文字が読みやすい濃さで、となり同士が似ないように並べている）
const COLORS = [
  '#e63946','#1d7fe0','#22a447','#f08c00','#8e44ec','#e8459b','#0ea5a5','#c0392b','#4f5bd5','#7cb518',
  '#d35400','#2c3e91','#b0228c','#16a085','#a0522d','#5b3cc4','#c79100','#0b7a75','#e0567a','#3d6b1f',
];
let colorIdx = 0;
const sockets = {};   // 参加者ID → 接続（強制退出で使う）

function broadcast(msg) {
  const str = JSON.stringify(msg);
  wss.clients.forEach(c => { if (c.readyState === 1) c.send(str); });
}

function broadcastState() {
  broadcast({ type: 'state', state });
}

wss.on('connection', (ws) => {
  let playerId = null;
  ws.send(JSON.stringify({ type: 'state', state }));

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'join') {
      playerId = msg.id;
      const color = COLORS[colorIdx % COLORS.length];
      colorIdx++;
      state.players[playerId] = { name: msg.name, color };
      sockets[playerId] = ws;
      ws.send(JSON.stringify({ type: 'joined', id: playerId, color }));
      broadcastState();
    } else if (msg.type === 'host') {
      playerId = '__host__';
    } else if (msg.type === 'open') {
      state.phase = 'open';
      state.pressOrder = [];
      broadcastState();
    } else if (msg.type === 'reset') {
      state.phase = 'waiting';
      state.pressOrder = [];
      broadcastState();
    } else if (msg.type === 'buzz') {
      if (state.phase !== 'open') return;
      if (state.pressOrder.find(p => p.id === msg.id)) return;
      const player = state.players[msg.id];
      if (!player) return;
      state.pressOrder.push({ id: msg.id, name: player.name, color: player.color, time: Date.now() });
      broadcastState();
    } else if (msg.type === 'kick') {
      delete state.players[msg.id];
      state.pressOrder = state.pressOrder.filter(p => p.id !== msg.id);
      const s = sockets[msg.id];
      if (s) {   // 退出させた人の画面に知らせて、接続を切る
        try { s.send(JSON.stringify({ type: 'kicked' })); } catch {}
        setTimeout(() => { try { s.close(); } catch {} }, 300);
        delete sockets[msg.id];
      }
      broadcastState();
    }
  });

  ws.on('close', () => {
    if (playerId && sockets[playerId] === ws) delete sockets[playerId];
    if (playerId && playerId !== '__host__' && state.players[playerId]) {
      delete state.players[playerId];
      broadcastState();
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`早押しサーバー起動！ポート:${PORT}`);
});
