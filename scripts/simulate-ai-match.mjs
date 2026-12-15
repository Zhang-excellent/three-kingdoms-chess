import { PikafishEngineClient, pikafishConfigFromEnv } from '../server/pikafish-engine.ts';
import {
  allLegalChineseMoves,
  isChineseKingInCheck,
  newChineseGame,
  playChineseMove,
} from '../src/chinese-chess.ts';
import { chineseUciHistory, initialChineseFen, parseUciBestMove } from '../src/chinese-chess-uci.ts';

const maxPlies = Number(process.argv[2] || 160);
const games = Number(process.argv[3] || 2);
const config = pikafishConfigFromEnv();
if (!config.executablePath) {
  console.error('PIKAFISH_PATH is not configured.');
  process.exit(1);
}
const engine = new PikafishEngineClient(config);
const initialFen = initialChineseFen();

async function playGame(gameNumber) {
  let game = newChineseGame();
  const redTier = gameNumber % 2 === 0 ? 'master' : 'training';
  const blackTier = redTier === 'master' ? 'training' : 'master';
  const moves = [];
  while (game.status === 'playing' && game.history.length < maxPlies) {
    const side = game.turn;
    const tier = side === 'red' ? redTier : blackTier;
    const legal = allLegalChineseMoves(game, side).length;
    if (legal === 0) break;
    const randomize = tier !== 'master' && legal > 1
      && !isChineseKingInCheck(game.pieces, side)
      && !game.history.at(-1)?.captured;
    const best = await engine.bestMove({
      initialFen,
      moves: chineseUciHistory(game),
      randomize,
      exhibition: true,
    }, tier);
    if (!best) throw new Error(`No engine move at ply ${game.history.length}`);
    const parsed = parseUciBestMove(best);
    if (!parsed) throw new Error(`Bad engine move ${best}`);
    const piece = game.pieces.find(item => item.x === parsed.from.x && item.y === parsed.from.y && item.side === side);
    if (!piece) throw new Error(`Engine selected no piece at ${best}`);
    const result = playChineseMove(game, piece.id, parsed.to);
    if (!result.ok) throw new Error(`Illegal engine move ${best}: ${result.error}`);
    game = result.game;
    moves.push(best);
    if (game.status !== 'playing') break;
  }
  const winner = game.status === 'finished' ? game.winner : null;
  const reason = game.status === 'finished' ? game.endReason : 'ply-limit';
  console.log(JSON.stringify({
    game: gameNumber + 1,
    redTier,
    blackTier,
    plies: game.history.length,
    winner,
    reason,
    finalTurn: game.turn,
    sample: moves.slice(-8),
  }));
  return { winner, redTier, blackTier, plies: game.history.length };
}

try {
  if (!engine.configured) throw new Error('Pikafish executable or weights are unavailable.');
  const results = [];
  for (let index = 0; index < games; index += 1) {
    results.push(await playGame(index));
  }
  console.log('SUMMARY', JSON.stringify({
    games: results.length,
    masterWins: results.filter(result => result.winner === (result.redTier === 'master' ? 'red' : 'black')).length,
    trainingWins: results.filter(result => result.winner === (result.redTier === 'training' ? 'red' : 'black')).length,
    draws: results.filter(result => result.winner === null).length,
  }));
} finally {
  engine.dispose();
}
