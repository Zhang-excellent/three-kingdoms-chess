import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { basename, resolve } from 'node:path';
import {
  PikafishEngineClient,
  PikafishError,
  pikafishConfigFromEnv,
} from '../server/pikafish-engine.ts';
import type { PikafishConfig } from '../server/pikafish-engine.ts';

const fixture = fileURLToPath(new URL('./fixtures/fake-pikafish.mjs', import.meta.url));
const baseConfig = (overrides: Partial<PikafishConfig> = {}, env: NodeJS.ProcessEnv = {}): PikafishConfig => ({
  ...pikafishConfigFromEnv(env),
  executablePath: process.execPath,
  args: [fixture],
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
    PIKAFISH_MASTER_MOVE_TIME_MS: '20000',
    PIKAFISH_SEARCH_TIMEOUT_MS: '20',
    PIKAFISH_MAX_QUEUE: '99',
  });
  assert.equal(config.executablePath, '/opt/pikafish/pikafish');
  assert.equal(config.evalFile, '/opt/pikafish/pikafish.nnue');
  assert.equal(config.threads, 1);
  assert.equal(config.hashMb, 64);
  assert.equal(config.moveTimeMs, 800);
  assert.equal(config.masterMoveTimeMs, 5_000);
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
  assert.equal(config.searchTimeoutMs, 6_000);
  assert.equal(config.maxQueue, 2);
});

test('Pikafish uses five seconds only for human-vs-master searches on an existing 800 ms installation', async () => {
  const engine = new PikafishEngineClient(baseConfig({
    env: { FAKE_PIKAFISH_EXPECT_GO: [
      'go movetime 5000', 'go movetime 800', 'go movetime 800',
      'go depth 12', 'go depth 8', 'go depth 8', 'go depth 4',
    ].join(',') },
  }, { PIKAFISH_MOVE_TIME_MS: '800' }));
  const position = { initialFen: 'fen', moves: [] };
  try {
    assert.equal(await engine.bestMove(position, 'master'), 'h2e2');
    assert.equal(await engine.bestMove({ ...position, exhibition: true }, 'master'), 'h2e2');
    assert.equal((await engine.evaluate(position)).cp, 20);
    for (const tier of ['training', 'beginner', 'novice'] as const)
      assert.equal(await engine.bestMove(position, tier), 'h2e2');
    assert.equal(await engine.bestMove({ ...position, moves: Array(20).fill('h2e2') }, 'novice'), 'h2e2');
  } finally {
    engine.dispose();
  }
});

test('a short legacy search timeout cannot cut off a configured human master search', async () => {
  const engine = new PikafishEngineClient(baseConfig({
    env: { FAKE_PIKAFISH_EXPECT_GO: 'go movetime 600', FAKE_PIKAFISH_DELAY_MS: '400' },
  }, {
    PIKAFISH_MASTER_MOVE_TIME_MS: '600',
    PIKAFISH_SEARCH_TIMEOUT_MS: '200',
  }));
  try {
    assert.equal(await engine.bestMove({ initialFen: 'fen', moves: [] }), 'h2e2');
  } finally {
    engine.dispose();
  }
});

test('Pikafish adapter performs UCI handshake and returns bestmove', async () => {
  const engine = new PikafishEngineClient(baseConfig({
    evalFile: process.execPath,
    env: {
      FAKE_PIKAFISH_MOVE: 'b2b3',
      FAKE_PIKAFISH_EXPECT_EVAL: process.platform === 'win32' ? basename(process.execPath) : process.execPath,
    },
  }));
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
    searchTimeoutMs: 250,
  }));
  try {
    const first = engine.bestMove({ initialFen: 'fen', moves: [] }, 'training');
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
