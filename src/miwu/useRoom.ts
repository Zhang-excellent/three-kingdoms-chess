import { onUnmounted, ref, shallowRef } from 'vue';
import { io, type Socket } from 'socket.io-client';
import type { Faction } from '../game.ts';
import { SOCKET_PATH, type Action, type RoomView, type ToClient, type ToServer } from './protocol.ts';
import captureUrl from '../../public/audio/capture.mp3';
import moveUrl from '../../public/audio/move.mp3';

type WithoutRound<T> = T extends unknown ? Omit<T, 'round'> : never;
type Request = WithoutRound<Action>;

function read(key: string) {
  try { return localStorage.getItem('miwu.' + key) ?? ''; } catch { return ''; }
}
function store(key: string, value: string) {
  try { localStorage.setItem('miwu.' + key, value); } catch { /* Storage may be disabled. */ }
}

export function useRoom() {
  const room = shallowRef<RoomView>();
  const connected = ref(false);
  const takenOver = ref(false);
  const sending = ref(false);
  const nickname = ref(read('name'));
  const sound = ref(read('sound') !== 'off');
  const message = ref('');
  let timer: number | undefined;
  function notify(text: string) {
    clearTimeout(timer);
    message.value = text;
    timer = window.setTimeout(() => message.value = '', 2600);
  }
  let token = read('token');
  function saveToken(value: string) {
    token = value;
    store('token', token);
  }
  const socket: Socket<ToClient, ToServer> = io({
    path: SOCKET_PATH, auth: cb => cb({ token }), autoConnect: false,
  });
  const move = new Audio(moveUrl);
  const capture = new Audio(captureUrl);
  function play(audio: HTMLAudioElement) {
    if (!sound.value) return;
    audio.currentTime = 0;
    void audio.play().catch(() => {});
  }
  function toggleSound() {
    sound.value = !sound.value;
    store('sound', sound.value ? 'on' : 'off');
    if (sound.value) play(move);
  }
  socket.on('state', next => {
    const prev = room.value;
    if (connected.value && prev && prev.me && prev.me === next.me && prev.phase === 'playing' && next.round === prev.round) {
      const lost = prev.board.pieces.find(p => p.faction === prev.me && !next.board.pieces.some(q => q.id === p.id));
      if (next.step > prev.step) {
        play(lost || next.board.lastMove?.captured ? capture : move);
        if (lost && !next.eliminated.includes(prev.me)) notify(`你的棋子在（${lost.x + 1}，${lost.y + 1}）被吃`);
      }
      if (prev.draw && !next.draw && next.phase === 'playing' && prev.eliminated.length === next.eliminated.length)
        notify('提和未通过，继续行棋');
    }
    if (next.phase !== prev?.phase) message.value = '';
    if (!next.me && token) saveToken('');
    room.value = next;
    connected.value = true;
  });
  socket.on('disconnect', reason => {
    connected.value = false;
    if (reason === 'io server disconnect') {
      takenOver.value = true;
      room.value = undefined;
    }
  });
  function connect() {
    takenOver.value = false;
    socket.connect();
  }
  function send(request: Request) {
    if (sending.value || !connected.value || !room.value || !socket.connected) return;
    sending.value = true;
    socket.timeout(5000).emit('act', { ...request, round: room.value.round }, (err, reply) => {
      sending.value = false;
      if (err) {
        if (socket.connected) { notify('正在重新同步棋局'); socket.disconnect().connect(); }
        return;
      }
      if (reply.error) return notify(reply.error);
      if (reply.token) { saveToken(reply.token); store('name', nickname.value.trim()); }
      if (request.type === 'leave') saveToken('');
    });
  }
  function sit(faction: Faction) { send({ type: 'sit', faction, name: nickname.value }); }
  connect();
  onUnmounted(() => { socket.disconnect(); clearTimeout(timer); });
  return { room, nickname, connected, takenOver, sending, sound, toggleSound, message, notify, sit, send, connect };
}
