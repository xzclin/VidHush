import { invoke } from "@tauri-apps/api/core";

const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const cache = new Map<string, string>();
let lastError = "";

/** 最近一次抽帧失败的原因，设置页里展示用 */
export function thumbError(): string {
  return lastError;
}
const pending = new Map<string, Promise<string | undefined>>();

/** 取视频首帧当封面；加密文件和浏览器演示模式返回 undefined */
export function getThumb(path: string, encrypted: boolean): Promise<string | undefined> {
  if (!inTauri || encrypted) return Promise.resolve(undefined);
  const hit = cache.get(path);
  if (hit) return Promise.resolve(hit);
  const inflight = pending.get(path);
  if (inflight) return inflight;

  const job = (async () => {
    try {
      const res = await invoke<{ dataUrl: string }>("plugin:thumbnail|generate", {
        path,
        timeMs: 800,
      });
      if (res?.dataUrl) {
        cache.set(path, res.dataUrl);
        return res.dataUrl;
      }
      return undefined;
    } catch (e) {
      lastError = typeof e === "string" ? e : JSON.stringify(e ?? "");
      return undefined;
    } finally {
      pending.delete(path);
    }
  })();
  pending.set(path, job);
  return job;
}

const frames = new Map<string, string>();

/** 浏览器演示模式：用 <video> + canvas 现抽一帧当封面 */
export function captureFrame(url: string): Promise<string | undefined> {
  const hit = frames.get(url);
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve) => {
    const video = document.createElement("video");
    let settled = false;
    const finish = (data?: string) => {
      if (settled) return;
      settled = true;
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
    window.setTimeout(() => finish(), 8000);
    video.src = url;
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
