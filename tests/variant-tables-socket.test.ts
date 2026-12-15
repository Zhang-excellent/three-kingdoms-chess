import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { io as connect, type Socket } from 'socket.io-client';
import { createOnlineServer } from '../server/create-server.ts';
import type { ClientAck } from '../src/online.ts';
import type { FiveState } from '../src/five-soldiers.ts';
import type { HorseState } from '../src/horse-chess.ts';
import type { MistState } from '../src/mist-chess.ts';
import type { BeastState } from '../src/beast-chess.ts';

type State = FiveState | HorseState | MistState | BeastState;
type Receipt = { reconnectToken: string; state: State };
type Summary = State & { table: 1 | 2 };

const openings = {
  five: { pieceId: 'red-pawn-0-6', to: { x: 0, y: 5 } },
  horse: { pieceId: 'red-horse-1', to: { x: 2, y: 7 } },
  mist: { pieceId: 'red-pawn-0-6', to: { x: 0, y: 5 } },
  beast: { pieceId: 'lower-tiger-0-0-0', to: { x: 1, y: 0 } },
};

for (const [game, opening] of Object.entries(openings)) {
  test(`${game}: separate tables isolate moves, watchers, reconnects and results`, { timeout: 20_000 }, async t => {
    const server = createOnlineServer({ authDbPath: ':memory:' });
    const clients: Socket[] = [];
    t.after(async () => {
      for (const socket of clients) socket.disconnect();
      await new Promise<void>(resolve => server.io.close(() => resolve()));
      for (const table of [...server.fiveTables, ...server.horseTables, ...server.mistTables, ...server.beastTables]) {
        table.dispose();
      }
      server.authService.close();
    });
    await new Promise<void>(resolve => server.httpServer.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.httpServer.address() as AddressInfo).port}`;
    const client = async (table?: 2 | '2', cookie?: string) => {
      const socket = connect(origin, {
        path: '/three-chess/socket.io', forceNew: true, reconnection: false,
        auth: table === 2 ? { tableId: 2 } : undefined,
        query: table === '2' ? { table: '2' } : undefined,
        extraHeaders: cookie ? { Cookie: cookie } : undefined,
      });
      clients.push(socket);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('connect_error', reject);
      });
      return socket;
    };
    const send = async <T>(socket: Socket, action: string, payload: object = {}): Promise<T> => {
      const ack: ClientAck<T> = await socket.timeout(5_000).emitWithAck(`${game}:${action}`, payload);
      if (!ack.ok) assert.fail(`${action}: ${ack.code} ${ack.error}`);
      return ack.data;
    };
    const account = await server.authService.register('二桌棋手', '1234', false, '127.0.0.1');
    if (!account.ok || !account.sessionToken) assert.fail('Test account registration failed');
    const cookie = `three_chess_session=${account.sessionToken}`;
    const [firstRed, firstBlack, secondRed, secondBlack, firstObserver, secondObserver, list] =
      await Promise.all([client(), client(), client(2, cookie), client('2'), client(), client(2), client()]);
    const start = async (red: Socket, black: Socket) => {
      const a = await send<Receipt>(red, 'join', { side: 'red', nickname: '红方' });
      const b = await send<Receipt>(black, 'join', { side: 'black', nickname: '黑方' });
      await send(red, 'ready', { reconnectToken: a.reconnectToken, ready: true });
      const { state } = await send<{ state: State }>(black, 'ready', { reconnectToken: b.reconnectToken, ready: true });
      assert.equal(state.phase, 'playing');
      return { token: a.reconnectToken, version: state.version };
    };
    const [first, second] = await Promise.all([start(firstRed, firstBlack), start(secondRed, secondBlack)]);
    const tables = await send<Summary[]>(list, 'tables');
    assert.deepEqual(tables.map(item => [item.table, item.players[0].nickname, item.phase, item.game, item.selfId]),
      [[1, '红方', 'playing', null, null], [2, '二桌棋手', 'playing', null, null]]);
    assert.ok(!JSON.stringify(tables).includes('reconnectToken'));
    const listUpdates: State[] = [], firstUpdates: State[] = [], secondUpdates: State[] = [];
    list.on(`${game}:state`, state => listUpdates.push(state));
    firstObserver.on(`${game}:state`, state => firstUpdates.push(state));
    secondObserver.on(`${game}:state`, state => secondUpdates.push(state));
    await send(firstObserver, 'watch');
    await send(secondObserver, 'watch');
    const wrongTable = await firstObserver.timeout(5_000).emitWithAck(`${game}:resume`, {
      tableId: 2, reconnectToken: second.token,
    });
    assert.equal(wrongTable.ok, false);
    await send(secondRed, 'move', {
      reconnectToken: second.token, intent: { ...opening, requestId: 'opening-table-two', version: second.version },
    });
    const afterMove = await send<Summary[]>(secondObserver, 'tables');
    assert.ok(afterMove.every(snapshot => snapshot.game === null));
    assert.equal(secondUpdates.at(-1)?.game?.history.length, 1);
    assert.equal(afterMove[0].version, first.version);
    const offline = new Promise<void>(resolve => {
      secondObserver.once(`${game}:state`, (state: State) => {
        if (!state.players[0].online) resolve();
      });
    });
    secondRed.disconnect();
    await offline;
    const replacement = await client(2, cookie);
    const resumed = await send<Receipt>(replacement, 'resume', { reconnectToken: second.token });
    assert.equal(resumed.state.game?.history.length, 1);
    if (resumed.state.gameId === 'mist-chess') {
      assert.equal(resumed.state.game?.fullBoardVisible, false);
      assert.equal(secondUpdates.at(-1)?.game?.pieces.length, 32);
    }
    await send(replacement, 'resign', { reconnectToken: resumed.reconnectToken });
    const result = await send<Summary[]>(list, 'tables');
    assert.deepEqual(result.map(snapshot => snapshot.phase), ['playing', 'finished']);
    assert.equal(listUpdates.length, 0);
    assert.equal((await send<State>(firstObserver, 'watch')).game?.history.length, 0);
    assert.equal(firstUpdates.length, 0);
    if (game === 'mist') {
      const records = server.authService.recentMistGames(account.user.id);
      assert.deepEqual(records.map(record => [record.result, record.moveCount]), [['lost', 1]]);
    }
  });
}
