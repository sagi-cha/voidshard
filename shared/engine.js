// Voidshard rules engine. Pure functions over a serializable state object.
// applyAction(state, action) -> { state, events, result }
// Host-authoritative: host runs engine, sends filtered views to guest.

import { CARD_BY_ID, DECKS, FIELDS } from './cards.js';

let UID = 1;
export const uid = () => 'c' + (UID++);
export function resetUids(n = 1) { UID = n; }
export function seedUidsFrom(state) {
  if (!state || !state.players) return;
  let max = 0;
  const scan = (arr) => arr && arr.forEach(x => { const m = /^c(\d+)$/.exec(x.uid || ''); if (m) max = Math.max(max, +m[1]); });
  for (const p of Object.values(state.players)) {
    scan(p.hand); scan(p.drawPile); scan(p.discard); scan(p.echoQueue); scan(p.consumed);
    if (p.trap) scan([p.trap]);
  }
  if (max + 1 > UID) UID = max + 1;
}

function shuffle(a, rng) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function mulberry(seed) {
  return function () {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function freshPlayer(plate) {
  return {
    plate, hp: 30, maxHp: 30, block: 0, burn: 0, weak: 0, vulnerable: 0,
    debt: 0, stored: 0, energy: 3, energyMax: 3,
    wardStatus: false, mirror: 0, buffNextAttack: 0, hitLastTurn: false,
    trap: null, trapArmedTurn: null,
    drawPile: [], hand: [], discard: [], echoQueue: [], consumed: [],
    cardsPlayedThisTurn: { attack: 0, defense: 0, special: 0 },
    resonanceUsed: { attack: false, defense: false, special: false },
    lastPlayedCardId: null, lastEnemyPlayedId: null, justHit: false,
    wentFirst: false,
  };
}

export function newGame({ plateA, plateB, firstPlayer = 'A', seed = 1 }) {
  const rand = mulberry(seed);
  const mk = (plate) => {
    const p = freshPlayer(plate);
    p.drawPile = shuffle(DECKS[plate].map(id => ({ uid: uid(), id })), rand);
    return p;
  };
  const second = other(firstPlayer);
  const st = {
    players: { A: mk(plateA), B: mk(plateB) },
    turn: firstPlayer, firstPlayer, secondPlayer: second,
    round: 1, phase: 'playing', winner: null, winReason: null,
    field: null, fieldTurnsLeft: 0, fieldOwner: null,
    prompt: null, log: [], turnCount: 0,
  };
  P(st, firstPlayer).wentFirst = true;
  drawCards(st, 'A', 5);
  drawCards(st, 'B', 5);
  log(st, `Game started. ${plateA} vs ${plateB}. ${firstPlayer} goes first.`);
  beginTurn(st, firstPlayer, true);
  return st;
}

export function clone(state) { return JSON.parse(JSON.stringify(state)); }
const other = (p) => p === 'A' ? 'B' : 'A';
const P = (st, p) => st.players[p];
const E = (st, p) => st.players[other(p)];
function log(st, msg) { st.log.push(msg); }

export function drawCards(st, who, n) {
  const p = P(st, who);
  for (let i = 0; i < n; i++) {
    if (p.drawPile.length === 0) {
      if (p.discard.length === 0) break;
      p.drawPile = shuffle(p.discard.splice(0), Math.random);
    }
    p.hand.push(p.drawPile.pop());
  }
}
function discardCard(st, who, cardUid) {
  const p = P(st, who); const i = p.hand.findIndex(c => c.uid === cardUid);
  if (i < 0) return null;
  const [c] = p.hand.splice(i, 1); p.discard.push(c); return c;
}
function randomDiscard(st, who) {
  const p = P(st, who); if (!p.hand.length) return null;
  return discardCard(st, who, p.hand[Math.floor(Math.random() * p.hand.length)].uid);
}

// ---------- derived numbers ----------
export function fieldAttackBonus(st) {
  return st.field && st.field.id === 'ember-veil' ? 1 : 0;
}
export function effectiveCost(st, playerKey, def) {
  let c = def.cost;
  if (def.type === 'attack' && st.field && st.field.id === 'quicksand' && st.fieldOwner !== playerKey) c += 1;
  return c;
}

export function checkWin(st) {
  for (const k of ['A', 'B']) {
    if (P(st, k).hp <= 0) {
      st.phase = 'ended'; st.winner = other(k);
      st.winReason = `${P(st, k).plate} ran out of HP`;
      return true;
    }
  }
  return st.phase === 'ended';
}

// ---------- damage / block / statuses ----------
function applyStatus(st, target, kind, n) {
  const t = P(st, target);
  if ((kind === 'burn' || kind === 'weak' || kind === 'vulnerable') && t.wardStatus) {
    t.wardStatus = false; log(st, `${target}\u2019s Phase Coat blocked ${kind}.`); return;
  }
  t[kind] = (t[kind] || 0) + n;
  log(st, `${target} gains ${n} ${kind}.`);
}
function dealDamage(st, attacker, target, amount, opts = {}) {
  const t = P(st, target); const a = attacker ? P(st, attacker) : null;
  let dmg = amount;
  if (!opts.trueDmg) {
    if (a && a.weak > 0) dmg = Math.floor(dmg * 0.75);
    if (t.vulnerable > 0) dmg = Math.floor(dmg * 1.5);
    dmg += fieldAttackBonus(st);
  }
  const blocked = Math.min(t.block, dmg);
  t.block -= blocked; const hpDmg = dmg - blocked;
  t.hp -= hpDmg;
  if (hpDmg > 0) t.justHit = true;
  log(st, `${target} takes ${dmg} damage${blocked ? ` (${blocked} blocked)` : ''}.`);
  if (attacker && !opts.noMirror && t.mirror > 0 && amount > 0) {
    const mir = t.mirror; t.mirror = 0;
    log(st, `${target} reflects ${mir} damage.`);
    const ap = P(st, attacker); const mb = Math.min(ap.block, mir); ap.block -= mb; ap.hp -= (mir - mb);
    if (mir - mb > 0) ap.justHit = true;
  }
  return { dmg, blocked, hpDmg };
}
function heal(st, who, n) {
  const p = P(st, who); const real = Math.min(n, p.maxHp - p.hp); p.hp += real;
  if (real) log(st, `${who} heals ${real}.`);
}

// ---------- turn lifecycle ----------
export function beginTurn(st, who, first = false) {
  const p = P(st, who);
  st.turnCount++;
  if (p.burn > 0) {
    p.hp -= p.burn; log(st, `${who} burns for ${p.burn}.`);
    p.burn = Math.max(0, p.burn - 1);
    checkWin(st); if (st.phase === 'ended') return;
  }
  if (p.weak > 0) p.weak--;
  if (p.vulnerable > 0) p.vulnerable--;
  p.block = 0;
  p.energyMax = 3;
  let energy = 3 - p.debt; p.debt = 0;
  energy += p.stored; p.stored = 0;
  p.energy = Math.max(0, energy);
  p.cardsPlayedThisTurn = { attack: 0, defense: 0, special: 0 };
  p.resonanceUsed = { attack: false, defense: false, special: false };
  p.buffNextAttack = 0;
  while (p.echoQueue.length) { p.hand.push(p.echoQueue.shift()); log(st, `${who}\u2019s Echo card returns.`); }
  drawCards(st, who, 5);
  if (st.field) {
    st.fieldTurnsLeft--;
    if (st.fieldTurnsLeft <= 0) { log(st, `Field ${st.field.name} fades.`); st.field = null; st.fieldOwner = null; }
  }
  if (p.trap && p.trapArmedTurn !== null && st.turnCount > p.trapArmedTurn + 2) {
    p.block += 8; log(st, `${who}\u2019s trap survived: +8 Block. Trap used.`);
    p.discard.push(p.trap); p.trap = null; p.trapArmedTurn = null;
  }
  if (st.round >= 11) {
    const dmg = st.round - 10;
    p.hp -= dmg; log(st, `Collapse: ${who} loses ${dmg} HP.`);
    checkWin(st); if (st.phase === 'ended') return;
  }
  log(st, `Turn: ${who} (round ${st.round}). Energy ${p.energy}.`);
  st.turn = who;
}

export function endTurn(st, who) {
  if (st.phase === 'ended') return;
  if (st.prompt) return;
  const p = P(st, who); const o = other(who);
  P(st, o).hitLastTurn = p.justHit;
  p.justHit = false;
  p.hitLastTurn = false;
  while (p.hand.length) p.discard.push(p.hand.pop());
  if (who === st.secondPlayer) st.round++;
  beginTurn(st, o);
  checkWin(st);
}

// ---------- card play ----------
function findCard(p, cardUid) { return p.hand.find(c => c.uid === cardUid); }

export function canPlay(st, who, cardUid) {
  const p = P(st, who); const card = findCard(p, cardUid);
  if (!card) return { ok: false, reason: 'Card not in hand' };
  const def = CARD_BY_ID[card.id];
  if (!def) return { ok: false, reason: 'Unknown card' };
  if (st.phase === 'ended') return { ok: false, reason: 'Game over' };
  if (st.prompt) return { ok: false, reason: 'Resolve the pending choice first' };
  if (st.turn !== who) return { ok: false, reason: 'Not your turn' };
  if (def.trap) {
    if (p.trap) return { ok: false, reason: 'Trap slot occupied' };
    return { ok: true };
  }
  const cost = effectiveCost(st, who, def);
  if (p.energy < cost) return { ok: false, reason: `Needs ${cost} Energy` };
  return { ok: true };
}

export function playCard(st, who, cardUid) {
  const p = P(st, who); const foe = other(who); const e = P(st, foe);
  const inst = findCard(p, cardUid);
  if (!inst) return { ok: false, reason: 'Card not in hand' };
  const def = CARD_BY_ID[inst.id];
  const chk = canPlay(st, who, cardUid);
  if (!chk.ok) return { ok: false, reason: chk.reason };

  p.hand = p.hand.filter(c => c.uid !== cardUid);
  const cost = effectiveCost(st, who, def);
  const wasTrap = !!def.trap;
  if (!wasTrap) p.energy -= cost;

  if (wasTrap) {
    p.trap = { uid: inst.uid, id: inst.id };
    p.trapArmedTurn = st.turnCount;
    log(st, `${who} set a face-down trap.`);
    registerPlay(st, who, def);
    checkWin(st);
    return { ok: true };
  }

  const typeKey = def.type;
  const isSecond = p.cardsPlayedThisTurn[typeKey] > 0 && !p.resonanceUsed[typeKey];
  let resonance = false;
  if (isSecond) { resonance = true; p.resonanceUsed[typeKey] = true; }
  log(st, `${who} plays ${def.name}${resonance ? ' (Resonance!)' : ''}.`);
  registerPlay(st, who, def);

  const ctx = { attacker: who, defender: foe, resonance, def, inst, brokeBlock: false, blockAtStart: e.block, buffConsumed: false };
  applyEffects(st, who, def, ctx);

  if (resonance) {
    if (typeKey === 'defense') { p.block += 4; log(st, 'Resonance: +4 Block.'); }
    else if (typeKey === 'special') { drawCards(st, who, 1); log(st, 'Resonance: draw 1.'); }
    // attack resonance handled inside damage
  }

  if (def.type === 'attack' && st.phase !== 'ended') {
    const ep = E(st, who);
    if (ep.trap) resolveTrapTrigger(st, foe, who);
  }

  if (def.consumed) p.consumed.push(inst);
  else if (def.echo) p.echoQueue.push(inst);
  else p.discard.push(inst);

  if (st.field && st.field.id === 'ember-veil' && st.fieldOwner === who && p.burn > 0 && p.hand.length > 0 && !st.prompt) {
    st.prompt = { kind: 'cleanse', player: who };
  }

  checkWin(st);
  return { ok: true };
}

function registerPlay(st, who, def) {
  const p = P(st, who);
  p.cardsPlayedThisTurn[def.type]++;
  p.lastPlayedCardId = def.id;
  E(st, who).lastEnemyPlayedId = def.id;
}

function resolveTrapTrigger(st, trapOwner, attacker) {
  const tp = P(st, trapOwner);
  if (!tp.trap) return;
  log(st, `${trapOwner}\u2019s trap triggers!`);
  tp.discard.push(tp.trap); tp.trap = null; tp.trapArmedTurn = null;
  dealDamageLight(st, trapOwner, attacker, 4);
  tp.block += 5; log(st, `${trapOwner} gains 5 Block from trap.`);
}
function dealDamageLight(st, attacker, target, amount) {
  const t = P(st, target); const a = P(st, attacker);
  let dmg = amount;
  if (a.weak > 0) dmg = Math.floor(dmg * 0.75);
  if (t.vulnerable > 0) dmg = Math.floor(dmg * 1.5);
  const blocked = Math.min(t.block, dmg); t.block -= blocked; const hp = dmg - blocked; t.hp -= hp;
  if (hp > 0) t.justHit = true;
  log(st, `${target} takes ${dmg} trap damage${blocked ? ` (${blocked} blocked)` : ''}.`);
  return { dmg, blocked, hpDmg: hp };
}

function applyEffects(st, who, def, ctx) {
  const p = P(st, who); const foe = ctx.defender; const e = P(st, foe);
  const resonanceAtk = ctx.resonance && def.type === 'attack';

  for (const fx of def.effects || []) {
    switch (fx.k) {
      case 'damage': {
        const times = fx.times || 1;
        for (let i = 0; i < times; i++) {
          let amt = fx.n;
          if (resonanceAtk && i === 0) amt += 3;
          if (p.buffNextAttack > 0 && !ctx.buffConsumed) { amt += p.buffNextAttack; ctx.buffConsumed = true; }
          const before = e.block;
          const r = dealDamage(st, who, foe, amt);
          if (!ctx.brokeBlock && before > 0 && e.block === 0) ctx.brokeBlock = true;
          checkWin(st); if (st.phase === 'ended') break;
        }
        break;
      }
      case 'forgeBreak': {
        if (ctx.blockAtStart > 0 && e.block === 0) { dealDamage(st, who, foe, fx.n); log(st, 'Forge: block broken, bonus damage.'); }
        break;
      }
      case 'burn': applyStatus(st, foe, 'burn', fx.n); break;
      case 'weak': applyStatus(st, foe, 'weak', fx.n); break;
      case 'vulnerable': applyStatus(st, foe, 'vulnerable', fx.n); break;
      case 'block': p.block += fx.n; break;
      case 'blockIfHit': if (p.hitLastTurn) { p.block += fx.n; log(st, `${who} was hit last turn: +${fx.n} Block.`); } break;
      case 'heal': heal(st, who, fx.n); break;
      case 'selfDamage': p.hp -= fx.n; log(st, `${who} loses ${fx.n} HP.`); break;
      case 'draw': drawCards(st, who, fx.n); break;
      case 'drawDiscard': drawCards(st, who, fx.draw); st.prompt = { kind: 'discardOne', player: who, count: fx.discard }; break;
      case 'borrow': {
        if (fx.loseHp) p.hp -= fx.loseHp;
        if (fx.gainEnergy) p.energy += fx.gainEnergy;
        if (fx.debt) p.debt += fx.debt;
        log(st, `${who} borrows energy${fx.debt ? `, +${fx.debt} Debt` : ''}.`);
        if (fx.draw) drawCards(st, who, fx.draw);
        break;
      }
      case 'stored': p.stored += fx.n; break;
      case 'debtEnemy': e.debt += fx.n; log(st, `${foe} gains ${fx.n} Debt.`); break;
      case 'buffNextAttack': p.buffNextAttack += fx.n; break;
      case 'mirror': p.mirror += fx.n; break;
      case 'wardStatus': p.wardStatus = true; break;
      case 'cleanse': {
        if (fx.what === 'burn') { const r = p.burn; p.burn = 0; log(st, `${who} cleanses ${r} Burn.`); }
        if (fx.what === 'allSelf') { p.burn = 0; p.weak = 0; p.vulnerable = 0; log(st, `${who} cleanses all statuses.`); }
        break;
      }
      case 'burnToBlock': {
        const stacks = Math.min(p.burn, fx.stacks); p.burn -= stacks;
        if (stacks > 0) { p.block += fx.block * stacks; log(st, `${who} converts ${stacks} Burn into ${fx.block * stacks} Block.`); }
        else log(st, `${who} has no Burn to convert.`);
        break;
      }
      case 'stripBlock': { const r = Math.min(e.block, fx.n); e.block -= r; log(st, `Stripped ${r} Block.`); break; }
      case 'enemyDiscardRandom': { const c = randomDiscard(st, foe); if (c) log(st, `${foe} discards ${CARD_BY_ID[c.id].name} randomly.`); break; }
      case 'copyEnemyBlock': { p.block += e.block; log(st, `${who} copies ${e.block} Block.`); break; }
      case 'removeAllBlock': { p.block = 0; e.block = 0; log(st, 'All Block removed.'); break; }
      case 'field': {
        st.field = FIELDS[fx.id]; st.fieldTurnsLeft = fx.turns; st.fieldOwner = who;
        log(st, `Field active: ${st.field.name} (${fx.turns} turns).`);
        break;
      }
      case 'retrieve': {
        if (p.discard.length) st.prompt = { kind: 'retrieve', player: who, cards: p.discard.map(c => ({ uid: c.uid, id: c.id })) };
        else log(st, 'Discard is empty.');
        break;
      }
      case 'replayLastAttack': {
        const lastId = findLastAttackId(st, who);
        if (lastId) {
          const ld = CARD_BY_ID[lastId];
          const total = (ld.effects || []).filter(x => x.k === 'damage').reduce((s, x) => s + x.n * (x.times || 1), 0);
          const half = Math.max(1, Math.floor(total / 2));
          dealDamage(st, who, foe, half);
          log(st, `Rematch replays ${ld.name} for ${half}.`);
        } else log(st, 'No previous Attack to replay.');
        break;
      }
      case 'copyEnemyLast': {
        const lastId = e.lastPlayedCardId;
        if (lastId && lastId !== 'loaded-echo') {
          const ld = CARD_BY_ID[lastId];
          for (const ex of ld.effects || []) {
            if (ex.k === 'damage') dealDamage(st, who, foe, ex.n);
            if (ex.k === 'block') p.block += ex.n;
            if (ex.k === 'burn') applyStatus(st, foe, 'burn', ex.n);
            if (ex.k === 'weak') applyStatus(st, foe, 'weak', ex.n);
            if (ex.k === 'vulnerable') applyStatus(st, foe, 'vulnerable', ex.n);
            checkWin(st); if (st.phase === 'ended') break;
          }
          log(st, `Loaded Echo copies ${ld.name}.`);
        } else log(st, 'Nothing to copy.');
        break;
      }
      case 'debtDamage': {
        const amt = fx.base + fx.per * p.debt;
        dealDamage(st, who, foe, amt); log(st, `Debt Collector hits for ${amt}.`);
        break;
      }
      case 'clearDebt': p.debt = 0; break;
      case 'enemyChoice': {
        st.prompt = { kind: 'choice', player: foe, byPlayer: who, options: fx.options };
        break;
      }
      case 'discoverEnemyDiscard': {
        const pool = shuffle([...e.discard], Math.random).slice(0, 3);
        if (!pool.length) log(st, 'Enemy discard is empty.');
        else st.prompt = { kind: 'discover', player: who, cards: pool.map(c => ({ uid: c.uid, id: c.id })) };
        break;
      }
      case 'giveJunk': {
        e.hand.push({ uid: uid(), id: 'junk' }); log(st, `${foe} receives Junk in hand.`);
        break;
      }
      case 'hardReset': {
        for (const k of ['A', 'B']) {
          const q = P(st, k); q.block = 0; q.burn = 0; q.weak = 0; q.vulnerable = 0; q.mirror = 0; q.wardStatus = false;
          while (q.hand.length) q.discard.push(q.hand.pop());
          drawCards(st, k, 5);
        }
        log(st, 'Hard Reset: boards cleared. Both draw 5.');
        break;
      }
      case 'discardSelf': log(st, `${who} discards Junk.`); break;
      default: log(st, `Unhandled effect ${fx.k}`);
    }
    checkWin(st); if (st.phase === 'ended') break;
  }
  if (ctx.buffConsumed) p.buffNextAttack = 0;
}

function findLastAttackId(st, who) {
  const p = P(st, who);
  const pools = [...p.consumed, ...p.echoQueue, ...p.discard];
  for (let i = pools.length - 1; i >= 0; i--) {
    const d = CARD_BY_ID[pools[i].id];
    if (d && d.type === 'attack' && pools[i].id !== 'rematch') return pools[i].id;
  }
  if (p.lastPlayedCardId && CARD_BY_ID[p.lastPlayedCardId]?.type === 'attack') return p.lastPlayedCardId;
  return null;
}

// ---------- prompts ----------
export function resolvePrompt(st, action) {
  const pr = st.prompt; if (!pr) return { ok: false, reason: 'No prompt' };
  if (action.type === 'choose') {
    if (pr.kind !== 'choice' || action.player !== pr.player) return { ok: false, reason: 'Not your choice' };
    const opt = pr.options[action.option];
    if (!opt) return { ok: false, reason: 'Bad option' };
    const me = P(st, pr.player);
    if (opt.fx === 'discardRandom') { const c = randomDiscard(st, pr.player); if (c) log(st, `${CARD_BY_ID[c.id].name} discarded by choice.`); }
    if (opt.fx === 'debt') { me.debt += opt.n; log(st, `${pr.player} gains ${opt.n} Debt.`); }
    st.prompt = null; checkWin(st); return { ok: true };
  }
  if (action.type === 'discardOne') {
    if (!['discardOne', 'cleanse'].includes(pr.kind) || action.player !== pr.player) return { ok: false, reason: 'Bad discard' };
    const c = discardCard(st, pr.player, action.cardUid);
    if (!c) return { ok: false, reason: 'Card not in hand' };
    if (pr.kind === 'cleanse') {
      const p = P(st, pr.player); const gone = Math.min(1, p.burn); p.burn -= gone;
      log(st, `Discarded ${CARD_BY_ID[c.id].name} to cleanse ${gone} Burn.`);
      st.prompt = null;
    } else {
      pr.count--;
      if (pr.count <= 0 || P(st, pr.player).hand.length === 0) st.prompt = null;
    }
    checkWin(st); return { ok: true };
  }
  if (action.type === 'skipPrompt') {
    if (pr.kind !== 'cleanse' || action.player !== pr.player) return { ok: false, reason: 'Cannot skip' };
    st.prompt = null; return { ok: true };
  }
  if (action.type === 'discover') {
    if (pr.kind !== 'discover' || action.player !== pr.player) return { ok: false, reason: 'Not your discover' };
    const src = E(st, pr.player);
    const i = src.discard.findIndex(c => c.uid === action.cardUid);
    if (i < 0) return { ok: false, reason: 'Card not available' };
    const [c] = src.discard.splice(i, 1);
    P(st, pr.player).hand.push(c);
    log(st, `${pr.player} takes ${CARD_BY_ID[c.id].name}.`);
    st.prompt = null; checkWin(st); return { ok: true };
  }
  if (action.type === 'retrieve') {
    if (pr.kind !== 'retrieve' || action.player !== pr.player) return { ok: false, reason: 'Not your retrieve' };
    const p = P(st, pr.player);
    const i = p.discard.findIndex(c => c.uid === action.cardUid);
    if (i < 0) return { ok: false, reason: 'Card not in discard' };
    const [c] = p.discard.splice(i, 1); p.hand.push(c);
    log(st, `${pr.player} retrieves ${CARD_BY_ID[c.id].name}.`);
    st.prompt = null; return { ok: true };
  }
  return { ok: false, reason: 'Unknown prompt action' };
}

// ---------- dispatcher ----------
export function applyAction(state, action) {
  seedUidsFrom(state);
  const st = clone(state);
  let result = { ok: true };
  if (action.type === 'play') {
    result = playCard(st, action.player, action.cardUid);
    if (!result.ok) return { state, events: [], result };
  } else if (action.type === 'endTurn') {
    if (st.prompt) result = { ok: false, reason: 'Resolve prompt first' };
    else if (st.turn !== action.player) result = { ok: false, reason: 'Not your turn' };
    else { endTurn(st, action.player); result = { ok: true }; }
  } else if (['choose', 'discardOne', 'discover', 'retrieve', 'skipPrompt'].includes(action.type)) {
    result = resolvePrompt(st, action);
    if (!result.ok) return { state, events: [], result };
  } else {
    result = { ok: false, reason: 'Unknown action ' + action.type };
    return { state, events: [], result };
  }
  checkWin(st);
  return { state: st, events: st.log.slice(state.log.length), result };
}

export function publicView(state, viewer) {
  const st = clone(state);
  for (const k of ['A', 'B']) {
    if (k === viewer) continue;
    const p = st.players[k];
    p.hand = p.hand.map(() => ({ uid: 'hidden', id: 'hidden' }));
    if (p.trap) p.trap = { uid: 'trap', id: 'hidden', armed: true };
    p.echoQueue = p.echoQueue.map(() => ({ uid: 'hidden', id: 'hidden' }));
    p.drawPile = p.drawPile.map(() => ({ uid: 'hidden', id: 'hidden' }));
  }
  return st;
}

export function legalActions(state, who) {
  const out = [];
  if (state.phase === 'ended') return out;
  if (state.prompt) {
    if (state.prompt.player === who) out.push({ type: 'prompt', prompt: state.prompt });
    return out;
  }
  if (state.turn !== who) return out;
  const p = P(state, who);
  for (const c of p.hand) {
    const chk = canPlay(state, who, c.uid);
    out.push({ type: 'play', cardUid: c.uid, id: c.id, ok: chk.ok, reason: chk.reason || null });
  }
  out.push({ type: 'endTurn' });
  return out;
}
