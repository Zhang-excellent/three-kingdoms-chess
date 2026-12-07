import type { ChineseEngineTier, ChineseGame, ChineseSide } from './chinese-chess.ts';

export const CHINESE_EXHIBITION_ID = 'chinese-exhibition';
export const CHINESE_EXHIBITION_DRAW_PLIES = 120;
export const CHINESE_EXHIBITION_DRAW_CP = 50;
export const CHINESE_EXHIBITION_MAX_PLIES = 300;
export const CHINESE_EXHIBITION_NEXT_DELAY_MS = 4000;
export const CHINESE_EXHIBITION_MOVE_DELAY_MS = 2000;
export const CHINESE_EXHIBITION_RESULT_DELAY_MS = 5000;
export const CHINESE_EXHIBITION_MATCH_GAMES = 1;

export type ChineseExhibitionPhase = 'lobby' | 'playing' | 'finished';

export interface ChineseExhibitionResult {
  winner: ChineseSide | null;
  reason: 'checkmate' | 'stalemate' | 'draw' | 'max-plies';
  plies: number;
}

export interface ChineseExhibitionScore {
  redWins: number;
  blackWins: number;
  draws: number;
}

export interface ChineseExhibitionState {
  gameId: typeof CHINESE_EXHIBITION_ID;
  phase: ChineseExhibitionPhase;
  redTier: ChineseEngineTier | null;
  blackTier: ChineseEngineTier | null;
  game: ChineseGame | null;
  thinking: boolean;
  score: ChineseExhibitionScore;
  lastResult: ChineseExhibitionResult | null;
  error: string | null;
  gamesPlayed: number;
  totalGames: number;
  matchOver: boolean;
  version: number;
}
