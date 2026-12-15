<script setup lang="ts">
import { computed } from 'vue';
import { backendAssetUrl } from '../network-config.ts';

type Side = 'red' | 'black';
interface TablePlayer {
  side: Side;
  nickname: string;
  avatar: string | null;
  ready: boolean;
  online?: boolean;
}

const props = withDefaults(defineProps<{
  title: string;
  tableId: number;
  phase: 'lobby' | 'playing' | 'finished';
  players: TablePlayer[];
  busy: boolean;
  sideNames?: Partial<Record<Side, string>>;
  watchEnabled?: boolean;
}>(), { watchEnabled: true });
const emit = defineEmits<{ seat: [side: Side]; watch: [] }>();

const sides = ['red', 'black'] as const;
const seats = computed(() => sides.map(side => ({
  side,
  label: props.sideNames?.[side] ?? (side === 'red' ? '红方' : '黑方'),
  player: props.players.find(player => player.side === side),
})));
const canWatch = computed(() => props.watchEnabled && props.phase !== 'lobby');
const tableLabel = computed(() => `${props.tableId} 号桌`);
const status = computed(() => {
  if (props.phase === 'playing') return canWatch.value ? '点击观战' : '对局中';
  if (props.phase === 'finished') return canWatch.value ? '查看终局' : '已结束';
  if (props.players.length === 2) return '等待准备';
  if (props.players.length === 1) return '还差一位';
  return '等待入座';
});
</script>

<template>
  <section class="game-table-scene" :class="phase" :data-table-id="tableId" :aria-label="title + tableLabel">
    <div class="game-table-row">
      <button v-for="{ side, player, label } in seats" :key="side" type="button"
        class="game-table-seat" :class="[side, { occupied: !!player }]"
        :disabled="busy || phase !== 'lobby' || !!player"
        :aria-label="`${tableLabel}，${label}席位，${player?.nickname ?? '空位'}`"
        :title="player?.nickname ?? label + '入座'" @click="emit('seat', side)">
        <span class="game-avatar-frame" aria-hidden="true">
          <img v-if="player" :src="backendAssetUrl(player.avatar) || 'images/guest-avatar.svg'" alt="">
          <template v-else>{{ label.slice(0,1) }}<i v-if="phase === 'lobby'">+</i></template>
        </span>
        <span class="seat-copy">
          <strong>{{ player?.nickname || (phase === 'lobby' ? label + '入座' : '空位') }}</strong>
          <small v-if="player">{{ label }} · {{ player.online === false ? '暂离' : phase === 'playing' ? '对局中' : phase === 'finished' ? '已结束' : player.ready ? '已准备' : '已入座' }}</small>
        </span>
      </button>
      <button class="game-table-center" :class="{ active: phase === 'playing', finished: phase === 'finished' }"
        type="button" :disabled="busy || !canWatch" :aria-label="tableLabel + '，' + status" @click="emit('watch')">
        <svg viewBox="0 0 390 108" preserveAspectRatio="none" aria-hidden="true" fill="none" stroke="currentColor" stroke-width=".8">
          <path d="M10 9H380V99H10ZM10 31.5H380M10 54H380M10 76.5H380M10 31.5L77 76.5M10 76.5L77 31.5M380 31.5L313 76.5M380 76.5L313 31.5"/>
          <path v-for="n in 4" :key="n" :d="`M${10 + n * 33.5} 9V99 M${380 - n * 33.5} 9V99`"/>
        </svg>
        <span class="table-plaque">
          <strong class="table-number">{{ tableLabel }}</strong>
          <span class="table-state"><i></i>{{ status }}</span>
        </span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.game-table-scene{
  --red:#a84131;--black:#314449;
  padding:13px;border:1px solid #deceb6;border-radius:17px;
  background:linear-gradient(110deg,#fffcf5,#faf5eb);
  box-shadow:0 5px 15px #54331509,0 2px 2px #54331508,inset 0 1px #fff;
}
.invited-table{border-color:#b47e45;box-shadow:0 0 0 3px #ad784f24}
.game-table-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(220px,1.9fr) minmax(0,1fr);gap:10px}
.game-table-seat,.game-table-center{min-width:0;border:0;border-radius:10px;transition:background .18s,box-shadow .18s,transform .18s}
.game-table-seat{
  --ink:var(--red);display:flex;align-items:center;justify-content:center;gap:14px;
  padding:12px 5px;background:transparent;color:var(--ink);
}
.game-table-seat.black{--ink:var(--black);grid-column:3;grid-row:1}
.game-table-seat:enabled:hover,.game-table-seat:focus-visible{background:color-mix(in srgb,var(--ink) 8%,transparent)}
.game-table-seat:disabled,.game-table-center:disabled{opacity:1;cursor:default}
.game-table-seat:enabled:hover .game-avatar-frame{transform:translateY(-3px)}
.game-avatar-frame{
  position:relative;display:grid;place-items:center;flex:0 0 auto;width:54px;aspect-ratio:1;border-radius:50%;
  font:700 25px/1 KaiTi,STKaiti,serif;color:#fff7df;background:linear-gradient(150deg,#ffffff25,transparent 65%),var(--ink);
  box-shadow:0 3px 0 color-mix(in srgb,var(--ink) 75%,#1f140e),0 6px 8px #4729142a;
  outline:1px solid #ffefd699;outline-offset:-5px;transition:transform .18s;
}
.game-avatar-frame i{
  position:absolute;bottom:-2px;right:-4px;display:grid;place-items:center;width:21px;height:21px;
  background:#fffaf0;border:1px solid #dfcfb5;border-radius:50%;font:600 16px/1 Arial;color:var(--ink);
}
.occupied .game-avatar-frame{outline:0;box-shadow:0 0 0 2px var(--ink);overflow:hidden}
.game-avatar-frame img{width:100%;height:100%;object-fit:cover}
.seat-copy{min-width:0;display:grid;gap:5px;text-align:left}
.seat-copy strong,.seat-copy small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.seat-copy strong{font:700 16px/1.4 "Songti SC",SimSun,serif}
.seat-copy small{font-size:11px;color:#796959}
.game-table-center{
  position:relative;grid-column:2;grid-row:1;display:grid;place-items:center;min-height:108px;
  background:repeating-linear-gradient(1deg,#87450006 0 1px,transparent 1px 5px),linear-gradient(110deg,#e4bc80,#f6dfb4 45%,#e5bf86);
  box-shadow:inset 0 0 0 1px #be9158,inset 0 0 0 4px #fff2da44,inset 0 -4px 9px #76481620;
}
.game-table-center svg{position:absolute;inset:0;width:100%;height:100%;color:#875a2f65;pointer-events:none}
.table-plaque{
  position:relative;display:grid;place-content:center;gap:7px;min-width:110px;padding:8px 16px;
  background:#f8e5c2;outline:1px solid #a87640;outline-offset:3px;border-radius:4px;
  box-shadow:0 0 0 7px #efd4a6;
}
.table-number{color:#543823;font:700 22px/1.1 "Songti SC",SimSun,serif;letter-spacing:2px}
.table-state{display:flex;align-items:center;justify-content:center;gap:6px;font-size:12px;color:#725332}
.table-state i{width:5px;height:5px;border-radius:50%;background:currentColor}
.game-table-center:enabled:hover{transform:translateY(-2px);box-shadow:0 4px 12px #54331524,inset 0 0 0 2px #ae7846}
.game-table-center:enabled .table-state{color:#1d654e;font-weight:700}
.game-table-center.active .table-plaque{background:#fff6e2;outline-color:#86602f}
@media(max-width:830px){
  .game-table-seat{flex-direction:column;gap:8px;padding:6px 0}
  .seat-copy{text-align:center;max-width:100%;gap:2px}
  .game-avatar-frame{width:46px;font-size:22px}
  .seat-copy strong{font-size:14px}
  .game-table-row{grid-template-columns:minmax(0,1fr) minmax(122px,1.8fr) minmax(0,1fr);gap:5px}
}
@media(max-width:540px){
  .game-table-scene{padding:10px 5px;border-radius:13px}
  .game-table-row{grid-template-columns:minmax(0,1fr) minmax(105px,1.65fr) minmax(0,1fr)}
  .game-table-center{min-height:95px}
  .table-plaque{min-width:0;padding:7px 9px;gap:6px}
  .table-number{font-size:17px;letter-spacing:1px}
  .table-state{font-size:11px;gap:4px}
  .seat-copy strong{font-size:13px}
  .game-avatar-frame{width:43px}
  .game-avatar-frame i{width:17px;height:17px;font-size:13px}
}
</style>
