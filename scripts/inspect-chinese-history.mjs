import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const username = process.argv[2]?.trim();
if (!username) {
  console.error('usage: node scripts/inspect-chinese-history.mjs <账号昵称> [数据库路径]');
  process.exit(2);
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const candidates = [
  process.argv[3],
  process.env.THREE_CHESS_DATA_DIR ? resolve(process.env.THREE_CHESS_DATA_DIR, 'auth.sqlite') : null,
  resolve(root, '.data', 'auth.sqlite'),
  '/opt/three-kingdoms-chess/data/auth.sqlite',
].filter(Boolean);
const databasePath = candidates.find(candidate => existsSync(candidate));
if (!databasePath) {
  console.error(`auth.sqlite not found. checked:\n${candidates.join('\n')}`);
  process.exit(1);
}
const db = new DatabaseSync(databasePath, { readOnly: true });

try {
  const account = db.prepare('SELECT id, username FROM auth_users WHERE username = ? OR username_key = ? LIMIT 1')
    .get(username, username.toLowerCase());
  console.log('DATABASE', databasePath);
  console.log('ACCOUNT', account ? `${account.username} ${account.id}` : 'NOT FOUND');

  if (account) {
    const rows = db.prepare(`
      SELECT g.id, g.ended_at, g.end_reason, g.move_count, p.faction, p.result
      FROM game_records g
      JOIN game_participants p ON p.game_id = g.id
      WHERE g.game_type = 'chinese-chess' AND p.user_id = ?
      ORDER BY g.ended_at DESC, g.id DESC
      LIMIT 10
    `).all(account.id);
    console.log(`RECENT_USER ${rows.length}`);
    for (const row of rows) {
      console.log(`  ${new Date(Number(row.ended_at)).toISOString()} ${row.id} ${row.faction} ${row.result} ${row.move_count}手 ${row.end_reason}`);
    }
  }

  const latest = db.prepare(`
    SELECT id, ended_at, end_reason, move_count, participants_json
    FROM game_records
    WHERE game_type = 'chinese-chess'
    ORDER BY ended_at DESC, id DESC
    LIMIT 12
  `).all();
  console.log(`LATEST_GAMES ${latest.length}`);
  for (const row of latest) {
    let participants = [];
    try { participants = JSON.parse(row.participants_json); } catch {}
    console.log(`  ${new Date(Number(row.ended_at)).toISOString()} ${row.id} ${row.move_count}手 ${row.end_reason}`);
    for (const participant of participants) {
      console.log(`    userId=${participant.userId ?? 'NULL'} nickname=${participant.nickname} side=${participant.side} result=${participant.result}`);
    }
  }

  const unlinked = db.prepare(`
    SELECT g.id, g.ended_at, p.nickname, p.faction
    FROM game_records g
    JOIN game_participants p ON p.game_id = g.id
    WHERE g.game_type = 'chinese-chess' AND p.user_id IS NULL AND p.nickname = ?
    ORDER BY g.ended_at DESC, g.id DESC
    LIMIT 10
  `).all(username);
  console.log(`UNLINKED_MATCHING_NICKNAME ${unlinked.length}`);
  for (const row of unlinked) {
    console.log(`  ${new Date(Number(row.ended_at)).toISOString()} ${row.id} ${row.faction} ${row.nickname}`);
  }
} finally {
  db.close();
}
