// node --test scripts/test-cover-scroll.mjs
// Optional real Chromium run: VIDHUSH_PLAYWRIGHT=playwright (or its absolute ESM entry).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as solid from 'solid-js/dist/solid.js'; // The browser's reactive runtime, not SSR stubs.

const app = new URL('../src/App.tsx', import.meta.url);
const hot = 'data:image/jpeg;base64,/9j/';

test('viewport controller: quiet disk reads, synchronous hot re-entry, stale reads and misses ignored', async () => {
  const requests = [], exports = {};
  let notify, disconnected = false, cached, dispose;
  const thumbs = {
    peekCover: () => cached,
    loadCover: (_, wanted, miss) => new Promise(resolve => requests.push({ wanted, miss, resolve })),
  };
  class Observer {
    constructor(callback) { notify = (...states) => callback(states.map(isIntersecting => ({ isIntersecting }))); }
    observe() {} disconnect() { disconnected = true; }
  }
  // Export the internal controller only in this test build. No duplicated UI logic.
  const { outputText } = ts.transpileModule(readFileSync(app, 'utf8') + '\nexport { useCover };', {
    fileName: 'App.tsx', compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React },
  });
  runInNewContext(outputText, { exports, IntersectionObserver: Observer,
    require: id => id === 'solid-js' ? solid : id === './lib/thumbs' ? thumbs : {} });
  const [epoch, setEpoch] = solid.createSignal(0);
  const card = solid.createRoot(end => {
    dispose = end;
    const c = exports.useCover({ path: '/vault/1' }, epoch);
    c.ref({ closest: () => null });
    return c;
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  try {
    notify(true); notify(true);
    assert.equal(requests.length, 1);
    assert.equal(card.status(), '', 'an in-flight cache read is not a cache miss');
    requests[0].miss(); assert.equal(card.status(), '正在读取封面');
    cached = hot; requests[0].resolve(hot); await settle();
    notify(true); assert.equal(card.thumb(), hot);
    notify(false); assert.equal(card.thumb(), undefined);
    notify(false, true); // latest IO entry wins; populated before a promise or paint
    assert.equal(card.thumb(), hot); assert.equal(card.status(), '');
    assert.equal(requests.length, 1, 'hot re-entry must not enqueue an async load');
    cached = undefined; notify(false); notify(true);
    assert.equal(card.status(), '');
    const stale = requests.at(-1);
    notify(false); notify(true);
    assert.equal(stale.wanted(), false);
    stale.miss(); stale.resolve('stale image'); await settle();
    assert.equal(card.thumb(), undefined); assert.equal(card.status(), '');
    const beforeLock = requests.at(-1);
    setEpoch(undefined);
    assert.equal(beforeLock.wanted(), false);
    beforeLock.resolve(hot); await settle(); assert.equal(card.thumb(), undefined);
    notify(false); notify(true); assert.equal(requests.length, 3);
    setEpoch(1); assert.equal(requests.length, 4);
    requests.at(-1).resolve(hot); await settle();
    setEpoch(undefined); assert.equal(card.thumb(), undefined, 'clear visible image on lock');
    setEpoch(2);
  } finally { dispose(); }
  assert.equal(disconnected, true);
  const late = requests.at(-1); assert.equal(late.wanted(), false);
  late.miss(); late.resolve(hot); await settle(); assert.equal(card.thumb(), undefined);
});

test('Chromium: actual list/grid scroll away and back; no offscreen images, repeat IPC or hot placeholder',
  { skip: !process.env.VIDHUSH_PLAYWRIGHT && 'set VIDHUSH_PLAYWRIGHT to run the browser proof', timeout: 90000 }, async t => {
    const { chromium } = await import(process.env.VIDHUSH_PLAYWRIGHT);
    const { build } = await import('vite');
    const { createServer } = await import('node:http');
    const bundle = await build({ root: fileURLToPath(new URL('../', app)), logLevel: 'error', build: { write: false } });
    const assets = new Map(bundle.output.map(a => [a.fileName, a.type === 'asset' ? a.source : a.code]));
    const server = createServer((req, res) => {
      const path = req.url === '/' ? 'index.html' : req.url.slice(1);
      if (!assets.has(path)) { res.writeHead(404).end(); return; }
      res.setHeader('content-type', path.endsWith('.html') ? 'text/html' : path.endsWith('.css') ? 'text/css' : 'application/javascript');
      res.end(assets.get(path));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
    t.after(() => browser.close());
    for (const view of ['list', 'grid']) {
      const page = await browser.newPage({ viewport: { width: 400, height: 460 } });
      try {
        await page.addInitScript(view => {
          localStorage.setItem('vh-view', view);
          const entries = Array.from({ length: 60 }, (_, i) => ({ path: `/vault/${i}.vhush`, name: `clip-${i}.mp4`,
            category: 'default', ext: 'mp4', encrypted: true, modified: 123, addedAt: 123, size: 1024, originDir: '' }));
          const data = document.createElement('canvas').toDataURL('image/jpeg');
          window.proof = { reads: [], hotChecks: [], readable: true };
          window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
            if (cmd === 'bootstrap') return { roots: ['/vault'], categories: [{ id: 'default', name: 'Private' }],
              entries: structuredClone(entries), platform: 'android', settings: { locked: false, mode: 'aes', hasPassword: true } };
            if (cmd === 'check_access') return [{ path: '/vault', exists: true, readable: window.proof.readable }];
            if (cmd === 'read_cached_thumbnail') { window.proof.reads.push(args.path); return data; }
            throw Error(`Unexpected IPC ${cmd}`);
          } };
          const RealObserver = window.IntersectionObserver;
          window.IntersectionObserver = class extends RealObserver {
            constructor(cb, opts) { super((items, observer) => {
              cb(items, observer);
              for (const { target, isIntersecting } of items) {
                if (isIntersecting && target.dataset.reenter) window.proof.hotChecks.push({
                  hasImage: !!target.querySelector('img[src^="data:"]'), loading: (target.title + target.textContent).includes('正在读取封面'),
                });
              }
            }, opts); }
          };
        }, view);
        await page.goto(`http://127.0.0.1:${server.address().port}/`);
        const first = page.locator('main img').first();
        await first.waitFor({ timeout: 15000 });
        await first.evaluate(img => { img.parentElement.dataset.reenter = 'yes'; });
        await page.locator('main').evaluate(el => { el.scrollTop = el.scrollHeight; });
        await page.waitForFunction(() => !document.querySelector('[data-reenter] img') && window.proof.reads.includes('/vault/59.vhush'));
        await page.locator('main').evaluate(el => { el.scrollTop = 0; });
        await page.waitForFunction(() => window.proof.hotChecks.length);
        const result = await page.evaluate(() => window.proof);
        assert.deepEqual(result.hotChecks, [{ hasImage: true, loading: false }], view);
        assert.equal(result.reads.filter(p => p === '/vault/0.vhush').length, 1, view);
        assert.ok(result.reads.length < 60, `${view}: outside the prefetch band must not read`);
        await page.evaluate(() => {
          Object.defineProperty(document, 'hidden', { value: true, configurable: true });
          document.dispatchEvent(new Event('visibilitychange'));
        });
        assert.equal(await page.locator('main img').count(), 0, `${view}: hide drops all mounted URLs`);
        await page.evaluate(() => {
          window.proof.readable = false;
          delete document.hidden;
          document.dispatchEvent(new Event('visibilitychange'));
        });
        await page.getByText('没有「所有文件访问权限」', { exact: false }).waitFor();
        assert.equal(await page.locator('main img').count(), 0, `${view}: no rehydration without access`);
        await page.evaluate(() => {
          window.proof.readable = true;
          document.dispatchEvent(new Event('visibilitychange'));
        });
        await page.locator('[data-reenter] img').waitFor();
        assert.equal(await page.evaluate(() => window.proof.reads.filter(p => p === '/vault/0.vhush').length), 2,
          `${view}: access restoration must perform a fresh authorized disk read`);
      } finally { await page.close(); }
    }
  });
