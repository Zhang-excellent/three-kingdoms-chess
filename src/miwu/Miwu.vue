<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { ORDER, PLAYERS, pieceName, type Faction, type Point } from '../game.ts';
import { MIWU_RULES_VERSION, newMiwuGame } from './rules.ts';
import { useRoom } from './useRoom.ts';
import FogBoard from './FogBoard.vue';

const { room, nickname, connected, takenOver, sending, sound, toggleSound, message, notify, sit, send, connect } = useRoom();
const rules = ref<HTMLDialogElement>();
const confirmBox = ref<HTMLDialogElement>();
const confirmation = ref<'resign' | 'leave'>('resign');
const flipped = ref(false);
const cursor = ref(0);
const now = ref(Date.now());
const timer = window.setInterval(() => now.value = Date.now(), 1000);
onUnmounted(() => clearInterval(timer));
const me = computed(() => room.value?.me ?? null);
const mySeat = computed(() => me.value && room.value?.seats[me.value]);
const active = computed(() => room.value?.phase === 'playing');
const ended = computed(() => room.value?.phase === 'finished');
const alive = computed(() => me.value && active.value && !room.value?.eliminated.includes(me.value));
const myTurn = computed(() => !!alive.value && me.value === room.value?.turn && !room.value?.draw);
const available = computed(() => connected.value && !sending.value);
const seats = computed(() => ORDER.filter(f => room.value?.seats[f]));
const title = computed(() => {
  const r = room.value;
  if (!r || !connected.value) return '正在连接棋桌';
  if (r.result) return { wei: '曹操获胜', alliance: '孙刘联盟获胜', draw: '本局和棋' }[r.result];
  if (!r.me) return active.value ? '对局进行中' : '选择阵营';
  if (!active.value) return mySeat.value?.ready ? '等待其他人准备' : '准备开局';
  if (!alive.value) return '本方已出局';
  if (r.draw) return PLAYERS[r.draw.by].name + ' 提出和棋';
  return myTurn.value ? '轮到你行棋' : '轮到' + PLAYERS[r.turn!].name + '行棋';
});
const subtitle = computed(() => {
  const r = room.value;
  if (!r) return '';
  if (ended.value) {
    if (r.mvp) return 'MVP · ' + PLAYERS[r.mvp].name + ' 亲取两将';
    if (r.result === 'draw') return '存活各方一致同意和棋';
    const event = r.replay?.events.at(-1);
    if (event?.step === r.step && event.faction) {
      const reason = event.cause === 'timeout' ? '断线超时' : event.cause === 'exit' ? '离开棋桌'
        : event.type === 'elimination' ? '无棋可走' : '认输';
      return PLAYERS[event.faction].name + reason + '，对局结束';
    }
    const last = r.replay?.history.at(-1);
    return last?.captured?.kind === 'king'
      ? PLAYERS[last.faction].name + '用' + pieceName(last) + '拿下' + pieceName(last.captured) : '迷雾已散，可复盘全局';
  }
  if (!active.value) return me.value ? '三方准备就绪后自动开局' : '曹操独战孙刘联盟';
  if (!me.value) return '为保护视野，本局不开放旁观';
  if (!alive.value) return '等待盟友决胜，终局揭晓全盘';
  if (r.draw) return '存活各方一致同意后和棋';
  return me.value === 'wei' ? '拿下孙权和刘备即可获胜' : '拿下曹操，孙刘共同获胜';
});
function status(f: Faction) {
  const seat = room.value?.seats[f];
  if (active.value && room.value?.eliminated.includes(f)) return '已出局';
  if (!seat) return me.value ? '空位' : '入座';
  if (seat.offlineUntil) return '离线 ' + Math.max(0, Math.ceil((seat.offlineUntil - now.value) / 1000)) + 's';
  if (active.value) {
    if (room.value?.draw) return room.value.draw.votes.includes(f) ? '同意' : '待表决';
    return room.value?.turn === f ? '行棋中' : '等待';
  }
  return seat.ready ? '已准备' : '未准备';
}
function seatLabel(f: Faction) {
  const name = room.value?.seats[f]?.name;
  return name && name !== PLAYERS[f].name ? name : f === 'wei' ? '独战' : '孙刘联盟';
}
watch(me, f => flipped.value = !!f && f !== 'wei');
watch([ended, active, me], () => {
  cursor.value = room.value?.step ?? 0;
  confirmBox.value?.close();
});
function move(pieceId: string, to: Point) {
  if (myTurn.value) send({ type: 'move', step: room.value!.step, pieceId, to });
}
function ask(type: 'resign' | 'leave') {
  if (type === 'leave' && !alive.value) return send({ type });
  confirmation.value = type;
  confirmBox.value?.showModal();
}
async function invite() {
  const url = location.origin + '/miwu/';
  try { await navigator.clipboard.writeText(url); notify('已复制棋桌链接，发给两位朋友即可'); }
  catch { window.prompt('复制棋桌链接，邀请朋友入座', url); }
}
const board = computed(() => {
  const r = room.value;
  if (!r?.replay || cursor.value >= r.step) return r?.board;
  const { history, events } = r.replay;
  let pieces = newMiwuGame().pieces;
  for (const m of history.slice(0, cursor.value)) {
    pieces = pieces.filter(p => p.id !== m.captured?.id && !m.eliminated.includes(p.faction));
    const piece = pieces.find(p => p.id === m.pieceId);
    if (piece) Object.assign(piece, m.to);
  }
  for (const event of events) {
    if (event.step <= cursor.value && (event.type === 'resign' || event.type === 'elimination'))
      pieces = pieces.filter(p => p.faction !== event.faction);
  }
  return { ...r.board, pieces, lastMove: history[cursor.value - 1] ?? null };
});
const recordLabel = computed(() => {
  const m = board.value?.lastMove;
  const point = (p: Point) => `(${p.x + 1}, ${p.y + 1})`;
  return m ? PLAYERS[m.faction].nation + pieceName(m) + ' ' + point(m.from) + ' → ' + point(m.to)
    + (m.captured ? ' 吃' + PLAYERS[m.captured.faction].nation + pieceName(m.captured) : '') : '开局';
});
function download() {
  const r = room.value!;
  if (!r.replay) return;
  const record = { rules: MIWU_RULES_VERSION, round: r.round, initial: newMiwuGame().pieces, ...r.replay, result: r.result, mvp: r.mvp };
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' }));
  link.download = `迷雾三国-第${r.round}局.json`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 3000);
}
</script>

<template>
  <header>
    <h1><span class="seal">弈</span>迷雾三国象棋</h1>
    <nav>
      <button class="icon" :aria-label="sound ? '关闭音效' : '开启音效'" :aria-pressed="sound" @click="toggleSound">
        <svg viewBox="0 0 24 24"><path d="M3 9h4l5-4v14l-5-4H3Z"/><path v-if="sound" d="M16 8q4 4 0 8m3-11q7 7 0 14"/><path v-else d="m16 9 6 6m0-6-6 6"/></svg>
      </button>
      <button @click="rules?.showModal()">规则</button>
      <button class="share" @click="invite"><svg viewBox="0 0 24 24"><path d="M12 15V3m-5 5 5-5 5 5M4 12v8h16v-8"/></svg>邀请<span>好友</span></button>
    </nav>
  </header>

  <main v-if="room && board" :data-me="me" :data-phase="room.phase" :data-step="room.step"
    :data-turn="room.turn" :data-result="room.result">
    <section class="playfield">
      <div class="board-bar">
        <span class="viewpoint">
          <i :class="['light', { offline: !connected }]"></i>
          {{ !connected ? '正在重连' : ended ? '全局复盘' : me ? PLAYERS[me].name + '视野' : active ? '迷雾棋桌' : '曹操视野预览' }}
        </span>
        <span v-if="active || ended">第 {{ room.round }} 局 · {{ (ended ? cursor : room.step) || '开局' }}{{ (ended ? cursor : room.step) ? ' 手' : '' }}</span>
        <button v-if="me || !active" @click="flipped = !flipped">
          <svg viewBox="0 0 24 24"><path d="M4 9a8 8 0 0 1 14-3l2 3m0-5v5h-5M20 15a8 8 0 0 1-14 3l-2-3m0 5v-5h5"/></svg>翻转
        </button>
      </div>
      <FogBoard v-bind="board" :flipped="flipped" :faction="me" :interactive="myTurn && available" @move="move"/>
    </section>

    <aside>
      <section class="panel" :class="{ current: myTurn }">
        <div class="headline">
          <div aria-live="polite"><h2>{{ title }}</h2><p>{{ subtitle }}</p></div>
          <span v-if="!active && !ended" class="count">{{ seats.length }} / 3</span>
          <span v-else-if="me" class="emblem" :style="{color: PLAYERS[me].color}">{{ PLAYERS[me].nation }}</span>
        </div>
        <label v-if="!me && !active" class="nickname">昵称
          <input v-model="nickname" maxlength="12" autocomplete="nickname" placeholder="选填，默认使用主公名">
        </label>
        <div class="roster">
          <button v-for="f in ORDER" :key="f" :data-sit="f" :style="{ '--country': PLAYERS[f].color }"
            :class="{ mine: f === me, turn: room.turn === f, out: active && room.eliminated.includes(f) }"
            :disabled="!!me || !!room.seats[f] || active || !available" @click="sit(f)">
            <strong>{{ PLAYERS[f].nation }}</strong>
            <span class="identity"><b>{{ PLAYERS[f].name }}<small v-if="f === me">我</small></b>
              <span>{{ seatLabel(f) }}</span>
            </span>
            <span class="status" :class="{ ready: room.seats[f]?.ready }">{{ status(f) }}</span>
          </button>
        </div>
        <section v-if="ended" class="replay">
          <div><span>{{ recordLabel }}</span><button @click="download">导出棋谱</button></div>
          <div v-if="room.step">
            <button aria-label="上一手" :disabled="!cursor" @click="cursor--">‹</button>
            <input v-model.number="cursor" aria-label="复盘进度" type="range" min="0" :max="room.step">
            <button aria-label="下一手" :disabled="cursor >= room.step" @click="cursor++">›</button>
          </div>
        </section>
        <div v-if="me" class="actions">
          <template v-if="!active">
            <button data-ready class="primary" :class="{ muted: mySeat?.ready }" :disabled="!available"
              @click="send({ type: 'ready', ready: !mySeat?.ready })">
              {{ mySeat?.ready ? '取消准备' : ended ? '再来一局' : '准备' }}
            </button>
          </template>
          <template v-else-if="alive">
            <template v-if="room.draw && !room.draw.votes.includes(me)">
              <button data-agree class="primary" :disabled="!available" @click="send({ type: 'vote', agree: true })">同意和棋</button>
              <button :disabled="!available" @click="send({ type: 'vote', agree: false })">拒绝</button>
            </template>
            <template v-else>
              <button data-offer :disabled="!room.canOffer || !available" @click="send({ type: 'offer' })">{{ room.draw ? '等待表决' : '提和' }}</button>
              <button :disabled="!available" @click="ask('resign')">认输</button>
            </template>
          </template>
          <button :disabled="!available" @click="ask('leave')">{{ active ? '离开' : '离座' }}</button>
        </div>
      </section>
    </aside>
  </main>
  <div v-else class="connecting">
    {{ takenOver ? '席位已在另一个窗口恢复' : '正在连接棋桌…' }}
    <button v-if="takenOver" @click="connect">重新连接</button>
  </div>
  <div v-if="message" class="toast" role="status">{{ message }}</div>

  <dialog ref="rules" @click.self="rules?.close()">
    <article>
      <h2>迷雾三国象棋</h2>
      <h3>孙刘同胜负</h3>
      <p>曹操先走，接着是刘备、孙权，出局者跳过。曹操出局，孙刘一同获胜，即使其中一人已出局。孙刘都出局，曹操获胜。</p>
      <p>孙刘可以互吃，包括主公。刘备或孙权亲手吃掉另外两位主公，获得本局 MVP。</p>
      <h3>各看各的战场</h3>
      <p>只能看到自己的棋子及它们可走、可吃的交叉点。盟友不共享视野。点选己子，圆点可走，红圈可吃。炮隔一子能看到可吃的目标。</p>
      <h3>主公和士都能过河</h3>
      <p>曹操的两个相位各放一仕，魏共四仕，蜀吴各两士。三位主公全盘横竖一步，仕、士全盘斜一步。锋向前一步或两步，向后或左右一步，不能跳子。其余沿用象棋走法，首手可用炮。</p>
      <p>不强制应将，无对面笑。吃掉主公、无棋可走、认输、主动离开或断线满 60 秒，均清空该国棋子。存活各方一致同意可和棋。终局后才能看全盘和完整棋谱。</p>
      <button class="primary" @click="rules?.close()">知道了</button>
    </article>
  </dialog>
  <dialog ref="confirmBox">
    <article>
      <h2>{{ confirmation === 'resign' ? '确认认输？' : '确认离开？' }}</h2>
      <p>本方将立即出局并撤走全部棋子。{{ me === 'wei' ? '孙刘联盟获胜。' : '若盟友仍在场，盟友可以继续争胜。' }}</p>
      <div class="actions">
        <button @click="confirmBox?.close()">取消</button>
        <button class="danger" :disabled="!available" @click="send({ type: confirmation }); confirmBox?.close()">确认{{ confirmation === 'resign' ? '认输' : '离开' }}</button>
      </div>
    </article>
  </dialog>
</template>
