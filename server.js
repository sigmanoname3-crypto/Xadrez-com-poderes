// Servidor do Xadrez com Poderes. Só usa o Node, sem instalar nada.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Chess = require('./game.js');

const PORT = process.env.PORT || 3000;
const MAX_ROOMS = 500;
const ROOM_TTL = 6 * 60 * 60 * 1000;

// Só estes arquivos podem ser baixados pelo navegador.
const FILES = {
  '/': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/client.js': ['client.js', 'text/javascript'],
  '/game.js': ['game.js', 'text/javascript'],
};

const rooms = new Map();

function newCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = Array.from({ length: 5 }, () => letters[crypto.randomInt(letters.length)]).join('');
  } while (rooms.has(code));
  return code;
}

const newToken = () => crypto.randomBytes(16).toString('hex');

function colorOf(room, token) {
  if (typeof token !== 'string' || !token) return null;
  if (room.players.w === token) return 'w';
  if (room.players.b === token) return 'b';
  return null;
}

function snapshot(room, color) {
  const online = (c) => [...room.clients].some((cl) => cl.token === room.players[c]);
  const other = color === 'w' ? 'b' : 'w';
  const state = Object.assign({}, room.state, { seen: {} });
  return {
    code: room.code,
    you: color,
    state,
    version: room.version,
    now: Date.now(), // para o navegador acertar a contagem do escudo
    joined: !!(room.players.w && room.players.b),
    opponentOnline: online(other),
    rematch: { you: room.rematch.has(room.players[color]), opponent: room.rematch.has(room.players[other]) },
  };
}

function broadcast(room) {
  room.touched = Date.now();
  for (const client of room.clients) {
    const color = colorOf(room, client.token);
    if (color) client.res.write(`data: ${JSON.stringify(snapshot(room, color))}\n\n`);
  }
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 4096) { reject(new Error('grande demais')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(JSON.parse(data || '{}') || {}); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

// Fecha a chance de reviver quando os 5 segundos acabam.
function watchRevive(room) {
  const state = room.state;
  if (!state.revive || state.result) return;
  const wait = state.revive.until + Chess.REVIVE_GRACE - Date.now() + 50;
  setTimeout(() => {
    if (room.state !== state) return; // já jogaram outra coisa
    room.state = Chess.expire(state);
    if (room.state.result) room.version++;
    broadcast(room);
  }, wait).unref();
}

function findRoom(code) {
  return rooms.get(String(code || '').toUpperCase().trim());
}

const routes = {
  // Enquanto há gente numa sala, o navegador avisa de tempos em tempos.
  '/api/alive'(body) {
    const room = findRoom(body.code);
    if (!room || !colorOf(room, body.token)) return [404, { error: 'A sala não existe mais' }];
    room.touched = Date.now();
    return [200, { ok: true }];
  },

  '/api/create'(body) {
    if (rooms.size >= MAX_ROOMS) return [503, { error: 'Servidor cheio, tente mais tarde' }];
    const code = newCode();
    const token = newToken();
    rooms.set(code, {
      code,
      players: { w: token, b: null },
      state: Chess.newGame(body.options),
      version: 1,
      clients: new Set(),
      rematch: new Set(),
      touched: Date.now(),
    });
    return [200, { code, token }];
  },

  '/api/join'(body) {
    const room = findRoom(body.code);
    if (!room) return [404, { error: 'Sala não encontrada. Confira o código.' }];
    if (room.players.w && room.players.b) return [409, { error: 'Essa sala já tem dois jogadores' }];
    const token = newToken();
    room.players[room.players.w ? 'b' : 'w'] = token;
    broadcast(room);
    return [200, { code: room.code, token }];
  },

  '/api/action'(body) {
    const room = findRoom(body.code);
    if (!room) return [404, { error: 'A sala não existe mais' }];
    const color = colorOf(room, body.token);
    if (!color) return [403, { error: 'Você não está nessa sala' }];
    if (!(room.players.w && room.players.b)) return [409, { error: 'Espere o adversário entrar' }];
    if (room.state.turn !== color) return [409, { error: 'Não é a sua vez' }];
    // evita que um toque atrasado valha numa posição que já mudou
    if (body.version !== room.version) return [409, { error: 'O tabuleiro mudou, tente de novo' }];
    const result = Chess.apply(room.state, body.action);
    if (!result.ok) return [400, { error: result.error }];
    room.state = result.state;
    room.version++;
    broadcast(room);
    watchRevive(room);
    return [200, { ok: true }];
  },

  '/api/resign'(body) {
    const room = findRoom(body.code);
    const color = room && colorOf(room, body.token);
    if (!color) return [403, { error: 'Você não está nessa sala' }];
    if (room.state.result || !(room.players.w && room.players.b)) return [409, { error: 'Não há partida em andamento' }];
    room.state = Object.assign({}, room.state, {
      result: { winner: color === 'w' ? 'b' : 'w', reason: 'Desistência' },
      last: null,
    });
    room.version++;
    broadcast(room);
    return [200, { ok: true }];
  },

  // Tabuleiro novo: os dois precisam pedir, e as cores trocam.
  '/api/rematch'(body) {
    const room = findRoom(body.code);
    if (!room || !colorOf(room, body.token)) return [403, { error: 'Você não está nessa sala' }];
    if (!room.state.result) return [409, { error: 'A partida ainda não acabou' }];
    room.rematch.add(body.token);
    if (room.rematch.has(room.players.w) && room.rematch.has(room.players.b)) {
      room.players = { w: room.players.b, b: room.players.w };
      room.state = Chess.newGame(room.state.options);
      room.version++;
      room.rematch.clear();
    }
    broadcast(room);
    return [200, { ok: true }];
  },
};

function events(req, res, url) {
  const room = findRoom(url.searchParams.get('code'));
  const token = url.searchParams.get('token');
  if (!room || !colorOf(room, token)) return send(res, 404, { error: 'A sala não existe mais' });
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 2000\n\n');
  const client = { res, token };
  room.clients.add(client);
  broadcast(room);
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => {
    clearInterval(ping);
    room.clients.delete(client);
    broadcast(room);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET') {
      if (url.pathname === '/api/events') return events(req, res, url);
      const file = Object.prototype.hasOwnProperty.call(FILES, url.pathname) && FILES[url.pathname];
      if (file) {
        const content = fs.readFileSync(path.join(__dirname, file[0]));
        res.writeHead(200, { 'Content-Type': `${file[1]}; charset=utf-8`, 'Cache-Control': 'no-cache' });
        return res.end(content);
      }
    }
    if (req.method === 'POST' && Object.prototype.hasOwnProperty.call(routes, url.pathname)) {
      const [status, body] = routes[url.pathname](await readBody(req));
      return send(res, status, body);
    }
    send(res, 404, { error: 'Não encontrado' });
  } catch (e) {
    if (!res.headersSent) send(res, 400, { error: 'Pedido inválido' });
  }
});

setInterval(() => {
  for (const [code, room] of rooms) {
    if (!room.clients.size && Date.now() - room.touched > ROOM_TTL) rooms.delete(code);
  }
}, 10 * 60 * 1000).unref();

server.listen(PORT, () => console.log(`Xadrez com Poderes em http://localhost:${PORT}`));
