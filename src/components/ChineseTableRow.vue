<script setup lang="ts">
import { computed } from 'vue';
import { backendAssetUrl } from '../network-config.ts';

type Side = 'red' | 'black';
interface TablePlayer {
  side: Side;
  nickname: string;
  avatar: string | null;
  identity: 'account' | 'guest';
  ready: boolean;
}

const props = defineProps<{
  number: number;
  phase: 'lobby' | 'playing' | 'finished';
  players: TablePlayer[];
  busy: boolean;
}>();
const emit = defineEmits<{ seat: [side: Side]; watch: [] }>();

const guestAvatar = 'images/guest-avatar.svg';
const playerFor = (side: Side) => props.players.find(player => player.side === side);
const avatarFor = (side: Side) => {
  const player = playerFor(side);
  return player ? backendAssetUrl(player.avatar) || guestAvatar : null;
};
const canWatch = computed(() => !props.busy && props.phase !== 'lobby');
const seatLabel = (side: Side) => {
  const player = playerFor(side);
  return `${side === 'red' ? '红方' : '黑方'}席位：${player?.nickname ?? '空位'}`;
};
</script>

<template>
  <div class="chinese-table-row" :class="[phase, { busy }]">
    <button v-for="side in (['red', 'black'] as const)" :key="side" type="button"
      class="game-table-seat" :class="[side, { occupied: !!playerFor(side) }]"
      :disabled="busy || phase !== 'lobby' || !!playerFor(side)"
      :aria-label="seatLabel(side)" :title="playerFor(side)?.nickname ?? (side === 'red' ? '红方空位' : '黑方空位')"
      @click="emit('seat', side)">
      <img v-if="avatarFor(side)" :src="avatarFor(side)!" alt="">
      <span v-else class="table-avatar-placeholder" aria-hidden="true"></span>
    </button>

    <button class="game-table-center" type="button" :class="{ active: phase === 'playing', finished: phase === 'finished' }"
      :disabled="!canWatch" :aria-label="`${number} 号桌${canWatch ? '，点击观战' : '，等待入座'}`" @click="emit('watch')">
      <span class="table-number">{{ number }}</span>
    </button>
  </div>
</template>

<style scoped>
.chinese-table-row{display:grid;grid-template-columns:66px minmax(0,1fr) 66px;align-items:center;gap:14px;padding:12px 18px;border:1px solid #cdbb9f;border-radius:16px;background:linear-gradient(145deg,#f7f0e3,#eadcc3);box-shadow:0 14px 34px #5943231a}
.game-table-seat{display:grid;place-items:center;width:66px;height:66px;padding:4px;border:2px solid #cbbba3;border-radius:12px;background:linear-gradient(155deg,#f5efe4,#e5dac8);overflow:hidden;transition:transform .16s ease,border-color .16s ease,box-shadow .16s ease}
.game-table-seat:not(:disabled):hover{transform:translateY(-1px);border-color:#9f7c48;box-shadow:0 7px 16px #59432318}
.game-table-seat.occupied{border-color:#b89a72;background:#f1e5d3;cursor:default}
.game-table-seat.red{grid-column:1;grid-row:1}
.game-table-seat.black{grid-column:3;grid-row:1}
.game-table-center{grid-column:2;grid-row:1}
.game-table-seat img{width:100%;height:100%;object-fit:cover;border-radius:7px}
.table-avatar-placeholder{position:relative;width:34px;height:40px;border-radius:48% 48% 40% 40%;background:#b9ab99;opacity:.8}
.table-avatar-placeholder::before{content:"";position:absolute;left:50%;top:-18px;width:24px;height:24px;border-radius:50%;background:inherit;transform:translateX(-50%)}
.game-table-center{position:relative;display:grid;place-items:center;height:78px;min-width:0;border:2px solid #b9945c;border-radius:10px;background:linear-gradient(145deg,#dfc79d,#cfb184);box-shadow:inset 0 0 0 3px #f8eedb66,0 5px 12px #6b4f2720;color:#8a6332;overflow:hidden}
.game-table-center::before{content:"";position:absolute;width:58px;height:58px;border:2px solid #a985522e;border-radius:50%}
.game-table-center:disabled{cursor:default;opacity:.9}
.game-table-center.active{border-color:#a9763f;box-shadow:inset 0 0 0 3px #fff4dd66,0 0 0 3px #a9763f26,0 8px 18px #6b4f2724}
.game-table-center.finished{opacity:.72}
.game-table-center:not(:disabled):hover{border-color:#8f6634;background:linear-gradient(145deg,#e5cfaa,#d6bb90)}
.table-number{position:relative;z-index:1;font:700 34px/1 "Songti SC","SimSun",serif;color:#9b753f;opacity:.85}
@media(max-width:640px){
  .chinese-table-row{grid-template-columns:54px minmax(0,1fr) 54px;gap:10px;padding:9px 12px;border-radius:13px}
  .game-table-seat{width:54px;height:54px;border-radius:10px}
  .table-avatar-placeholder{width:27px;height:32px}
  .table-avatar-placeholder::before{top:-14px;width:19px;height:19px}
  .game-table-center{height:64px}
  .game-table-center::before{width:46px;height:46px}
  .table-number{font-size:27px}
}
</style>
