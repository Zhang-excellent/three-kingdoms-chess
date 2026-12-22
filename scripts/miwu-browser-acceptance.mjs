import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { newMiwuGame, moveMiwu, viewMiwu } from '../src/miwu/rules.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = join(root, '.deploy', 'miwu-check');
const build = join(root, '.deploy', 'miwu-build');
const chrome = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium', '/usr/bin/google-chrome',
].find(path => path && existsSync(path));
assert(chrome, '请使用 CHROME_PATH 指定 Chrome 或 Edge');
assert(existsSync(join(build, 'server.cjs')), '请先构建迷雾版');
await mkdir(output, { recursive: true });

const listener = createServer().listen(0, '127.0.0.1');
await once(listener, 'listening');
const port = String(listener.address().port);
await new Promise(resolveClose => listener.close(resolveClose));
const url = `http://127.0.0.1:${port}/miwu/`;
const profile = await mkdtemp(join(tmpdir(), 'miwu-check-'));
const server = spawn(process.execPath, ['server.cjs'], {
  cwd: build, windowsHide: true, stdio: 'inherit', env: { ...process.env, HOST: '127.0.0.1', PORT: port },
});
const browser = spawn(chrome, [
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--remote-debugging-port=0',
  `--user-data-dir=${profile}`, 'about:blank',
], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });

let socket, seq = 0;
const pending = new Map();
const exceptions = [];
async function connect() {
  const endpoint = await new Promise((ok, fail) => {
    let log = '';
    const timer = setTimeout(() => fail(new Error('浏览器启动超时 ' + log)), 15000);
    browser.stderr.on('data', chunk => {
      log += chunk.toString();
      const match = log.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); ok(match[1]); }
    });
  });
  socket = new WebSocket(endpoint);
  await once(socket, 'open');
  socket.onmessage = ({ data }) => {
    const { id, error, result, method, params } = JSON.parse(data);
    if (method === 'Runtime.exceptionThrown') exceptions.push(params.exceptionDetails.exception?.description);
    const reply = pending.get(id);
    if (!reply) return;
    pending.delete(id);
    clearTimeout(reply.timer);
    if (error) reply.fail(new Error(error.message));
    else reply.ok(result);
  };
}
function send(method, params = {}, sessionId) {
  return new Promise((ok, fail) => {
    const id = ++seq;
    const timer = setTimeout(() => fail(new Error(`${method} 超时`)), 15000);
    pending.set(id, { ok, fail, timer });
    socket.send(JSON.stringify({ method, params, id, sessionId }));
  });
}
async function wait(check, label) {
  for (let i = 0; i < 120; i++) {
    const value = await check();
    if (value) return value;
    await delay(80);
  }
  throw new Error(`超时 · ${label} ${exceptions.join(' ')}`);
}

async function createPlayer(faction, width, height) {
  const { browserContextId } = await send('Target.createBrowserContext', { disposeOnDetach: true });
  const { targetId } = await send('Target.createTarget', { browserContextId, url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params) => send(method, params, sessionId);
  const mobile = width < 600;
  await call('Runtime.enable');
  await call('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor: 1 });
  if (mobile) await call('Emulation.setTouchEmulationEnabled', { enabled: true });
  await call('Page.navigate', { url });

  async function evaluate(expression) {
    const reply = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? expression);
    return reply.result.value;
  }
  const has = selector => wait(() => evaluate(`!!document.querySelector(${JSON.stringify(selector)})`), faction + selector);
  async function click(selector) {
    const { x, y } = await wait(() => evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el || el.disabled) return;
      el.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      const x = r.x+r.width/2, y = r.y+r.height/2;
      return el.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
    })()`), faction + ' 点击 ' + selector);
    if (mobile) {
      await call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      }
    }
  }
  async function capture(name) {
    const size = await evaluate(`({width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight})`);
    assert.equal(size.width, await evaluate('document.documentElement.clientWidth'), faction + ' 横向溢出');
    assert.ok(size.width <= width, faction + ' 视口过宽');
    const { data } = await call('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, ...size, scale: 1 },
    });
    await writeFile(join(output, `${name}-${faction}.png`), Buffer.from(data, 'base64'));
  }
  async function check(game) {
    const state = `main[data-me="${faction}"][data-step="${game.history.length}"]`;
    await has(state + (game.result
      ? `[data-phase="finished"][data-result="${game.result}"]` : `[data-phase="playing"][data-turn="${game.turn}"]`));
    const locations = await evaluate(`[...document.querySelectorAll('.fog-board button:has(.piece)')]
      .map(el => Number(el.dataset.y)*9 + Number(el.dataset.x))`);
    const expected = viewMiwu(game, faction).pieces.map(p => p.y * 9 + p.x);
    assert.deepEqual(locations.sort(), expected.sort(), faction + ' 视野不符');
  }
  return { has, click, capture, check, call, evaluate, faction };
}

try {
  await connect();
  await wait(() => fetch(url + 'health').then(res => res.ok).catch(() => false), '联机服务启动');
  const players = await Promise.all([
    createPlayer('wei', 1440, 900), createPlayer('shu', 390, 844), createPlayer('wu', 390, 844),
  ]);
  const [wei, shu, wu] = players;
  const all = fn => Promise.all(players.map(fn));
  await all(p => p.has('main[data-phase="waiting"] [data-sit="' + p.faction + '"]:enabled'));
  await all(p => p.capture('waiting'));
  await all(p => p.click(`[data-sit="${p.faction}"]`));
  await all(p => p.has(`main[data-me="${p.faction}"]`));
  const start = async () => {
    await all(p => p.click('[data-ready]'));
    await all(p => p.check(newMiwuGame()));
  };
  await start();
  await all(p => p.capture('playing'));
  const line = [[4,6,4,5],[6,0,6,1],[3,2,3,3],[4,5,4,4],[6,1,6,0],[1,2,4,2],[4,4,4,3],[6,0,6,1],[4,2,4,9]];
  const cell = (x, y) => `.fog-board [data-x="${x}"][data-y="${y}"]`;
  let game = newMiwuGame();
  async function play([x, y, tx, ty]) {
    const p = players.find(player => player.faction === game.turn);
    await p.click(cell(x, y));
    await p.has(cell(tx, ty) + '.target');
    if (game.history.length === 8) await wu.capture('capture');
    await p.click(cell(tx, ty));
    game = moveMiwu(game, game.pieces.find(piece => piece.x === x && piece.y === y).id, { x: tx, y: ty });
    await all(player => player.check(game));
  }
  for (const move of line) {
    await play(move);
    if (game.history.length === 4) {
      await shu.evaluate('window.beforeReload = true');
      await shu.call('Page.reload', { ignoreCache: true });
      await wait(() => shu.evaluate('!window.beforeReload && document.readyState === "complete"').catch(() => false), '手机刷新');
      await shu.check(game);
    }
  }
  assert.equal(game.result, 'alliance');
  await all(p => p.capture('alliance'));
  await wu.click('.replay [aria-label="上一手"]');
  await wu.has(cell(4, 9) + ' .piece.wei.lord');
  await wu.click('.replay [aria-label="下一手"]');
  await wu.has(cell(4, 9) + ' .piece.wu');
  await start();
  game = newMiwuGame();
  for (const move of [[2,9,3,8],[6,0,6,1],[3,2,3,3],[6,9,5,8]]) await play(move);
  for (const x of [3, 5]) assert.equal(await wei.evaluate(
    `document.querySelector('${cell(x, 8)} .piece.wei').textContent.trim()`), '仕');
  await shu.click('[data-offer]');
  await wei.click('[data-agree]');
  await wu.click('[data-agree]');
  await all(p => p.has('main[data-phase="finished"][data-result="draw"]'));
  await wei.click('.replay [aria-label="上一手"]');
  await wei.has(cell(6, 9) + ' .piece.wei');
  await wei.click('.replay [aria-label="下一手"]');
  await wei.has(cell(5, 8) + ' .piece.wei');
  await wei.capture('draw');
  assert.deepEqual(exceptions, []);
  console.log('三人独立浏览器、桌面与手机触摸模拟、三方视野、刷新重连、九手联盟胜、再开双仕出动、和棋及复盘通过。', output);
} finally {
  socket?.close();
  browser.kill();
  server.kill();
  if (dirname(resolve(profile)) === resolve(tmpdir()) && basename(profile).startsWith('miwu-check-')) {
    await rm(profile, { recursive: true, force: true, maxRetries: 4 }).catch(() => {});
  }
}
