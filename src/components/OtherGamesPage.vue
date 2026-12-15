<script setup lang="ts">
const emit = defineEmits<{ five: []; horse: []; chinese: []; mist: []; beast: [] }>();
const games = [
  { key: 'five', name: '五兵联盟', mark: '兵', line: '红方连走两步，以少胜多', enter: () => emit('five') },
  { key: 'horse', name: '马棋', mark: '马', line: '九马齐发，抢占对方帅位', enter: () => emit('horse') },
  { key: 'chinese', name: '中国象棋', mark: '弈', line: '双人对弈 · 四档人机 · 软件大战', enter: () => emit('chinese') },
  { key: 'mist', name: '迷雾象棋', mark: '雾', line: '视野受限，暗中寻将', enter: () => emit('mist') },
  { key: 'beast', name: '斗兽棋', mark: '兽', line: '跨河越陷，攻入兽穴', enter: () => emit('beast') },
] as const;
</script>

<template>
  <main class="other-games-page">
    <header><h1>其他玩法</h1><span>双人对弈</span></header>
    <div class="variant-list">
      <button v-for="game in games" :key="game.key" class="variant-entry" :class="game.key + '-entry'"
        type="button" :aria-label="'进入' + game.name" @click="game.enter">
        <span class="variant-entry-seal" aria-hidden="true">{{ game.mark }}</span>
        <span class="variant-copy"><strong>{{ game.name }}</strong><small>{{ game.line }}</small></span>
        <span v-if="game.key === 'chinese'" class="xiangqi-preview" aria-hidden="true">
          <i>車</i><i>炮</i>
        </span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
          <path d="M3 12h17m-7-7 7 7-7 7"/>
        </svg>
      </button>
    </div>
  </main>
</template>

<style scoped>
.other-games-page{width:min(960px,100%);margin:0 auto;padding:42px 0 62px}
header{display:flex;align-items:center;justify-content:space-between;margin-bottom:24px}
h1{font:700 38px/1.25 "Songti SC",SimSun,serif;letter-spacing:4px;margin:0}
header span{font:16px KaiTi,serif;letter-spacing:3px;color:#806748}
.variant-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
.variant-entry{
  --color:#a34837;position:relative;isolation:isolate;overflow:hidden;
  display:flex;align-items:center;gap:22px;min-height:134px;padding:24px 28px;
  border-radius:15px;border:1px solid #dfd2be;text-align:left;color:#392f26;
  background:linear-gradient(105deg,#fffdf8 15%,color-mix(in srgb,var(--color) 5%,#fffbf3));
  box-shadow:0 5px 15px #53391c09;transition:border-color .2s,transform .2s,box-shadow .2s;
}
.variant-entry:hover{border-color:var(--color);transform:translateY(-2px);box-shadow:0 8px 18px #53391c16}
.variant-entry:focus-visible{outline:3px solid var(--color);outline-offset:2px}
.horse-entry{--color:#336b65}
.mist-entry{--color:#555e75}
.beast-entry{--color:#855737}
.variant-entry-seal{
  display:grid;place-items:center;flex:none;width:56px;height:62px;border-radius:6px;background:var(--color);color:#fff5da;
  font:700 32px/1 STKaiti,KaiTi,serif;outline:1px solid #ffedbe8a;outline-offset:-5px;
  box-shadow:0 3px 0 #493a2930;transform:rotate(-3deg)
}
.variant-copy{display:grid;gap:9px;flex:1}
.variant-copy strong{font:700 26px/1.2 "Songti SC",SimSun,serif;letter-spacing:3px}
.variant-copy small{font-size:13px;line-height:1.6;color:#786856}
.variant-entry svg{width:24px;flex:none;color:var(--color);transition:transform .2s}
.variant-entry:hover svg{transform:translateX(3px)}
.chinese-entry{grid-column:1/-1;--color:#964534;background:linear-gradient(115deg,#25463d,#203634);color:#fff7e5;border-color:#203f35}
.chinese-entry .variant-entry-seal{background:#d7b47a;color:#422d1b;outline-color:#67451c91}
.chinese-entry small,.chinese-entry svg{color:#ebd8ad}
.xiangqi-preview{
  position:absolute;z-index:-1;top:-28px;right:13%;width:250px;height:218px;transform:rotate(-12deg);
  background:linear-gradient(#e3cd8e40 1px,transparent 1px),linear-gradient(90deg,#e3cd8e40 1px,transparent 1px);
  background-size:50px 50px;mask-image:linear-gradient(90deg,transparent,#000 16%,#000 85%,transparent);
}
.xiangqi-preview i{display:grid;place-items:center;position:absolute;left:76px;top:76px;width:49px;height:49px;
  background:#273338;border:2px solid #c6ac7c;outline:1px solid #d6bd91;outline-offset:-6px;
  font:700 24px KaiTi,serif;border-radius:50%;box-shadow:0 5px 12px #14130a47}
.xiangqi-preview i+i{left:176px;top:126px;background:#a74937}
@media(max-width:760px){
  .other-games-page{padding:23px 0 40px}header{margin-bottom:17px}h1{font-size:30px}header span{font-size:14px}
  .variant-list{grid-template-columns:1fr;gap:11px}
  .variant-entry{padding:16px;gap:15px;min-height:96px}
  .variant-entry-seal{width:44px;height:50px;font-size:24px}
  .variant-copy{gap:5px}.variant-copy strong{font-size:21px}.variant-copy small{font-size:12px}
  .variant-entry svg{width:19px}.xiangqi-preview{display:none}
}
</style>
