// Testes das regras. Rode com: npm test
const assert = require('assert');
const C = require('./game.js');

const sq = (name) => (8 - Number(name[1])) * 8 + (name.charCodeAt(0) - 97);

function fromFen(fen, options) {
  const [rows, turn, castle, ep] = fen.split(' ');
  const s = C.newGame(options);
  s.board.fill(null);
  rows.split('/').forEach((row, r) => {
    let c = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) { c += Number(ch); continue; }
      const color = ch === ch.toUpperCase() ? 'w' : 'b';
      s.board[r * 8 + c] = { t: ch.toLowerCase(), c: color, moved: false, shield: false, readyAt: 0 };
      c++;
    }
  });
  for (const [flag, k, r] of [['K', 'e1', 'h1'], ['Q', 'e1', 'a1'], ['k', 'e8', 'h8'], ['q', 'e8', 'a8']]) {
    if (!castle.includes(flag) && s.board[sq(r)]) s.board[sq(r)].moved = true;
  }
  s.turn = turn;
  s.ep = ep === '-' ? null : sq(ep);
  return s;
}

// Contagem de todas as posições possíveis: confere o xadrez normal (perft).
function perft(s, depth) {
  if (depth === 0) return 1;
  let n = 0;
  for (let i = 0; i < 64; i++) {
    if (!s.board[i] || s.board[i].c !== s.turn) continue;
    for (const m of C.legalMoves(s, i)) {
      for (const promo of m.promotion ? ['q', 'r', 'b', 'n'] : [null]) {
        s.galick = { w: 0, b: 0 };
        const res = C.apply(Object.assign({}, s, { result: null, seen: {}, halfmove: 0 }),
          { type: 'move', from: m.from, to: m.to, promo });
        assert(res.ok, res.error);
        n += depth === 1 ? 1 : perft(res.state, depth - 1);
      }
    }
  }
  return n;
}

let count = 0;
function test(name, fn) {
  fn();
  count++;
  console.log('ok -', name);
}

const play = (s, action) => {
  const res = C.apply(s, action);
  assert(res.ok, res.error);
  return res.state;
};
const move = (s, a, b, extra) => play(s, Object.assign({ type: 'move', from: sq(a), to: sq(b) }, extra));
const now = { galickFrom: 1 };

test('xadrez normal: posição inicial', () => {
  assert.strictEqual(perft(C.newGame(), 1), 20);
  assert.strictEqual(perft(C.newGame(), 2), 400);
  assert.strictEqual(perft(C.newGame(), 3), 8902);
});

test('xadrez normal: roque, en passant e promoção', () => {
  const kiwi = 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq -';
  assert.strictEqual(perft(fromFen(kiwi), 1), 48);
  assert.strictEqual(perft(fromFen(kiwi), 2), 2039);
  assert.strictEqual(perft(fromFen('8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - -'), 3), 2812);
});

test('Galick Gun só libera na jogada 5 (padrão)', () => {
  const s = C.newGame();
  assert(!C.apply(s, { type: 'galick', target: sq('d7') }).ok);
  assert.match(C.galickBlocked(s, 'w'), /jogada 5/);
});

test('Galick Gun apaga a área 5x5, poupa o rei e gasta o turno', () => {
  const s = play(C.newGame(now), { type: 'galick', target: sq('e8') });
  // centro ajustado para e6: c4..g8
  for (const n of ['c8', 'd8', 'f8', 'g8', 'c7', 'd7', 'e7', 'f7', 'g7']) assert.strictEqual(s.board[sq(n)], null, n);
  assert.strictEqual(s.board[sq('e8')].t, 'k');
  assert.strictEqual(s.board[sq('b7')].t, 'p');
  assert.strictEqual(s.board[sq('h7')].t, 'p');
  assert.strictEqual(s.turn, 'b');
  assert.strictEqual(s.galick.w, 0);
  for (let i = 0; i < 64; i++) assert.strictEqual(C.blastSquares(i).length, 25);
});

test('Galick Gun só uma vez e não acerta aliados', () => {
  let s = play(C.newGame(now), { type: 'galick', target: sq('b7') });
  s = play(s, { type: 'galick', target: sq('b2') });
  assert(!C.apply(s, { type: 'galick', target: sq('g7') }).ok);
  assert(!C.apply(C.newGame(now), { type: 'galick', target: sq('b2') }).ok, 'sem inimigo na área');
});

test('o Mugen bloqueia 1 ataque sem matar ninguém', () => {
  let s = C.newGame();
  s = move(s, 'e2', 'e4', { shield: true });
  s = move(s, 'd7', 'd5');
  s = move(s, 'a2', 'a3');
  assert(C.legalMoves(s, sq('d5')).find((x) => x.to === sq('e4')).counter);
  s = move(s, 'd5', 'e4');
  assert.strictEqual(s.last.type, 'mugen');
  assert.strictEqual(s.board[sq('d5')].c, 'b');
  assert.strictEqual(s.board[sq('e4')].c, 'w');
  assert.strictEqual(s.board[sq('e4')].shield, false);
  assert.strictEqual(s.turn, 'w');
  // o segundo ataque já pega
  s = move(s, 'a3', 'a4');
  s = move(s, 'd5', 'e4');
  assert.strictEqual(s.board[sq('e4')].c, 'b');
});

test('o escudo volta depois de 27 segundos', () => {
  const at = (state, a, b, time, extra) => C.apply(state,
    Object.assign({ type: 'move', from: sq(a), to: sq(b) }, extra), time);
  let s = at(C.newGame(), 'e2', 'e4', 1000, { shield: true }).state;
  s = at(s, 'd7', 'd5', 2000).state;
  s = at(s, 'a2', 'a3', 3000).state;
  s = at(s, 'd5', 'e4', 10000).state; // bloqueado aqui
  const again = (time) => at(s, 'e4', 'e5', time, { shield: true });
  assert.match(again(36999).error, /volta em 1s/);
  assert(again(37000).ok);
});

test('escudo segura o Galick Gun', () => {
  let s = C.newGame(now);
  s = move(s, 'a2', 'a3');
  s = move(s, 'd7', 'd6', { shield: true });
  s = play(s, { type: 'galick', target: sq('d7') });
  assert.strictEqual(s.board[sq('d6')].t, 'p');
  assert.strictEqual(s.board[sq('d6')].shield, false);
  assert.strictEqual(s.board[sq('d8')], null);
});

test('o rei também só quebra o escudo, sem morrer nem andar', () => {
  let s = fromFen('4k3/8/8/8/8/8/3pK3/8 w - -');
  s.board[sq('d2')].shield = true;
  s = move(s, 'e2', 'd2');
  assert.strictEqual(s.board[sq('e2')].t, 'k');
  assert.strictEqual(s.board[sq('d2')].shield, false);
});

test('en passant contra escudo também ativa o Mugen', () => {
  let s = fromFen('4k3/3p4/8/4P3/8/8/8/4K3 b - -');
  s = move(s, 'd7', 'd5', { shield: true });
  s = move(s, 'e5', 'd6');
  assert.strictEqual(s.last.type, 'mugen');
  assert.strictEqual(s.board[sq('e5')].t, 'p');
  assert.strictEqual(s.board[sq('d5')].t, 'p');
});

test('Galick Gun pode salvar do xeque-mate', () => {
  // mate de corredor: com o tiro disponível a partida continua; sem ele, acaba
  const fen = '4r1k1/8/8/8/8/8/5PPP/6K1 b - -';
  assert.strictEqual(move(fromFen(fen, now), 'e8', 'e1').result, null);
  const s = fromFen(fen);
  s.galick.w = 0;
  assert.strictEqual(move(s, 'e8', 'e1').result.winner, 'b');
});

test('xeque-mate do pastor louco', () => {
  let s = C.newGame();
  s = move(s, 'f2', 'f3');
  s = move(s, 'e7', 'e5');
  s = move(s, 'g2', 'g4');
  s = move(s, 'd8', 'h4');
  assert.deepStrictEqual(s.result, { winner: 'b', reason: 'Xeque-mate' });
});

test('jogadas falsas são recusadas', () => {
  const s = C.newGame();
  for (const bad of [null, {}, { type: 'x' }, { type: 'move', from: '1', to: 2 },
    { type: 'move', from: sq('e7'), to: sq('e5') }, { type: 'galick', target: 99 }]) {
    assert(!C.apply(s, bad).ok);
  }
});

const at = (s, a, b, time) => C.apply(s, { type: 'move', from: sq(a), to: sq(b) }, time).state;
const revive = (s, time) => C.apply(s, { type: 'revive' }, time);
// 1.e4 d5 2.Dg4 Bxg4: a rainha branca morre no instante 1000
const queenDies = () => {
  let s = at(C.newGame(), 'e2', 'e4', 0);
  s = at(s, 'd7', 'd5', 0);
  s = at(s, 'd1', 'g4', 0);
  return at(s, 'c8', 'g4', 1000);
};

test('rainha revive dentro de 5 segundos, com aura, e gasta a vez', () => {
  const dead = queenDies();
  assert.deepStrictEqual(dead.revive, { color: 'w', until: 6000 });
  const s = revive(dead, 5000).state;
  assert.strictEqual(s.board[sq('d1')].t, 'q');
  assert.strictEqual(s.board[sq('d1')].revived, true);
  assert.strictEqual(s.revivesLeft.w, 0);
  assert.strictEqual(s.turn, 'b');
});

test('depois do tempo não revive mais', () => {
  const dead = queenDies();
  assert.match(revive(dead, 7000).error, /tempo/);
  assert.strictEqual(C.expire(dead, 6000), dead);
  assert.strictEqual(C.expire(dead, 7000).revive, null);
});

test('só quem perdeu a rainha revive, e uma vez só', () => {
  assert(!revive(C.newGame(), 0).ok);
  let s = revive(queenDies(), 2000).state;
  s = at(s, 'g4', 'd1', 3000); // o bispo mata a rainha de novo
  assert.strictEqual(s.board[sq('d1')].t, 'b');
  assert.strictEqual(s.revive, null);
});

test('Galick Gun matando a rainha também abre os 5 segundos', () => {
  const s = C.apply(C.newGame(now), { type: 'galick', target: sq('d7') }, 0).state;
  assert.strictEqual(s.revive.color, 'b');
  assert(revive(s, 1000).ok);
});

test('reviver bloqueia o mate; sem reviver a tempo, é mate', () => {
  const start = fromFen('4r1k1/8/8/8/8/8/5PPP/4Q1K1 b - -');
  start.galick = { w: 0, b: 0 };
  const s = at(start, 'e8', 'e1', 0);
  assert.strictEqual(s.result, null);
  assert.strictEqual(revive(s, 1000).state.board[sq('f1')].t, 'q');
  assert.deepStrictEqual(C.expire(s, 9000).result, { winner: 'b', reason: 'Xeque-mate' });
});

test('empate por falta de peças espera a chance de reviver', () => {
  const s = at(fromFen('4k3/8/8/8/8/8/3q4/4K3 w - -'), 'e1', 'd2', 0);
  assert.strictEqual(s.result, null);
  assert.match(C.expire(s, 9000).result.reason, /Empate/);
});

console.log(`\n${count} testes passaram`);
