import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { newChineseGame, playChineseMove } from '../src/chinese-chess.ts';
import type { ChineseEngineTier, ChineseSide } from '../src/chinese-chess.ts';
import { parseUciBestMove } from '../src/chinese-chess-uci.ts';
import type { ChineseEngineClient, ChineseEngineRequest } from './pikafish-engine.ts';

export interface OpeningBookLine {
  wangSide: ChineseSide;
  moves: string[];
  weight?: number;
}

export interface OpeningBook {
  name: string;
  version: number;
  description?: string;
  maxPlies?: number;
  lines: OpeningBookLine[];
}

const DEFAULT_BOOK_PATH = fileURLToPath(new URL('./data/jiuyin-opening-book.json', import.meta.url));

export function loadOpeningBook(path = DEFAULT_BOOK_PATH): OpeningBook {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<OpeningBook>;
    if (!Array.isArray(parsed.lines)) throw new Error('opening book has no lines');
    return {
      name: typeof parsed.name === 'string' ? parsed.name : '九阴真经',
      version: typeof parsed.version === 'number' ? parsed.version : 1,
      description: parsed.description,
      maxPlies: parsed.maxPlies,
      lines: parsed.lines.filter(line => line && (line.wangSide === 'red' || line.wangSide === 'black')
        && Array.isArray(line.moves) && line.moves.every(move => typeof move === 'string')),
    };
  } catch {
    return { name: '九阴真经', version: 1, lines: [] };
  }
}

/** Pick the next book move for Wang Chongyang at the current history. */
export function pickOpeningBookMove(book: OpeningBook, moves: readonly string[], wangSide: ChineseSide): string | null {
  const sideToMove: ChineseSide = moves.length % 2 === 0 ? 'red' : 'black';
  if (sideToMove !== wangSide) return null;
  const matching = book.lines.filter(line =>
    line.wangSide === wangSide
    && line.moves.length > moves.length
    && moves.every((move, index) => line.moves[index] === move));
  if (!matching.length) return null;
  const weights = new Map<string, number>();
  for (const line of matching) {
    const move = line.moves[moves.length]!;
    weights.set(move, (weights.get(move) ?? 0) + (line.weight ?? 1));
  }
  const total = Array.from(weights.values()).reduce((sum, weight) => sum + weight, 0);
  let roll = Math.random() * total;
  for (const [move, weight] of weights) {
    roll -= weight;
    if (roll <= 0) return move;
  }
  return matching[0]!.moves[moves.length] ?? null;
}

/** Replay the history and confirm the book move is legal in the actual game. */
export function legalOpeningBookMove(moves: readonly string[], move: string): boolean {
  let game = newChineseGame();
  for (const historyMove of moves) {
    const parsed = parseUciBestMove(historyMove);
    const piece = parsed ? game.pieces.find(item => item.x === parsed.from.x && item.y === parsed.from.y) : null;
    if (!parsed || !piece) return false;
    const result = playChineseMove(game, piece.id, parsed.to);
    if (!result.ok) return false;
    game = result.game;
  }
  const parsed = parseUciBestMove(move);
  const piece = parsed ? game.pieces.find(item => item.x === parsed.from.x && item.y === parsed.from.y) : null;
  if (!parsed || !piece) return false;
  return playChineseMove(game, piece.id, parsed.to).ok;
}

/**
 * Wrap a top engine with the 九阴真经 opening book. Only Wang Chongyang's
 * grandmaster tier reads the book; all other tiers and all evaluations
 * continue to use the underlying engine.
 */
export class ChineseOpeningBookEngine implements ChineseEngineClient {
  private readonly engine: ChineseEngineClient;
  private readonly book: OpeningBook;

  constructor(engine: ChineseEngineClient, book: OpeningBook) {
    this.engine = engine;
    this.book = book;
  }

  get configured(): boolean {
    return this.engine.configured;
  }

  bestMove(request: ChineseEngineRequest, tier: ChineseEngineTier = 'master'): Promise<string | null> {
    if (tier === 'grandmaster' && request.randomize !== false) {
      const wangSide: ChineseSide = request.moves.length % 2 === 0 ? 'red' : 'black';
      const move = pickOpeningBookMove(this.book, request.moves, wangSide);
      if (move && legalOpeningBookMove(request.moves, move)) return Promise.resolve(move);
    }
    return this.engine.bestMove(request, tier);
  }

  evaluate(request: ChineseEngineRequest) {
    return this.engine.evaluate
      ? this.engine.evaluate(request)
      : Promise.resolve({ cp: null, mate: null });
  }

  dispose(): void {
    this.engine.dispose();
  }
}
