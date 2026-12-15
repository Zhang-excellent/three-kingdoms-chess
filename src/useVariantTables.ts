import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { io, type Socket } from 'socket.io-client';
import { APP_BASE_PATH, WEB_BACKEND_ORIGIN, isNativeApp, socketIoConfig } from './network-config.ts';
import { appRouteUrl } from './navigation.ts';
import type { BeastState } from './beast-chess.ts';
import type { FiveState } from './five-soldiers.ts';
import type { HorseState } from './horse-chess.ts';
import type { MistState } from './mist-chess.ts';

type Variant = 'five' | 'horse' | 'beast' | 'mist';
type VariantState = FiveState | HorseState | BeastState | MistState;
type TableId = 1 | 2;
type SavedSession = { reconnectToken: string; playerId: string };
type Receipt<S> = SavedSession & { gameId: string; state: S };
type Ack<T, S> = { ok: true; data: T } | { ok: false; code: string; error: string; state?: S };

export function useVariantTables<S extends VariantState>(
  variant: Variant, gameId: S['gameId'], sessionKey: string, onOffline?: () => void,
) {
  const tableIds = [1, 2] as const;
  const requested = new URL(window.location.href).searchParams.get('table');
  const invitedTable = requested === '2' ? 2 : requested === '1' ? 1 : null;
  const table = ref<TableId>(invitedTable ?? 1);
  const storageKey = () => table.value === 1 ? sessionKey : `${sessionKey}:table2`;
  const tableStates = shallowRef<Array<S | null>>([null, null]);
  const session = shallowRef<SavedSession | null>(loadSession());
  const roomState = shallowRef<S | null>(null);
  const connection = ref<'offline' | 'connecting' | 'online'>('offline');
  const watching = ref(false), busy = ref(false), error = ref('');
  const showTableView = computed(() => !session.value && !watching.value);
  let socket: Socket | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let cancelConnect: (() => void) | null = null;
  let request = 0;

  function loadSession(): SavedSession | null {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey()) ?? 'null');
      if (typeof saved?.reconnectToken === 'string' && typeof saved.playerId === 'string') return saved;
    } catch { /* A damaged or unavailable local session must not block the lobby. */ }
    return null;
  }

  function saveSession(receipt: Receipt<S>) {
    if (receipt.gameId !== gameId || receipt.state?.gameId !== gameId || receipt.playerId !== receipt.state.selfId) {
      error.value = '服务器返回的席位信息不完整。';
      return false;
    }
    session.value = { reconnectToken: receipt.reconnectToken, playerId: receipt.playerId };
    localStorage.setItem(storageKey(), JSON.stringify(session.value));
    roomState.value = receipt.state;
    error.value = '';
    return true;
  }

  function clearSession() {
    if (session.value && loadSession()?.reconnectToken === session.value.reconnectToken)
      localStorage.removeItem(storageKey());
    session.value = null;
    roomState.value = null;
  }

  function acceptState(next: S) {
    if (!next || next.gameId !== gameId || showTableView.value) return;
    if (next.selfId !== (session.value?.playerId ?? null)) return;
    if (roomState.value && next.version < roomState.value.version) return;
    roomState.value = next;
  }

  function emitAck<T>(event: string, payload: unknown, timeoutMs = 6000): Promise<Ack<T, S>> {
    return new Promise(resolve => {
      const current = socket;
      if (!current?.connected) {
        resolve({ ok: false, code: 'OFFLINE', error: '尚未连接服务器，请稍后重试。' });
        return;
      }
      current.timeout(timeoutMs).emit(event, payload, (timeout: Error | null, ack: Ack<T, S>) => {
        if (current !== socket) resolve({ ok: false, code: 'STALE', error: '' });
        else resolve(timeout ? { ok: false, code: 'TIMEOUT', error: '服务器响应超时，请稍后重试。' } : ack);
      });
    });
  }

  // The lobby only needs seat summaries. Never use these as a player's or spectator's board.
  async function loadTables() {
    if (!socket?.connected || !showTableView.value) return;
    const serial = ++request;
    const ack = await emitAck<S[]>(`${variant}:tables`, {});
    if (serial !== request || !showTableView.value) return;
    if (ack.ok) tableStates.value = ack.data;
    else error.value = ack.error;
  }

  async function recover() {
    const saved = session.value;
    if (!saved && !watching.value) return loadTables();
    const serial = ++request;
    if (saved) {
      const ack = await emitAck<Receipt<S>>(`${variant}:resume`, { reconnectToken: saved.reconnectToken });
      if (serial !== request || saved !== session.value) return;
      if (ack.ok) saveSession(ack.data);
      else if (ack.code === 'SESSION_NOT_FOUND') {
        clearSession();
        await loadTables();
      } else error.value = ack.error;
      return;
    }
    const ack = await emitAck<S>(`${variant}:watch`, {});
    if (serial !== request || !watching.value) return;
    if (ack.ok) acceptState(ack.data);
    else {
      error.value = ack.error;
      watching.value = false;
      roomState.value = null;
      await loadTables();
    }
  }

  function disconnect() {
    request++;
    cancelConnect?.();
    socket?.removeAllListeners();
    socket?.disconnect();
    socket = null;
    onOffline?.();
  }

  function reconnect() {
    disconnect();
    connection.value = 'connecting';
    const config = socketIoConfig();
    const options = { ...config.options, forceNew: true, autoConnect: false, auth: { tableId: table.value } };
    socket = config.origin ? io(config.origin, options) : io(options);
    socket.on('connect', () => {
      connection.value = 'online';
      void recover();
    });
    const offline = () => {
      connection.value = 'offline';
      onOffline?.();
    };
    socket.on('disconnect', offline);
    socket.on('connect_error', offline);
    socket.on(`${variant}:state`, acceptState);
    socket.on(`${variant}:session-replaced`, () => {
      // A second tab now owns the same saved token. Leave its storage intact.
      session.value = null;
      roomState.value = null;
      error.value = '席位已在另一页面恢复，本页已停止联机。';
    });
    socket.connect();
  }

  function selectTable(id: TableId) {
    if (busy.value || !showTableView.value || !tableStates.value[id - 1]) return false;
    const url = new URL(window.location.href);
    url.searchParams.set('table', String(id));
    window.history.replaceState(window.history.state, '', url.href);
    if (id !== table.value) {
      table.value = id;
      session.value = loadSession();
      roomState.value = null;
      error.value = '';
      reconnect();
    }
    return !session.value;
  }

  function canSeat(side: 'red' | 'black') {
    const snapshot = tableStates.value[table.value - 1];
    return showTableView.value && snapshot?.phase === 'lobby'
      && !snapshot.players.some(player => player.side === side);
  }

  function ensureConnected() {
    const current = socket;
    if (!current || current.connected) return Promise.resolve(!!current);
    return new Promise<boolean>(resolve => {
      const done = (ok: boolean) => {
        clearTimeout(timeout);
        current.off('connect', connected).off('connect_error', failed);
        cancelConnect = null;
        resolve(ok);
      };
      const connected = () => done(true);
      const failed = () => done(false);
      const timeout = setTimeout(failed, 6000);
      cancelConnect = failed;
      current.once('connect', connected).once('connect_error', failed);
      current.connect();
    });
  }

  async function join(side: 'red' | 'black', nickname: string) {
    if (busy.value || !canSeat(side)) return false;
    busy.value = true;
    try {
      if (!await ensureConnected()) {
        error.value = '暂时无法连接服务器，请稍后重试。';
        return false;
      }
      const ack = await emitAck<Receipt<S>>(`${variant}:join`, { nickname, side });
      if (ack.ok) return saveSession(ack.data);
      error.value = ack.error;
      void loadTables();
      return false;
    } finally { busy.value = false; }
  }

  function openSpectator(id: TableId) {
    if (tableStates.value[id - 1]?.phase === 'lobby' || !selectTable(id)) return;
    watching.value = true;
    error.value = '';
    if (socket?.connected) void recover();
  }

  async function leaveForNavigation() {
    request++;
    const saved = session.value;
    if (saved && socket?.connected)
      await emitAck(`${variant}:leave`, { reconnectToken: saved.reconnectToken }, 3500);
    else if (watching.value && socket?.connected) await emitAck(`${variant}:unwatch`, {});
    watching.value = false;
    clearSession();
  }

  async function returnToTable() {
    busy.value = true;
    try {
      await leaveForNavigation();
      await loadTables();
    } finally { busy.value = false; }
  }

  function inviteUrl() {
    const base = isNativeApp() ? `${WEB_BACKEND_ORIGIN}${APP_BASE_PATH}/` : window.location.href;
    const link = new URL(appRouteUrl(base, variant));
    link.searchParams.set('table', String(table.value));
    return link.href;
  }

  onMounted(() => {
    reconnect();
    timer = setInterval(loadTables, 2500);
  });
  onBeforeUnmount(() => {
    clearInterval(timer);
    disconnect();
  });

  return {
    tableIds, tableStates, table, invitedTable, session, roomState, connection, showTableView, busy, error,
    selectTable, canSeat, join, emitAck, acceptState, reconnect, openSpectator, returnToTable, leaveForNavigation, inviteUrl,
  };
}
