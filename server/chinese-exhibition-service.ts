import {
  allLegalChineseMoves,
  drawChineseGame,
  isChineseKingInCheck,
  newChineseGame,
  playChineseMove,
} from '../src/chinese-chess.ts';
import type {
  ChineseEngineTier,
  ChineseGame,
  ChineseSide,
} from '../src/chinese-chess.ts';
import {
  chineseUciHistory,
  initialChineseFen,
  parseUciBestMove,
} from '../src/chinese-chess-uci.ts';
import type { ChineseEngineClient } from './pikafish-engine.ts';
import {
  CHINESE_EXHIBITION_DRAW_CP,
  CHINESE_EXHIBITION_DRAW_PLIES,
  CHINESE_EXHIBITION_ID,
  CHINESE_EXHIBITION_MATCH_GAMES,
  CHINESE_EXHIBITION_MAX_PLIES,
  CHINESE_EXHIBITION_MOVE_DELAY_MS,
  CHINESE_EXHIBITION_NEXT_DELAY_MS,
} from '../src/chinese-exhibition.ts';
import type {
  ChineseExhibitionPhase,
  ChineseExhibitionResult,
  ChineseExhibitionScore,
  ChineseExhibitionState,
} from '../src/chinese-exhibition.ts';

export type {
  ChineseExhibitionPhase,
  ChineseExhibitionResult,
  ChineseExhibitionScore,
  ChineseExhibitionState,
} from '../src/chinese-exhibition.ts';
export {
  CHINESE_EXHIBITION_DRAW_CP,
  CHINESE_EXHIBITION_DRAW_PLIES,
  CHINESE_EXHIBITION_ID,
  CHINESE_EXHIBITION_MAX_PLIES,
  CHINESE_EXHIBITION_NEXT_DELAY_MS,
} from '../src/chinese-exhibition.ts';

/**
 * A watch-only, engine-vs-engine Chinese chess table.
 * It never writes game history and never accepts human players.
 */
export class ChineseExhibitionService {
  private readonly onChanged: (service: ChineseExhibitionService) => void;
  private readonly engine: ChineseEngineClient | null;
  private readonly topEngine: ChineseEngineClient | null;
  private readonly observers = new Set<string>();
  private phase: ChineseExhibitionPhase = 'lobby';
  private redTier: ChineseEngineTier | null = null;
  private blackTier: ChineseEngineTier | null = null;
  private game: ChineseGame | null = null;
  private thinking = false;
  private score: ChineseExhibitionScore = { redWins: 0, blackWins: 0, draws: 0 };
  private lastResult: ChineseExhibitionResult | null = null;
  private gamesPlayed = 0;
  private readonly totalGames = CHINESE_EXHIBITION_MATCH_GAMES;
  private error: string | null = null;
  private version = 0;
  private generation = 0;
  private moveDelayMs: number;
  private nextTurnTimer: ReturnType<typeof setTimeout> | null = null;
  private nextTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(onChanged: (service: ChineseExhibitionService) => void, engine: ChineseEngineClient | null,
    moveDelayMs = CHINESE_EXHIBITION_MOVE_DELAY_MS, topEngine: ChineseEngineClient | null = null) {
    this.onChanged = onChanged;
    this.engine = engine;
    this.topEngine = topEngine;
    this.moveDelayMs = Math.max(0, moveDelayMs);
  }

  watch(socketId: string): ChineseExhibitionState {
    this.observers.add(socketId);
    if (this.phase === 'lobby' && this.redTier && this.blackTier) this.startGame();
    return this.state();
  }

  unwatch(socketId: string): void {
    this.observers.delete(socketId);
  }

  selectTier(side: ChineseSide, tier: ChineseEngineTier): ChineseExhibitionState {
    if (this.phase === 'playing') return this.state();
    if (this.phase === 'finished') return this.state();
    if (side === 'red') this.redTier = tier;
    else this.blackTier = tier;
    this.version++;
    if (this.redTier && this.blackTier) this.startGame();
    else this.onChanged(this);
    return this.state();
  }

  restart(): ChineseExhibitionState {
    if (this.phase === 'playing' || !this.redTier || !this.blackTier) return this.state();
    this.score = { redWins: 0, blackWins: 0, draws: 0 };
    this.gamesPlayed = 0;
    this.lastResult = null;
    this.error = null;
    this.game = null;
    this.phase = 'lobby';
    this.startGame();
    return this.state();
  }

  reset(): ChineseExhibitionState {
    this.generation++;
    if (this.nextTimer) clearTimeout(this.nextTimer);
    if (this.nextTurnTimer) clearTimeout(this.nextTurnTimer);
    this.nextTimer = null;
    this.nextTurnTimer = null;
    this.phase = 'lobby';
    this.game = null;
    this.thinking = false;
    this.redTier = null;
    this.blackTier = null;
    this.score = { redWins: 0, blackWins: 0, draws: 0 };
    this.gamesPlayed = 0;
    this.lastResult = null;
    this.error = null;
    this.version++;
    this.onChanged(this);
    return this.state();
  }

  dispose(): void {
    this.generation++;
    if (this.nextTimer) clearTimeout(this.nextTimer);
    if (this.nextTurnTimer) clearTimeout(this.nextTurnTimer);
    this.nextTimer = null;
    this.nextTurnTimer = null;
    this.observers.clear();
    this.thinking = false;
    this.engine?.dispose();
    if (this.topEngine && this.topEngine !== this.engine) this.topEngine.dispose();
  }

  private tierEngine(tier: ChineseEngineTier): ChineseEngineClient | null {
    return tier === 'grandmaster' ? this.topEngine ?? this.engine : this.engine;
  }

  views(): Array<{ socketId: string; state: ChineseExhibitionState }> {
    return Array.from(this.observers, socketId => ({ socketId, state: this.state() }));
  }

  private startGame(): void {
    if (this.phase === 'playing' || !this.redTier || !this.blackTier) return;
    if (this.nextTimer) clearTimeout(this.nextTimer);
    if (this.nextTurnTimer) clearTimeout(this.nextTurnTimer);
    this.nextTimer = null;
    this.nextTurnTimer = null;
    this.generation++;
    this.game = newChineseGame();
    this.phase = 'playing';
    this.thinking = false;
    this.lastResult = null;
    this.error = null;
    this.version++;
    this.onChanged(this);
    this.beginTurn();
  }

  private beginTurn(): void {
    if (this.phase !== 'playing' || !this.game || this.thinking) return;
    const game = this.game;
    const side = game.turn;
    const tier = side === 'red' ? this.redTier : this.blackTier;
    if (!tier) return;
    const engine = this.tierEngine(tier);
    if (!engine?.configured) return;
    const legal = allLegalChineseMoves(game, side).length;
    if (legal === 0) {
      this.finishByGame();
      return;
    }
    const randomize = tier !== 'master' && legal > 1
      && !isChineseKingInCheck(game.pieces, side)
      && !game.history.at(-1)?.captured;
    const generation = ++this.generation;
    const initialFen = initialChineseFen();
    const moves = chineseUciHistory(game);
    this.thinking = true;
    this.error = null;
    this.version++;
    this.onChanged(this);
    void engine.bestMove({ initialFen, moves, randomize, exhibition: true }, tier).then(async bestMove => {
      if (generation !== this.generation || this.phase !== 'playing' || this.game !== game) return;
      if (!bestMove) {
        this.finishByGame();
        return;
      }
      const parsed = parseUciBestMove(bestMove);
      const piece = parsed ? game.pieces.find(item => item.x === parsed.from.x && item.y === parsed.from.y) : null;
      if (!parsed || !piece || piece.side !== side) {
        this.error = '软件返回了无效着法。';
        this.thinking = false;
        this.version++;
        this.onChanged(this);
        return;
      }
      const result = playChineseMove(game, piece.id, parsed.to);
      if (!result.ok) {
        this.error = '软件返回了不合法着法。';
        this.thinking = false;
        this.version++;
        this.onChanged(this);
        return;
      }
      this.game = result.game;
      if (this.game.status === 'finished') {
        this.finishByGame();
        return;
      }
      const evaluationEngine = this.topEngine ?? this.engine;
      if (this.game.history.length >= CHINESE_EXHIBITION_DRAW_PLIES && evaluationEngine?.evaluate) {
        try {
          const evaluation = await evaluationEngine.evaluate({
            initialFen,
            moves: chineseUciHistory(this.game),
          });
          if (evaluation.mate !== null || evaluation.cp !== null) {
            const raw = evaluation.mate !== null
              ? (evaluation.mate > 0 ? 1_000_000 : -1_000_000)
              : evaluation.cp!;
            const redCp = this.game.turn === 'black' ? -raw : raw;
            if (Math.abs(redCp) < CHINESE_EXHIBITION_DRAW_CP) {
              this.finishDraw('draw');
              return;
            }
            const winner: ChineseSide = redCp > 0 ? 'red' : 'black';
            if (winner === 'red') this.score.redWins++;
            else this.score.blackWins++;
            this.finish(winner, 'adjudication', redCp);
            return;
          }
        } catch {
          // Evaluation is advisory; continue the game if it fails.
        }
      }
      if (this.game.history.length >= CHINESE_EXHIBITION_MAX_PLIES) {
        this.finishDraw('max-plies');
        return;
      }
      this.thinking = false;
      this.version++;
      this.onChanged(this);
      this.scheduleNextTurn();
    }).catch(error => {
      if (generation !== this.generation) return;
      this.error = error instanceof Error ? error.message : '软件计算失败。';
      this.thinking = false;
      this.version++;
      this.onChanged(this);
    });
  }

  private scheduleNextTurn(): void {
    if (this.phase !== 'playing' || !this.game) return;
    if (this.nextTurnTimer) clearTimeout(this.nextTurnTimer);
    this.nextTurnTimer = setTimeout(() => {
      this.nextTurnTimer = null;
      if (this.phase === 'playing' && this.game) this.beginTurn();
    }, this.moveDelayMs);
  }

  private finishByGame(): void {
    if (!this.game || this.phase !== 'playing') return;
    if (this.game.status === 'finished' && this.game.endReason === 'draw') {
      this.finishDraw('draw');
      return;
    }
    const winner = this.game.winner;
    const reason = this.game.endReason === 'stalemate' ? 'stalemate'
      : this.game.endReason === 'draw' ? 'draw' : 'checkmate';
    if (winner === 'red') this.score.redWins++;
    else if (winner === 'black') this.score.blackWins++;
    else this.score.draws++;
    this.finish(winner, reason);
  }

  private finishDraw(reason: 'draw' | 'max-plies'): void {
    if (!this.game) return;
    this.game = drawChineseGame(this.game);
    this.score.draws++;
    this.finish(null, reason);
  }

  private finish(winner: ChineseSide | null, reason: ChineseExhibitionResult['reason'], evalRedCp?: number): void {
    if (!this.game) return;
    if (this.nextTurnTimer) clearTimeout(this.nextTurnTimer);
    this.nextTurnTimer = null;
    this.phase = 'finished';
    this.thinking = false;
    this.gamesPlayed++;
    this.lastResult = {
      winner,
      reason,
      plies: this.game.history.length,
      ...(evalRedCp === undefined ? {} : { evalRedCp }),
    };
    this.version++;
    this.onChanged(this);
    if (this.gamesPlayed >= this.totalGames) {
      if (this.nextTimer) clearTimeout(this.nextTimer);
      this.nextTimer = null;
      // Keep the final result on screen indefinitely. Any observer can close it
      // through chinese:exhibition-reset, including someone who arrives later.
      return;
    }
    if (this.nextTimer) clearTimeout(this.nextTimer);
    this.nextTimer = setTimeout(() => {
      this.nextTimer = null;
      if (!this.observers.size) {
        this.phase = 'lobby';
        this.game = null;
        this.lastResult = { winner, reason, plies: this.lastResult?.plies ?? 0 };
        this.version++;
        this.onChanged(this);
        return;
      }
      [this.redTier, this.blackTier] = [this.blackTier, this.redTier];
      [this.score.redWins, this.score.blackWins] = [this.score.blackWins, this.score.redWins];
      this.startGame();
    }, CHINESE_EXHIBITION_NEXT_DELAY_MS);
  }

  private state(): ChineseExhibitionState {
    return {
      gameId: CHINESE_EXHIBITION_ID,
      phase: this.phase,
      redTier: this.redTier,
      blackTier: this.blackTier,
      game: this.game ? structuredClone(this.game) : null,
      thinking: this.thinking,
      score: { ...this.score },
      lastResult: this.lastResult ? { ...this.lastResult } : null,
      error: this.error,
      gamesPlayed: this.gamesPlayed,
      totalGames: this.totalGames,
      matchOver: this.gamesPlayed >= this.totalGames,
      version: this.version,
    };
  }
}
