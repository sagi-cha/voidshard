import { PLATES, CARD_BY_ID, FIELDS } from './shared/cards.js';
import { newGame, applyAction, canPlay, publicView, clone, uid } from './shared/engine.js';

const $ = (s) => document.querySelector(s);
const TURN_SECONDS = 45;
const DISCONNECT_GRACE_MS = 15000;

const ART_FOR_CARD = {
  'meteor-seed': 'artMeteorAction',
  'aegis-plate': 'artAegisAction',
  'lying-fang': 'artFangAction',
  'your-move': 'artChoiceAction',
  'boomerang': 'artBlade',
  'rematch': 'artBlade',
  'ember-field': 'artSeed',
};

const state = {
  mode: null, // 'host' | 'guest' | 'hotseat'
  me: 'A',
  names: { A: 'Duellist', B: 'Duellist' },
  plates: { A: 'cinder', B: 'void' },
  pickedPlate: 'cinder',
  game: null,
  peer: null,
  conn: null,
  roomCode: null,
  selectedUid: null,
  hoverUid: null,
  turnDeadline: null,
  timerId: null,
  disconnectTimer: null,
  rematch: { A: false, B: false },
  viewingAs: 'A',
  hotseatPass: false,
};

function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function otherOf(p) { return p === 'A' ? 'B' : 'A'; }
function roman(n) {
  const map = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let out = '';
  for (const [v, s] of map) while (n >= v) { out += s; n -= v; }
  return out;
}
function cardDef(id) { return CARD_BY_ID[id]; }
function artFor(def) {
  if (!def) return 'artBack';
  if (ART_FOR_CARD[def.id]) return ART_FOR_CARD[def.id];
  if (def.type === 'defense') return 'artAegisAction';
  if (def.type === 'special') return 'artChoiceAction';
  if (def.trap) return 'artBack';
  return 'artMeteorAction';
}
function bigValue(def) {
  const dmg = (def.effects || []).filter(e => e.k === 'damage').reduce((s, e) => s + e.n * (e.times || 1), 0);
  const blk = (def.effects || []).filter(e => e.k === 'block').reduce((s, e) => s + e.n, 0);
  if (def.type === 'attack') return { v: String(dmg || def.cost), l: 'DMG' };
  if (def.type === 'defense') return { v: String(blk || def.cost), l: 'BLOCK' };
  return { v: '?', l: 'VOID' };
}

// ---------- lobby ----------
function renderPlatePick() {
  const el = $('#platePick');
  el.innerHTML = Object.values(PLATES).map(p => `
    <button type="button" class="plateOption ${state.pickedPlate === p.id ? 'sel' : ''}" data-plate="${p.id}" role="radio" aria-checked="${state.pickedPlate === p.id}">
      <span class="plateDot" style="background:${p.accent}"></span>
      <span class="plateName">${esc(p.name)}</span>
      <span class="plateTag">${esc(p.tagline)}</span>
    </button>`).join('');
  el.querySelectorAll('[data-plate]').forEach(b => b.addEventListener('click', () => {
    state.pickedPlate = b.dataset.plate;
    renderPlatePick();
  }));
}

function nameFrom(id, fallback) {
  const v = $(id).value.trim();
  return v || fallback;
}
function makeRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 5; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}
function peerIdFor(code) { return 'voidshard-' + code.toLowerCase() + '-v1'; }

async function loadPeerGlobal() {
  if (window.Peer) return true;
  for (let i = 0; i < 40 && !window.Peer; i++) await new Promise(r => setTimeout(r, 100));
  return !!window.Peer;
}

// ---------- transport ----------
function wireConn(conn) {
  conn.on('open', () => {
    onConnected();
    if (state.mode === 'host') {
      send({ t: 'welcome', you: 'B', names: state.names, plates: state.plates });
    }
  });
  conn.on('data', (msg) => { try { onMessage(msg); } catch (e) { console.error(e); } });
  conn.on('close', onDisconnected);
  conn.on('error', (err) => { console.warn('conn error', err); onDisconnected(); });
  conn.on('iceStateChanged', (s) => { if (s === 'disconnected' || s === 'closed') onDisconnected(); });
}
function send(msg) {
  if (state.mode === 'hotseat') return;
  try {
    if (state.conn && state.conn.open) state.conn.send(msg);
    else if (state.peer) { /* host broadcast happens via conn only */ }
  } catch (e) { console.warn(e); }
}
function broadcast(viewA, viewB) {
  // host -> guest: guest view. Host keeps full state locally.
  if (state.conn && state.conn.open) state.conn.send({ t: 'state', view: viewB, turnEndsAt: state.turnDeadline });
}

function hostSendViews() {
  const g = state.game;
  if (!g) return;
  const viewA = publicView(g, 'A');
  const viewB = publicView(g, 'B');
  state.gameView = viewA; // host renders as A
  render();
  broadcast(viewA, viewB);
  resetTurnTimer(true);
}

function applyLocal(action) {
  if (state.mode === 'host' || state.mode === 'hotseat') {
    const r = applyAction(state.game, action);
    if (!r.result.ok) { flashActionError(r.result.reason); render(); return; }
    state.game = r.state;
    state.selectedUid = null;
    hostSendViews();
    if (state.game.phase === 'ended') stopTimer();
  } else if (state.mode === 'guest') {
    send({ t: 'action', action });
  }
}

function onMessage(msg) {
  if (!msg || !msg.t) return;
  if (msg.t === 'welcome') {
    state.me = msg.you;
    state.viewingAs = msg.you;
    state.names = msg.names;
    state.plates = msg.plates;
    hideLobby();
    $('#guestName').value = state.names.B;
  }
  if (msg.t === 'state') {
    state.gameView = msg.view;
    state.game = msg.view; // guest renders from view; keep a copy for checks
    state.turnDeadline = msg.turnEndsAt;
    clearTimeout(state.disconnectTimer); state.disconnectTimer = null;
    render();
    if (msg.view.phase === 'ended') stopTimer();
  }
  if (msg.t === 'action') {
    if (state.mode !== 'host') return;
    const act = msg.action;
    if (act.player !== 'B') return;
    const r = applyAction(state.game, act);
    if (!r.result.ok) {
      send({ t: 'error', reason: r.result.reason });
      return;
    }
    state.game = r.state;
    state.selectedUid = null;
    hostSendViews();
    if (state.game.phase === 'ended') stopTimer();
  }
  if (msg.t === 'error') flashActionError(msg.reason);
  if (msg.t === 'rematch') {
    state.rematch[msg.from] = true;
    maybeStartRematch();
  }
  if (msg.t === 'leave') {
    handleOpponentLeft();
  }
  if (msg.t === 'ping') send({ t: 'pong' });
  if (msg.t === 'pong') { /* liveness */ }
}

function onConnected() {
  clearTimeout(state.disconnectTimer); state.disconnectTimer = null;
  if (state.mode === 'host') {
    $('#hostStatus').textContent = 'Opponent connected. Starting…';
    startGame();
  } else if (state.mode === 'guest') {
    $('#joinStatus').textContent = 'Connected. Waiting for the duel…';
  }
}
function onDisconnected() {
  if (state.mode === 'hotseat') return;
  if (!state.game || state.game.phase === 'ended') return;
  if (state.disconnectTimer) return;
  state.disconnectTimer = setTimeout(() => {
    if (state.mode === 'host') {
      state.game = clone(state.game);
      // opponent loses by disconnect
      const loser = state.me === 'A' ? 'B' : 'A';
      state.game.phase = 'ended';
      state.game.winner = state.me;
      state.game.winReason = 'Opponent disconnected.';
      hostSendViews();
    } else {
      flashActionError('Connection to host lost.');
    }
  }, DISCONNECT_GRACE_MS);
}
function handleOpponentLeft() {
  if (!state.game) return;
  stopTimer();
  state.game = clone(state.gameView || state.game);
  state.game.phase = 'ended';
  const meKey = state.mode === 'hotseat' ? 'A' : state.me;
  state.game.winner = meKey;
  state.game.winReason = 'Opponent left the duel.';
  render();
}

// ---------- game flow ----------
function rollFirst() { return Math.random() < 0.5 ? 'A' : 'B'; }

function startGame() {
  const first = rollFirst();
  state.game = newGame({ plateA: state.plates.A, plateB: state.plates.B, firstPlayer: first, seed: (Date.now() % 2147483647) });
  state.rematch = { A: false, B: false };
  hideLobby();
  state.viewingAs = state.mode === 'guest' ? 'B' : (state.mode === 'hotseat' ? first : 'A');
  hostSendViews();
  resetTurnTimer(true);
}

function startHotseat() {
  state.mode = 'hotseat';
  state.me = 'A';
  state.names = { A: nameFrom('#hostName', 'Player 1'), B: nameFrom('#guestName', 'Player 2') };
  state.plates = { A: state.pickedPlate, B: state.pickedPlate === 'cinder' ? 'void' : 'cinder' };
  state.viewingAs = 'A';
  startGame();
  $('#roomTag').textContent = 'Hotseat · same device';
}

function hideLobby() {
  $('#lobby').hidden = true;
  $('#duel').hidden = false;
  window.scrollTo({ top: 0 });
}

// ---------- rendering ----------
function currentView() {
  if (state.mode === 'host' || state.mode === 'hotseat') return state.game;
  return state.gameView || state.game;
}
function viewerKey() {
  if (state.mode === 'hotseat') return state.viewingAs;
  return state.me;
}
function playerKeyForUI() { return viewerKey(); }

function statChips(p, isViewer) {
  const chips = [];
  const add = (cls, icon, txt) => chips.push(`<span class="schip ${cls}">${icon}${esc(txt)}</span>`);
  const shield = '<svg width="11" height="13" viewBox="0 0 11 13"><path d="M5.5 0 L10 2 V6.5 C10 9.5 8 11.5 5.5 13 C3 11.5 1 9.5 1 6.5 V2Z" fill="currentColor"/></svg>';
  const flame = '<svg width="11" height="13" viewBox="0 0 11 13"><path d="M5.5 0 C3 3.5 1 5.5 1 8.5 A4.5 4.5 0 0 0 10 8.5 C10 5.5 8 3.5 5.5 0Z" fill="currentColor"/></svg>';
  const link = '<svg width="13" height="13" viewBox="0 0 13 13"><ellipse cx="4.5" cy="6.5" rx="3.4" ry="2.4" fill="none" stroke="currentColor" stroke-width="1.8" transform="rotate(-30 4.5 6.5)"/><ellipse cx="8.5" cy="6.5" rx="3.4" ry="2.4" fill="none" stroke="currentColor" stroke-width="1.8" transform="rotate(-30 8.5 6.5)"/></svg>';
  const eye = '<svg width="13" height="13" viewBox="0 0 13 13"><rect x="3" y="3" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1.8" transform="rotate(45 6.5 6.5)"/></svg>';
  const sword = '<svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 10 L9 3 M9 3 l1 -1 M8 2 l2 2" stroke="currentColor" stroke-width="1.6" fill="none"/></svg>';
  const drop = '<svg width="11" height="13" viewBox="0 0 11 13"><path d="M5.5 0 C3 3.5 1 5.5 1 8.5 A4.5 4.5 0 0 0 10 8.5 C10 5.5 8 3.5 5.5 0Z" fill="currentColor"/></svg>';
  if (p.block > 0) add('cBlock', shield, `Block ${p.block}`);
  if (p.burn > 0) add('cBurn pulse', flame, `Burn ${p.burn}`);
  if (p.weak > 0) add('cDebt', sword, `Weak ${p.weak}`);
  if (p.vulnerable > 0) add('cBurn', drop, `Vuln ${p.vulnerable}`);
  if (p.debt > 0) add('cDebt', link, `Debt ${p.debt}`);
  if (p.stored > 0) add('cEcho', '', `+${p.stored} Stored`);
  if (p.trap) add('cTrap', eye, 'Trap set');
  if (p.mirror > 0) add('cTrap', '', `Mirror ${p.mirror}`);
  if (p.wardStatus) add('cBlock', shield, 'Warded');
  if (p.buffNextAttack > 0) add('cEcho', '', `+${p.buffNextAttack} next hit`);
  if (isViewer) {
    add('cPile', '', `Deck ${p.drawPile.length}`);
    add('cPile', '', `Ashes ${p.discard.length}`);
    // resonance ready indicator
    for (const t of ['attack', 'defense', 'special']) {
      if (p.cardsPlayedThisTurn[t] > 0 && !p.resonanceUsed[t]) add('cEcho', '', `${t} resonance`);
    }
  } else {
    add('cPile', '', `Cards ${p.hand.length}`);
    add('cPile', '', `Deck ${p.drawPile.length}`);
  }
  return chips.join('');
}

function segsHtml(hp) {
  const full = Math.max(0, Math.min(15, Math.round(hp / 30 * 15)));
  let out = '';
  for (let i = 0; i < 15; i++) out += `<i class="${i < full ? '' : 'off'}"></i>`;
  return out;
}

function render() {
  const g = currentView();
  if (!g) return;
  const me = playerKeyForUI();
  const foe = otherOf(me);
  const mine = g.players[me]; const theirs = g.players[foe];
  const isMyTurn = g.phase !== 'ended' && g.turn === me && !g.prompt;
  const promptForMe = g.prompt && g.prompt.player === me;

  $('#bannerRound').textContent = 'ROUND ' + roman(g.round || 1);
  $('#bannerTurn').textContent = g.phase === 'ended' ? 'Duel ended' : (promptForMe ? 'Your choice' : (g.turn === me ? 'Your turn' : `${state.names[foe] || 'Enemy'}’s turn`));
  $('#roomTag').textContent = state.roomCode ? `Room ${state.roomCode}` : (state.mode === 'hotseat' ? 'Hotseat' : '');

  $('#enemyName').textContent = state.names[foe] || 'Enemy';
  $('#enemySub').textContent = `${PLATES[theirs.plate]?.name || theirs.plate}` + (theirs.trap ? ' · trap set' : '');
  $('#enemySub').className = 'ssub ' + (theirs.plate === 'void' ? 'void' : theirs.plate === 'cinder' ? 'ember' : '');
  $('#enemyHpNum').textContent = Math.max(0, theirs.hp);
  $('#enemySegs').innerHTML = segsHtml(theirs.hp);
  $('#enemyChips').innerHTML = statChips(theirs, false);

  $('#playerName').textContent = state.mode === 'hotseat' ? (state.names[me] || 'Player') : 'You';
  $('#playerSub').textContent = `${PLATES[mine.plate]?.name || mine.plate}` + (state.mode === 'hotseat' ? ' · pass device at turn end' : '');
  $('#playerSub').className = 'ssub ' + (mine.plate === 'void' ? 'void' : mine.plate === 'cinder' ? 'ember' : '');
  $('#playerHpNum').textContent = Math.max(0, mine.hp);
  $('#playerSegs').innerHTML = segsHtml(mine.hp);
  $('#playerChips').innerHTML = statChips(mine, true);

  // field
  const fc = $('#fieldCard');
  if (g.field) {
    fc.hidden = false;
    const fdef = FIELDS[g.field.id];
    $('#fieldArt').innerHTML = `<svg viewBox="0 0 200 240"><use href="#artSeed"/></svg>`;
    $('#fieldName').textContent = fdef ? fdef.name : g.field.name;
    $('#fieldText').innerHTML = fdef ? esc(fdef.text) : '';
    const medal = fc.querySelector('.medal.small.bottom') || (() => {
      const m = document.createElement('div'); m.className = 'medal small bottom'; fc.appendChild(m); return m;
    })();
    medal.innerHTML = `<span class="mv">${g.fieldTurnsLeft}</span>`;
  } else fc.hidden = true;

  $('#deckCount').textContent = String(theirs.drawPile.length);

  // energy
  const eMax = Math.max(mine.energyMax || 3, mine.energy);
  $('#energyLab').textContent = `ENERGY · ${mine.energy} / ${eMax}`;
  let gems = '';
  for (let i = 0; i < Math.max(eMax, mine.energy); i++) gems += `<span class="gemE ${i < mine.energy ? '' : 'off'}"></span>`;
  $('#energyGems').innerHTML = gems;
  const meta = [];
  if (mine.debt > 0) meta.push(`<span class="schip cDebt">Debt ${mine.debt}</span>`);
  if (mine.stored > 0) meta.push(`<span class="schip cEcho">+${mine.stored} stored</span>`);
  $('#energyMeta').innerHTML = meta.join('');

  // end turn
  const endBtn = $('#btnEndTurn');
  endBtn.disabled = !(isMyTurn && !g.prompt);
  endBtn.classList.toggle('ready', isMyTurn && !g.prompt);

  renderHand(g, me);
  renderReadout(g, me);
  renderPrompt(g, me);
  renderEnd(g, me);

  const last = g.log && g.log.length ? g.log[g.log.length - 1] : '';
  $('#lastEvent').textContent = last || '';
  updateTimerLabel();
}

function renderHand(g, me) {
  const handEl = $('#hand');
  const mine = g.players[me];
  const canAct = g.phase !== 'ended' && g.turn === me && !g.prompt;
  handEl.innerHTML = '';
  mine.hand.forEach((inst, idx) => {
    const def = cardDef(inst.id);
    if (!def) return;
    const playable = canAct && canPlay(g, me, inst.uid).ok;
    const selected = state.selectedUid === inst.uid;
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'mini' + (selected ? ' sel' : '') + (!playable && g.turn === me ? ' dim' : '') + (playable ? ' playable' : '');
    el.style.zIndex = String(idx + 1);
    const bg = def.trap ? 'artBack' : artFor(def);
    el.innerHTML = `
      <span class="inner"></span><span class="corner tl"></span>
      <span class="cost">${def.cost}</span>
      <div class="figBox"><svg viewBox="0 0 ${bg === 'artBlade' || bg === 'artSeed' ? '200 240' : '300 430'}"><use href="#${bg}"/></svg></div>
      <div class="nm2">${esc(def.name.toUpperCase())}<span class="sub2">${esc(def.type)} · ${esc(bigValue(def).v)} ${esc(bigValue(def).l)}</span></div>`;
    el.addEventListener('click', () => onCardClick(inst.uid));
    el.addEventListener('mouseenter', () => { state.hoverUid = inst.uid; renderReadout(g, me); });
    el.addEventListener('mouseleave', () => { state.hoverUid = null; renderReadout(g, me); });
    el.addEventListener('focus', () => { state.hoverUid = inst.uid; renderReadout(g, me); });
    handEl.appendChild(el);
  });
  if (!mine.hand.length) {
    handEl.innerHTML = '<div class="emptyHand">No cards in hand</div>';
  }
}

function renderReadout(g, me) {
  const box = $('#readPlate');
  const uidToShow = state.selectedUid || state.hoverUid;
  if (!uidToShow || g.prompt) { box.hidden = true; return; }
  const inst = g.players[me].hand.find(c => c.uid === uidToShow);
  if (!inst) { box.hidden = true; return; }
  const def = cardDef(inst.id);
  box.hidden = false;
  $('#readTitle').textContent = def.name;
  $('#readCost').textContent = String(def.trap ? 0 : def.cost);
  $('#readText').innerHTML = def.text;
  const chk = canPlay(g, me, inst.uid);
  $('#readHint').textContent = state.selectedUid === inst.uid
    ? (def.type === 'attack' ? 'Click the enemy plate to cast' : 'Click again to play')
    : (chk.ok ? (def.trap ? 'Click to set trap' : 'Click to play') : chk.reason);
}

function renderPrompt(g, me) {
  const ov = $('#promptOverlay');
  const pr = g.prompt;
  if (!pr) { ov.hidden = true; return; }
  ov.hidden = false;
  const btns = $('#promptBtns'); const body = $('#promptBody');
  btns.innerHTML = '';
  if (pr.player !== me) {
    $('#promptTitle').textContent = 'Opponent is choosing…';
    body.textContent = 'Waiting for the other player.';
    return;
  }
  if (pr.kind === 'choice') {
    $('#promptTitle').textContent = 'Your Move — choose your pain';
    body.textContent = 'The enemy played Your Move. Pick one.';
    pr.options.forEach((opt, i) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'bigBtn'; b.textContent = opt.label;
      b.addEventListener('click', () => doAction({ type: 'choose', player: me, option: i }));
      btns.appendChild(b);
    });
  } else if (pr.kind === 'discardOne') {
    $('#promptTitle').textContent = 'Discard a card';
    body.textContent = 'Memory Fork: choose a card from your hand to discard.';
    body.insertAdjacentHTML('beforeend', '<div class="promptHint">Click a card in your hand below.</div>');
  } else if (pr.kind === 'cleanse') {
    $('#promptTitle').textContent = 'Ember Veil';
    body.textContent = 'Discard a card to cleanse 1 Burn, or continue.';
    const b = document.createElement('button'); b.type = 'button'; b.className = 'bigBtn ghost'; b.textContent = 'Keep cards';
    b.addEventListener('click', () => doAction({ type: 'skipPrompt', player: me }));
    btns.appendChild(b);
    body.insertAdjacentHTML('beforeend', '<div class="promptHint">Click a card in your hand to discard it for the cleanse.</div>');
  } else if (pr.kind === 'discover') {
    $('#promptTitle').textContent = 'Discover';
    body.textContent = 'Take one card from the enemy discard pile into your hand.';
    (pr.cards || []).forEach(c => {
      const def = cardDef(c.id);
      const b = document.createElement('button'); b.type = 'button'; b.className = 'bigBtn ghost';
      b.textContent = def ? `${def.name} · ${def.cost}E` : c.id;
      b.addEventListener('click', () => doAction({ type: 'discover', player: me, cardUid: c.uid }));
      btns.appendChild(b);
    });
  } else if (pr.kind === 'retrieve') {
    $('#promptTitle').textContent = 'Tide Recall';
    body.textContent = 'Put one card from your discard into your hand.';
    (pr.cards || []).forEach(c => {
      const def = cardDef(c.id);
      const b = document.createElement('button'); b.type = 'button'; b.className = 'bigBtn ghost';
      b.textContent = def ? `${def.name} · ${def.cost}E` : c.id;
      b.addEventListener('click', () => doAction({ type: 'retrieve', player: me, cardUid: c.uid }));
      btns.appendChild(b);
    });
  }
}

function renderEnd(g, me) {
  const ov = $('#endOverlay');
  if (g.phase !== 'ended') { ov.hidden = true; return; }
  ov.hidden = false;
  const iWon = state.mode === 'hotseat' ? false : (g.winner === me);
  $('#endTitle').textContent = state.mode === 'hotseat' ? `${state.names[g.winner]} wins` : (iWon ? 'Victory' : 'Defeat');
  $('#endReason').textContent = g.winReason || '';
  $('#rematchStatus').textContent = state.mode === 'hotseat' ? 'Hotseat: rematch starts a fresh duel on this device.' : '';
}

// ---------- interactions ----------
function doAction(action) {
  if (state.mode === 'hotseat') {
    const r = applyAction(state.game, action);
    if (!r.result.ok) { flashActionError(r.result.reason); render(); return; }
    state.game = r.state; state.selectedUid = null;
    const g = state.game;
    state.viewingAs = g.prompt ? g.prompt.player : g.turn;
    render(); resetTurnTimer(true);
    if (state.game.phase === 'ended') stopTimer();
    return;
  }
  applyLocal(action);
}

function onCardClick(cardUid) {
  const g = currentView(); if (!g) return;
  const me = playerKeyForUI();
  // prompt discards
  if (g.prompt && g.prompt.player === me && (g.prompt.kind === 'discardOne' || g.prompt.kind === 'cleanse')) {
    doAction({ type: 'discardOne', player: me, cardUid });
    return;
  }
  if (g.turn !== me || g.phase === 'ended' || g.prompt) return;
  const inst = g.players[me].hand.find(c => c.uid === cardUid);
  const def = inst ? cardDef(inst.id) : null;
  if (!def) return;
  const chk = canPlay(g, me, cardUid);
  if (!chk.ok) { flashActionError(chk.reason); renderReadout(g, me); return; }
  if (def.type === 'attack' && state.selectedUid !== cardUid) {
    state.selectedUid = cardUid; render(); return;
  }
  state.selectedUid = null;
  doAction({ type: 'play', player: me, cardUid });
}

function attachEnemyCast() {
  $('#enemyPlate').addEventListener('click', () => {
    const g = currentView(); if (!g || !state.selectedUid) return;
    const me = playerKeyForUI();
    if (g.turn !== me) return;
    const uidSel = state.selectedUid; state.selectedUid = null;
    doAction({ type: 'play', player: me, cardUid: uidSel });
  });
}

function flashActionError(reason) {
  const el = $('#lastEvent');
  const prev = el.textContent;
  el.textContent = reason || 'Cannot do that.';
  el.classList.add('err');
  setTimeout(() => { el.classList.remove('err'); el.textContent = prev; }, 1800);
}

// ---------- timer ----------
function resetTurnTimer(force = false) {
  const g = currentView(); if (!g || g.phase === 'ended') return;
  if (state.mode === 'host' || state.mode === 'hotseat') {
    state.turnDeadline = Date.now() + TURN_SECONDS * 1000;
    if (state.mode === 'host') broadcastViewsOnly();
  }
  ensureTimerLoop();
}
function broadcastViewsOnly() {
  if (state.mode !== 'host') return;
  const viewB = publicView(state.game, 'B');
  if (state.conn && state.conn.open) state.conn.send({ t: 'state', view: viewB, turnEndsAt: state.turnDeadline });
}
function ensureTimerLoop() {
  if (state.timerId) return;
  state.timerId = setInterval(() => {
    const g = currentView();
    updateTimerLabel();
    if (!g || g.phase === 'ended' || !state.turnDeadline) return;
    if (Date.now() < state.turnDeadline) return;
    // expire current turn
    if (state.mode === 'host' || state.mode === 'hotseat') {
      if (state.game.prompt) { state.turnDeadline = Date.now() + 5000; return; }
      const cur = state.game.turn;
      const r = applyAction(state.game, { type: 'endTurn', player: cur });
      if (r.result.ok) {
        state.game = r.state; state.selectedUid = null;
        if (state.mode === 'hotseat') {
          const gg = state.game;
          state.viewingAs = gg.prompt ? gg.prompt.player : gg.turn;
        }
        if (state.mode === 'host') hostSendViews(); else { render(); resetTurnTimer(true); }
      } else {
        state.turnDeadline = Date.now() + 5000;
      }
    }
  }, 250);
}
function stopTimer() { if (state.timerId) { clearInterval(state.timerId); state.timerId = null; } $('#bannerTimer').textContent = '—'; }
function updateTimerLabel() {
  const el = $('#bannerTimer');
  if (!state.turnDeadline) { el.textContent = '0:45'; return; }
  const left = Math.max(0, Math.ceil((state.turnDeadline - Date.now()) / 1000));
  el.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  el.classList.toggle('low', left <= 10);
}

// ---------- rematch ----------
function maybeStartRematch() {
  if (state.mode === 'hotseat') {
    startGame(); return;
  }
  if (state.rematch.A && state.rematch.B) {
    if (state.mode === 'host') {
      // swap first player feel: new roll inside startGame
      state.rematch = { A: false, B: false };
      startGame();
    }
  }
}

// ---------- wire up ----------
function init() {
  renderPlatePick();
  attachEnemyCast();

  const params = new URLSearchParams(location.search);
  const codeFromUrl = params.get('room');
  if (codeFromUrl) $('#joinCode').value = codeFromUrl;

  $('#btnCreate').addEventListener('click', async () => {
    if (!(await loadPeerGlobal())) { $('#hostStatus').textContent = 'PeerJS failed to load. Check your connection and retry.'; return; }
    const code = makeRoomCode();
    state.mode = 'host'; state.me = 'A'; state.viewingAs = 'A';
    state.names = { A: nameFrom('#hostName', 'Host'), B: 'Guest' };
    state.plates = { A: state.pickedPlate, B: 'void' };
    state.roomCode = code;
    $('#roomOut').hidden = false;
    $('#roomCode').textContent = code;
    const link = `${location.origin}${location.pathname}?room=${code}`;
    $('#btnCopyCode').onclick = async () => { try { await navigator.clipboard.writeText(link); $('#btnCopyCode').textContent = 'Copied'; setTimeout(() => $('#btnCopyCode').textContent = 'Copy link', 1500); } catch { $('#roomCode').textContent = code; } };
    $('#hostStatus').textContent = 'Opening room…';
    try { state.peer = new Peer(peerIdFor(code)); } catch (e) { $('#hostStatus').textContent = 'Could not open room: ' + e.message; return; }
    state.peer.on('open', () => { $('#hostStatus').textContent = 'Waiting for opponent… share the link above.'; });
    state.peer.on('connection', (conn) => { state.conn = conn; wireConn(conn); });
    state.peer.on('error', (err) => {
      console.warn(err);
      if (String(err.type || '').includes('unavailable-id')) {
        $('#hostStatus').textContent = 'Room code taken. Create again for a new code.';
      } else if (state.peer && !state.peer.destroyed) {
        $('#hostStatus').textContent = 'Connection trouble: ' + (err.message || err.type || 'unknown');
      }
    });
    state.peer.on('disconnected', () => { try { state.peer.reconnect(); } catch {} });
  });

  $('#btnJoin').addEventListener('click', async () => {
    if (!(await loadPeerGlobal())) { $('#joinStatus').textContent = 'PeerJS failed to load. Check your connection and retry.'; return; }
    let raw = $('#joinCode').value.trim();
    let code = raw;
    try { const u = new URL(raw); code = u.searchParams.get('room') || raw; } catch {}
    code = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8);
    if (!code) { $('#joinStatus').textContent = 'Enter a room code first.'; return; }
    state.mode = 'guest'; state.me = 'B'; state.viewingAs = 'B';
    state.names = { A: 'Host', B: nameFrom('#guestName', 'Guest') };
    state.roomCode = code;
    $('#joinStatus').textContent = 'Connecting…';
    try { state.peer = new Peer(); } catch (e) { $('#joinStatus').textContent = 'Could not start: ' + e.message; return; }
    state.peer.on('open', () => {
      const conn = state.peer.connect(peerIdFor(code), { reliable: true });
      state.conn = conn;
      wireConn(conn);
      setTimeout(() => {
        if (!state.conn || !state.conn.open) $('#joinStatus').textContent = 'No answer from that room. Check the code and that the host tab is open.';
      }, 8000);
    });
    state.peer.on('error', (err) => {
      console.warn(err);
      if (String(err.type || '').includes('peer-unavailable')) $('#joinStatus').textContent = 'Room not found. The host may have closed it.';
      else $('#joinStatus').textContent = 'Connection trouble: ' + (err.message || err.type || 'unknown');
    });
  });

  $('#btnHotseat').addEventListener('click', startHotseat);

  $('#btnEndTurn').addEventListener('click', () => {
    const g = currentView(); if (!g) return;
    doAction({ type: 'endTurn', player: playerKeyForUI() });
  });
  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space') {
      const tag = (document.activeElement && document.activeElement.tagName) || '';
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
      const g = currentView();
      if (!g || $('#duel').hidden) return;
      e.preventDefault();
      doAction({ type: 'endTurn', player: playerKeyForUI() });
    }
  });

  $('#btnRules').addEventListener('click', () => { $('#rulesBox').hidden = !$('#rulesBox').hidden; });

  $('#btnRematch').addEventListener('click', () => {
    if (state.mode === 'hotseat') { startGame(); return; }
    const meKey = state.me;
    state.rematch[meKey] = true;
    $('#rematchStatus').textContent = 'Waiting for opponent…';
    send({ t: 'rematch', from: meKey });
    maybeStartRematch();
  });
  $('#btnLeave').addEventListener('click', () => leaveToLobby(true));

  window.addEventListener('beforeunload', () => { try { send({ t: 'leave' }); } catch {} });
}

function leaveToLobby(notify) {
  if (notify && state.mode !== 'hotseat') send({ t: 'leave' });
  stopTimer();
  try { state.conn && state.conn.close(); } catch {}
  try { state.peer && state.peer.destroy(); } catch {}
  state.mode = null; state.game = null; state.gameView = null; state.conn = null; state.peer = null; state.roomCode = null;
  state.rematch = { A: false, B: false }; state.selectedUid = null;
  $('#duel').hidden = true; $('#lobby').hidden = false;
  $('#roomOut').hidden = true;
  $('#hostStatus').textContent = '';
  $('#joinStatus').textContent = '';
  renderPlatePick();
}

init();
