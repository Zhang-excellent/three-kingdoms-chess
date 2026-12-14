import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChineseExhibitionService } from '../server/chinese-exhibition-service.ts';
import type { ChineseEngineClient, ChineseEngineRequest } from '../server/pikafish-engine.ts';
import type { ChineseEngineEvaluation, ChineseEngineTier } from '../src/chinese-chess.ts';

class LoopEngine implements ChineseEngineClient {
  readonly configured = true;
  readonly tiers: Array<ChineseEngineTier | undefined> = [];
  private readonly moves = ['b0c2', 'b9c7', 'c2b0', 'c7b9'];
  async bestMove(request: ChineseEngineRequest, tier?: ChineseEngineTier): Promise<string | null> {
    this.tiers.push(tier);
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
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(service.watch('late-viewer').phase, 'finished');
    assert.equal(service.reset().phase, 'lobby');
  } finally {
    service.dispose();
  }
});

test('grandmaster software-battle tier uses the dedicated top engine', async () => {
  const base = new LoopEngine();
  const top = new LoopEngine();
  const service = new ChineseExhibitionService(() => undefined, base, 0, top);
  try {
    service.watch('viewer');
    service.selectTier('red', 'grandmaster');
    assert.equal(service.selectTier('black', 'master').phase, 'playing');
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline && !top.tiers.includes('grandmaster')) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(top.tiers.includes('grandmaster'));
    assert.equal(base.tiers.includes('grandmaster'), false);
  } finally {
    service.dispose();
  }
});
