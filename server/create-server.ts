import express from 'express';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { RoomService, type InternalRoom } from './room-service.ts';
import { FiveSoldiersService } from './five-soldiers-service.ts';
import { HorseChessService } from './horse-chess-service.ts';
import { ChineseChessService } from './chinese-chess-service.ts';
import { ChineseExhibitionService } from './chinese-exhibition-service.ts';
import type { ChineseExhibitionState } from '../src/chinese-exhibition.ts';
import { BeastChessService } from './beast-chess-service.ts';
import { MistChessService } from './mist-chess-service.ts';
import { PikafishEngineClient, pikafishConfigFromEnv } from './pikafish-engine.ts';
import type { ChineseEngineClient } from './pikafish-engine.ts';
import { ChineseOpeningBookEngine, loadOpeningBook } from './chinese-opening-book.ts';
import { AuthService, type AuthFailure, type AuthResult } from './auth-service.ts';
import { REMEMBER_SESSION_SECONDS } from '../src/auth.ts';
import type { AuthUser } from '../src/auth.ts';
import type { ClientAck, MoveIntent, PublicLobbySnapshot, PublicRoomSummary, RoomView, SessionReceipt } from '../src/online.ts';
import type { FiveAck, FiveMoveIntent, FiveReceipt, FiveState } from '../src/five-soldiers.ts';
import type { HorseAck, HorseMoveIntent, HorseReceipt, HorseState } from '../src/horse-chess.ts';
import type { ChineseAck, ChineseMoveIntent, ChineseReceipt, ChineseState } from '../src/chinese-chess.ts';
import type { BeastAck, BeastMoveIntent, BeastReceipt, BeastState } from '../src/beast-chess.ts';
import type { MistAck, MistMoveIntent, MistReceipt, MistState } from '../src/mist-chess.ts';

const PUBLIC_LOBBY = 'three-kingdoms-chess:public-lobby';
const AUTH_COOKIE = 'three_chess_session';
const WEB_ORIGINS = ['https://chess.zlydev.cn', 'https://47.95.251.153'];
const ANDROID_ORIGIN = 'https://localhost';
const LOCAL_DEVELOPMENT_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];
const TABLE_NUMBERS = [1, 2] as const;
type VariantTable = (FiveState | HorseState | MistState | BeastState) & { table: 1 | 2 };

export interface OnlineServerOptions {
  authService?: AuthService;
  authDbPath?: string;
  cookieSecure?: boolean;
  now?: () => number;
  chineseEngine?: ChineseEngineClient;
  chineseTopEngine?: ChineseEngineClient;
  chineseEngineMinDelayMs?: number;
  chineseExhibitionEngine?: ChineseEngineClient;
}

function authCookie(token: string, remember: boolean, secure: boolean, crossSite: boolean): string {
  const parts = [`${AUTH_COOKIE}=${token}`, 'Path=/three-chess', 'HttpOnly',
    `SameSite=${crossSite ? 'None' : 'Lax'}`];
  if (remember) parts.push(`Max-Age=${REMEMBER_SESSION_SECONDS}`);
  if (secure || crossSite) parts.push('Secure');
  return parts.join('; ');
}

function clearAuthCookie(secure: boolean, crossSite: boolean): string {
  return `${authCookie('', false, secure, crossSite)}; Max-Age=0`;
}

function cookieToken(header: string | string[] | undefined): string | null {
  const value = Array.isArray(header) ? header.join('; ') : header;
  if (!value) return null;
  for (const item of value.split(';')) {
    const separator = item.indexOf('=');
    if (separator < 0 || item.slice(0, separator).trim() !== AUTH_COOKIE) continue;
    const token = item.slice(separator + 1).trim();
    return token || null;
  }
  return null;
}

export function createOnlineServer(options: OnlineServerOptions = {}) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const app = express();
  const httpServer = createServer(app);
  const allowedOrigins = new Set([
    ...WEB_ORIGINS,
    ANDROID_ORIGIN,
    ...(process.env.NODE_ENV === 'production' ? [] : LOCAL_DEVELOPMENT_ORIGINS),
  ]);
  const originValue = (value: string | string[] | undefined): string | null =>
    typeof value === 'string' && value ? value : null;
  const isLocalDevelopmentOrigin = (value: string | null): boolean =>
    process.env.NODE_ENV !== 'production' && !!value
    && /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(value);
  const allowedOrigin = (value: string | null): boolean =>
    value === null || allowedOrigins.has(value) || isLocalDevelopmentOrigin(value);
  const io = new Server(httpServer, {
    path: '/three-chess/socket.io',
    cors: {
      origin: (origin, callback) => {
        if (allowedOrigin(origin ?? null)) callback(null, true);
        else callback(new Error('Socket.IO origin is not allowed.'));
      },
      credentials: true,
    },
    allowRequest: (request, callback) => {
      const origin = originValue(request.headers.origin);
      callback(allowedOrigin(origin) ? null : 'Socket.IO origin is not allowed.', allowedOrigin(origin));
    },
  });
  const dataRoot = process.env.THREE_CHESS_DATA_DIR
    ? resolve(process.env.THREE_CHESS_DATA_DIR)
    : resolve(root, '.data');
  const now = options.now ?? Date.now;
  const envNumber = (name: string, fallback: number) => {
    const value = Number(process.env[name]);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  const authService = options.authService ?? new AuthService(
    options.authDbPath ?? (process.env.NODE_ENV === 'test' ? ':memory:' : resolve(dataRoot, 'auth.sqlite')),
    {
      now,
      rateLimits: {
        registerAttempts: envNumber('THREE_CHESS_REGISTER_LIMIT', 20),
        registerWindowMs: envNumber('THREE_CHESS_REGISTER_WINDOW_MINUTES', 60) * 60 * 1000,
        loginAttempts: envNumber('THREE_CHESS_LOGIN_LIMIT', 10),
        loginWindowMs: envNumber('THREE_CHESS_LOGIN_WINDOW_MINUTES', 15) * 60 * 1000,
      },
    },
  );
  const cookieSecure = options.cookieSecure ?? (process.env.NODE_ENV === 'production' && process.env.THREE_CHESS_COOKIE_SECURE !== '0');
  let lobbyTimer: ReturnType<typeof setTimeout> | null = null;
  const lobbySnapshot = (): PublicLobbySnapshot => ({ rooms: rooms.publicRooms(10) });
  const flushLobby = () => {
    lobbyTimer = null;
    io.to(PUBLIC_LOBBY).emit('lobby:rooms', lobbySnapshot());
  };
  const scheduleLobby = () => {
    if (lobbyTimer) return;
    lobbyTimer = setTimeout(flushLobby, 50);
    lobbyTimer.unref?.();
  };
  const broadcast = (room?: InternalRoom) => {
    if (room) {
      if (rooms.getRoom(room.code) !== room) {
        for (const socketId of rooms.spectatorSockets(room)) {
          io.to(socketId).emit('room:closed', room.code);
          io.sockets.sockets.get(socketId)?.leave(room.code);
        }
        rooms.closeSpectators(room);
      } else {
        for (const item of rooms.views(room)) io.to(item.socketId).emit('room:state', item.state);
      }
    }
    scheduleLobby();
  };
  const rooms = new RoomService(broadcast, 60_000, 180_000,
    record => authService.saveCompletedGame(record), now);
  const fiveTables = TABLE_NUMBERS.map(() => new FiveSoldiersService(service => {
    for (const item of service.views()) io.to(item.socketId).emit('five:state', item.state);
  }, 60_000, 60_000, now));
  const horseTables = TABLE_NUMBERS.map(() => new HorseChessService(service => {
    for (const item of service.views()) io.to(item.socketId).emit('horse:state', item.state);
  }, 60_000, now));
  const pikafishConfig = pikafishConfigFromEnv();
  const pikafish = options.chineseEngine ?? new PikafishEngineClient({ ...pikafishConfig, ponder: false });
  const topEngineClient = options.chineseTopEngine ?? options.chineseEngine ?? new PikafishEngineClient({
    ...pikafishConfig,
    threads: pikafishConfig.grandmasterThreads,
    hashMb: pikafishConfig.grandmasterHashMb,
    moveTimeMs: pikafishConfig.grandmasterMoveTimeMs,
    ponder: pikafishConfig.ponder,
  });
  const topPikafish = options.chineseTopEngine || options.chineseEngine
    ? topEngineClient
    : new ChineseOpeningBookEngine(topEngineClient, loadOpeningBook());
  const engineMinDelayMs = options.chineseEngineMinDelayMs
    ?? (options.chineseEngine || options.chineseTopEngine ? 0 : 1_000);
  const chineseTables = ([1, 2] as const).map(table => new ChineseChessService(service => {
    for (const item of service.views()) io.to(item.socketId).emit('chinese:state', item.state);
  }, 60_000, now, pikafish, record => authService.saveCompletedChineseGame(record), table, topPikafish, engineMinDelayMs));
  const chinese = chineseTables[0];
  const chineseFor = (value: unknown): ChineseChessService =>
    value === 2 || value === '2' ? chineseTables[1] : chineseTables[0];
  const broadcastChinese = (service: ChineseChessService) => {
    for (const item of service.views()) io.to(item.socketId).emit('chinese:state', item.state);
  };
  const exhibitionEngine = options.chineseExhibitionEngine
    ?? options.chineseEngine
    ?? new PikafishEngineClient({ ...pikafishConfig, ponder: false });
  const chineseExhibition = new ChineseExhibitionService(service => {
    for (const item of service.views()) io.to(item.socketId).emit('chinese:exhibition-state', item.state);
  }, exhibitionEngine, undefined, topPikafish);
  const mistTables = TABLE_NUMBERS.map(() => new MistChessService(service => {
    for (const item of service.views()) io.to(item.socketId).emit('mist:state', item.state);
  }, 60_000, now, record => authService.saveCompletedMistGame(record)));
  const beastTables = TABLE_NUMBERS.map(() => new BeastChessService(service => {
    for (const item of service.views()) io.to(item.socketId).emit('beast:state', item.state);
  }, 60_000, now));
  const variantTables = { five: fiveTables, horse: horseTables, mist: mistTables, beast: beastTables };
  const internalError = <T>(done: (ack: ClientAck<T>) => void) =>
    done({ ok: false, code: 'INTERNAL_ERROR', error: '服务器暂时无法处理请求，请稍后重试。' });
  const fiveInternalError = <T>(done: (ack: FiveAck<T>) => void) =>
    done({ ok: false, code: 'INTERNAL_ERROR', error: '服务器暂时无法处理请求，请稍后重试。' });
  const horseInternalError = <T>(done: (ack: HorseAck<T>) => void) =>
    done({ ok: false, code: 'INTERNAL_ERROR', error: '服务器暂时无法处理请求，请稍后重试。' });
  const chineseInternalError = <T>(done: (ack: ChineseAck<T>) => void) =>
    done({ ok: false, code: 'INTERNAL_ERROR', error: '服务器暂时无法处理请求，请稍后重试。' });
  const mistInternalError = <T>(done: (ack: MistAck<T>) => void) =>
    done({ ok: false, code: 'INTERNAL_ERROR', error: '服务器暂时无法处理请求，请稍后重试。' });
  const beastInternalError = <T>(done: (ack: BeastAck<T>) => void) =>
    done({ ok: false, code: 'INTERNAL_ERROR', error: '服务器暂时无法处理请求，请稍后重试。' });

  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
  app.use('/three-chess/api', (request, response, next) => {
    const origin = originValue(request.headers.origin);
    if (origin === null) return next();
    response.vary('Origin');
    if (!allowedOrigin(origin))
      return response.status(403).json({ ok: false, code: 'ORIGIN_NOT_ALLOWED', error: '请求来源不受支持。' });
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Access-Control-Allow-Credentials', 'true');
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    response.setHeader('Access-Control-Max-Age', '600');
    if (request.method === 'OPTIONS') return response.status(204).end();
    next();
  });
  app.use('/three-chess/api/auth', express.json({ limit: '700kb', type: 'application/json' }));
  app.get('/three-chess/api/avatar/:userId', (request, response) => {
    const avatar = authService.avatarData(request.params.userId);
    if (!avatar) return response.status(404).type('text/plain').send('Avatar not found');
    response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    response.type(avatar.mime).send(avatar.data);
  });
  app.use('/three-chess/api/auth', (_request, response, next) => {
    response.setHeader('Cache-Control', 'no-store');
    next();
  });
  const requestUser = (request: express.Request): AuthUser | null =>
    authService.authenticate(cookieToken(request.headers.cookie));
  const crossSiteRequest = (request: express.Request): boolean =>
    originValue(request.headers.origin) === ANDROID_ORIGIN;
  const sendAuthFailure = (response: express.Response, result: AuthFailure) => {
    if (result.retryAfterSeconds) response.setHeader('Retry-After', String(result.retryAfterSeconds));
    response.status(result.status).json({ ok: false, code: result.code, error: result.error });
  };
  const sendAuthSuccess = (request: express.Request, response: express.Response, result: AuthResult) => {
    if (!result.ok) return sendAuthFailure(response, result);
    if (result.sessionToken) response.setHeader('Set-Cookie',
      authCookie(result.sessionToken, result.remember === true, cookieSecure, crossSiteRequest(request)));
    response.json({ ok: true, user: result.user });
  };
  app.get('/three-chess/api/auth/me', (request, response) => {
    const user = requestUser(request);
    if (!user && cookieToken(request.headers.cookie))
      response.setHeader('Set-Cookie', clearAuthCookie(cookieSecure, crossSiteRequest(request)));
    response.json({ ok: true, user });
  });
  app.post('/three-chess/api/auth/register', async (request, response, next) => {
    try {
      const result = await authService.register(request.body?.username, request.body?.password,
        request.body?.remember === true, request.ip ?? 'unknown');
      sendAuthSuccess(request, response, result);
    } catch (error) { next(error); }
  });
  app.post('/three-chess/api/auth/login', async (request, response, next) => {
    try {
      const result = await authService.login(request.body?.username, request.body?.password, request.body?.remember === true, request.ip ?? 'unknown');
      sendAuthSuccess(request, response, result);
    } catch (error) { next(error); }
  });
  app.post('/three-chess/api/auth/logout', (request, response) => {
    authService.logout(cookieToken(request.headers.cookie));
    response.setHeader('Set-Cookie', clearAuthCookie(cookieSecure, crossSiteRequest(request)));
    response.json({ ok: true });
  });
  app.post('/three-chess/api/auth/password', async (request, response, next) => {
    const user = requestUser(request);
    if (!user) return response.status(401).json({ ok: false, code: 'UNAUTHENTICATED', error: '请先登录。' });
    try {
      const result = await authService.changePassword(user, request.body?.currentPassword, request.body?.newPassword,
        request.body?.remember === true);
      sendAuthSuccess(request, response, result);
    } catch (error) { next(error); }
  });
  app.post('/three-chess/api/auth/avatar', (request, response, next) => {
    const user = requestUser(request);
    if (!user) return response.status(401).json({ ok: false, code: 'UNAUTHENTICATED', error: '请先登录。' });
    try {
      sendAuthSuccess(request, response, authService.setAvatar(user, request.body?.avatarData ?? null));
    } catch (error) { next(error); }
  });
  app.use('/three-chess/api/auth', (_request, response) => response.status(404).json({ ok: false, code: 'NOT_FOUND', error: '接口不存在。' }));
  app.use('/three-chess/api/auth', (error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    console.error('Authentication request failed', error);
    response.status(500).json({ ok: false, code: 'INTERNAL_ERROR', error: '账号服务暂时不可用，请稍后重试。' });
  });
  app.use('/three-chess/api/games', (_request, response, next) => {
    response.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.get('/three-chess/api/games/recent', (request, response) => {
    const user = requestUser(request);
    if (!user) return response.status(401).json({ ok: false, code: 'UNAUTHENTICATED', error: '请先登录。' });
    response.json({ ok: true, games: authService.recentGames(user.id, 5) });
  });
  app.get('/three-chess/api/games/mist/recent', (request, response) => {
    const user = requestUser(request);
    if (!user) return response.status(401).json({ ok: false, code: 'UNAUTHENTICATED', error: '请先登录。' });
    response.json({ ok: true, games: authService.recentMistGames(user.id, 5) });
  });
  app.get('/three-chess/api/games/mist/:gameId', (request, response) => {
    const user = requestUser(request);
    if (!user) return response.status(401).json({ ok: false, code: 'UNAUTHENTICATED', error: '请先登录。' });
    const game = authService.mistGameForUser(user.id, request.params.gameId);
    if (!game) return response.status(404).json({ ok: false, code: 'GAME_NOT_FOUND', error: '没有找到这盘迷雾象棋棋谱。' });
    response.json({ ok: true, game });
  });
  app.get('/three-chess/api/games/chinese/recent', (request, response) => {
    const user = requestUser(request);
    if (!user) return response.status(401).json({ ok: false, code: 'UNAUTHENTICATED', error: '请先登录。' });
    response.json({ ok: true, games: authService.recentChineseGames(user.id, 5) });
  });
  app.get('/three-chess/api/games/chinese/:gameId', (request, response) => {
    const user = requestUser(request);
    if (!user) return response.status(401).json({ ok: false, code: 'UNAUTHENTICATED', error: '请先登录。' });
    const game = authService.chineseGameForUser(user.id, request.params.gameId);
    if (!game) return response.status(404).json({ ok: false, code: 'GAME_NOT_FOUND', error: '没有找到这盘中国象棋棋谱。' });
    response.json({ ok: true, game });
  });
  app.get('/three-chess/api/games/:gameId', (request, response) => {
    const user = requestUser(request);
    if (!user) return response.status(401).json({ ok: false, code: 'UNAUTHENTICATED', error: '请先登录。' });
    const game = authService.gameForUser(user.id, request.params.gameId);
    if (!game) return response.status(404).json({ ok: false, code: 'GAME_NOT_FOUND', error: '没有找到这盘历史对局。' });
    response.json({ ok: true, game });
  });
  app.use('/three-chess/api/games', (error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    console.error('Game history request failed', error);
    response.status(500).json({ ok: false, code: 'INTERNAL_ERROR', error: '历史对局暂时无法读取。' });
  });
  app.get('/three-chess/api/health', (_request, response) => response.json({
    ok: true, service: 'three-kingdoms-chess', storage: 'memory', accounts: 'sqlite',
  }));
  const sendIndex = (_request: express.Request, response: express.Response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.sendFile(resolve(root, 'dist/index.html'));
  };
  app.get(['/three-chess', '/three-chess/'], sendIndex);
  app.use('/three-chess/audio', express.static(resolve(root, 'dist/audio'), { index: false, maxAge: '1h' }));
  app.use('/three-chess/audio', (_request, response) => response.status(404).type('text/plain').send('Audio not found'));
  app.use('/three-chess', express.static(resolve(root, 'dist'), { index: false, immutable: true, maxAge: '1y' }));
  app.get('/three-chess/{*path}', sendIndex);

  io.on('connection', socket => {
    const chinese = chineseFor(socket.handshake.query.table);
    // Bind the table for the whole connection, including resume, move and disconnect.
    // Clients released before the two-table lobby always play on table 1.
    const table = socket.handshake.auth?.tableId ?? socket.handshake.query.table;
    const tableIndex = table === 2 || table === '2' ? 1 : 0;
    const five = fiveTables[tableIndex];
    const horse = horseTables[tableIndex];
    const mist = mistTables[tableIndex];
    const beast = beastTables[tableIndex];
    const currentUser = (): AuthUser | null => {
      const user = authService.authenticate(cookieToken(socket.handshake.headers.cookie));
      rooms.setSocketAccount(socket.id, user?.id ?? null, user?.avatarUrl ?? null);
      five.setSocketAccount(socket.id, user?.id ?? null, user?.avatarUrl ?? null);
      horse.setSocketAccount(socket.id, user?.id ?? null, user?.avatarUrl ?? null);
      chinese.setSocketAccount(socket.id, user?.id ?? null, user?.avatarUrl ?? null);
      mist.setSocketAccount(socket.id, user?.id ?? null, user?.avatarUrl ?? null);
      beast.setSocketAccount(socket.id, user?.id ?? null, user?.avatarUrl ?? null);
      return user;
    };
    currentUser();
    socket.on('lobby:subscribe', (_payload: unknown, done: (ack: ClientAck<PublicLobbySnapshot>) => void) => {
      if (typeof done !== 'function') return;
      currentUser();
      socket.join(PUBLIC_LOBBY);
      done({ ok: true, data: lobbySnapshot() });
    });
    socket.on('lobby:unsubscribe', (_payload: unknown, done: (ack: ClientAck) => void) => {
      if (typeof done !== 'function') return;
      socket.leave(PUBLIC_LOBBY);
      done({ ok: true, data: undefined });
    });
    for (const [game, tables] of Object.entries(variantTables)) {
      socket.on(`${game}:tables`, (_payload: unknown, done: (ack: ClientAck<VariantTable[]>) => void) => {
        if (typeof done !== 'function') return;
        // Listing a table never registers a spectator or sends the board or move history.
        const data = tables.map((service, index) => ({ ...service.tableSummary(), table: TABLE_NUMBERS[index] }));
        done({ ok: true, data });
      });
    }
    socket.on('five:inspect', (_payload: unknown, done: (ack: FiveAck<FiveState>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        done(five.inspect());
      } catch { fiveInternalError(done); }
    });
    socket.on('five:watch', (_payload: unknown, done: (ack: FiveAck<FiveState>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        done(five.watch(socket.id));
      } catch { fiveInternalError(done); }
    });
    socket.on('five:unwatch', (_payload: unknown, done: (ack: FiveAck) => void) => {
      if (typeof done !== 'function') return;
      five.unwatch(socket.id);
      done({ ok: true, data: undefined });
    });
    socket.on('five:join', (payload: { nickname?: unknown; side?: unknown }, done: (ack: FiveAck<FiveReceipt>) => void) => {
      if (typeof done !== 'function') return;
      try {
        const user = currentUser();
        const result = five.join(user?.username ?? payload?.nickname, payload?.side, socket.id);
        done(result.ack);
        if (result.changed) for (const item of five.views()) io.to(item.socketId).emit('five:state', item.state);
      } catch { fiveInternalError(done); }
    });
    socket.on('five:resume', (payload: { reconnectToken?: unknown }, done: (ack: FiveAck<FiveReceipt>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = five.resume(payload?.reconnectToken, socket.id);
        if (result.ok && result.replacedSocketId) {
          io.to(result.replacedSocketId).emit('five:session-replaced');
          io.sockets.sockets.get(result.replacedSocketId)?.disconnect(true);
        }
        done(result.ack);
        if (result.changed) for (const item of five.views()) io.to(item.socketId).emit('five:state', item.state);
      } catch { fiveInternalError(done); }
    });
    socket.on('five:choose-side', (payload: { reconnectToken?: unknown; side?: unknown }, done: (ack: FiveAck<{ state: FiveState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = five.chooseSide(payload?.reconnectToken, payload?.side, socket.id);
        done(result.ack);
        if (result.changed) for (const item of five.views()) io.to(item.socketId).emit('five:state', item.state);
      } catch { fiveInternalError(done); }
    });
    socket.on('five:ready', (payload: { reconnectToken?: unknown; ready?: unknown }, done: (ack: FiveAck<{ state: FiveState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = five.setReady(payload?.reconnectToken, payload?.ready, socket.id);
        done(result.ack);
        if (result.changed) for (const item of five.views()) io.to(item.socketId).emit('five:state', item.state);
      } catch { fiveInternalError(done); }
    });
    socket.on('five:rematch', (payload: { reconnectToken?: unknown }, done: (ack: FiveAck<{ state: FiveState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = five.rematch(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of five.views()) io.to(item.socketId).emit('five:state', item.state);
      } catch { fiveInternalError(done); }
    });
    socket.on('five:move', (payload: { reconnectToken?: unknown; intent?: unknown },
      done: (ack: FiveAck<{ state: FiveState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = five.move(payload?.reconnectToken, payload?.intent as FiveMoveIntent | undefined, socket.id);
        done(result.ack);
        if (result.changed) for (const item of five.views()) io.to(item.socketId).emit('five:state', item.state);
      } catch { fiveInternalError(done); }
    });
    socket.on('five:resign', (payload: { reconnectToken?: unknown }, done: (ack: FiveAck<{ state: FiveState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = five.resign(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of five.views()) io.to(item.socketId).emit('five:state', item.state);
      } catch { fiveInternalError(done); }
    });
    socket.on('five:draw-offer', (payload: { reconnectToken?: unknown }, done: (ack: FiveAck<{ state: FiveState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = five.offerDraw(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of five.views()) io.to(item.socketId).emit('five:state', item.state);
      } catch { fiveInternalError(done); }
    });
    socket.on('five:draw-respond', (payload: { reconnectToken?: unknown; accept?: unknown }, done: (ack: FiveAck<{ state: FiveState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = five.respondDraw(payload?.reconnectToken, payload?.accept, socket.id);
        done(result.ack);
        if (result.changed) for (const item of five.views()) io.to(item.socketId).emit('five:state', item.state);
      } catch { fiveInternalError(done); }
    });
    socket.on('five:leave', (payload: { reconnectToken?: unknown }, done: (ack: FiveAck) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = five.leave(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of five.views()) io.to(item.socketId).emit('five:state', item.state);
      } catch { fiveInternalError(done); }
    });
    socket.on('horse:inspect', (_payload: unknown, done: (ack: HorseAck<HorseState>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        done(horse.inspect());
      } catch { horseInternalError(done); }
    });
    socket.on('horse:watch', (_payload: unknown, done: (ack: HorseAck<HorseState>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        done(horse.watch(socket.id));
      } catch { horseInternalError(done); }
    });
    socket.on('horse:unwatch', (_payload: unknown, done: (ack: HorseAck) => void) => {
      if (typeof done !== 'function') return;
      horse.unwatch(socket.id);
      done({ ok: true, data: undefined });
    });
    socket.on('horse:join', (payload: { nickname?: unknown; side?: unknown }, done: (ack: HorseAck<HorseReceipt>) => void) => {
      if (typeof done !== 'function') return;
      try {
        const user = currentUser();
        const result = horse.join(user?.username ?? payload?.nickname, payload?.side, socket.id);
        done(result.ack);
        if (result.changed) for (const item of horse.views()) io.to(item.socketId).emit('horse:state', item.state);
      } catch { horseInternalError(done); }
    });
    socket.on('horse:resume', (payload: { reconnectToken?: unknown }, done: (ack: HorseAck<HorseReceipt>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = horse.resume(payload?.reconnectToken, socket.id);
        if (result.ok && result.replacedSocketId) {
          io.to(result.replacedSocketId).emit('horse:session-replaced');
          io.sockets.sockets.get(result.replacedSocketId)?.disconnect(true);
        }
        done(result.ack);
        if (result.changed) for (const item of horse.views()) io.to(item.socketId).emit('horse:state', item.state);
      } catch { horseInternalError(done); }
    });
    socket.on('horse:choose-side', (payload: { reconnectToken?: unknown; side?: unknown }, done: (ack: HorseAck<{ state: HorseState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = horse.chooseSide(payload?.reconnectToken, payload?.side, socket.id);
        done(result.ack);
        if (result.changed) for (const item of horse.views()) io.to(item.socketId).emit('horse:state', item.state);
      } catch { horseInternalError(done); }
    });
    socket.on('horse:ready', (payload: { reconnectToken?: unknown; ready?: unknown }, done: (ack: HorseAck<{ state: HorseState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = horse.setReady(payload?.reconnectToken, payload?.ready, socket.id);
        done(result.ack);
        if (result.changed) for (const item of horse.views()) io.to(item.socketId).emit('horse:state', item.state);
      } catch { horseInternalError(done); }
    });
    socket.on('horse:rematch', (payload: { reconnectToken?: unknown }, done: (ack: HorseAck<{ state: HorseState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = horse.rematch(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of horse.views()) io.to(item.socketId).emit('horse:state', item.state);
      } catch { horseInternalError(done); }
    });
    socket.on('horse:move', (payload: { reconnectToken?: unknown; intent?: unknown },
      done: (ack: HorseAck<{ state: HorseState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = horse.move(payload?.reconnectToken, payload?.intent as HorseMoveIntent | undefined, socket.id);
        done(result.ack);
        if (result.changed) for (const item of horse.views()) io.to(item.socketId).emit('horse:state', item.state);
      } catch { horseInternalError(done); }
    });
    socket.on('horse:resign', (payload: { reconnectToken?: unknown }, done: (ack: HorseAck<{ state: HorseState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = horse.resign(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of horse.views()) io.to(item.socketId).emit('horse:state', item.state);
      } catch { horseInternalError(done); }
    });
    socket.on('horse:draw-offer', (payload: { reconnectToken?: unknown }, done: (ack: HorseAck<{ state: HorseState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = horse.offerDraw(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of horse.views()) io.to(item.socketId).emit('horse:state', item.state);
      } catch { horseInternalError(done); }
    });
    socket.on('horse:draw-respond', (payload: { reconnectToken?: unknown; accept?: unknown }, done: (ack: HorseAck<{ state: HorseState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = horse.respondDraw(payload?.reconnectToken, payload?.accept, socket.id);
        done(result.ack);
        if (result.changed) for (const item of horse.views()) io.to(item.socketId).emit('horse:state', item.state);
      } catch { horseInternalError(done); }
    });
    socket.on('horse:leave', (payload: { reconnectToken?: unknown }, done: (ack: HorseAck) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = horse.leave(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of horse.views()) io.to(item.socketId).emit('horse:state', item.state);
      } catch { horseInternalError(done); }
    });
    socket.on('chinese:exhibition-watch', (_payload: unknown, done: (ack: ChineseAck<ChineseExhibitionState>) => void) => {
      if (typeof done !== 'function') return;
      done({ ok: true, data: chineseExhibition.watch(socket.id) });
    });
    socket.on('chinese:exhibition-unwatch', (_payload: unknown, done: (ack: ChineseAck) => void) => {
      if (typeof done !== 'function') return;
      chineseExhibition.unwatch(socket.id);
      done({ ok: true, data: undefined });
    });
    socket.on('chinese:exhibition-select', (payload: { side?: unknown; tier?: unknown }, done: (ack: ChineseAck<ChineseExhibitionState>) => void) => {
      if (typeof done !== 'function') return;
      const side = payload?.side;
      const tier = payload?.tier;
      if (side !== 'red' && side !== 'black') {
        done({ ok: false, code: 'INVALID_SIDE', error: '请选择红方或黑方。' });
        return;
      }
      if (tier !== 'grandmaster' && tier !== 'master' && tier !== 'training' && tier !== 'beginner' && tier !== 'novice') {
        done({ ok: false, code: 'INVALID_TIER', error: '请选择正确的软件档位。' });
        return;
      }
      done({ ok: true, data: chineseExhibition.selectTier(side, tier) });
    });
    socket.on('chinese:exhibition-restart', (_payload: unknown, done: (ack: ChineseAck<ChineseExhibitionState>) => void) => {
      if (typeof done !== 'function') return;
      done({ ok: true, data: chineseExhibition.restart() });
    });
    socket.on('chinese:exhibition-reset', (_payload: unknown, done: (ack: ChineseAck<ChineseExhibitionState>) => void) => {
      if (typeof done !== 'function') return;
      done({ ok: true, data: chineseExhibition.reset() });
    });
    socket.on('chinese:tables', (_payload: unknown, done: (ack: ChineseAck<Array<ChineseState | null>>) => void) => {
      if (typeof done !== 'function') return;
      const tables = chineseTables.map(service => {
        const snapshot = service.inspect();
        return snapshot.ok ? snapshot.data : null;
      });
      done({ ok: true, data: tables });
    });
    socket.on('chinese:inspect', (_payload: unknown, done: (ack: ChineseAck<ChineseState>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        done(chinese.inspect());
      } catch { chineseInternalError(done); }
    });
    socket.on('chinese:watch', (_payload: unknown, done: (ack: ChineseAck<ChineseState>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        done(chinese.watch(socket.id));
      } catch { chineseInternalError(done); }
    });
    socket.on('chinese:unwatch', (_payload: unknown, done: (ack: ChineseAck) => void) => {
      if (typeof done !== 'function') return;
      chinese.unwatch(socket.id);
      done({ ok: true, data: undefined });
    });
    socket.on('chinese:join', (payload: { nickname?: unknown; side?: unknown }, done: (ack: ChineseAck<ChineseReceipt>) => void) => {
      if (typeof done !== 'function') return;
      try {
        const user = currentUser();
        const result = chinese.join(user?.username ?? payload?.nickname, payload?.side, socket.id);
        done(result.ack);
        if (result.changed) for (const item of chinese.views()) io.to(item.socketId).emit('chinese:state', item.state);
      } catch { chineseInternalError(done); }
    });
    socket.on('chinese:resume', (payload: { reconnectToken?: unknown }, done: (ack: ChineseAck<ChineseReceipt>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = chinese.resume(payload?.reconnectToken, socket.id);
        if (result.ok && result.replacedSocketId) {
          io.to(result.replacedSocketId).emit('chinese:session-replaced');
          io.sockets.sockets.get(result.replacedSocketId)?.disconnect(true);
        }
        done(result.ack);
        if (result.changed) for (const item of chinese.views()) io.to(item.socketId).emit('chinese:state', item.state);
      } catch { chineseInternalError(done); }
    });
    socket.on('chinese:choose-side', (payload: { reconnectToken?: unknown; side?: unknown }, done: (ack: ChineseAck<{ state: ChineseState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = chinese.chooseSide(payload?.reconnectToken, payload?.side, socket.id);
        done(result.ack);
        if (result.changed) for (const item of chinese.views()) io.to(item.socketId).emit('chinese:state', item.state);
      } catch { chineseInternalError(done); }
    });
    socket.on('chinese:engine-select', (payload: { reconnectToken?: unknown; side?: unknown; tier?: unknown }, done: (ack: ChineseAck<{ state: ChineseState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = chinese.selectEngine(payload?.reconnectToken, payload?.side, socket.id, payload?.tier);
        done(result.ack);
        if (result.changed) for (const item of chinese.views()) io.to(item.socketId).emit('chinese:state', item.state);
      } catch { chineseInternalError(done); }
    });
    socket.on('chinese:engine-remove', (payload: { reconnectToken?: unknown }, done: (ack: ChineseAck<{ state: ChineseState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = chinese.removeEngine(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of chinese.views()) io.to(item.socketId).emit('chinese:state', item.state);
      } catch { chineseInternalError(done); }
    });
    socket.on('chinese:engine-retry', (payload: { reconnectToken?: unknown }, done: (ack: ChineseAck<{ state: ChineseState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = chinese.retryEngine(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of chinese.views()) io.to(item.socketId).emit('chinese:state', item.state);
      } catch { chineseInternalError(done); }
    });
    socket.on('chinese:ready', (payload: { reconnectToken?: unknown; ready?: unknown }, done: (ack: ChineseAck<{ state: ChineseState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = chinese.setReady(payload?.reconnectToken, payload?.ready, socket.id);
        done(result.ack);
        if (result.changed) for (const item of chinese.views()) io.to(item.socketId).emit('chinese:state', item.state);
      } catch { chineseInternalError(done); }
    });
    socket.on('chinese:rematch', (payload: { reconnectToken?: unknown }, done: (ack: ChineseAck<{ state: ChineseState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = chinese.rematch(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of chinese.views()) io.to(item.socketId).emit('chinese:state', item.state);
      } catch { chineseInternalError(done); }
    });
    socket.on('chinese:move', (payload: { reconnectToken?: unknown; intent?: unknown },
      done: (ack: ChineseAck<{ state: ChineseState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = chinese.move(payload?.reconnectToken, payload?.intent as ChineseMoveIntent | undefined, socket.id);
        done(result.ack);
        if (result.changed) for (const item of chinese.views()) io.to(item.socketId).emit('chinese:state', item.state);
      } catch { chineseInternalError(done); }
    });
    socket.on('chinese:resign', (payload: { reconnectToken?: unknown }, done: (ack: ChineseAck<{ state: ChineseState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = chinese.resign(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of chinese.views()) io.to(item.socketId).emit('chinese:state', item.state);
      } catch { chineseInternalError(done); }
    });
    socket.on('chinese:engine-draw-offer', async (payload: { reconnectToken?: unknown }, done: (ack: ChineseAck<{ state: ChineseState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = await chinese.offerEngineDraw(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of chinese.views()) io.to(item.socketId).emit('chinese:state', item.state);
      } catch { chineseInternalError(done); }
    });
    socket.on('chinese:draw-offer', (payload: { reconnectToken?: unknown }, done: (ack: ChineseAck<{ state: ChineseState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = chinese.offerDraw(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of chinese.views()) io.to(item.socketId).emit('chinese:state', item.state);
      } catch { chineseInternalError(done); }
    });
    socket.on('chinese:draw-respond', (payload: { reconnectToken?: unknown; accept?: unknown }, done: (ack: ChineseAck<{ state: ChineseState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = chinese.respondDraw(payload?.reconnectToken, payload?.accept, socket.id);
        done(result.ack);
        if (result.changed) for (const item of chinese.views()) io.to(item.socketId).emit('chinese:state', item.state);
      } catch { chineseInternalError(done); }
    });
    socket.on('chinese:leave', (payload: { reconnectToken?: unknown }, done: (ack: ChineseAck) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = chinese.leave(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of chinese.views()) io.to(item.socketId).emit('chinese:state', item.state);
      } catch { chineseInternalError(done); }
    });
    socket.on('mist:inspect', (_payload: unknown, done: (ack: MistAck<MistState>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        done(mist.inspect(socket.id));
      } catch { mistInternalError(done); }
    });
    socket.on('mist:watch', (_payload: unknown, done: (ack: MistAck<MistState>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        done(mist.watch(socket.id));
      } catch { mistInternalError(done); }
    });
    socket.on('mist:unwatch', (_payload: unknown, done: (ack: MistAck) => void) => {
      if (typeof done !== 'function') return;
      mist.unwatch(socket.id);
      done({ ok: true, data: undefined });
      for (const item of mist.views()) io.to(item.socketId).emit('mist:state', item.state);
    });
    socket.on('mist:join', (payload: { nickname?: unknown; side?: unknown }, done: (ack: MistAck<MistReceipt>) => void) => {
      if (typeof done !== 'function') return;
      try {
        const user = currentUser();
        const result = mist.join(user?.username ?? payload?.nickname, payload?.side, socket.id);
        done(result.ack);
        if (result.changed) for (const item of mist.views()) io.to(item.socketId).emit('mist:state', item.state);
      } catch { mistInternalError(done); }
    });
    socket.on('mist:resume', (payload: { reconnectToken?: unknown }, done: (ack: MistAck<MistReceipt>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = mist.resume(payload?.reconnectToken, socket.id);
        if (result.ok && result.replacedSocketId) {
          io.to(result.replacedSocketId).emit('mist:session-replaced');
          io.sockets.sockets.get(result.replacedSocketId)?.disconnect(true);
        }
        done(result.ack);
        if (result.changed) for (const item of mist.views()) io.to(item.socketId).emit('mist:state', item.state);
      } catch { mistInternalError(done); }
    });
    socket.on('mist:choose-side', (payload: { reconnectToken?: unknown; side?: unknown }, done: (ack: MistAck<{ state: MistState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = mist.chooseSide(payload?.reconnectToken, payload?.side, socket.id);
        done(result.ack);
        if (result.changed) for (const item of mist.views()) io.to(item.socketId).emit('mist:state', item.state);
      } catch { mistInternalError(done); }
    });
    socket.on('mist:ready', (payload: { reconnectToken?: unknown; ready?: unknown }, done: (ack: MistAck<{ state: MistState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = mist.setReady(payload?.reconnectToken, payload?.ready, socket.id);
        done(result.ack);
        if (result.changed) for (const item of mist.views()) io.to(item.socketId).emit('mist:state', item.state);
      } catch { mistInternalError(done); }
    });
    socket.on('mist:rematch', (payload: { reconnectToken?: unknown }, done: (ack: MistAck<{ state: MistState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = mist.rematch(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of mist.views()) io.to(item.socketId).emit('mist:state', item.state);
      } catch { mistInternalError(done); }
    });
    socket.on('mist:move', (payload: { reconnectToken?: unknown; intent?: unknown },
      done: (ack: MistAck<{ state: MistState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = mist.move(payload?.reconnectToken, payload?.intent as MistMoveIntent | undefined, socket.id);
        done(result.ack);
        if (result.changed) for (const item of mist.views()) io.to(item.socketId).emit('mist:state', item.state);
      } catch { mistInternalError(done); }
    });
    socket.on('mist:resign', (payload: { reconnectToken?: unknown }, done: (ack: MistAck<{ state: MistState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = mist.resign(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of mist.views()) io.to(item.socketId).emit('mist:state', item.state);
      } catch { mistInternalError(done); }
    });
    socket.on('mist:draw-offer', (payload: { reconnectToken?: unknown }, done: (ack: MistAck<{ state: MistState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = mist.offerDraw(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of mist.views()) io.to(item.socketId).emit('mist:state', item.state);
      } catch { mistInternalError(done); }
    });
    socket.on('mist:draw-respond', (payload: { reconnectToken?: unknown; accept?: unknown }, done: (ack: MistAck<{ state: MistState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = mist.respondDraw(payload?.reconnectToken, payload?.accept, socket.id);
        done(result.ack);
        if (result.changed) for (const item of mist.views()) io.to(item.socketId).emit('mist:state', item.state);
      } catch { mistInternalError(done); }
    });
    socket.on('mist:leave', (payload: { reconnectToken?: unknown }, done: (ack: MistAck) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = mist.leave(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of mist.views()) io.to(item.socketId).emit('mist:state', item.state);
      } catch { mistInternalError(done); }
    });
    socket.on('beast:inspect', (_payload: unknown, done: (ack: BeastAck<BeastState>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        done(beast.inspect());
      } catch { beastInternalError(done); }
    });
    socket.on('beast:watch', (_payload: unknown, done: (ack: BeastAck<BeastState>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        done(beast.watch(socket.id));
      } catch { beastInternalError(done); }
    });
    socket.on('beast:unwatch', (_payload: unknown, done: (ack: BeastAck) => void) => {
      if (typeof done !== 'function') return;
      beast.unwatch(socket.id);
      done({ ok: true, data: undefined });
    });
    socket.on('beast:join', (payload: { nickname?: unknown; side?: unknown }, done: (ack: BeastAck<BeastReceipt>) => void) => {
      if (typeof done !== 'function') return;
      try {
        const user = currentUser();
        const result = beast.join(user?.username ?? payload?.nickname, payload?.side, socket.id);
        done(result.ack);
        if (result.changed) for (const item of beast.views()) io.to(item.socketId).emit('beast:state', item.state);
      } catch { beastInternalError(done); }
    });
    socket.on('beast:resume', (payload: { reconnectToken?: unknown }, done: (ack: BeastAck<BeastReceipt>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = beast.resume(payload?.reconnectToken, socket.id);
        if (result.ok && result.replacedSocketId) {
          io.to(result.replacedSocketId).emit('beast:session-replaced');
          io.sockets.sockets.get(result.replacedSocketId)?.disconnect(true);
        }
        done(result.ack);
        if (result.changed) for (const item of beast.views()) io.to(item.socketId).emit('beast:state', item.state);
      } catch { beastInternalError(done); }
    });
    socket.on('beast:choose-side', (payload: { reconnectToken?: unknown; side?: unknown }, done: (ack: BeastAck<{ state: BeastState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = beast.chooseSide(payload?.reconnectToken, payload?.side, socket.id);
        done(result.ack);
        if (result.changed) for (const item of beast.views()) io.to(item.socketId).emit('beast:state', item.state);
      } catch { beastInternalError(done); }
    });
    socket.on('beast:ready', (payload: { reconnectToken?: unknown; ready?: unknown }, done: (ack: BeastAck<{ state: BeastState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = beast.setReady(payload?.reconnectToken, payload?.ready, socket.id);
        done(result.ack);
        if (result.changed) for (const item of beast.views()) io.to(item.socketId).emit('beast:state', item.state);
      } catch { beastInternalError(done); }
    });
    socket.on('beast:rematch', (payload: { reconnectToken?: unknown }, done: (ack: BeastAck<{ state: BeastState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = beast.rematch(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of beast.views()) io.to(item.socketId).emit('beast:state', item.state);
      } catch { beastInternalError(done); }
    });
    socket.on('beast:move', (payload: { reconnectToken?: unknown; intent?: unknown },
      done: (ack: BeastAck<{ state: BeastState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = beast.move(payload?.reconnectToken, payload?.intent as BeastMoveIntent | undefined, socket.id);
        done(result.ack);
        if (result.changed) for (const item of beast.views()) io.to(item.socketId).emit('beast:state', item.state);
      } catch { beastInternalError(done); }
    });
    socket.on('beast:resign', (payload: { reconnectToken?: unknown }, done: (ack: BeastAck<{ state: BeastState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = beast.resign(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of beast.views()) io.to(item.socketId).emit('beast:state', item.state);
      } catch { beastInternalError(done); }
    });
    socket.on('beast:draw-offer', (payload: { reconnectToken?: unknown }, done: (ack: BeastAck<{ state: BeastState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = beast.offerDraw(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of beast.views()) io.to(item.socketId).emit('beast:state', item.state);
      } catch { beastInternalError(done); }
    });
    socket.on('beast:draw-respond', (payload: { reconnectToken?: unknown; accept?: unknown }, done: (ack: BeastAck<{ state: BeastState }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = beast.respondDraw(payload?.reconnectToken, payload?.accept, socket.id);
        done(result.ack);
        if (result.changed) for (const item of beast.views()) io.to(item.socketId).emit('beast:state', item.state);
      } catch { beastInternalError(done); }
    });
    socket.on('beast:leave', (payload: { reconnectToken?: unknown }, done: (ack: BeastAck) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = beast.leave(payload?.reconnectToken, socket.id);
        done(result.ack);
        if (result.changed) for (const item of beast.views()) io.to(item.socketId).emit('beast:state', item.state);
      } catch { beastInternalError(done); }
    });
    socket.on('room:watch', (payload: { roomCode?: unknown }, done: (ack: ClientAck<{ state: RoomView }>) => void) => {
      if (typeof done !== 'function') return;
      currentUser();
      const result = rooms.watchRoom(payload?.roomCode, socket.id);
      if (result.ack.ok) {
        const { state, previousCode } = result.ack.data;
        if (previousCode && previousCode !== state.code) socket.leave(previousCode);
        socket.join(state.code);
        done({ ok: true, data: { state } });
      } else done(result.ack);
    });
    socket.on('room:unwatch', (payload: { roomCode?: string }, done: (ack: ClientAck) => void) => {
      if (typeof done !== 'function') return;
      currentUser();
      const code = rooms.unwatch(socket.id, payload?.roomCode);
      if (code) socket.leave(code);
      done({ ok: true, data: undefined });
    });
    socket.on('room:create', (payload: { roomCode?: unknown; nickname?: unknown; listed?: unknown }, done: (ack: ClientAck<SessionReceipt>) => void) => {
      if (typeof done !== 'function') return;
      const user = currentUser();
      const result = rooms.createRoom(payload?.roomCode, user?.username ?? payload?.nickname, socket.id, payload?.listed);
      if (result.ack.ok) socket.join(result.ack.data.roomCode);
      done(result.ack); broadcast(result.room);
    });
    socket.on('room:join', (payload: { roomCode?: unknown; nickname?: unknown }, done: (ack: ClientAck<SessionReceipt>) => void) => {
      if (typeof done !== 'function') return;
      const user = currentUser();
      const result = rooms.joinRoom(payload?.roomCode, user?.username ?? payload?.nickname, socket.id);
      if (result.ack.ok) socket.join(result.ack.data.roomCode);
      done(result.ack); broadcast(result.room);
    });
    socket.on('room:inspect', (payload: { roomCode?: unknown }, done: (ack: ClientAck<PublicRoomSummary>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        done(rooms.inspectRoom(payload?.roomCode).ack);
      } catch { internalError(done); }
    });
    socket.on('room:claim-seat', async (payload: { roomCode?: unknown; nickname?: unknown; faction?: unknown; listed?: unknown },
      done: (ack: ClientAck<SessionReceipt>) => void) => {
      if (typeof done !== 'function') return;
      try {
        const user = currentUser();
        const result = await rooms.claimSeat(payload?.roomCode, user?.username ?? payload?.nickname,
          payload?.faction, payload?.listed, socket.id);
        if (result.ack.ok) socket.join(result.ack.data.roomCode);
        done(result.ack); broadcast(result.room);
      } catch { internalError(done); }
    });
    socket.on('room:resume', (payload: { roomCode?: unknown; reconnectToken?: unknown }, done: (ack: ClientAck<SessionReceipt>) => void) => {
      if (typeof done !== 'function') return;
      currentUser();
      const result = rooms.resumeRoom(payload?.roomCode, payload?.reconnectToken, socket.id);
      if (result.ack.ok) socket.join(result.ack.data.roomCode);
      if (result.replacedSocketId) {
        io.to(result.replacedSocketId).emit('session:replaced');
        io.sockets.sockets.get(result.replacedSocketId)?.disconnect(true);
      }
      done(result.ack); broadcast(result.room);
    });
    socket.on('room:choose-faction', (payload: { roomCode?: unknown; reconnectToken?: unknown; faction?: unknown; round?: unknown }, done: (ack: ClientAck<{ state: RoomView }>) => void) => {
      if (typeof done !== 'function') return;
      currentUser();
      const result = rooms.chooseFaction(payload?.roomCode, payload?.reconnectToken, payload?.faction, payload?.round, socket.id);
      done(result.ack); broadcast(result.room);
    });
    socket.on('room:ready', (payload: { roomCode?: unknown; reconnectToken?: unknown; ready?: unknown; round?: unknown }, done: (ack: ClientAck<{ state: RoomView }>) => void) => {
      if (typeof done !== 'function') return;
      currentUser();
      const result = rooms.setReady(payload?.roomCode, payload?.reconnectToken, payload?.ready, payload?.round, socket.id);
      done(result.ack); broadcast(result.room);
    });
    socket.on('room:rematch', async (payload: { roomCode?: unknown; reconnectToken?: unknown; version?: unknown },
      done: (ack: ClientAck<{ state: RoomView }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = await rooms.rematchRoom(payload?.roomCode, payload?.reconnectToken, payload?.version, socket.id);
        done(result.ack); broadcast(result.room);
      } catch { internalError(done); }
    });
    socket.on('room:release-offline', (payload: { roomCode?: unknown; reconnectToken?: unknown; playerId?: unknown },
      done: (ack: ClientAck<{ state: RoomView }>) => void) => {
      if (typeof done !== 'function') return;
      currentUser();
      const result = rooms.releaseOffline(payload?.roomCode, payload?.reconnectToken, payload?.playerId, socket.id);
      done(result.ack); broadcast(result.room);
    });
    socket.on('room:leave', async (payload: { roomCode?: unknown; reconnectToken?: unknown }, done: (ack: ClientAck) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = await rooms.leaveRoom(payload?.roomCode, payload?.reconnectToken, socket.id);
        if (result.ack.ok && result.room) socket.leave(result.room.code);
        done(result.ack); broadcast(result.room);
      } catch { internalError(done); }
    });
    socket.on('game:resign', async (payload: { roomCode?: unknown; reconnectToken?: unknown },
      done: (ack: ClientAck<{ state: RoomView }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = await rooms.resignRoom(payload?.roomCode, payload?.reconnectToken, socket.id);
        done(result.ack); broadcast(result.room);
      } catch { internalError(done); }
    });
    socket.on('game:offer-draw', async (payload: { roomCode?: unknown; reconnectToken?: unknown },
      done: (ack: ClientAck<{ state: RoomView }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = await rooms.offerDraw(payload?.roomCode, payload?.reconnectToken, socket.id);
        done(result.ack); broadcast(result.room);
      } catch { internalError(done); }
    });
    socket.on('game:respond-draw', async (payload: { roomCode?: unknown; reconnectToken?: unknown; offerId?: unknown; vote?: unknown },
      done: (ack: ClientAck<{ state: RoomView }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = await rooms.respondDraw(payload?.roomCode, payload?.reconnectToken, payload?.offerId, payload?.vote, socket.id);
        done(result.ack); broadcast(result.room);
      } catch { internalError(done); }
    });
    socket.on('game:move', async (payload: { roomCode?: unknown; reconnectToken?: unknown; intent?: MoveIntent }, done: (ack: ClientAck<{ state: RoomView }>) => void) => {
      if (typeof done !== 'function') return;
      try {
        currentUser();
        const result = await rooms.submitMove(payload?.roomCode, payload?.reconnectToken, payload?.intent, socket.id);
        done(result.ack); broadcast(result.room);
      } catch { internalError(done); }
    });
    socket.on('disconnect', () => {
      chineseExhibition.unwatch(socket.id);
      broadcast(rooms.disconnect(socket.id));
      if (five.disconnect(socket.id)) for (const item of five.views()) io.to(item.socketId).emit('five:state', item.state);
      if (horse.disconnect(socket.id)) for (const item of horse.views()) io.to(item.socketId).emit('horse:state', item.state);
      if (chinese.disconnect(socket.id)) for (const item of chinese.views()) io.to(item.socketId).emit('chinese:state', item.state);
      if (mist.disconnect(socket.id)) for (const item of mist.views()) io.to(item.socketId).emit('mist:state', item.state);
      if (beast.disconnect(socket.id)) for (const item of beast.views()) io.to(item.socketId).emit('beast:state', item.state);
    });
  });

  return {
    app, httpServer, io, rooms, authService, chinese, chineseTables, chineseExhibition,
    five: fiveTables[0], horse: horseTables[0], mist: mistTables[0], beast: beastTables[0],
    fiveTables, horseTables, mistTables, beastTables,
  };
}
