// Exercise the production loader with deterministic native responses. No timing thresholds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm';
import { createSignal } from 'solid-js/dist/solid.js';
import ts from 'typescript';

const source = ts.transpileModule(readFileSync(new URL('../src/lib/thumbs.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const visible = () => true;
const entry = id => ({ path: `/vault/${id}.vhush`, encrypted: true });
const jpeg = id => `data:image/jpeg;base64,${Buffer.from(id).toString('base64')}`;
const turn = () => new Promise(resolve => setImmediate(resolve));
const read = 'read_cached_thumbnail', generate = 'get_thumbnail', clear = 'clear_thumbnail_cache';

async function loader(globals = { window: { __TAURI_INTERNALS__: {} } }) {
  const calls = [];
  const invoke = (cmd, args) => new Promise((resolve, reject) => calls.push({ cmd, path: args?.path, resolve, reject }));
  const imports = { '@tauri-apps/api/core': { invoke }, 'solid-js': { createSignal }, './api': { errText: String } };
  const context = createContext(globals), mod = new SourceTextModule(source, { context });
  await mod.link(id => new SyntheticModule(Object.keys(imports[id]), function () {
    for (const [k, v] of Object.entries(imports[id])) this.setExport(k, v);
  }, { context }));
  await mod.evaluate();
  const take = async (cmd, item) => {
    await turn();
    const req = calls.shift();
    assert.deepEqual(req && [req.cmd, req.path], [cmd, item?.path]);
    return req;
  };
  const idle = async () => { await turn(); assert.deepEqual(calls, [], 'unexpected IPC'); };
  return { ...mod.namespace, take, idle };
}

test('encrypted disk hits are quiet, available synchronously, and retained by a bounded LRU', async () => {
  const q = await loader(), a = entry('0');
  let misses = 0;
  const load = item => q.loadCover(item, visible, () => misses++);
  const first = load(a);
  assert.equal(q.peekCover(a), undefined);
  (await q.take(read, a)).resolve(jpeg('0'));
  assert.equal(await first, jpeg('0'));
  assert.equal(q.peekCover(a), jpeg('0'));
  assert.equal(await load(a), jpeg('0')); await q.idle();
  for (let i = 1; i < 32; ++i) {
    const e = entry(String(i)), p = load(e);
    (await q.take(read, e)).resolve(jpeg(String(i))); await p;
  }
  assert.equal(q.peekCover(a), jpeg('0')); // Promote oldest to most recently used.
  const extra = entry('32'), p = load(extra);
  (await q.take(read, extra)).resolve(jpeg('32')); await p;
  assert.equal(q.peekCover(entry('1')), undefined);
  assert.equal(q.peekCover(a), jpeg('0')); assert.equal(misses, 0);
  assert.equal(await q.loadCover(a, () => false), undefined); await q.idle();
});

test('disk reads bypass slow generation; only a genuine miss shows loading, and extraction stays serialized', async () => {
  const q = await loader(), a = entry('A'), b = entry('B'), c = entry('C'), misses = [];
  const load = e => q.loadCover(e, visible, () => misses.push(e.path));
  const slow = load(a);
  const probe = await q.take(read, a); assert.deepEqual(misses, []);
  probe.resolve(null);
  const extracting = await q.take(generate, a); assert.deepEqual(misses, [a.path]);
  const queued = load(c), hit = load(b);
  (await q.take(read, c)).resolve(null);
  (await q.take(read, b)).resolve(jpeg('B'));
  assert.equal(await hit, jpeg('B')); assert.deepEqual(misses, [a.path, c.path]);
  await q.idle(); // C's generation must not start yet.
  extracting.resolve(jpeg('A')); assert.equal(await slow, jpeg('A'));
  (await q.take(generate, c)).resolve(jpeg('C')); assert.equal(await queued, jpeg('C'));
  assert.equal(q.peekCover(a), jpeg('A')); assert.equal(q.peekCover(b), jpeg('B')); await q.idle();
});

test('clear drops memory now, fences active generation and disk reads, prevents queued stale work, and gates new probes', async () => {
  const q = await loader(), a = entry('A'), b = entry('B'), c = entry('C'), hot = entry('hot');
  const load = e => q.loadCover(e, visible);
  const old = load(hot); (await q.take(read, hot)).resolve(jpeg('old')); await old;
  const slow = load(a); (await q.take(read, a)).resolve(null);
  const writer = await q.take(generate, a);
  const staleHit = load(b), queued = load(c);
  const reader = await q.take(read, b); (await q.take(read, c)).resolve(null); await q.idle();
  const epoch = q.coverEpoch();
  const clearing = q.clearCoverCache(), after = load(a);
  assert.equal(q.coverEpoch(), epoch + 1); assert.equal(q.peekCover(hot), undefined);
  reader.resolve(jpeg('late read')); assert.equal(await staleHit, undefined); assert.equal(q.peekCover(b), undefined);
  await q.idle(); writer.resolve(jpeg('late generation'));
  assert.equal(await slow, undefined); assert.equal(await queued, undefined); assert.equal(q.peekCover(a), undefined);
  const clearIPC = await q.take(clear); await q.idle(); // No new reads during native clear.
  clearIPC.resolve(1); await clearing;
  (await q.take(read, a)).resolve(jpeg('fresh')); assert.equal(await after, jpeg('fresh'));
  assert.equal(q.peekCover(a), jpeg('fresh')); await q.idle();
});

test('session drop ignores late read/miss/error/generation without issuing native clear', async () => {
  const q = await loader(), a = entry('A'), b = entry('B'), c = entry('C'), d = entry('D');
  let misses = 0;
  const load = e => q.loadCover(e, visible, () => ++misses);
  const generating = load(a); (await q.take(read, a)).resolve(null);
  const writer = await q.take(generate, a);
  const hit = load(b), miss = load(c), failure = load(d);
  const lateHit = await q.take(read, b), lateMiss = await q.take(read, c), lateError = await q.take(read, d);
  q.dropCoverSession();
  writer.resolve(jpeg('A')); lateHit.resolve(jpeg('B')); lateMiss.resolve(null); lateError.reject(Error('old session'));
  assert.deepEqual(await Promise.all([generating, hit, miss, failure]), [undefined, undefined, undefined, undefined]);
  assert.equal(misses, 1); assert.equal(q.thumbError(), '');
  assert.equal(q.peekCover(a), undefined); assert.equal(q.peekCover(b), undefined); await q.idle();
});

test('read failure does not generate; extraction and clear failure recover without poisoning the queue', async () => {
  const q = await loader(), e = entry('failure'); let misses = 0;
  const load = () => q.loadCover(e, visible, () => misses++);
  const denied = load(); (await q.take(read, e)).reject(Error('permission denied'));
  assert.equal(await denied, undefined); assert.match(q.thumbError(), /permission denied/); assert.equal(misses, 0); await q.idle();
  const broken = load(); (await q.take(read, e)).resolve(null); (await q.take(generate, e)).reject(Error('bad frame'));
  assert.equal(await broken, undefined); assert.match(q.thumbError(), /bad frame/); assert.equal(misses, 1);
  const clearing = assert.rejects(q.clearCoverCache(), /clear failed/), retry = load();
  (await q.take(clear)).reject(Error('clear failed')); await clearing;
  (await q.take(read, e)).resolve(null); (await q.take(generate, e)).resolve(jpeg('ok'));
  assert.equal(await retry, jpeg('ok')); assert.equal(q.thumbError(), ''); await q.idle();
});

test('late browser decode cannot recreate a cleared demo frame', async () => {
  const video = { load() {}, canPlayType: () => 'probably', removeAttribute() {} };
  const canvas = { getContext: () => ({ drawImage() {} }), toDataURL: () => jpeg('late demo') };
  const q = await loader({ window: { setTimeout: () => 1, clearTimeout() {} }, atob,
    document: { createElement: tag => tag === 'video' ? video : canvas } });
  const e = { ...entry('demo'), demoUrl: '/demo/demo.mp4' };
  const stale = q.loadCover(e, visible); await turn();
  assert.equal(typeof video.onseeked, 'function');
  q.dropCoverSession(); video.onseeked();
  assert.equal(await stale, undefined); assert.equal(q.peekCover(e), undefined); assert.equal(q.demoThumbBytes(), 0);
});
