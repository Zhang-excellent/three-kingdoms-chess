import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newChineseGame, playChineseMove } from '../src/chinese-chess.ts';
import type { ChineseEngineTier } from '../src/chinese-chess.ts';
import { parseUciBestMove } from '../src/chinese-chess-uci.ts';
import type { ChineseEngineClient, ChineseEngineRequest } from '../server/pikafish-engine.ts';
import {
  ChineseOpeningBookEngine,
  legalOpeningBookMove,
  loadOpeningBook,
  pickOpeningBookMove,
  type OpeningBook,
} from '../server/chinese-opening-book.ts';

class StubEngine implements ChineseEngineClient {
  readonly configured = true;
  readonly calls: Array<ChineseEngineTier | undefined> = [];
  async bestMove(_request: ChineseEngineRequest, tier?: ChineseEngineTier): Promise<string | null> {
    this.calls.push(tier);
    return 'a0a1';
  }
  async evaluate() { return { cp: 0, mate: null }; }
  dispose(): void {}
}

const sampleBook: OpeningBook = {
  name: '九阴真经',
  version: 1,
  lines: [
    { wangSide: 'red', moves: ['b2e2', 'b9c7', 'b0c2'], weight: 1 },
    { wangSide: 'red', moves: ['h2e2', 'h9g7', 'h0g2'], weight: 1 },
    { wangSide: 'black', moves: ['b2e2', 'b9c7'], weight: 1 },
  ],
};

test('opening book picks moves only for the matching side and history', () => {
  assert.ok(['b2e2', 'h2e2'].includes(pickOpeningBookMove(sampleBook, [], 'red') ?? ''));
  assert.equal(pickOpeningBookMove(sampleBook, ['b2e2'], 'black'), 'b9c7');
  assert.equal(pickOpeningBookMove(sampleBook, ['b2e2', 'b9c7'], 'red'), 'b0c2');
  assert.equal(pickOpeningBookMove(sampleBook, ['c3c4'], 'red'), null);
  assert.equal(pickOpeningBookMove(sampleBook, [], 'black'), null);
});

test('opening book engine uses the book for grandmaster and delegates otherwise', async () => {
  const engine = new StubEngine();
  const bookEngine = new ChineseOpeningBookEngine(engine, sampleBook);
  const first = await bookEngine.bestMove({
    initialFen: 'fen',
    moves: [],
    randomize: true,
  }, 'grandmaster');
  assert.ok(['b2e2', 'h2e2'].includes(first ?? ''));
  assert.equal(engine.calls.length, 0);

  const delegated = await bookEngine.bestMove({
    initialFen: 'fen',
    moves: [],
    randomize: false,
  }, 'grandmaster');
  assert.equal(delegated, 'a0a1');
  assert.equal(engine.calls.length, 1);

  const master = await bookEngine.bestMove({
    initialFen: 'fen',
    moves: [],
    randomize: true,
  }, 'master');
  assert.equal(master, 'a0a1');
  assert.equal(engine.calls.length, 2);
});

test('九阴真经 book lines are present and legal', () => {
  const book = loadOpeningBook();
  assert.equal(book.name, '九阴真经');
  assert.ok(book.lines.length >= 2);
  assert.ok(book.lines.some(line => line.wangSide === 'red'));
  assert.ok(book.lines.some(line => line.wangSide === 'black'));
  for (const line of book.lines) {
    const moves: string[] = [];
    let game = newChineseGame();
    for (const move of line.moves) {
      assert.equal(legalOpeningBookMove(moves, move), true, `${move} should be legal`);
      const parsed = parseUciBestMove(move);
      const piece = parsed ? game.pieces.find(item => item.x === parsed.from.x && item.y === parsed.from.y) : null;
      assert.ok(piece, `missing piece for ${move}`);
      const result = playChineseMove(game, piece!.id, parsed!.to);
      assert.equal(result.ok, true, `${move} should be legal`);
      if (result.ok) game = result.game;
      moves.push(move);
    }
  }
});
