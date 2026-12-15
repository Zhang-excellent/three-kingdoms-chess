import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const expected = process.env.FAKE_PIKAFISH_EXPECT_GO?.split(',');
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const raw of input) {
  const line = raw.trim();
  if (line === 'uci') {
    process.stdout.write('id name Fake Pikafish\n');
    process.stdout.write('option name Threads type spin default 1 min 1 max 1024\n');
    process.stdout.write('option name Hash type spin default 16 min 1 max 33554432\n');
    process.stdout.write('option name EvalFile type string default pikafish.nnue\n');
    process.stdout.write('uciok\n');
  } else if (line === 'isready') {
    process.stdout.write('readyok\n');
  } else if (line.startsWith('setoption name EvalFile value ') && process.env.FAKE_PIKAFISH_EXPECT_EVAL) {
    assert.equal(line, `setoption name EvalFile value ${process.env.FAKE_PIKAFISH_EXPECT_EVAL}`);
  } else if (line.startsWith('go ')) {
    if (expected) assert.equal(line, expected.shift());
    if (process.env.FAKE_PIKAFISH_HANG === '1') continue;
    if (process.env.FAKE_PIKAFISH_DELAY_MS) await delay(Number(process.env.FAKE_PIKAFISH_DELAY_MS));
    process.stdout.write(`info depth 1 score cp 20 pv ${process.env.FAKE_PIKAFISH_MOVE || 'h2e2'}\n`);
    process.stdout.write(`bestmove ${process.env.FAKE_PIKAFISH_MOVE || 'h2e2'}\n`);
  } else if (line === 'quit') {
    process.exit(0);
  }
}
