import type { ChineseEngineTier } from './chinese-chess.ts';

// Keep the order consistent in the human game and the exhibition picker.
export const opponents = {
  grandmaster: { name: '王重阳', avatar: 'images/wang-chongyang.png?v=2', level: '绝顶' },
  master: { name: '东邪-黄药师', avatar: 'images/huang-yaoshi.png?v=2', level: '宗师' },
  training: { name: '长春子-丘处机', avatar: 'images/qiuchuji.png?v=2', level: '陪练' },
  beginner: { name: '尹志平', avatar: 'images/yin-zhiping.png?v=2', level: '入门' },
  novice: { name: '郭啸天', avatar: 'images/guo-xiaotian-weak.png?v=2', level: '新手' },
} as const satisfies Record<ChineseEngineTier, { name: string; avatar: string; level: string }>;

export const tierOrder = Object.keys(opponents) as ChineseEngineTier[];
