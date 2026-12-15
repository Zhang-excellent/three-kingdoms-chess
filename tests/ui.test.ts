import { test, after } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { newGame, playMove, resignFaction, RULES_VERSION } from '../src/game.ts';

GlobalRegistrator.register({ url: 'http://localhost:5173' });
const { mount } = await import('@vue/test-utils');
const compiled = './.compiled-app.mts';
const { default: App } = await import(compiled);
after(() => GlobalRegistrator.unregister());
const useLocalRoute = () => history.replaceState(null, '', 'http://localhost:5173/?mode=local');
function setup(t: TestContext, clear = true) {
  if (clear) localStorage.clear();
  useLocalRoute();
  const wrapper = mount(App, { attachTo: document.body });
  t.after(() => wrapper.unmount()); return wrapper;
}
function remount(t: TestContext, wrapper: ReturnType<typeof mount>) {
  wrapper.unmount(); useLocalRoute(); const next = mount(App, { attachTo: document.body });
  t.after(() => next.unmount()); return next;
}
const piece = (faction: string, name: string, x: number, y: number) => `g.piece[aria-label="${faction}方${name}，第${x}路第${y}线"]`;
const target = (x: number, y: number) => `g.legal-point[aria-label="走到第${x}路第${y}线"]`;

test('new visitors start on the home page and can open all four entries, rules and friend spectating', async t => {
  localStorage.clear();
  const mountHome = () => {
    history.replaceState(null, '', 'http://localhost:5173/');
    return mount(App, { attachTo: document.body });
  };
  let wrapper = mountHome();
  t.after(() => wrapper.unmount());
  assert.ok(wrapper.find('.home-page').exists());
  assert.match(wrapper.get('.home-page').text(), /魏、蜀、吴三方轮流行棋/);
  assert.doesNotMatch(wrapper.get('.home-hero-copy').text(), /三人同局|独立争胜/);
  assert.deepEqual(wrapper.findAll('.home-action-card strong').map(item => item.text()),
    ['公开大厅', '好友对战', '其他玩法', '本地试玩']);
  assert.equal(wrapper.findAll('.home-action-icon').length, 0);
  assert.equal(wrapper.findAll('.home-action-arrow').length, 0);
  assert.doesNotMatch(wrapper.get('.home-actions').text(), /找棋友|查看正在等待|创建或加入|查看 10 张|开始本地/);
  assert.equal(wrapper.get('.home-tagline').text(), '一局棋，三方博弈');
  assert.equal(wrapper.find('.home-about').exists(), false);
  assert.equal(wrapper.find('.site-footer').exists(), false);
  assert.equal(wrapper.find('.home-secondary-row').exists(), false);
  assert.equal(wrapper.find('.home-factions').exists(), false);
  assert.equal(wrapper.find('.home-primary-actions').exists(), false);
  const navigationLabels = wrapper.get('.header-actions').findAll('button').map(button => button.text());
  assert.equal(navigationLabels.filter(label => label === '玩法说明').length, 1);
  assert.equal(navigationLabels.filter(label => label === '设置').length, 1);
  assert.equal(navigationLabels.filter(label => label === '好友对战').length, 1);
  assert.equal(navigationLabels.includes('好友组局'), false);
  assert.equal(navigationLabels.includes('观战'), false);
  assert.equal(wrapper.find('.board-panel').exists(), false);

  await wrapper.findAll('button').find(button => button.text() === '玩法说明')!.trigger('click');
  assert.equal((wrapper.get('.rules-dialog').element as HTMLDialogElement).open, true);
  await wrapper.get('.rules-dialog .dialog-close').trigger('click');

  await wrapper.findAll('.home-action-card').find(button => button.get('strong').text() === '好友对战')!.trigger('click');
  assert.ok(wrapper.find('.lobby-page').exists());
  assert.equal(wrapper.get('.lobby-page-heading h1').text(), '好友对弈');
  assert.equal(wrapper.findAll('.lobby-page button').some(button => button.text() === '观战'), true);
  assert.doesNotMatch(wrapper.get('.lobby-page-heading').text(), /游客体验|无需登录|创建 6 位数字房间/);
  assert.deepEqual(wrapper.findAll('.lobby-entry-card h2').map(item => item.text()), ['创建房间', '加入房间']);
  assert.equal(wrapper.find('.lobby-entry-card .lobby-card-kicker').exists(), false);
  assert.equal(wrapper.get('.lobby-entry-card input[autocomplete="nickname"]').attributes('placeholder'), undefined);

  wrapper.unmount(); wrapper = mountHome();
  await wrapper.findAll('.home-action-card').find(button => button.get('strong').text() === '公开大厅')!.trigger('click');
  assert.match(wrapper.get('.lobby-page-heading h1').text(), /公开对战大厅/);

  wrapper.unmount(); wrapper = mountHome();
  await wrapper.findAll('.home-action-card').find(button => button.get('strong').text() === '其他玩法')!.trigger('click');
  assert.ok(wrapper.find('.other-games-page').exists());
  assert.match(wrapper.get('.chinese-entry').text(), /四档人机.*软件大战/);
  const guide = wrapper.findAll('.rules-dialog').find(d => d.text().includes('其他玩法规则'))!;
  assert.match(guide.text(), /五种玩法各有两张独立棋桌/);
  assert.match(guide.text(), /迷雾象棋/);
  assert.deepEqual(wrapper.findAll('.variant-entry strong').map(item => item.text()), ['五兵联盟', '马棋', '中国象棋', '迷雾象棋', '斗兽棋']);

  wrapper.unmount(); wrapper = mountHome();
  await wrapper.findAll('.home-action-card').find(button => button.get('strong').text() === '本地试玩')!.trigger('click');
  assert.ok(wrapper.find('.board-panel').exists());
});

test('screen starts with 29 pieces, Cao Cao highlighted and undo disabled', t => {
  const wrapper = setup(t);
  assert.equal(wrapper.findAll('g.piece').length,29);
  const center = wrapper.get(piece('吴','卒',5,4));
  assert.ok(center.classes().includes('wu'));
  assert.equal(wrapper.find(piece('蜀','卒',5,4)).exists(),false);
  assert.equal(wrapper.get('.player-card.active h2').text(),'曹操');
  assert.equal(wrapper.get('.app-shell').attributes('data-turn-slot'),'0');
  assert.deepEqual(wrapper.findAll('.player-card h2').map(item => item.text()), ['曹操', '刘备', '孙权']);
  assert.doesNotMatch(wrapper.get('.player-cards').text(), /对局中/);
  assert.equal(wrapper.find('.turn-order').exists(), false);
  assert.equal(wrapper.find('.alliance-note').exists(), false);
  assert.equal(wrapper.find('.ranking-card').exists(), false);
  assert.match(wrapper.get('.board-heading').text(), /轮到 曹操 行棋/);
  assert.equal(wrapper.find('.board-heading .eyebrow').exists(), false);
  assert.equal(wrapper.find('.sound-button').exists(), false);
  assert.equal(wrapper.get('.board-legend').element.hasAttribute('open'), false);
  assert.equal(wrapper.get('.board-legend').text().includes('坐标'), false);
  assert.ok(wrapper.findAll('button').find(b=>b.text().includes('悔棋'))?.attributes('disabled') !== undefined);
});

test('local flip moves pieces, legal targets and last trail without changing canonical history', async t => {
  const wrapper = setup(t);
  const soldier = piece('魏','兵',1,7);
  assert.deepEqual(wrapper.findAll('.river').map(river => river.text()), ['淮 河', '秦 岭']);
  assert.match(wrapper.get(soldier).attributes('style')!, /translate\(50px, 380px\)/);
  await wrapper.findAll('button').find(button => button.text() === '翻转棋盘')!.trigger('click');
  assert.deepEqual(wrapper.findAll('.river').map(river => river.text()), ['秦 岭', '淮 河']);
  assert.match(wrapper.get(soldier).attributes('style')!, /translate\(490px, 215px\)/);
  assert.equal(wrapper.get('.coordinates text').text(), '9');
  await wrapper.get(soldier).trigger('click');
  assert.equal(wrapper.get(target(1,6)).get('circle').attributes('cx'), '490');
  await wrapper.get(target(1,6)).trigger('click');
  assert.equal(wrapper.get('.last-trail line').attributes('x1'), '490');
  assert.equal(wrapper.get('.last-trail line').attributes('y2'), '270');
  assert.match(wrapper.get('.last-move-card').text(), /\(1, 7\).*\(1, 6\)/);
  await wrapper.findAll('button').find(button => button.text() === '翻转棋盘')!.trigger('click');
  assert.equal(wrapper.get('.last-trail line').attributes('x1'), '50');
});

test('flipped board accepts touch on a piece and a legal destination', async t => {
  const wrapper = setup(t);
  await wrapper.findAll('button').find(button => button.text() === '翻转棋盘')!.trigger('click');
  await wrapper.get(piece('魏','兵',1,7)).trigger('touchend', { changedTouches: [{ clientX: 490, clientY: 215 }] });
  assert.equal(wrapper.findAll('g.legal-point').length, 1);
  await wrapper.get(target(1,6)).trigger('touchend', { changedTouches: [{ clientX: 490, clientY: 270 }] });
  assert.equal(wrapper.get('.player-card.active h2').text(), '刘备');
  assert.match(wrapper.get('.last-move-card').text(), /\(1, 7\).*\(1, 6\)/);
});
test('clicking a piece reveals legal positions; moving lights Liu Bei and records the last path', async t => {
  const wrapper = setup(t);
  await wrapper.get(piece('魏','兵',1,7)).trigger('click');
  assert.equal(wrapper.findAll('g.legal-point').length,1);
  await wrapper.get(target(1,6)).trigger('click');
  assert.equal(wrapper.get('.player-card.active h2').text(),'刘备');
  assert.equal(wrapper.get('.app-shell').attributes('data-turn-slot'),'1');
  assert.ok(wrapper.find(piece('魏','兵',1,6)).exists());
  assert.ok(wrapper.find('.last-trail').exists()); assert.equal(wrapper.findAll('.move-list li').length,1);
  assert.match(wrapper.get('.last-move-card').text(),/曹操/);
  assert.match(wrapper.get('.last-move-card').text(),/\(1, 7\).*\(1, 6\)/);
});
test('six consecutive UI moves rotate Cao Cao, Liu Bei and Sun Quan twice', async t => {
  const wrapper = setup(t);
  for (const move of [{f:'魏',n:'兵',x:1,y:7,to:6,next:'刘备',slot:'1'},{f:'蜀',n:'卒',x:9,y:4,to:5,next:'孙权',slot:'2'},{f:'吴',n:'卒',x:1,y:4,to:5,next:'曹操',slot:'0'},{f:'魏',n:'兵',x:5,y:7,to:6,next:'刘备',slot:'1'},{f:'蜀',n:'卒',x:7,y:4,to:5,next:'孙权',slot:'2'},{f:'吴',n:'卒',x:3,y:4,to:5,next:'曹操',slot:'0'}]) {
    await wrapper.get(piece(move.f,move.n,move.x,move.y)).trigger('click');
    await wrapper.get(target(move.x,move.to)).trigger('click');
    assert.equal(wrapper.get('.player-card.active h2').text(),move.next);
    assert.equal(wrapper.get('.app-shell').attributes('data-turn-slot'),move.slot);
  }
  assert.equal(wrapper.findAll('.move-list li').length,6);
});
test('wrong-turn and illegal clicks show feedback without advancing the turn', async t => {
  const wrapper = setup(t);
  await wrapper.get(piece('吴','卒',5,4)).trigger('click');
  assert.equal(wrapper.findAll('g.legal-point').length,0); assert.match(wrapper.get('.feedback').text(),/曹操/);
  await wrapper.get(piece('魏','兵',1,7)).trigger('click');
  await wrapper.get(piece('蜀','刘备',7,1)).trigger('click');
  assert.ok(wrapper.find('.feedback.error').exists()); assert.equal(wrapper.get('.player-card.active h2').text(),'曹操');
  assert.equal(wrapper.findAll('.move-list li').length,0);
});
test('undo restores piece position, previous avatar and last-move state', async t => {
  const wrapper = setup(t);
  await wrapper.get(piece('魏','兵',1,7)).trigger('click'); await wrapper.get(target(1,6)).trigger('click');
  const undo = wrapper.findAll('button').find(b=>b.text().includes('悔棋'))!;
  await undo.trigger('click');
  assert.equal(wrapper.get('.player-card.active h2').text(),'曹操'); assert.ok(wrapper.find(piece('魏','兵',1,7)).exists());
  assert.equal(wrapper.get('.app-shell').attributes('data-turn-slot'),'0');
  assert.equal(wrapper.find('.last-trail').exists(),false); assert.equal(wrapper.findAll('.move-list li').length,0);
});
test('undo restores the exact Shu or Wu turn and move history', async t => {
  const wrapper = setup(t);
  await wrapper.get(piece('魏','兵',1,7)).trigger('click'); await wrapper.get(target(1,6)).trigger('click');
  await wrapper.get(piece('蜀','卒',9,4)).trigger('click'); await wrapper.get(target(9,5)).trigger('click');
  assert.equal(wrapper.get('.app-shell').attributes('data-turn-slot'),'2');
  await wrapper.get(piece('吴','卒',1,4)).trigger('click'); await wrapper.get(target(1,5)).trigger('click');
  await wrapper.findAll('button').find(b=>b.text().includes('悔棋'))!.trigger('click');
  assert.equal(wrapper.get('.player-card.active h2').text(),'孙权');
  assert.equal(wrapper.get('.app-shell').attributes('data-turn-slot'),'2');
  assert.ok(wrapper.find(piece('吴','卒',1,4)).exists());
  assert.equal(wrapper.findAll('.move-list li').length,2);
});
test('refresh restores the three-slot position from versioned saves', async t => {
  let wrapper = setup(t);
  await wrapper.get(piece('魏','兵',1,7)).trigger('click'); await wrapper.get(target(1,6)).trigger('click');
  await wrapper.get(piece('蜀','卒',9,4)).trigger('click'); await wrapper.get(target(9,5)).trigger('click');
  wrapper = remount(t,wrapper);
  assert.equal(wrapper.get('.player-card.active h2').text(),'孙权');
  assert.equal(wrapper.get('.app-shell').attributes('data-turn-slot'),'2');
  await wrapper.get(piece('吴','卒',1,4)).trigger('click'); await wrapper.get(target(1,5)).trigger('click');
  wrapper = remount(t,wrapper);
  assert.equal(wrapper.get('.player-card.active h2').text(),'曹操');
  assert.equal(wrapper.get('.app-shell').attributes('data-turn-slot'),'0');
  const saved = JSON.parse(localStorage.getItem('three-kingdoms-chess:win-loss-v1')!);
  assert.equal(saved.rulesVersion,RULES_VERSION);
});
test('old alliance and four-slot saves remain untouched until starting a new independent game', async t => {
  localStorage.clear();
  const legacy = JSON.stringify({ rulesVersion: 'turn-cycle-wei-shu-wei-wu-v1', game: { schema: 2, turn: 'wei', turnSlot: 0 }, undo: [] });
  localStorage.setItem('three-kingdoms-chess:turn-cycle-v1',legacy);
  const wrapper = setup(t,false);
  assert.ok(wrapper.find('.legacy-save-banner').exists());
  assert.equal(localStorage.getItem('three-kingdoms-chess:turn-cycle-v1'),legacy);
  assert.equal(localStorage.getItem('three-kingdoms-chess:win-loss-v1'),null);
  await wrapper.get(piece('魏','兵',1,7)).trigger('click');
  assert.equal(wrapper.findAll('g.legal-point').length,0); assert.match(wrapper.get('.feedback.error').text(),/另开一局/);
  await wrapper.get('.legacy-save-banner .primary-button').trigger('click');
  assert.equal(wrapper.find('.legacy-save-banner').exists(),false);
  assert.equal(localStorage.getItem('three-kingdoms-chess:turn-cycle-v1'),legacy);
  const saved = JSON.parse(localStorage.getItem('three-kingdoms-chess:win-loss-v1')!);
  assert.equal(saved.rulesVersion,RULES_VERSION); assert.equal(saved.game.turnSlot,0);
});
test('malformed current save remains available and requires a new game', t => {
  localStorage.clear();
  const malformed = '{"rulesVersion":';
  localStorage.setItem('three-kingdoms-chess:win-loss-v1', malformed);
  const wrapper = setup(t, false);
  assert.ok(wrapper.find('.legacy-save-banner').exists());
  assert.equal(localStorage.getItem('three-kingdoms-chess:win-loss-v1'), malformed);
  assert.match(wrapper.get('.feedback').text(), /另开一局/);
});
test('old ranking save remains untouched and cannot silently resume under win-loss rules', t => {
  localStorage.clear();
  const previous = JSON.stringify({ rulesVersion: 'independent-three-way-ranking-v1', game: { schema: 3, placements: { wei: 3 } }, undo: [] });
  localStorage.setItem('three-kingdoms-chess:independent-v1', previous);
  const wrapper = setup(t, false);
  assert.ok(wrapper.find('.legacy-save-banner').exists());
  assert.equal(localStorage.getItem('three-kingdoms-chess:independent-v1'), previous);
  assert.equal(localStorage.getItem('three-kingdoms-chess:win-loss-v1'), null);
});
test('previous initial layout remains untouched and requires a new game', async t => {
  localStorage.clear();
  const previous = newGame();
  previous.rulesVersion = 'independent-win-loss-draw-layout-v2';
  for (const piece of previous.pieces) {
    if (piece.faction === 'wei') continue;
    piece.x = 8 - piece.x;
    piece.id = `${piece.faction}-${piece.kind}-${piece.x}-${piece.y}`;
  }
  const saved = JSON.stringify({ rulesVersion: previous.rulesVersion, game: previous, undo: [] });
  localStorage.setItem('three-kingdoms-chess:win-loss-v1', saved);
  const wrapper = setup(t, false);
  assert.ok(wrapper.find('.legacy-save-banner').exists());
  assert.match(wrapper.get('.feedback').text(), /另开一局/);
  assert.equal(localStorage.getItem('three-kingdoms-chess:win-loss-v1'), saved);
  const storedPieces = JSON.parse(saved).game.pieces as Array<{ id: string; faction: string; x: number; y: number }>;
  assert.equal(storedPieces.find(piece => piece.x === 4 && piece.y === 3)?.faction, 'wu');
  assert.equal(storedPieces.find(piece => piece.faction === 'shu' && piece.x === 0 && piece.y === 0)?.id, 'shu-rook-0-0');
  await wrapper.get('.legacy-save-banner .primary-button').trigger('click');
  assert.ok(wrapper.find(piece('吴','卒',5,4)).exists());
});
test('settings keep music and effect switches and volumes independently on this browser', async t => {
  localStorage.clear();
  let wrapper = setup(t, false);
  await wrapper.findAll('button').find(b => b.text() === '设置')!.trigger('click');
  assert.equal(wrapper.get('#music-toggle').text(), '关闭');
  assert.equal(wrapper.get('#effects-toggle').text(), '开启');
  assert.equal(wrapper.get('#music-preview').text(), '试听');
  assert.equal(wrapper.get('#music-theme').text(), '流觞曲水');
  assert.equal(wrapper.find('#music-playlist').exists(), false);
  assert.equal(wrapper.find('#music-track').exists(), false);
  await wrapper.get('#effects-toggle').trigger('click');
  await wrapper.get('#effects-volume').setValue('0.42');
  await wrapper.get('#music-volume').setValue('0.18');
  let saved = JSON.parse(localStorage.getItem('three-kingdoms-chess:audio-v1')!);
  assert.equal(saved.effectsEnabled, false);
  assert.equal(saved.musicEnabled, false);
  assert.equal(saved.effectsVolume, 0.42);
  assert.equal(saved.musicVolume, 0.18);
  assert.equal(saved.musicPlaylistId, 'default');
  assert.equal(saved.musicTrackId, 'liushang-qushui');
  wrapper = remount(t, wrapper);
  assert.equal(wrapper.get('#effects-toggle').text(), '关闭');
  assert.equal(wrapper.get('#music-toggle').text(), '关闭');
  assert.equal((wrapper.get('#effects-volume').element as HTMLInputElement).value, '0.42');
  assert.equal(wrapper.get('#music-theme').text(), '流觞曲水');
});
test('finished local game presents one winner and two losses without placement labels', t => {
  localStorage.clear();
  const first = resignFaction(newGame(), 'shu');
  assert.equal(first.ok, true); if (!first.ok) return;
  const last = resignFaction(first.game, 'wu');
  assert.equal(last.ok, true); if (!last.ok) return;
  localStorage.setItem('three-kingdoms-chess:win-loss-v1', JSON.stringify({ rulesVersion: RULES_VERSION, game: last.game, undo: [] }));
  const wrapper = setup(t, false);
  assert.match(wrapper.get('.result-banner').text(), /曹操获胜.*刘备、孙权失败/);
  assert.match(wrapper.get('.ranking-card').text(), /曹操.*胜利.*刘备.*失败.*孙权.*失败/);
  assert.doesNotMatch(wrapper.text(), /第[一二三123]名|亚军|季军|冠军/);
});
test('win-loss results survive refresh and undo restores the pre-elimination state', async t => {
  localStorage.clear();
  const before = newGame();
  before.pieces = before.pieces.filter(q=>q.kind==='king');
  before.pieces.push({id:'shu-attacker',faction:'shu',kind:'rook',x:4,y:7},{id:'wu-attacker',faction:'wu',kind:'rook',x:2,y:1});
  before.turn='shu'; before.turnSlot=1;
  const result=playMove(before,'shu-attacker',{x:4,y:9});
  assert.equal(result.ok,true); if (!result.ok) return;
  localStorage.setItem('three-kingdoms-chess:win-loss-v1',JSON.stringify({rulesVersion:RULES_VERSION,game:result.game,undo:[before]}));
  let wrapper=setup(t,false);
  assert.equal(wrapper.find('.ranking-card').exists(), false);
  assert.match(wrapper.get('.player-card.eliminated').text(), /已出局/);
  assert.equal(wrapper.get('.player-card.active h2').text(),'孙权');
  wrapper=remount(t,wrapper);
  assert.equal(wrapper.find('.ranking-card').exists(), false);
  assert.match(wrapper.get('.player-card.eliminated').text(), /已出局/);
  assert.equal(wrapper.get('.app-shell').attributes('data-turn-slot'),'2');
  await wrapper.findAll('button').find(b=>b.text().includes('悔棋'))!.trigger('click');
  assert.equal(wrapper.find('.ranking-card').exists(), false);
  assert.equal(wrapper.find('.player-card.eliminated').exists(), false);
  assert.ok(wrapper.find(piece('魏','曹操',5,10)).exists());
  assert.equal(wrapper.get('.player-card.active h2').text(),'刘备');
});
test('piece and destination are playable with the Enter key', async t => {
  const wrapper = setup(t);
  await wrapper.get(piece('魏','兵',5,7)).trigger('keydown',{key:'Enter'});
  await wrapper.get(target(5,6)).trigger('keydown',{key:'Enter'});
  assert.equal(wrapper.get('.player-card.active h2').text(),'刘备');
});
test('record export stays disabled until a move and creates a Markdown download', async t => {
  const wrapper = setup(t);
  const exportButton = () => wrapper.get('.record-export-button');
  assert.equal(exportButton().attributes('disabled'), '');
  await wrapper.get(piece('魏','兵',1,7)).trigger('click');
  await wrapper.get(target(1,6)).trigger('click');
  assert.equal(exportButton().attributes('disabled'), undefined);
  const blobs: Blob[] = [];
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  const originalClick = HTMLAnchorElement.prototype.click;
  let download = '';
  URL.createObjectURL = blob => {
    assert.ok(blob instanceof Blob);
    blobs.push(blob);
    return 'blob:game-record';
  };
  URL.revokeObjectURL = () => {};
  HTMLAnchorElement.prototype.click = function () { download = this.download; };
  try {
    await exportButton().trigger('click');
    assert.match(download, /^三国象棋棋谱-\d{8}-\d{6}\.md$/);
    assert.equal(blobs.length, 1);
    assert.match(await blobs[0].text(), /1\. 曹操 · 兵 \(1, 7\) → \(1, 6\)/);
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    HTMLAnchorElement.prototype.click = originalClick;
  }
});
