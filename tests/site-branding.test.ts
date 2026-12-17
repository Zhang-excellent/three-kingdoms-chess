import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

test('site icon assets and favicon links are present', () => {
  const html = readFileSync('index.html', 'utf8');
  for (const file of [
    'public/favicon.ico',
    'public/favicon-16x16.png',
    'public/favicon-32x32.png',
    'public/apple-touch-icon.png',
    'public/android-chrome-192x192.png',
    'public/android-chrome-512x512.png',
    'public/favicon.svg',
    'public/site.webmanifest',
  ]) {
    assert.equal(existsSync(file), true, `${file} should exist`);
  }
  assert.match(html, /rel="icon"[^>]*favicon\.ico/);
  assert.match(html, /rel="icon"[^>]*favicon-32x32\.png/);
  assert.match(html, /rel="apple-touch-icon"/);
  assert.match(html, /rel="manifest"/);
});
