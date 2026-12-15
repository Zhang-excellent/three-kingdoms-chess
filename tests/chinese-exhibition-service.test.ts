import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChineseExhibitionService } from '../server/chinese-exhibition-service.ts';
import type { ChineseEngineClient, ChineseEngineRequest } from '../server/pikafish-engine.ts';
import type { ChineseEngineEvaluation, ChineseEngineTier } from '../src/chinese-chess.ts';

class LoopEngine implements ChineseEngineClient {
  readonly configured = true;
  private readonly moves = ['b0c2', 'b9c7', 'c2b0', 'c7b9'];
  async bestMove(request: ChineseEngineRequest, _tier?: ChineseEngineTier): Promise<string | null> {
    assert.equal(request.exhibition, true);
    return this.moves[request.moves.length % this.moves.length] ?? null;
  }
  async evaluate(_request: ChineseEngineRequest): Promise<ChineseEngineEvaluation> {
    return { cp: 0, mate: null };
  }
  dispose(): void {}
}

test('exhibition table starts after both sides choose a tier and draws at the 120-ply balanced-rule check', async () => {
  const service = new ChineseExhibitionService(() => undefined, new LoopEngine(), 0);
  try {
    service.watch('viewer');
    const first = service.selectTier('red', 'master');
    assert.equal(first.phase, 'lobby');
    const started = service.selectTier('black', 'training');
    assert.equal(started.phase, 'playing');
    assert.equal(started.game?.history.length, 0);
    const deadline = Date.now() + 3000;
    let state = started;
    while (Date.now() < deadline && state.phase !== 'finished') {
      await new Promise(resolve => setTimeout(resolve, 30));
      state = service.watch('viewer');
    }
    assert.equal(state.phase, 'finished');
    assert.equal(state.lastResult?.reason, 'draw');
    assert.equal(state.lastResult?.plies, 120);
    assert.equal(state.score.draws, 1);
    assert.equal(state.redTier, 'master');
    assert.equal(state.blackTier, 'training');
  } finally {
    service.dispose();
  }
});
