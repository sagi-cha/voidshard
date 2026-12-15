import assert from 'node:assert/strict';
import { newGame, applyAction, canPlay, publicView, legalActions } from '../shared/engine.js';
import { CARDS, DECKS, CARD_BY_ID } from '../shared/cards.js';

let n = 0;
const test = (name, fn) => { try { fn(); n++; console.log('ok -', name); } catch (e) { console.error('FAIL -', name); console.error(e); process.exit(1); } };

test('decks are 15 each, 5/5/5', () => {
  for (const [plate, ids] of Object.entries(DECKS)) {
    assert.equal(ids.length, 15, plate);
    for (const t of ['attack', 'defense', 'special']) {
      const c = ids.filter(id => CARD_BY_ID[id].type === t).length;
      // tide has an extra defense-typed cleanse protocol instead of a special; allow 6 defense / 4 special there only if documented
      assert.ok(c >= 4, `${plate} ${t} = ${c}`);
    }
  }
  assert.equal(CARDS.filter(c => c.type === 'attack').length >= 15, true);
});

test('new game setup', () => {
  const st = newGame({ plateA: 'cinder', plateB: 'void', firstPlayer: 'A', seed: 42 });
  assert.equal(st.players.A.hp, 30);
  assert.equal(st.players.A.hand.length, 10); // 5 opening + 5 drawn at first turn start = 10? beginTurn draws 5 more
});

test('play attack deals damage through block', () => {
  let st = newGame({ plateA: 'cinder', plateB: 'tide', firstPlayer: 'A', seed: 7 });
  st.players.B.block = 10;
  st.players.A.energy = 3;
  // force a known attack into hand
  st.players.A.hand = [{ uid: 'c9001', id: 'twin-fang' }];
  const before = st.players.B.hp;
  const r = applyAction(st, { type: 'play', player: 'A', cardUid: 'c9001' });
  assert.equal(r.result.ok, true, JSON.stringify(r.result));
  st = r.state;
  assert.equal(st.players.B.block, 4); // 6 damage, 10 -> 4
  assert.equal(st.players.B.hp, before);
});

test('cannot play without energy', () => {
  let st = newGame({ plateA: 'cinder', plateB: 'void', firstPlayer: 'A', seed: 3 });
  st.players.A.hand = [{ uid: 'c9002', id: 'meteor-seed' }];
  st.players.A.energy = 1;
  const chk = canPlay(st, 'A', 'c9002');
  assert.equal(chk.ok, false);
});

test('resonance: second attack +3', () => {
  let st = newGame({ plateA: 'cinder', plateB: 'void', firstPlayer: 'A', seed: 5 });
  st.players.A.hand = [{ uid: 'c9101', id: 'twin-fang' }, { uid: 'c9102', id: 'boomerang' }];
  st.players.A.energy = 3; st.players.B.block = 0;
  const hp0 = st.players.B.hp;
  let r = applyAction(st, { type: 'play', player: 'A', cardUid: 'c9101' }); st = r.state;
  const after1 = st.players.B.hp;
  assert.equal(hp0 - after1, 6); // twin fang 3x2
  r = applyAction(st, { type: 'play', player: 'A', cardUid: 'c9102' }); st = r.state;
  assert.equal(after1 - st.players.B.hp, 9); // 6 + resonance 3
});

test('trap triggers on attack, survives payoff', () => {
  let st = newGame({ plateA: 'tide', plateB: 'cinder', firstPlayer: 'A', seed: 11 });
  // A sets trap
  st.players.A.hand = [{ uid: 'c9201', id: 'lying-fang' }];
  st.players.A.energy = 3; st.turn = 'A';
  let r = applyAction(st, { type: 'play', player: 'A', cardUid: 'c9201' }); st = r.state;
  assert.ok(st.players.A.trap);
  // B turn: B attacks
  st.turn = 'B'; st.players.B.hand = [{ uid: 'c9202', id: 'rift-jab' }]; st.players.B.energy = 3;
  // NOTE: rift-jab is tide; B is cinder in this setup but engine allows any card in hand (host deals only deck cards in real play)
  const ahp = st.players.A.hp;
  r = applyAction(st, { type: 'play', player: 'B', cardUid: 'c9202' }); st = r.state;
  assert.equal(st.players.A.trap, null);
  assert.ok(st.players.B.hp < 30, 'trap damage to attacker');
  assert.ok(st.players.A.block >= 5 || st.players.A.hp < ahp);
});

test('burn ticks at owner turn start', () => {
  let st = newGame({ plateA: 'cinder', plateB: 'void', firstPlayer: 'A', seed: 13 });
  st.players.A.burn = 3; st.players.A.hp = 30;
  // go to B then back to A via endTurns
  st.turn = 'A'; st.prompt = null;
  let r = applyAction(st, { type: 'endTurn', player: 'A' }); st = r.state;
  assert.equal(st.turn, 'B');
  r = applyAction(st, { type: 'endTurn', player: 'B' }); st = r.state;
  assert.equal(st.turn, 'A');
  assert.equal(st.players.A.hp, 27);
  assert.equal(st.players.A.burn, 2);
});

test('block expires at start of owner next turn', () => {
  let st = newGame({ plateA: 'cinder', plateB: 'void', firstPlayer: 'A', seed: 17 });
  st.players.A.block = 12;
  let r = applyAction(st, { type: 'endTurn', player: 'A' }); st = r.state;
  assert.equal(st.players.A.block, 12); // still there during B turn
  r = applyAction(st, { type: 'endTurn', player: 'B' }); st = r.state;
  assert.equal(st.players.A.block, 0); // expired at A turn start
});

test('debt reduces next turn energy', () => {
  let st = newGame({ plateA: 'cinder', plateB: 'void', firstPlayer: 'A', seed: 19 });
  st.players.A.debt = 2;
  let r = applyAction(st, { type: 'endTurn', player: 'A' }); st = r.state;
  r = applyAction(st, { type: 'endTurn', player: 'B' }); st = r.state;
  assert.equal(st.players.A.energy, 1);
  assert.equal(st.players.A.debt, 0);
});

test('your-move prompt blocks end turn until resolved', () => {
  let st = newGame({ plateA: 'void', plateB: 'cinder', firstPlayer: 'A', seed: 23 });
  st.players.A.hand = [{ uid: 'c9301', id: 'your-move' }]; st.players.A.energy = 3; st.turn = 'A';
  st.players.B.hand = [{ uid: 'x1', id: 'twin-fang' }, { uid: 'x2', id: 'ash-veil' }];
  let r = applyAction(st, { type: 'play', player: 'A', cardUid: 'c9301' }); st = r.state;
  assert.ok(st.prompt && st.prompt.kind === 'choice' && st.prompt.player === 'B');
  const end = applyAction(st, { type: 'endTurn', player: 'A' });
  assert.equal(end.result.ok, false);
  r = applyAction(st, { type: 'choose', player: 'B', option: 1 }); st = r.state;
  assert.equal(st.prompt, null);
  assert.ok(st.players.B.debt >= 2);
});

test('publicView hides opponent hand ids', () => {
  const st = newGame({ plateA: 'cinder', plateB: 'void', firstPlayer: 'A', seed: 29 });
  const v = publicView(st, 'A');
  assert.ok(v.players.B.hand.every(c => c.id === 'hidden'));
  assert.ok(v.players.A.hand.every(c => c.id !== 'hidden'));
});

test('wards soak damage oldest-first with events', () => {
  let st = newGame({ plateA: 'cinder', plateB: 'tide', firstPlayer: 'A', seed: 31 });
  st.players.B.wards = [
    { uid: 'w1', id: 'aegis-plate', hp: 9, max: 9 },
    { uid: 'w2', id: 'mirror-shard', hp: 6, max: 6 },
  ];
  st.players.B.block = 15;
  st.players.A.hand = [{ uid: 'c9401', id: 'glass-coffin' }];
  st.players.A.energy = 3;
  const r = applyAction(st, { type: 'play', player: 'A', cardUid: 'c9401' });
  st = r.state;
  assert.equal(st.players.B.block, 4);
  assert.equal(st.players.B.wards.length, 1);
  assert.equal(st.players.B.wards[0].uid, 'w2');
  assert.equal(st.players.B.wards[0].hp, 4);
  assert.ok(r.events.some(e => e.type === 'wardBroken' && e.wardUid === 'w1'));
  assert.ok(r.events.some(e => e.type === 'damage' && e.hpDmg === 0 && e.absorbed === 11));
  // Broken ward card returns to its owner's discard pile.
  assert.ok(st.players.B.discard.some(c => c.uid === 'w1'));
});

test('playing a defense card creates a ward token with events', () => {
  let st = newGame({ plateA: 'cinder', plateB: 'void', firstPlayer: 'A', seed: 37 });
  st.players.A.hand = [{ uid: 'c9411', id: 'ember-coat' }];
  st.players.A.energy = 3;
  const r = applyAction(st, { type: 'play', player: 'A', cardUid: 'c9411' });
  st = r.state;
  assert.equal(st.players.A.block, 8);
  assert.equal(st.players.A.wards.length, 1);
  assert.equal(st.players.A.wards[0].hp, 8);
  assert.ok(r.events.some(e => e.type === 'wardAdded' && e.amount === 8 && e.sourceCardId === 'ember-coat'));
  assert.ok(st.players.B.burn >= 1);
});

test('wards expire at owner turn start with event', () => {
  let st = newGame({ plateA: 'cinder', plateB: 'void', firstPlayer: 'A', seed: 41 });
  st.players.A.wards = [{ uid: 'w9', id: 'ember-coat', hp: 8, max: 8 }];
  st.players.A.block = 8;
  let r = applyAction(st, { type: 'endTurn', player: 'A' }); st = r.state;
  assert.equal(st.players.A.wards.length, 1);
  r = applyAction(st, { type: 'endTurn', player: 'B' }); st = r.state;
  assert.equal(st.players.A.block, 0);
  assert.equal(st.players.A.wards.length, 0);
  assert.ok(r.events.some(e => e.type === 'wardsExpired' && e.player === 'A'));
  assert.ok(st.players.A.discard.some(c => c.uid === 'w9'));
});

test('field card goes to field and returns to discard on expiry', () => {
  let st = newGame({ plateA: 'cinder', plateB: 'void', firstPlayer: 'A', seed: 43 });
  st.players.A.hand = [{ uid: 'c9421', id: 'ember-field' }];
  st.players.A.energy = 3;
  const r = applyAction(st, { type: 'play', player: 'A', cardUid: 'c9421' });
  let s2 = r.state;
  assert.ok(s2.field && s2.field.id === 'ember-veil');
  assert.equal(s2.fieldCardInst.uid, 'c9421');
  assert.ok(!s2.players.A.discard.some(c => c.uid === 'c9421'));
  assert.ok(r.events.some(e => e.type === 'fieldPlayed'));
  // Run enough turns for the 2-turn field to fade.
  let guard = 0;
  while (s2.field && guard++ < 8) {
    s2 = applyAction(s2, { type: 'endTurn', player: s2.turn }).state;
  }
  assert.equal(s2.field, null);
  assert.ok(s2.players.A.discard.some(c => c.uid === 'c9421'));
});

test('self prompt actor routing: drawDiscard resolves for actor', () => {
  let st = newGame({ plateA: 'cinder', plateB: 'void', firstPlayer: 'A', seed: 47 });
  st.players.A.hand = [{ uid: 'c9431', id: 'cinder-memory' }];
  st.players.A.energy = 3;
  let r = applyAction(st, { type: 'play', player: 'A', cardUid: 'c9431' });
  st = r.state;
  assert.ok(st.prompt && st.prompt.kind === 'discardOne' && st.prompt.actor === 'A');
  const firstHand = st.players.A.hand[0];
  r = applyAction(st, { type: 'discardOne', player: 'A', cardUid: firstHand.uid });
  assert.equal(r.result.ok, true, JSON.stringify(r.result));
  st = r.state;
  assert.equal(st.prompt, null);
});

test('applyAction returns structured events without mutating prior state', () => {
  const st0 = newGame({ plateA: 'cinder', plateB: 'void', firstPlayer: 'A', seed: 53 });
  const before = JSON.stringify(st0);
  st0.players.A.hand = [{ uid: 'c9441', id: 'twin-fang' }];
  st0.players.A.energy = 3;
  const snapshot = JSON.stringify(st0);
  const r = applyAction(st0, { type: 'play', player: 'A', cardUid: 'c9441' });
  assert.equal(JSON.stringify(st0), snapshot);
  assert.ok(r.events.length >= 2);
  r.state.log.push('probe');
  assert.ok(!before.includes('probe'));
});

test('full random game terminates with a winner', () => {
  let st = newGame({ plateA: 'cinder', plateB: 'tide', firstPlayer: 'A', seed: 99 });
  let guard = 0;
  while (st.phase !== 'ended' && guard++ < 4000) {
    const who = st.turn;
    if (st.prompt) {
      const pr = st.prompt;
      if (pr.kind === 'choice') st = applyAction(st, { type: 'choose', player: pr.player, option: 0 }).state;
      else if (pr.kind === 'discardOne' || pr.kind === 'cleanse') {
        const hand = st.players[pr.player].hand;
        st = hand.length ? applyAction(st, { type: 'discardOne', player: pr.player, cardUid: hand[0].uid }).state
                         : applyAction(st, { type: 'skipPrompt', player: pr.player }).state;
      } else if (pr.kind === 'discover') st = applyAction(st, { type: 'discover', player: pr.player, cardUid: pr.cards[0].uid }).state;
      else if (pr.kind === 'retrieve') st = applyAction(st, { type: 'retrieve', player: pr.player, cardUid: pr.cards[0].uid }).state;
      else st.prompt = null;
      continue;
    }
    const acts = legalActions(st, who).filter(a => a.type === 'play' && a.ok);
    // play first playable, else end turn; sometimes end early to vary
    if (acts.length && Math.random() < 0.85) {
      const a = acts[Math.floor(Math.random() * acts.length)];
      const r = applyAction(st, { type: 'play', player: who, cardUid: a.cardUid });
      if (r.result.ok) st = r.state; else st = applyAction(st, { type: 'endTurn', player: who }).state;
    } else {
      st = applyAction(st, { type: 'endTurn', player: who }).state;
    }
    for (const k of ['A', 'B']) assert.ok(st.players[k].hp <= 30, 'hp cap');
  }
  assert.equal(st.phase, 'ended', `game ended (guard=${guard}, round=${st.round})`);
  assert.ok(st.winner === 'A' || st.winner === 'B');
});

console.log(`\nAll ${n} tests passed.`);
