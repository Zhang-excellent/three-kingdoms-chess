<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { io, type Socket } from 'socket.io-client';
import { chinesePieceName, chineseSideName } from '../chinese-chess.ts';
import type { ChineseAck, ChineseEngineTier, ChineseGame, ChineseSide } from '../chinese-chess.ts';
import { CHINESE_EXHIBITION_ID } from '../chinese-exhibition.ts';
import type { ChineseExhibitionState } from '../chinese-exhibition.ts';
import { socketIoConfig } from '../network-config.ts';

const emit = defineEmits<{ close: [] }>();

interface TierInfo { name: string; label: string; avatar: string }
const TIERS: Record<ChineseEngineTier, TierInfo> = {
  master: { name: '东邪-黄药师', label: '特级大师', avatar: 'images/huang-yaoshi.png' },
  training: { name: '长春子-丘处机', label: '大师', avatar: 'images/qiuchuji.png' },
  beginner: { name: '尹志平', label: '二级运动员', avatar: 'images/yin-zhiping.png' },
  novice: { name: '郭啸天', label: '爱好者', avatar: 'images/guo-xiaotian-weak.png' },
};
const tierOrder: ChineseEngineTier[] = ['master', 'training', 'beginner', 'novice'];

const state = ref<ChineseExhibitionState | null>(null);
const connection = ref<'offline' | 'connecting' | 'online'>('offline');
const error = ref('');
const pickerSide = ref<ChineseSide | null>(null);
let socket: Socket | null = null;

const game = computed<ChineseGame | null>(() => state.value?.game ?? null);
const latest = computed(() => game.value?.lastMove ?? null);
const redInfo = computed(() => state.value?.redTier ? TIERS[state.value.redTier] : null);
const blackInfo = computed(() => state.value?.blackTier ? TIERS[state.value.blackTier] : null);
const score = computed(() => state.value?.score ?? { redWins: 0, blackWins: 0, draws: 0 });
const statusText = computed(() => {
  if (!state.value) return '正在连接观战桌…';
  if (state.value.matchOver) return '本局结束，正在返回选择软件界面';
  if (state.value.phase === 'playing') return state.value.thinking ? '软件正在计算…' : '对局进行中';
  if (state.value.phase === 'finished') return '本局结束';
  if (state.value.redTier && state.value.blackTier) return '正在开始对局…';
  return '点击左右头像，为双方选择软件档位';
});
const resultText = computed(() => {
  const result = state.value?.lastResult;
  if (!result) return '';
  if (result.reason === 'draw' || result.reason === 'max-plies') return '本局和棋';
  if (result.winner) return `${chineseSideName(result.winner)}获胜`;
  return '本局结束';
});
const winnerInfo = computed(() => {
  const winner = state.value?.lastResult?.winner;
  if (!winner || !state.value) return null;
  const tier = winner === 'red' ? state.value.redTier : state.value.blackTier;
  return tier ? TIERS[tier] : null;
});

const px = (x: number) => 50 + x * 55;
const py = (y: number) => 50 + y * 55;
const coordinate = (point: { x: number; y: number }) => `(${point.x + 1}, ${point.y + 1})`;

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
      <div><span class="eyebrow">AI BATTLE · WATCH ONLY</span><h1>软件大战 · 观战</h1></div>
      <p>两位软件自动对弈，人类只观战。一局定胜负，结束后自动返回选择软件界面。</p>
    </header>
    <p v-if="!state" class="connection-note">{{ connection === 'online' ? '正在读取观战桌…' : '正在连接观战桌…' }}</p>
    <p v-else-if="error" class="connection-note error" role="alert">{{ error }}</p>

    <template v-if="state">
      <section class="exhibition-scoreboard">
        <button type="button" class="exhibition-side red" :disabled="state.phase !== 'lobby'" @click="openPicker('red')">
          <span class="exhibition-avatar"><img v-if="redInfo" :src="redInfo.avatar" alt=""><b v-else>?</b></span>
          <span><small>红方</small><strong>{{ redInfo?.name ?? '选择软件' }}</strong><em>{{ redInfo?.label ?? '点击选择档位' }} · {{ score.redWins }} 胜</em></span>
        </button>
        <div class="exhibition-score">
          <span>和棋</span>
          <strong>{{ score.draws }}</strong>
          <small>第 {{ state.gamesPlayed }} / {{ state.totalGames }} 局</small>
        </div>
        <button type="button" class="exhibition-side black" :disabled="state.phase !== 'lobby'" @click="openPicker('black')">
          <span class="exhibition-avatar"><img v-if="blackInfo" :src="blackInfo.avatar" alt=""><b v-else>?</b></span>
          <span><small>黑方</small><strong>{{ blackInfo?.name ?? '选择软件' }}</strong><em>{{ blackInfo?.label ?? '点击选择档位' }} · {{ score.blackWins }} 胜</em></span>
        </button>
      </section>

      <div v-if="pickerSide" class="exhibition-tier-picker">
        <div class="exhibition-tier-heading">
          <strong>为{{ chineseSideName(pickerSide) }}选择软件</strong>
          <button class="plain-button" type="button" @click="pickerSide = null">取消</button>
        </div>
        <div class="exhibition-tier-list">
          <button v-for="tier in tierOrder" :key="tier" type="button" class="exhibition-tier" @click="chooseTier(tier)">
            <img :src="TIERS[tier].avatar" alt="">
            <span><strong>{{ TIERS[tier].name }}</strong><small>{{ TIERS[tier].label }}</small></span>
          </button>
        </div>
      </div>

      <p class="exhibition-status">
        <strong>{{ statusText }}</strong>
        <span v-if="state.phase === 'finished'">{{ resultText }} · 共 {{ state.lastResult?.plies ?? 0 }} 手</span>
        <span v-else-if="game">第 {{ game.history.length }} 手</span>
        <span>已完成 {{ state.gamesPlayed }} / {{ state.totalGames }} 局</span>
      </p>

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
          <div class="exhibition-result-card">
            <img v-if="winnerInfo" :src="winnerInfo.avatar" :alt="winnerInfo.name">
            <strong>{{ winnerInfo?.name ?? '和棋' }}</strong>
            <span>{{ winnerInfo ? '获胜' : '双方和棋' }}</span>
            <small>即将返回选择软件界面…</small>
          </div>
        </div>
      </div>
      <p v-else class="exhibition-waiting">双方选好档位后，对局会自动开始。</p>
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
.exhibition-side small{color:#8b7b67;font-size:9px}
.exhibition-side strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:700 15px/1.25 "Songti SC","SimSun",serif}
.exhibition-side em{color:#8b7b67;font-size:9px;font-style:normal}
.exhibition-score{display:grid;place-items:center;align-content:center;min-width:82px;color:#6f5b3c}
.exhibition-score span{font-size:9px;letter-spacing:.14em}
.exhibition-score strong{font:700 23px/1.2 "Songti SC","SimSun",serif;color:#8f4135}
.exhibition-score small{font-size:9px;color:#8b7b67}
.exhibition-tier-picker{margin-bottom:14px;padding:14px;border:1px solid #d8c7aa;border-radius:12px;background:#f8f1e5}
.exhibition-tier-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px}
.exhibition-tier-heading strong{font-size:12px;color:#5b4d3e}
.exhibition-tier-list{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
.exhibition-tier{display:grid;justify-items:center;gap:5px;padding:10px 6px;border:1px solid #d6c6b0;border-radius:9px;background:#fffdf8;color:#4f4438}
.exhibition-tier:hover{border-color:#a8834d;background:#fff8e9}
.exhibition-tier img{width:44px;height:44px;border-radius:50%;object-fit:cover}
.exhibition-tier strong{font:700 12px/1.2 "Songti SC","SimSun",serif;white-space:nowrap}
.exhibition-tier small{color:#8b7b67;font-size:9px}
.exhibition-status{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 10px;color:#7e6e5b;font-size:11px}
.exhibition-status strong{color:#5b4d3e;font-size:12px}
.exhibition-board-frame{position:relative;width:min(620px,100%);margin:0 auto;padding:5px;border:1px solid #b08c52;border-radius:12px;background:#c49e61;box-shadow:0 18px 35px #6b4f2712}
.exhibition-result-overlay{position:absolute;inset:5px;z-index:5;display:grid;place-items:center;border-radius:8px;background:#241c1566;backdrop-filter:blur(2px)}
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
</style>
