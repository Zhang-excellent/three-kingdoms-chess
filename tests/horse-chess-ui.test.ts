import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createOnlineServer } from '../server/create-server.ts';
import { HORSE_CHESS_SESSION_KEY } from '../src/horse-chess.ts';

const server = createOnlineServer({ authDbPath: ':memory:' });
await new Promise<void>(resolve => server.httpServer.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${(server.httpServer.address() as AddressInfo).port}`;
GlobalRegistrator.register({ url: origin });
const { mount } = await import('@vue/test-utils');
const componentPath = './.compiled-HorseChessPage.mts';
const { default: HorseChessPage } = await import(componentPath);

after(async () => {
  GlobalRegistrator.unregister();
  for (const table of server.horseTables) table.dispose();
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
  const dialog = wrapper.get('.horse-seat-dialog').element as HTMLDialogElement;
  await waitUntil(() => dialog.open, 'Horse Chess seat dialog did not open');
  await wrapper.get('.horse-seat-dialog input').setValue(nickname);
  await wrapper.get('.horse-seat-dialog form').trigger('submit');
  await waitUntil(() => wrapper.findAll('.horse-piece').length === 18
    && wrapper.text().includes(nickname), `${nickname} did not enter the board`);
}

test('Horse Chess opens on two tables, seats by avatar, starts after both ready, and stays read-only for visitors', async t => {
  localStorage.removeItem(HORSE_CHESS_SESSION_KEY);
  const red = mount(HorseChessPage, { attachTo: document.body, props: { accountName: null } });
  t.after(() => red.unmount());
  assert.equal(red.findAll('.game-table-seat').length, 4);
  assert.equal(red.findAll('.horse-piece').length, 0);
  assert.deepEqual(red.findAll('.table-number').map(node => node.text()), ['1 号桌', '2 号桌']);

  await waitUntil(() => red.get('.horse-page').attributes('data-connection') === 'online', 'red did not connect');
  await waitUntil(() => !(red.get('.game-table-seat.red').element as HTMLButtonElement).disabled, 'red table seat did not become available');
  await enterGuestSeat(red, '.game-table-seat.red', '马棋红游客');
  assert.equal(red.findAll('.horse-piece').length, 18);
  assert.ok(red.get('.self-seat').classes().includes('red'));

  const redReady = red.findAll('button').find(button => button.text() === '开始');
  assert.ok(redReady);
  await redReady.trigger('click');
  await waitUntil(() => red.get('.self-seat').classes().includes('ready'), 'red ready state did not render');
  assert.equal(red.findAll('.horse-piece').length, 18);

  localStorage.removeItem(HORSE_CHESS_SESSION_KEY);
  const black = mount(HorseChessPage, { attachTo: document.body, props: { accountName: null } });
  t.after(() => black.unmount());
  assert.equal(black.findAll('.game-table-seat').length, 4);
  assert.equal(black.findAll('.horse-piece').length, 0);
  await waitUntil(() => black.get('.horse-page').attributes('data-connection') === 'online', 'black did not connect');
  await waitUntil(() => black.get('.game-table-seat.red').attributes('aria-label')?.includes('马棋红游客') === true,
    'black did not receive red seat');
  assert.ok(black.get('.game-table-seat.red').classes().includes('occupied'));
  assert.equal((black.get('.game-table-seat.red').element as HTMLButtonElement).disabled, true);
  await enterGuestSeat(black, '.game-table-seat.black', '马棋黑游客');
  assert.ok(black.get('.self-seat').classes().includes('black'));
  assert.match(red.get('.opponent-seat').text(), /马棋黑游客/);
  assert.equal(red.findAll('.horse-target').length, 0);

  const blackReady = black.findAll('button').find(button => button.text() === '开始');
  assert.ok(blackReady);
  await blackReady.trigger('click');
  await waitUntil(() => red.get('.horse-board-heading').text().includes('轮到 马棋红游客 行棋'), 'game did not start for red');
  await waitUntil(() => black.get('.horse-board-heading').text().includes('轮到 马棋红游客 行棋'), 'game did not start for black');
  assert.equal(red.findAll('.horse-piece').length, 18);
  assert.equal(black.findAll('.horse-piece').length, 18);

  await red.get('.horse-piece[aria-label="红方马，2 路第 10 线"]').trigger('click');
  await red.get('.horse-target[aria-label="走到第3路第8线"]').trigger('click');
  await waitUntil(() => black.get('.horse-history').text().includes('(3, 8)'), 'horse move did not synchronize');
  assert.match(black.get('.horse-board-heading').text(), /轮到 马棋黑游客 行棋/);

  localStorage.removeItem(HORSE_CHESS_SESSION_KEY);
  const visitor = mount(HorseChessPage, { attachTo: document.body, props: { accountName: null } });
  t.after(() => visitor.unmount());
  await waitUntil(() => visitor.get('.horse-page').attributes('data-connection') === 'online', 'visitor did not connect');
  await waitUntil(() => visitor.get('.game-table-center').classes().includes('active'), 'visitor table did not show active game');
  assert.equal(visitor.findAll('.horse-piece').length, 0);
  await visitor.get('.game-table-center').trigger('click');
  await waitUntil(() => visitor.get('.horse-history').text().includes('(3, 8)'), 'visitor did not enter the spectator board');
  assert.equal(visitor.findAll('.horse-piece').length, 18);
  assert.match(visitor.get('.horse-board-heading').text(), /轮到 马棋黑游客 行棋/);
  assert.equal(visitor.findAll('button').some(button => ['准备', '认输', '再来一局', '退出房间'].includes(button.text())), false);
  await visitor.get('.horse-piece.red').trigger('click');
  assert.equal(visitor.findAll('.horse-target').length, 0);

  type LeaveForNavigation = { leaveForNavigation: () => Promise<void> };
  await (visitor.vm as unknown as LeaveForNavigation).leaveForNavigation();
  await (black.vm as unknown as LeaveForNavigation).leaveForNavigation();
  await (red.vm as unknown as LeaveForNavigation).leaveForNavigation();
  assert.equal(localStorage.getItem(HORSE_CHESS_SESSION_KEY), null);
});

test('HorseChess table 2 restores its seat without overwriting table 1', async t => {
  const firstKey = HORSE_CHESS_SESSION_KEY;
  const secondKey = firstKey + ':table2';
  localStorage.removeItem(firstKey);
  localStorage.removeItem(secondKey);
  window.history.replaceState(null, '', origin + '/?table=2');
  const options = { attachTo: document.body, props: { accountName: null } };
  let page = mount(HorseChessPage, options);
  t.after(() => {
    page.unmount();
    localStorage.removeItem(secondKey);
    window.history.replaceState(null, '', origin);
  });
  const seat = '[data-table-id="2"] .game-table-seat.red';
  await waitUntil(() => !page.get(seat).element.hasAttribute('disabled'), 'table 2 not available');
  assert.equal(page.get('.invited-table').attributes('data-table-id'), '2');
  await page.get(seat).trigger('click');
  await page.get('.horse-seat-dialog input').setValue('二桌棋友');
  await page.get('.horse-seat-dialog form').trigger('submit');
  await waitUntil(() => !!localStorage.getItem(secondKey) && page.find('.self-seat').exists(), 'table 2 did not join');
  assert.equal(localStorage.getItem(firstKey), null);
  const player = JSON.parse(localStorage.getItem(secondKey)!).playerId;
  page.unmount();
  page = mount(HorseChessPage, options);
  await waitUntil(() => page.find('.self-seat').exists() && page.get('.self-seat').text().includes('二桌棋友'), 'table 2 not restored');
  assert.equal(JSON.parse(localStorage.getItem(secondKey)!).playerId, player);
  await (page.vm as unknown as { leaveForNavigation(): Promise<void> }).leaveForNavigation();
  assert.equal(localStorage.getItem(secondKey), null);
});
