import { invoke } from "@tauri-apps/api/core";
import { createSignal } from "solid-js";
import { errText, type Entry } from "./api";

const native = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
export const [thumbError, setThumbError] = createSignal("");
const frames = new Map<string, string>(); // Browser demo assets only; never vault data.
export const demoThumbBytes = () => [...frames.values()].reduce((n, url) => n + atob(url.split(",")[1]).length, 0);
const MAX_SESSION_COVERS = 32;
const session = new Map<string, string>(); // Recently shown/read covers; bounded and purged on privacy boundaries.
const [sessionEpoch, setSessionEpoch] = createSignal(0);
/** Bumped whenever decrypted covers in JS must be discarded. */
export const coverEpoch = sessionEpoch;
let tail: Promise<unknown> = Promise.resolve();
let clearBarrier: Promise<void> = Promise.resolve();

function enqueue<T>(work: () => Promise<T>) {
  const task = tail.then(work);
  tail = task.catch(() => {});
  return task;
}

function remember(entry: Entry, image: string) {
  session.delete(entry.path);
  session.set(entry.path, image);
  while (session.size > MAX_SESSION_COVERS) {
    const oldest = session.keys().next();
    if (oldest.done) break;
    session.delete(oldest.value);
  }
}

/** Synchronous lookup for an instant repaint while scrolling; disk is never touched. */
export function peekCover(entry: Entry): string | undefined {
  const image = session.get(entry.path) ?? (entry.demoUrl ? frames.get(entry.demoUrl) : undefined);
  if (image !== undefined) remember(entry, image);
  return image;
}

/** Discard all decrypted covers in JS and reject stale queued/late results. */
export function dropCoverSession() {
  session.clear();
  frames.clear();
  setThumbError("");
  setSessionEpoch(version => version + 1);
}

export function loadCover(entry: Entry, wanted: () => boolean, onMiss?: () => void): Promise<string | undefined> {
  const version = coverEpoch();
  return (async () => {
    if (!wanted() || version !== coverEpoch()) return;
    const hot = peekCover(entry);
    if (hot) return hot;
    // A cache-clear request owns the disk until it finishes. Loading during a
    // normal session does not wait behind the frame-extraction queue.
    await clearBarrier;
    if (!wanted() || version !== coverEpoch()) return;
    const ready = peekCover(entry);
    if (ready) return ready;
    try {
      if (native) {
        const cached = await invoke<string | null>("read_cached_thumbnail", { path: entry.path });
        if (version !== coverEpoch()) return;
        // Keep a completed read for a quick return, but never publish it to a
        // card that has already left the viewport or changed session.
        if (cached) {
          remember(entry, cached);
          return wanted() ? cached : undefined;
        }
        if (!wanted()) return;
        onMiss?.(); // Confirmed disk miss; only now show a loading state.
        if (!wanted() || version !== coverEpoch()) return;
        const image = await enqueue(async () => {
          if (!wanted() || version !== coverEpoch()) return;
          return invoke<string>("get_thumbnail", { path: entry.path });
        });
        if (version !== coverEpoch()) return;
        if (!image) throw new Error("无法读取视频画面");
        remember(entry, image);
        if (wanted()) {
          setThumbError("");
          return image;
        }
        return;
      }
      if (!entry.demoUrl) throw new Error("无法读取视频画面");
      onMiss?.();
      if (!wanted() || version !== coverEpoch()) return;
      const image = await captureFrame(entry.demoUrl, () => version === coverEpoch());
      if (version !== coverEpoch()) return;
      if (!image) throw new Error("无法读取视频画面");
      remember(entry, image);
      if (wanted()) {
        setThumbError("");
        return image;
      }
    } catch (e) {
      if (wanted() && version === coverEpoch()) setThumbError(errText(e));
    }
  })();
}

export function clearCoverCache() {
  dropCoverSession();
  const work = enqueue(async () => {
    if (native) await invoke<number>("clear_thumbnail_cache");
    frames.clear();
    setThumbError("");
  });
  const barrier = work.then(() => {}, () => {});
  clearBarrier = barrier;
  void barrier.then(() => {
    if (clearBarrier === barrier) clearBarrier = Promise.resolve();
  });
  return work;
}

/** 浏览器演示模式：用 <video> + canvas 现抽一帧当封面 */
function captureFrame(url: string, keep: () => boolean = () => true): Promise<string | undefined> {
  const hit = frames.get(url);
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve) => {
    const video = document.createElement("video");
    let settled = false;
    const finish = (data?: string) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.onloadeddata = video.onseeked = video.onerror = null;
      video.removeAttribute("src");
      video.load();
      if (data && keep()) frames.set(url, data);
      resolve(data);
    };
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.onloadeddata = () => {
      const target = Math.min(1, (video.duration || 2) / 2);
      try {
        video.currentTime = target;
      } catch {
        finish();
      }
    };
    video.onseeked = () => {
      try {
        const w = 360;
        const ratio = video.videoWidth ? video.videoHeight / video.videoWidth : 0.5625;
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = Math.max(1, Math.round(w * ratio));
        canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
        finish(canvas.toDataURL("image/jpeg", 0.72));
      } catch {
        finish();
      }
    };
    video.onerror = () => finish();
    const timer = window.setTimeout(() => finish(), 8000);
    video.src = !video.canPlayType('video/mp4; codecs="avc1.42E01E"') && /^\/demo\/clip-(1|3|4)\.mp4$/.test(url)
      ? url.replace(/\.mp4$/, ".cover.webm") : url;
  });
}

/** 没有封面时的确定性渐变，保证列表不空得难看 */
export function fallbackGradient(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 360;
  const a = h;
  const b = (h + 48) % 360;
  return `linear-gradient(135deg, hsl(${a} 22% 16%), hsl(${b} 26% 24%))`;
}
