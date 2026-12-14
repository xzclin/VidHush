// Tests the production request queue, replacing only the native IPC and UI dependencies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm';
import ts from 'typescript';

test('encrypted entries load; stale queued covers never repopulate a cleared cache', async () => {
  const calls = [];
  let release;
  const mocks = {
    invoke: async (cmd, args) => {
      calls.push([cmd, args?.path]);
      if (calls.length === 1) await new Promise(r => { release = r; });
      return cmd === 'get_thumbnail' ? 'data:image/jpeg;base64,/9j/' : 0;
    },
    createSignal: initial => [() => initial, next => { initial = next; }],
    errText: String,
  };
  const context = createContext({ window: { __TAURI_INTERNALS__: {} } });
  const source = readFileSync(new URL('../src/lib/thumbs.ts', import.meta.url), 'utf8');
  const module = new SourceTextModule(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022,
  }}).outputText, { context });
  await module.link(() => new SyntheticModule(Object.keys(mocks), function () {
    for (const [key, value] of Object.entries(mocks)) this.setExport(key, value);
  }, { context }));
  await module.evaluate();
  const { loadCover, clearCoverCache } = module.namespace;
  const entry = { path: 'vault/demo', encrypted: true };
  const visible = () => true;
  const first = loadCover(entry, visible);
  const next = loadCover(entry, visible);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(calls, [['get_thumbnail', entry.path]]);
  const clear = clearCoverCache();
  release();
  assert.equal(await first, undefined);
  assert.equal(await next, undefined);
  await clear;
  assert.deepEqual(calls, [['get_thumbnail', entry.path], ['clear_thumbnail_cache', undefined]]);
  assert.match(await loadCover(entry, visible), /^data:image\/jpeg/);
  await loadCover(entry, () => false);
  assert.equal(calls.length, 3);
});
