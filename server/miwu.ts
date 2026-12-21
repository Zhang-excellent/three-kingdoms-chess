import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Server } from 'socket.io';
import type { Socket } from 'socket.io';
import { ORDER, PLAYERS } from '../src/game.ts';
import type { Faction } from '../src/game.ts';
import { drawMiwu, moveMiwu, newMiwuGame, resignMiwu, viewMiwu } from '../src/miwu/rules.ts';
import type { MiwuGame } from '../src/miwu/rules.ts';
import { GRACE_MS, SOCKET_PATH } from '../src/miwu/protocol.ts';
import type { Action, Reply, RoomView, Seat, ToClient, ToServer } from '../src/miwu/protocol.ts';

type Client = Socket<ToServer, ToClient>;
interface Player extends Seat {
  token: string;
  client: Client | null;
  timer?: NodeJS.Timeout;
  played: boolean;
}

const mime: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml', mp3: 'audio/mpeg', png: 'image/png', woff2: 'font/woff2',
};

export function createMiwuServer(clientDir: string, grace = GRACE_MS) {
  const http = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    const path = req.url?.split('?')[0] ?? '';
    if (path === '/miwu') return res.writeHead(308, { Location: '/miwu/' }).end();
    if (path === '/miwu/health') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
    const file = path === '/miwu/' ? 'index.html' : /^\/miwu\/assets\/[\w.-]+$/.test(path) ? path.slice(6) : '';
    const contentType = mime[file.split('.').at(-1)!];
    if (file && contentType && (req.method === 'GET' || req.method === 'HEAD')) {
      const data = await readFile(join(clientDir, file)).catch(() => null);
      if (data) {
        if (file !== 'index.html') res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        return res.writeHead(200, { 'Content-Type': contentType }).end(data);
      }
    }
    res.writeHead(404).end();
  });
  const io = new Server<ToServer, ToClient>(http, {
    path: SOCKET_PATH, serveClient: false, maxHttpBufferSize: 8192,
    allowRequest(req, done) {
      const origin = req.headers.origin;
      done(null, !origin || origin === 'https://chess.zlydev.cn' || origin === 'https://47.95.251.153'
        || /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin));
    },
  });
  const seats = new Map<Faction, Player>();
  const initial = newMiwuGame();
  let game: MiwuGame | null = null;
  let round = 0;
  let draw: RoomView['draw'] = null;
  let lastOffer: Faction | null = null;
  let closing = false;
  const playing = () => !!game && !game.result;
  const owner = (client: Client) => ORDER.find(f => seats.get(f)?.client === client) ?? null;
  function snapshot(me: Faction | null): RoomView {
    const seat = (f: Faction): Seat | null => {
      const p = seats.get(f);
      return p ? { name: p.name, ready: p.ready, offlineUntil: p.offlineUntil } : null;
    };
    // New arrivals never receive another player's game or replay, even after a seat is vacated.
    const finished = !!game?.result && me && seats.get(me)?.played;
    const shown = playing() || finished ? game : null;
    return {
      me, round, phase: finished ? 'finished' : playing() ? 'playing' : 'waiting',
      seats: { wei: seat('wei'), shu: seat('shu'), wu: seat('wu') },
      board: shown ? viewMiwu(shown, me) : viewMiwu(initial, me ?? 'wei'),
      step: shown?.history.length ?? 0, turn: shown?.turn ?? null, eliminated: shown?.eliminated ?? [],
      result: shown?.result ?? null, mvp: shown?.mvp ?? null,
      draw, canOffer: !!me && game?.turn === me && !draw && lastOffer !== me,
      replay: finished && shown ? { history: shown.history, events: shown.events } : null,
    };
  }
  function sync() {
    let guest: RoomView | undefined;
    for (const client of io.sockets.sockets.values()) {
      const me = owner(client);
      client.emit('state', me ? snapshot(me) : guest ??= snapshot(null));
    }
  }
  function startIfReady() {
    if (playing() || !ORDER.every(f => seats.get(f)?.ready && seats.get(f)?.client)) return;
    game = newMiwuGame();
    round++;
    lastOffer = null;
    draw = null;
    for (const seat of seats.values()) { seat.ready = false; seat.played = true; }
  }
  function vacate(f: Faction, reason: 'timeout' | 'exit') {
    clearTimeout(seats.get(f)?.timer);
    seats.delete(f);
    if (game && playing() && !game.eliminated.includes(f)) {
      game = resignMiwu(game, f, reason)!;
      draw = null;
    }
    if (!seats.size) game = null;
  }
  function act(client: Client, a: Action): Reply {
    const me = owner(client);
    const stale = { error: '棋局已更新，请重新操作。' };
    if (!a || a.round !== round) return stale;
    if (a.type === 'sit') {
      if (me || playing() || !ORDER.includes(a.faction) || seats.has(a.faction)) return { error: '该席位暂不可用。' };
      if (typeof a.name !== 'string' || a.name.length > 24) return { error: '昵称过长。' };
      const name = [...a.name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim()].slice(0, 12).join('') || PLAYERS[a.faction].name;
      const token = randomUUID();
      seats.set(a.faction, { name, token, client, offlineUntil: null, ready: false, played: false });
      return { token };
    }
    if (!me) return { error: '请先入座。' };
    if (a.type === 'leave') { vacate(me, 'exit'); return {}; }
    if (a.type === 'ready' && !playing() && typeof a.ready === 'boolean') {
      seats.get(me)!.ready = a.ready;
      startIfReady();
      return {};
    }
    if (!game || game.result || game.eliminated.includes(me)) return stale;
    if (a.type === 'resign') {
      game = resignMiwu(game, me)!;
      draw = null;
      return {};
    }
    if (a.type === 'vote' && draw && !draw.votes.includes(me) && typeof a.agree === 'boolean') {
      if (!a.agree) draw = null;
      else {
        draw.votes.push(me);
        if (ORDER.every(f => game!.eliminated.includes(f) || draw!.votes.includes(f))) {
          game = drawMiwu(game)!;
          draw = null;
        }
      }
      return {};
    }
    if (game.turn !== me || draw) return stale;
    if (a.type === 'offer' && lastOffer !== me) {
      draw = { by: me, votes: [me] };
      lastOffer = me;
      return {};
    }
    if (a.type === 'move' && game.history.length === a.step && a.to) {
      const next = moveMiwu(game, a.pieceId, { x: a.to.x, y: a.to.y });
      if (!next) return { error: '请在本方可走落点行棋。' };
      game = next;
      return {};
    }
    return stale;
  }
  io.on('connection', client => {
    const seat = [...seats.values()].find(p => p.token === client.handshake.auth?.token);
    if (seat) {
      clearTimeout(seat.timer);
      const old = seat.client;
      seat.offlineUntil = null;
      seat.client = client;
      old?.disconnect(true);
      sync();
    } else client.emit('state', snapshot(null));
    client.on('act', (action, ack) => {
      if (typeof ack !== 'function') return;
      const reply = act(client, action);
      ack(reply);
      if (!reply.error) sync();
      else client.emit('state', snapshot(owner(client)));
    });
    client.on('disconnect', () => {
      const f = owner(client);
      if (!f || closing) return;
      const player = seats.get(f)!;
      player.client = null;
      player.ready = false;
      player.offlineUntil = Date.now() + grace;
      player.timer = setTimeout(() => {
        if (seats.get(f) !== player || player.client) return;
        vacate(f, 'timeout');
        sync();
      }, grace);
      player.timer.unref();
      sync();
    });
  });
  return {
    http,
    async close() {
      closing = true;
      for (const player of seats.values()) clearTimeout(player.timer);
      await io.close();
    },
  };
}
