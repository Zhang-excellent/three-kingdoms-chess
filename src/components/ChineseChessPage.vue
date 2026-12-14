<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { io, type Socket } from 'socket.io-client';
import {
  CHINESE_CHESS_GAME_ID,
  CHINESE_CHESS_SESSION_KEY,
  chinesePieceAt,
  chinesePieceName,
  chineseSideName,
  legalChineseMoves,
  newChineseGame,
  otherChineseSide,
} from '../chinese-chess.ts';
import type {
  ChineseAck,
  ChineseEngineTier,
  ChineseGame,
  ChineseMoveIntent,
  ChinesePiece,
  ChinesePoint,
  ChineseReceipt,
  ChineseSide,
  ChineseState,
} from '../chinese-chess.ts';
import { backendAssetUrl, socketIoConfig } from '../network-config.ts';
import { appRouteUrl } from '../navigation.ts';
import { ChineseMoveSoundTracker, GameAudio, loadAudioSettings } from '../audio.ts';
import type { AudioSettings } from '../audio.ts';
import ChineseTableRow from './ChineseTableRow.vue';
import ChineseExhibitionPanel from './ChineseExhibitionPanel.vue';

const props = defineProps<{
  accountName: string | null;
  accountAvatar?: string | null;
  audioSettings?: AudioSettings;
}>();
const emit = defineEmits<{ other: [] }>();
const guestAvatar = 'images/guest-avatar.svg';
const ENGINE_GRANDMASTER_NAME = '王重阳';
const ENGINE_MASTER_NAME = '东邪-黄药师';
const ENGINE_TRAINING_NAME = '长春子-丘处机';
const ENGINE_BEGINNER_NAME = '尹志平';
const ENGINE_NOVICE_NAME = '郭啸天';
const ENGINE_GRANDMASTER_AVATAR = 'images/wang-chongyang.png';
const ENGINE_MASTER_AVATAR = 'images/huang-yaoshi.png';
const ENGINE_TRAINING_AVATAR = 'images/qiuchuji.png';
const ENGINE_BEGINNER_AVATAR = 'images/yin-zhiping.png';
const ENGINE_NOVICE_AVATAR = 'images/guo-xiaotian-weak.png';

interface SavedSession { reconnectToken: string; playerId: string }
type ChineseTable = 1 | 2;

const initialTable: ChineseTable = new URL(window.location.href).searchParams.get('table') === '2' ? 2 : 1;
const table = ref<ChineseTable>(initialTable);
const tableNumber = (index: number): ChineseTable => index === 0 ? 1 : 2;
const tableStates = ref<Array<ChineseState | null>>([null, null]);
let tablePollTimer: ReturnType<typeof setInterval> | null = null;
const sessionStorageKey = (value: ChineseTable = table.value) =>
  value === 1 ? CHINESE_CHESS_SESSION_KEY : `${CHINESE_CHESS_SESSION_KEY}:table2`;

function loadSession(value: ChineseTable = table.value): SavedSession | null {
  try {
    const raw = localStorage.getItem(sessionStorageKey(value));
    const saved = JSON.parse(raw || 'null') as Partial<SavedSession> | null;
    return saved && typeof saved.reconnectToken === 'string' && typeof saved.playerId === 'string'
      ? saved as SavedSession : null;
  } catch { return null; }
}

const session = ref<SavedSession | null>(loadSession());
const state = ref<ChineseState | null>(null);
const inspected = ref<ChineseState | null>(null);
const connection = ref<'offline' | 'connecting' | 'online'>('offline');
const busy = ref(false), error = ref(''), notice = ref('');
const boardNotice = ref('');
let boardNoticeTimer: ReturnType<typeof setTimeout> | null = null;
const guestName = ref(''), pendingSide = ref<ChineseSide | null>(null);
const selectedId = ref<string | null>(null), flipped = ref(false);
const inviteVisible = ref(false), inviteText = ref('');
const resignDialog = ref<HTMLDialogElement | null>(null), leaveDialog = ref<HTMLDialogElement | null>(null);
const seatDialog = ref<HTMLDialogElement | null>(null);
const engineDialog = ref<HTMLDialogElement | null>(null);
const engineDialogSide = ref<ChineseSide | null>(null);
const watching = ref(false), menuOpen = ref(false);
const showExhibition = ref(false);
const gameAudio = new GameAudio();
const moveSoundTracker = new ChineseMoveSoundTracker();
let socket: Socket | null = null;
let resumeAttempt = 0;

const roomState = computed(() => state.value ?? inspected.value);
const engineTier = computed<ChineseEngineTier>(() => roomState.value?.engineTier ?? 'master');
const engineDisplayName = computed(() => engineTier.value === 'grandmaster' ? ENGINE_GRANDMASTER_NAME
  : engineTier.value === 'novice' ? ENGINE_NOVICE_NAME
    : engineTier.value === 'beginner' ? ENGINE_BEGINNER_NAME
      : engineTier.value === 'training' ? ENGINE_TRAINING_NAME : ENGINE_MASTER_NAME);
const engineAvatar = computed(() => engineTier.value === 'grandmaster' ? ENGINE_GRANDMASTER_AVATAR
  : engineTier.value === 'novice' ? ENGINE_NOVICE_AVATAR
    : engineTier.value === 'beginner' ? ENGINE_BEGINNER_AVATAR
      : engineTier.value === 'training' ? ENGINE_TRAINING_AVATAR : ENGINE_MASTER_AVATAR);
const showTableView = computed(() => !session.value && !watching.value);
const game = computed<ChineseGame>(() => roomState.value?.game ?? newChineseGame());
const myPlayer = computed(() => state.value?.players.find(player => player.id === state.value?.selfId) ?? null);
const mySide = computed(() => myPlayer.value?.side ?? null);
const isMyTurn = computed(() => game.value.status === 'playing' && !!mySide.value && game.value.turn === mySide.value);
const selected = computed(() => selectedId.value ? game.value.pieces.find(piece => piece.id === selectedId.value) ?? null : null);
const moves = computed(() => selected.value ? legalChineseMoves(game.value.pieces, selected.value) : []);
const latest = computed(() => game.value.lastMove);
const history = computed(() => game.value.history.slice(-20).reverse());
const engineSide = computed(() => roomState.value?.engineSide ?? null);
const engineThinking = computed(() => roomState.value?.engineThinking === true);
const engineError = computed(() => roomState.value?.engineError ?? '');
const occupiedCount = computed(() => (roomState.value?.players.length ?? 0) + (engineSide.value ? 1 : 0));
const boardTitle = computed(() => {
  const room = roomState.value;
  if (!room) return '正在读取棋桌';
  if (room.phase === 'lobby') {
    if (occupiedCount.value < 2) return mySide.value ? '等待棋友或选择对手' : '点击空席位入座';
    return '等待双方准备';
  }
  if (room.phase === 'finished') {
    if (!game.value.winner) return '本局和棋';
    if (!mySide.value) return '本局结束';
    return game.value.winner === mySide.value ? '你获胜' : '你失败';
  }
  if (room.engineThinking && room.engineSide === game.value.turn) return `${engineDisplayName.value}思考中…`;
  const active = room.players.find(player => player.side === game.value.turn);
  const name = active?.nickname || (room.engineSide === game.value.turn ? engineDisplayName.value : chineseSideName(game.value.turn));
  return `轮到 ${name} 行棋`;
});
const resultText = computed(() => {
  if (game.value.status !== 'finished') return '';
  if (game.value.endReason === 'draw') return '双方同意和棋。';
  if (!mySide.value) return game.value.winner ? `${chineseSideName(game.value.winner)}获胜` : '本局结束';
  if (game.value.winner !== mySide.value) return '本局落败，可以再来一局。';
  if (game.value.endReason === 'checkmate') return '将死对手，胜局已定。';
  if (game.value.endReason === 'stalemate') return '对方无子可走，胜局已定。';
  return '对方认输，胜局已定。';
});

const resultTitle = computed(() => {
  if (game.value.status !== 'finished') return '';
  if (game.value.endReason === 'draw') return '和棋';
  if (!mySide.value) return game.value.winner ? `${chineseSideName(game.value.winner)}获胜` : '对局结束';
  return game.value.winner === mySide.value ? '你获胜' : '你失败';
});

const px = (x: number) => 50 + x * 55;
const py = (y: number) => 50 + y * 55;
const viewX = (x: number) => px(flipped.value ? 8 - x : x);
const viewY = (y: number) => py(flipped.value ? 9 - y : y);
const coordinate = (point: ChinesePoint) => `(${point.x + 1}, ${point.y + 1})`;
const targetAt = (point: ChinesePoint) => chinesePieceAt(game.value.pieces, point);
const topSide = computed<ChineseSide>(() => flipped.value ? 'red' : 'black');
const bottomSide = computed<ChineseSide>(() => otherChineseSide(topSide.value));
const sidePlayer = (side: ChineseSide) => roomState.value?.players.find(player => player.side === side) ?? null;
const engineOn = (side: ChineseSide) => engineSide.value === side;
const avatarFor = (side: ChineseSide) => engineOn(side) ? engineAvatar.value
  : backendAssetUrl(sidePlayer(side)?.avatar) || (sidePlayer(side) ? guestAvatar : null);
const sideLabel = (side: ChineseSide) => chineseSideName(side);
const seatName = (side: ChineseSide) => engineOn(side) ? engineDisplayName.value
  : sidePlayer(side)?.nickname || '等待棋友';
const seatSubtitle = (side: ChineseSide) => `${sideLabel(side)}席位`;
const pieceLabel = (piece: ChinesePiece) =>
  `${chineseSideName(piece.side)}${chinesePieceName(piece)}，${piece.x + 1} 路第 ${piece.y + 1} 线`;
const canManageSeat = (side: ChineseSide) => !!session.value && roomState.value?.phase === 'lobby'
  && side !== mySide.value && !sidePlayer(side) && (engineOn(side) || (!engineSide.value && !sidePlayer(side)));
const playerState = (side: ChineseSide) => {
  if (engineOn(side)) {
    if (engineThinking.value && game.value.turn === side) return '思考中';
    if (roomState.value?.phase === 'finished') return !game.value.winner ? '和棋' : game.value.winner === side ? '胜利' : '失败';
    return roomState.value?.phase === 'lobby' ? '等待开局' : game.value.turn === side ? '行棋中' : '等待中';
  }
  const player = sidePlayer(side);
  if (!player) return roomState.value?.phase === 'lobby' ? '等待棋友' : '未入座';
  if (!player.online) return '断线中';
  if (roomState.value?.phase === 'lobby') return player.ready ? '已准备' : '未准备';
  if (roomState.value?.phase === 'finished') return !game.value.winner ? '和棋' : game.value.winner === side ? '胜利' : '失败';
  return game.value.turn === side ? '行棋中' : '对局中';
};
const canSeat = (side: ChineseSide) => !session.value && roomState.value?.phase === 'lobby'
  && roomState.value.players.length < 2 && !sidePlayer(side);
const canWatchTable = computed(() => !session.value && !watching.value
  && (roomState.value?.phase === 'playing' || roomState.value?.phase === 'finished'));
const drawOfferBy = computed(() => roomState.value?.drawOfferBy ?? null);
const canRespondDraw = computed(() => !!session.value && roomState.value?.phase === 'playing'
  && !!drawOfferBy.value && drawOfferBy.value !== mySide.value);
const chineseAudioSettings = computed<AudioSettings>(() => props.audioSettings ?? loadAudioSettings());

function saveSession(receipt: ChineseReceipt): boolean {
  if (!receipt || receipt.gameId !== CHINESE_CHESS_GAME_ID || receipt.playerId !== receipt.state.selfId) return false;
  session.value = { reconnectToken: receipt.reconnectToken, playerId: receipt.playerId };
  localStorage.setItem(sessionStorageKey(), JSON.stringify(session.value));
  state.value = receipt.state;
  inspected.value = receipt.state;
  selectedId.value = null;
  flipped.value = receipt.state.players.find(player => player.id === receipt.playerId)?.side === 'black';
  return true;
}

function clearSession() {
  resumeAttempt++;
  session.value = null;
  state.value = null;
  selectedId.value = null;
  localStorage.removeItem(sessionStorageKey());
  if (table.value === 1) localStorage.removeItem(CHINESE_CHESS_SESSION_KEY);
}

function acceptState(next: ChineseState) {
  if (!next || next.gameId !== CHINESE_CHESS_GAME_ID || next.table !== table.value) return;
  if (session.value && next.selfId === session.value.playerId) {
    if (state.value && next.version < state.value.version) return;
    state.value = next;
    inspected.value = next;
    return;
  }
  if (!session.value && next.selfId === null) inspected.value = next;
}

function emitAck<T>(event: string, payload: unknown, timeoutMs = 6000): Promise<ChineseAck<T>> {
  return new Promise(resolve => {
    if (!socket?.connected) {
      resolve({ ok: false, code: 'OFFLINE', error: '尚未连接服务器，请稍后重试。' });
      return;
    }
    socket.timeout(timeoutMs).emit(event, payload, (timeout: Error | null, ack: ChineseAck<T>) => {
      resolve(timeout ? { ok: false, code: 'TIMEOUT', error: '服务器响应超时，请稍后重试。' } : ack);
    });
  });
}

async function ensureConnected(): Promise<boolean> {
  openSocket();
  if (socket?.connected) return true;
  return new Promise(resolve => {
    const timer = window.setTimeout(() => resolve(false), 6000);
    socket?.once('connect', () => { window.clearTimeout(timer); resolve(true); });
    socket?.once('connect_error', () => { window.clearTimeout(timer); resolve(false); });
  });
}

async function recover() {
  const attempt = ++resumeAttempt;
  if (session.value) {
    const saved = session.value;
    const ack = await emitAck<ChineseReceipt>('chinese:resume', { reconnectToken: saved.reconnectToken });
    if (attempt !== resumeAttempt || session.value?.reconnectToken !== saved.reconnectToken) return;
    if (ack.ok) saveSession(ack.data);
    else if (ack.code === 'SESSION_NOT_FOUND') {
      clearSession();
      const watched = await emitAck<ChineseState>('chinese:watch', {});
      if (watched.ok) inspected.value = watched.data;
    } else error.value = ack.error;
    return;
  }
  const ack = await emitAck<ChineseState>('chinese:watch', {});
  if (attempt !== resumeAttempt) return;
  if (ack.ok) inspected.value = ack.data;
  else error.value = ack.error;
}

function openSocket() {
  if (socket) {
    if (!socket.connected) socket.connect();
    return;
  }
  connection.value = 'connecting';
  const config = socketIoConfig();
  const options = { ...config.options, autoConnect: false, reconnection: true, forceNew: true, query: { table: String(table.value) } };
  socket = config.origin ? io(config.origin, options) : io(options);
  socket.on('connect', () => { connection.value = 'online'; void recover(); void loadTableStates(); });
  socket.on('disconnect', () => { connection.value = 'offline'; });
  socket.on('connect_error', () => { connection.value = 'offline'; });
  socket.on('chinese:state', acceptState);
  socket.on('chinese:session-replaced', () => {
    clearSession();
    error.value = '席位已在另一页面恢复，本页已停止联机。';
  });
  socket.connect();
}

async function loadTableStates() {
  if (!socket?.connected) return;
  const ack = await emitAck<Array<ChineseState | null>>('chinese:tables', {});
  if (!ack.ok) return;
  tableStates.value = ack.data;
  if (watching.value) {
    const snapshot = tableStates.value[table.value - 1];
    if (snapshot) inspected.value = snapshot;
  }
}

async function selectTable(value: ChineseTable) {
  if (value === table.value) return;
  socket?.removeAllListeners();
  socket?.disconnect();
  socket = null;
  table.value = value;
  session.value = loadSession(value);
  state.value = null;
  inspected.value = null;
  selectedId.value = null;
  error.value = '';
  notice.value = '';
  boardNotice.value = '';
  const url = new URL(window.location.href);
  url.searchParams.set('table', String(value));
  window.history.replaceState(null, '', url);
  openSocket();
  await ensureConnected();
}

async function chooseTableSeat(value: ChineseTable, side: ChineseSide) {
  if (session.value) return;
  await selectTable(value);
  if (!(await ensureConnected())) {
    error.value = '尚未连接服务器，请稍后重试。';
    return;
  }
  await loadTableStates();
  const snapshot = tableStates.value[value - 1];
  if (!snapshot) {
    error.value = '棋桌暂时不可用，请稍后重试。';
    return;
  }
  inspected.value = snapshot;
  openSeat(side);
}

async function chooseTableWatch(value: ChineseTable) {
  if (session.value) return;
  await selectTable(value);
  if (!(await ensureConnected())) {
    error.value = '尚未连接服务器，请稍后重试。';
    return;
  }
  const snapshot = tableStates.value[value - 1];
  if (!snapshot || snapshot.phase === 'lobby') return;
  inspected.value = snapshot;
  watching.value = true;
  selectedId.value = null;
  void loadTableStates();
  void emitAck<ChineseState>('chinese:watch', {});
}

function openSeat(side: ChineseSide) {
  if (busy.value || !canSeat(side)) return;
  gameAudio.primeEffects(chineseAudioSettings.value);
  if (props.accountName) {
    void joinSeat(side, '');
    return;
  }
  pendingSide.value = side;
  guestName.value = '';
  error.value = '';
  seatDialog.value?.showModal();
}

function openOpponentSeat(side: ChineseSide) {
  if (busy.value || !canManageSeat(side)) return;
  engineDialogSide.value = side;
  error.value = '';
  engineDialog.value?.showModal();
}

async function selectEngineOpponent(tier: ChineseEngineTier) {
  if (!session.value || !engineDialogSide.value || busy.value) return;
  error.value = '';
  busy.value = true;
  try {
    const ack = await emitAck<{ state: ChineseState }>('chinese:engine-select', {
      reconnectToken: session.value.reconnectToken,
      side: engineDialogSide.value,
      tier,
    });
    if (!ack.ok) {
      error.value = ack.error;
      if (ack.state) acceptState(ack.state);
      return;
    }
    acceptState(ack.data.state);
    engineDialog.value?.close();
    engineDialogSide.value = null;
  } finally { busy.value = false; }
}

async function switchBackToWaiting() {
  if (!session.value || busy.value) return;
  error.value = '';
  busy.value = true;
  try {
    const ack = await emitAck<{ state: ChineseState }>('chinese:engine-remove', {
      reconnectToken: session.value.reconnectToken,
    });
    if (!ack.ok) {
      error.value = ack.error;
      if (ack.state) acceptState(ack.state);
      return;
    }
    acceptState(ack.data.state);
    engineDialog.value?.close();
    engineDialogSide.value = null;
  } finally { busy.value = false; }
}

async function retryEngine() {
  if (!session.value || busy.value) return;
  error.value = '';
  busy.value = true;
  try {
    const ack = await emitAck<{ state: ChineseState }>('chinese:engine-retry', {
      reconnectToken: session.value.reconnectToken,
    });
    if (!ack.ok) {
      error.value = ack.error;
      if (ack.state) acceptState(ack.state);
    } else acceptState(ack.data.state);
  } finally { busy.value = false; }
}

function confirmGuestSeat() {
  if (!pendingSide.value) return;
  gameAudio.primeEffects(chineseAudioSettings.value);
  if (!guestName.value.trim()) {
    error.value = '请输入昵称。';
    return;
  }
  void joinSeat(pendingSide.value, guestName.value.trim());
}

async function joinSeat(side: ChineseSide, nickname: string) {
  if (busy.value || !canSeat(side)) return;
  error.value = ''; notice.value = '';
  if (!await ensureConnected()) {
    error.value = '暂时无法连接服务器，请稍后重试。';
    return;
  }
  busy.value = true;
  try {
    const ack = await emitAck<ChineseReceipt>('chinese:join', {
      nickname, side,
    });
    if (!ack.ok) error.value = ack.error;
    else if (!saveSession(ack.data)) error.value = '服务器返回的席位信息不完整。';
    else {
      seatDialog.value?.close();
      pendingSide.value = null;
    }
  } finally { busy.value = false; }
}

async function setReady(ready: boolean) {
  if (!session.value || busy.value) return;
  gameAudio.primeEffects(chineseAudioSettings.value);
  busy.value = true;
  try {
    const ack = await emitAck<{ state: ChineseState }>('chinese:ready', {
      reconnectToken: session.value.reconnectToken, ready,
    });
    if (!ack.ok) error.value = ack.error;
    else acceptState(ack.data.state);
  } finally { busy.value = false; }
}

async function move(pieceId: string, to: ChinesePoint) {
  if (!session.value || busy.value || game.value.status !== 'playing') return;
  const intent: ChineseMoveIntent = {
    requestId: `chinese-${crypto.getRandomValues(new Uint32Array(4)).join('-')}`,
    version: state.value?.version ?? 0,
    pieceId,
    to,
  };
  busy.value = true;
  try {
    const ack = await emitAck<{ state: ChineseState }>('chinese:move', {
      reconnectToken: session.value.reconnectToken, intent,
    });
    if (!ack.ok) {
      error.value = ack.error;
      if (ack.state) acceptState(ack.state);
    } else {
      error.value = '';
      acceptState(ack.data.state);
      selectedId.value = null;
    }
  } finally { busy.value = false; }
}

function clickPoint(point: ChinesePoint) {
  if (roomState.value?.phase !== 'playing' || !isMyTurn.value) return;
  gameAudio.primeEffects(chineseAudioSettings.value);
  const piece = targetAt(point);
  if (piece?.side === mySide.value) {
    selectedId.value = selectedId.value === piece.id ? null : piece.id;
    return;
  }
  if (!selected.value) return;
  if (moves.value.some(item => item.x === point.x && item.y === point.y))
    void move(selected.value.id, point);
  else error.value = '这个位置不符合当前棋子的走法，或会让本方将帅被将军。';
}

async function resign() {
  if (!session.value || busy.value) return;
  resignDialog.value?.close();
  busy.value = true;
  try {
    const ack = await emitAck<{ state: ChineseState }>('chinese:resign', {
      reconnectToken: session.value.reconnectToken,
    });
    if (!ack.ok) error.value = ack.error;
    else acceptState(ack.data.state);
  } finally { busy.value = false; }
}

async function rematch() {
  if (!session.value || busy.value) return;
  busy.value = true;
  try {
    const ack = await emitAck<{ state: ChineseState }>('chinese:rematch', {
      reconnectToken: session.value.reconnectToken,
    });
    if (!ack.ok) error.value = ack.error;
    else acceptState(ack.data.state);
  } finally { busy.value = false; }
}

function openSpectator() {
  if (!canWatchTable.value) return;
  watching.value = true;
  selectedId.value = null;
}

async function returnToTable(): Promise<void> {
  if (!session.value) await emitAck('chinese:unwatch', {});
  watching.value = false;
  menuOpen.value = false;
}

function showBoardNotice(message: string) {
  boardNotice.value = message;
  if (boardNoticeTimer) clearTimeout(boardNoticeTimer);
  boardNoticeTimer = setTimeout(() => {
    boardNotice.value = '';
    boardNoticeTimer = null;
  }, 2600);
}

async function requestDraw() {
  if (!session.value || busy.value) return;
  menuOpen.value = false;
  busy.value = true;
  try {
    const engineGame = !!engineSide.value;
    const ack = await emitAck<{ state: ChineseState }>(
      engineGame ? 'chinese:engine-draw-offer' : 'chinese:draw-offer',
      { reconnectToken: session.value.reconnectToken },
    );
    if (!ack.ok) {
      if (engineGame) showBoardNotice(ack.error);
      else error.value = ack.error;
    } else {
      acceptState(ack.data.state);
      if (!engineGame) notice.value = '已提出和棋申请。';
    }
  } finally { busy.value = false; }
}

async function respondDraw(accept: boolean) {
  if (!session.value || busy.value) return;
  busy.value = true;
  try {
    const ack = await emitAck<{ state: ChineseState }>('chinese:draw-respond', {
      reconnectToken: session.value.reconnectToken, accept,
    });
    if (!ack.ok) error.value = ack.error;
    else acceptState(ack.data.state);
  } finally { busy.value = false; }
}

async function leaveRoom(): Promise<void> {
  leaveDialog.value?.close();
  const saved = session.value;
  if (!saved) return;
  busy.value = true;
  try {
    if (connection.value === 'online') await emitAck('chinese:leave', { reconnectToken: saved.reconnectToken }, 3500);
  } finally {
    busy.value = false;
    clearSession();
    watching.value = false;
    menuOpen.value = false;
    const watched = await emitAck<ChineseState>('chinese:watch', {});
    if (watched.ok) inspected.value = watched.data;
  }
}

async function leaveForNavigation(): Promise<void> {
  const saved = session.value;
  if (!saved) return;
  if (connection.value === 'online') await emitAck('chinese:leave', { reconnectToken: saved.reconnectToken }, 3500);
  clearSession();
}

function requestLeave() {
  if (roomState.value?.phase === 'playing') leaveDialog.value?.showModal();
  else void leaveRoom();
}

async function copyInvite() {
  const link = appRouteUrl(location.href, 'chinese');
  inviteText.value = link;
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
    await navigator.clipboard.writeText(link);
    inviteVisible.value = true;
    notice.value = '邀请链接已复制。';
  } catch {
    inviteVisible.value = true;
    notice.value = '';
  }
}

function selectInvite(event: FocusEvent) {
  (event.target as HTMLTextAreaElement).select();
}

watch(() => roomState.value?.game, current => {
  if (!current) return;
  const kind = moveSoundTracker.observe(
    current,
    `chinese:${roomState.value?.round ?? 0}`,
    connection.value === 'online',
  );
  if (kind) gameAudio.playEffect(kind, chineseAudioSettings.value);
});
watch(mySide, side => { if (side) flipped.value = side === 'black'; });
watch([() => props.accountName, () => props.accountAvatar], ([name], [previousName, previousAvatar]) => {
  if (name || props.accountAvatar !== previousAvatar) {
    guestName.value = '';
    if (name !== previousName || props.accountAvatar !== previousAvatar) {
      socket?.disconnect();
      socket?.connect();
    }
  }
});

onMounted(() => {
  openSocket();
  tablePollTimer = setInterval(() => {
    if (showTableView.value || watching.value) void loadTableStates();
  }, 2500);
});
onBeforeUnmount(() => {
  if (boardNoticeTimer) clearTimeout(boardNoticeTimer);
  if (tablePollTimer) clearInterval(tablePollTimer);
  socket?.removeAllListeners();
  socket?.disconnect();
  socket = null;
  gameAudio.dispose();
});

defineExpose({ leaveForNavigation, openSeat });
</script>

<template>
  <main class="chinese-page" :data-connection="connection">
    <div class="chinese-page-nav"><button class="plain-button" type="button" @click="emit('other')">← 其他玩法</button><span v-if="myPlayer" class="chinese-side-chip" :class="myPlayer.side">{{ sideLabel(myPlayer.side) }}</span></div>
    <header class="chinese-heading"><div><h1>中国象棋</h1></div></header>
    <p v-if="connection !== 'online'" class="connection-note" :class="{ error: !!error }">{{ error || '正在连接棋桌…' }}</p>
    <p v-else-if="error" class="connection-note error" role="alert">{{ error }}</p>
    <p v-else-if="notice" class="connection-note" role="status">{{ notice }}</p>

    <div v-if="showTableView && !showExhibition" class="chinese-tables-grid">
      <ChineseTableRow v-for="(snapshot, index) in tableStates" :key="index"
        :number="index + 1" :phase="snapshot?.phase ?? 'lobby'" :players="snapshot?.players ?? []"
        :busy="busy || !snapshot"
        @seat="side => chooseTableSeat(tableNumber(index), side)"
        @watch="chooseTableWatch(tableNumber(index))" />
      <button class="software-battle-entry" type="button" @click="showExhibition = true">
        <span class="software-battle-seal" aria-hidden="true">AI</span>
        <span class="software-battle-copy"><strong>软件大战 · 观战</strong></span>
      </button>
    </div>

    <ChineseExhibitionPanel v-else-if="showExhibition" @close="showExhibition = false" />

    <template v-else>
    <button type="button" class="chinese-table-seat opponent-seat" :class="[topSide, { ready: sidePlayer(topSide)?.ready, active: roomState?.phase === 'playing' && game.turn === topSide, engine: engineOn(topSide), manageable: canManageSeat(topSide) }]"
      :disabled="!canManageSeat(topSide)" :aria-label="`${sideLabel(topSide)}席位：${seatName(topSide)}`" @click="openOpponentSeat(topSide)">
      <span class="chinese-seat-avatar" :class="{ placeholder: !sidePlayer(topSide) && !engineOn(topSide), engine: engineOn(topSide) }">
        <img v-if="avatarFor(topSide)" :src="avatarFor(topSide)!" alt="">
        <template v-else-if="engineOn(topSide)">鱼</template>
        <template v-else>?</template>
      </span>
      <span class="chinese-seat-copy"><strong>{{ seatName(topSide) }}</strong><small>{{ seatSubtitle(topSide) }}</small></span>
      <em>{{ playerState(topSide) }}</em>
    </button>

    <section class="chinese-game-layout">
      <div class="chinese-board-column">
        <div class="game-board-menu-row">
          <button v-if="!session" class="tool-button board-back-to-table" type="button" @click="returnToTable">← 返回棋桌</button>
          <div v-else class="game-action-menu">
            <button class="game-action-menu-toggle" type="button" :aria-expanded="menuOpen" aria-label="打开对局菜单" @click="menuOpen = !menuOpen">‹</button>
            <div v-if="menuOpen" class="game-action-menu-list">
              <button type="button" :disabled="roomState?.phase !== 'playing'" @click="requestDraw">提和</button>
              <button type="button" :disabled="roomState?.phase !== 'playing'" @click="menuOpen = false; resignDialog?.showModal()">认输</button>
              <button type="button" :disabled="busy" @click="menuOpen = false; requestLeave()">离开</button>
            </div>
          </div>
          <span v-if="session" class="game-board-role">{{ sideLabel(mySide!) }}方</span>
        </div>
        <div class="chinese-board-heading"><h2>{{ boardTitle }}</h2><span>{{ roomState?.phase === 'lobby' ? '等待开局' : `第 ${game.history.length} 手` }}</span></div>
        <div class="board-frame chinese-board-frame">
          <svg class="board-svg chinese-board-svg" :class="{ playable: roomState?.phase === 'playing' && isMyTurn }" viewBox="0 0 540 595" role="group" :aria-label="`中国象棋棋盘，${flipped ? '黑方' : '红方'}视角`">
              <defs><linearGradient id="chinese-wood" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#efdab4"/><stop offset="1" stop-color="#e5c897"/></linearGradient><marker id="chinese-trail-tip" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#a77b36"/></marker></defs>
              <rect x="8" y="8" width="524" height="579" rx="8" fill="url(#chinese-wood)"/><rect x="37" y="37" width="466" height="521" fill="none" stroke="#674d2f" stroke-width="1.4"/>
              <g class="grid-lines"><line v-for="n in 10" :key="`h${n}`" :x1="px(0)" :x2="px(8)" :y1="py(n-1)" :y2="py(n-1)"/><template v-for="n in 9" :key="`v${n}`"><line :x1="px(n-1)" :x2="px(n-1)" :y1="py(0)" :y2="py(4)"/><line :x1="px(n-1)" :x2="px(n-1)" :y1="py(5)" :y2="py(9)"/></template><line :x1="px(0)" :x2="px(0)" :y1="py(4)" :y2="py(5)"/><line :x1="px(8)" :x2="px(8)" :y1="py(4)" :y2="py(5)"/><path :d="`M${px(3)} ${py(0)} L${px(5)} ${py(2)} M${px(5)} ${py(0)} L${px(3)} ${py(2)} M${px(3)} ${py(7)} L${px(5)} ${py(9)} M${px(5)} ${py(7)} L${px(3)} ${py(9)}`"/></g>
              <g class="coordinates"><text v-for="n in 9" :key="n" :x="px(n-1)" y="25">{{ flipped ? 10 - n : n }}</text><text v-for="n in 10" :key="`row${n}`" x="24" :y="py(n-1)+4">{{ flipped ? 11 - n : n }}</text></g>
              <text class="river" x="175" y="305">{{ flipped ? '汉 界' : '楚 河' }}</text><text class="river" x="365" y="305">{{ flipped ? '楚 河' : '汉 界' }}</text>
              <g v-if="latest" class="last-trail" aria-hidden="true"><line :x1="viewX(latest.from.x)" :y1="viewY(latest.from.y)" :x2="viewX(latest.to.x)" :y2="viewY(latest.to.y)" marker-end="url(#chinese-trail-tip)"/><rect :x="viewX(latest.from.x)-18" :y="viewY(latest.from.y)-18" width="36" height="36" rx="4"/><circle :cx="viewX(latest.to.x)" :cy="viewY(latest.to.y)" r="26"/></g>
              <g v-for="point in moves" :key="`${point.x},${point.y}`" class="chinese-target" role="button" tabindex="0" :aria-label="`${targetAt(point) ? '吃子到' : '走到'}第${point.x+1}路第${point.y+1}线`" @click.stop="clickPoint(point)" @keydown.enter.prevent.stop="clickPoint(point)" @keydown.space.prevent.stop="clickPoint(point)"><circle :cx="viewX(point.x)" :cy="viewY(point.y)" r="23" fill="transparent"/><circle :cx="viewX(point.x)" :cy="viewY(point.y)" :r="targetAt(point) ? 27 : 6" :class="targetAt(point) ? 'capture-ring' : 'move-dot'"/></g>
              <g v-for="piece in game.pieces" :key="piece.id" class="chinese-piece" :class="[piece.side, { selected: selectedId === piece.id }]" :style="{transform: `translate(${viewX(piece.x)}px, ${viewY(piece.y)}px)`}" role="button" tabindex="0" :aria-disabled="roomState?.phase !== 'playing' || !isMyTurn" :aria-label="pieceLabel(piece)" @click.stop="clickPoint(piece)" @keydown.enter.prevent.stop="clickPoint(piece)"><circle class="chinese-selection-ring" r="27"/><circle class="chinese-piece-shadow" cy="2.5" r="23"/><circle class="chinese-piece-face" r="23"/><circle class="chinese-piece-rim" r="19.5"/><text :class="{general: piece.kind === 'king'}" y="1">{{ chinesePieceName(piece) }}</text></g>
          </svg>
          <div v-if="session && roomState?.phase === 'lobby'" class="game-board-waiting-card">
            <span class="eyebrow">棋桌准备</span>
            <h3>{{ occupiedCount < 2 ? '等待棋友' : '双方已入座' }}</h3>
            <p v-if="engineSide">{{ myPlayer?.ready ? `已准备，点击开始后由真人先手或等待${engineDisplayName}。` : `${engineDisplayName}已入座，点击开始即可对局。` }}</p>
            <p v-else>{{ myPlayer?.ready ? '已准备，等待对手。' : '准备后即可等待开局。' }}</p>
            <div class="game-waiting-actions">
              <button class="primary-button" type="button" :disabled="busy || connection !== 'online'" @click="setReady(!myPlayer?.ready)">{{ myPlayer?.ready ? '取消开始' : '开始' }}</button>
              <button v-if="!engineSide" class="tool-button" type="button" @click="copyInvite">邀请好友</button>
            </div>
          </div>
          <div v-if="boardNotice" class="board-center-notice" role="status" aria-live="polite">{{ boardNotice }}</div>
          <div v-if="roomState?.phase === 'finished'" class="board-result-overlay">
            <div class="board-result-card">
              <span class="eyebrow">对局结束</span>
              <strong>{{ resultTitle }}</strong>
              <small>{{ resultText }}</small>
              <button v-if="session" class="primary-button" type="button" :disabled="busy || connection !== 'online'" @click="rematch">再来一局</button>
            </div>
          </div>
        </div>
        <div v-if="engineError" class="engine-error-bar" role="status">
          <span>{{ engineError }}</span>
          <button class="tool-button" type="button" :disabled="busy || connection !== 'online'" @click="retryEngine">重试{{ engineDisplayName }}</button>
        </div>
        <div v-if="drawOfferBy && roomState?.phase === 'playing'" class="draw-offer-bar">
          <span>{{ drawOfferBy === mySide ? '已提和，等待对手回应。' : `${sideLabel(drawOfferBy)}提出和棋。` }}</span>
          <div v-if="canRespondDraw">
            <button type="button" :disabled="busy" @click="respondDraw(true)">同意</button>
            <button type="button" :disabled="busy" @click="respondDraw(false)">拒绝</button>
          </div>
        </div>
        <button type="button" class="chinese-table-seat self-seat" :class="[bottomSide, { ready: sidePlayer(bottomSide)?.ready, active: roomState?.phase === 'playing' && game.turn === bottomSide, self: mySide === bottomSide, engine: engineOn(bottomSide), manageable: canManageSeat(bottomSide) }]"
          :disabled="!canManageSeat(bottomSide)" :aria-label="`${sideLabel(bottomSide)}席位：${seatName(bottomSide)}`" @click="openOpponentSeat(bottomSide)">
          <span class="chinese-seat-avatar" :class="{ placeholder: !sidePlayer(bottomSide) && !engineOn(bottomSide), engine: engineOn(bottomSide) }">
            <img v-if="avatarFor(bottomSide)" :src="avatarFor(bottomSide)!" alt="">
            <template v-else-if="engineOn(bottomSide)">鱼</template>
            <template v-else>?</template>
          </span>
          <span class="chinese-seat-copy"><strong>{{ seatName(bottomSide) }}</strong><small>{{ seatSubtitle(bottomSide) }}</small></span>
          <em>{{ playerState(bottomSide) }}</em>
        </button>
        <div class="board-tools chinese-table-actions">
          <button class="tool-button" type="button" @click="flipped = !flipped">翻转棋盘</button>
        </div>
        <textarea v-if="inviteVisible" class="chinese-invite-text" :value="inviteText" readonly rows="2" aria-label="中国象棋邀请链接" @focus="selectInvite"></textarea>
      </div>
      <aside class="chinese-history chinese-table-aside">
        <div class="chinese-history-heading"><strong>行棋记录</strong><span>{{ game.history.length }} 手</span></div>
        <div v-if="latest" class="last-move-card"><span class="eyebrow">上一步</span><h3 :class="latest.side">{{ chineseSideName(latest.side) }} · {{ chinesePieceName(latest) }}</h3><p>{{ coordinate(latest.from) }} → {{ coordinate(latest.to) }}</p><small>{{ latest.captured ? `吃掉${chineseSideName(latest.captured.side)}${chinesePieceName(latest.captured)}` : '已标记起点和落点' }}</small></div>
        <ol v-if="history.length" class="move-list"><li v-for="record in history" :key="record.number"><span class="record-number">{{ String(record.number).padStart(2, '0') }}</span><div><strong :class="record.side">{{ chineseSideName(record.side) }}</strong><p>{{ chinesePieceName(record) }} {{ coordinate(record.from) }} → {{ coordinate(record.to) }}</p><small v-if="record.captured">吃掉{{ chineseSideName(record.captured.side) }}{{ chinesePieceName(record.captured) }}</small></div></li></ol>
        <div v-else class="empty-history"><span aria-hidden="true">弈</span><p>{{ roomState?.phase === 'lobby' ? '开局后显示正式棋谱。' : '暂无行棋记录。' }}</p></div>
        <details class="chinese-live-rules"><summary>玩法说明</summary><p>经典中国象棋规则；不能送将，将死或困毙判负。点击空对手席可选择{{ engineDisplayName }}，开局后不可切换。人机对局双方各下满 40 回合（共 80 手）且软件优势小于 150 分时，可以提和。</p></details>
      </aside>
    </section>
    </template>
    <dialog ref="seatDialog" class="chinese-seat-dialog" @cancel.prevent="seatDialog?.close()">
      <form @submit.prevent="confirmGuestSeat">
        <div class="dialog-heading"><h2>入座 {{ pendingSide ? sideLabel(pendingSide) : '' }}</h2><button class="dialog-close" type="button" aria-label="关闭" @click="seatDialog?.close()">×</button></div>
        <label>昵称：<input v-model="guestName" maxlength="16" autocomplete="nickname" aria-label="座位昵称"></label>
        <p v-if="error" class="connection-note error" role="alert">{{ error }}</p>
        <div class="dialog-actions"><button class="tool-button" type="button" @click="seatDialog?.close()">取消</button><button class="primary-button" type="submit" :disabled="busy || connection !== 'online'">入座</button></div>
      </form>
    </dialog>
    <dialog ref="engineDialog" class="chinese-seat-dialog engine-seat-dialog" @cancel.prevent="engineDialog?.close()">
      <div class="dialog-heading">
        <h2>{{ engineDialogSide && engineOn(engineDialogSide) ? '管理席位' : '选择对手' }}</h2>
        <button class="dialog-close" type="button" aria-label="关闭" @click="engineDialog?.close()">×</button>
      </div>
      <div v-if="engineDialogSide && engineOn(engineDialogSide)" class="engine-current">
        <span class="engine-fish-mark" aria-hidden="true"><img :src="engineAvatar" alt=""></span>
        <div><strong>{{ engineDisplayName }}</strong><small>{{ sideLabel(engineDialogSide) }}</small></div>
      </div>
      <template v-else>
      <button type="button" class="engine-choice grandmaster" data-tier="grandmaster" :disabled="busy || connection !== 'online' || !!(engineDialogSide && sidePlayer(engineDialogSide))"
        @click="selectEngineOpponent('grandmaster')">
        <span class="engine-fish-mark" aria-hidden="true"><img :src="ENGINE_GRANDMASTER_AVATAR" alt=""></span>
        <span><strong>{{ ENGINE_GRANDMASTER_NAME }}</strong></span>
        <em>{{ engineDialogSide && sidePlayer(engineDialogSide) ? '席位已被真人占用' : '选择' }}</em>
      </button>
      <button type="button" class="engine-choice" data-tier="master" :disabled="busy || connection !== 'online' || !!(engineDialogSide && sidePlayer(engineDialogSide))"
        @click="selectEngineOpponent('master')">
        <span class="engine-fish-mark" aria-hidden="true"><img :src="ENGINE_MASTER_AVATAR" alt=""></span>
        <span><strong>{{ ENGINE_MASTER_NAME }}</strong></span>
        <em>{{ engineDialogSide && sidePlayer(engineDialogSide) ? '席位已被真人占用' : '选择' }}</em>
      </button>
      <button type="button" class="engine-choice training" data-tier="training" :disabled="busy || connection !== 'online' || !!(engineDialogSide && sidePlayer(engineDialogSide))"
        @click="selectEngineOpponent('training')">
        <span class="engine-fish-mark" aria-hidden="true"><img :src="ENGINE_TRAINING_AVATAR" alt=""></span>
        <span><strong>{{ ENGINE_TRAINING_NAME }}</strong></span>
        <em>{{ engineDialogSide && sidePlayer(engineDialogSide) ? '席位已被真人占用' : '选择' }}</em>
      </button>
      <button type="button" class="engine-choice beginner" data-tier="beginner" :disabled="busy || connection !== 'online' || !!(engineDialogSide && sidePlayer(engineDialogSide))"
        @click="selectEngineOpponent('beginner')">
        <span class="engine-fish-mark" aria-hidden="true"><img :src="ENGINE_BEGINNER_AVATAR" alt=""></span>
        <span><strong>{{ ENGINE_BEGINNER_NAME }}</strong></span>
        <em>{{ engineDialogSide && sidePlayer(engineDialogSide) ? '席位已被真人占用' : '选择' }}</em>
      </button>
      <button type="button" class="engine-choice novice" data-tier="novice" :disabled="busy || connection !== 'online' || !!(engineDialogSide && sidePlayer(engineDialogSide))"
        @click="selectEngineOpponent('novice')">
        <span class="engine-fish-mark" aria-hidden="true"><img :src="ENGINE_NOVICE_AVATAR" alt=""></span>
        <span><strong>{{ ENGINE_NOVICE_NAME }}</strong></span>
        <em>{{ engineDialogSide && sidePlayer(engineDialogSide) ? '席位已被真人占用' : '选择' }}</em>
      </button>
      </template>
      <p v-if="error" class="connection-note error" role="alert">{{ error }}</p>
      <div class="dialog-actions">
        <button v-if="engineDialogSide && engineOn(engineDialogSide)" class="tool-button" type="button" :disabled="busy || connection !== 'online'"
          @click="switchBackToWaiting">切回等待棋友</button>
        <button class="tool-button" type="button" @click="engineDialog?.close()">取消</button>
      </div>
    </dialog>
    <dialog ref="resignDialog" class="reset-dialog"><h2>确认认输？</h2><p>本局立即判负，仍可留在房间查看结果。</p><div class="dialog-actions"><button class="tool-button" type="button" @click="resignDialog?.close()">继续对局</button><button class="primary-button" type="button" @click="resign">确认认输</button></div></dialog>
    <dialog ref="leaveDialog" class="reset-dialog"><h2>退出中国象棋？</h2><p>对局进行中离开会按认输结算，席位立即释放。</p><div class="dialog-actions"><button class="tool-button" type="button" @click="leaveDialog?.close()">继续对局</button><button class="primary-button" type="button" @click="leaveRoom">确认退出</button></div></dialog>
  </main>
</template>

<style scoped>
.engine-seat-dialog .engine-choice + .engine-choice{margin-top:9px}
.chinese-page{width:min(1180px,100%);margin:0 auto;padding:24px 0 54px;--chinese-red:#a64b3c;--chinese-black:#343e48;--chinese-line:#d8c7aa}.chinese-page-nav{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:22px;padding-bottom:13px;border-bottom:1px solid #ded2c1}.chinese-page-nav .plain-button{font-size:15px;font-weight:600;color:#5b4d3e}.chinese-side-chip{padding:4px 10px;border:1px solid #d7c6ab;border-radius:999px;background:#fffaf0;color:#745e3f;font-size:10px;font-weight:700}.chinese-side-chip.red{color:var(--chinese-red);border-color:#d5a79e}.chinese-side-chip.black{color:var(--chinese-black);border-color:#afb5bb}.chinese-heading{display:flex;align-items:flex-end;justify-content:space-between;gap:24px;margin-bottom:24px}.chinese-heading h1{margin:5px 0 0;font:700 42px/1.15 "Songti SC","SimSun",serif;letter-spacing:4px;color:#3c332a}.chinese-heading p{max-width:430px;margin:0 0 5px;color:#7e6e5b;font-size:12px;line-height:1.8;text-align:right}.chinese-entry-card,.chinese-waiting{padding:28px;border:1px solid var(--chinese-line);border-radius:18px;background:linear-gradient(150deg,#fffef9,#fbf5e9);box-shadow:0 18px 44px #59432310}.chinese-seat-picker{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.chinese-seat-option{--side:#a64b3c;--soft:#faeee9;display:grid;grid-template-columns:48px minmax(0,1fr) auto;align-items:center;gap:11px;min-height:84px;padding:12px 14px;border:1px solid #d6c6b0;border-radius:12px;background:#fffdf8;color:#4f4438;text-align:left;transition:border-color .16s ease,background .16s ease,transform .16s ease,box-shadow .16s ease}.chinese-seat-option.black{--side:#343e48;--soft:#f0f2f3}.chinese-seat-option:hover:not(:disabled):not(.selected){border-color:var(--side);background:var(--soft);transform:translateY(-1px)}.chinese-seat-option.selected{border-color:var(--side);background:var(--soft);box-shadow:inset 0 0 0 1px var(--side)}.chinese-seat-option.occupied,.chinese-seat-option:disabled{opacity:.58;cursor:not-allowed}.chinese-seat-option:focus-visible,.chinese-entry-field input:focus-visible,.chinese-enter-button:focus-visible,.chinese-waiting-actions button:focus-visible{outline:2px solid #8c6d37;outline-offset:2px}.chinese-piece-preview,.chinese-player-seal{display:grid;place-items:center;width:44px;height:44px;border:1px solid var(--side,#a64b3c);border-radius:50%;background:#fffdf8;color:var(--side,#a64b3c);font:700 24px/1 "STKaiti","KaiTi",serif;box-shadow:inset 0 0 0 3px #fff8e8}.chinese-seat-option.selected .chinese-piece-preview{background:var(--side);color:#fff8e9;box-shadow:inset 0 0 0 2px #fff4df4d}.chinese-seat-option>span:nth-child(2){display:grid;gap:3px;min-width:0}.chinese-seat-option strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:700 18px/1.25 "Songti SC","SimSun",serif}.chinese-seat-option small{color:#8b7b67;font-size:10px}.chinese-seat-option em{padding:3px 7px;border-radius:999px;background:#eee6da;color:#7c6c59;font-size:9px;font-style:normal;white-space:nowrap}.chinese-entry-field{display:grid;gap:7px;margin-top:18px;color:#615344;font-size:13px;font-weight:600}.chinese-entry-field input{height:46px;border:1px solid #d8cab5;border-radius:9px;background:#fffefb;padding:0 13px;color:#3f352b;font:500 15px/1 inherit;outline:none}.chinese-entry-field input:focus{border-color:#a78147;box-shadow:0 0 0 3px #a7814718}.chinese-account-name{margin-top:18px;padding:11px 13px;border:1px solid #e0d4c1;border-radius:9px;background:#f7f1e7;color:#776856;font-size:12px}.chinese-account-name strong{margin-left:5px;color:#4b3d2f}.chinese-enter-button{width:100%;height:48px;margin-top:18px;font-size:14px;font-weight:700;letter-spacing:.08em}.chinese-rules{margin-top:20px;padding-top:15px;border-top:1px solid #e1d6c5;color:#776857;font-size:12px;line-height:1.8}.chinese-rules summary,.chinese-live-rules summary{cursor:pointer;font-weight:600;color:#715b3c}.chinese-rules ul{margin:10px 0 0;padding-left:20px}.chinese-waiting-heading{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:20px}.chinese-waiting-heading h2{margin:4px 0 0;font:700 26px/1.2 "Songti SC","SimSun",serif}.chinese-waiting-actions{display:grid;grid-template-columns:minmax(150px,240px) auto;justify-content:end;gap:10px;margin-top:20px}.chinese-waiting-actions button{min-height:44px}.chinese-waiting textarea{width:100%;margin-top:16px;padding:10px 12px;border:1px solid #d8cab5;border-radius:8px;background:#fffefb;color:#5a4c3d;font:500 12px/1.6 ui-monospace,Consolas,monospace;resize:none}.chinese-match-top{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-bottom:16px}.chinese-player-card{--side:#a64b3c;display:flex;align-items:center;gap:12px;min-width:0;padding:12px 14px;border:1px solid #ddd0bd;border-radius:11px;background:#fffdf8}.chinese-player-card.black{--side:#343e48}.chinese-player-card.active{border-color:var(--side);box-shadow:inset 3px 0 var(--side),0 7px 18px #5943230d}.chinese-player-seal{--side:inherit;flex:none;width:42px;height:42px;font-size:21px}.chinese-player-card.red .chinese-player-seal{color:var(--chinese-red);border-color:var(--chinese-red)}.chinese-player-card.black .chinese-player-seal{color:var(--chinese-black);border-color:var(--chinese-black)}.chinese-player-card>div{display:grid;gap:3px;min-width:0}.chinese-player-card strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:700 19px/1.2 "Songti SC","SimSun",serif}.chinese-player-card small{margin-left:auto;color:#8a7b68;font-size:10px}.chinese-player-card em{padding:3px 7px;border-radius:999px;background:#f0e7da;color:#765f3e;font-size:9px;font-style:normal;white-space:nowrap}.chinese-game-layout{display:grid;grid-template-columns:minmax(0,1fr) 250px;align-items:start;gap:20px}.chinese-board-column,.chinese-history{min-width:0}.chinese-board-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px}.chinese-board-heading h2{margin:0;font-size:21px;color:#3f352b}.chinese-board-heading span{padding:5px 10px;border:1px solid #d8cab5;border-radius:999px;background:#fffdf8;color:#847461;font-size:10px}.chinese-board-frame{max-width:680px;margin:0 auto}.chinese-piece{cursor:pointer;transition:transform .18s ease;outline-offset:1px}.chinese-piece-shadow{fill:#603f3270}.chinese-piece-face{stroke-width:1.6;filter:drop-shadow(0 2px 2px #0002)}.chinese-piece.red .chinese-piece-face{fill:#b6503e;stroke:#83392e}.chinese-piece.black .chinese-piece-face{fill:#343e48;stroke:#202b36}.chinese-piece-rim{fill:none;stroke:#fff3d9;stroke-width:.8;opacity:.52}.chinese-piece text{text-anchor:middle;dominant-baseline:central;fill:#fff6e3;font:27px "STKaiti","KaiTi","Songti SC",serif;pointer-events:none}.chinese-piece text.general{font-size:18px;font-weight:600}.chinese-selection-ring{fill:none;stroke:#fffaf0;stroke-width:3;opacity:0}.chinese-piece.selected .chinese-selection-ring{opacity:1;filter:drop-shadow(0 0 2px #805c28)}.chinese-target{cursor:pointer}.chinese-history{padding:16px;border:1px solid #ddd0bd;border-radius:12px;background:#fffdf8}.chinese-history-heading{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:13px;color:#645647;font-size:12px}.chinese-history-heading span{color:#94846f;font-size:10px}.chinese-history .last-move-card{padding:14px}.chinese-history h3.red,.chinese-history strong.red{color:var(--chinese-red)}.chinese-history h3.black,.chinese-history strong.black{color:var(--chinese-black)}.chinese-history .move-list{margin-top:13px;max-height:420px;overflow:auto}.chinese-history .empty-history{display:block;padding:24px 8px;text-align:center;border:0}.chinese-live-rules{margin-top:16px;padding-top:13px;border-top:1px solid #e4d9ca;color:#7e705f;font-size:11px;line-height:1.7}.chinese-live-rules p{margin:8px 0 0}.chinese-page .result-banner{margin-top:12px}@media(max-width:860px){.chinese-game-layout{grid-template-columns:1fr}.chinese-history{margin-top:4px}.chinese-history .move-list{max-height:260px}}@media(max-width:640px){.chinese-page{padding-top:16px}.chinese-heading{display:block;margin-bottom:17px}.chinese-heading h1{font-size:34px;letter-spacing:3px}.chinese-heading p{margin-top:8px;text-align:left;font-size:11px}.chinese-entry-card,.chinese-waiting{padding:17px;border-radius:14px}.chinese-seat-picker{grid-template-columns:1fr}.chinese-seat-option{min-height:70px}.chinese-seat-option strong{font-size:16px}.chinese-waiting-heading{align-items:flex-start}.chinese-waiting-heading h2{font-size:22px}.chinese-waiting-actions{grid-template-columns:1fr 1fr}.chinese-waiting-actions button{width:100%}.chinese-match-top{gap:7px}.chinese-player-card{padding:9px 10px;gap:8px}.chinese-player-seal{width:35px;height:35px;font-size:18px}.chinese-player-card strong{font-size:14px}.chinese-player-card small{display:none}.chinese-player-card em{padding:2px 5px;font-size:8px}.chinese-board-heading h2{font-size:18px}.chinese-history{padding:13px}.board-tools{flex-wrap:wrap}.board-tools button{flex:1 1 auto}}
.chinese-table-heading{margin-bottom:16px}.chinese-table-heading h1{font-size:36px}.chinese-game-layout{gap:18px}.chinese-board-column{display:grid;gap:10px}.chinese-board-column>.chinese-board-frame{max-width:660px}.chinese-table-seat{--seat-color:#a64b3c;display:flex;align-items:center;gap:12px;width:min(660px,100%);min-height:66px;margin:0 auto;padding:9px 13px;border:1px solid #d6c7b3;border-radius:12px;background:linear-gradient(145deg,#fffdf8,#f8f2e8);color:#4d4236;text-align:left;transition:border-color .16s ease,box-shadow .16s ease,transform .16s ease}.chinese-table-seat.black{--seat-color:#343e48}.chinese-table-seat.opponent-seat{margin-bottom:12px}.chinese-table-seat.self-seat{margin-top:2px}.chinese-table-seat.active{border-color:var(--seat-color);box-shadow:inset 3px 0 var(--seat-color),0 7px 18px #59432310}.chinese-table-seat.empty{border-style:dashed;background:#f3eee5;cursor:pointer}.chinese-table-seat.empty:hover:not(:disabled){border-color:#aa8a5a;background:#faf4e8;transform:translateY(-1px)}.chinese-table-seat:disabled{cursor:default}.chinese-table-seat.self{border-color:color-mix(in srgb,var(--seat-color) 55%,#d6c7b3)}.chinese-seat-avatar{display:grid;place-items:center;width:44px;height:44px;flex:none;border:1px solid var(--seat-color);border-radius:50%;background:var(--seat-color);color:#fff8e8;font:700 23px/1 "STKaiti","KaiTi",serif;box-shadow:inset 0 0 0 3px #fff4df4d}.chinese-seat-avatar.placeholder{border-color:#c8bbab;background:#e7e1d7;color:#9c9080;box-shadow:none}.chinese-seat-copy{display:grid;gap:2px;min-width:0;flex:1}.chinese-seat-copy strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:700 18px/1.3 "Songti SC","SimSun",serif}.chinese-seat-copy small{color:#8c7d6a;font-size:10px}.chinese-table-seat>em{padding:3px 8px;border-radius:999px;background:#eee6da;color:#786a58;font-size:9px;font-style:normal;white-space:nowrap}.chinese-table-seat.ready>em{background:#e4efe4;color:#39704b}.chinese-board-heading>div{display:grid;gap:3px}.chinese-board-heading small{color:#9b6f44;font-size:10px}.chinese-invite-text{width:min(660px,100%);margin:0 auto;padding:9px 11px;border:1px solid #d8cab5;border-radius:8px;background:#fffefb;color:#625444;font:500 11px/1.55 ui-monospace,Consolas,monospace;resize:none}.chinese-status-card{display:grid;gap:5px;margin-bottom:15px;padding:12px 13px;border:1px solid #ddd0bd;border-radius:10px;background:linear-gradient(145deg,#fffdf8,#f7f0e4)}.chinese-status-card strong{font:700 17px/1.35 "Songti SC","SimSun",serif;color:#4a3e32}.chinese-status-card p{margin:0;color:#847561;font-size:10px;line-height:1.65}.chinese-inline-history{border:0;background:transparent;padding:0}.chinese-seat-dialog{width:min(380px,calc(100vw - 32px));padding:24px}.chinese-seat-dialog form{display:grid;gap:16px}.chinese-seat-dialog h2{font:700 24px "Songti SC","SimSun",serif}.chinese-seat-dialog label{display:grid;gap:7px;color:#615344;font-size:12px;font-weight:600}.chinese-seat-dialog input{height:46px;border:1px solid #d8cab5;border-radius:9px;background:#fffefb;padding:0 13px;color:#3f352b;font:500 15px/1 inherit;outline:none}.chinese-seat-dialog input:focus{border-color:#a78147;box-shadow:0 0 0 3px #a7814718}.chinese-seat-dialog .connection-note{margin:0!important}@media(max-width:860px){.chinese-game-layout{grid-template-columns:1fr}.chinese-table-aside{display:grid;gap:12px}.chinese-inline-history{display:block}}@media(max-width:640px){.chinese-table-heading h1{font-size:32px}.chinese-table-seat{min-height:60px;padding:8px 10px;gap:9px}.chinese-seat-avatar{width:38px;height:38px;font-size:20px}.chinese-seat-copy strong{font-size:15px}.chinese-table-seat>em{font-size:8px}.chinese-menu .chinese-table-actions{display:grid;grid-template-columns:1fr 1fr}.chinese-board-column>.chinese-board-frame{order:2}.chinese-board-column>.chinese-table-seat{margin-top:0}.chinese-board-heading h2{font-size:18px}.chinese-invite-text{font-size:10px}}
.chinese-board-column>.chinese-board-frame{order:0}
.chinese-page{min-width:0;overflow-x:clip}.chinese-heading{align-items:center;margin-bottom:18px}.chinese-heading p{max-width:520px}.chinese-table-seat{min-height:62px}.chinese-table-seat:disabled{opacity:1}.chinese-table-seat.empty .chinese-seat-copy strong{color:#8f8372;font-weight:600}.chinese-table-seat.ready>em{background:#e4efe4;color:#39704b}.chinese-table-seat.active .chinese-seat-avatar{box-shadow:inset 0 0 0 3px #fff4df66,0 0 0 4px color-mix(in srgb,var(--seat-color) 18%,transparent)}.chinese-table-seat:focus-visible,.chinese-table-actions button:focus-visible,.chinese-seat-dialog button:focus-visible{outline:3px solid #9c7f43;outline-offset:3px}.chinese-board-column{grid-template-columns:minmax(0,1fr)}.chinese-board-column>.chinese-board-frame{width:100%}.chinese-board-heading{width:min(660px,100%);margin:0 auto 12px;padding:0 2px}.chinese-board-heading h2{font:700 20px/1.25 "Songti SC","SimSun",serif}.chinese-board-svg:not(.playable) .chinese-piece{cursor:default}.chinese-table-actions{justify-content:center;flex-wrap:wrap;padding:2px 0 4px}.chinese-table-actions>button{min-height:42px}.chinese-table-actions .primary-button{min-width:130px;padding-inline:22px}.chinese-table-aside{position:sticky;top:16px}.chinese-live-rules{font-size:11px}.chinese-live-rules[open] p{margin-bottom:0}.chinese-seat-dialog::backdrop,.chinese-page .reset-dialog::backdrop{background:#372c204f;backdrop-filter:blur(2px)}.chinese-seat-dialog{border:1px solid #d6c5aa;border-radius:14px;background:#fffaf0;color:#493d31;box-shadow:0 24px 70px #3d2d1a33}.chinese-seat-dialog .dialog-heading h2{font:700 22px/1.25 "Songti SC","SimSun",serif}.chinese-seat-dialog label{font-size:14px}.chinese-seat-dialog input{font-size:16px}.chinese-seat-dialog .dialog-actions{display:grid;grid-template-columns:1fr 1fr;gap:9px}.chinese-seat-dialog .dialog-actions button{min-height:44px}
@media(max-width:860px){.chinese-table-aside{position:static}.chinese-history{margin-top:0}.chinese-heading p{max-width:390px}.chinese-table-seat,.chinese-board-column>.chinese-board-frame{max-width:680px}.chinese-table-actions{justify-content:flex-start}}
@media(max-width:640px){.chinese-page{padding:14px 0 38px}.chinese-page-nav{margin-bottom:14px}.chinese-heading p{display:none}.chinese-heading h1{font-size:31px}.chinese-board-heading{gap:8px}.chinese-board-heading h2{font-size:17px}.chinese-board-heading span{padding:4px 8px;font-size:9px}.chinese-table-seat{min-height:58px;padding:8px 10px}.chinese-table-seat>em{max-width:74px;overflow:hidden;text-overflow:ellipsis}.chinese-table-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}.chinese-table-actions>button{width:100%;min-height:44px;margin:0}.chinese-table-actions .primary-button{min-width:0}.chinese-history{padding:12px}.chinese-invite-text{margin-top:2px}.chinese-seat-dialog{padding:20px}.chinese-result-banner{margin-top:8px}}
.chinese-seat-avatar{border-radius:9px;overflow:hidden}.chinese-seat-avatar img{width:100%;height:100%;object-fit:cover}
.chinese-piece text.general{font-size:32px}
.chinese-table-seat.manageable{cursor:pointer}.chinese-table-seat.manageable:hover{border-color:#a8834d;background:#fbf4e7;transform:translateY(-1px);box-shadow:0 8px 18px #59432312}.chinese-table-seat.engine{border-color:#8b7047;background:linear-gradient(145deg,#f4eee2,#e8dece)}.chinese-seat-avatar.engine{border-color:#8b7047;border-radius:50%;background:#171b1f;color:#fff;font-family:"STKaiti","KaiTi",serif}.engine-error-bar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;border:1px solid #c89b79;border-radius:9px;background:#fbefe7;color:#8f493b;font-size:11px}.engine-seat-dialog .dialog-heading{margin-bottom:12px}.engine-choice,.engine-current{display:grid;grid-template-columns:52px minmax(0,1fr) auto;align-items:center;gap:12px;width:100%;padding:13px;border:1px solid #cfbfa7;border-radius:11px;background:linear-gradient(145deg,#fffdf8,#f3edf2);color:#493d31;text-align:left}.engine-choice{cursor:pointer}.engine-choice.grandmaster{border-color:#b08a4a;background:linear-gradient(145deg,#fffaf0,#f1e4cc)}.engine-choice.grandmaster:hover:not(:disabled){border-color:#986f2f;background:#f8eedb}.engine-choice:hover:not(:disabled){border-color:#8b7047;background:#f7f1e6}.engine-choice:disabled{opacity:.58;cursor:not-allowed}.engine-fish-mark{display:grid;place-items:center;width:48px;height:48px;overflow:hidden;border-radius:50%;background:#171b1f;color:#fff;font:700 26px/1 "STKaiti","KaiTi",serif;box-shadow:inset 0 0 0 2px #e4c98f66}.engine-fish-mark img{width:100%;height:100%;object-fit:cover}.engine-choice span:nth-child(2),.engine-current div{display:grid;gap:4px;min-width:0}.engine-choice strong,.engine-current strong{font:700 20px/1.2 "Songti SC","SimSun",serif}.engine-choice small,.engine-current small{color:#817362;font-size:10px}.engine-choice em{font-size:10px;font-style:normal;color:#705b45}.engine-seat-dialog .dialog-actions{margin-top:15px}.engine-seat-dialog .dialog-actions{display:flex}.engine-seat-dialog .connection-note{margin:12px 0 0!important}
@media(max-width:560px){.engine-error-bar{align-items:stretch;flex-direction:column}.engine-error-bar button{width:100%}.engine-seat-dialog .dialog-actions{display:grid;grid-template-columns:1fr 1fr}.engine-seat-dialog .dialog-actions button{width:100%}}
.board-center-notice{position:absolute;left:50%;top:50%;z-index:12;width:min(84%,430px);transform:translate(-50%,-50%);padding:14px 20px;border-radius:10px;background:linear-gradient(180deg,#414141f2,#2b2b2bef);color:#fff;text-align:center;font-size:16px;line-height:1.65;box-shadow:0 12px 34px #0005;pointer-events:none}
.board-result-overlay{position:absolute;inset:0;z-index:14;display:grid;place-items:center;padding:20px;background:#241c1566;backdrop-filter:blur(2px);border-radius:10px}
.board-result-card{display:grid;justify-items:center;gap:8px;width:min(320px,88%);padding:24px 22px;border:1px solid #d6c5aa;border-radius:14px;background:#fffaf0f5;box-shadow:0 22px 60px #2d201345;text-align:center}
.board-result-card .eyebrow{color:#a1713f;font-size:9px;font-weight:700;letter-spacing:.16em}
.board-result-card strong{font:700 30px/1.2 "Songti SC","SimSun",serif;color:#8e4437}
.board-result-card small{color:#7e6b54;font-size:12px;line-height:1.7}
.board-result-card .primary-button{margin-top:8px;min-height:44px;padding:0 24px}
@media(max-width:640px){.board-center-notice{width:min(88%,360px);padding:12px 16px;font-size:14px}.board-result-card{width:min(300px,92%);padding:20px 18px}.board-result-card strong{font-size:26px}}
.chinese-tables-grid{display:grid;gap:16px;width:min(760px,100%);margin:0 auto}
.software-battle-entry{display:flex;align-items:center;gap:14px;width:100%;padding:13px 16px;border:1px solid #b6a080;border-radius:12px;background:linear-gradient(145deg,#fffdf8,#f4ead8);color:#4f4438;text-align:left;box-shadow:0 10px 24px #59432310}
.software-battle-entry:hover{border-color:#9d7742;background:#fff8e9}
.software-battle-seal{display:grid;place-items:center;width:42px;height:46px;flex:0 0 42px;border:1px solid #6e5430;border-radius:6px;background:#9b7338;color:#fff8e9;font:700 15px/1 "STKaiti","KaiTi",serif}
.software-battle-copy{display:grid;gap:3px;flex:1;min-width:0}
.software-battle-copy strong{font:700 16px/1.2 "Songti SC","SimSun",serif}
.software-battle-copy small{color:#8b7b67;font-size:10px}
.software-battle-entry em{color:#9b7441;font-size:12px;font-style:normal;white-space:nowrap}
</style>
