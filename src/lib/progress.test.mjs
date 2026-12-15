// Run with: node --experimental-vm-modules --test src/lib/progress.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm';
import ts from 'typescript';

// Exercise the real bridge and demo, replacing only the native modules, timeouts and thumbnail cache.
async function load({ native = true, listen, invoke } = {}) {
  const context = createContext({ window: native ? { __TAURI_INTERNALS__: {} } : {}, setTimeout: fn => queueMicrotask(fn) });
  const source = file => new SourceTextModule(ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText, { context });
  const mock = exports => new SyntheticModule(Object.keys(exports), function () {
    for (const [k,v] of Object.entries(exports)) this.setExport(k,v);
  }, { context });
  const api = source('./api.ts'), progress = source('./progress.ts');
  const modules = { './progress': progress, './thumbs': mock({ demoThumbBytes: () => 0, dropCoverSession: () => {} }),
    '@tauri-apps/api/event': mock({ listen }), '@tauri-apps/api/core': mock({ invoke, convertFileSrc: p => p }) };
  await api.link(name => modules[name]);
  await api.evaluate();
  return { api: api.namespace.api, progress: progress.namespace };
}

test('hide and scan listen before invoke, filter jobs and detach on success or failure', async () => {
  const args = [], events = [], seen = [];
  let handler, stopped = 0;
  const { api } = await load({ listen: async (name, fn) => {
    await Promise.resolve(); events.push(name); handler = fn;
    return () => { stopped++; };
  }, invoke: async (name, params) => {
    args.push([name, JSON.parse(JSON.stringify(params))]);
    handler({ payload: { jobId: 'stale' } }); handler({ payload: { jobId: params.jobId } });
    if (name === 'scan_vault_files') throw Error('failed');
    return 1;
  } });
  const accept = p => seen.push(p.jobId), signal = new AbortController().signal;
  assert.equal(await api.hide(['a'], 'default', 'h', accept, signal), 1);
  handler({ payload: { jobId: 'h' } });
  await assert.rejects(api.scanVaultFiles('s', accept, signal), /failed/);
  assert.deepEqual(events, ['hide-progress','vault-scan-progress']);
  assert.deepEqual(args, [['hide_videos',{ paths:['a'], category:'default', jobId:'h' }],['scan_vault_files',{ jobId:'s' }]]);
  assert.deepEqual(seen, ['h','s']); assert.equal(stopped, 2);
});

test('unmount during pending registration does not start the command or leak a listener', async () => {
  let resolve, stops = 0, invoked = false;
  const { api } = await load({ listen: () => new Promise(r => { resolve = r; }), invoke: () => { invoked = true; } });
  const controller = new AbortController();
  const result = api.scanVaultFiles('s', () => {}, controller.signal);
  controller.abort(); resolve(() => { stops++; });
  await assert.rejects(result); assert.equal(invoked, false); assert.equal(stops, 1);
});

test('rate uses actual streamed byte deltas, never rename jumps or cross-file samples', async () => {
  const { progress } = await load();
  const sample = progress.measureHideRate();
  const rate = (phase, fileIndex, bytesDone, t) => sample({ phase, fileIndex, bytesDone }, t);
  assert.equal(rate('renaming', 1, 2000000, 0), undefined);
  assert.equal(rate('copying', 2, 2000000, 100), undefined);
  assert.equal(rate('copying', 2, 2000100, 200), undefined);
  assert.equal(rate('copying', 2, 2000500, 600), 1000);
  assert.equal(rate('encrypting', 3, 2000800, 900), undefined);
  assert.equal(rate('finalizing', 3, 2000900, 1000), undefined);
});

test('browser scan discovers fixture files on internal and removable volumes, with idempotent repeats', async () => {
  const { api } = await load({ native: false });
  const before = await api.bootstrap(), events = [], signal = new AbortController().signal;
  const scan = () => api.scanVaultFiles('s', p => events.push(p), signal);
  const first = await scan(), after = await api.bootstrap(), second = await scan();
  assert.equal(first.added, 2); assert.equal(first.existing, before.entries.length);
  assert.equal(first.volumes, 2); assert.equal(second.added, 0);
  assert.equal(second.existing, after.entries.length);
  assert.ok(after.entries.find(e => e.path.startsWith('/storage/1A2B-3C4D/') && e.path.endsWith('.vhush')));
  assert.deepEqual(events.map(p => p.volumes), [1,2,1,2]);
  const [picked] = await api.pickVideos(), updates = [];
  assert.equal(await api.hide([picked.path], 'default', 'h', p => updates.push(p), signal), 1);
  assert.equal(updates[0].fileIndex, 1); assert.equal(updates[0].fileName, picked.name); assert.equal(updates[0].phase,'demo');
});
