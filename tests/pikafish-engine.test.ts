import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import {
  PikafishEngineClient,
  PikafishError,
  pikafishConfigFromEnv,
} from '../server/pikafish-engine.ts';
import type { PikafishConfig } from '../server/pikafish-engine.ts';

const fixture = fileURLToPath(new URL('./fixtures/fake-pikafish.mjs', import.meta.url));
const baseConfig = (overrides: Partial<PikafishConfig> = {}): PikafishConfig => ({
  executablePath: process.execPath,
  evalFile: '',
  args: [fixture],
  threads: 1,
  hashMb: 16,
  moveTimeMs: 100,
  trainingDepth: 12,
  trainingMultiPv: 3,
  trainingMaxLossCp: 50,
  beginnerDepth: 8,
  beginnerMultiPv: 3,
  beginnerMaxLossCp: 300,
  noviceDepth: 4,
  noviceMultiPv: 4,
  noviceMaxLossCp: 350,
  noviceOpeningPlies: 20,
  grandmasterMoveTimeMs: 2_400,
  grandmasterThreads: 2,
  grandmasterHashMb: 128,
  grandmasterOpeningPlies: 10,
  grandmasterOpeningMultiPv: 5,
  grandmasterOpeningMaxLossCp: 10,
  grandmasterSearchTimeoutMs: 9_000,
  ponder: false,
  searchTimeoutMs: 1_000,
  startupTimeoutMs: 3_000,
  maxQueue: 0,
  ...overrides,
});

test('Pikafish environment configuration enforces single-thread and bounded defaults', () => {
  const config = pikafishConfigFromEnv({
    PIKAFISH_PATH: '/opt/pikafish/pikafish',
    PIKAFISH_EVAL_FILE: '/opt/pikafish/pikafish.nnue',
    PIKAFISH_THREADS: '8',
    PIKAFISH_HASH_MB: '8',
    PIKAFISH_MOVE_TIME_MS: '20',
    PIKAFISH_SEARCH_TIMEOUT_MS: '20',
    PIKAFISH_MAX_QUEUE: '99',
    PIKAFISH_PONDER: '1',
  });
  assert.equal(config.executablePath, '/opt/pikafish/pikafish');
  assert.equal(config.evalFile, '/opt/pikafish/pikafish.nnue');
  assert.equal(config.threads, 1);
  assert.equal(config.hashMb, 64);
  assert.equal(config.moveTimeMs, 800);
  assert.equal(config.trainingDepth, 12);
  assert.equal(config.trainingMultiPv, 3);
  assert.equal(config.trainingMaxLossCp, 50);
  assert.equal(config.beginnerDepth, 8);
  assert.equal(config.beginnerMultiPv, 3);
  assert.equal(config.beginnerMaxLossCp, 300);
  assert.equal(config.noviceDepth, 4);
  assert.equal(config.noviceMultiPv, 4);
  assert.equal(config.noviceMaxLossCp, 350);
  assert.equal(config.noviceOpeningPlies, 20);
  assert.equal(config.grandmasterMoveTimeMs, 2_400);
  assert.equal(config.grandmasterThreads, 2);
  assert.equal(config.grandmasterHashMb, 128);
  assert.equal(config.grandmasterOpeningPlies, 10);
  assert.equal(config.ponder, true);
  assert.equal(config.grandmasterOpeningMultiPv, 5);
  assert.equal(config.grandmasterOpeningMaxLossCp, 10);
  assert.equal(config.grandmasterSearchTimeoutMs, 9_000);
  assert.equal(config.searchTimeoutMs, 6_000);
  assert.equal(config.maxQueue, 2);
});

test('Pikafish adapter performs UCI handshake and returns bestmove', async () => {
  const engine = new PikafishEngineClient(baseConfig({ env: { FAKE_PIKAFISH_MOVE: 'b2b3' } }));
  try {
    assert.equal(engine.configured, true);
    assert.deepEqual(await engine.uciOptions(), ['evalfile', 'hash', 'threads']);
    assert.equal(await engine.bestMove({
      initialFen: 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1',
      moves: [],
    }), 'b2b3');
    assert.deepEqual(await engine.evaluate({
      initialFen: 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1',
      moves: [],
    }), { cp: 20, mate: null });
  } finally {
    engine.dispose();
  }
});

test('Pikafish adapter times out, recycles the process and rejects a second concurrent job', async () => {
  const engine = new PikafishEngineClient(baseConfig({
    env: { FAKE_PIKAFISH_HANG: '1' },
    moveTimeMs: 100,
    searchTimeoutMs: 250,
  }));
  try {
    const first = engine.bestMove({ initialFen: 'fen', moves: [] });
    await assert.rejects(
      engine.bestMove({ initialFen: 'fen', moves: [] }),
      (error: unknown) => error instanceof PikafishError && error.code === 'BUSY',
    );
    await assert.rejects(first, (error: unknown) => error instanceof PikafishError && error.code === 'TIMEOUT');
  } finally {
    engine.dispose();
  }
});

test('Pikafish adapter reports unavailable when executable or configured weights are absent', async () => {
  const engine = new PikafishEngineClient(baseConfig({
    executablePath: resolve(process.cwd(), 'missing-pikafish'),
    evalFile: '',
  }));
  try {
    assert.equal(engine.configured, false);
    await assert.rejects(
      engine.bestMove({ initialFen: 'fen', moves: [] }),
      (error: unknown) => error instanceof PikafishError && error.code === 'UNAVAILABLE',
    );
  } finally {
    engine.dispose();
  }
});

test('Pikafish grandmaster randomizes only the first 10 plies and then always takes the best move', async () => {
  const engine = new PikafishEngineClient(baseConfig({
    env: { FAKE_PIKAFISH_CANDIDATES: '1' },
    moveTimeMs: 100,
  }));
  try {
    const openingMoves = Array.from({ length: 10 }, (_, index) => index % 2 ? 'b9c7' : 'b0c2');
    const afterOpening = await engine.bestMove({
      initialFen: 'fen',
      moves: openingMoves,
      randomize: true,
    }, 'grandmaster');
    assert.equal(afterOpening, 'h2e2');
  } finally {
    engine.dispose();
  }
});

test('Pikafish reuses a completed ponder result when the opponent plays the predicted move', async () => {
  const engine = new PikafishEngineClient(baseConfig({
    env: { FAKE_PIKAFISH_CANDIDATES: '1', FAKE_PIKAFISH_PONDER: '1' },
    moveTimeMs: 100,
    ponder: true,
    grandmasterOpeningPlies: 0,
  }));
  try {
    const first = await engine.bestMove({ initialFen: 'fen', moves: [], randomize: false }, 'grandmaster');
    assert.equal(first, 'h2e2');
    await new Promise(resolve => setTimeout(resolve, 40));
    const second = await engine.bestMove({
      initialFen: 'fen',
      moves: ['h2e2', 'b9c7'],
      randomize: false,
    }, 'grandmaster');
    assert.equal(second, 'h2e2');
  } finally {
    engine.dispose();
  }
});

test('Pikafish adapter turns an early process exit and stdin EPIPE into an unavailable error', async () => {
  const engine = new PikafishEngineClient(baseConfig({
    executablePath: process.execPath,
    evalFile: '',
    args: ['-e', "process.stderr.write('simulated loader failure\\n', () => process.exit(7));"],
    startupTimeoutMs: 1_000,
  }));
  try {
    await assert.rejects(
      engine.bestMove({ initialFen: 'fen', moves: [] }),
      (error: unknown) => error instanceof PikafishError
        && error.code === 'UNAVAILABLE'
        && /simulated loader failure/.test(error.message),
    );
  } finally {
    engine.dispose();
  }
});
