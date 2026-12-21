import type { Faction, Point } from '../game.ts';
import type { MiwuGame, MiwuView } from './rules.ts';

export const SOCKET_PATH = '/miwu/socket.io';
export const GRACE_MS = 60_000;

export interface Seat {
  name: string;
  ready: boolean;
  offlineUntil: number | null;
}
export interface RoomView {
  phase: 'waiting' | 'playing' | 'finished';
  round: number;
  me: Faction | null;
  seats: Record<Faction, Seat | null>;
  turn: Faction | null;
  step: number;
  eliminated: Faction[];
  board: MiwuView;
  draw: { by: Faction; votes: Faction[] } | null;
  canOffer: boolean;
  result: MiwuGame['result'];
  mvp: Faction | null;
  replay: Pick<MiwuGame, 'history' | 'events'> | null;
}

export type Action = { round: number } & (
  | { type: 'sit'; faction: Faction; name: string }
  | { type: 'ready'; ready: boolean }
  | { type: 'move'; step: number; pieceId: string; to: Point }
  | { type: 'offer' | 'resign' | 'leave' }
  | { type: 'vote'; agree: boolean }
);
export type Reply = { error?: string; token?: string };
export interface ToClient { state: (state: RoomView) => void }
export interface ToServer { act: (action: Action, ack: (reply: Reply) => void) => void }
