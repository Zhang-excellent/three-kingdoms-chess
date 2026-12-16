<script setup lang="ts">
import { computed } from 'vue';
import { ORDER, PLAYERS } from '../game.ts';
import type { RoomPhase } from '../online.ts';

const props = defineProps<{
  hasRoom: boolean;
  roomCode: string | null;
  roomPhase: RoomPhase | null;
}>();
const emit = defineEmits<{
  lobby: [];
  friends: [];
  other: [];
  local: [];
  resume: [];
}>();
const resumeLabel = computed(() => props.roomPhase === 'lobby' ? '返回房间' : '返回对局');
</script>

<template>
  <main class="home-page">
    <section class="home-hero">
      <svg class="mountains" viewBox="0 0 1200 420" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
        <defs>
          <linearGradient id="mist-fill" x2="0" y2="1">
            <stop stop-color="#879080" stop-opacity=".45"/><stop offset="1" stop-color="#c8c7ad" stop-opacity=".04"/>
          </linearGradient>
        </defs>
        <circle cx="625" cy="173" r="49" fill="#c9704e" opacity=".63"/>
        <g fill="url(#mist-fill)">
          <path d="M0 347 55 325 120 340 265 323 300 329 391 289 414 291 500 249 546 269 613 224 631 232 681 201 707 209 786 166 806 177 863 156 950 214 1049 196 1200 125V420H0Z"/>
          <path d="M155 390 225 364 247 370 305 340 327 345 388 312 430 323 524 264 557 269 579 255 675 296 738 236 789 210 803 216 829 196 918 222 952 259 1003 264 1073 220 1125 233 1200 197V420H155Z"/>
          <path d="M409 404 514 344 564 332 595 295 632 288 656 269 687 275 704 262 748 285 789 270 870 319 1006 270 1088 318 1154 244 1173 248 1200 220V420H409Z"/>
        </g>
        <path fill="#506e62" opacity=".17" d="M0 352 37 359 77 391 118 386 208 420H0ZM282 420 330 392 378 382 447 358 466 364 504 347 594 380 714 308 810 336 848 313 953 370 1004 363 1093 315 1156 342 1200 299V420Z"/>
        <path d="M366 397h175m-117-9h143m69-28h75m-141 48h180m-151-12h82m-306-3h40" stroke="#fffaef" opacity=".8" stroke-width="3"/>
        <path d="M520 144q8-2 14 5 3-8 13-10m-44 24q6 0 9 4 3-5 10-6m31-38q5-1 9 3 2-5 8-5" fill="none" stroke="#534d3e" stroke-linecap="round" stroke-width="1.7"/>
      </svg>
      <div class="home-hero-copy">
        <h1>三国象棋</h1>
        <p class="home-lead">魏、蜀、吴三方轮流行棋，各自争胜。<br>合作与牵制，由你决定。</p>
        <div v-if="hasRoom" class="home-return-room">
          <div><strong>你的房间还在</strong><span>{{ roomCode ? `房间 ${roomCode}` : '正在恢复房间信息' }}</span></div>
          <button class="primary-button" @click="emit('resume')">{{ resumeLabel }}</button>
        </div>
      </div>
      <div class="home-hero-board" aria-label="三国象棋棋盘预览">
        <svg class="mini-grid" viewBox="0 0 240 270" preserveAspectRatio="none" fill="none" stroke="currentColor" aria-hidden="true">
          <rect width="240" height="270"/>
          <path v-for="n in 8" :key="'r' + n" :d="`M0 ${n * 30}h240`"/>
          <path v-for="n in 7" :key="'c' + n" :d="`M${n * 30} 0v120m0 30v120`"/>
          <path d="M90 0l60 60M90 60l60-60M90 210l60 60M90 270l60-60"/>
        </svg>
        <span class="home-board-label">淮河 · 秦岭</span>
        <span v-for="faction in ORDER" :key="faction" class="home-board-piece" :class="faction">
          {{ PLAYERS[faction].initial }}
        </span>
      </div>
    </section>

    <section class="home-actions" aria-label="游戏入口">
      <button class="home-action-card home-action-lobby" type="button" aria-label="进入公开大厅" @click="emit('lobby')">
        <strong>公开大厅</strong>
      </button>
      <button class="home-action-card home-action-friends" type="button" aria-label="进入好友对战" @click="emit('friends')">
        <strong>好友对战</strong>
      </button>
      <button class="home-action-card home-action-other" type="button" aria-label="进入其他玩法" @click="emit('other')">
        <strong>其他玩法</strong>
      </button>
      <button class="home-action-card home-action-local" type="button" aria-label="进入本地试玩" @click="emit('local')">
        <strong>本地试玩</strong>
      </button>
    </section>

    <p class="home-tagline">一局棋，三方博弈</p>
  </main>
</template>

<style scoped>
.home-page{padding:34px 0 28px}
.home-hero{position:relative;isolation:isolate;overflow:hidden;padding:33px 5%;gap:44px}
.mountains{position:absolute;inset:0;width:100%;height:100%;z-index:-1}
.home-hero-copy{position:relative;justify-self:start}
.home-hero-board{transform:rotate(4deg);background:repeating-linear-gradient(2deg,#964e0806 0 1px,transparent 1px 6px),linear-gradient(138deg,#f8e3b9,#e1b878);border:7px solid #ab7945;box-shadow:0 5px 0 #855633,0 18px 26px #53311733,inset 0 0 0 3px #cc9954}
.mini-grid{position:absolute;inset:7%;width:86%;height:86%;color:#78563387}
.home-hero-board::before{inset:5.6%;border:1px solid #835623}
.home-board-piece{width:19%;height:auto;aspect-ratio:1;transform:translate(-50%,-50%);font-size:clamp(20px,2.4vw,32px)}
.home-board-piece.wei{left:50%;top:83.4%;bottom:auto}
.home-board-piece.shu{left:71.5%;top:16.6%;right:auto}
.home-board-piece.wu{left:28.5%;top:16.6%}
.home-board-label{top:50%;transform:translateY(-50%);font-size:clamp(13px,1.5vw,18px);letter-spacing:4px}
.home-hero h1{margin:0 0 20px}
.home-lead{line-height:2}
.home-return-room{margin-top:24px}
.home-actions{grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin-top:28px}
.home-action-card{
  --home-accent:#a64b3c;
  display:grid;
  place-items:center;
  min-width:0;
  min-height:138px;
  padding:22px 18px;
  border:1px solid #ded2c1;
  border-radius:14px;
  background:#fffdf8;
  color:#40362b;
  text-align:center;
  box-shadow:0 7px 18px #59432308;
  transition:transform .16s ease,border-color .16s ease,box-shadow .16s ease;
}
.home-action-friends{--home-accent:#8c642e}
.home-action-other{--home-accent:#2f735b}
.home-action-local{--home-accent:#3f4852}
.home-action-card strong{
  min-width:0;
  overflow:hidden;
  text-overflow:ellipsis;
  white-space:nowrap;
  color:var(--home-accent);
  font:700 25px/1.25 "Songti SC","SimSun",serif;
  letter-spacing:2.5px;
}
.home-action-card:hover{
  border-color:color-mix(in srgb,var(--home-accent) 45%,#ded2c1);
  background:#fffefa;
  box-shadow:0 10px 22px #59432310;
  transform:translateY(-2px);
}
.home-action-card:active{box-shadow:0 4px 12px #5943230d;transform:translateY(0)}
.home-action-card:focus-visible{outline:2px solid color-mix(in srgb,var(--home-accent) 62%,#8b7655);outline-offset:2px}
.home-tagline{
  width:min(560px,100%);
  margin:30px auto 0;
  padding-top:18px;
  border-top:1px solid #e2d7c8;
  color:#766957;
  font:18px/1.6 "Songti SC","SimSun",serif;
  letter-spacing:4px;
  text-align:center;
}

@media(min-width:901px){
  .home-page{
    --home-space:clamp(20px,10svh - 56px,80px);
    padding-top:var(--home-space);
  }
  .home-hero{min-height:clamp(420px,52svh,min(52vw,660px))}
  .home-hero-board{width:min(100%,clamp(300px,38svh,396px))}
  .home-actions,.home-tagline{margin-top:var(--home-space)}
  .home-action-card{min-height:clamp(114px,15.5svh,172px)}
  .home-tagline{padding-top:clamp(14px,2svh,24px)}
}

@media(max-width:900px){
  .home-page{padding:24px 0}
  .home-hero{min-height:0;padding:40px 32px;gap:28px}
  .home-hero-board{width:min(100%,280px)}
  .home-actions{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
}

@media(max-width:720px){
  .home-page{padding:16px 0 24px}
  .home-hero{padding:19px 18px 22px;gap:14px}
  .home-hero h1{margin:10px 0 14px}
  .home-lead{line-height:1.9}
  .home-hero-board{width:164px;border-width:5px}
  .home-board-piece{font-size:17px}
  .home-board-label{font-size:12px;letter-spacing:2px}
  .home-hero h1{font-size:39px;letter-spacing:5px}
  .home-lead{font-size:14px}
  .mountains{opacity:.55;transform:scaleX(-1)}
  .home-return-room{margin-top:12px;padding:10px 11px}
  .home-actions{gap:9px;margin-top:20px}
  .home-action-card{min-height:95px;padding:14px 8px;border-radius:11px}
  .home-action-card strong{font-size:21px;letter-spacing:1.5px}
  .home-tagline{width:calc(100% - 20px);margin-top:24px;padding-top:16px;font-size:16px;letter-spacing:3px}
}

@media(max-width:360px){
  .home-action-card{padding:14px 8px}
  .home-action-card strong{font-size:17px;letter-spacing:1px}
}
</style>
