import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createOnlineServer } from '../server/create-server.ts';
import { BEAST_CHESS_SESSION_KEY } from '../src/beast-chess.ts';

const server = createOnlineServer({ authDbPath: ':memory:' });
await new Promise<void>(resolve => server.httpServer.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${(server.httpServer.address() as AddressInfo).port}`;
GlobalRegistrator.register({ url: origin });
const { mount } = await import('@vue/test-utils');
const componentPath = './.compiled-BeastChessPage.mts';
const { default: BeastChessPage } = await import(componentPath);

after(async () => {
  GlobalRegistrator.unregister();
  for (const table of server.beastTables) table.dispose();
  await new Promise<void>(resolve => server.io.close(() => resolve()));
  server.authService.close();
});

const waitUntil = async (condition: () => boolean, message: string, timeoutMs = 5000) => {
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
  const dialog = wrapper.get('.beast-seat-dialog').element as HTMLDialogElement;
  await waitUntil(() => dialog.open, 'Beast Chess seat dialog did not open');
  await wrapper.get('.beast-seat-dialog input').setValue(nickname);
  await wrapper.get('.beast-seat-dialog form').trigger('submit');
  await waitUntil(() => wrapper.findAll('.beast-piece').length === 16
    && wrapper.text().includes(nickname), `${nickname} did not enter the board`);
}

test('Beast Chess joins a table by seat, starts after both ready, moves in sync and stays read-only for visitors', async t => {
  localStorage.removeItem(BEAST_CHESS_SESSION_KEY);
  const lower = mount(BeastChessPage, { attachTo: document.body, props: { accountName: null } });
  t.after(() => lower.unmount());
  assert.equal(lower.findAll('.game-table-seat').length, 4);
  assert.equal(lower.findAll('.beast-piece').length, 0);
  assert.deepEqual(lower.findAll('.table-number').map(node => node.text()), ['1 号桌', '2 号桌']);

  await waitUntil(() => lower.get('.beast-page').attributes('data-connection') === 'online', 'lower did not connect');
  await enterGuestSeat(lower, '.game-table-seat.red', '斗兽下方');
  assert.equal(lower.findAll('.beast-piece').length, 16);
  assert.ok(lower.get('.self-seat').classes().includes('lower'));
  assert.equal(lower.get('.beast-table-seat.upper').text().includes('等待棋友'), true);

  const readyLower = lower.findAll('button').find(button => button.text() === '准备');
  assert.ok(readyLower);
  await readyLower.trigger('click');
  await waitUntil(() => lower.get('.self-seat').classes().includes('ready'), 'lower ready state did not render');

  await lower.get('.beast-rules-button').trigger('click');
  const rulesDialog = lower.get('.beast-rules-dialog').element as HTMLDialogElement;
  assert.equal(rulesDialog.open, true);
  assert.match(lower.get('.beast-rules-head h2').text(), /谁能吃谁/);
  assert.match(lower.get('.beast-rules-foot span').text(), /1 \/ 4/);
  assert.equal((lower.findAll('.beast-rules-foot button')[0].element as HTMLButtonElement).disabled, true);
  await lower.findAll('.beast-rules-foot button')[1].trigger('click');
  assert.match(lower.get('.beast-rules-head h2').text(), /陷阱有什么用/);
  assert.match(lower.get('.beast-rules-foot span').text(), /2 \/ 4/);
  await lower.findAll('.beast-rules-foot button')[0].trigger('click');
  assert.match(lower.get('.beast-rules-head h2').text(), /谁能吃谁/);
  await lower.findAll('.beast-rules-foot button')[1].trigger('click');
  await lower.findAll('.beast-rules-foot button')[1].trigger('click');
  await lower.findAll('.beast-rules-foot button')[1].trigger('click');
  assert.match(lower.get('.beast-rules-foot span').text(), /4 \/ 4/);
  assert.equal(lower.findAll('.beast-rules-foot button')[1].text(), '完成');
  await lower.findAll('.beast-rules-foot button')[1].trigger('click');
  assert.equal(rulesDialog.open, false);

  localStorage.removeItem(BEAST_CHESS_SESSION_KEY);
  const upper = mount(BeastChessPage, { attachTo: document.body, props: { accountName: null } });
  t.after(() => upper.unmount());
  await waitUntil(() => upper.get('.beast-page').attributes('data-connection') === 'online', 'upper did not connect');
  await waitUntil(() => upper.get('.game-table-seat.red').attributes('aria-label')?.includes('斗兽下方') === true,
    'upper did not receive lower seat');
  assert.ok(upper.get('.game-table-seat.red').classes().includes('occupied'));
  await enterGuestSeat(upper, '.game-table-seat.black', '斗兽上方');
  assert.match(upper.get('.beast-side-chip').text(), /上方/);
  assert.match(lower.get('.beast-table-seat.upper').text(), /斗兽上方/);
  assert.match(upper.get('.beast-table-seat.upper').text(), /斗兽下方/);
  assert.match(upper.get('.beast-table-seat.lower').text(), /斗兽上方/);
  assert.equal(upper.findAll('.beast-cell')[0].attributes('data-coordinate'), 'G1');
  assert.equal(lower.findAll('.beast-cell')[0].attributes('data-coordinate'), 'A9');
  assert.match(upper.get('.beast-board-grid').attributes('aria-label') ?? '', /上方玩家视角/);
  assert.equal(upper.findAll('.beast-piece img').every(image =>
    (image.attributes('src') ?? '').includes('?v=animal-colors-v4')), true);

  const readyUpper = upper.findAll('button').find(button => button.text() === '准备');
  assert.ok(readyUpper);
  await readyUpper.trigger('click');
  await waitUntil(() => lower.get('.beast-turn-badge').text().includes('轮到 斗兽下方 行棋'), 'game did not start for lower');
  await waitUntil(() => upper.get('.beast-turn-badge').text().includes('轮到 斗兽下方 行棋'), 'game did not start for upper');
  await lower.get('.beast-rules-button').trigger('click');
  assert.equal((lower.get('.beast-rules-dialog').element as HTMLDialogElement).open, true);
  await lower.get('.beast-rules-close').trigger('click');
  assert.equal((lower.get('.beast-rules-dialog').element as HTMLDialogElement).open, false);
  assert.equal(lower.findAll('.beast-piece').length, 16);
  assert.equal(upper.findAll('.beast-piece').length, 16);
  assert.deepEqual(lower.findAll('.beast-action-row button').map(button => button.text()), ['提和', '认输', '退出']);

  await lower.get('.beast-cell[data-coordinate="A1"]').trigger('click');
  await lower.get('.beast-cell[data-coordinate="B1"]').trigger('click');
  await waitUntil(() => upper.get('.beast-history').text().includes('A1 → B1'), 'beast move did not synchronize');
  assert.match(upper.get('.beast-turn-badge').text(), /轮到 斗兽上方 行棋/);
  assert.equal(lower.get('.beast-cell[data-coordinate="B1"]').attributes('disabled'), undefined);
  assert.equal(lower.get('.beast-cell[data-coordinate="B1"]').attributes('aria-disabled'), 'true');

  localStorage.removeItem(BEAST_CHESS_SESSION_KEY);
  const visitor = mount(BeastChessPage, { attachTo: document.body, props: { accountName: null } });
  t.after(() => visitor.unmount());
  await waitUntil(() => visitor.get('.beast-page').attributes('data-connection') === 'online', 'visitor did not connect');
  await waitUntil(() => visitor.get('.game-table-center').classes().includes('active'), 'visitor table did not show active game');
  assert.equal(visitor.findAll('.beast-piece').length, 0);
  await visitor.get('.game-table-center').trigger('click');
  await waitUntil(() => visitor.get('.beast-history').text().includes('A1 → B1'), 'visitor did not enter spectator board');
  assert.equal(visitor.findAll('.beast-piece').length, 16);
  assert.equal(visitor.findAll('.beast-action-row').length, 0);
  await visitor.get('.beast-cell[data-coordinate="G9"]').trigger('click');
  assert.equal(visitor.findAll('.beast-cell.target').length, 0);

  type LeaveForNavigation = { leaveForNavigation: () => Promise<void> };
  await (visitor.vm as unknown as LeaveForNavigation).leaveForNavigation();
  await (upper.vm as unknown as LeaveForNavigation).leaveForNavigation();
  await (lower.vm as unknown as LeaveForNavigation).leaveForNavigation();
  assert.equal(localStorage.getItem(BEAST_CHESS_SESSION_KEY), null);
});

test('BeastChess table 2 restores its seat without overwriting table 1', async t => {
  const firstKey = BEAST_CHESS_SESSION_KEY;
  const secondKey = firstKey + ':table2';
  localStorage.removeItem(firstKey);
  localStorage.removeItem(secondKey);
  window.history.replaceState(null, '', origin + '/?table=2');
  const options = { attachTo: document.body, props: { accountName: null } };
  let page = mount(BeastChessPage, options);
  t.after(() => {
    page.unmount();
    localStorage.removeItem(secondKey);
    window.history.replaceState(null, '', origin);
  });
  const seat = '[data-table-id="2"] .game-table-seat.red';
  await waitUntil(() => !page.get(seat).element.hasAttribute('disabled'), 'table 2 not available');
  assert.equal(page.get('.invited-table').attributes('data-table-id'), '2');
  await page.get(seat).trigger('click');
  await page.get('.beast-seat-dialog input').setValue('二桌棋友');
  await page.get('.beast-seat-dialog form').trigger('submit');
  await waitUntil(() => !!localStorage.getItem(secondKey) && page.find('.self-seat').exists(), 'table 2 did not join');
  assert.equal(localStorage.getItem(firstKey), null);
  const player = JSON.parse(localStorage.getItem(secondKey)!).playerId;
  page.unmount();
  page = mount(BeastChessPage, options);
  await waitUntil(() => page.find('.self-seat').exists() && page.get('.self-seat').text().includes('二桌棋友'), 'table 2 not restored');
  assert.equal(JSON.parse(localStorage.getItem(secondKey)!).playerId, player);
  await (page.vm as unknown as { leaveForNavigation(): Promise<void> }).leaveForNavigation();
  assert.equal(localStorage.getItem(secondKey), null);
});
