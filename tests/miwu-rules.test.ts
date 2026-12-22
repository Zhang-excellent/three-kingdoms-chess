import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, newGame, ORDER } from '../src/game.ts';
import type { Faction, Kind, Piece } from '../src/game.ts';
import { drawMiwu, moveMiwu, newMiwuGame, resignMiwu, viewMiwu } from '../src/miwu/rules.ts';
import type { MiwuGame } from '../src/miwu/rules.ts';

const p = (faction: Faction, kind: Kind, x: number, y: number): Piece =>
  ({ faction, kind, x, y, id: `${faction}-${kind}-${x}-${y}` });
const position = (turn: Faction, ...pieces: Piece[]): MiwuGame => ({ ...newMiwuGame(), turn, pieces });
const empty = { pieces: [], visible: [], moves: {}, lastMove: null };

// Every step must both be offered in the acting player's view and pass the server's validation.
function line(start: MiwuGame, steps: [number, number, number, number][]): MiwuGame {
  let game = start;
  for (const [x, y, tx, ty] of steps) {
    const view = viewMiwu(game, game.turn);
    const piece = at(view.pieces, { x, y });
    assert.ok(piece);
    assert.ok(view.moves[piece.id].some(to => to.x === tx && to.y === ty));
    const next = moveMiwu(game, piece.id, { x: tx, y: ty });
    assert.ok(next);
    game = next;
  }
  return game;
}

test('miwu starts with 16/8/9 pieces, four Wei guards, two per ally and the central Wu pawn', () => {
  const game = newMiwuGame();
  assert.equal(newGame().pieces.length, 29);
  assert.deepEqual(ORDER.map(f => game.pieces.filter(piece => piece.faction === f).length), [16, 8, 9]);
  assert.equal(new Set(game.pieces.map(piece => piece.id)).size, 33);
  assert.equal(new Set(game.pieces.map(piece => piece.y * 9 + piece.x)).size, 33);
  assert.ok(!game.pieces.some(piece => piece.kind === 'elephant'));
  assert.deepEqual(at(game.pieces, { x: 4, y: 3 }), p('wu', 'pawn', 4, 3));
  for (const { faction, x, y } of game.pieces.filter(piece => piece.kind === 'king')) {
    for (const dx of [-1, 1]) assert.deepEqual(at(game.pieces, { x: x + dx, y }), p(faction, 'advisor', x + dx, y));
  }
});

test('miwu converts the two original elephant squares to guards without changing the classic board', () => {
  const game = newMiwuGame();
  const wei = viewMiwu(game, 'wei');
  for (const x of [2, 6]) {
    const guard = p('wei', 'advisor', x, 9);
    assert.deepEqual(at(game.pieces, guard), guard);
    assert.deepEqual(at(newGame().pieces, guard), p('wei', 'elephant', x, 9));
    assert.deepEqual(wei.moves[guard.id], [{ x: x - 1, y: 8 }, { x: x + 1, y: 8 }]);
    assert.equal(moveMiwu(game, guard.id, { x: 4, y: 7 }), null);
    assert.equal(moveMiwu(game, guard.id, { x, y: 8 }), null);
    const horse = at(game.pieces, { x: x === 2 ? 1 : 7, y: 9 })!;
    assert.equal(moveMiwu(game, horse.id, { x: x === 2 ? 3 : 5, y: 8 }), null);
  }
});

test('miwu four guards prevent a double cannon raid from immediately taking Cao', () => {
  const raid = line(newMiwuGame(), [
    [4, 6, 4, 5], [7, 2, 7, 9], [1, 2, 1, 9],
  ]);
  // Wei can recapture on the right without exposing Cao to the cannon on the left.
  const defended = line(raid, [[8, 9, 7, 9], [8, 3, 8, 4]]);
  const cannon = at(defended.pieces, { x: 1, y: 9 })!;
  assert.equal(moveMiwu(defended, cannon.id, { x: 4, y: 9 }), null);
  assert.deepEqual(viewMiwu(defended, 'wu').pieces.filter(piece => piece.faction === 'wei'),
    [p('wei', 'advisor', 3, 9)]);
  const saved = line(defended, [[1, 9, 3, 9], [4, 9, 3, 9]]);
  assert.equal(saved.result, null);
  assert.equal(saved.history.at(-1)?.captured?.kind, 'cannon');
  // Moving the new left guard instead leaves one screen and lets Wu take Cao.
  const exposed = line(raid, [[2, 9, 3, 8], [8, 3, 8, 4], [1, 9, 4, 9]]);
  assert.equal(exposed.result, 'alliance');
});

test('miwu all lords move one orthogonal step over the river and advisors move one diagonal step', () => {
  for (const faction of ORDER) {
    const y = faction === 'wei' ? 5 : 4, across = 9 - y;
    const advisor = p(faction, 'advisor', 1, y), king = p(faction, 'king', 5, y);
    const game = position(faction, advisor, king, ...ORDER.filter(f => f !== faction).map((f, i) => p(f, 'king', i * 8, 0)));
    const original = structuredClone(game);
    assert.equal(moveMiwu(game, advisor.id, { x: 1, y: across }), null);
    assert.equal(moveMiwu(game, advisor.id, { x: 3, y: y + 2 }), null);
    assert.equal(moveMiwu(game, king.id, { x: 6, y: across }), null);
    assert.equal(moveMiwu(game, king.id, { x: 5, y: y + 2 }), null);
    assert.equal(moveMiwu(game, king.id, { x: 5, y: -1 }), null);
    line(game, [[1, y, 0, across]]);
    line(game, [[5, y, 5, across]]);
    assert.deepEqual(game, original);
  }
});

test('miwu hides enemy cannon screens and ally positions, reveals legal targets and only my own last move', () => {
  const game = newMiwuGame();
  const snapshot = structuredClone(game);
  assert.deepEqual(viewMiwu(game, null), empty);
  const wei = viewMiwu(game, 'wei'), shu = viewMiwu(game, 'shu'), wu = viewMiwu(game, 'wu');
  assert.deepEqual([wei.visible.length, shu.visible.length, wu.visible.length], [47, 26, 28]);
  assert.deepEqual(wei.pieces.filter(piece => piece.faction !== 'wei'), [p('wu', 'advisor', 1, 0), p('shu', 'advisor', 7, 0)]);
  assert.deepEqual(shu.pieces.filter(piece => piece.faction === 'wu'), [p('wu', 'feng', 3, 2)]);
  assert.deepEqual(wu.pieces.filter(piece => piece.faction === 'shu'), [p('shu', 'feng', 5, 2)]);
  assert.ok(Object.keys(shu.moves).every(id => id.startsWith('shu-')));
  assert.equal(moveMiwu(game, 'shu-king-6-0', { x: 6, y: 1 }), null);
  assert.equal(moveMiwu(game, 'wei-cannon-1-7', { x: 1, y: 2 }), null);
  assert.equal(moveMiwu(game, 'wei-king-4-9', { x: 3, y: 9 }), null);
  const next = line(game, [[1, 7, 1, 0]]);
  assert.deepEqual(viewMiwu(next, 'wei').lastMove?.captured, p('wu', 'advisor', 1, 0));
  assert.equal(viewMiwu(next, 'wu').lastMove, null);
  assert.equal(viewMiwu(next, 'shu').lastMove, null);
  assert.deepEqual(game, snapshot);
});

test('miwu a legal opening ends immediately when Cao is captured, without a second duel', () => {
  const game = line(newMiwuGame(), [
    [4, 6, 4, 5], [6, 0, 6, 1], [3, 2, 3, 3],
    [4, 5, 4, 4], [6, 1, 6, 0], [1, 2, 4, 2],
    [4, 4, 4, 3], [6, 0, 6, 1], [4, 2, 4, 9],
  ]);
  assert.equal(game.result, 'alliance');
  assert.equal(game.mvp, null);
  assert.deepEqual(game.eliminated, ['wei']);
  assert.equal(game.turn, null);
  assert.ok(game.pieces.every(piece => piece.faction !== 'wei'));
  assert.equal(moveMiwu(game, 'shu-king-6-0', { x: 6, y: 0 }), null);
  assert.equal(resignMiwu(game, 'wu'), null);
  assert.equal(drawMiwu(game), null);
});

test('miwu Wu can capture Liu and Cao in a real game, with shared victory and only Wu earning MVP', () => {
  const afterLiu = line(newMiwuGame(), [
    [4, 6, 4, 5], [6, 0, 6, 1], [3, 2, 3, 3],
    [4, 5, 4, 4], [6, 1, 6, 2], [1, 2, 4, 2],
    [4, 4, 4, 3], [8, 3, 8, 4], [4, 2, 6, 2],
  ]);
  assert.deepEqual(afterLiu.history.at(-1)?.eliminated, ['shu']);
  assert.ok(afterLiu.pieces.every(piece => piece.faction !== 'shu'));
  assert.deepEqual(viewMiwu(afterLiu, 'shu'), empty);
  assert.equal(afterLiu.turn, 'wei');
  assert.equal(afterLiu.result, null);
  assert.equal(afterLiu.mvp, null);
  assert.equal(resignMiwu(afterLiu, 'wei')?.mvp, null);
  const game = line(afterLiu, [[4, 9, 4, 8], [6, 2, 4, 2], [4, 8, 4, 9], [4, 2, 4, 9]]);
  assert.equal(game.result, 'alliance');
  assert.equal(game.mvp, 'wu');
  assert.deepEqual(game.eliminated, ['shu', 'wei']);
  for (const f of ORDER) {
    const view = viewMiwu(game, f);
    assert.deepEqual(view.pieces, game.pieces);
    assert.equal(view.visible.length, 90);
    assert.deepEqual(view.moves, {});
  }
  assert.deepEqual(viewMiwu(game, null), empty);
});

test('miwu Wei needs both allies eliminated, removed pieces stop blocking, and giving up earns no kill', () => {
  const game = position('wei', p('wei', 'king', 4, 9), p('wei', 'rook', 2, 4),
    p('shu', 'king', 2, 0), p('shu', 'advisor', 4, 0), p('wu', 'king', 6, 0));
  const first = line(game, [[2, 4, 2, 0]]);
  assert.equal(first.result, null);
  assert.equal(first.turn, 'wu');
  assert.equal(resignMiwu(first, 'shu'), null);
  assert.equal(resignMiwu(first, 'wu', 'timeout')?.result, 'wei');
  const second = line(first, [[6, 0, 5, 0], [2, 0, 5, 0]]);
  assert.equal(second.result, 'wei');
  assert.equal(second.mvp, null);
  const quit = resignMiwu(game, 'shu', 'exit')!;
  assert.equal(quit.turn, 'wei');
  assert.equal(quit.events[0].cause, 'exit');
  assert.deepEqual(drawMiwu(quit)?.events.at(-1)?.factions, ['wei', 'wu']);
});

test('miwu no playable move eliminates a faction and skips its turn', () => {
  // Synthetic blockade for the no-move rule, not a reachable opening material count.
  const game = position('wei', p('wei', 'king', 4, 6), p('wu', 'king', 2, 0),
    p('shu', 'king', 8, 9), ...Array.from({ length: 9 }, (_, x) => p('shu', 'pawn', x, 8)),
    ...Array.from({ length: 8 }, (_, x) => p('shu', 'pawn', x, 9)));
  const next = line(game, [[4, 6, 4, 7]]);
  assert.equal(next.turn, 'wu');
  assert.deepEqual(next.eliminated, ['shu']);
  assert.deepEqual(next.history[0].eliminated, ['shu']);
  assert.deepEqual(next.events, [{ type: 'elimination', step: 1, faction: 'shu' }]);
});
