import { invoke } from "@tauri-apps/api/core";
import { createSignal } from "solid-js";
import { errText, type Entry } from "./api";

const native = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
export const [thumbError, setThumbError] = createSignal("");
const frames = new Map<string, string>(); // Browser demo assets only; never vault data.
export const demoThumbBytes = () => [...frames.values()].reduce((n, url) => n + atob(url.split(",")[1]).length, 0);
let generation = 0;
let tail: Promise<unknown> = Promise.resolve();
function enqueue<T>(work: () => Promise<T>) {
  const task = tail.then(work);
  tail = task.catch(() => {});
  return task;
}

// Only visible cards keep a decrypted JPEG in JS. Native disk cache handles all reuse.
export function loadCover(entry: Entry, wanted: () => boolean) {
  const version = generation;
  return enqueue(async () => {
    if (!wanted() || version !== generation) return;
    try {
      const image = native ? await invoke<string>("get_thumbnail", { path: entry.path })
        : entry.demoUrl ? await captureFrame(entry.demoUrl) : undefined;
      if (!image) throw new Error("无法读取视频画面");
      if (wanted() && version === generation) return image;
    } catch (e) {
      if (wanted() && version === generation) setThumbError(errText(e));
    }
  });
}

export function clearCoverCache() {
  ++generation; // Skip queued, now stale requests, and finish any active write before clearing.
  return enqueue(async () => {
    if (native) await invoke<number>("clear_thumbnail_cache");
    frames.clear();
    setThumbError("");
  });
}

/** 浏览器演示模式：用 <video> + canvas 现抽一帧当封面 */
function captureFrame(url: string): Promise<string | undefined> {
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
      if (data) frames.set(url, data);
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
