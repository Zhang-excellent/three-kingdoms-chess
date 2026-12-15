import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import type { ChineseEngineEvaluation, ChineseEngineTier } from '../src/chinese-chess.ts';

export type PikafishErrorCode = 'UNAVAILABLE' | 'BUSY' | 'TIMEOUT' | 'PROTOCOL' | 'CANCELLED';

export class PikafishError extends Error {
  readonly code: PikafishErrorCode;

  constructor(code: PikafishErrorCode, message: string) {
    super(message);
    this.name = 'PikafishError';
    this.code = code;
  }
}

export interface ChineseEngineRequest {
  initialFen: string;
  moves: string[];
  randomize?: boolean;
  exhibition?: boolean;
}

interface TrainingCandidate {
  move: string;
  cp: number | null;
  mate: number | null;
}

interface PendingPonder {
  initialFen: string;
  baseMoves: string[];
  exhibition: boolean;
  predictedMove: string;
  result: string | null;
}

export interface ChineseEngineClient {
  readonly configured: boolean;
  bestMove(request: ChineseEngineRequest, tier?: ChineseEngineTier): Promise<string | null>;
  evaluate?(request: ChineseEngineRequest): Promise<ChineseEngineEvaluation>;
  dispose(): void;
}

export interface PikafishConfig {
  executablePath: string;
  evalFile: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
  threads: number;
  hashMb: number;
  moveTimeMs: number;
  masterMoveTimeMs: number;
  trainingDepth: number;
  trainingMultiPv: number;
  trainingMaxLossCp: number;
  beginnerDepth: number;
  beginnerMultiPv: number;
  beginnerMaxLossCp: number;
  noviceDepth: number;
  noviceMultiPv: number;
  noviceMaxLossCp: number;
  noviceOpeningPlies: number;
  grandmasterMoveTimeMs: number;
  grandmasterHumanMoveTimeMs: number;
  grandmasterThreads: number;
  grandmasterHashMb: number;
  grandmasterOpeningPlies: number;
  grandmasterOpeningMultiPv: number;
  grandmasterOpeningMaxLossCp: number;
  grandmasterSearchTimeoutMs: number;
  ponder?: boolean;
  searchTimeoutMs: number;
  startupTimeoutMs: number;
  maxQueue: number;
}

interface Waiter {
  predicate: (line: string) => boolean;
  resolve: (line: string) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const boundedInteger = (value: string | undefined, fallback: number, min: number, max: number): number => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
};

export function pikafishConfigFromEnv(env: NodeJS.ProcessEnv = process.env): PikafishConfig {
  return {
    executablePath: env.PIKAFISH_PATH?.trim() ?? '',
    evalFile: env.PIKAFISH_EVAL_FILE?.trim() ?? '',
    threads: boundedInteger(env.PIKAFISH_THREADS, 1, 1, 4),
    hashMb: boundedInteger(env.PIKAFISH_HASH_MB, 64, 16, 1024),
    moveTimeMs: boundedInteger(env.PIKAFISH_MOVE_TIME_MS, 800, 100, 10_000),
    masterMoveTimeMs: boundedInteger(env.PIKAFISH_MASTER_MOVE_TIME_MS, 5_000, 100, 10_000),
    trainingDepth: boundedInteger(env.PIKAFISH_TRAINING_DEPTH, 12, 1, 30),
    trainingMultiPv: boundedInteger(env.PIKAFISH_TRAINING_MULTIPV, 3, 1, 5),
    trainingMaxLossCp: boundedInteger(env.PIKAFISH_TRAINING_MAX_LOSS_CP, 50, 0, 300),
    beginnerDepth: boundedInteger(env.PIKAFISH_BEGINNER_DEPTH, 8, 1, 30),
    beginnerMultiPv: boundedInteger(env.PIKAFISH_BEGINNER_MULTIPV, 3, 1, 5),
    beginnerMaxLossCp: boundedInteger(env.PIKAFISH_BEGINNER_MAX_LOSS_CP, 300, 0, 500),
    noviceDepth: boundedInteger(env.PIKAFISH_NOVICE_DEPTH, 4, 1, 30),
    noviceMultiPv: boundedInteger(env.PIKAFISH_NOVICE_MULTIPV, 4, 1, 5),
    noviceMaxLossCp: boundedInteger(env.PIKAFISH_NOVICE_MAX_LOSS_CP, 350, 0, 800),
    noviceOpeningPlies: boundedInteger(env.PIKAFISH_NOVICE_OPENING_PLIES, 20, 0, 100),
    grandmasterMoveTimeMs: boundedInteger(env.PIKAFISH_GRANDMASTER_MOVE_TIME_MS, 2_400, 100, 10_000),
    grandmasterHumanMoveTimeMs: boundedInteger(env.PIKAFISH_GRANDMASTER_HUMAN_MOVE_TIME_MS, 5_000, 100, 10_000),
    grandmasterThreads: boundedInteger(env.PIKAFISH_GRANDMASTER_THREADS, 2, 1, 4),
    grandmasterHashMb: boundedInteger(env.PIKAFISH_GRANDMASTER_HASH_MB, 128, 16, 1024),
    grandmasterOpeningPlies: boundedInteger(env.PIKAFISH_GRANDMASTER_OPENING_PLIES, 10, 0, 100),
    grandmasterOpeningMultiPv: boundedInteger(env.PIKAFISH_GRANDMASTER_OPENING_MULTIPV, 5, 1, 5),
    grandmasterOpeningMaxLossCp: boundedInteger(env.PIKAFISH_GRANDMASTER_OPENING_MAX_LOSS_CP, 10, 0, 100),
    grandmasterSearchTimeoutMs: boundedInteger(env.PIKAFISH_GRANDMASTER_SEARCH_TIMEOUT_MS, 9_000, 200, 30_000),
    ponder: env.PIKAFISH_PONDER === '1',
    searchTimeoutMs: boundedInteger(env.PIKAFISH_SEARCH_TIMEOUT_MS, 6_000, 200, 30_000),
    startupTimeoutMs: boundedInteger(env.PIKAFISH_STARTUP_TIMEOUT_MS, 8_000, 1_000, 30_000),
    maxQueue: boundedInteger(env.PIKAFISH_MAX_QUEUE, 2, 0, 8),
  };
}

export class PikafishEngineClient implements ChineseEngineClient {
  private readonly config: PikafishConfig;
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = '';
  private waiters: Waiter[] = [];
  private options = new Set<string>();
  private stdoutTail = '';
  private stderrTail = '';
  private candidates = new Map<number, TrainingCandidate>();
  private lastEvaluation: ChineseEngineEvaluation = { cp: null, mate: null };
  private queueSize = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private ponder: PendingPonder | null = null;

  constructor(config: PikafishConfig) {
    this.config = {
      ...config,
      executablePath: config.executablePath ? resolve(config.executablePath) : '',
      evalFile: config.evalFile ? resolve(config.evalFile) : '',
    };
  }

  get configured(): boolean {
    return !!this.config.executablePath && existsSync(this.config.executablePath)
      && (!this.config.evalFile || existsSync(this.config.evalFile));
  }

  async bestMove(request: ChineseEngineRequest, tier: ChineseEngineTier = 'master'): Promise<string | null> {
    if (!this.configured)
      throw new PikafishError('UNAVAILABLE', 'Pikafish executable or evaluation file is not configured.');
    if (this.queueSize >= this.config.maxQueue + 1)
      throw new PikafishError('BUSY', 'Pikafish queue is full.');

    this.queueSize++;
    const operation = this.tail.then(() => this.search(request, tier));
    this.tail = operation.then(() => undefined, () => undefined);
    try {
      return await operation;
    } finally {
      this.queueSize--;
    }
  }

  async uciOptions(): Promise<string[]> {
    await this.ensureStarted();
    return Array.from(this.options).sort();
  }

  async evaluate(request: ChineseEngineRequest): Promise<ChineseEngineEvaluation> {
    if (!this.configured)
      throw new PikafishError('UNAVAILABLE', 'Pikafish executable or evaluation file is not configured.');
    if (this.queueSize >= this.config.maxQueue + 1)
      throw new PikafishError('BUSY', 'Pikafish queue is full.');

    this.queueSize++;
    const operation = this.tail.then(() => this.evaluatePosition(request));
    this.tail = operation.then(() => undefined, () => undefined);
    try {
      return await operation;
    } finally {
      this.queueSize--;
    }
  }

  dispose(): void {
    this.resetProcess(new PikafishError('CANCELLED', 'Pikafish engine was disposed.'));
  }

  private async evaluatePosition(request: ChineseEngineRequest): Promise<ChineseEngineEvaluation> {
    try {
      await this.ensureStarted();
      await this.cancelPonder();
    } catch (error) {
      this.resetProcess(error instanceof Error ? error : new PikafishError('PROTOCOL', 'Pikafish failed to start.'));
      throw error;
    }
    const child = this.child;
    if (!child) throw new PikafishError('UNAVAILABLE', 'Pikafish process is not running.');
    this.candidates.clear();
    this.lastEvaluation = { cp: null, mate: null };
    this.writeLine(`position fen ${request.initialFen}${request.moves.length ? ` moves ${request.moves.join(' ')}` : ''}`);
    if (this.options.has('multipv')) this.writeLine('setoption name MultiPV value 1');
    this.writeLine(`go movetime ${this.config.moveTimeMs}`);
    try {
      await this.waitFor(
        value => value.startsWith('bestmove '),
        this.config.searchTimeoutMs,
        'Pikafish evaluation timed out.',
      );
      return { ...this.lastEvaluation };
    } catch (error) {
      this.resetProcess(error instanceof Error ? error : new PikafishError('PROTOCOL', 'Pikafish failed.'));
      throw error;
    }
  }

  private async search(request: ChineseEngineRequest, tier: ChineseEngineTier): Promise<string | null> {
    try {
      await this.ensureStarted();
      const pondered = await this.resolvePonder(request, tier);
      if (pondered !== undefined) return pondered;
    } catch (error) {
      this.resetProcess(error instanceof Error ? error : new PikafishError('PROTOCOL', 'Pikafish failed to start.'));
      throw error;
    }
    const child = this.child;
    if (!child) throw new PikafishError('UNAVAILABLE', 'Pikafish process is not running.');
    const randomTier = tier !== 'master';
    const grandmaster = tier === 'grandmaster';
    const grandmasterOpening = grandmaster && request.moves.length < this.config.grandmasterOpeningPlies;
    const noviceOpening = tier === 'novice' && request.moves.length < this.config.noviceOpeningPlies;
    const useBeginner = tier === 'beginner' || noviceOpening;
    const depth = useBeginner ? this.config.beginnerDepth
      : tier === 'novice' ? this.config.noviceDepth : this.config.trainingDepth;
    const multiPv = grandmaster
      ? (grandmasterOpening ? this.config.grandmasterOpeningMultiPv : 1)
      : useBeginner ? this.config.beginnerMultiPv
        : tier === 'novice' ? this.config.noviceMultiPv : this.config.trainingMultiPv;
    // Existing systemd units pin the two exhibition budgets to 800/2400 ms.
    const moveTime = grandmaster
      ? this.grandmasterBudget(request)
      : request.exhibition ? this.config.moveTimeMs : this.config.masterMoveTimeMs;
    const timedSearch = grandmaster || !randomTier;
    const searchTimeout = timedSearch
      ? Math.max(grandmaster ? this.config.grandmasterSearchTimeoutMs : this.config.searchTimeoutMs, moveTime + 3_000)
      : this.config.searchTimeoutMs;
    this.candidates.clear();
    this.writeLine(`position fen ${request.initialFen}${request.moves.length ? ` moves ${request.moves.join(' ')}` : ''}`);
    if (this.options.has('multipv'))
      this.writeLine(`setoption name MultiPV value ${randomTier ? multiPv : 1}`);
    this.writeLine(timedSearch
      ? `go movetime ${moveTime}`
      : `go depth ${depth}`);
    try {
      const line = await this.waitFor(
        value => value.startsWith('bestmove '),
        searchTimeout,
        'Pikafish search timed out.',
      );
      const parsedBest = this.parseBestMoveLine(line);
      const bestMove = parsedBest.move;
      if (bestMove === '(none)' || bestMove === '0000') return null;
      const chosen = randomTier ? this.chooseRandomMove(bestMove, request, tier) : bestMove;
      if (this.shouldPonder(tier, request, chosen, parsedBest.ponder))
        this.startPonder(request, chosen, parsedBest.ponder!);
      return chosen;
    } catch (error) {
      this.resetProcess(error instanceof Error ? error : new PikafishError('PROTOCOL', 'Pikafish failed.'));
      throw error;
    }
  }

  private parseBestMoveLine(line: string): { move: string; ponder: string | null } {
    const parts = line.trim().split(/\s+/);
    const move = parts[1] ?? '(none)';
    const index = parts.indexOf('ponder');
    return { move, ponder: index >= 0 ? parts[index + 1] ?? null : null };
  }

  private grandmasterBudget(request: ChineseEngineRequest): number {
    return request.exhibition ? this.config.grandmasterMoveTimeMs : this.config.grandmasterHumanMoveTimeMs;
  }

  private shouldPonder(
    tier: ChineseEngineTier,
    request: ChineseEngineRequest,
    chosen: string,
    hint: string | null,
  ): hint is string {
    if (!this.config.ponder || tier !== 'grandmaster' || !hint) return false;
    if (hint === '(none)' || hint === '0000' || chosen === '(none)' || chosen === '0000') return false;
    return request.moves.length >= this.config.grandmasterOpeningPlies;
  }

  private startPonder(request: ChineseEngineRequest, move: string, predictedMove: string): void {
    const baseMoves = [...request.moves, move];
    this.ponder = { initialFen: request.initialFen, baseMoves, predictedMove, exhibition: !!request.exhibition, result: null };
    this.writeLine(`position fen ${request.initialFen} moves ${[...baseMoves, predictedMove].join(' ')}`);
    if (this.options.has('multipv')) this.writeLine('setoption name MultiPV value 1');
    this.writeLine(`go ponder movetime ${this.grandmasterBudget(request)}`);
  }

  private async resolvePonder(
    request: ChineseEngineRequest,
    tier: ChineseEngineTier,
  ): Promise<string | null | undefined> {
    const pending = this.ponder;
    if (!pending) return undefined;
    const expected = [...pending.baseMoves, pending.predictedMove];
    const matches = tier === 'grandmaster'
      && !!request.exhibition === pending.exhibition
      && request.initialFen === pending.initialFen
      && request.moves.length === expected.length
      && request.moves.every((move, index) => move === expected[index]);
    if (!matches) {
      await this.cancelPonder();
      return undefined;
    }
    const finish = (line: string): string | null => {
      this.ponder = null;
      const parsed = this.parseBestMoveLine(line);
      return parsed.move === '(none)' || parsed.move === '0000' ? null : parsed.move;
    };
    if (pending.result) return finish(pending.result);
    try {
      const line = await this.waitFor(
        value => value.startsWith('bestmove '),
        Math.max(this.config.grandmasterSearchTimeoutMs, this.grandmasterBudget(request) + 3_000),
        'Pikafish ponder timed out.',
        () => this.writeLine('ponderhit'),
      );
      return finish(line);
    } catch (error) {
      this.ponder = null;
      this.resetProcess(error instanceof Error ? error : new PikafishError('PROTOCOL', 'Pikafish pondering failed.'));
      throw error;
    }
  }

  private async cancelPonder(): Promise<void> {
    const pending = this.ponder;
    if (!pending) return;
    this.ponder = null;
    if (pending.result) return;
    try {
      await this.waitFor(
        value => value.startsWith('bestmove '),
        this.config.grandmasterSearchTimeoutMs,
        'Pikafish ponder stop timed out.',
        () => this.writeLine('stop'),
      );
    } catch (error) {
      this.resetProcess(error instanceof Error ? error : new PikafishError('PROTOCOL', 'Pikafish ponder stop failed.'));
      throw error;
    }
  }

  private chooseRandomMove(bestMove: string, request: ChineseEngineRequest, tier: ChineseEngineTier): string {
    if (request.randomize === false) return bestMove;
    const grandmaster = tier === 'grandmaster';
    const grandmasterOpening = grandmaster && request.moves.length < this.config.grandmasterOpeningPlies;
    if (grandmaster && !grandmasterOpening) return bestMove;
    const noviceOpening = tier === 'novice' && request.moves.length < this.config.noviceOpeningPlies;
    const useBeginner = tier === 'beginner' || noviceOpening;
    const novice = tier === 'novice' && !useBeginner;
    const multiPv = grandmaster
      ? this.config.grandmasterOpeningMultiPv
      : useBeginner ? this.config.beginnerMultiPv
        : novice ? this.config.noviceMultiPv : this.config.trainingMultiPv;
    const candidates = Array.from(this.candidates.entries())
      .sort(([left], [right]) => left - right)
      .slice(0, multiPv)
      .map(([, candidate]) => candidate);
    const best = candidates[0];
    if (!best || best.mate !== null || best.cp === null) return bestMove;

    const maxLossCp = grandmaster
      ? this.config.grandmasterOpeningMaxLossCp
      : useBeginner ? this.config.beginnerMaxLossCp
        : novice ? this.config.noviceMaxLossCp : this.config.trainingMaxLossCp;
    const eligible = candidates.filter(candidate =>
      candidate.mate === null
      && candidate.cp !== null
      && best.cp! - candidate.cp <= maxLossCp);
    if (eligible.length < 2) return bestMove;

    const weights = grandmaster
      ? [1, 1, 1, 1, 1]
      : useBeginner || novice ? [1, 1, 1, 1] : [3, 1, 1];
    const total = eligible.reduce((sum, _, index) => sum + (weights[index] ?? 1), 0);
    let roll = Math.random() * total;
    for (let index = 0; index < eligible.length; index += 1) {
      roll -= weights[index] ?? 1;
      if (roll <= 0) return eligible[index]!.move;
    }
    return bestMove;
  }

  private async ensureStarted(): Promise<void> {
    if (this.child && !this.child.killed) return;
    if (!this.configured)
      throw new PikafishError('UNAVAILABLE', 'Pikafish executable or evaluation file is not configured.');

    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(this.config.executablePath, this.config.args ?? [], {
        cwd: resolve(this.config.executablePath, '..'),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, ...this.config.env },
      });
    } catch (error) {
      throw new PikafishError('UNAVAILABLE', `Pikafish could not start: ${String(error)}`);
    }
    this.child = child;
    this.buffer = '';
    this.options.clear();
    this.stdoutTail = '';
    this.stderrTail = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      const text = String(chunk);
      this.stdoutTail = (this.stdoutTail + text).slice(-4_000);
      this.consume(text);
    });
    child.stderr.on('data', chunk => {
      this.stderrTail = (this.stderrTail + String(chunk)).slice(-4_000);
      if (this.stderrTail.includes('ERROR')) console.error(`[Pikafish] ${this.stderrTail.trim()}`);
    });
    child.stdin.on('error', error => {
      if (this.child !== child) return;
      this.stderrTail = (this.stderrTail + `\nstdin: ${error.message}`).slice(-4_000);
      const failure = new PikafishError('UNAVAILABLE',
        `Pikafish process stdin failed: ${error.message}.${this.outputSuffix()}`);
      setTimeout(() => {
        if (this.child === child) this.resetProcess(failure);
      }, 100).unref?.();
    });
    child.on('error', error => {
      if (this.child === child) {
        this.child = null;
        const failure = new PikafishError('UNAVAILABLE',
          `Pikafish process error: ${error.message}.${this.outputSuffix()}`);
        console.error(`[Pikafish] ${failure.message}`);
        this.rejectAll(failure);
      }
    });
    child.on('close', (code, signal) => {
      if (this.child === child) {
        this.child = null;
        const reason = `code=${code ?? 'none'}, signal=${signal ?? 'none'}`;
        const failure = new PikafishError('UNAVAILABLE',
          `Pikafish process exited unexpectedly (${reason}).${this.outputSuffix()}`);
        console.error(`[Pikafish] ${failure.message}`);
        this.rejectAll(failure);
      }
    });

    await this.waitFor(line => line === 'uciok', this.config.startupTimeoutMs, 'Pikafish UCI handshake timed out.',
      () => this.writeLine('uci'));
    if (this.options.has('threads')) this.writeLine(`setoption name Threads value ${this.config.threads}`);
    if (this.options.has('hash')) this.writeLine(`setoption name Hash value ${this.config.hashMb}`);
    if (this.config.evalFile) {
      if (!this.options.has('evalfile'))
        throw new PikafishError('PROTOCOL', 'Pikafish did not advertise the EvalFile option.');
      // Older Windows engines cannot decode a non-ASCII absolute path from
      // UCI. The child already runs in the executable's directory.
      const evalFile = process.platform === 'win32' && dirname(this.config.evalFile) === dirname(this.config.executablePath)
        ? basename(this.config.evalFile) : this.config.evalFile;
      this.writeLine(`setoption name EvalFile value ${evalFile}`);
    }
    if (this.config.ponder && this.options.has('ponder'))
      this.writeLine('setoption name Ponder value true');
    await this.waitFor(line => line === 'readyok', this.config.startupTimeoutMs, 'Pikafish isready timed out.',
      () => this.writeLine('isready'));
  }

  private consume(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, '').trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.onLine(line);
      newline = this.buffer.indexOf('\n');
    }
  }

  private onLine(line: string): void {
    const option = /^option name (.+?) type /i.exec(line);
    if (option) this.options.add(option[1].trim().toLowerCase());
    if (line.startsWith('bestmove ') && this.ponder && this.ponder.result === null) {
      this.ponder.result = line;
    }
    if (line.startsWith('info ')) {
      const multipv = /\bmultipv (\d+)\b/.exec(line);
      const pv = /\bpv (\S+)/.exec(line);
      const cp = /\bscore cp (-?\d+)\b/.exec(line);
      const mate = /\bscore mate (-?\d+)\b/.exec(line);
      if (cp || mate) {
        this.lastEvaluation = {
          cp: cp ? Number(cp[1]) : null,
          mate: mate ? Number(mate[1]) : null,
        };
      }
      if (multipv && pv) {
        this.candidates.set(Number(multipv[1]), {
          move: pv[1],
          cp: cp ? Number(cp[1]) : null,
          mate: mate ? Number(mate[1]) : null,
        });
      }
    }
    const waiterIndex = this.waiters.findIndex(waiter => waiter.predicate(line));
    if (waiterIndex < 0) return;
    const [waiter] = this.waiters.splice(waiterIndex, 1);
    clearTimeout(waiter.timer);
    waiter.resolve(line);
  }

  private waitFor(
    predicate: (line: string) => boolean,
    timeoutMs: number,
    timeoutMessage: string,
    afterRegister?: () => void,
  ): Promise<string> {
    return new Promise((resolveWaiter, rejectWaiter) => {
      const timer = setTimeout(() => {
        const index = this.waiters.findIndex(waiter => waiter.resolve === resolveWaiter);
        if (index >= 0) this.waiters.splice(index, 1);
        rejectWaiter(new PikafishError('TIMEOUT', timeoutMessage));
      }, timeoutMs);
      const waiter = { predicate, resolve: resolveWaiter, reject: rejectWaiter, timer };
      this.waiters.push(waiter);
      try {
        afterRegister?.();
      } catch (error) {
        clearTimeout(timer);
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
        rejectWaiter(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private writeLine(line: string): void {
    const child = this.child;
    if (!child || child.stdin.destroyed || !child.stdin.writable)
      throw new PikafishError('UNAVAILABLE',
        `Pikafish process stdin is not available.${this.outputSuffix()}`);
    child.stdin.write(`${line}\n`);
  }

  private outputSuffix(): string {
    const details = [];
    const stderr = this.stderrTail.trim();
    const stdout = this.stdoutTail.trim();
    if (stderr) details.push(`stderr: ${stderr}`);
    if (stdout) details.push(`stdout: ${stdout}`);
    return details.length ? ` ${details.join(' | ')}` : '';
  }

  private rejectAll(error: Error): void {
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  private resetProcess(error: Error): void {
    this.ponder = null;
    const child = this.child;
    this.child = null;
    this.rejectAll(error);
    if (child && !child.killed) child.kill();
  }
}
