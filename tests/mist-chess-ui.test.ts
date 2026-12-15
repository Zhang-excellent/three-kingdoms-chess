import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createOnlineServer } from '../server/create-server.ts';
import { MIST_CHESS_SESSION_KEY } from '../src/mist-chess.ts';

const server = createOnlineServer({ authDbPath: ':memory:' });
await new Promise<void>(resolve => server.httpServer.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${(server.httpServer.address() as AddressInfo).port}`;
GlobalRegistrator.register({ url: origin });
const { mount } = await import('@vue/test-utils');
const componentPath = './.compiled-MistChessPage.mts';
const { default: MistChessPage } = await import(componentPath);

after(async () => {
  localStorage.clear();
  GlobalRegistrator.unregister();
  for (const table of server.mistTables) table.dispose();
  await new Promise<void>(resolve => server.io.close(() => resolve()));
  server.authService.close();
});

const waitUntil = async (condition: () => boolean, message: string, timeoutMs = 4500) => {
  const attempts = Math.ceil(timeoutMs / 50);
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (condition()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(message);
};

async function enterGuestSeat(
  wrapper: Awaited<ReturnType<typeof mount>>,
  seatSelector: '.game-table-seat.red' | '.game-table-seat.black',
  nickname: string,
) {
  await waitUntil(
    () => !(wrapper.get(seatSelector).element as HTMLButtonElement).disabled,
    `${seatSelector} did not become available`,
  );
  await wrapper.get(seatSelector).trigger('click');
  const dialog = wrapper.get('.mist-seat-dialog').element as HTMLDialogElement;
  await waitUntil(() => dialog.open, 'Mist chess seat dialog did not open');
  await wrapper.get('.mist-seat-dialog input').setValue(nickname);
  await wrapper.get('.mist-seat-dialog form').trigger('submit');
  await waitUntil(() => wrapper.findAll('.mist-piece').length > 0
    && wrapper.text().includes(nickname), `${nickname} did not enter the board`);
}

test('mist chess projects one side per player, hides opponent moves and opens an unfogged spectator board', async t => {
  localStorage.removeItem(MIST_CHESS_SESSION_KEY);
  const red = mount(MistChessPage, { attachTo: document.body, props: { accountName: null } });
  t.after(() => red.unmount());
  assert.equal(red.findAll('.game-table-seat').length, 4);
  assert.equal((red.get('.game-table-center').element as HTMLButtonElement).disabled, true);
  await waitUntil(() => red.get('.mist-page').attributes('data-connection') === 'online', `red did not connect: ${red.text()}`);
  await enterGuestSeat(red, '.game-table-seat.red', '迷雾红游客');
  assert.equal(red.findAll('.mist-piece').length, 16);
  assert.equal(red.findAll('.mist-piece.red').length, 16);
  assert.ok(red.findAll('.mist-fog-cell').length > 0);

  const redReady = red.findAll('button').find(button => button.text() === '开始');
  assert.ok(redReady);
  await redReady.trigger('click');
  await waitUntil(() => red.get('.self-seat').classes().includes('ready'), 'red ready state did not render');

  await red.get('.mist-rules-button').trigger('click');
  const rulesDialog = red.get('.mist-rules-dialog').element as HTMLDialogElement;
  assert.equal(rulesDialog.open, true);
  assert.match(red.get('.mist-rules-head h2').text(), /迷雾象棋怎么下/);
  assert.match(red.get('.mist-rules-copy').text(), /增加迷雾/);
  assert.match(red.get('.mist-rules-figure img').attributes('src') ?? '', /rules\.webp/);
  await red.get('.mist-rules-close').trigger('click');
  assert.equal(rulesDialog.open, false);

  localStorage.removeItem(MIST_CHESS_SESSION_KEY);
  const black = mount(MistChessPage, { attachTo: document.body, props: { accountName: null } });
  t.after(() => black.unmount());
  await waitUntil(() => black.get('.mist-page').attributes('data-connection') === 'online', `black did not connect: ${black.text()}`);
  await waitUntil(() => black.get('.game-table-seat.red').attributes('aria-label')?.includes('迷雾红游客') === true,
    'black did not receive occupied red seat');
  await enterGuestSeat(black, '.game-table-seat.black', '迷雾黑游客');
  assert.equal(black.findAll('.mist-piece').length, 18);
  assert.equal(black.findAll('.mist-piece.black').length, 16);
  const blackReady = black.findAll('button').find(button => button.text() === '开始');
  assert.ok(blackReady);
  await blackReady.trigger('click');
  await waitUntil(() => red.get('.mist-board-heading').text().includes('轮到 迷雾红游客 行棋'), 'game did not start for red');
  await waitUntil(() => black.get('.mist-board-heading').text().includes('轮到 迷雾红游客 行棋'), 'game did not start for black');
  await red.get('.mist-rules-button').trigger('click');
  assert.equal((red.get('.mist-rules-dialog').element as HTMLDialogElement).open, true);
  await red.get('.mist-rules-close').trigger('click');
  assert.equal((red.get('.mist-rules-dialog').element as HTMLDialogElement).open, false);

  await red.get('.mist-piece[aria-label="红方兵，1 路第 7 线"]').trigger('click');
  await waitUntil(() => red.findAll('.mist-target').length === 1, 'server legal target did not render');
  await red.get('.mist-target[aria-label="走到第1路第6线"]').trigger('click');
  await waitUntil(() => red.get('.mist-history').text().includes('(1, 6)'), 'red own move did not render');
  await waitUntil(() => black.get('.mist-board-heading').text().includes('轮到 迷雾黑游客 行棋'), 'black did not receive turn update');
  assert.equal(black.get('.mist-history').text().includes('(1, 6)'), false);
  assert.equal(black.get('.mist-history').text().includes('共 1 手'), true);

  localStorage.removeItem(MIST_CHESS_SESSION_KEY);
  const visitor = mount(MistChessPage, { attachTo: document.body, props: { accountName: null } });
  t.after(() => visitor.unmount());
  await waitUntil(() => visitor.get('.mist-page').attributes('data-connection') === 'online', `visitor did not connect: ${visitor.text()}`);
  await waitUntil(() => (visitor.get('.game-table-center').element as HTMLButtonElement).disabled === false,
    'visitor did not see spectator entry');
  assert.match(visitor.get('.game-table-center').attributes('aria-label') ?? '', /点击观战/);
  assert.equal(visitor.findAll('.mist-piece').length, 0);
  await visitor.get('.game-table-center').trigger('click');
  await waitUntil(() => visitor.findAll('.mist-piece').length === 32, 'spectator did not receive the full board');
  assert.equal(visitor.findAll('.mist-fog-cell').length, 0);
  assert.equal(visitor.get('.mist-history').text().includes('(1, 6)'), true);
  assert.equal(visitor.findAll('button').some(button => ['认输', '再来一局', '离开'].includes(button.text())), false);
  await visitor.get('.board-back-to-table').trigger('click');
  await waitUntil(() => visitor.findAll('.mist-piece').length === 0, 'spectator did not return to the table');

  type LeaveForNavigation = { leaveForNavigation: () => Promise<void> };
  await (black.vm as unknown as LeaveForNavigation).leaveForNavigation();
  await (red.vm as unknown as LeaveForNavigation).leaveForNavigation();
  assert.equal(localStorage.getItem(MIST_CHESS_SESSION_KEY), null);
});

test('MistChess table 2 restores its seat without overwriting table 1', async t => {
  const firstKey = MIST_CHESS_SESSION_KEY;
  const secondKey = firstKey + ':table2';
  localStorage.removeItem(firstKey);
  localStorage.removeItem(secondKey);
  window.history.replaceState(null, '', origin + '/?table=2');
  const options = { attachTo: document.body, props: { accountName: null } };
  let page = mount(MistChessPage, options);
  t.after(() => {
    page.unmount();
    localStorage.removeItem(secondKey);
    window.history.replaceState(null, '', origin);
  });
  const seat = '[data-table-id="2"] .game-table-seat.red';
  await waitUntil(() => !page.get(seat).element.hasAttribute('disabled'), 'table 2 not available');
  assert.equal(page.get('.invited-table').attributes('data-table-id'), '2');
  await page.get(seat).trigger('click');
  await page.get('.mist-seat-dialog input').setValue('二桌棋友');
  await page.get('.mist-seat-dialog form').trigger('submit');
  await waitUntil(() => !!localStorage.getItem(secondKey) && page.find('.self-seat').exists(), 'table 2 did not join');
  assert.equal(localStorage.getItem(firstKey), null);
  const player = JSON.parse(localStorage.getItem(secondKey)!).playerId;
  page.unmount();
  page = mount(MistChessPage, options);
  await waitUntil(() => page.find('.self-seat').exists() && page.get('.self-seat').text().includes('二桌棋友'), 'table 2 not restored');
  assert.equal(JSON.parse(localStorage.getItem(secondKey)!).playerId, player);
  await (page.vm as unknown as { leaveForNavigation(): Promise<void> }).leaveForNavigation();
  assert.equal(localStorage.getItem(secondKey), null);
});
