(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);

  let session = null;   // { code, token }
  let source = null;    // conexão que recebe as atualizações
  let room = null;      // último estado enviado pelo servidor
  let selected = null;  // casa da peça escolhida
  let mode = 'move';    // 'move' | 'shield' | 'aim'
  let aim = null;       // alvo do Galick Gun
  let promo = null;     // movimento esperando escolha da promoção
  let sending = false;
  let clockSkew = 0;    // diferença entre o relógio do servidor e o do aparelho

  /* ---------- peças (desenho próprio) ---------- */
  const SHAPES = {
    p: '<circle cx="50" cy="33" r="14"/><path d="M38 48h24l-4 6c2 12 7 18 13 24H29c6-6 11-12 13-24z"/>',
    r: '<path d="M27 20h11v9h7v-9h10v9h7v-9h11v22l-8 6 3 30H32l3-30-8-6z"/>',
    n: '<path d="M32 78c0-18 8-24 16-31-8 4-15 10-22 6-5-3-3-9 1-12 8-7 11-14 18-19l-1-11 11 9c16 4 23 18 21 34-1 10-3 16-4 24z"/><circle class="dot" cx="47" cy="30" r="3"/>',
    b: '<circle cx="50" cy="17" r="6"/><path d="M50 24c13 9 19 18 17 28-1 6-5 9-8 11l5 15H36l5-15c-3-2-7-5-8-11-2-10 4-19 17-28z"/><path class="cut" d="M58 35L46 50"/>',
    q: '<path d="M22 30l14 20 4-28 10 27 10-27 4 28 14-20-9 48H31z"/><circle cx="22" cy="27" r="6"/><circle cx="40" cy="18" r="6"/><circle cx="60" cy="18" r="6"/><circle cx="78" cy="27" r="6"/>',
    k: '<path d="M45 8h10v8h8v10h-8v10H45V26h-8V16h8z"/><path d="M50 38c8-8 28-6 26 10-1 9-10 14-10 20l3 10H31l3-10c0-6-9-11-10-20-2-16 18-18 26-10z"/>',
  };
  const BASE = '<path d="M24 80h52l4 12H20z"/>';
  const pieceSvg = (p) => {
    const fill = p.c === 'w' ? '#fffaf0' : '#1b1626';
    const stroke = p.c === 'w' ? '#2a2140' : '#e8e2ff';
    return `<svg class="piece" viewBox="0 0 100 100" style="--ink:${stroke}" fill="${fill}" stroke="${stroke}" stroke-width="3.5" stroke-linejoin="round">${SHAPES[p.t]}${BASE}</svg>`;
  };
  const style = document.createElement('style');
  style.textContent = '.piece .dot{fill:var(--ink);stroke:none}.piece .cut{fill:none;stroke:var(--ink)}';
  document.head.appendChild(style);

  const NAMES = { p: 'peão', r: 'torre', n: 'cavalo', b: 'bispo', q: 'rainha', k: 'rei' };
  const COLORS = { w: 'Brancas', b: 'Pretas' };
  const serverNow = () => Date.now() + clockSkew;
  const reviveOpen = () => !!(room.state.revive && !room.state.result && serverNow() < room.state.revive.until);
  const timer = (at) => `<span class="count" data-at="${at}">${Math.ceil((at - serverNow()) / 1000)}s</span>`;
  const countdown = (p) => `<span class="count" data-at="${p.readyAt}">${Chess.shieldWait(p, serverNow())}s</span>`;
  const squareName = (i) => 'abcdefgh'[i % 8] + (8 - Math.floor(i / 8));

  /* ---------- rede ---------- */
  function toast(text) {
    const el = $('toast');
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { el.hidden = true; }, 3000);
  }

  async function post(url, body) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) { toast(data.error || 'Deu erro'); return null; }
      return data;
    } catch (e) {
      toast('Sem conexão com o servidor. Tente de novo.');
      return null;
    }
  }

  const saved = (store, code) => { try { return store.getItem('xadrez-' + code); } catch (e) { return null; } };
  function remember(code, token) {
    for (const store of ['sessionStorage', 'localStorage']) {
      try { window[store].setItem('xadrez-' + code, token); } catch (e) { /* sem armazenamento */ }
    }
  }
  const stored = (name, code) => { try { return saved(window[name], code); } catch (e) { return null; } };

  function connect(code, token) {
    session = { code, token };
    remember(code, token);
    history.replaceState(null, '', '?sala=' + code);
    $('home').hidden = true;
    $('game').hidden = false;
    $('status').textContent = 'Conectando…';
    if (source) source.close();
    source = new EventSource(`/api/events?code=${code}&token=${token}`);
    source.onmessage = (e) => receive(JSON.parse(e.data));
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) {
        leave();
        toast('Essa sala não existe mais. Crie uma nova.');
      } else {
        $('status').textContent = 'Reconectando…';
      }
    };
  }

  function leave() {
    if (source) source.close();
    source = null; session = null; room = null;
    clearSelection();
    history.replaceState(null, '', location.pathname);
    $('game').hidden = true;
    $('home').hidden = false;
  }

  async function create() {
    const options = {
      galickUses: Number($('opt-uses').value),
      galickFrom: Number($('opt-from').value),
    };
    const data = await post('/api/create', { options });
    if (data) connect(data.code, data.token);
  }

  async function join(code) {
    code = code.toUpperCase().trim();
    if (code.length !== 5) return toast('O código tem 5 letras ou números');
    // mesma aba: volta para o seu lugar
    const own = stored('sessionStorage', code);
    if (own) return connect(code, own);
    const older = stored('localStorage', code);
    try {
      const res = await fetch('/api/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const data = await res.json();
      if (res.ok) return connect(data.code, data.token);
      // sala cheia, mas este aparelho já jogava nela
      if (res.status === 409 && older) return connect(code, older);
      toast(data.error);
    } catch (e) {
      toast('Sem conexão com o servidor. Tente de novo.');
    }
  }

  async function act(action) {
    if (sending) return;
    sending = true;
    await post('/api/action', Object.assign({ action, version: room.version }, session));
    sending = false;
    clearSelection();
    render();
  }

  function receive(data) {
    const changed = !room || room.version !== data.version;
    const first = !room;
    room = data;
    clockSkew = data.now - Date.now();
    if (changed) clearSelection();
    render();
    if (changed && !first && data.state.last) animate(data.state.last);
  }

  /* ---------- escolha e jogadas ---------- */
  function clearSelection() { selected = null; mode = 'move'; aim = null; promo = null; }

  const myTurn = () => room && room.joined && !room.state.result && room.state.turn === room.you;

  function abilityOf(i) {
    const p = room.state.board[i];
    if (!p || p.c !== room.you) return null;
    if (p.t === 'k') {
      return { name: 'Galick Gun', icon: '⚡', css: 'galick', mode: 'aim', why: Chess.galickBlocked(room.state, p.c) };
    }
    if (p.t === 'p') {
      let why = null;
      if (p.shield) why = 'Escudo já está ativo';
      else if (Chess.shieldWait(p, serverNow())) why = 'O escudo deste peão está recarregando';
      else if (!Chess.legalMoves(room.state, i).some((m) => !m.counter && !m.promotion)) why = 'Esse peão não tem como andar agora';
      return { name: 'Escudo Mugen', icon: '🛡', css: 'shield', mode: 'shield', why };
    }
    return null;
  }

  function toggleAbility() {
    const ability = abilityOf(selected);
    if (ability.why) return toast(ability.why);
    mode = mode === ability.mode ? 'move' : ability.mode;
    aim = null;
    render();
  }

  function targets() {
    if (selected === null || mode === 'aim') return [];
    const moves = Chess.legalMoves(room.state, selected);
    return mode === 'shield' ? moves.filter((m) => !m.counter && !m.promotion) : moves;
  }

  function tap(i, onBadge) {
    if (!myTurn() || sending) return;
    if (onBadge) return toggleAbility();
    if (mode === 'aim') { aim = Chess.blastCenter(i); return render(); }
    const move = selected !== null && targets().find((m) => m.to === i);
    if (move) {
      if (move.promotion) { promo = move; return render(); }
      return act({ type: 'move', from: move.from, to: move.to, shield: mode === 'shield' });
    }
    const p = room.state.board[i];
    const again = selected === i;
    clearSelection();
    if (p && p.c === room.you && !again) selected = i;
    render();
  }

  /* ---------- desenho da tela ---------- */
  const flipped = () => room && room.you === 'b';
  const view = (i) => (flipped() ? 63 - i : i);

  const cells = [];
  for (let v = 0; v < 64; v++) {
    const el = document.createElement('button');
    el.type = 'button';
    el.addEventListener('click', (e) => tap(view(v), !!e.target.closest('.badge')));
    el.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'mouse' && mode === 'aim' && myTurn()) paintBlast(Chess.blastCenter(view(v)));
    });
    cells.push(el);
    $('board').appendChild(el);
  }
  $('board').addEventListener('pointerleave', () => { if (mode === 'aim') paintBlast(aim); });

  function paintBlast(center) {
    const area = center === null ? [] : Chess.blastSquares(center);
    cells.forEach((el, v) => {
      el.classList.toggle('blast', area.includes(view(v)));
      el.classList.toggle('aim', view(v) === center);
    });
  }

  function render() {
    if (!room) return;
    const s = room.state;
    const moves = targets();
    const checked = Chess.inCheck(s.board, s.turn) ? Chess.kingSquare(s.board, s.turn) : null;
    const last = s.last ? [s.last.from, s.last.to] : [];

    cells.forEach((el, v) => {
      const i = view(v);
      const p = s.board[i];
      const move = moves.find((m) => m.to === i);
      const dark = (Math.floor(v / 8) + v) % 2 === 1;
      el.className = 'sq' + (dark ? ' dark' : '')
        + (last.includes(i) ? ' last' : '')
        + (selected === i ? ' sel' : '')
        + (checked === i ? ' check' : '')
        + (move ? ' move' : '')
        + (move && (p || move.ep) ? ' take' : '')
        + (move && move.counter ? ' counter' : '');
      let html = '';
      if (v % 8 === 0) html += `<span class="coord rank">${squareName(i)[1]}</span>`;
      if (v >= 56) html += `<span class="coord file">${squareName(i)[0]}</span>`;
      if (p) {
        if (p.t === 'k') html += '<span class="aura"></span>';
        if (p.revived) html += '<span class="aura white"></span>';
        html += pieceSvg(p);
        if (p.shield) html += '<span class="barrier"></span>';
        else if (Chess.shieldWait(p, serverNow())) html += countdown(p);
      }
      const ability = selected === i && abilityOf(i);
      if (ability) html += `<span class="badge ${ability.css}${ability.why ? ' off' : ''}" title="${ability.name}">${ability.icon}</span>`;
      el.innerHTML = html;
      el.setAttribute('aria-label', squareName(i) + (p ? ` ${NAMES[p.t]} ${p.c === 'w' ? 'branco' : 'preto'}` : '') + (p && p.shield ? ' com escudo' : ''));
    });
    paintBlast(mode === 'aim' ? aim : null);
    renderStatus(checked);
    renderPlayers();
    renderActions(moves);
    renderPanels();
  }

  function renderStatus(checked) {
    const s = room.state;
    const el = $('status');
    el.classList.toggle('check', checked !== null && !s.result);
    if (!room.joined) el.textContent = 'Esperando o adversário entrar…';
    else if (s.result) el.textContent = s.result.reason;
    else if (reviveOpen()) {
      el.innerHTML = (s.revive.color === room.you ? 'Sua rainha caiu! Reviva em ' : 'O adversário pode reviver a rainha: ') + timer(s.revive.until);
    } else {
      const turn = s.turn === room.you ? 'Sua vez' : 'Vez do adversário';
      el.textContent = checked !== null ? `${turn} — XEQUE!` : turn;
    }
  }

  function renderPlayers() {
    const s = room.state;
    const info = (color) => {
      const why = Chess.galickBlocked(s, color);
      const galick = s.galick[color] <= 0 ? 'Galick usado'
        : why ? `Galick na jogada ${s.options.galickFrom}` : `⚡ Galick pronto ×${s.galick[color]}`;
      const who = color === room.you ? 'Você' : !room.joined ? 'Adversário' : room.opponentOnline ? 'Adversário' : 'Adversário (desconectado)';
      const queen = s.revivesLeft[color] > 0 ? '👑 reviver ×1' : '👑 usado';
      return `<span><b>${who}</b> · ${COLORS[color]}</span><span>${galick} · ${queen}</span>`;
    };
    $('bottom-player').innerHTML = info(room.you);
    $('top-player').innerHTML = info(room.you === 'w' ? 'b' : 'w');
  }

  function button(label, css, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    if (css) b.className = css;
    b.addEventListener('click', onClick);
    return b;
  }

  function renderActions(moves) {
    const box = $('actions');
    box.innerHTML = '';
    if (!myTurn()) return;
    if (reviveOpen() && !Chess.reviveError(room.state, serverNow())) {
      const revive = button('', 'revive', () => act({ type: 'revive' }));
      revive.innerHTML = '👑 REVIVER RAINHA ' + timer(room.state.revive.until);
      box.append(revive);
    }
    const row = document.createElement('div');
    row.className = 'row';
    const hint = document.createElement('small');
    box.append(row, hint);

    if (promo) {
      for (const [t, label] of [['q', 'Rainha'], ['r', 'Torre'], ['b', 'Bispo'], ['n', 'Cavalo']]) {
        row.append(button(label, '', () => act({ type: 'move', from: promo.from, to: promo.to, promo: t })));
      }
      hint.textContent = 'Escolha a promoção do peão';
      return;
    }
    if (selected === null) {
      hint.textContent = 'Toque numa peça sua';
      return;
    }
    const ability = abilityOf(selected);
    if (!ability && room.state.board[selected].t === 'q') {
      hint.textContent = room.state.revivesLeft[room.you] > 0
        ? 'Poder Reviver: o botão aparece por 5s se a rainha morrer'
        : 'O poder Reviver já foi usado';
      return;
    }
    if (!ability) {
      hint.textContent = moves.length ? 'Toque numa casa marcada' : 'Essa peça não pode se mover agora';
      return;
    }
    row.append(button('Mover', mode === 'move' ? 'on' : '', () => { mode = 'move'; aim = null; render(); }));
    const power = button(`${ability.icon} ${ability.name}`, ability.css + (mode === ability.mode ? ' on' : ''), () => {
      if (mode !== ability.mode) toggleAbility();
    });
    power.disabled = !!ability.why;
    const picked = room.state.board[selected];
    if (ability.mode === 'shield' && !picked.shield && Chess.shieldWait(picked, serverNow())) {
      power.innerHTML = '🛡 Volta em ' + countdown(picked);
    }
    row.append(power);

    if (mode === 'aim') {
      const error = aim === null ? null : Chess.galickError(room.state, aim);
      if (aim !== null) {
        const fire = button('DISPARAR!', 'galick', () => act({ type: 'galick', target: aim }));
        fire.disabled = !!error;
        row.append(fire);
      }
      hint.textContent = aim === null ? 'Toque no tabuleiro para mirar' : error || 'Alvo travado';
    } else if (mode === 'shield') {
      hint.textContent = 'Agora ande com o peão: o escudo liga junto';
    } else {
      hint.textContent = ability.why || (moves.length ? 'Toque numa casa marcada ou use o poder' : 'Essa peça não pode se mover agora');
    }
  }

  function renderPanels() {
    const s = room.state;
    $('invite').hidden = room.joined;
    $('link').value = `${location.origin}${location.pathname}?sala=${room.code}`;
    $('room-code').textContent = room.code;
    $('resign').hidden = !room.joined || !!s.result;
    $('end').hidden = !s.result;
    if (s.result) {
      $('end-title').textContent = !s.result.winner ? 'Empate' : s.result.winner === room.you ? 'Você venceu!' : 'Você perdeu';
      $('end-reason').textContent = s.result.reason + (room.rematch.opponent ? '. O adversário quer revanche.' : '');
      $('rematch').disabled = room.rematch.you;
      $('rematch').textContent = room.rematch.you ? 'Esperando o adversário…' : 'Tabuleiro novo (revanche)';
    }
  }

  // atualiza a contagem sem redesenhar o tabuleiro todo
  setInterval(() => {
    let finished = false;
    document.querySelectorAll('.count').forEach((el) => {
      const left = Math.ceil((Number(el.dataset.at) - serverNow()) / 1000);
      if (left > 0) el.textContent = left + 's';
      else finished = true;
    });
    if (finished) render();
  }, 250);

  /* ---------- efeitos ---------- */
  function center(i) {
    const v = view(i);
    return [(v % 8) * 100 + 50, Math.floor(v / 8) * 100 + 50];
  }

  function draw(tag, attrs, frames, timing) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    $('fx').appendChild(el);
    el.style.transformBox = 'fill-box';
    el.style.transformOrigin = 'center';
    const anim = el.animate(frames, Object.assign({ fill: 'both', easing: 'ease-out' }, timing));
    anim.onfinish = () => el.remove();
    return el;
  }

  function shout(text, color) {
    const el = draw('text', {
      x: 400, y: 420, 'text-anchor': 'middle', 'font-size': 82, 'font-weight': 900, 'font-style': 'italic',
      fill: '#fff', stroke: color, 'stroke-width': 14, 'paint-order': 'stroke',
    }, [
      { opacity: 0, transform: 'scale(0.4)' },
      { opacity: 1, transform: 'scale(1.1)', offset: 0.2 },
      { opacity: 1, transform: 'scale(1)', offset: 0.75 },
      { opacity: 0, transform: 'scale(1.05)' },
    ], { duration: 1500 });
    el.textContent = text;
  }

  function burst(i, color, delay) {
    const [x, y] = center(i);
    draw('circle', { cx: x, cy: y, r: 60, fill: color }, [
      { opacity: 0, transform: 'scale(0.1)' },
      { opacity: 0.95, transform: 'scale(1)', offset: 0.3 },
      { opacity: 0, transform: 'scale(1.6)' },
    ], { duration: 650, delay });
  }

  function animate(event) {
    $('fx').innerHTML = '';
    if (event.type === 'galick') {
      const [x1, y1] = center(event.from);
      const [x2, y2] = center(event.to);
      for (const [color, width] of [['#7a1fd6', 90], ['#c04bff', 56], ['#f6e6ff', 22]]) {
        const length = Math.hypot(x2 - x1, y2 - y1);
        draw('line', { x1, y1, x2, y2, stroke: color, 'stroke-width': width, 'stroke-linecap': 'round', 'stroke-dasharray': length }, [
          { strokeDashoffset: length, opacity: 1 },
          { strokeDashoffset: 0, opacity: 1, offset: 0.35 },
          { strokeDashoffset: 0, opacity: 1, offset: 0.7 },
          { strokeDashoffset: 0, opacity: 0 },
        ], { duration: 1100 });
      }
      draw('circle', { cx: x2, cy: y2, r: 250, fill: '#a54bff' }, [
        { opacity: 0, transform: 'scale(0.1)' },
        { opacity: 0.6, transform: 'scale(1)', offset: 0.4 },
        { opacity: 0, transform: 'scale(1.2)' },
      ], { duration: 800, delay: 350 });
      event.destroyed.forEach((i) => burst(i, '#d58cff', 380));
      event.blocked.forEach((i) => burst(i, '#7fdcff', 380));
      shout('GALICK GUN!', '#7a1fd6');
    } else if (event.type === 'revive') {
      const [x, y] = center(event.to);
      draw('rect', { x: x - 45, y: y - 420, width: 90, height: 470, rx: 45, fill: '#fff' }, [
        { opacity: 0, transform: 'scaleX(0.1)' },
        { opacity: 0.9, transform: 'scaleX(1)', offset: 0.3 },
        { opacity: 0, transform: 'scaleX(0.2)' },
      ], { duration: 1100 });
      for (let n = 0; n < 3; n++) {
        draw('circle', { cx: x, cy: y, r: 80, fill: 'none', stroke: '#fff', 'stroke-width': 10 }, [
          { opacity: 0, transform: 'scale(0.2)' },
          { opacity: 1, transform: 'scale(1)', offset: 0.4 },
          { opacity: 0, transform: 'scale(2)' },
        ], { duration: 900, delay: n * 150 });
      }
      shout('REVIVEU!', '#6b6490');
    } else if (event.type === 'mugen') {
      const [x, y] = center(event.to);
      for (let n = 0; n < 4; n++) {
        draw('circle', { cx: x, cy: y, r: 90, fill: 'none', stroke: n % 2 ? '#ffffff' : '#49c6ff', 'stroke-width': 9 }, [
          { opacity: 0, transform: 'scale(0.2)' },
          { opacity: 1, transform: 'scale(1)', offset: 0.4 },
          { opacity: 0, transform: 'scale(2.2)' },
        ], { duration: 900, delay: n * 130 });
      }
      shout('MUGEN!', '#1467a8');
    }
  }

  // o plano grátis do Render dorme sem tráfego; isto mantém a partida aberta
  setInterval(() => { if (session) post('/api/alive', session); }, 4 * 60 * 1000);

  /* ---------- botões ---------- */
  $('create').addEventListener('click', create);
  $('join').addEventListener('click', () => join($('code').value));
  $('code').addEventListener('keydown', (e) => { if (e.key === 'Enter') join($('code').value); });
  $('leave').addEventListener('click', leave);
  $('resign').addEventListener('click', () => {
    if (confirm('Desistir da partida?')) post('/api/resign', session);
  });
  $('rematch').addEventListener('click', () => post('/api/rematch', session));
  $('copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('link').value);
      toast('Link copiado');
    } catch (e) {
      $('link').select();
      toast('Selecione e copie o link');
    }
  });

  const invited = new URLSearchParams(location.search).get('sala');
  if (invited) { $('code').value = invited.toUpperCase(); join(invited); }
})();
