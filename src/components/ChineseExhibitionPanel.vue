<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { io, type Socket } from 'socket.io-client';
import { chinesePieceName } from '../chinese-chess.ts';
import type { ChineseAck, ChineseEngineTier, ChineseGame, ChineseSide } from '../chinese-chess.ts';
import { CHINESE_EXHIBITION_ID } from '../chinese-exhibition.ts';
import type { ChineseExhibitionState } from '../chinese-exhibition.ts';
import { socketIoConfig } from '../network-config.ts';
import { opponents as TIERS, tierOrder } from '../chinese-opponents.ts';

const emit = defineEmits<{ close: [] }>();

const state = ref<ChineseExhibitionState | null>(null);
const connection = ref<'offline' | 'connecting' | 'online'>('offline');
const error = ref('');
const pickerSide = ref<ChineseSide | null>(null);
let socket: Socket | null = null;

const game = computed<ChineseGame | null>(() => state.value?.game ?? null);
const latest = computed(() => game.value?.lastMove ?? null);
const redInfo = computed(() => state.value?.redTier ? TIERS[state.value.redTier] : null);
const blackInfo = computed(() => state.value?.blackTier ? TIERS[state.value.blackTier] : null);
const winnerInfo = computed(() => {
  const winner = state.value?.lastResult?.winner;
  if (!winner || !state.value) return null;
  const tier = winner === 'red' ? state.value.redTier : state.value.blackTier;
  return tier ? TIERS[tier] : null;
});

const px = (x: number) => 50 + x * 55;
const py = (y: number) => 50 + y * 55;

function emitAck<T>(event: string, payload: unknown): Promise<ChineseAck<T>> {
  return new Promise(resolve => {
    if (!socket?.connected) {
      resolve({ ok: false, code: 'OFFLINE', error: '尚未连接观战服务器。' });
      return;
    }
    socket.timeout(6000).emit(event, payload, (timeout: Error | null, ack: ChineseAck<T>) => {
      resolve(timeout ? { ok: false, code: 'TIMEOUT', error: '服务器响应超时。' } : ack);
    });
  });
}

function acceptState(next: ChineseExhibitionState): void {
  if (!next || next.gameId !== CHINESE_EXHIBITION_ID) return;
  if (state.value && next.version < state.value.version) return;
  state.value = next;
}

async function watchTable(): Promise<void> {
  const ack = await emitAck<ChineseExhibitionState>('chinese:exhibition-watch', {});
  if (ack.ok) acceptState(ack.data);
  else error.value = ack.error;
}

function openPicker(side: ChineseSide): void {
  if (state.value?.phase === 'playing') return;
  pickerSide.value = side;
}

async function chooseTier(tier: ChineseEngineTier): Promise<void> {
  const side = pickerSide.value;
  if (!side) return;
  pickerSide.value = null;
  const ack = await emitAck<ChineseExhibitionState>('chinese:exhibition-select', { side, tier });
  if (ack.ok) acceptState(ack.data);
  else error.value = ack.error;
}

async function closeResult(): Promise<void> {
  if (state.value?.phase !== 'finished') return;
  const ack = await emitAck<ChineseExhibitionState>('chinese:exhibition-reset', {});
  if (ack.ok) acceptState(ack.data);
  else error.value = ack.error;
}

function openSocket(): void {
  connection.value = 'connecting';
  const config = socketIoConfig();
  const options = { ...config.options, autoConnect: false, reconnection: true, forceNew: true };
  socket = config.origin ? io(config.origin, options) : io(options);
  socket.on('connect', () => { connection.value = 'online'; error.value = ''; void watchTable(); });
  socket.on('disconnect', () => { connection.value = 'offline'; });
  socket.on('connect_error', () => { connection.value = 'offline'; });
  socket.on('chinese:exhibition-state', acceptState);
  socket.connect();
}

onMounted(openSocket);
onBeforeUnmount(() => {
  if (socket?.connected) void emitAck('chinese:exhibition-unwatch', {});
  socket?.removeAllListeners();
  socket?.disconnect();
  socket = null;
});
</script>

<template>
  <main class="exhibition-page" :data-connection="connection">
    <div class="exhibition-nav">
      <button class="plain-button" type="button" @click="emit('close')">← 返回棋桌</button>
    </div>
    <header class="exhibition-heading">
      <h1>软件大战 · 观战</h1>
    </header>
    <p v-if="error" class="connection-note error" role="alert">{{ error }}</p>

    <template v-if="state">
      <section class="exhibition-scoreboard">
        <button type="button" class="exhibition-side red" :disabled="state.phase !== 'lobby'" @click="openPicker('red')">
          <span class="exhibition-avatar"><img v-if="redInfo" :src="redInfo.avatar" alt=""><b v-else>＋</b></span>
          <strong>{{ redInfo?.name ?? '选择红方棋手' }}</strong>
        </button>
        <span class="exhibition-vs">VS</span>
        <button type="button" class="exhibition-side black" :disabled="state.phase !== 'lobby'" @click="openPicker('black')">
          <span class="exhibition-avatar"><img v-if="blackInfo" :src="blackInfo.avatar" alt=""><b v-else>＋</b></span>
          <strong>{{ blackInfo?.name ?? '选择黑方棋手' }}</strong>
        </button>
      </section>

      <div v-if="pickerSide" class="exhibition-tier-picker">
        <h2>选择{{ pickerSide === 'red' ? '红方' : '黑方' }}棋手</h2>
        <button class="exhibition-picker-close" type="button" aria-label="关闭选择" @click="pickerSide = null">×</button>
        <div class="exhibition-tier-list">
          <button v-for="tier in tierOrder" :key="tier" type="button" class="exhibition-tier" @click="chooseTier(tier)">
            <img :src="TIERS[tier].avatar" alt="">
            <strong>{{ TIERS[tier].name }}</strong><small>{{ TIERS[tier].level }}</small>
          </button>
        </div>
      </div>

      <div v-if="game" class="exhibition-board-frame">
        <svg class="board-svg exhibition-board" viewBox="0 0 540 595" role="group" aria-label="软件大战中国象棋棋盘">
          <defs><linearGradient id="exhibition-wood" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#efdab4"/><stop offset="1" stop-color="#e5c897"/></linearGradient></defs>
          <rect x="8" y="8" width="524" height="579" rx="8" fill="url(#exhibition-wood)"/>
          <rect x="37" y="37" width="466" height="521" fill="none" stroke="#674d2f" stroke-width="1.4"/>
          <g class="grid-lines">
            <line v-for="n in 10" :key="`h${n}`" :x1="px(0)" :x2="px(8)" :y1="py(n-1)" :y2="py(n-1)"/>
            <template v-for="n in 9" :key="`v${n}`"><line :x1="px(n-1)" :x2="px(n-1)" :y1="py(0)" :y2="py(4)"/><line :x1="px(n-1)" :x2="px(n-1)" :y1="py(5)" :y2="py(9)"/></template>
            <line :x1="px(0)" :x2="px(0)" :y1="py(4)" :y2="py(5)"/><line :x1="px(8)" :x2="px(8)" :y1="py(4)" :y2="py(5)"/>
            <path :d="`M${px(3)} ${py(0)} L${px(5)} ${py(2)} M${px(5)} ${py(0)} L${px(3)} ${py(2)} M${px(3)} ${py(7)} L${px(5)} ${py(9)} M${px(5)} ${py(7)} L${px(3)} ${py(9)}`"/>
          </g>
          <g class="coordinates">
            <text v-for="n in 9" :key="n" :x="px(n-1)" y="25">{{ n }}</text>
            <text v-for="n in 10" :key="`row${n}`" x="24" :y="py(n-1)+4">{{ n }}</text>
          </g>
          <text class="river" x="175" y="305">楚 河</text>
          <text class="river" x="365" y="305">汉 界</text>
          <g v-if="latest" class="last-trail" aria-hidden="true">
            <rect :x="px(latest.from.x)-18" :y="py(latest.from.y)-18" width="36" height="36" rx="4"/>
            <circle :cx="px(latest.to.x)" :cy="py(latest.to.y)" r="26"/>
          </g>
          <g v-for="piece in game.pieces" :key="piece.id" class="exhibition-piece" :class="piece.side" :style="{ transform: `translate(${px(piece.x)}px, ${py(piece.y)}px)` }">
            <circle class="exhibition-piece-shadow" cy="2.5" r="23"/><circle class="exhibition-piece-face" r="23"/><circle class="exhibition-piece-rim" r="19.5"/>
            <text :class="{ general: piece.kind === 'king' }" y="1">{{ chinesePieceName(piece) }}</text>
          </g>
        </svg>
        <div v-if="state.phase === 'finished'" class="exhibition-result-overlay">
          <button class="exhibition-result-close" type="button" aria-label="关闭比赛结果，重新选择对手" @click.stop="closeResult">×</button>
          <div class="exhibition-result-card">
            <img v-if="winnerInfo" :src="winnerInfo.avatar" :alt="winnerInfo.name">
            <strong>{{ winnerInfo?.name ?? '和棋' }}</strong>
            <span>{{ winnerInfo ? '获胜' : '和棋' }}</span>
          </div>
        </div>
      </div>
      <p v-else class="exhibition-waiting">点两侧席位选择棋手，选好后自动开局。</p>
    </template>
  </main>
</template>

<style scoped>
.exhibition-page{width:min(860px,100%);margin:0 auto;padding:18px 0 50px}
.exhibition-nav{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px}
.exhibition-heading{display:flex;align-items:flex-end;justify-content:space-between;gap:18px;margin-bottom:18px;padding-bottom:13px;border-bottom:1px solid #ded2c1}
.exhibition-heading h1{margin:4px 0 0;font:700 30px/1.2 "Songti SC","SimSun",serif;letter-spacing:2px}
.exhibition-heading p{max-width:360px;margin:0;color:#7e6e5b;font-size:11px;line-height:1.8;text-align:right}
.exhibition-heading .eyebrow{color:#a1713f;font-size:9px;font-weight:700;letter-spacing:.16em}
.exhibition-scoreboard{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:12px;align-items:stretch;margin-bottom:14px}
.exhibition-side{display:flex;align-items:center;gap:10px;min-width:0;padding:11px 13px;border:1px solid #d6c6b0;border-radius:12px;background:#fffdf8;color:#4f4438;text-align:left}
.exhibition-side:disabled{opacity:1;cursor:default}
.exhibition-side.red{border-color:#d5a79e;background:#faeee9}
.exhibition-side.black{border-color:#afb5bb;background:#f0f2f3}
.exhibition-avatar{display:grid;place-items:center;width:52px;height:52px;overflow:hidden;flex:0 0 52px;border-radius:50%;background:#d3c8b8;box-shadow:inset 0 0 0 2px #fff8e9}
.exhibition-avatar img{width:100%;height:100%;object-fit:cover}
.exhibition-avatar b{color:#fff;font-size:20px}
.exhibition-side>span:last-child{display:grid;gap:2px;min-width:0}
.exhibition-side strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:700 17px/1.25 "Songti SC","SimSun",serif}
.exhibition-vs{display:grid;place-items:center;min-width:44px;color:#8f6a3b;font:700 18px/1 "Songti SC","SimSun",serif}
.exhibition-tier-picker{position:relative;margin-bottom:14px;padding:16px 14px 14px;border:1px solid #d8c7aa;border-radius:12px;background:#f8f1e5}
.exhibition-tier-picker h2{margin:0 0 13px;color:#574536;font:700 16px/1.3 "Songti SC",SimSun,serif}
.exhibition-picker-close{position:absolute;right:8px;top:7px;width:32px;height:32px;border:0;background:transparent;color:#8b7b67;font-size:24px;line-height:1;cursor:pointer}
.exhibition-tier-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px}
.exhibition-tier-heading strong{font-size:12px;color:#5b4d3e}
.exhibition-tier-list{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px}
.exhibition-tier{display:grid;justify-items:center;gap:5px;padding:10px 6px;border:1px solid #d6c6b0;border-radius:9px;background:#fffdf8;color:#4f4438}
.exhibition-tier:hover{border-color:#a8834d;background:#fff8e9}
.exhibition-tier img{width:44px;height:44px;border-radius:50%;object-fit:cover}
.exhibition-tier strong{font:700 12px/1.2 "Songti SC","SimSun",serif;white-space:nowrap}
.exhibition-tier small{color:#8b7b67;font-size:9px}
.exhibition-status{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 10px;color:#7e6e5b;font-size:11px}
.exhibition-status strong{color:#5b4d3e;font-size:12px}
.exhibition-board-frame{position:relative;width:min(620px,100%);margin:0 auto;padding:5px;border:1px solid #b08c52;border-radius:12px;background:#c49e61;box-shadow:0 18px 35px #6b4f2712}
.exhibition-result-overlay{position:absolute;inset:5px;z-index:5;display:grid;place-items:center;border-radius:8px;background:#241c1566;backdrop-filter:blur(2px)}
.exhibition-result-close{position:absolute;right:14px;top:12px;width:38px;height:38px;border:1px solid #d6c5aa;border-radius:50%;background:#fffaf0f2;color:#6f5c47;font:400 26px/1 Arial,sans-serif;cursor:pointer;box-shadow:0 6px 18px #2d20132e}
.exhibition-result-close:hover{background:#fff;color:#8e4437}
.exhibition-result-card{display:grid;justify-items:center;gap:5px;width:min(280px,84%);padding:20px 18px;border:1px solid #d6c5aa;border-radius:14px;background:#fffaf0f5;box-shadow:0 20px 50px #2d201345;text-align:center}
.exhibition-result-card img{width:78px;height:78px;border-radius:50%;object-fit:cover;box-shadow:0 0 0 3px #f5e7ce,0 10px 22px #3a2a1729}
.exhibition-result-card strong{font:700 24px/1.2 "Songti SC","SimSun",serif;color:#7f3e32}
.exhibition-result-card span{color:#a1713f;font-size:14px;font-weight:700}
.exhibition-result-card small{color:#8b7b67;font-size:10px}
.exhibition-board{display:block;width:100%;height:auto}
.exhibition-board .grid-lines line,.exhibition-board .grid-lines path{fill:none;stroke:#674d2f;stroke-width:1}
.exhibition-board .coordinates text{text-anchor:middle;fill:#7b6240;font-size:10px}
.exhibition-board .river{text-anchor:middle;fill:#715334;font:18px "STKaiti","KaiTi",serif}
.exhibition-board .last-trail{fill:none;stroke:#a77b36;stroke-width:2}
.exhibition-piece{pointer-events:none}
.exhibition-piece-shadow{fill:#603f3270}
.exhibition-piece-face{stroke-width:1.6;filter:drop-shadow(0 2px 2px #0002)}
.exhibition-piece.red .exhibition-piece-face{fill:#b6503e;stroke:#83392e}
.exhibition-piece.black .exhibition-piece-face{fill:#343e48;stroke:#202b36}
.exhibition-piece-rim{fill:none;stroke:#fff3d9;stroke-width:.8;opacity:.52}
.exhibition-piece text{text-anchor:middle;dominant-baseline:central;fill:#fff6e3;font:27px "STKaiti","KaiTi","Songti SC",serif}
.exhibition-piece text.general{font-size:32px;font-weight:600}
.exhibition-waiting{margin:12px 0 0;color:#8b7b67;font-size:11px;text-align:center}
@media(max-width:640px){.exhibition-heading{align-items:flex-start;flex-direction:column}.exhibition-heading p{text-align:left}.exhibition-tier-list{grid-template-columns:repeat(2,minmax(0,1fr))}.exhibition-side strong{font-size:13px}.exhibition-score strong{font-size:20px}}
.exhibition-tier small{color:#846744}
.exhibition-side:enabled:hover{border-color:#987246;box-shadow:0 2px 6px #493d3115}
.exhibition-waiting{color:#6e5b45;font-size:13px}
@media(max-width:640px){
  .exhibition-side{flex-direction:column;align-items:center;gap:6px;padding:12px 4px}
  .exhibition-side strong{max-width:100%}
}
</style>
