/* Regras do Xadrez com Poderes.
 * O mesmo arquivo roda no servidor (Node) e no navegador.
 * O servidor é quem decide o que vale; o navegador usa só para mostrar as opções.
 *
 * Casas: 0..63, linha 0 = fileira 8 (lado das pretas).
 */
(function (root) {
  'use strict';

  const ROW = (i) => Math.floor(i / 8);
  const COL = (i) => i % 8;
  const AT = (r, c) => r * 8 + c;
  const INSIDE = (r, c) => r >= 0 && r < 8 && c >= 0 && c < 8;
  const OTHER = (color) => (color === 'w' ? 'b' : 'w');

  const DEFAULTS = {
    galickUses: 1,   // quantas vezes cada rei pode atirar na partida
    galickFrom: 5,   // liberado a partir de qual jogada do jogador
  };

  const BLAST_RADIUS = 2;           // 2 casas para cada lado = área 5x5
  const SHIELD_COOLDOWN = 27000;    // o Mugen volta 27 segundos depois de bloquear

  const REVIVE_WINDOW = 5000;       // tempo para reviver a rainha
  const REVIVE_GRACE = 700;         // folga para o atraso da internet

  const KNIGHT = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
  const DIAG = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  const ORTHO = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  const ALL = DIAG.concat(ORTHO);

  function cleanOptions(o) {
    o = o || {};
    const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
    return {
      galickUses: pick(o.galickUses, [1, 2, 3], DEFAULTS.galickUses),
      galickFrom: pick(o.galickFrom, [1, 3, 5, 10], DEFAULTS.galickFrom),
    };
  }

  function piece(t, c) {
    return { t, c, moved: false, shield: false, readyAt: 0 };
  }

  function newGame(options) {
    const opts = cleanOptions(options);
    const board = new Array(64).fill(null);
    const back = ['r', 'n', 'b', 'q', 'k', 'b', 'n', 'r'];
    for (let c = 0; c < 8; c++) {
      board[AT(0, c)] = piece(back[c], 'b');
      board[AT(1, c)] = piece('p', 'b');
      board[AT(6, c)] = piece('p', 'w');
      board[AT(7, c)] = piece(back[c], 'w');
    }
    const state = {
      board,
      turn: 'w',
      ep: null,
      galick: { w: opts.galickUses, b: opts.galickUses },
      revivesLeft: { w: 1, b: 1 },
      revive: null,   // { color, until } enquanto dá para reviver
      plies: 0,
      halfmove: 0,
      seen: {},
      result: null,
      options: opts,
      last: null,
    };
    state.seen[positionKey(state)] = 1;
    return state;
  }

  // Segundos que faltam para o peão poder usar o escudo de novo.
  function shieldWait(p, now) {
    return Math.max(0, Math.ceil(((p.readyAt || 0) - now) / 1000));
  }

  function breakShield(p, now) {
    p.shield = false;
    p.readyAt = now + SHIELD_COOLDOWN;
  }

  function positionKey(s, now) {
    let key = s.turn + (s.ep === null ? '-' : s.ep) + ':' + s.galick.w + s.galick.b + s.revivesLeft.w + s.revivesLeft.b + ':';
    for (const p of s.board) {
      if (!p) { key += '.'; continue; }
      key += p.c + p.t;
      if (p.shield) key += '+';
      if (p.revived) key += '^';
      if (p.t === 'p' && p.readyAt > now) key += '*';
      if ((p.t === 'k' || p.t === 'r') && p.moved) key += '!';
    }
    return key;
  }

  function copyBoard(board) {
    return board.map((p) => (p ? Object.assign({}, p) : null));
  }

  function kingSquare(board, color) {
    return board.findIndex((p) => p && p.t === 'k' && p.c === color);
  }

  function attacked(board, sq, by) {
    const r = ROW(sq), c = COL(sq);
    const is = (rr, cc, types) => {
      if (!INSIDE(rr, cc)) return false;
      const p = board[AT(rr, cc)];
      return !!p && p.c === by && types.includes(p.t);
    };
    const pr = by === 'w' ? r + 1 : r - 1;
    if (is(pr, c - 1, 'p') || is(pr, c + 1, 'p')) return true;
    if (KNIGHT.some(([dr, dc]) => is(r + dr, c + dc, 'n'))) return true;
    if (ALL.some(([dr, dc]) => is(r + dr, c + dc, 'k'))) return true;
    const ray = (dirs, types) => dirs.some(([dr, dc]) => {
      let rr = r + dr, cc = c + dc;
      while (INSIDE(rr, cc)) {
        const p = board[AT(rr, cc)];
        if (p) return p.c === by && types.includes(p.t);
        rr += dr; cc += dc;
      }
      return false;
    });
    return ray(DIAG, 'bq') || ray(ORTHO, 'rq');
  }

  function inCheck(board, color) {
    const k = kingSquare(board, color);
    return k >= 0 && attacked(board, k, OTHER(color));
  }

  // Movimentos sem olhar ainda se o próprio rei fica em xeque.
  function pseudoMoves(s, from) {
    const board = s.board;
    const p = board[from];
    if (!p) return [];
    const r = ROW(from), c = COL(from);
    const moves = [];
    const add = (to, extra) => moves.push(Object.assign({ from, to }, extra));
    const step = (dirs) => dirs.forEach(([dr, dc]) => {
      const rr = r + dr, cc = c + dc;
      if (!INSIDE(rr, cc)) return;
      const q = board[AT(rr, cc)];
      if (!q || q.c !== p.c) add(AT(rr, cc));
    });
    const slide = (dirs) => dirs.forEach(([dr, dc]) => {
      let rr = r + dr, cc = c + dc;
      while (INSIDE(rr, cc)) {
        const q = board[AT(rr, cc)];
        if (!q) add(AT(rr, cc));
        else { if (q.c !== p.c) add(AT(rr, cc)); break; }
        rr += dr; cc += dc;
      }
    });

    if (p.t === 'p') {
      const dir = p.c === 'w' ? -1 : 1;
      const start = p.c === 'w' ? 6 : 1;
      const rr = r + dir;
      if (INSIDE(rr, c) && !board[AT(rr, c)]) {
        add(AT(rr, c));
        if (r === start && !board[AT(r + 2 * dir, c)]) add(AT(r + 2 * dir, c), { double: true });
      }
      [-1, 1].forEach((dc) => {
        if (!INSIDE(rr, c + dc)) return;
        const to = AT(rr, c + dc);
        const q = board[to];
        if (q && q.c !== p.c) add(to);
        else if (!q && s.ep === to) add(to, { ep: true });
      });
    } else if (p.t === 'n') step(KNIGHT);
    else if (p.t === 'b') slide(DIAG);
    else if (p.t === 'r') slide(ORTHO);
    else if (p.t === 'q') slide(ALL);
    else {
      step(ALL);
      const home = p.c === 'w' ? 7 : 0;
      const enemy = OTHER(p.c);
      if (!p.moved && r === home && c === 4 && !attacked(board, from, enemy)) {
        const rookOk = (col) => {
          const q = board[AT(home, col)];
          return q && q.t === 'r' && q.c === p.c && !q.moved;
        };
        const empty = (cols) => cols.every((col) => !board[AT(home, col)]);
        const safe = (cols) => cols.every((col) => !attacked(board, AT(home, col), enemy));
        if (rookOk(7) && empty([5, 6]) && safe([5, 6])) add(AT(home, 6), { castle: 'short' });
        if (rookOk(0) && empty([1, 2, 3]) && safe([2, 3])) add(AT(home, 2), { castle: 'long' });
      }
    }
    return moves;
  }

  // Casa da peça que seria capturada por esse movimento (ou null).
  function victimSquare(s, move) {
    if (move.ep) return AT(ROW(move.from), COL(move.to));
    return s.board[move.to] ? move.to : null;
  }

  // Aplica o movimento num tabuleiro copiado e conta o que aconteceu.
  function playMove(s, move, promo, useShield, now = 0) {
    const board = copyBoard(s.board);
    const p = board[move.from];
    const event = { type: 'move', from: move.from, to: move.to, color: p.c };
    const vsq = victimSquare(s, move);
    const victim = vsq === null ? null : board[vsq];

    if (victim && victim.shield) {
      // Mugen: o golpe é bloqueado. Ninguém morre e quem atacou fica onde estava.
      breakShield(victim, now);
      return {
        board,
        event: { type: 'mugen', from: move.from, to: vsq, color: p.c },
        ep: null,
        reset: false,
      };
    }

    if (vsq !== null) { board[vsq] = null; event.captured = victim.t; }
    board[move.from] = null;
    board[move.to] = p;
    const wasPawn = p.t === 'p';
    p.moved = true;
    if (useShield) { p.shield = true; event.shield = true; }
    if (wasPawn && (ROW(move.to) === 0 || ROW(move.to) === 7)) {
      p.t = ['q', 'r', 'b', 'n'].includes(promo) ? promo : 'q';
      p.shield = false;
      event.promo = p.t;
    }
    if (move.castle) {
      const home = ROW(move.from);
      const [a, b] = move.castle === 'short' ? [7, 5] : [0, 3];
      const rook = board[AT(home, a)];
      board[AT(home, a)] = null;
      board[AT(home, b)] = rook;
      rook.moved = true;
    }
    return {
      board,
      event,
      ep: move.double ? (move.from + move.to) / 2 : null,
      reset: wasPawn || vsq !== null,
    };
  }

  function legalMoves(s, from) {
    const p = s.board[from];
    if (!p) return [];
    return pseudoMoves(s, from).filter((move) => {
      const vsq = victimSquare(s, move);
      const victim = vsq === null ? null : s.board[vsq];
      if (victim && victim.t === 'k') return false;
      return !inCheck(playMove(s, move).board, p.c);
    }).map((move) => {
      const vsq = victimSquare(s, move);
      move.counter = vsq !== null && s.board[vsq].shield;
      move.promotion = !move.counter && p.t === 'p' && (ROW(move.to) === 0 || ROW(move.to) === 7);
      return move;
    });
  }

  /* ---------- Galick Gun ---------- */

  // O centro nunca fica perto da borda, para a área ser sempre 5x5.
  function blastCenter(sq) {
    const clamp = (v) => Math.min(7 - BLAST_RADIUS, Math.max(BLAST_RADIUS, v));
    return AT(clamp(ROW(sq)), clamp(COL(sq)));
  }

  function blastSquares(sq) {
    const center = blastCenter(sq);
    const r = ROW(center), c = COL(center);
    const out = [];
    for (let i = 0; i < 64; i++) {
      const dr = Math.abs(ROW(i) - r), dc = Math.abs(COL(i) - c);
      if (dr <= BLAST_RADIUS && dc <= BLAST_RADIUS) out.push(i);
    }
    return out;
  }

  function moveNumber(s) {
    return Math.floor(s.plies / 2) + 1;
  }

  // null se o rei pode atirar agora; senão, o motivo.
  function galickBlocked(s, color) {
    if (s.galick[color] <= 0) return 'Galick Gun já usado';
    if (moveNumber(s) < s.options.galickFrom) return 'Carregando: libera na jogada ' + s.options.galickFrom;
    return null;
  }

  function playGalick(s, sq, now = 0) {
    const board = copyBoard(s.board);
    const color = s.turn;
    const squares = blastSquares(sq);
    const destroyed = [], blocked = [];
    for (const i of squares) {
      const p = board[i];
      if (!p || p.c === color || p.t === 'k') continue; // aliados e o rei não sofrem dano
      if (p.shield) { breakShield(p, now); blocked.push(i); }
      else { board[i] = null; destroyed.push(i); }
    }
    return {
      board,
      event: {
        type: 'galick', color, from: kingSquare(board, color), to: blastCenter(sq),
        squares, destroyed, blocked,
      },
      ep: null,
      reset: destroyed.length > 0,
    };
  }

  // Por que não dá para atirar nesse alvo (ou null se dá).
  function galickError(s, sq) {
    const reason = galickBlocked(s, s.turn);
    if (reason) return reason;
    const hasTarget = blastSquares(sq).some((i) => {
      const p = s.board[i];
      return p && p.c !== s.turn && p.t !== 'k';
    });
    if (!hasTarget) return 'Mire onde tenha uma peça inimiga (o rei é imune)';
    if (inCheck(playGalick(s, sq).board, s.turn)) return 'Esse tiro não tira seu rei do xeque';
    return null;
  }

  /* ---------- Reviver a rainha ---------- */

  // Casa onde a rainha volta: a inicial dela; se não der, a mais próxima
  // nas duas primeiras fileiras. Se o rei estiver em xeque, tem que bloquear.
  function reviveSquare(s) {
    const color = s.turn;
    const home = color === 'w' ? 7 : 0;
    const second = color === 'w' ? 6 : 1;
    for (const r of [home, second]) {
      for (const c of [3, 2, 4, 1, 5, 0, 6, 7]) {
        const i = AT(r, c);
        if (!s.board[i] && !inCheck(playRevive(s, i).board, color)) return i;
      }
    }
    return null;
  }

  function playRevive(s, sq) {
    const board = copyBoard(s.board);
    board[sq] = Object.assign(piece('q', s.turn), { moved: true, revived: true });
    return { board, event: { type: 'revive', color: s.turn, to: sq }, ep: null, reset: false };
  }

  function reviveError(s, now) {
    if (!s.revive || s.revive.color !== s.turn) return 'Não há rainha para reviver agora';
    if (now > s.revive.until + REVIVE_GRACE) return 'O tempo de reviver acabou';
    if (reviveSquare(s) === null) return 'Não há casa livre para a rainha voltar';
    return null;
  }

  /* ---------- Turno ---------- */

  function hasAnyAction(s, now) {
    if (!reviveError(s, now)) return true;
    for (let i = 0; i < 64; i++) {
      const p = s.board[i];
      if (p && p.c === s.turn && legalMoves(s, i).length) return true;
    }
    for (let r = BLAST_RADIUS; r <= 7 - BLAST_RADIUS; r++) {
      for (let c = BLAST_RADIUS; c <= 7 - BLAST_RADIUS; c++) {
        if (!galickError(s, AT(r, c))) return true;
      }
    }
    return false;
  }

  function deadPosition(board) {
    const rest = board.filter((p) => p && p.t !== 'k');
    return rest.length === 0 || (rest.length === 1 && (rest[0].t === 'b' || rest[0].t === 'n'));
  }

  // A partida acabou? Devolve o resultado ou null.
  function outcome(s, now) {
    if (!hasAnyAction(s, now)) {
      return inCheck(s.board, s.turn)
        ? { winner: OTHER(s.turn), reason: 'Xeque-mate' }
        : { winner: null, reason: 'Empate por afogamento' };
    }
    if (s.revive) return null; // a rainha ainda pode voltar
    if (deadPosition(s.board)) return { winner: null, reason: 'Empate: não há peças para dar mate' };
    if (s.seen[positionKey(s, now)] >= 3) return { winner: null, reason: 'Empate por repetição' };
    if (s.halfmove >= 100) return { winner: null, reason: 'Empate pela regra dos 50 lances' };
    return null;
  }

  // Chamado pelo servidor quando os 5 segundos passam sem ninguém reviver.
  function expire(s, now = Date.now()) {
    if (!s.revive || s.result || now <= s.revive.until + REVIVE_GRACE) return s;
    const next = Object.assign({}, s, { revive: null });
    next.result = outcome(next, now);
    if (next.result) next.last = null;
    return next;
  }

  /* action: {type:'move', from, to, promo?, shield?}, {type:'galick', target} ou {type:'revive'} */
  function apply(s, action, now = Date.now()) {
    const fail = (error) => ({ ok: false, error });
    if (s.result) return fail('A partida já acabou');
    if (!action || typeof action !== 'object') return fail('Jogada inválida');
    const square = (v) => Number.isInteger(v) && v >= 0 && v < 64;
    let played;

    if (action.type === 'move') {
      if (!square(action.from) || !square(action.to)) return fail('Casa inválida');
      const p = s.board[action.from];
      if (!p || p.c !== s.turn) return fail('Essa peça não é sua');
      const move = legalMoves(s, action.from).find((m) => m.to === action.to);
      if (!move) return fail('Movimento não permitido');
      if (action.shield) {
        if (p.t !== 'p') return fail('Só o peão tem escudo');
        if (p.shield) return fail('O escudo já está ativo');
        if (shieldWait(p, now)) return fail('O escudo volta em ' + shieldWait(p, now) + 's');
        if (move.counter || move.promotion) return fail('Não dá para usar o escudo nesse lance');
      }
      played = playMove(s, move, action.promo, !!action.shield, now);
    } else if (action.type === 'galick') {
      if (!square(action.target)) return fail('Alvo inválido');
      const error = galickError(s, action.target);
      if (error) return fail(error);
      played = playGalick(s, action.target, now);
    } else if (action.type === 'revive') {
      const error = reviveError(s, now);
      if (error) return fail(error);
      played = playRevive(s, reviveSquare(s));
    } else {
      return fail('Jogada inválida');
    }

    const next = {
      board: played.board,
      turn: OTHER(s.turn),
      ep: played.ep,
      galick: Object.assign({}, s.galick),
      revivesLeft: Object.assign({}, s.revivesLeft),
      revive: null,
      plies: s.plies + 1,
      halfmove: played.reset ? 0 : s.halfmove + 1,
      seen: Object.assign({}, s.seen),
      result: null,
      options: s.options,
      last: played.event,
    };
    if (action.type === 'galick') next.galick[s.turn] -= 1;
    if (action.type === 'revive') next.revivesLeft[s.turn] -= 1;

    const key = positionKey(next, now);
    next.seen[key] = (next.seen[key] || 0) + 1;

    // a rainha do adversário morreu neste lance?
    const queens = (board) => board.filter((p) => p && p.t === 'q' && p.c === next.turn).length;
    if (queens(played.board) < queens(s.board) && next.revivesLeft[next.turn] > 0) {
      next.revive = { color: next.turn, until: now + REVIVE_WINDOW };
    }

    next.result = outcome(next, now);
    return { ok: true, state: next };
  }

  const api = {
    newGame, apply, legalMoves, inCheck, kingSquare, blastSquares, blastCenter,
    galickBlocked, galickError, reviveError, expire, REVIVE_WINDOW, REVIVE_GRACE, shieldWait, SHIELD_COOLDOWN, moveNumber, cleanOptions, DEFAULTS,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Chess = api;
})(this);
