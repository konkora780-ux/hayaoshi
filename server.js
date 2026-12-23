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
const colorOf = {};   // 参加者ID → 色（つなぎ直しても同じ色にする）

function broadcast(msg) {
  const str = JSON.stringify(msg);
  wss.clients.forEach(c => { if (c.readyState === 1) c.send(str); });
}

// 先生用画面から届いた「得点・正誤」。参加者には本人の分だけを送る（ほかの人の得点は送らない）
let info = null;
function sendMe(id) {
  const ws = sockets[id], p = state.players[id];
  if (!ws || !p || ws.readyState !== 1) return;
  const me = { pt: null, result: null, plus: 0, winner: null, turn: false, left: null, answering: null };   // pt が null なら得点を表示しない（/host で使うとき）
  if (info) {
    me.pt = Object.hasOwn(info.scores, p.name) ? info.scores[p.name] : 0;
    if (info.winnerId === id) { me.result = 'ok'; me.plus = info.plus; }
    else if (info.wrong.includes(id)) me.result = 'ng';
    me.winner = info.winner;
    if (info.answerId === id) { me.turn = true; me.left = info.left; }   // 自分の番：残り秒数も送る
    else me.answering = info.answering;                                  // ほかの人の番：その人の名前
  }
  const str = JSON.stringify({ type: 'me', me });
  if (str !== ws.lastMe) { ws.lastMe = str; ws.send(str); }   // 変わったときだけ送る（毎秒全員に送らない）
}
function sendMeAll() { Object.keys(state.players).forEach(sendMe); }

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
      // 同じ名前の人がすでにいたら「たなか2」のように番号を付ける（点数が混ざらないように）
      const base = String(msg.name || 'ゲスト').trim().slice(0, 12) || 'ゲスト';
      const taken = new Set(Object.entries(state.players).filter(([id]) => id !== msg.id).map(([, p]) => p.name));
      let name = base, k = 2;
      while (taken.has(name)) name = base + k++;
      if (msg.ask && name !== base) { ws.send(JSON.stringify({ type: 'taken', name: base, alt: name })); return; }   // まだ参加させず、本人に選んでもらう
      playerId = msg.id;
      const color = colorOf[playerId] || (colorOf[playerId] = COLORS[colorIdx++ % COLORS.length]);
      const old = sockets[playerId];
      state.players[playerId] = { name, color };
      sockets[playerId] = ws;
      if (old && old !== ws) { try { old.close(4001); } catch {} }   // 前の接続が残っていたら閉じる（4001＝別の画面で参加した印）
      ws.send(JSON.stringify({ type: 'joined', id: playerId, color, name }));
      broadcastState();
      sendMe(playerId);
    } else if (msg.type === 'host') {
      playerId = '__host__';
    } else if (msg.type === 'info') {   // 先生用画面（/intro）から：得点と正誤
      if (playerId !== '__host__' || !msg.scores || !Array.isArray(msg.wrong)) return;
      ws.sentInfo = true;
      info = { scores: msg.scores, wrong: msg.wrong, winnerId: msg.winnerId, winner: msg.winner, plus: msg.plus,
        answerId: msg.answerId, answering: msg.answering, left: msg.left };
      sendMeAll();
    } else if (msg.type === 'open') {
      if (!ws.sentInfo && info) { info = null; sendMeAll(); }   // /host で使うときは前のクイズの得点を出さない
      state.phase = 'open';
      state.pressOrder = [];
      broadcastState();
    } else if (msg.type === 'reset') {
      if (!ws.sentInfo && info) { info = null; sendMeAll(); }   // /host で使うときは前のクイズの得点を出さない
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

  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('close', () => {
    // つなぎ直した後に古い接続が切れても、参加者を消さない（今の接続が切れたときだけ消す）
    if (!playerId || playerId === '__host__' || sockets[playerId] !== ws) return;
    delete sockets[playerId];
    if (state.players[playerId]) {
      delete state.players[playerId];
      broadcastState();
    }
  });
});

// 30秒ごとに接続を確認し、応答のない（電波が切れたままの）接続を片付ける
setInterval(() => {
  wss.clients.forEach(c => {
    if (!c.isAlive) { c.terminate(); return; }
    c.isAlive = false;
    try { c.ping(); } catch {}
  });
}, 30000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`早押しサーバー起動！ポート:${PORT}`);
});
