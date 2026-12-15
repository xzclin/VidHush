import { listen } from "@tauri-apps/api/event";

export type HideProgress = {
  jobId: string; fileIndex: number; fileCount: number; fileName: string;
  bytesDone: number; bytesTotal: number; phase: string;
};
export type ScanProgress = { jobId: string; files: number; found: number; volumes: number };
export type ScanResult = { added: number; existing: number; skipped: number; volumes: number; errors: number };
export type PlayProgress = {
  jobId: string; fileName: string; bytesDone: number; bytesTotal: number; phase: string;
};

const playPhaseLabels: Record<string, string> = {
  preparing: "正在准备", decrypting: "正在解密", ready: "准备就绪",
};
export const playPhaseLabel = (phase: string) => playPhaseLabels[phase] ?? "正在准备";

// App-level preparation state. `complete` is set only when the native command
// resolved successfully, never from an optimistic byte count.
export type PlayPrep = {
  fileName: string;
  phase: string;
  bytesDone: number;
  bytesTotal: number;
  rate?: number;
  complete: boolean;
};
export type PlayPrepView = {
  fileName: string;
  phase: string;
  label: string;
  percent?: number;
  indeterminate: boolean;
  bytesDone: number;
  bytesTotal: number;
  rate?: number;
};

// Rename mode only reports metadata preparation (no bytes), so it stays
// indeterminate. A running percentage is clamped to 99 until command success.
export function playPrepView(state: PlayPrep | null): PlayPrepView | undefined {
  if (!state) return undefined;
  let percent: number | undefined;
  if (state.complete) {
    percent = 100;
  } else if (state.bytesTotal > 0 && (state.phase === "decrypting" || state.phase === "ready")) {
    percent = Math.min(99, Math.max(0, Math.floor((state.bytesDone / state.bytesTotal) * 100)));
  }
  return {
    fileName: state.fileName,
    phase: state.phase,
    label: state.complete ? "准备就绪" : state.phase === "ready" ? "正在收尾" : playPhaseLabel(state.phase),
    percent,
    indeterminate: percent === undefined,
    bytesDone: state.bytesDone,
    bytesTotal: state.bytesTotal,
    rate: state.phase === "decrypting" ? state.rate : undefined,
  };
}

// Only compare observed bytes within one streaming decrypt of the same file.
export function measurePlayRate() {
  let sample: { fileName: string; bytes: number; time: number } | undefined;
  let rate: number | undefined;
  return (p: PlayProgress, time = performance.now()) => {
    if (p.phase !== "decrypting") {
      sample = undefined;
      return (rate = undefined);
    }
    if (!sample || sample.fileName !== p.fileName || p.bytesDone < sample.bytes) {
      rate = undefined;
    } else {
      const elapsed = time - sample.time;
      if (elapsed < 300) return rate;
      rate = 1000 * (p.bytesDone - sample.bytes) / elapsed;
    }
    sample = { fileName: p.fileName, bytes: p.bytesDone, time };
    return rate;
  };
}

export type PlayPrepareHooks = {
  prepare: (path: string, jobId: string, receive: (p: PlayProgress) => void, signal: AbortSignal) => Promise<string>;
  onChange: (state: PlayPrep | null) => void;
  /** A native prepare cannot be aborted; clean up a temp path that arrives after cancel. */
  discard?: (path: string) => void;
};

// Listens throughout preparation (preparePlay does the listen-before-invoke) and
// keeps the blocking modal state alive after success until close() hands off to
// the built-in or system player. cancel() invalidates late native results.
export function createPlayPrepare(hooks: PlayPrepareHooks) {
  let busy = false;
  let state: PlayPrep | null = null;
  let current: AbortController | undefined;
  let generation = 0;

  const publish = (next: PlayPrep | null) => {
    state = next;
    hooks.onChange(next);
  };

  return {
    get busy() { return busy; },
    state: () => state,
    async start(fileName: string, path: string): Promise<string | undefined> {
      if (busy) return undefined;
      const started = ++generation;
      const controller = new AbortController();
      current = controller;
      busy = true;
      const measure = measurePlayRate();
      publish({ fileName, phase: "preparing", bytesDone: 0, bytesTotal: 0, complete: false });
      try {
        const temp = await hooks.prepare(path, newJobId(), p => {
          if (started !== generation || controller.signal.aborted) return;
          const speed = measure(p);
          publish({
            fileName, phase: p.phase, bytesDone: p.bytesDone, bytesTotal: p.bytesTotal,
            rate: p.phase === "decrypting" ? speed : undefined, complete: false,
          });
        }, controller.signal);
        if (started !== generation) {
          try { hooks.discard?.(temp); } catch { /* best-effort cleanup */ }
          return undefined;
        }
        publish({
          fileName, phase: "ready", bytesDone: state?.bytesDone ?? 0,
          bytesTotal: state?.bytesTotal ?? 0, complete: true,
        });
        return temp;
      } catch (err) {
        if (started !== generation) return undefined;
        busy = false;
        current = undefined;
        publish(null);
        throw err;
      }
    },
    close() {
      if (!busy) return;
      generation++;
      current = undefined;
      busy = false;
      publish(null);
    },
    cancel() {
      if (!busy) return;
      generation++;
      current?.abort();
      current = undefined;
      busy = false;
      publish(null);
    },
  };
}

const phaseLabels: Record<string, string> = {
  renaming: "正在改名", copying: "正在复制", encrypting: "正在加密", finalizing: "正在收尾",
  fileDone: "此文件已完成", error: "此文件处理失败", demo: "浏览器演示 · 模拟隐藏",
};
export const hidePhaseLabel = (phase: string) => phaseLabels[phase] ?? "正在处理";

// Only compare observed bytes within one streaming phase of the same file.
export function measureHideRate() {
  let sample: { index: number; phase: string; bytes: number; time: number } | undefined;
  let rate: number | undefined;
  return (p: HideProgress, time = performance.now()) => {
    if (p.phase !== "copying" && p.phase !== "encrypting") {
      sample = undefined;
      return rate = undefined;
    }
    if (!sample || sample.index !== p.fileIndex || sample.phase !== p.phase || p.bytesDone < sample.bytes) {
      rate = undefined;
    } else {
      const elapsed = time - sample.time;
      if (elapsed < 300) return rate;
      rate = 1000 * (p.bytesDone - sample.bytes) / elapsed;
    }
    sample = { index: p.fileIndex, phase: p.phase, bytes: p.bytesDone, time };
    return rate;
  };
}

export function newJobId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// Aborting detaches the UI listener; it does not cancel a running native file operation.
export async function nativeJob<P extends { jobId: string }, R>(
  event: string, jobId: string, receive: (p: P) => void, signal: AbortSignal, command: () => Promise<R>,
): Promise<R> {
  let listening = true;
  const stop = await listen<P>(event, ({ payload }) => {
    if (listening && !signal.aborted && payload.jobId === jobId) receive(payload);
  });
  const detach = () => { if (listening) { listening = false; stop(); } };
  try {
    if (signal.aborted) throw new Error("操作未开始");
    signal.addEventListener("abort", detach, { once: true });
    return await command();
  } finally {
    signal.removeEventListener("abort", detach);
    detach();
  }
}
