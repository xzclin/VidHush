// node --test scripts/test-play-progress.mjs
// Exercises production code: the App preparation controller, the native/browser
// preparePlay bridge, and the Player's real <video> buffering observer.
// Only native modules, timers and the player instance are replaced.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const base = new URL('../src/', import.meta.url);
let nextId = 0;
const crypto = { randomUUID: () => `job-${++nextId}` };

function loadTs(file, { mocks = {}, globals = {} } = {}) {
  const module = { exports: {} };
  const { outputText } = ts.transpileModule(readFileSync(new URL(file, base), 'utf8'), {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  });
  runInNewContext(outputText, {
    module,
    exports: module.exports,
    require: id => {
      if (id in mocks) return mocks[id];
      throw new Error(`unexpected require ${id}`);
    },
    console,
    setTimeout,
    clearTimeout,
    setImmediate,
    AbortController,
    performance: globalThis.performance,
    crypto,
    ...globals,
  });
  return module.exports;
}

function loadProgress(listen = async () => () => {}) {
  return loadTs('lib/progress.ts', {
    mocks: { '@tauri-apps/api/event': { listen } },
  });
}

function loadApi({ native = true, listen, invoke }) {
  const progress = loadProgress(listen);
  return loadTs('lib/api.ts', {
    mocks: {
      '@tauri-apps/api/event': { listen },
      '@tauri-apps/api/core': { invoke, convertFileSrc: path => path },
      './progress': progress,
      './thumbs': { demoThumbBytes: () => 0, dropCoverSession: () => {} },
    },
    globals: { window: native ? { __TAURI_INTERNALS__: {} } : {} },
  }).api;
}

test('preparation modal opens immediately, double taps are ignored, and 100% waits for success', async () => {
  const { createPlayPrepare, playPrepView } = loadProgress();
  const states = [];
  const calls = [];
  let receive, resolve;
  const prep = createPlayPrepare({
    prepare: (path, jobId, onProgress, signal) => {
      calls.push({ path, jobId, signal });
      receive = onProgress;
      return new Promise(done => { resolve = done; });
    },
    onChange: state => states.push(state),
  });

  const running = prep.start('海边.mov', '/vault/海边.mov.vhush');
  assert.equal(states.length, 1);
  assert.equal(states[0].phase, 'preparing');
  assert.equal(states[0].complete, false);
  assert.equal(prep.busy, true);
  assert.equal(calls.length, 1);
  assert.equal(typeof calls[0].jobId, 'string');
  let view = playPrepView(states[0]);
  assert.equal(view.indeterminate, true);
  assert.equal(view.percent, undefined);
  assert.equal(view.label, '正在准备');

  // A second play() while the modal is open must not invoke preparePlay again.
  assert.equal(await prep.start('other.mov', '/vault/other.vhush'), undefined);
  assert.equal(calls.length, 1);
  assert.equal(states.length, 1);

  receive({ jobId: calls[0].jobId, fileName: '海边.mov', bytesDone: 250, bytesTotal: 1000, phase: 'decrypting' });
  view = playPrepView(states.at(-1));
  assert.equal(view.percent, 25);
  assert.equal(view.indeterminate, false);
  assert.equal(view.label, '正在解密');

  // Even if all bytes are reported, the running percentage is capped below 100.
  receive({ jobId: calls[0].jobId, fileName: '海边.mov', bytesDone: 1000, bytesTotal: 1000, phase: 'ready' });
  view = playPrepView(states.at(-1));
  assert.equal(view.percent, 99);
  assert.equal(view.label, '正在收尾');
  assert.equal(states.at(-1).complete, false);

  resolve('/cache/海边.mov');
  assert.equal(await running, '/cache/海边.mov');
  view = playPrepView(states.at(-1));
  assert.equal(view.percent, 100);
  assert.equal(view.label, '准备就绪');
  assert.equal(states.at(-1).complete, true);
  // The caller still owns the modal while handing off to the system player.
  assert.equal(prep.busy, true);
  assert.equal(prep.state().phase, 'ready');

  prep.close();
  assert.equal(prep.busy, false);
  assert.equal(prep.state(), null);
  assert.equal(states.at(-1), null);
});

test('rename-mode metadata with no bytes stays indeterminate until native success', async () => {
  const { createPlayPrepare, playPrepView } = loadProgress();
  const states = [];
  let receive, resolve, jobId;
  const prep = createPlayPrepare({
    prepare: (path, id, onProgress) => {
      jobId = id;
      receive = onProgress;
      return new Promise(done => { resolve = done; });
    },
    onChange: state => states.push(state),
  });
  const running = prep.start('rename.mov', '/vault/rename.mov.vhush');
  receive({ jobId, fileName: 'rename.mov', bytesDone: 0, bytesTotal: 0, phase: 'preparing' });
  let view = playPrepView(states.at(-1));
  assert.equal(view.indeterminate, true);
  assert.equal(view.percent, undefined);

  receive({ jobId, fileName: 'rename.mov', bytesDone: 0, bytesTotal: 0, phase: 'ready' });
  view = playPrepView(states.at(-1));
  assert.equal(view.indeterminate, true);
  assert.equal(view.percent, undefined);
  assert.equal(view.label, '正在收尾');

  resolve('/vault/rename.mov');
  await running;
  view = playPrepView(states.at(-1));
  assert.equal(view.percent, 100);
  assert.equal(states.at(-1).complete, true);
});

test('preparation errors close the modal and release the guard for another play', async () => {
  const { createPlayPrepare } = loadProgress();
  const states = [];
  let attempts = 0;
  const prep = createPlayPrepare({
    prepare: async () => {
      attempts++;
      if (attempts === 1) throw new Error('解密失败');
      return '/cache/retry.mov';
    },
    onChange: state => states.push(state),
  });
  await assert.rejects(prep.start('retry.mov', '/vault/retry.mov.vhush'), /解密失败/);
  assert.equal(states.at(-1), null);
  assert.equal(prep.busy, false);
  assert.equal(await prep.start('retry.mov', '/vault/retry.mov.vhush'), '/cache/retry.mov');
  assert.equal(attempts, 2);
  prep.close();
});

test('cancel aborts the native job, clears the modal and ignores late events or results', async () => {
  const { createPlayPrepare } = loadProgress();
  const states = [];
  let receive, resolve, signal, jobId;
  const discarded = [];
  const prep = createPlayPrepare({
    prepare: (path, id, onProgress, abortSignal) => {
      jobId = id;
      receive = onProgress;
      signal = abortSignal;
      return new Promise(done => { resolve = done; });
    },
    onChange: state => states.push(state),
    discard: path => discarded.push(path),
  });
  const running = prep.start('cancel.mov', '/vault/cancel.mov.vhush');
  receive({ jobId, fileName: 'cancel.mov', bytesDone: 10, bytesTotal: 100, phase: 'decrypting' });
  const before = states.length;
  prep.cancel();
  assert.equal(signal.aborted, true);
  assert.equal(prep.busy, false);
  assert.equal(prep.state(), null);
  assert.equal(states.length, before + 1);
  assert.equal(states.at(-1), null);

  receive({ jobId, fileName: 'cancel.mov', bytesDone: 50, bytesTotal: 100, phase: 'decrypting' });
  assert.equal(states.length, before + 1);
  resolve('/cache/cancel.mov');
  assert.equal(await running, undefined);
  assert.deepEqual(discarded, ['/cache/cancel.mov'], 'late plaintext must be cleaned even after unmount');
  assert.equal(states.length, before + 1);
  assert.equal(prep.busy, false);
});

test('closing while preparation is still pending discards the late temp too', async () => {
  const { createPlayPrepare } = loadProgress();
  const discarded = [];
  let resolve;
  const states = [];
  const prep = createPlayPrepare({
    prepare: () => new Promise(done => { resolve = done; }),
    onChange: state => states.push(state),
    discard: path => discarded.push(path),
  });
  const running = prep.start('closed.mov', '/vault/closed.mov.vhush');
  prep.close();
  assert.equal(prep.busy, false);
  assert.equal(states.at(-1), null);
  resolve('/cache/closed.mov');
  assert.equal(await running, undefined);
  assert.deepEqual(discarded, ['/cache/closed.mov']);
});

test('speed is derived only from observed decrypt bytes of one file', () => {
  const { measurePlayRate } = loadProgress();
  const sample = measurePlayRate();
  const rate = (phase, fileName, bytesDone, time) =>
    sample({ jobId: 'j', fileName, bytesDone, bytesTotal: 0, phase }, time);
  assert.equal(rate('preparing', 'a.mov', 0, 0), undefined);
  assert.equal(rate('decrypting', 'a.mov', 100, 100), undefined);
  assert.equal(rate('decrypting', 'a.mov', 500, 500), 1000);
  assert.equal(rate('decrypting', 'b.mov', 0, 600), undefined);
  assert.equal(rate('ready', 'b.mov', 1000, 700), undefined);
});

test('preparePlay listens before invoking, filters jobs, and detaches on success or failure', async () => {
  let handler, stops = 0;
  const order = [];
  const seen = [];
  const invocations = [];
  const listen = async (event, fn) => {
    await Promise.resolve();
    order.push(`listen:${event}`);
    handler = fn;
    return () => { stops++; };
  };
  const invoke = async (command, args) => {
    order.push(`invoke:${command}`);
    invocations.push([command, { ...args }]);
    assert.ok(handler, 'listener must exist before the native command is invoked');
    handler({ payload: { jobId: 'stale', fileName: 'x', bytesDone: 1, bytesTotal: 2, phase: 'decrypting' } });
    handler({ payload: { jobId: args.jobId, fileName: 'a.mp4', bytesDone: 5, bytesTotal: 10, phase: 'decrypting' } });
    return '/cache/a.mp4';
  };
  const api = loadApi({ native: true, listen, invoke });
  assert.equal(
    await api.preparePlay('/vault/a.mp4.vhush', 'job-1', p => seen.push(p), new AbortController().signal),
    '/cache/a.mp4',
  );
  assert.deepEqual(order, ['listen:play-progress', 'invoke:prepare_play']);
  assert.deepEqual(invocations, [['prepare_play', { path: '/vault/a.mp4.vhush', jobId: 'job-1' }]]);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].bytesDone, 5);
  assert.equal(stops, 1);

  const failing = loadApi({
    native: true,
    listen: async () => () => { stops++; },
    invoke: async () => { throw new Error('failed'); },
  });
  await assert.rejects(
    failing.preparePlay('/vault/b.vhush', 'job-2', () => {}, new AbortController().signal),
    /failed/,
  );
  assert.equal(stops, 2);
});

test('aborting preparePlay detaches the native listener while the command is pending', async () => {
  let handler, stops = 0, started, resume;
  const seen = [];
  const api = loadApi({
    native: true,
    listen: async (event, fn) => {
      assert.equal(event, 'play-progress');
      handler = fn;
      return () => { stops++; };
    },
    invoke: async () => {
      started();
      return new Promise(done => { resume = done; });
    },
  });
  const commandStarted = new Promise(done => { started = done; });
  const controller = new AbortController();
  const running = api.preparePlay('/vault/a.vhush', 'job', p => seen.push(p), controller.signal);
  await commandStarted;
  controller.abort();
  assert.equal(stops, 1);
  handler({ payload: { jobId: 'job', fileName: 'a', bytesDone: 1, bytesTotal: 2, phase: 'decrypting' } });
  await new Promise(done => setImmediate(done));
  assert.equal(seen.length, 0);
  resume('/cache/a');
  assert.equal(await running, '/cache/a');
});

test('browser preparePlay emits honest zero-byte phases and respects abort', async () => {
  const api = loadApi({
    native: false,
    listen: async () => () => {},
    invoke: async () => { throw new Error('no native command in browser'); },
  });
  const seen = [];
  const path = '/storage/emulated/0/Movies/海边的下午.mov.vhush';
  assert.equal(
    await api.preparePlay(path, 'job', p => seen.push(p), new AbortController().signal),
    path,
  );
  assert.deepEqual(seen.map(p => p.phase), ['preparing', 'ready']);
  assert.ok(seen.every(p => p.bytesDone === 0 && p.bytesTotal === 0));
  assert.ok(seen.every(p => p.fileName === '海边的下午.mov'));

  const aborted = new AbortController();
  aborted.abort();
  const none = [];
  await assert.rejects(
    api.preparePlay(path, 'job', p => none.push(p), aborted.signal),
    /操作未开始/,
  );
  assert.equal(none.length, 0);
});

test('Player buffering observer: initial canplay, later stalls, pause, ended and error', () => {
  const player = loadTs('Player.tsx', {
    mocks: {
      'solid-js': {
        Show: () => null,
        createSignal: () => [() => undefined, () => {}],
        onCleanup: () => {},
        onMount: () => {},
      },
      artplayer: class FakeArtplayer {},
      './icons': { IconChevron: () => null, IconX: () => null },
    },
  });
  const observe = player.observeVideoBuffering;
  assert.equal(typeof observe, 'function');

  class FakeVideo extends EventTarget {
    constructor({ duration = 100, readyState = 0, paused = false, error = null, end = 25 } = {}) {
      super();
      this.duration = duration;
      this.readyState = readyState;
      this.paused = paused;
      this.error = error;
      this.end = end;
    }
    get buffered() {
      return { length: 1, end: () => this.end };
    }
    emit(type) { this.dispatchEvent(new Event(type)); }
  }

  const video = new FakeVideo();
  const states = [];
  const stop = observe(video, state => states.push({ ...state }), true);
  assert.deepEqual(states[0], { visible: true, buffered: 0.25 });

  video.end = 40;
  video.emit('progress');
  assert.deepEqual(states.at(-1), { visible: true, buffered: 0.4 });

  video.emit('playing');
  assert.deepEqual(states.at(-1), { visible: false, buffered: undefined });

  video.end = 60;
  video.emit('waiting');
  assert.deepEqual(states.at(-1), { visible: true, buffered: 0.6 });

  video.emit('canplay');
  assert.deepEqual(states.at(-1), { visible: false, buffered: undefined });

  video.emit('waiting');
  assert.equal(states.at(-1).visible, true);
  video.paused = true;
  video.emit('pause');
  assert.equal(states.at(-1).visible, false);
  const pausedCount = states.length;
  video.emit('waiting');
  assert.equal(states.length, pausedCount, 'a paused player must not show the loader');

  video.paused = false;
  video.emit('waiting');
  assert.equal(states.at(-1).visible, true);
  video.emit('ended');
  assert.equal(states.at(-1).visible, false);
  const endedCount = states.length;
  video.emit('waiting');
  assert.equal(states.length, endedCount, 'ended players must not show the loader');

  const errorVideo = new FakeVideo();
  const errorStates = [];
  observe(errorVideo, state => errorStates.push({ ...state }), true);
  errorVideo.emit('error');
  assert.equal(errorStates.at(-1).visible, false);
  const errorCount = errorStates.length;
  errorVideo.emit('waiting');
  assert.equal(errorStates.length, errorCount, 'failed videos must not show the loader');

  const readyVideo = new FakeVideo({ readyState: 4 });
  const readyStates = [];
  observe(readyVideo, state => readyStates.push({ ...state }), true);
  assert.equal(readyStates[0].visible, false, 'an already ready video starts without the loader');

  const liveVideo = new FakeVideo({ duration: NaN });
  const liveStates = [];
  observe(liveVideo, state => liveStates.push({ ...state }), true);
  assert.equal(liveStates[0].visible, true);
  assert.equal(liveStates[0].buffered, undefined, 'unknown duration shows an indeterminate loader');

  const detached = new FakeVideo();
  const detachedStates = [];
  const detach = observe(detached, state => detachedStates.push({ ...state }), true);
  const detachCount = detachedStates.length;
  detach();
  detach();
  detached.emit('waiting');
  detached.emit('progress');
  assert.equal(detachedStates.length, detachCount);
});
