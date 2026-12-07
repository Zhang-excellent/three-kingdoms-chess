import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  REMEMBER_SESSION_SECONDS,
  SHORT_SESSION_SECONDS,
  passwordError,
  usernameError,
  usernameKey,
  normalizeUsername,
} from '../src/auth.ts';
import type { AuthUser } from '../src/auth.ts';
import type { ArchivedGameRecord, GameEndReason, RecentGameSummary } from '../src/game-history.ts';
import type {
  ArchivedMistGameRecord,
  MistArchivedEndReason,
  RecentMistGameSummary,
} from '../src/mist-game-history.ts';
import type {
  ArchivedChineseGameRecord,
  ChineseArchivedEndReason,
  RecentChineseGameSummary,
} from '../src/chinese-game-history.ts';
import { FixedWindowRateLimiter } from './rate-limit.ts';

const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LENGTH = 64;
const DISABLED_RECOVERY_HASH = 'disabled';

interface UserRow {
  id: string;
  username: string;
  username_key: string;
  password_hash: string;
  recovery_hash: string;
  avatar_data: string | null;
  updated_at: number;
}

interface SessionRow {
  token_hash: string;
  user_id: string;
  expires_at: number;
}

interface SessionUserRow extends UserRow {
  expires_at: number;
}

interface GameRow {
  id: string;
  game_type: string;
  room_code: string;
  room_round: number;
  started_at: number;
  ended_at: number;
  rules_version: string;
  initial_json: string;
  participants_json: string;
  moves_json: string;
  events_json: string;
  final_state_json: string;
  final_pieces_json: string;
  end_reason: string;
  move_count: number;
}

export interface AuthRateLimits {
  registerAttempts: number;
  registerWindowMs: number;
  loginAttempts: number;
  loginWindowMs: number;
  passwordAttempts: number;
  passwordWindowMs: number;
}

const DEFAULT_RATE_LIMITS: AuthRateLimits = {
  registerAttempts: 20,
  registerWindowMs: 60 * 60 * 1000,
  loginAttempts: 10,
  loginWindowMs: 15 * 60 * 1000,
  passwordAttempts: 8,
  passwordWindowMs: 15 * 60 * 1000,
};

export interface AuthSuccess {
  ok: true;
  user: AuthUser;
  sessionToken?: string;
  expiresAt?: number;
  remember?: boolean;
}

export interface AuthFailure {
  ok: false;
  status: number;
  code: string;
  error: string;
  retryAfterSeconds?: number;
}

export type AuthResult = AuthSuccess | AuthFailure;

export interface AuthServiceOptions {
  now?: () => number;
  limiter?: FixedWindowRateLimiter;
  rateLimits?: Partial<AuthRateLimits>;
}

function hashToken(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

async function derivePassword(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, SCRYPT_KEY_LENGTH, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: 64 * 1024 * 1024 },
      (error, key) => error ? reject(error) : resolve(key));
  });
}

async function passwordHash(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derivePassword(password, salt);
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, saltValue, hashValue] = stored.split('$');
  if (scheme !== 'scrypt' || !n || !r || !p || !saltValue || !hashValue) return false;
  const expected = Buffer.from(hashValue, 'base64url');
  const actual = await new Promise<Buffer>((resolve, reject) => {
    scrypt(password, Buffer.from(saltValue, 'base64url'), expected.length,
      { N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 },
      (error, key) => error ? reject(error) : resolve(key));
  });
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

const publicUser = (row: UserRow): AuthUser => ({
  id: row.id,
  username: row.username,
  avatarUrl: row.avatar_data
    ? `/three-chess/api/avatar/${encodeURIComponent(row.id)}?v=${Number(row.updated_at)}`
    : null,
});
const failure = (status: number, code: string, error: string, retryAfterSeconds?: number): AuthFailure =>
  ({ ok: false, status, code, error, retryAfterSeconds });

export class AuthService {
  readonly databasePath: string;
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private readonly limiter: FixedWindowRateLimiter;
  private readonly rateLimits: AuthRateLimits;

  constructor(databasePath: string, options: AuthServiceOptions = {}) {
    this.databasePath = databasePath;
    this.now = options.now ?? Date.now;
    this.limiter = options.limiter ?? new FixedWindowRateLimiter(this.now);
    this.rateLimits = { ...DEFAULT_RATE_LIMITS, ...options.rateLimits };
    if (databasePath !== ':memory:') {
      const directory = dirname(databasePath);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      try { chmodSync(directory, 0o700); } catch { /* Windows may not support POSIX modes. */ }
    }
    this.db = new DatabaseSync(databasePath);
    if (databasePath !== ':memory:') {
      try { chmodSync(databasePath, 0o600); } catch { /* Windows may not support POSIX modes. */ }
    }
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    if (databasePath !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL;');
    this.migrate();
    this.reconcileGameParticipants();
    this.pruneGameHistory();
    this.pruneExpired();
  }

  private migrate(): void {
    const versionRow = this.db.prepare('PRAGMA user_version').get() as unknown as { user_version: number };
    const version = Number(versionRow?.user_version ?? 0);
    if (version > 6) throw new Error(`账号数据库版本 ${version} 高于当前服务支持版本 6。`);
    const gameTable = this.db.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'game_records'",
    ).get() as unknown as { sql: string } | undefined;
    const rebuildGameTables = version < 6 && !!gameTable?.sql
      && /UNIQUE\s*\(\s*room_code\s*,\s*room_round\s*\)/i.test(gameTable.sql);
    if (rebuildGameTables) this.db.exec('PRAGMA foreign_keys = OFF;');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec(`
      CREATE TABLE IF NOT EXISTS auth_users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        username_key TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        recovery_hash TEXT NOT NULL,
        avatar_data TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS auth_sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS auth_sessions_user ON auth_sessions(user_id);
      CREATE INDEX IF NOT EXISTS auth_sessions_expiry ON auth_sessions(expires_at);
      CREATE TABLE IF NOT EXISTS game_records (
        id TEXT PRIMARY KEY,
        game_type TEXT NOT NULL DEFAULT 'three-kingdoms',
        room_code TEXT NOT NULL,
        room_round INTEGER NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER NOT NULL,
        rules_version TEXT NOT NULL,
        initial_json TEXT NOT NULL,
        participants_json TEXT NOT NULL,
        moves_json TEXT NOT NULL,
        events_json TEXT NOT NULL,
        final_state_json TEXT NOT NULL,
        final_pieces_json TEXT NOT NULL,
        end_reason TEXT NOT NULL,
        move_count INTEGER NOT NULL,
        winner TEXT
      );
      CREATE INDEX IF NOT EXISTS game_records_ended ON game_records(ended_at DESC);
      CREATE TABLE IF NOT EXISTS game_participants (
        game_id TEXT NOT NULL REFERENCES game_records(id) ON DELETE CASCADE,
        user_id TEXT REFERENCES auth_users(id) ON DELETE SET NULL,
        player_id TEXT NOT NULL,
        nickname TEXT NOT NULL,
        faction TEXT NOT NULL,
        result TEXT NOT NULL,
        eliminated INTEGER NOT NULL,
        PRIMARY KEY(game_id, player_id),
        UNIQUE(game_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS game_participants_user ON game_participants(user_id, game_id);
      `);
      const columns = this.db.prepare('PRAGMA table_info(auth_users)').all() as unknown as Array<{ name: string }>;
      if (!columns.some(column => column.name === 'avatar_data'))
        this.db.exec('ALTER TABLE auth_users ADD COLUMN avatar_data TEXT');
      const gameColumns = this.db.prepare('PRAGMA table_info(game_records)').all() as unknown as Array<{ name: string }>;
      if (!gameColumns.some(column => column.name === 'game_type'))
        this.db.exec("ALTER TABLE game_records ADD COLUMN game_type TEXT NOT NULL DEFAULT 'three-kingdoms'");
      this.db.exec("UPDATE game_records SET game_type = 'three-kingdoms' WHERE game_type IS NULL OR game_type = ''");
      if (rebuildGameTables) {
        this.db.exec(`
          DROP INDEX IF EXISTS game_records_ended;
          DROP INDEX IF EXISTS game_records_type_ended;
          DROP INDEX IF EXISTS game_participants_user;
          ALTER TABLE game_participants RENAME TO game_participants_legacy;
          ALTER TABLE game_records RENAME TO game_records_legacy;
          CREATE TABLE game_records (
            id TEXT PRIMARY KEY,
            game_type TEXT NOT NULL DEFAULT 'three-kingdoms',
            room_code TEXT NOT NULL,
            room_round INTEGER NOT NULL,
            started_at INTEGER NOT NULL,
            ended_at INTEGER NOT NULL,
            rules_version TEXT NOT NULL,
            initial_json TEXT NOT NULL,
            participants_json TEXT NOT NULL,
            moves_json TEXT NOT NULL,
            events_json TEXT NOT NULL,
            final_state_json TEXT NOT NULL,
            final_pieces_json TEXT NOT NULL,
            end_reason TEXT NOT NULL,
            move_count INTEGER NOT NULL,
            winner TEXT
          );
          CREATE TABLE game_participants (
            game_id TEXT NOT NULL REFERENCES game_records(id) ON DELETE CASCADE,
            user_id TEXT REFERENCES auth_users(id) ON DELETE SET NULL,
            player_id TEXT NOT NULL,
            nickname TEXT NOT NULL,
            faction TEXT NOT NULL,
            result TEXT NOT NULL,
            eliminated INTEGER NOT NULL,
            PRIMARY KEY(game_id, player_id),
            UNIQUE(game_id, user_id)
          );
          INSERT INTO game_records
            (id, game_type, room_code, room_round, started_at, ended_at, rules_version,
             initial_json, participants_json, moves_json, events_json, final_state_json,
             final_pieces_json, end_reason, move_count, winner)
          SELECT id, game_type, room_code, room_round, started_at, ended_at, rules_version,
             initial_json, participants_json, moves_json, events_json, final_state_json,
             final_pieces_json, end_reason, move_count, winner
          FROM game_records_legacy;
          INSERT INTO game_participants
            (game_id, user_id, player_id, nickname, faction, result, eliminated)
          SELECT game_id, user_id, player_id, nickname, faction, result, eliminated
          FROM game_participants_legacy;
          DROP TABLE game_participants_legacy;
          DROP TABLE game_records_legacy;
          CREATE INDEX game_records_ended ON game_records(ended_at DESC);
          CREATE INDEX game_participants_user ON game_participants(user_id, game_id);
        `);
      }
      this.db.exec('CREATE INDEX IF NOT EXISTS game_records_type_ended ON game_records(game_type, ended_at DESC)');
      this.db.exec('PRAGMA user_version = 6');
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      if (rebuildGameTables) this.db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  close(): void {
    this.db.close();
  }

  rateLimit(key: string, limit: number, windowMs: number): AuthFailure | null {
    const result = this.limiter.hit(key, limit, windowMs);
    return result.ok ? null : failure(429, 'RATE_LIMITED', '操作过于频繁，请稍后再试。', result.retryAfterSeconds);
  }

  async register(usernameValue: unknown, passwordValue: unknown, remember: boolean, ip: string): Promise<AuthResult> {
    const limited = this.rateLimit(`register:${ip}`, this.rateLimits.registerAttempts, this.rateLimits.registerWindowMs);
    if (limited) return limited;
    const invalidUsername = usernameError(usernameValue);
    if (invalidUsername) return failure(400, 'INVALID_USERNAME', invalidUsername);
    const invalidPassword = passwordError(passwordValue);
    if (invalidPassword) return failure(400, 'INVALID_PASSWORD', invalidPassword);
    const username = normalizeUsername(usernameValue);
    const key = usernameKey(username);
    const password = passwordValue as string;
    if (this.findByUsernameKey(key)) return failure(409, 'USERNAME_TAKEN', '这个昵称已经有人使用，请换一个');
    const id = randomUUID(), passwordDigest = await passwordHash(password);
    const timestamp = this.now();
    try {
      this.db.prepare(`INSERT INTO auth_users
        (id, username, username_key, password_hash, recovery_hash, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(id, username, key, passwordDigest, DISABLED_RECOVERY_HASH, timestamp, timestamp);
    } catch (error) {
      if (String(error).includes('UNIQUE')) return failure(409, 'USERNAME_TAKEN', '这个昵称已经有人使用，请换一个');
      throw error;
    }
    const user = { id, username, avatarUrl: null }, session = this.createSession(id, remember);
    return { ok: true, user, ...session };
  }

  async login(usernameValue: unknown, passwordValue: unknown, remember: boolean, ip: string): Promise<AuthResult> {
    const key = usernameKey(usernameValue);
    const limited = this.rateLimit(`login:${ip}:${key || '-'}`, this.rateLimits.loginAttempts, this.rateLimits.loginWindowMs);
    if (limited) return limited;
    if (typeof passwordValue !== 'string') return failure(401, 'INVALID_CREDENTIALS', '昵称或密码不正确。');
    const row = key ? this.findByUsernameKey(key) : undefined;
    if (!row || !await passwordMatches(passwordValue, row.password_hash))
      return failure(401, 'INVALID_CREDENTIALS', '昵称或密码不正确。');
    this.limiter.reset(`login:${ip}:${key}`);
    return { ok: true, user: publicUser(row), ...this.createSession(row.id, remember) };
  }

  authenticate(token: string | null | undefined): AuthUser | null {
    if (!token) return null;
    const row = this.db.prepare(`SELECT u.*, s.expires_at
      FROM auth_sessions s JOIN auth_users u ON u.id = s.user_id
      WHERE s.token_hash = ?`).get(hashToken(token)) as unknown as SessionUserRow | undefined;
    if (!row) return null;
    if (row.expires_at <= this.now()) {
      this.db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(hashToken(token));
      return null;
    }
    return publicUser(row);
  }

  logout(token: string | null | undefined): void {
    if (token) this.db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(hashToken(token));
  }

  async changePassword(user: AuthUser, currentPasswordValue: unknown, newPasswordValue: unknown, remember: boolean): Promise<AuthResult> {
    const limited = this.rateLimit(`password:${user.id}`, this.rateLimits.passwordAttempts, this.rateLimits.passwordWindowMs);
    if (limited) return limited;
    const invalidPassword = passwordError(newPasswordValue);
    if (invalidPassword) return failure(400, 'INVALID_PASSWORD', invalidPassword);
    const row = this.findByUserId(user.id);
    if (!row || typeof currentPasswordValue !== 'string' || !await passwordMatches(currentPasswordValue, row.password_hash))
      return failure(401, 'INVALID_CURRENT_PASSWORD', '当前密码不正确。');
    const nextHash = await passwordHash(newPasswordValue as string), timestamp = this.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('UPDATE auth_users SET password_hash = ?, updated_at = ? WHERE id = ?').run(nextHash, timestamp, user.id);
      this.db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(user.id);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.limiter.reset(`password:${user.id}`);
    return { ok: true, user: publicUser(row), ...this.createSession(user.id, remember) };
  }

  setAvatar(user: AuthUser, avatarValue: unknown): AuthResult {
    if (avatarValue !== null && typeof avatarValue !== 'string')
      return failure(400, 'INVALID_AVATAR', '头像数据格式不正确。');
    if (typeof avatarValue === 'string') {
      const match = avatarValue.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
      if (!match || Buffer.from(match[2], 'base64').length > 300 * 1024)
        return failure(400, 'INVALID_AVATAR', '头像需要使用 PNG、JPEG 或 WebP，且不超过 300KB。');
    }
    const timestamp = this.now();
    this.db.prepare('UPDATE auth_users SET avatar_data = ?, updated_at = ? WHERE id = ?')
      .run(avatarValue, timestamp, user.id);
    const row = this.findByUserId(user.id);
    if (!row) return failure(404, 'USER_NOT_FOUND', '没有找到这个账号。');
    return { ok: true, user: publicUser(row) };
  }

  avatarData(userId: string): { mime: string; data: Buffer } | null {
    const row = this.db.prepare('SELECT avatar_data FROM auth_users WHERE id = ?')
      .get(userId) as unknown as { avatar_data: string | null } | undefined;
    const match = row?.avatar_data?.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
    if (!match) return null;
    return { mime: `image/${match[1]}`, data: Buffer.from(match[2], 'base64') };
  }

  saveCompletedGame(record: ArchivedGameRecord): void {
    if (record.finalState.status !== 'finished' || record.endedAt < record.startedAt)
      throw new Error('只能保存已经结束且时间有效的历史对局。');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`INSERT OR IGNORE INTO game_records
        (id, game_type, room_code, room_round, started_at, ended_at, rules_version, initial_json, participants_json,
         moves_json, events_json, final_state_json, final_pieces_json, end_reason, move_count, winner)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(record.id, 'three-kingdoms', record.roomCode, record.round, record.startedAt, record.endedAt, record.rulesVersion,
          JSON.stringify(record.initialPieces), JSON.stringify(record.participants), JSON.stringify(record.moves),
          JSON.stringify(record.events), JSON.stringify(record.finalState), JSON.stringify(record.finalPieces),
          record.endReason, record.moveCount,
          record.finalState.winner);
      const stored = this.db.prepare('SELECT id, game_type FROM game_records WHERE id = ?')
        .get(record.id) as unknown as { id: string; game_type: string } | undefined;
      if (!stored || stored.game_type !== 'three-kingdoms') throw new Error('历史对局唯一记录写入失败。');
      this.db.prepare('DELETE FROM game_participants WHERE game_id = ?').run(record.id);
      const insertParticipant = this.db.prepare(`INSERT OR IGNORE INTO game_participants
        (game_id, user_id, player_id, nickname, faction, result, eliminated) VALUES (?, ?, ?, ?, ?, ?, ?)`);
      for (const participant of record.participants) {
        insertParticipant.run(record.id, participant.userId, participant.playerId, participant.nickname,
          participant.faction, participant.result, participant.eliminated ? 1 : 0);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.pruneGameHistory();
  }

  recentGames(userId: string, limit = 5): RecentGameSummary[] {
    const rows = this.db.prepare(`SELECT g.id, g.room_code, g.ended_at, g.participants_json,
      g.end_reason, g.move_count, p.faction AS self_faction, p.result AS self_result
      FROM game_records g JOIN game_participants p ON p.game_id = g.id
      WHERE g.game_type = 'three-kingdoms' AND p.user_id = ?
      ORDER BY g.ended_at DESC, g.id DESC
      LIMIT ?`).all(userId, Math.max(1, Math.min(5, limit))) as unknown as Array<{
        id: string;
        room_code: string;
        ended_at: number;
        participants_json: string;
        end_reason: string;
        move_count: number;
        self_faction: string;
        self_result: string;
      }>;
    return rows.flatMap(row => {
      const participants = JSON.parse(row.participants_json) as ArchivedGameRecord['participants'];
      if (!participants.some(participant => participant.userId === userId)) return [];
      return [{
        id: row.id,
        roomCode: row.room_code,
        endedAt: Number(row.ended_at),
        faction: row.self_faction as RecentGameSummary['faction'],
        result: row.self_result as RecentGameSummary['result'],
        opponents: participants.filter(participant => participant.faction !== row.self_faction)
          .map(participant => participant.nickname),
        moveCount: Number(row.move_count),
        endReason: row.end_reason as GameEndReason,
      }];
    });
  }

  gameForUser(userId: string, gameId: string): ArchivedGameRecord | null {
    const row = this.db.prepare(`SELECT * FROM game_records
      WHERE game_type = 'three-kingdoms' AND id = ?`).get(gameId) as unknown as GameRow | undefined;
    if (!row) return null;
    const participants = JSON.parse(row.participants_json) as ArchivedGameRecord['participants'];
    if (!participants.some(participant => participant.userId === userId)) return null;
    return {
      id: row.id,
      roomCode: row.room_code,
      round: Number(row.room_round),
      startedAt: Number(row.started_at),
      endedAt: Number(row.ended_at),
      rulesVersion: row.rules_version,
      initialPieces: JSON.parse(row.initial_json),
      participants,
      moves: JSON.parse(row.moves_json),
      events: JSON.parse(row.events_json),
      finalPieces: JSON.parse(row.final_pieces_json),
      finalState: JSON.parse(row.final_state_json),
      endReason: row.end_reason as GameEndReason,
      moveCount: Number(row.move_count),
    };
  }

  saveCompletedMistGame(record: ArchivedMistGameRecord): void {
    if (record.gameType !== 'mist-chess' || record.finalGame.status !== 'finished'
      || record.endedAt < record.startedAt)
      throw new Error('只能保存已经结束且时间有效的迷雾象棋对局。');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`INSERT OR IGNORE INTO game_records
        (id, game_type, room_code, room_round, started_at, ended_at, rules_version, initial_json, participants_json,
         moves_json, events_json, final_state_json, final_pieces_json, end_reason, move_count, winner)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(record.id, record.gameType, record.roomCode, record.round, record.startedAt, record.endedAt,
          record.rulesVersion, JSON.stringify(record.initialGame), JSON.stringify(record.participants),
          JSON.stringify(record.moves), JSON.stringify(record.events), JSON.stringify(record.finalGame),
          JSON.stringify(record.finalGame.pieces), record.endReason, record.moveCount, record.winner);
      const stored = this.db.prepare('SELECT id, game_type FROM game_records WHERE id = ?')
        .get(record.id) as unknown as { id: string; game_type: string } | undefined;
      if (!stored || stored.game_type !== 'mist-chess') throw new Error('迷雾象棋历史对局唯一记录写入失败。');
      this.db.prepare('DELETE FROM game_participants WHERE game_id = ?').run(record.id);
      const insertParticipant = this.db.prepare(`INSERT OR IGNORE INTO game_participants
        (game_id, user_id, player_id, nickname, faction, result, eliminated) VALUES (?, ?, ?, ?, ?, ?, 0)`);
      for (const participant of record.participants) {
        insertParticipant.run(record.id, participant.userId, participant.playerId, participant.nickname,
          participant.side, participant.result);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.pruneGameHistory();
  }

  recentMistGames(userId: string, limit = 5): RecentMistGameSummary[] {
    const rows = this.db.prepare(`SELECT g.id, g.room_code, g.ended_at, g.participants_json,
      g.end_reason, g.move_count, p.faction AS self_side, p.result AS self_result
      FROM game_records g JOIN game_participants p ON p.game_id = g.id
      WHERE g.game_type = 'mist-chess' AND p.user_id = ?
      ORDER BY g.ended_at DESC, g.id DESC
      LIMIT ?`).all(userId, Math.max(1, Math.min(5, limit))) as unknown as Array<{
        id: string;
        room_code: string;
        ended_at: number;
        participants_json: string;
        end_reason: string;
        move_count: number;
        self_side: 'red' | 'black';
        self_result: 'won' | 'lost' | 'draw';
      }>;
    return rows.flatMap(row => {
      const participants = JSON.parse(row.participants_json) as ArchivedMistGameRecord['participants'];
      if (!participants.some(participant => participant.userId === userId)) return [];
      return [{
        id: row.id,
        roomCode: row.room_code,
        endedAt: Number(row.ended_at),
        side: row.self_side,
        result: row.self_result,
        opponents: participants.filter(participant => participant.side !== row.self_side)
          .map(participant => participant.nickname),
        moveCount: Number(row.move_count),
        endReason: row.end_reason as MistArchivedEndReason,
      }];
    });
  }

  mistGameForUser(userId: string, gameId: string): ArchivedMistGameRecord | null {
    const row = this.db.prepare(`SELECT * FROM game_records
      WHERE game_type = 'mist-chess' AND id = ?`)
      .get(gameId) as unknown as (GameRow & { winner: 'red' | 'black' | null }) | undefined;
    if (!row) return null;
    const participants = JSON.parse(row.participants_json) as ArchivedMistGameRecord['participants'];
    if (!participants.some(participant => participant.userId === userId)) return null;
    return {
      gameType: 'mist-chess',
      id: row.id,
      roomCode: row.room_code,
      round: Number(row.room_round),
      startedAt: Number(row.started_at),
      endedAt: Number(row.ended_at),
      rulesVersion: row.rules_version as ArchivedMistGameRecord['rulesVersion'],
      initialGame: JSON.parse(row.initial_json),
      participants,
      moves: JSON.parse(row.moves_json),
      events: JSON.parse(row.events_json),
      finalGame: JSON.parse(row.final_state_json),
      endReason: row.end_reason as MistArchivedEndReason,
      moveCount: Number(row.move_count),
      winner: row.winner,
    };
  }

  userIdByNickname(nickname: string): string | null {
    if (!nickname) return null;
    const row = this.db.prepare('SELECT id FROM auth_users WHERE username_key = ?')
      .get(usernameKey(nickname)) as unknown as { id: string } | undefined;
    return row?.id ?? null;
  }

  saveCompletedChineseGame(record: ArchivedChineseGameRecord): void {
    if (record.gameType !== 'chinese-chess' || record.finalGame.status !== 'finished'
      || record.endedAt < record.startedAt)
      throw new Error('只能保存已经结束且时间有效的中国象棋对局。');
    const participants = record.participants.map(participant => ({
      ...participant,
      userId: participant.userId ?? this.userIdByNickname(participant.nickname),
    }));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`INSERT OR IGNORE INTO game_records
        (id, game_type, room_code, room_round, started_at, ended_at, rules_version, initial_json, participants_json,
         moves_json, events_json, final_state_json, final_pieces_json, end_reason, move_count, winner)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(record.id, record.gameType, record.roomCode, record.round, record.startedAt, record.endedAt,
          record.rulesVersion, JSON.stringify(record.initialGame), JSON.stringify(participants),
          JSON.stringify(record.moves), JSON.stringify(record.events), JSON.stringify(record.finalGame),
          JSON.stringify(record.finalGame.pieces), record.endReason, record.moveCount, record.winner);
      const stored = this.db.prepare('SELECT id, game_type FROM game_records WHERE id = ?')
        .get(record.id) as unknown as { id: string; game_type: string } | undefined;
      if (!stored || stored.game_type !== 'chinese-chess') throw new Error('中国象棋历史对局唯一记录写入失败。');
      this.db.prepare('DELETE FROM game_participants WHERE game_id = ?').run(record.id);
      const insertParticipant = this.db.prepare(`INSERT OR IGNORE INTO game_participants
        (game_id, user_id, player_id, nickname, faction, result, eliminated) VALUES (?, ?, ?, ?, ?, ?, 0)`);
      for (const participant of participants) {
        insertParticipant.run(record.id, participant.userId, participant.playerId, participant.nickname,
          participant.side, participant.result);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.pruneGameHistory();
  }

  recentChineseGames(userId: string, limit = 5): RecentChineseGameSummary[] {
    const rows = this.db.prepare(`SELECT g.id, g.room_code, g.ended_at, g.participants_json,
      g.end_reason, g.move_count, p.faction AS self_side, p.result AS self_result
      FROM game_records g JOIN game_participants p ON p.game_id = g.id
      WHERE g.game_type = 'chinese-chess' AND p.user_id = ?
      ORDER BY g.ended_at DESC, g.id DESC
      LIMIT ?`).all(userId, Math.max(1, Math.min(5, limit))) as unknown as Array<{
        id: string;
        room_code: string;
        ended_at: number;
        participants_json: string;
        end_reason: string;
        move_count: number;
        self_side: 'red' | 'black';
        self_result: 'won' | 'lost' | 'draw';
      }>;
    return rows.flatMap(row => {
      const participants = JSON.parse(row.participants_json) as ArchivedChineseGameRecord['participants'];
      if (!participants.some(participant => participant.userId === userId)) return [];
      return [{
        id: row.id,
        roomCode: row.room_code,
        endedAt: Number(row.ended_at),
        side: row.self_side,
        result: row.self_result,
        opponents: participants.filter(participant => participant.side !== row.self_side)
          .map(participant => participant.nickname),
        moveCount: Number(row.move_count),
        endReason: row.end_reason as ChineseArchivedEndReason,
      }];
    });
  }

  chineseGameForUser(userId: string, gameId: string): ArchivedChineseGameRecord | null {
    const row = this.db.prepare(`SELECT * FROM game_records
      WHERE game_type = 'chinese-chess' AND id = ?`)
      .get(gameId) as unknown as (GameRow & { winner: 'red' | 'black' | null }) | undefined;
    if (!row) return null;
    const participants = JSON.parse(row.participants_json) as ArchivedChineseGameRecord['participants'];
    if (!participants.some(participant => participant.userId === userId)) return null;
    return {
      gameType: 'chinese-chess',
      id: row.id,
      roomCode: row.room_code,
      round: Number(row.room_round),
      startedAt: Number(row.started_at),
      endedAt: Number(row.ended_at),
      rulesVersion: row.rules_version as ArchivedChineseGameRecord['rulesVersion'],
      initialGame: JSON.parse(row.initial_json),
      participants,
      moves: JSON.parse(row.moves_json),
      events: JSON.parse(row.events_json),
      finalGame: JSON.parse(row.final_state_json),
      endReason: row.end_reason as ChineseArchivedEndReason,
      moveCount: Number(row.move_count),
      winner: row.winner,
    };
  }

  revokeExpired(): void {
    this.pruneExpired();
  }

  private reconcileGameParticipants(): void {
    const userIds = new Set((this.db.prepare('SELECT id FROM auth_users').all() as unknown as Array<{ id: string }>)
      .map(row => row.id));
    const records = this.db.prepare(
      'SELECT id, participants_json FROM game_records ORDER BY ended_at DESC, id DESC',
    ).all() as unknown as Array<{ id: string; participants_json: string }>;
    const deleteParticipants = this.db.prepare('DELETE FROM game_participants WHERE game_id = ?');
    const insertParticipant = this.db.prepare(`INSERT OR IGNORE INTO game_participants
      (game_id, user_id, player_id, nickname, faction, result, eliminated) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const record of records) {
        deleteParticipants.run(record.id);
        let participants: unknown;
        try {
          participants = JSON.parse(record.participants_json);
        } catch {
          continue;
        }
        if (!Array.isArray(participants)) continue;
        for (const value of participants) {
          if (!value || typeof value !== 'object') continue;
          const participant = value as Record<string, unknown>;
          const playerId = typeof participant.playerId === 'string' ? participant.playerId : '';
          if (!playerId) continue;
          const nickname = typeof participant.nickname === 'string' ? participant.nickname : '';
          const accountId = (typeof participant.userId === 'string' && userIds.has(participant.userId)
            ? participant.userId : null) ?? this.userIdByNickname(nickname);
          const faction = typeof participant.faction === 'string'
            ? participant.faction
            : typeof participant.side === 'string' ? participant.side : '';
          const result = typeof participant.result === 'string' ? participant.result : '';
          insertParticipant.run(record.id, accountId, playerId, nickname, faction, result,
            participant.eliminated === true ? 1 : 0);
        }
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private pruneGameHistory(): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec(`
        WITH ranked AS (
          SELECT p.game_id,
            ROW_NUMBER() OVER (
              PARTITION BY g.game_type, p.user_id
              ORDER BY g.ended_at DESC, g.id DESC
            ) AS position
          FROM game_participants p
          JOIN game_records g ON g.id = p.game_id
          WHERE p.user_id IS NOT NULL
        ),
        retained AS (
          SELECT game_id FROM ranked WHERE position <= 5
        )
        DELETE FROM game_records
        WHERE id NOT IN (SELECT game_id FROM retained);
      `);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private findByUsernameKey(key: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM auth_users WHERE username_key = ?').get(key) as unknown as UserRow | undefined;
  }

  private findByUserId(id: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM auth_users WHERE id = ?').get(id) as unknown as UserRow | undefined;
  }

  private createSession(userId: string, remember: boolean): { sessionToken: string; expiresAt: number; remember: boolean } {
    const sessionToken = randomBytes(32).toString('base64url'), timestamp = this.now();
    const duration = remember ? REMEMBER_SESSION_SECONDS : SHORT_SESSION_SECONDS;
    const expiresAt = timestamp + duration * 1000;
    this.db.prepare('INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(hashToken(sessionToken), userId, timestamp, expiresAt);
    return { sessionToken, expiresAt, remember };
  }

  private pruneExpired(): void {
    this.db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(this.now());
    this.limiter.prune();
  }
}
