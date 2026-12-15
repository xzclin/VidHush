import { listen } from "@tauri-apps/api/event";

export type HideProgress = {
  jobId: string; fileIndex: number; fileCount: number; fileName: string;
  bytesDone: number; bytesTotal: number; phase: string;
};
export type ScanProgress = { jobId: string; files: number; found: number; volumes: number };
export type ScanResult = { added: number; existing: number; skipped: number; volumes: number; errors: number };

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
