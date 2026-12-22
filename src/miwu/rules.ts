import { at, inside, moveError, newGame, TURN_CYCLE } from '../game.ts';
import type { Faction, GameEvent, MoveRecord, Piece, Point, TurnSlot } from '../game.ts';

export const MIWU_RULES_VERSION = 'miwu-2';

export interface MiwuGame {
  pieces: Piece[];
  turn: Faction | null;
  eliminated: Faction[];
  history: MoveRecord[];
  events: GameEvent[];
  result: 'wei' | 'alliance' | 'draw' | null;
  mvp: Faction | null;
}

export interface MiwuView {
  pieces: Piece[];
  visible: Point[];
  moves: Record<string, Point[]>;
  lastMove: MoveRecord | null;
}

export function newMiwuGame(): MiwuGame {
  const pieces = newGame().pieces.map<Piece>(piece =>
    piece.faction === 'wei' && piece.kind === 'elephant'
      ? { ...piece, kind: 'advisor', id: `wei-advisor-${piece.x}-${piece.y}` }
      : piece);
  for (const x of [1, 3, 5, 7]) {
    const faction = x < 4 ? 'wu' : 'shu';
    pieces.push({ id: `${faction}-advisor-${x}-0`, faction, kind: 'advisor', x, y: 0 });
  }
  return { pieces, turn: 'wei', eliminated: [], history: [], events: [], result: null, mvp: null };
}

const board = Array.from({ length: 90 }, (_, i) => ({ x: i % 9, y: Math.floor(i / 9) }));
const index = ({ x, y }: Point) => y * 9 + x;

// Capture the king. Only the lords and advisors have different movement from the classic game.
function canMove(pieces: Piece[], piece: Piece, to: Point): boolean {
  if (piece.kind !== 'king' && piece.kind !== 'advisor') return !moveError(pieces, piece, to);
  if (!inside(to) || at(pieces, to)?.faction === piece.faction) return false;
  const dx = Math.abs(to.x - piece.x), dy = Math.abs(to.y - piece.y);
  return piece.kind === 'king' ? dx + dy === 1 : dx === 1 && dy === 1;
}

function eliminate(game: MiwuGame, faction: Faction): void {
  game.eliminated.push(faction);
  game.pieces = game.pieces.filter(piece => piece.faction !== faction);
  if (faction === 'wei') {
    game.result = 'alliance';
    const captures = game.history.filter(move => move.captured?.kind === 'king');
    if (captures.length === 2 && captures[0].faction === captures[1].faction) game.mvp = captures[0].faction;
  } else if (game.eliminated.includes('shu') && game.eliminated.includes('wu')) {
    game.result = 'wei';
  }
  if (game.result) game.turn = null;
}

function advance(game: MiwuGame, previous: Faction): void {
  let slot = TURN_CYCLE.indexOf(previous);
  while (!game.result) {
    slot = (slot + 1) % TURN_CYCLE.length;
    const faction = TURN_CYCLE[slot];
    if (game.eliminated.includes(faction)) continue;
    if (game.pieces.some(p => p.faction === faction && board.some(to => canMove(game.pieces, p, to)))) {
      game.turn = faction;
      return;
    }
    eliminate(game, faction);
    game.events.push({ type: 'elimination', faction, step: game.history.length });
  }
}

export function moveMiwu(current: MiwuGame, pieceId: string, to: Point): MiwuGame | null {
  if (current.result || !current.turn || !to) return null;
  const piece = current.pieces.find(p => p.id === pieceId);
  if (!piece || piece.faction !== current.turn || !canMove(current.pieces, piece, to)) return null;

  const game = structuredClone(current);
  const captured = at(game.pieces, to) ?? null;
  const move: MoveRecord = {
    number: game.history.length + 1, faction: piece.faction, turnSlot: TURN_CYCLE.indexOf(piece.faction) as TurnSlot,
    pieceId, kind: piece.kind, from: { x: piece.x, y: piece.y }, to: { x: to.x, y: to.y }, captured, eliminated: [],
  };
  game.history.push(move);
  game.pieces = game.pieces.filter(p => p !== captured);
  Object.assign(game.pieces.find(p => p.id === pieceId)!, move.to);
  if (captured?.kind === 'king') eliminate(game, captured.faction);
  advance(game, piece.faction);
  move.eliminated = game.eliminated.slice(current.eliminated.length);
  return game;
}

export function resignMiwu(current: MiwuGame, faction: Faction, cause: GameEvent['cause'] = 'resignation'): MiwuGame | null {
  if (current.result || !TURN_CYCLE.includes(faction) || current.eliminated.includes(faction)) return null;
  const game = structuredClone(current);
  game.events.push({ type: 'resign', faction, cause, step: game.history.length });
  eliminate(game, faction);
  if (current.turn === faction) advance(game, faction);
  return game;
}

export function drawMiwu(current: MiwuGame): MiwuGame | null {
  if (current.result) return null;
  const game = structuredClone(current);
  const factions = TURN_CYCLE.filter(f => !game.eliminated.includes(f));
  game.events.push({ type: 'draw', step: game.history.length, factions, turnBeforeEnd: game.turn });
  game.result = 'draw';
  game.turn = null;
  return game;
}

// Derive destinations from the complete position so hidden blocks and cannon screens still work.
// Never serialize the game object itself to an active player, eliminated ally or spectator.
export function viewMiwu(game: MiwuGame, faction: Faction | null): MiwuView {
  if (!faction || (!game.result && game.eliminated.includes(faction))) {
    return { pieces: [], visible: [], moves: {}, lastMove: null };
  }
  const last = game.history.at(-1) ?? null;
  if (game.result) return structuredClone({ pieces: game.pieces, visible: board, moves: {}, lastMove: last });
  const moves: Record<string, Point[]> = {};
  const seen = new Set<number>();
  for (const piece of game.pieces) {
    if (piece.faction !== faction) continue;
    seen.add(index(piece));
    moves[piece.id] = board.filter(to => canMove(game.pieces, piece, to));
    for (const to of moves[piece.id]) seen.add(index(to));
  }
  return structuredClone({
    pieces: game.pieces.filter(p => seen.has(index(p))),
    visible: board.filter(p => seen.has(index(p))),
    moves,
    lastMove: last?.faction === faction ? last : null,
  });
}
