import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdirSync, writeFileSync } from 'node:fs';
import { newChineseGame, playChineseMove } from '../src/chinese-chess.ts';
import { chineseUciHistory, initialChineseFen, parseUciBestMove } from '../src/chinese-chess-uci.ts';

const EXE = process.env.PIKAFISH_PATH ?? 'C:\\Users\\lenovo\\Documents\\ChatGPT\\三国象棋\\.deploy\\pikafish-2026-09-06\\pikafish-windows-x86_64.exe';
const EVAL = process.env.PIKAFISH_EVAL_FILE ?? 'C:\\Users\\lenovo\\Documents\\ChatGPT\\三国象棋\\.deploy\\pikafish-2026-09-06\\pikafish.nnue';
const FEN = initialChineseFen();
const MOVETIME = Number(process.env.BOOK_MOVETIME || 800);
const PLIES = Number(process.env.BOOK_PLIES || 24);
const LINES = Number(process.env.BOOK_LINES || 2);
const BEST_ONLY = process.env.BOOK_BEST_ONLY !== '0';
const RED_LINES = Math.ceil(LINES / 2);
const OUT = process.env.BOOK_OUT || 'server/data/jiuyin-opening-book.json';

const child = spawn(EXE, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
const rl = createInterface({ input: child.stdout });
let candidates = new Map();
let waiters = [];
let searchTimer = null;
rl.on('line', line => {
  const mpv = /\bmultipv (\d+)\b/.exec(line);
  const pv = /\bpv (\S+)/.exec(line);
  const cp = /\bscore cp (-?\d+)\b/.exec(line);
  if (line.startsWith('info ') && mpv && pv && cp) {
    candidates.set(Number(mpv[1]), { move: pv[1], cp: Number(cp[1]) });
  }
  for (const waiter of [...waiters]) {
    if (!waiter.predicate(line)) continue;
    waiters.splice(waiters.indexOf(waiter), 1);
    waiter.resolve(line);
  }
});
const send = line => child.stdin.write(`${line}\n`);
const waitFor = predicate => new Promise(resolve => waiters.push({ predicate, resolve }));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function uci(command, predicate) {
  const pending = waitFor(predicate);
  send(command);
  return pending;
}

async function search(game) {
  candidates = new Map();
  send(`position fen ${FEN}${game.history.length ? ` moves ${chineseUciHistory(game).join(' ')}` : ''}`);
  const pending = waitFor(line => line.startsWith('bestmove '));
  console.error(`search ply=${game.history.length}`);
  send(`go movetime ${MOVETIME}`);
  await pending;
  const list = Array.from(candidates.values()).sort((a, b) => b.cp - a.cp);
  return list;
}

const weighted = items => {
  if (!items.length) return null;
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  let roll = Math.random() * total;
  for (const item of items) {
    roll -= item.weight;
    if (roll <= 0) return item.move;
  }
  return items[0].move;
};

function apply(game, move) {
  const parsed = parseUciBestMove(move);
  const piece = parsed ? game.pieces.find(item => item.x === parsed.from.x && item.y === parsed.from.y) : null;
  if (!parsed || !piece) throw new Error(`illegal book move ${move}`);
  const result = playChineseMove(game, piece.id, parsed.to);
  if (!result.ok) throw new Error(`${move}: ${result.error}`);
  return result.game;
}

async function buildLine(lineIndex, wangSide) {
  let game = newChineseGame();
  const moves = [];
  let chosenFirst = null;
  for (let ply = 0; ply < PLIES; ply += 1) {
    const side = game.turn;
    const isWang = side === wangSide;
    const ranked = await search(game);
    if (!ranked.length) throw new Error('no engine candidates');
    const bestCp = ranked[0].cp;
    const maxLoss = isWang ? 12 : 8;
    const eligible = ranked.filter(item => bestCp - item.cp <= maxLoss).slice(0, 5);
    let move;
    if (BEST_ONLY) {
      move = ranked[0].move;
    } else if (ply === 0 && !isWang) {
      move = eligible[(lineIndex - RED_LINES) % eligible.length].move;
    } else if (ply === 0 && isWang) {
      move = eligible[lineIndex % eligible.length].move;
    } else if (isWang) {
      // After the first move, book lines follow the engine's best move exactly.
      move = ranked[0].move;
    } else {
      const weights = [80, 20, 10, 5, 3];
      move = weighted(eligible.map((item, index) => ({ move: item.move, weight: weights[index] ?? 1 })));
    }
    moves.push(move);
    game = apply(game, move);
    console.error(`line ${lineIndex + 1} ply ${ply + 1} ${side} ${move}`);
  }
  return { wangSide, moves, weight: 1 };
}

const uciok = waitFor(line => line === 'uciok');
send('uci');
await uciok;
console.error('uciok');
send('setoption name Threads value 2');
send('setoption name Hash value 128');
send(`setoption name EvalFile value ${EVAL}`);
send('setoption name MultiPV value 4');
const readyok = waitFor(line => line === 'readyok');
send('isready');
await readyok;
console.error('readyok');

const lines = [];
for (let i = 0; i < LINES; i += 1) {
  const wangSide = i < RED_LINES ? 'red' : 'black';
  send('ucinewgame');
  await delay(100);
  lines.push(await buildLine(i, wangSide));
}
mkdirSync('server/data', { recursive: true });
const book = {
  name: '九阴真经',
  version: 1,
  description: BEST_ONLY
    ? '王重阳开局库：红黑各一路皮卡鱼最佳着主线；对手偏离或库走完后交由皮卡鱼计算。'
    : '王重阳开局库：多路强开局，随机选择；离开库或对手偏离后交由皮卡鱼计算。',
  engine: `Pikafish / ${MOVETIME}ms / MultiPV 4`,
  generatedAt: new Date().toISOString(),
  maxPlies: PLIES,
  lines,
};
writeFileSync(OUT, `${JSON.stringify(book, null, 2)}\n`);
console.log(`BOOK_WRITTEN ${OUT} lines=${lines.length} plies=${PLIES}`);
child.kill();
