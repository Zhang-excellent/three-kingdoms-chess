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
    if (process.env.FAKE_PIKAFISH_CANDIDATES === '1') {
      const candidates = [['h2e2', 20], ['h2e6', 15], ['b0c2', 10], ['b2e2', 5], ['a0a1', 0]];
      for (const [index, [move, cp]] of candidates.entries()) {
        process.stdout.write(`info depth 1 multipv ${index + 1} score cp ${cp} pv ${move}\n`);
      }
      process.stdout.write(`bestmove h2e2${process.env.FAKE_PIKAFISH_PONDER === '1' ? ' ponder b9c7' : ''}\n`);
    } else {
      const ponder = process.env.FAKE_PIKAFISH_PONDER === '1' ? ' ponder b9c7' : '';
      process.stdout.write(`info depth 1 score cp 20 pv ${process.env.FAKE_PIKAFISH_MOVE || 'h2e2'}\n`);
      process.stdout.write(`bestmove ${process.env.FAKE_PIKAFISH_MOVE || 'h2e2'}${ponder}\n`);
    }
  } else if (line === 'quit') {
    process.exit(0);
  }
}
