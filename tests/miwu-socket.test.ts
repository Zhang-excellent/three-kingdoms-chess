import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import { createMiwuServer } from '../server/miwu.ts';
import { at, ORDER } from '../src/game.ts';
import { SOCKET_PATH } from '../src/miwu/protocol.ts';
import type { Action, RoomView, ToClient, ToServer } from '../src/miwu/protocol.ts';

const options = { timeout: 15_000 };
const empty = { pieces: [], moves: {}, visible: [], lastMove: null };
const first: Action = { round: 1, type: 'move', step: 0, pieceId: 'wei-pawn-4-6', to: { x: 4, y: 5 } };

async function room(t: TestContext, grace?: number) {
  const server = createMiwuServer('.', grace);
  const sockets: Socket<ToClient, ToServer>[] = [];
  t.after(async () => {
    for (const socket of sockets) socket.disconnect();
    await server.close();
  });
  await new Promise<void>(resolve => server.http.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.http.address() as AddressInfo).port}`;

  async function connect(token?: string) {
    const socket: Socket<ToClient, ToServer> = io(origin, {
      path: SOCKET_PATH, auth: { token }, forceNew: true, reconnection: false, transports: ['websocket'],
    });
    sockets.push(socket);
    let latest: RoomView;
    socket.on('state', state => { latest = state; });
    await new Promise<void>((resolve, reject) => {
      socket.once('state', () => resolve());
      socket.once('connect_error', reject);
    });
    function until(check: (state: RoomView) => boolean): Promise<RoomView> {
      if (check(latest)) return Promise.resolve(latest);
      return new Promise(resolve => {
        function received(state: RoomView) {
          if (check(state)) {
            socket.off('state', received);
            resolve(state);
          }
        }
        socket.on('state', received);
      });
    }
    async function send(action: Action, rejected = false) {
      const update = new Promise<RoomView>(resolve => socket.once('state', resolve));
      const reply = await socket.timeout(5000).emitWithAck('act', action);
      assert.equal(!!reply.error, rejected, `${action.type} ${reply.error ?? 'accepted'}`);
      await update;
      return reply.token;
    }
    return { read: () => latest, send, until, disconnect: () => socket.disconnect() };
  }
  const [wei, shu, wu, guest] = await Promise.all([connect(), connect(), connect(), connect()]);
  const players = { wei, shu, wu };
  const tokens = {} as Record<keyof typeof players, string>;
  for (const faction of ORDER) {
    const token = await players[faction].send({ round: 0, type: 'sit', faction, name: faction });
    assert.ok(token);
    tokens[faction] = token;
  }
  await guest.send({ round: 0, type: 'sit', faction: 'wei', name: '访客' }, true);
  async function start(round: number) {
    for (const faction of ORDER) await players[faction].send({ round: round - 1, type: 'ready', ready: true });
    await Promise.all([wei, shu, wu, guest].map(client => client.until(s => s.round === round && s.phase === 'playing')));
  }
  await start(1);
  return { ...players, players, guest, tokens, connect, start };
}

test('miwu sockets isolate all views, reject invalid intents and resume only with the correct seat token', options, async t => {
  const { wei, shu, wu, guest, tokens, connect } = await room(t);
  assert.deepEqual([wei, shu, wu].map(p => p.read().board.visible.length), [47, 26, 28]);
  assert.equal(wei.read().board.pieces.filter(p => p.faction === 'wei' && p.kind === 'advisor').length, 4);
  for (const other of [shu, wu, guest]) assert.ok(!JSON.stringify(other.read()).includes('wei-advisor-'));
  assert.deepEqual(guest.read().board, empty);
  for (const client of [wei, shu, wu, guest]) {
    const payload = JSON.stringify(client.read());
    assert.ok(Object.values(tokens).every(token => !payload.includes(token)));
    assert.equal(client.read().replay, null);
  }
  const initial = wei.read();
  await guest.send(first, true);
  await shu.send(first, true);
  await wei.send({ ...first, pieceId: 'shu-king-6-0', to: { x: 6, y: 1 } }, true);
  await wei.send({ ...first, to: { x: 4, y: 4 } }, true);
  await wei.send({ ...first, step: 1 }, true);
  await wei.send({ ...first, round: 0 }, true);
  assert.deepEqual(wei.read(), initial);
  await wei.send(first);
  await wei.send(first, true);
  assert.equal(wei.read().board.lastMove?.pieceId, first.pieceId);
  for (const client of [shu, wu, guest]) {
    const state = await client.until(s => s.step === 1);
    assert.equal(state.turn, 'shu');
    assert.equal(state.board.lastMove, null);
    assert.ok(!JSON.stringify(state).includes(first.pieceId));
  }
  const before = shu.read();
  shu.disconnect();
  await wei.until(s => !!s.seats.shu?.offlineUntil);
  const stranger = await connect('wrong');
  assert.equal(stranger.read().me, null);
  assert.deepEqual(stranger.read().board, empty);
  await stranger.send({ round: 1, type: 'sit', name: '访客', faction: 'shu' }, true);
  const resumed = await connect(tokens.shu);
  assert.deepEqual(resumed.read(), before);
  await resumed.send({ round: 1, type: 'move', step: 1, pieceId: 'shu-king-6-0', to: { x: 6, y: 1 } });
  await wu.until(s => s.step === 2 && s.turn === 'wu');
});

test('miwu sockets conceal a fallen ally until the MVP finish, reveal replay to participants and clear it on rematch', options, async t => {
  const { players, shu, guest, start, wei } = await room(t);
  const steps = [
    [4, 6, 4, 5], [6, 0, 6, 1], [3, 2, 3, 3],
    [4, 5, 4, 4], [6, 1, 6, 2], [1, 2, 4, 2],
    [4, 4, 4, 3], [8, 3, 8, 4], [4, 2, 6, 2],
    [4, 9, 4, 8], [6, 2, 4, 2], [4, 8, 4, 9], [4, 2, 4, 9],
  ];
  for (const [step, [x, y, tx, ty]] of steps.entries()) {
    const state = await guest.until(s => s.step === step);
    assert.deepEqual(state.board, empty);
    assert.ok(state.turn);
    const actor = players[state.turn];
    const local = await actor.until(s => s.step === step);
    const piece = at(local.board.pieces, { x, y });
    assert.ok(piece);
    if (step === 9) {
      const fallen = await shu.until(s => s.step === 9);
      assert.deepEqual(fallen.eliminated, ['shu']);
      assert.deepEqual(fallen.board, empty);
      assert.equal(fallen.replay, null);
      await shu.send({ round: 1, type: 'offer' }, true);
    }
    await actor.send({ type: 'move', round: 1, step, pieceId: piece.id, to: { x: tx, y: ty } });
  }
  for (const client of Object.values(players)) {
    const state = await client.until(s => s.phase === 'finished');
    assert.equal(state.result, 'alliance');
    assert.equal(state.mvp, 'wu');
    assert.equal(state.board.visible.length, 90);
    assert.equal(state.replay?.history.length, steps.length);
  }
  const outside = await guest.until(s => s.phase === 'waiting');
  assert.equal(outside.replay, null);
  assert.equal(outside.result, null);
  assert.equal(outside.step, 0);
  await start(2);
  await wei.send(first, true);
  assert.equal(wei.read().step, 0);
  assert.equal(shu.read().board.visible.length, 26);
  assert.equal(shu.read().replay, null);
  assert.equal(shu.read().mvp, null);
});

test('miwu sockets require active players to agree, pause moves on offer and reject repeated votes', options, async t => {
  const { wei, shu, wu, guest, start } = await room(t);
  await shu.send({ round: 1, type: 'offer' }, true);
  await wei.send({ round: 1, type: 'offer' });
  await wei.send(first, true);
  await guest.send({ round: 1, type: 'vote', agree: true }, true);
  await shu.send({ round: 1, type: 'vote', agree: false });
  await wei.send({ round: 1, type: 'offer' }, true);
  await wei.send(first);
  await shu.send({ round: 1, type: 'offer' });
  await wu.send({ round: 1, type: 'vote', agree: true });
  await wu.send({ round: 1, type: 'vote', agree: true }, true);
  assert.deepEqual(wu.read().draw?.votes, ['shu', 'wu']);
  await wei.send({ round: 1, type: 'vote', agree: true });
  const draw = await wu.until(s => s.result === 'draw');
  assert.equal(draw.replay?.events.at(-1)?.type, 'draw');
  await start(2);
  await wu.send({ round: 2, type: 'resign' });
  await wei.send({ round: 2, type: 'offer' });
  await wu.send({ round: 2, type: 'vote', agree: true }, true);
  await shu.send({ round: 2, type: 'vote', agree: true });
  const second = await wei.until(s => s.result === 'draw');
  assert.deepEqual(second.replay?.events.at(-1)?.factions, ['wei', 'shu']);
});

test('miwu sockets release timed-out seats, prevent midgame replacement and keep old replays private', options, async t => {
  const { wei, shu, wu, guest, tokens, connect } = await room(t, 70);
  shu.disconnect();
  const timeout = await wei.until(s => !s.seats.shu);
  assert.deepEqual(timeout.eliminated, ['shu']);
  assert.equal(timeout.phase, 'playing');
  const expired = await connect(tokens.shu);
  assert.equal(expired.read().me, null);
  const claim: Action = { round: 1, type: 'sit', faction: 'shu', name: '新棋手' };
  await guest.send(claim, true);
  await wu.send({ type: 'leave', round: 1 });
  const finish = await wei.until(s => s.result === 'wei');
  assert.deepEqual(finish.replay?.events.map(e => e.cause), ['timeout', 'exit']);
  await guest.send(claim);
  const replacement = await guest.until(s => s.me === 'shu');
  assert.equal(replacement.phase, 'waiting');
  assert.equal(replacement.replay, null);
  assert.equal(replacement.result, null);
  assert.equal(replacement.board.visible.length, 26);
});
