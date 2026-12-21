<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { PLAYERS, pieceName, type Faction, type MoveRecord, type Piece, type Point } from '../game.ts';
import { boardPoint } from '../board-view.ts';

const props = defineProps<{
  pieces: Piece[];
  visible: Point[];
  moves: Record<string, Point[]>;
  lastMove: MoveRecord | null;
  flipped: boolean;
  interactive: boolean;
  faction: Faction | null;
}>();
const emit = defineEmits<{ move: [pieceId: string, to: Point] }>();
const selected = ref<string | null>(null);
watch([() => props.interactive, () => props.faction], () => { selected.value = null; });

const uid = useId();
const paint = (name: string) => `url(#${uid}-${name})`;
const key = ({ x, y }: Point) => y * 9 + x;
const px = (x: number) => 46 + x * 56;
const py = (y: number) => 48 + y * 56;
const display = (p: Point) => boardPoint(p, props.flipped);
const light = computed(() => props.visible.map(display));
const trail = computed(() => props.lastMove && {
  from: display(props.lastMove.from), to: display(props.lastMove.to),
});

// Only the server can resolve a blocked horse leg or a cannon screen in the fog.
const cells = computed(() => {
  const visible = new Set(props.visible.map(key));
  const pieces = new Map(props.pieces.map(p => [key(p), p]));
  const targets = new Set((selected.value && props.moves[selected.value] || []).map(key));
  return Array.from({ length: 90 }, (_, index) => {
    const point = boardPoint({ x: index % 9, y: Math.floor(index / 9) }, props.flipped);
    const id = key(point);
    const piece = visible.has(id) ? pieces.get(id) : undefined;
    const own = piece?.faction === props.faction;
    const target = visible.has(id) && targets.has(id);
    const what = piece ? PLAYERS[piece.faction].nation + '方' + pieceName(piece) : visible.has(id) ? '空位' : '迷雾';
    const action = target ? (piece ? '可吃' : '可走到') : '';
    return { id, point, piece, own, target, label: `${action}${what}，第${point.x + 1}路第${point.y + 1}线` };
  });
});
function choose(cell: typeof cells.value[number]) {
  if (!props.interactive || !props.faction) return;
  if (cell.own && cell.piece) {
    selected.value = selected.value === cell.piece.id ? null : cell.piece.id;
    return;
  }
  if (cell.target && selected.value) emit('move', selected.value, cell.point);
  selected.value = null;
}
</script>

<template>
  <div class="fog-board" role="group" :aria-label="`迷雾三国棋盘，${flipped ? '孙刘' : '曹操'}视角`"
    @keydown.esc="selected = null">
    <svg viewBox="0 0 540 600" aria-hidden="true">
      <defs>
        <linearGradient :id="uid + '-wood'" x2=".7" y2="1">
          <stop stop-color="#eac28b"/><stop offset=".4" stop-color="#f8e2b5"/><stop offset="1" stop-color="#dfb47a"/>
        </linearGradient>
        <pattern :id="uid + '-grain'" width="540" height="67" patternUnits="userSpaceOnUse">
          <path d="M0 4Q96 11 252 4T540 6M0 12Q230 8 322 16T540 12M0 22Q220 17 272 24T540 21M0 31Q91 27 243 33T540 31M0 53Q128 62 269 54T540 52M0 63H540"
            fill="none" stroke="#78411b" stroke-opacity=".065"/>
          <path d="M0 25Q116 20 205 25T540 28M0 44Q213 40 270 46T540 42" fill="none" stroke="#fff" stroke-opacity=".13" stroke-width="2"/>
        </pattern>
        <linearGradient :id="uid + '-ink'" x2=".4" y2="1">
          <stop stop-color="#213c45"/><stop offset=".42" stop-color="#486367"/><stop offset="1" stop-color="#1e373c"/>
        </linearGradient>
        <radialGradient :id="uid + '-haze'">
          <stop stop-color="#eef4dc" stop-opacity=".33"/><stop offset="1" stop-color="#eaf2e4" stop-opacity="0"/>
        </radialGradient>
        <g :id="uid + '-landscape'">
          <path fill="#c5dbd3" opacity=".105" d="M0 134L29 116L41 119L72 92L91 104L114 93L150 117L191 99L208 83L223 85L270 47L310 78L333 74L363 91L414 49L439 60L493 22L540 51V235H0Z"/>
          <path fill="#152e33" opacity=".37" d="M0 79L31 92L65 81L89 111L100 106L153 147L175 140L202 157L246 137L261 140L311 106L351 121L371 110L395 116L430 84L451 91L502 63L540 75V235H0Z"/>
          <ellipse cx="189" cy="148" rx="290" ry="37" :fill="paint('haze')"/>
          <ellipse cx="465" cy="97" rx="280" ry="44" :fill="paint('haze')"/>
          <ellipse cx="300" cy="184" rx="345" ry="24" :fill="paint('haze')"/>
          <path d="M86 164h97m-34 6h118m93-63h104m-42 6h67M21 132h86" stroke="#fff4cf" stroke-width="2" opacity=".16"/>
        </g>
        <filter :id="uid + '-soft'" filterUnits="userSpaceOnUse" x="0" y="0" width="540" height="600">
          <feGaussianBlur stdDeviation="8"/>
        </filter>
        <mask :id="uid + '-veil'" maskUnits="userSpaceOnUse" x="0" y="0" width="540" height="600">
          <rect width="540" height="600" fill="white"/>
          <g v-if="light.length" :filter="paint('soft')" fill="black">
            <circle v-for="p in light" :key="key(p)" :cx="px(p.x)" :cy="py(p.y)" r="36"/>
          </g>
        </mask>
        <clipPath :id="uid + '-edge'"><rect x="11" y="11" width="518" height="578" rx="6"/></clipPath>
        <g :id="uid + '-grid'">
          <g stroke="currentColor" fill="none" stroke-width="1.3">
            <rect x="40" y="42" width="460" height="516" stroke-width="2.5"/>
            <rect x="46" y="48" width="448" height="504"/>
            <path v-for="n in 8" :key="'h'+n" :d="`M46 ${py(n)}h448`"/>
            <path v-for="n in 7" :key="'v'+n" :d="`M${px(n)} 48v224m0 56v224`"/>
            <g v-for="n in [2,3,6,7]" :key="n">
              <path v-for="file in (n === 2 || n === 7 ? [1,7] : [0,2,4,6,8])" :key="file"
                :transform="`translate(${px(file)} ${py(n)})`"
                :d="(file ? 'M-12 -4H-4V-12M-12 4H-4V12' : '') + (file < 8 ? 'M12 -4H4V-12M12 4H4V12' : '')"/>
            </g>
          </g>
          <g fill="currentColor" text-anchor="middle">
            <text v-for="n in 9" :key="'x'+n" :x="px(n-1)" y="22" font-size="12">{{ flipped ? 10-n : n }}</text>
            <text v-for="n in 10" :key="'y'+n" x="18" :y="py(n-1)+4" font-size="12">{{ flipped ? 11-n : n }}</text>
          </g>
        </g>
      </defs>

      <rect width="540" height="600" rx="16" fill="#895532"/>
      <rect x="3" y="3" width="534" height="594" rx="13" fill="#b07946" stroke="#e8ba7b" stroke-width="2"/>
      <rect x="8" y="8" width="524" height="584" rx="8" fill="#714424"/>
      <g :clip-path="paint('edge')">
        <rect width="540" height="600" :fill="paint('wood')"/>
        <rect width="540" height="600" :fill="paint('grain')"/>
        <use :href="'#'+uid+'-grid'" color="#80502c"/>
        <g v-if="light.length < 90" :mask="paint('veil')">
          <rect width="540" height="600" :fill="paint('ink')"/>
          <use :href="'#'+uid+'-landscape'" y="13"/>
          <use :href="'#'+uid+'-landscape'" transform="translate(540 202) scale(-1 1)"/>
          <use :href="'#'+uid+'-landscape'" y="382"/>
          <use :href="'#'+uid+'-grid'" color="#e1e7d6" opacity=".52"/>
        </g>
        <g class="river" text-anchor="middle" fill="#72502d" stroke="#ffe9bf" stroke-width="2" paint-order="stroke">
          <text x="158" y="310">{{ flipped ? '秦 岭' : '淮 河' }}</text>
          <text x="382" y="310">{{ flipped ? '淮 河' : '秦 岭' }}</text>
        </g>
      </g>
      <g v-if="trail" fill="none" stroke="#006b78" stroke-width="3">
        <line :x1="px(trail.from.x)" :y1="py(trail.from.y)" :x2="px(trail.to.x)" :y2="py(trail.to.y)" stroke-dasharray="6 6"/>
        <rect :x="px(trail.from.x)-14" :y="py(trail.from.y)-14" width="28" height="28" rx="4" fill="#e3fbf4" fill-opacity=".6"/>
        <circle :cx="px(trail.to.x)" :cy="py(trail.to.y)" r="26"/>
      </g>
    </svg>

    <div class="points">
      <button v-for="cell in cells" :key="cell.id" type="button" :data-x="cell.point.x" :data-y="cell.point.y"
        :class="{ selected: selected === cell.piece?.id, target: cell.target, own: cell.own }"
        :aria-label="cell.label" :aria-pressed="cell.own ? selected === cell.piece?.id : undefined"
        :disabled="!interactive" :tabindex="cell.own || cell.target ? 0 : -1" @click="choose(cell)">
        <span v-if="cell.piece" class="piece" :class="[cell.piece.faction, { lord: cell.piece.kind === 'king' }]">
          {{ cell.piece.kind === 'king' ? PLAYERS[cell.piece.faction].initial : pieceName(cell.piece) }}
        </span>
        <span v-else-if="cell.target" class="dot"/>
      </button>
    </div>
  </div>
</template>

<style scoped>
.fog-board {
  position: relative;
  width: 100%;
  max-width: 100%;
  aspect-ratio: 9/10;
  container-type: inline-size;
  user-select: none;
  touch-action: manipulation;
  -webkit-user-select: none;
  -webkit-tap-highlight-color: transparent;
  border-radius: 3%;
  box-shadow: 0 3px #674125, 0 12px 25px #3e301b2e;
  font-family: "STKaiti", "KaiTi", "Kaiti SC", "Songti SC", "SimSun", serif;
}
.fog-board svg { display: block; width: 100%; height: 100%; pointer-events: none; }
.river { font-size: 30px; letter-spacing: 4px; }
/* Each button covers one 56 × 56 area of the 540 × 600 playing surface. */
.points {
  position: absolute;
  inset: 3.333333%;
  display: grid;
  grid-template: repeat(10, 1fr) / repeat(9, 1fr);
}
.points button {
  all: unset;
  display: grid;
  place-items: center;
  min-width: 0;
  min-height: 0;
  position: relative;
  border-radius: 50%;
}
.points button:is(.own, .target):enabled { cursor: pointer; }
.points button:focus-visible { outline: 2px solid #0759ae; outline-offset: -1px; z-index: 1; }
.piece {
  display: grid;
  place-items: center;
  width: 84%;
  aspect-ratio: 1;
  position: relative;
  border-radius: 50%;
  color: #fff6db;
  font-size: 5.9cqi;
  font-weight: 700;
  line-height: 1;
  background: radial-gradient(circle at 38% 18%, var(--light), var(--dark) 98%);
  box-shadow: 0 0 0 .23cqi var(--dark), 0 .55cqi 0 var(--dark), 0 .8cqi 1.1cqi #30160373, inset 0 .24cqi .4cqi #ffaa;
  text-shadow: 0 .18cqi .18cqi #0006;
  pointer-events: none;
}
.wei { --light: #c44f3c; --dark: #85271b; }
.shu { --light: #46515a; --dark: #141d24; }
.wu { --light: #30875e; --dark: #115039; }
.piece::before {
  content: "";
  position: absolute;
  inset: 7%;
  border-radius: 50%;
  border: max(.17cqi, 1px) solid #fff3d698;
}
.piece.lord { color: #ffe099; }
.lord::before { border: .53cqi double #ffdf95; inset: 5%; }
.selected .piece {
  transform: translateY(-3%);
  outline: .52cqi solid #fff2a4;
  box-shadow: 0 0 0 .93cqi #995816, 0 .7cqi 1.4cqi #49310a70;
}
.target .piece::after {
  content: "";
  position: absolute;
  inset: -10%;
  border-radius: 50%;
  border: .57cqi dashed #cd2e17;
  box-shadow: inset 0 0 0 .25cqi #fff3db;
}
.dot {
  width: 25%;
  aspect-ratio: 1;
  background: #0d665e;
  border-radius: 50%;
  box-shadow: 0 0 0 .35cqi #fff8d9, 0 .3cqi .7cqi #39240e7d;
}
@media (hover: hover) {
  .points button:is(.own, .target):enabled:hover .piece { filter: brightness(1.15); }
  .points button.target:hover .dot { transform: scale(1.25); }
}
</style>
