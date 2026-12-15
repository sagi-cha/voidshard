import { PLATES, CARD_BY_ID, FIELDS } from './shared/cards.js';
import { newGame, applyAction, canPlay, publicView, clone, effectiveCost } from './shared/engine.js';

const $ = (s) => document.querySelector(s);
const TURN_SECONDS = 45;
const DISCONNECT_GRACE_MS = 15000;
const STAGE_W = 1600, STAGE_H = 900;
const WARD_W = 104, FIELD_W = 130, WARD_GAP = 8;

const state = {
  mode: null, // 'host' | 'guest' | 'hotseat'
  me: 'A',
  names: { A: 'Duellist', B: 'Duellist' },
  plates: { A: 'cinder', B: 'void' },
  pickedPlate: 'cinder',
  game: null,
  gameView: null,
  peer: null,
  conn: null,
  roomCode: null,
  selectedUid: null,
  turnDeadline: null,
  timerId: null,
  disconnectTimer: null,
  rematch: { A: false, B: false },
  viewingAs: 'A',
  busy: false,
  pendingEvents: [],
  lastSeenLogLen: 0,
  logSeeded: false,
};

const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const otherOf = (p) => p === 'A' ? 'B' : 'A';
const rand = (a, b) => a + Math.random() * (b - a);
const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ESC_MAP[c]); }
function cardDef(id) { return CARD_BY_ID[id]; }
function roman(n) {
  const map = [[1000,'M'],[900,'CM'],[500,'D'],[400,'CD'],[100,'C'],[90,'XC'],[50,'L'],[40,'XL'],[10,'X'],[9,'IX'],[5,'V'],[4,'IV'],[1,'I']];
  let out = '';
  for (const [v, s] of map) while (n >= v) { out += s; n -= v; }
  return out;
}

// ---------- card art (action scenes, no characters) ----------
const ICONS = {
  sword: '<svg viewBox="0 0 14 14"><use href="#sword-mini"/></svg>',
  shield: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2 4 5v6.09c0 5.05 3.41 9.76 8 10.91 4.59-1.15 8-5.86 8-10.91V5l-8-3z"/></svg>',
  flame: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l2.2 6.4L21 10l-6.8 1.6L12 18l-2.2-6.4L3 10l6.8-1.6z"/></svg>',
  spark: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 1l2.4 7.2L21 10l-6.6 1.8L12 19l-2.4-7.2L3 10l6.6-1.8z"/></svg>',
};
const LOG_ICONS = {
  attack: '<svg viewBox="0 0 14 14"><use href="#sword-mini"/></svg>',
  skill: '<svg viewBox="0 0 24 24" fill="#e2f1ff"><path d="M12 2 4 5v6.09c0 5.05 3.41 9.76 8 10.91 4.59-1.15 8-5.86 8-10.91V5l-8-3z"/></svg>',
  power: '<svg viewBox="0 0 24 24" fill="#fff3cf"><path d="M12 2l2.2 6.4L21 10l-6.8 1.6L12 18l-2.2-6.4L3 10l6.8-1.6z"/></svg>',
  buff: '<svg viewBox="0 0 24 24" fill="#fff3cf"><path d="M12 2l2.2 6.4L21 10l-6.8 1.6L12 18l-2.2-6.4L3 10l6.8-1.6z"/></svg>',
};

function artSvg(def) {
  const t = def.type;
  if (def.id === 'meteor-seed' || def.art === 'meteor') return `<svg viewBox="0 0 120 80"><circle cx="74" cy="26" r="26" fill="rgba(255,170,80,0.35)"/><path d="M38 44 L74 24" stroke="#ffb03d" stroke-width="3" stroke-dasharray="6 5"/><path d="M48 58 L78 34" stroke="#ff8a3d" stroke-width="2.5" stroke-dasharray="5 5"/><polygon points="76,14 96,26 88,46 68,42" fill="#ff8a3d" stroke="#ffd88a" stroke-width="2"/><ellipse cx="58" cy="68" rx="26" ry="6" fill="rgba(0,0,0,0.55)"/><ellipse cx="58" cy="67" rx="13" ry="3" fill="#ff7a2f"/><path d="M44 72 L62 30 M72 72 L66 44" stroke="#ffd0c8" stroke-width="2" opacity=".7"/></svg>`;
  if (def.trap) return `<svg viewBox="0 0 120 80"><ellipse cx="60" cy="48" rx="38" ry="20" fill="#0f766e" stroke="#7ef0e0" stroke-width="2"/><path d="M32 40 Q60 22 88 40 Q60 56 32 40Z" fill="#123f3f"/><polygon points="40,42 52,40 48,52" fill="#ece2c8"/><polygon points="80,42 68,40 72,52" fill="#ece2c8"/><path d="M26 62 Q60 74 94 62" stroke="#7ef0e0" stroke-width="2" fill="none"/><circle cx="34" cy="30" r="2" fill="#ffd88a"/><circle cx="86" cy="28" r="2" fill="#ffd88a"/></svg>`;
  if (t === 'defense') return `<svg viewBox="0 0 120 80"><circle cx="60" cy="40" r="32" fill="rgba(120,190,255,0.25)"/><path d="M60,8 L90,19 L90,42 C90,59 76,69 60,74 C44,69 30,59 30,42 L30,19 Z" fill="#9aa6bd" stroke="#eef3fc" stroke-width="2.8" stroke-linejoin="round"/><path d="M60,8 L90,19 L90,42 C90,59 76,69 60,74 Z" fill="#74809a"/><path d="M60,16 L82,24.5 L82,42 C82,54 72,62 60,66.5 C48,62 38,54 38,42 L38,24.5 Z" fill="none" stroke="rgba(255,255,255,.45)" stroke-width="1.5"/><path d="M60,26 L66,36 L60,50 L54,36 Z" fill="#ffe5a0" stroke="#fff6d8" stroke-width="1.2"/><polygon points="22,14 34,8 38,18 28,24" fill="#ffb03d"/><polygon points="98,14 86,8 82,18 92,24" fill="#ffb03d"/></svg>`;
  if (t === 'special') return `<svg viewBox="0 0 120 80"><circle cx="60" cy="38" r="30" fill="rgba(196,181,253,0.28)"/><path d="M38 52 Q60 16 82 52 Q60 64 38 52Z" fill="#2a1550" stroke="#c4b5fd" stroke-width="2"/><path d="M60 10 L66 26 L60 34 L54 26Z" fill="#ffe294"/><path d="M30 60 L90 60" stroke="#c4b5fd" stroke-width="2"/><polygon points="44,44 52,48 46,56" fill="#a78bfa"/><polygon points="76,44 68,48 74,56" fill="#a78bfa"/><circle cx="60" cy="46" r="4" fill="#ffe294"/></svg>`;
  return `<svg viewBox="0 0 120 80"><circle cx="62" cy="42" r="32" fill="rgba(255,130,90,0.28)"/><path d="M16,62 L48,30 M24,70 L62,32 M12,50 L36,26" stroke="#ffd0c8" stroke-width="2.4" stroke-linecap="round" opacity="0.5" fill="none"/><g transform="rotate(42 62 40)"><polygon points="62,4 69,16 68,54 56,54 55,16" fill="#fff1e8"/><polygon points="62,4 69,16 68,54 62,54" fill="#e3a79a"/><rect x="48" y="54" width="28" height="5" rx="2.5" fill="#e5bf62"/><rect x="59" y="59" width="6" height="12" rx="1" fill="#634522"/><circle cx="62" cy="73" r="4" fill="#e5bf62"/></g></svg>`;
}

function pillFor(def, overrideVal) {
  const dmg = (def.effects || []).filter(e => e.k === 'damage').reduce((s, e) => s + e.n * (e.times || 1), 0);
  const blk = (def.effects || []).filter(e => e.k === 'block').reduce((s, e) => s + e.n, 0);
  if (overrideVal != null) return { icon: def.type === 'defense' ? 'shield' : def.type === 'attack' ? 'sword' : 'spark', value: overrideVal };
  if (def.type === 'attack') return { icon: 'sword', value: dmg || def.cost };
  if (def.type === 'defense') return { icon: 'shield', value: blk || def.cost };
  return { icon: 'spark', value: '?' };
}
function typeClass(def) {
  if (def.type === 'defense') return 'skill';
  if (def.type === 'special') return 'power';
  return 'attack';
}
function typeLabel(def) { return def.type === 'defense' ? 'Defense' : def.type === 'attack' ? 'Attack' : 'Special'; }

const CRACK_PATHS = [
  'M50 72 L38 58 L44 46 L32 34 L37 20 L29 8',
  'M50 72 L64 60 L71 47 L85 43 L93 30',
  'M50 72 L62 84 L59 98 L73 110 L69 124 L81 136',
  'M50 72 L40 86 L44 102 L29 110 L22 125 L10 133',
  'M44 46 L57 39 L63 27 L74 22',
  'M62 84 L77 80 L87 89 L96 86',
  'M40 86 L27 76 L15 80 L7 72',
  'M59 98 L46 106 L39 118',
];
const CRACK_SVG = `<svg viewBox="0 0 100 140" preserveAspectRatio="none" fill="none" stroke-linecap="round" stroke-linejoin="round"><g stroke="rgba(8,6,12,.82)" stroke-width="3.4">${CRACK_PATHS.map(d => `<path d="${d}"/>`).join('')}</g><g stroke="rgba(255,255,255,.92)" stroke-width="1.3">${CRACK_PATHS.map(d => `<path d="${d}"/>`).join('')}</g></svg>`;

function buildCardEl(def, opts = {}) {
  const el = document.createElement('div');
  el.className = `card card--${typeClass(def)}`;
  if (opts.cls) el.classList.add(...opts.cls.split(' '));
  el.dataset.cardId = def.id;
  const pill = opts.pill || pillFor(def, opts.pillValue);
  const pillHtml = pill ? `${ICONS[pill.icon] || ICONS.spark}<span>${esc(String(pill.value))}</span>` : '';
  el.innerHTML = `
    <div class="card__cost">${esc(String(opts.cost != null ? opts.cost : def.cost))}</div>
    <div class="card__frame">
      <div class="card__art">${opts.artHtml != null ? opts.artHtml : artSvg(def)}</div>
      <div class="card__title">${esc(def.name)}</div>
      <div class="card__desc"><span>${def.text || ''}</span></div>
    </div>
    ${pillHtml ? `<div class="card__pill">${pillHtml}</div>` : ''}
    <div class="card__cracks"${opts.cracks != null ? ` style="opacity:${opts.cracks}"` : ''}>${CRACK_SVG}</div>
    <div class="card__flash"></div>`;
  return el;
}

// ---------- lobby ----------
function renderPlatePick() {
  const el = $('#platePick');
  el.innerHTML = Object.values(PLATES).map(p => `
    <button type="button" class="plateOption ${state.pickedPlate === p.id ? 'sel' : ''}" data-plate="${p.id}" role="radio" aria-checked="${state.pickedPlate === p.id}">
      <span class="plateDot" style="background:${esc(p.accent)};color:${esc(p.accent)}"></span>
      <span class="plateName">${esc(p.name)}</span>
      <span class="plateTag">${esc(p.tagline)}</span>
    </button>`).join('');
  el.querySelectorAll('[data-plate]').forEach(b => b.addEventListener('click', () => {
    state.pickedPlate = b.dataset.plate;
    renderPlatePick();
  }));
}
function nameFrom(id, fallback) { const v = $(id).value.trim(); return v || fallback; }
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
    if (state.mode === 'host') send({ t: 'welcome', you: 'B', names: state.names, plates: state.plates });
  });
  conn.on('data', (msg) => { try { onMessage(msg); } catch (e) { console.error(e); } });
  conn.on('close', onDisconnected);
  conn.on('error', (err) => { console.warn('conn error', err); onDisconnected(); });
  conn.on('iceStateChanged', (s) => { if (s === 'disconnected' || s === 'closed') onDisconnected(); });
}
function send(msg) {
  if (state.mode === 'hotseat') return;
  try { if (state.conn && state.conn.open) state.conn.send(msg); } catch (e) { console.warn(e); }
}
function broadcastViewB() {
  if (state.conn && state.conn.open) state.conn.send({ t: 'state', view: publicView(state.game, 'B'), turnEndsAt: state.turnDeadline, events: queueEventsForGuest() });
}
function queueEventsForGuest() {
  const evs = state.pendingEvents || [];
  state.pendingEvents = [];
  return evs;
}
function hostSendViews() {
  const g = state.game;
  if (!g) return;
  const viewA = publicView(g, 'A');
  state.gameView = viewA;
  render();
  broadcastViewB();
  resetTurnTimer(true);
}

function applyLocal(action, sourceEl) {
  if (state.mode === 'host' || state.mode === 'hotseat') {
    const r = applyAction(state.game, action);
    if (!r.result.ok) {
      flashActionError(r.result.reason);
      if (sourceEl) denyCard(sourceEl);
      render();
      return;
    }
    state.game = r.state;
    state.pendingEvents = r.events || [];
    state.selectedUid = null;
    animateAction(r.events || [], action, sourceEl).then(() => {
      hostSendViews();
      if (state.game.phase === 'ended') stopTimer();
    });
  } else if (state.mode === 'guest') {
    // Optimistic local throw, then wait for authoritative state.
    if (action.type === 'play' && sourceEl) playThrowAnimation(action, sourceEl);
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
    const gn = $('#guestName'); if (gn) gn.value = state.names.B;
  }
  if (msg.t === 'state') {
    const prev = state.gameView || state.game;
    state.gameView = msg.view;
    state.game = msg.view;
    state.turnDeadline = msg.turnEndsAt;
    clearTimeout(state.disconnectTimer); state.disconnectTimer = null;
    const evs = msg.events || [];
    animateIncomingState(prev, msg.view, evs);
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
    state.pendingEvents = r.events || [];
    state.selectedUid = null;
    // Host renders immediately; guest gets the events in the state message.
    hostSendViews();
    if (state.game.phase === 'ended') stopTimer();
  }
  if (msg.t === 'error') flashActionError(msg.reason);
  if (msg.t === 'rematch') {
    state.rematch[msg.from] = true;
    maybeStartRematch();
  }
  if (msg.t === 'leave') handleOpponentLeft();
  if (msg.t === 'ping') send({ t: 'pong' });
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
      state.game.phase = 'ended';
      state.game.winner = state.me;
      state.game.winReason = 'Opponent disconnected.';
      state.pendingEvents = [{ type: 'gameEnd', winner: state.me, reason: state.game.winReason }];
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
  state.logSeeded = false;
  state.lastSeenLogLen = 0;
  state.pendingEvents = [];
  seedLogFromState(state.game);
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
  rescaleStage();
}

// ---------- views ----------
function currentView() {
  if (state.mode === 'host' || state.mode === 'hotseat') return state.game;
  return state.gameView || state.game;
}
function viewerKey() {
  if (state.mode === 'hotseat') return state.viewingAs;
  return state.me;
}
function els() {
  return {
    stage: $('#stage'), flyLayer: $('#flyLayer'), fx: $('#fx'), flash: $('#flash'),
    playerHand: $('#playerHand'), foeWards: $('#foeWards'), selfWards: $('#selfWards'),
    fieldEl: $('#field'), fieldHint: $('#fieldHint'),
    foeHpFill: $('#foeHpFill'), foeHpText: $('#foeHpText'), foeHpTrack: $('#foeHpTrack'),
    selfHpFill: $('#selfHpFill'), selfHpText: $('#selfHpText'), selfHpTrack: $('#selfHpTrack'),
    foeMana: $('#foeMana'), selfMana: $('#selfMana'),
    foeStatus: $('#foeStatus'), selfStatus: $('#selfStatus'),
    foeShield: $('#foeShield'), selfShield: $('#selfShield'),
    foeWardNum: $('#foeWardNum'), selfWardNum: $('#selfWardNum'),
    foeName: $('#foeName'), selfName: $('#selfName'),
    foeWardLabel: $('#foeWardLabel'), selfWardLabel: $('#selfWardLabel'),
    oppCards: $('#oppCards'), oppHandText: $('#oppHandText'),
    deckLabel: $('#deckLabel'), discardLabel: $('#discardLabel'),
    logItems: $('#logItems'),
    turnMain: $('#turnMain'), turnSub: $('#turnSub'),
    btnEndTurn: $('#btnEndTurn'), timerText: $('#timerText'), timerWrap: $('#timerWrap'),
    fieldCard: $('#fieldCard'), fieldArt: $('#fieldArt'), fieldName: $('#fieldName'), fieldText: $('#fieldText'), fieldTurns: $('#fieldTurns'),
  };
}

// ---------- geometry ----------
function scaleNow() { const st = $('#stage').getBoundingClientRect(); return st.width / STAGE_W; }
function rectInStage(el) {
  const s = scaleNow();
  const r = el.getBoundingClientRect();
  const st = $('#stage').getBoundingClientRect();
  return { x: (r.left - st.left) / s, y: (r.top - st.top) / s, w: r.width / s, h: r.height / s };
}
function centerOf(el) { const r = rectInStage(el); return { x: r.x + r.w / 2, y: r.y + r.h / 2 }; }
function rectCenter(r) { return { x: r.x + r.w / 2, y: r.y + r.h / 2 }; }
function wardRowEl(sideKey) { return sideKey === viewerKey() ? $('#selfWards') : $('#foeWards'); }
function wardRowSideEl(isMe) { return isMe ? $('#selfWards') : $('#foeWards'); }
function anchorFor(playerKey, kind) {
  const me = viewerKey();
  const isMe = playerKey === me;
  if (kind === 'hp') return centerOf(isMe ? $('#selfHpTrack') : $('#foeHpTrack'));
  if (kind === 'hud') return centerOf(isMe ? $('#selfHud') : $('#foeHud'));
  if (kind === 'wards') {
    const row = wardRowSideEl(isMe);
    const first = row.firstElementChild;
    return first ? centerOf(first) : centerOf(row);
  }
  return centerOf(isMe ? $('#selfHud') : $('#foeHud'));
}
function captureHandSource(el) {
  if (!el) return null;
  const c = centerOf(el);
  const tf = getComputedStyle(el).transform;
  const m = new DOMMatrix(tf === 'none' ? '' : tf);
  const sc = Math.hypot(m.a, m.b) || 1;
  return { cx: c.x, cy: c.y, w: el.offsetWidth * sc, rot: Math.atan2(m.b, m.a) * 180 / Math.PI };
}
function oppSource() {
  const c = centerOf($('#oppCards'));
  return { cx: c.x, cy: c.y, w: 46, rot: rand(-22, -10) };
}

// ---------- FX ----------
function floatText(text, pos, cls, dur = 900, dy = 0) {
  if (REDUCED) return;
  const fx = $('#fx'); if (!fx) return;
  const el = document.createElement('div');
  el.className = `float ${cls}`;
  el.textContent = text;
  el.style.left = (pos.x + rand(-8, 8)) + 'px';
  el.style.top = (pos.y + dy) + 'px';
  fx.appendChild(el);
  const anim = el.animate([
    { opacity: 0, transform: 'translate(-50%,-50%) translateY(12px) scale(.7)' },
    { opacity: 1, transform: 'translate(-50%,-50%) translateY(-16px) scale(1.14)', offset: 0.22 },
    { opacity: 1, transform: 'translate(-50%,-50%) translateY(-34px) scale(1)', offset: 0.7 },
    { opacity: 0, transform: 'translate(-50%,-50%) translateY(-58px) scale(1)' },
  ], { duration: dur, easing: 'ease-out', fill: 'forwards' });
  anim.finished.then(() => el.remove()).catch(() => {});
}
function spawnRing(pos, opts = {}) {
  if (REDUCED) return;
  const fx = $('#fx'); if (!fx) return;
  const { color = '#ffe08a', from = 0.4, to = 1.2, size = 140, duration = 380, delay = 0, border = 3 } = opts;
  const el = document.createElement('div');
  el.className = 'ring';
  el.style.setProperty('--ring', color);
  el.style.width = el.style.height = size + 'px';
  el.style.left = (pos.x - size / 2) + 'px';
  el.style.top = (pos.y - size / 2) + 'px';
  el.style.borderWidth = border + 'px';
  fx.appendChild(el);
  const anim = el.animate([
    { transform: `scale(${from})`, opacity: 0.85 },
    { transform: `scale(${to})`, opacity: 0 },
  ], { duration, delay, easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'forwards' });
  anim.finished.then(() => el.remove()).catch(() => {});
}
const TYPE_PALETTE = {
  attack: ['#c94044', '#7d2024', '#f07578', '#ffd9d2', '#ffe9e4'],
  defense: ['#2f78c9', '#1b447d', '#75b4f0', '#cfe8ff', '#eef7ff'],
  skill: ['#2f78c9', '#1b447d', '#75b4f0', '#cfe8ff', '#eef7ff'],
  special: ['#c99a3a', '#7d5a1d', '#f0cf78', '#ffe9a8', '#fff7dc'],
  power: ['#c99a3a', '#7d5a1d', '#f0cf78', '#ffe9a8', '#fff7dc'],
};
function spawnShards(pos, typeKey, opts = {}) {
  if (REDUCED) return;
  const fx = $('#fx'); if (!fx) return;
  const { count = 16, power = 1, palette = TYPE_PALETTE[typeKey] || TYPE_PALETTE.attack } = opts;
  const shapes = ['polygon(0 0,100% 20%,70% 100%,10% 80%)', 'polygon(20% 0,100% 40%,40% 100%,0 60%)', 'polygon(0 30%,80% 0,100% 100%,20% 90%)', 'polygon(50% 0,100% 100%,0 80%)'];
  for (let i = 0; i < count; i++) {
    const sh = document.createElement('div');
    sh.className = 'shard';
    const w = rand(7, 20), h = rand(5, 13);
    sh.style.width = w + 'px'; sh.style.height = h + 'px';
    sh.style.left = (pos.x - w / 2 + rand(-14, 14)) + 'px';
    sh.style.top = (pos.y - h / 2 + rand(-16, 16)) + 'px';
    sh.style.background = palette[Math.floor(Math.random() * palette.length)];
    sh.style.clipPath = shapes[Math.floor(Math.random() * shapes.length)];
    fx.appendChild(sh);
    const ang = rand(-Math.PI, 0);
    const dist = rand(50, 150) * power;
    const vx = Math.cos(ang) * dist, vy = Math.sin(ang) * dist;
    const rot = rand(-360, 360);
    const dur = rand(460, 760);
    const anim = sh.animate([
      { transform: 'translate(0,0) rotate(0deg) scale(1)', opacity: 1 },
      { transform: `translate(${vx * 0.62}px, ${vy * 0.62}px) rotate(${rot * 0.55}deg) scale(.95)`, opacity: 1, offset: 0.55 },
      { transform: `translate(${vx}px, ${vy * 0.62 + 130}px) rotate(${rot}deg) scale(.55)`, opacity: 0 },
    ], { duration: dur, easing: 'cubic-bezier(.2,.55,.45,1)', fill: 'forwards' });
    anim.finished.then(() => sh.remove()).catch(() => {});
  }
}
function spawnBolt(from, to, color) {
  if (REDUCED) return;
  const fx = $('#fx'); if (!fx) return;
  const size = 30;
  const el = document.createElement('div');
  el.className = 'bolt';
  el.style.setProperty('--bolt', color);
  el.style.width = el.style.height = size + 'px';
  el.style.left = (from.x - size / 2) + 'px';
  el.style.top = (from.y - size / 2) + 'px';
  fx.appendChild(el);
  const dx = to.x - from.x, dy = to.y - from.y;
  const anim = el.animate([
    { transform: 'translate(0,0) scale(.4)', opacity: 0.15 },
    { transform: `translate(${dx * 0.25}px, ${dy * 0.25 - 14}px) scale(1)`, opacity: 1, offset: 0.35 },
    { transform: `translate(${dx}px, ${dy}px) scale(1.25)`, opacity: 1 },
  ], { duration: 175, easing: 'cubic-bezier(.45,.05,.85,.6)', fill: 'forwards' });
  anim.finished.then(() => el.remove()).catch(() => {});
}
function flashScreen(color, alpha = 0.22) {
  const el = $('#flash'); if (!el) return;
  el.style.background = color;
  el.animate([{ opacity: 0 }, { opacity: alpha, offset: 0.25 }, { opacity: 0 }], { duration: 340, easing: 'ease-out' });
}
function shake(el, amp = 8, dur = 320) {
  if (!el || REDUCED) return;
  el.animate([
    { translate: '0 0' }, { translate: `${-amp}px 1px`, offset: 0.15 }, { translate: `${amp * 0.85}px -2px`, offset: 0.32 },
    { translate: `${-amp * 0.6}px 1px`, offset: 0.5 }, { translate: `${amp * 0.35}px 0`, offset: 0.68 },
    { translate: `${-amp * 0.15}px 0`, offset: 0.84 }, { translate: '0 0' },
  ], { duration: dur, easing: 'ease-out' });
}
function pulseFlash(el, to = 0.95, dur = 240) {
  const f = el && el.querySelector('.card__flash');
  if (!f) return;
  f.animate([{ opacity: 0 }, { opacity: to, offset: 0.35 }, { opacity: 0 }], { duration: dur, easing: 'ease-out' });
}
function denyCard(el) {
  if (!el) return;
  shake(el, 6, 280);
  const m = $('#selfMana');
  if (m) m.animate([{ opacity: 1 }, { opacity: 0.3, offset: 0.3 }, { opacity: 1 }, { opacity: 0.3, offset: 0.75 }, { opacity: 1 }], { duration: 420 });
}

// ---------- throw animation helpers ----------
function createFlyCard(def, destW, target, opts = {}) {
  const el = buildCardEl(def, { pillValue: opts.pillValue, cracks: opts.cracks });
  el.classList.add('fly-card');
  el.style.setProperty('--card-w', destW + 'px');
  el.style.left = (target.x - destW / 2) + 'px';
  el.style.top = (target.y - destW * 0.7) + 'px';
  $('#flyLayer').appendChild(el);
  return el;
}
function throwCardAnim(el, destW, src, target, opts = {}) {
  if (REDUCED) return Promise.resolve();
  const { arc = 80, fromFoe = false, duration = 330 } = opts;
  const dx = src.cx - target.x, dy = src.cy - target.y;
  const s0 = Math.max(0.2, src.w / destW);
  const spin = fromFoe ? 1 : -1;
  const frames = [
    { transform: `translate(${dx}px, ${dy}px) rotate(${src.rot}deg) scale(${s0})`, opacity: fromFoe ? 0.35 : 1 },
    { offset: 0.5, transform: `translate(${dx * 0.45}px, ${dy * 0.55 - arc}px) rotate(${src.rot * 0.3 + spin * 7}deg) scale(${((s0 + 1) / 2) * 1.08})`, opacity: 1 },
    { transform: 'translate(0px, 0px) rotate(0deg) scale(1.05)', opacity: 1 },
  ];
  return el.animate(frames, { duration, easing: 'cubic-bezier(.3,.5,.4,1)', fill: 'forwards' }).finished.catch(() => {});
}
function landSquash(el, center) {
  if (REDUCED) return Promise.resolve();
  el.getAnimations().forEach(a => a.cancel());
  const anim = el.animate([
    { transform: 'translate(0,0) scale(1.09)' },
    { transform: 'translate(0,3px) scale(.955)', offset: 0.42 },
    { transform: 'translate(0,0) scale(1)' },
  ], { duration: 200, easing: 'ease-out' });
  spawnRing(center, { color: 'rgba(255,225,160,.9)', from: 0.45, to: 1.15, size: 150, duration: 320, border: 2 });
  return anim.finished.catch(() => {});
}
async function chargeFly(el) {
  if (REDUCED) return;
  const cr = el.querySelector('.card__cracks');
  if (cr) cr.animate([{ opacity: 0 }, { opacity: 0.45, offset: 0.6 }, { opacity: 1 }], { duration: 240, fill: 'forwards', easing: 'ease-in' });
  pulseFlash(el, 0.9, 230);
  shake(el, 3.5, 240);
  const anim = el.animate([
    { filter: 'brightness(1) drop-shadow(0 0 0 rgba(255,205,100,0))' },
    { filter: 'brightness(1.6) drop-shadow(0 0 18px rgba(255,210,110,.9))', offset: 0.6 },
    { filter: 'brightness(2.1) drop-shadow(0 0 26px rgba(255,230,170,1))' },
  ], { duration: 240, easing: 'ease-in' });
  await anim.finished.catch(() => {});
}
function shatterFly(el, center, typeKey, opts = {}) {
  if (!el) return;
  pulseFlash(el, 1, 150);
  spawnRing(center, { color: (TYPE_PALETTE[typeKey] || TYPE_PALETTE.attack)[2], from: 0.55, to: 1.45, size: 170, duration: 360, border: 4 });
  spawnShards(center, typeKey, opts);
  const anim = el.animate([
    { opacity: 1, transform: 'scale(1.06)', filter: 'brightness(1.6)' },
    { opacity: 0, transform: 'scale(1.2)', filter: 'brightness(2.4)' },
  ], { duration: 110, easing: 'ease-out', fill: 'forwards' });
  anim.finished.then(() => el.remove()).catch(() => {});
}
function celebrateWardEl(el) {
  if (!el || REDUCED) return;
  const c = centerOf(el);
  spawnRing(c, { color: '#8fc6ff', from: 0.55, to: 1.35, size: 160, duration: 380, border: 3 });
  el.animate([
    { filter: 'brightness(1.9) drop-shadow(0 0 20px rgba(120,190,255,.9))' },
    { filter: 'brightness(1.15) drop-shadow(0 0 10px rgba(120,190,255,.5))', offset: 0.5 },
    { filter: 'brightness(1) drop-shadow(0 0 0 rgba(120,190,255,0))' },
  ], { duration: 420, easing: 'ease-out' });
}
function wardSlotCenter(playerKey, index, count) {
  const row = wardRowSideEl(playerKey === viewerKey());
  const zc = centerOf(row);
  const total = count * WARD_W + (count - 1) * WARD_GAP;
  return { x: zc.x - total / 2 + index * (WARD_W + WARD_GAP) + WARD_W / 2, y: zc.y };
}

// ---------- render ----------
function crackOpacity(w) { return (!w.max || w.hp >= w.max) ? 0 : 0.45 + 0.55 * (1 - w.hp / w.max); }
function buildWardEl(w) {
  let def = cardDef(w.id);
  const fallback = { id: w.id || 'aegis-plate', name: 'Ward', type: 'defense', cost: 0, text: 'Block ward.', effects: [{ k: 'block', n: w.max || w.hp }], art: 'aegis' };
  if (!def) def = fallback;
  const el = buildCardEl(def, { pillValue: w.hp, cracks: crackOpacity(w), cls: 'ward-card', cost: def.cost != null ? def.cost : 0 });
  el.dataset.wardUid = w.uid;
  if (w.hp < w.max) el.classList.add(w.hp / Math.max(1, w.max) < 0.4 ? 'is-cracked-heavy' : 'is-cracked');
  return el;
}
function renderWardsFor(playerKey, g) {
  const isMe = playerKey === viewerKey();
  const row = wardRowSideEl(isMe);
  row.innerHTML = '';
  const wards = (g.players[playerKey].wards || []).slice();
  // Reconcile phantom block (legacy states) into one anonymous ward for display.
  const total = g.players[playerKey].block || 0;
  const wardTotal = wards.reduce((s, w) => s + w.hp, 0);
  if (total > wardTotal) wards.push({ uid: '__legacy', id: null, hp: total - wardTotal, max: total - wardTotal });
  wards.forEach(w => row.appendChild(buildWardEl(w)));
}
function handFan(i, n) {
  const half = n <= 1 ? 0 : [0, 5, 8, 10, 12, 14][Math.min(n, 6)] || 14;
  const ang = n <= 1 ? 0 : -half + (2 * half) * (i / (n - 1));
  return { ang, y: Math.abs(ang) * 1.55 };
}
function renderHudFor(playerKey, g) {
  const isMe = playerKey === viewerKey();
  const p = g.players[playerKey];
  const pre = isMe ? 'self' : 'foe';
  const fill = $('#' + pre + 'HpFill');
  const txt = $('#' + pre + 'HpText');
  if (fill) fill.style.width = Math.max(0, (p.hp / p.maxHp) * 100) + '%';
  if (txt) txt.innerHTML = `${Math.max(0, p.hp)} <small>/ ${p.maxHp} HP</small>`;
  const manaEl = $('#' + pre + 'Mana');
  if (manaEl) {
    const eMax = Math.max(p.energyMax || 3, p.energy, 3);
    let mana = '';
    for (let i = 0; i < eMax; i++) {
      const lit = i < p.energy;
      const gem = lit ? (isMe ? 'blue' : 'purple') : 'empty';
      mana += `<svg class="mana-gem ${isMe ? 'blue' : ''} ${lit ? '' : 'empty'}" width="20" height="20" viewBox="0 0 20 18"><use href="#gem-${gem}"/></svg>`;
    }
    mana += `<span class="mana-label">${Math.max(0, p.energy)} / ${eMax}</span>`;
    manaEl.innerHTML = mana;
  }
  const stEl = $('#' + pre + 'Status');
  if (stEl) {
    let st = '';
    if (p.vulnerable > 0) st += `<span class="status status--vuln">${p.vulnerable} Vulnerable</span>`;
    if (p.burn > 0) st += `<span class="status status--burn">${p.burn} Burn</span>`;
    if (p.weak > 0) st += `<span class="status status--weak">${p.weak} Weak</span>`;
    if (p.debt > 0) st += `<span class="status status--debt">${p.debt} Debt</span>`;
    if (p.stored > 0) st += `<span class="status status--str">+${p.stored} Stored</span>`;
    if (p.buffNextAttack > 0) st += `<span class="status status--str">+${p.buffNextAttack} Next Hit</span>`;
    if (p.mirror > 0) st += `<span class="status status--str">Mirror ${p.mirror}</span>`;
    if (p.trap) st += `<span class="status status--str">Trap Set</span>`;
    stEl.innerHTML = st;
    stEl.hidden = !st;
  }
  const shield = $('#' + pre + 'Shield');
  const num = $('#' + pre + 'WardNum');
  if (shield) shield.hidden = !(p.block > 0);
  if (num) num.textContent = p.block || 0;
}
function renderOppHand(g, foeKey) {
  const n = g.players[foeKey].hand.length;
  const wrap = $('#oppCards');
  wrap.innerHTML = '';
  const step = n > 1 ? Math.min(12, 28 / (n - 1)) : 0;
  for (let i = 0; i < n; i++) {
    const d = document.createElement('div');
    d.className = 'opp-card-back';
    const off = i - (n - 1) / 2;
    d.style.cssText = `margin:0 -6px; z-index:${i}; transform:rotate(${off * step}deg) translateY(${Math.abs(off) * 2.2}px)`;
    wrap.appendChild(d);
  }
  $('#oppHandText').textContent = `OPPONENT HAND: ${n} CARD${n === 1 ? '' : 'S'}`;
}
function renderHand(g, me) {
  const wrap = $('#playerHand');
  const mine = g.players[me];
  const canAct = g.phase !== 'ended' && g.turn === me && !g.prompt;
  const promptPick = g.prompt && (g.prompt.actor ?? g.prompt.player) === me && (g.prompt.kind === 'discardOne' || g.prompt.kind === 'cleanse');
  wrap.innerHTML = '';
  const n = mine.hand.length;
  mine.hand.forEach((inst, i) => {
    const def = cardDef(inst.id);
    if (!def) return;
    const effCost = effectiveCost(g, me, def);
    const playable = canAct && canPlay(g, me, inst.uid).ok;
    const el = buildCardEl(def, { cls: 'hand-card', cost: effCost });
    el.dataset.uid = inst.uid;
    const f = handFan(i, n);
    el.style.transform = `rotate(${f.ang}deg) translateY(${f.y}px)`;
    el.style.zIndex = i + 1;
    if (!playable && g.turn === me && !g.prompt) el.classList.add('is-unaffordable');
    if (promptPick) el.classList.add('is-promptpick');
    if (state.selectedUid === inst.uid) el.classList.add('is-selected');
    el.setAttribute('role', 'button');
    el.setAttribute('tabindex', '0');
    el.addEventListener('click', () => onHandCardClick(inst.uid, el));
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onHandCardClick(inst.uid, el); } });
    wrap.appendChild(el);
  });
  wrap.classList.toggle('is-locked', !(g.turn === me && g.phase !== 'ended') && !promptPick);
  wrap.classList.toggle('is-busy', state.busy);
}
function renderField(g) {
  const fc = $('#fieldCard');
  const hint = $('#fieldHint');
  if (g.field) {
    const def = FIELDS[g.field.id];
    fc.hidden = false;
    if (hint) hint.style.visibility = 'hidden';
    $('#fieldArt').innerHTML = `<svg viewBox="0 0 120 80"><circle cx="60" cy="40" r="30" fill="rgba(255,220,150,0.3)"/><path d="M30 58 Q60 18 90 58" fill="none" stroke="#ffe294" stroke-width="2.5"/><circle cx="60" cy="34" r="7" fill="#ffe294"/></svg>`;
    $('#fieldName').textContent = def ? def.name : g.field.name;
    $('#fieldText').textContent = def ? def.text : '';
    $('#fieldTurns').textContent = String(g.fieldTurnsLeft);
  } else {
    fc.hidden = true;
    if (hint) hint.style.visibility = (state.busy || g.phase === 'ended') ? 'hidden' : 'visible';
  }
}
function renderTurn(g, me) {
  $('#turnMain').textContent = `TURN ${g.round || 1}`;
  const foe = otherOf(me);
  let sub = "OPPONENT'S TURN";
  if (g.phase === 'ended') sub = 'DUEL OVER';
  else if (g.prompt) {
    const actor = g.prompt.actor ?? g.prompt.player;
    sub = actor === me ? 'YOUR CHOICE' : 'OPPONENT CHOOSING…';
  } else if (g.turn === me) sub = 'YOUR TURN';
  else sub = `${(state.names[foe] || 'Opponent').toUpperCase()}’S TURN`;
  $('#turnSub').textContent = sub;
  const hint = $('#fieldHint');
  if (hint && !g.field) {
    hint.textContent = g.phase === 'ended' ? '' : (g.turn === me && !g.prompt ? 'YOUR TURN — THROW A CARD ONTO THE TABLE' : (g.turn === me ? 'RESOLVE YOUR CHOICE' : "OPPONENT'S TURN…"));
    hint.style.visibility = (state.busy || g.phase === 'ended') ? 'hidden' : 'visible';
  }
  const isMyTurn = g.phase !== 'ended' && g.turn === me && !g.prompt && !state.busy;
  $('#btnEndTurn').disabled = !isMyTurn;
}
function addLogPill(kind, html, isFoe) {
  const wrap = $('#logItems');
  if (!wrap) return;
  const pill = document.createElement('div');
  pill.className = 'log-pill' + (isFoe ? ' log-pill--foe' : '');
  pill.innerHTML = `<div class="log-icon ${kind}">${LOG_ICONS[kind] || LOG_ICONS.buff}</div><span>${html}</span>`;
  wrap.prepend(pill);
  while (wrap.children.length > 4) wrap.lastElementChild.remove();
}
function seedLogFromState(g) {
  const wrap = $('#logItems');
  if (!wrap) return;
  wrap.innerHTML = '';
  const me = viewerKey();
  const log = g.log || [];
  const tail = log.slice(-4);
  tail.forEach(msg => {
    const isFoe = msg.startsWith(otherOf(me)) || msg.includes(`${otherOf(me)}`);
    addLogPill(isFoe ? 'power' : 'skill', esc(msg), isFoe);
  });
  state.lastSeenLogLen = log.length;
  state.logSeeded = true;
}
function syncLogFromState(g) {
  if (!g || !Array.isArray(g.log)) return;
  if (!state.logSeeded || state.lastSeenLogLen > g.log.length) { seedLogFromState(g); return; }
  const me = viewerKey();
  const fresh = g.log.slice(state.lastSeenLogLen);
  fresh.forEach(msg => {
    const isFoe = msg.startsWith(otherOf(me));
    const kind = msg.includes('damage') || msg.includes('takes') || msg.includes('burns') ? 'attack'
      : msg.includes('Block') || msg.includes('Ward') ? 'skill'
      : msg.includes('Field') || msg.includes('Trap') ? 'power' : 'buff';
    addLogPill(kind, esc(msg), isFoe);
  });
  state.lastSeenLogLen = g.log.length;
}
function render() {
  const g = currentView();
  if (!g) return;
  const me = viewerKey();
  const foe = otherOf(me);
  const mine = g.players[me];
  const theirs = g.players[foe];
  $('#foeName').textContent = (state.names[foe] || 'Opponent').toUpperCase();
  $('#selfName').textContent = (state.mode === 'hotseat' ? (state.names[me] || 'Player') : (state.names[me] && state.mode === 'host' ? state.names[me] : 'YOU')).toUpperCase();
  if (state.mode === 'hotseat') $('#selfName').textContent = (state.names[me] || 'Player').toUpperCase();
  else if (state.mode === 'host') $('#selfName').textContent = (state.names.A || 'YOU').toUpperCase();
  else if (state.mode === 'guest') $('#selfName').textContent = (state.names.B || 'YOU').toUpperCase();
  $('#foeWardLabel').textContent = `${(state.names[foe] || 'OPPONENT').toUpperCase()}’S WARDS`;
  $('#selfWardLabel').textContent = state.mode === 'hotseat' ? `${(state.names[me] || 'YOU').toUpperCase()}’S WARDS` : 'YOUR WARDS';
  renderHudFor(foe, g);
  renderHudFor(me, g);
  renderWardsFor(foe, g);
  renderWardsFor(me, g);
  renderOppHand(g, foe);
  renderHand(g, me);
  renderField(g);
  renderTurn(g, me);
  renderPrompt(g, me);
  renderEnd(g, me);
  $('#deckLabel').textContent = `DECK: ${mine.drawPile.length}`;
  $('#discardLabel').textContent = `ASHES: ${mine.discard.length}`;
  $('#roomTag').textContent = state.roomCode ? `Room ${state.roomCode}` : (state.mode === 'hotseat' ? 'Hotseat · same device' : '');
  syncLogFromState(g);
  const last = g.log && g.log.length ? g.log[g.log.length - 1] : '';
  const le = $('#lastEvent');
  if (le && !le.classList.contains('err')) le.textContent = last || '';
  updateTimerLabel();
}

// ---------- prompts / end ----------
function renderPrompt(g, me) {
  const ov = $('#promptOverlay');
  const pr = g.prompt;
  if (!pr) { ov.hidden = true; return; }
  const actor = pr.actor ?? pr.player;
  ov.hidden = false;
  const btns = $('#promptBtns');
  const cards = $('#promptCards');
  btns.innerHTML = '';
  cards.innerHTML = '';
  if (actor !== me) {
    $('#promptTitle').textContent = 'Opponent is choosing…';
    $('#promptBody').textContent = 'Waiting for the other player.';
    return;
  }
  if (pr.kind === 'choice') {
    $('#promptTitle').textContent = 'Your Move — choose your pain';
    $('#promptBody').textContent = 'The enemy played Your Move. Pick one.';
    pr.options.forEach((opt, i) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'overlay__btn'; b.textContent = opt.label;
      b.addEventListener('click', () => doAction({ type: 'choose', player: me, option: i }, null));
      btns.appendChild(b);
    });
  } else if (pr.kind === 'discardOne') {
    $('#promptTitle').textContent = 'Discard a card';
    $('#promptBody').textContent = 'Memory Fork: choose a card from your hand to discard.';
  } else if (pr.kind === 'cleanse') {
    $('#promptTitle').textContent = 'Ember Veil';
    $('#promptBody').textContent = 'Discard a card to cleanse 1 Burn, or continue.';
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'overlay__btn ghost'; b.textContent = 'Keep cards';
    b.addEventListener('click', () => doAction({ type: 'skipPrompt', player: me }, null));
    btns.appendChild(b);
  } else if (pr.kind === 'discover') {
    $('#promptTitle').textContent = 'Discover';
    $('#promptBody').textContent = 'Take one card from the enemy discard pile into your hand.';
    (pr.cards || []).forEach(c => {
      const def = cardDef(c.id);
      if (!def) return;
      const el = buildCardEl(def, { cost: def.cost });
      el.addEventListener('click', () => doAction({ type: 'discover', player: me, cardUid: c.uid }, el));
      cards.appendChild(el);
    });
  } else if (pr.kind === 'retrieve') {
    $('#promptTitle').textContent = 'Tide Recall';
    $('#promptBody').textContent = 'Put one card from your discard into your hand.';
    (pr.cards || []).forEach(c => {
      const def = cardDef(c.id);
      if (!def) return;
      const el = buildCardEl(def, { cost: def.cost });
      el.addEventListener('click', () => doAction({ type: 'retrieve', player: me, cardUid: c.uid }, el));
      cards.appendChild(el);
    });
  }
}
function renderEnd(g, me) {
  const ov = $('#endOverlay');
  if (g.phase !== 'ended') { ov.hidden = true; return; }
  ov.hidden = false;
  const iWon = state.mode === 'hotseat' ? false : (g.winner === me);
  $('#endTitle').textContent = state.mode === 'hotseat' ? `${state.names[g.winner] || 'Player'} wins` : (iWon ? 'Victory' : 'Defeat');
  $('#endReason').textContent = g.winReason || '';
  $('#rematchStatus').textContent = state.mode === 'hotseat' ? 'Hotseat: rematch starts a fresh duel on this device.' : '';
}

// ---------- interactions ----------
function doAction(action, sourceEl) {
  if (state.mode === 'hotseat') {
    const r = applyAction(state.game, action);
    if (!r.result.ok) { flashActionError(r.result.reason); if (sourceEl) denyCard(sourceEl); render(); return; }
    state.game = r.state;
    state.pendingEvents = r.events || [];
    state.selectedUid = null;
    animateAction(r.events || [], action, sourceEl).then(() => {
      const gg = state.game;
      state.viewingAs = gg.prompt ? (gg.prompt.actor ?? gg.prompt.player) : gg.turn;
      render();
      resetTurnTimer(true);
      if (gg.phase === 'ended') stopTimer();
    });
    return;
  }
  applyLocal(action, sourceEl);
}
function onHandCardClick(cardUid, el) {
  const g = currentView(); if (!g) return;
  const me = viewerKey();
  const actor = g.prompt ? (g.prompt.actor ?? g.prompt.player) : null;
  if (g.prompt && actor === me && (g.prompt.kind === 'discardOne' || g.prompt.kind === 'cleanse')) {
    doAction({ type: 'discardOne', player: me, cardUid }, el);
    return;
  }
  if (state.busy) return;
  if (g.turn !== me || g.phase === 'ended' || g.prompt) return;
  const inst = g.players[me].hand.find(c => c.uid === cardUid);
  const def = inst ? cardDef(inst.id) : null;
  if (!def) return;
  const chk = canPlay(g, me, cardUid);
  if (!chk.ok) { flashActionError(chk.reason); denyCard(el); render(); return; }
  state.selectedUid = cardUid;
  doAction({ type: 'play', player: me, cardUid }, el);
}
function flashActionError(reason) {
  const el = $('#lastEvent');
  if (!el) return;
  const prev = el.textContent;
  el.textContent = reason || 'Cannot do that.';
  el.classList.add('err');
  setTimeout(() => { el.classList.remove('err'); el.textContent = prev; }, 1800);
}

// ---------- event-driven animation ----------
async function animateAction(events, action, sourceEl) {
  if (REDUCED || !events || !events.length) return;
  state.busy = true;
  renderBusyLock();
  try {
    const played = events.find(e => e.type === 'cardPlayed');
    const trapSet = events.find(e => e.type === 'trapSet');
    const fieldPlayed = events.find(e => e.type === 'fieldPlayed');
    const wardAdds = events.filter(e => e.type === 'wardAdded');
    const isMePlay = action.type === 'play' && action.player === viewerKey();
    const def = played ? cardDef(played.cardId) : (trapSet ? cardDef(trapSet.cardId) : (fieldPlayed ? cardDef(fieldPlayed.cardId) : null));

    if (played || trapSet || fieldPlayed) {
      await animateThrowForEvent(events, action, sourceEl, def, isMePlay);
    }
    // Ward hits/breaks and damage floats play off re-rendered DOM after state swap,
    // but here the caller has not yet rendered the new state — animate from events
    // using pre-action DOM where possible, then let hostSendViews/render settle.
    for (const ev of events) {
      if (ev.type === 'damage' && ev.hpDmg > 0) {
        const targetKey = ev.target;
        const pos = anchorFor(targetKey, 'hp');
        floatText(`-${ev.hpDmg}`, pos, 'float--dmg', 980);
        const hud = targetKey === viewerKey() ? $('#selfHud') : $('#foeHud');
        shake(hud, 10, 360);
        flashScreen(targetKey === viewerKey()
          ? 'radial-gradient(circle at 50% 82%, rgba(255,60,50,.8), rgba(255,60,50,0) 62%)'
          : 'radial-gradient(circle at 22% 16%, rgba(255,210,130,.6), rgba(255,210,130,0) 56%)',
          targetKey === viewerKey() ? 0.42 : 0.3);
      } else if (ev.type === 'heal' && ev.amount > 0) {
        floatText(`+${ev.amount}`, anchorFor(ev.player, 'hp'), 'float--heal', 900);
      } else if (ev.type === 'burnTick' && ev.amount > 0) {
        floatText(`-${ev.amount} BURN`, anchorFor(ev.player, 'hp'), 'float--dmg', 980);
      } else if (ev.type === 'status' && ev.amount > 0) {
        const label = ev.kind === 'vulnerable' ? 'VULNERABLE' : ev.kind.toUpperCase();
        floatText(`${ev.amount > 1 ? ev.amount + ' ' : ''}${label}`, anchorFor(ev.player, 'hp'), 'float--debuff', 900, 14);
      } else if (ev.type === 'wardHit') {
        const el = findWardEl(ev.player, ev.wardUid);
        if (el) {
          pulseFlash(el, 0.95, 220);
          shake(el, 9, 340);
          floatText(`-${ev.amount}`, centerOf(el), 'float--block', 650);
        }
      } else if (ev.type === 'wardBroken') {
        const el = findWardEl(ev.player, ev.wardUid);
        const center = el ? centerOf(el) : anchorFor(ev.player, 'wards');
        if (el) shatterDomCard(el, center, 'defense', { count: 14, power: 0.9 });
        else spawnShards(center, 'defense', { count: 14, power: 0.9 });
      } else if (ev.type === 'trapTriggered') {
        const pos = anchorFor(ev.player, 'wards');
        spawnRing(pos, { color: '#7ef0e0', from: 0.4, to: 1.3, size: 170, duration: 400 });
        floatText('TRAP!', pos, 'float--buff', 900);
      } else if (ev.type === 'wardsExpired') {
        floatText('WARDS EXPIRED', anchorFor(ev.player, 'wards'), 'float--absorb', 780, -8);
      } else if (ev.type === 'wardsCleared') {
        // quiet: covered by log
      }
    }
    if (wardAdds.length && !played) {
      // trap-survival block etc.: celebrate matching wards after render by caller
    }
    if (played && played.resonance) {
      const pos = anchorFor(played.player, 'hud');
      floatText('RESONANCE!', pos, 'float--buff', 950, -20);
    }
    await sleep(120);
  } catch (e) {
    console.warn('animateAction', e);
  } finally {
    state.busy = false;
  }
}
function renderBusyLock() {
  const wrap = $('#playerHand');
  if (wrap) wrap.classList.toggle('is-busy', state.busy);
  const btn = $('#btnEndTurn');
  if (btn) btn.disabled = true;
  const hint = $('#fieldHint');
  if (hint) hint.style.visibility = 'hidden';
}
function findWardEl(playerKey, wardUid) {
  const row = wardRowSideEl(playerKey === viewerKey());
  return row.querySelector(`[data-ward-uid="${wardUid}"]`);
}
function shatterDomCard(el, center, typeKey, opts = {}) {
  if (!el) return;
  pulseFlash(el, 1, 150);
  el.animate([
    { opacity: 1, transform: el.style.transform || 'scale(1)', filter: 'brightness(1.6)' },
    { opacity: 0, filter: 'brightness(2.4)' },
  ], { duration: 160, fill: 'forwards', easing: 'ease-out' });
  spawnRing(center, { color: (TYPE_PALETTE[typeKey] || TYPE_PALETTE.attack)[2], from: 0.55, to: 1.45, size: 170, duration: 360, border: 4 });
  spawnShards(center, typeKey, opts);
}
async function animateThrowForEvent(events, action, sourceEl, def, isMePlay) {
  if (!def) return;
  const played = events.find(e => e.type === 'cardPlayed');
  const trapSet = events.find(e => e.type === 'trapSet');
  const fieldPlayed = events.find(e => e.type === 'fieldPlayed');
  const actorKey = played ? played.player : (trapSet ? trapSet.player : fieldPlayed.player);
  const fromFoe = actorKey !== viewerKey();
  const src = sourceEl ? captureHandSource(sourceEl) : (fromFoe ? oppSource() : oppSource());
  const isField = !!fieldPlayed || (def.effects || []).some(fx => fx.k === 'field');
  const isDefenseBlock = def.type === 'defense' && !def.trap && events.some(e => e.type === 'wardAdded' && e.player === actorKey);

  if (def.trap || trapSet) {
    const target = fromFoe ? anchorFor(actorKey, 'wards') : wardSlotCenter(actorKey, 0, 1);
    const clone = createFlyCard(def, 90, target, { pillValue: '?' });
    await throwCardAnim(clone, 90, src, target, { arc: 60, fromFoe });
    await landSquash(clone, target);
    clone.remove();
    floatText('TRAP SET', target, 'float--buff', 800);
    return;
  }
  if (isDefenseBlock) {
    // Throw onto the owner's ward line; the newest ward index derives from events order.
    const adds = events.filter(e => e.type === 'wardAdded' && e.player === actorKey);
    // Existing ward count is still pre-render; use current DOM count as base.
    const row = wardRowSideEl(actorKey === viewerKey());
    const baseCount = row.children.length;
    for (let i = 0; i < adds.length; i++) {
      const target = wardSlotCenter(actorKey, baseCount + i, baseCount + adds.length);
      const clone = createFlyCard(def, WARD_W, target, { pillValue: adds[i].amount });
      await throwCardAnim(clone, WARD_W, src, target, { arc: 70, fromFoe });
      await landSquash(clone, target);
      clone.remove();
      const real = row.querySelector(`[data-ward-uid="${adds[i].wardUid}"]`);
      if (real) celebrateWardEl(real);
      floatText(`+${adds[i].amount} WARD`, target, 'float--block', 800);
      await sleep(90);
    }
    // Non-block defense effects (heal/burn) still resolve via damage/heal floats below.
    if (def.id === 'aegis-plate' || events.some(e => e.type === 'damage')) return;
    if (!events.some(e => e.type === 'damage' || e.type === 'heal' || e.type === 'status')) return;
    // otherwise fall through to a table throw so heal/status reads clearly
    if (!(def.effects || []).some(fx => fx.k === 'damage' || fx.k === 'heal' || fx.k === 'burn')) return;
  }
  if (isField) {
    const fieldC = centerOf($('#field'));
    const clone = createFlyCard(def, FIELD_W, fieldC);
    await throwCardAnim(clone, FIELD_W, src, fieldC, { arc: 95, fromFoe });
    await landSquash(clone, fieldC);
    await sleep(140);
    const ringC = fieldC;
    spawnRing(ringC, { color: '#ffe08a', from: 0.4, to: 1.4, size: 200, duration: 420 });
    floatText('FIELD!', ringC, 'float--buff', 900, -40);
    clone.remove();
    return;
  }
  // Default: throw to centre, crack-charge, shatter.
  const fieldC = centerOf($('#field'));
  const clone = createFlyCard(def, FIELD_W, fieldC);
  await throwCardAnim(clone, FIELD_W, src, fieldC, { arc: 95, fromFoe });
  await landSquash(clone, fieldC);
  await sleep(150);
  await chargeFly(clone);
  shatterFly(clone, fieldC, def.type, { count: def.type === 'attack' ? 18 : 12, power: def.type === 'attack' ? 1.1 : 0.8 });
  if (def.type === 'attack') {
    const targetKey = otherOf(actorKey);
    const t = state.game && state.game.players[targetKey];
    const impact = anchorFor(targetKey, t && (t.wards || []).length ? 'wards' : 'hp');
    spawnBolt(fieldC, impact, fromFoe ? '#c084fc' : '#ffb14a');
    await sleep(175);
  }
}
async function playThrowAnimation(action, sourceEl) {
  // Guest optimistic throw (no events yet): fire the card to the table/ward line.
  const g = currentView();
  if (!g) return;
  const me = viewerKey();
  const inst = g.players[me].hand.find(c => c.uid === action.cardUid);
  const def = inst ? cardDef(inst.id) : null;
  if (!def || !sourceEl) return;
  const src = captureHandSource(sourceEl);
  const isField = (def.effects || []).some(fx => fx.k === 'field');
  if (def.type === 'defense' && !def.trap && !isField) {
    const count = (g.players[me].wards || []).length;
    const target = wardSlotCenter(me, count, count + 1);
    const clone = createFlyCard(def, WARD_W, target);
    await throwCardAnim(clone, WARD_W, src, target, { arc: 70 });
    await landSquash(clone, target);
    clone.remove();
    return;
  }
  const fieldC = centerOf($('#field'));
  const clone = createFlyCard(def, FIELD_W, fieldC);
  await throwCardAnim(clone, FIELD_W, src, fieldC, { arc: 95 });
  await landSquash(clone, fieldC);
  await sleep(140);
  await chargeFly(clone);
  shatterFly(clone, fieldC, def.type, { count: 14, power: 1 });
}
function animateIncomingState(prev, next, events) {
  // Guest path: authoritative render first, then replay floats/shatters on fresh DOM.
  render();
  if (!events || !events.length || REDUCED) return;
  (async () => {
    state.busy = true;
    renderBusyLock();
    try {
      for (const ev of events) {
        if (ev.type === 'damage' && ev.hpDmg > 0) {
          const pos = anchorFor(ev.target, 'hp');
          floatText(`-${ev.hpDmg}`, pos, 'float--dmg', 980);
          const hud = ev.target === viewerKey() ? $('#selfHud') : $('#foeHud');
          shake(hud, 10, 360);
          flashScreen(ev.target === viewerKey()
            ? 'radial-gradient(circle at 50% 82%, rgba(255,60,50,.8), rgba(255,60,50,0) 62%)'
            : 'radial-gradient(circle at 22% 16%, rgba(255,210,130,.6), rgba(255,210,130,0) 56%)',
            ev.target === viewerKey() ? 0.42 : 0.3);
          spawnBolt(centerOf($('#field')), pos, ev.attacker === viewerKey() ? '#ffb14a' : '#c084fc');
        } else if (ev.type === 'heal' && ev.amount > 0) {
          floatText(`+${ev.amount}`, anchorFor(ev.player, 'hp'), 'float--heal', 900);
        } else if (ev.type === 'burnTick' && ev.amount > 0) {
          floatText(`-${ev.amount} BURN`, anchorFor(ev.player, 'hp'), 'float--dmg', 980);
        } else if (ev.type === 'status' && ev.amount > 0) {
          const label = ev.kind === 'vulnerable' ? 'VULNERABLE' : ev.kind.toUpperCase();
          floatText(`${ev.amount > 1 ? ev.amount + ' ' : ''}${label}`, anchorFor(ev.player, 'hp'), 'float--debuff', 900, 14);
        } else if (ev.type === 'wardHit') {
          const el = findWardEl(ev.player, ev.wardUid);
          if (el) { pulseFlash(el, 0.95, 220); shake(el, 9, 340); floatText(`-${ev.amount}`, centerOf(el), 'float--block', 650); }
        } else if (ev.type === 'wardBroken') {
          const el = findWardEl(ev.player, ev.wardUid);
          const center = el ? centerOf(el) : anchorFor(ev.player, 'wards');
          spawnShards(center, 'defense', { count: 14, power: 0.9 });
          spawnRing(center, { color: '#75b4f0', from: 0.55, to: 1.45, size: 170, duration: 360, border: 4 });
        } else if (ev.type === 'wardAdded') {
          const el = findWardEl(ev.player, ev.wardUid);
          if (el) celebrateWardEl(el);
        } else if (ev.type === 'trapTriggered') {
          floatText('TRAP!', anchorFor(ev.player, 'wards'), 'float--buff', 900);
        } else if (ev.type === 'wardsExpired') {
          floatText('WARDS EXPIRED', anchorFor(ev.player, 'wards'), 'float--absorb', 780, -8);
        } else if (ev.type === 'cardPlayed' && ev.resonance) {
          floatText('RESONANCE!', anchorFor(ev.player, 'hud'), 'float--buff', 950, -20);
        } else if (ev.type === 'fieldPlayed') {
          floatText('FIELD!', centerOf($('#field')), 'float--buff', 900, -40);
        }
      }
      await sleep(150);
    } finally {
      state.busy = false;
      render();
    }
  })();
}

// ---------- timer ----------
function resetTurnTimer(force = false) {
  const g = currentView(); if (!g || g.phase === 'ended') return;
  if (state.mode === 'host' || state.mode === 'hotseat') {
    state.turnDeadline = Date.now() + TURN_SECONDS * 1000;
    if (state.mode === 'host') broadcastViewB();
  }
  ensureTimerLoop();
}
function ensureTimerLoop() {
  if (state.timerId) return;
  state.timerId = setInterval(() => {
    const g = currentView();
    updateTimerLabel();
    if (!g || g.phase === 'ended' || !state.turnDeadline) return;
    if (Date.now() < state.turnDeadline) return;
    if (state.mode === 'host' || state.mode === 'hotseat') {
      if (state.game.prompt) { state.turnDeadline = Date.now() + 5000; return; }
      const cur = state.game.turn;
      const r = applyAction(state.game, { type: 'endTurn', player: cur });
      if (r.result.ok) {
        state.game = r.state;
        state.pendingEvents = r.events || [];
        state.selectedUid = null;
        if (state.mode === 'hotseat') {
          const gg = state.game;
          state.viewingAs = gg.prompt ? (gg.prompt.actor ?? gg.prompt.player) : gg.turn;
          render(); resetTurnTimer(true);
        } else {
          hostSendViews();
        }
      } else {
        state.turnDeadline = Date.now() + 5000;
      }
    }
  }, 250);
}
function stopTimer() {
  if (state.timerId) { clearInterval(state.timerId); state.timerId = null; }
  const t = $('#timerText'); if (t) t.textContent = '—';
}
function updateTimerLabel() {
  const el = $('#timerText');
  const wrap = $('#timerWrap');
  if (!el) return;
  if (!state.turnDeadline) { el.textContent = '45s'; return; }
  const left = Math.max(0, Math.ceil((state.turnDeadline - Date.now()) / 1000));
  el.textContent = `${left}s`;
  if (wrap) wrap.classList.toggle('low', left <= 10);
}

// ---------- rematch ----------
function maybeStartRematch() {
  if (state.mode === 'hotseat') { startGame(); return; }
  if (state.rematch.A && state.rematch.B) {
    if (state.mode === 'host') {
      state.rematch = { A: false, B: false };
      startGame();
    }
  }
}

// ---------- stage scaling ----------
function rescaleStage() {
  const stage = $('#stage');
  if (!stage) return;
  const s = Math.min(window.innerWidth / STAGE_W, window.innerHeight / STAGE_H);
  stage.style.transform = `translate(-50%, -50%) scale(${s})`;
}
function dealHandIn() {
  if (REDUCED) return;
  const wrap = $('#playerHand');
  if (!wrap) return;
  const cards = [...wrap.children];
  cards.forEach((el, i) => {
    el.animate([
      { opacity: 0, translate: '0 80px' },
      { opacity: 1, translate: '0 0' },
    ], { duration: 320, delay: 60 + i * 65, easing: 'cubic-bezier(.2,.8,.3,1)', fill: 'backwards' });
  });
}

// ---------- wire up ----------
function init() {
  renderPlatePick();
  rescaleStage();
  window.addEventListener('resize', rescaleStage);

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

  $('#btnHotseat').addEventListener('click', () => { startHotseat(); setTimeout(dealHandIn, 30); });

  $('#btnEndTurn').addEventListener('click', () => {
    const g = currentView(); if (!g) return;
    if (state.busy) return;
    doAction({ type: 'endTurn', player: viewerKey() }, null);
  });
  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space') {
      const tag = (document.activeElement && document.activeElement.tagName) || '';
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
      const g = currentView();
      if (!g || $('#duel').hidden || state.busy) return;
      e.preventDefault();
      doAction({ type: 'endTurn', player: viewerKey() }, null);
    }
  });

  const toggleRules = () => { const b = $('#rulesBox'); b.hidden = !b.hidden; };
  $('#btnRules').addEventListener('click', toggleRules);
  const rh = $('#btnRulesHud'); if (rh) rh.addEventListener('click', toggleRules);
  const lh = $('#btnLeaveHud'); if (lh) lh.addEventListener('click', () => leaveToLobby(true));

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
  state.rematch = { A: false, B: false }; state.selectedUid = null; state.busy = false; state.logSeeded = false;
  const ov = $('#promptOverlay'); if (ov) ov.hidden = true;
  const eo = $('#endOverlay'); if (eo) eo.hidden = true;
  $('#duel').hidden = true; $('#lobby').hidden = false;
  $('#roomOut').hidden = true;
  $('#hostStatus').textContent = '';
  $('#joinStatus').textContent = '';
  renderPlatePick();
}

init();
