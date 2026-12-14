import { Show, createSignal, onCleanup, onMount } from "solid-js";
import Artplayer from "artplayer";
import { IconChevron, IconX } from "./icons";

const RATES = [1, 1.25, 1.5, 2, 3, 0.75];

export default function Player(props: {
  src: string;
  title: string;
  poster?: string;
  demo?: boolean;
  onClose: () => void;
}) {
  let host!: HTMLDivElement;
  let art: Artplayer | undefined;
  const [failed, setFailed] = createSignal(false);
  const [rate, setRate] = createSignal(1);
  const [zoom, setZoom] = createSignal(1);
  const [boost, setBoost] = createSignal(false);

  // 长按加速
  let holdTimer: number | undefined;
  let boosting = false;
  let holdStartX = 0;
  let holdStartY = 0;
  let prevRate = 1;

  // 缩放/平移状态
  let scale = 1;
  let tx = 0;
  let ty = 0;
  let startDist = 0;
  let startScale = 1;
  let panStartX = 0;
  let panStartY = 0;
  let dragging = false;

  function apply() {
    const video = art?.video;
    if (!video) return;
    video.style.transformOrigin = "center center";
    video.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    setZoom(scale);
  }

  function resetZoom() {
    scale = 1;
    tx = 0;
    ty = 0;
    apply();
  }

  function cancelHold() {
    if (holdTimer) {
      window.clearTimeout(holdTimer);
      holdTimer = undefined;
    }
  }

  function stopBoost() {
    cancelHold();
    if (!boosting) return;
    boosting = false;
    setBoost(false);
    if (art) art.playbackRate = prevRate;
  }

  function startHold(x: number, y: number) {
    cancelHold();
    holdStartX = x;
    holdStartY = y;
    holdTimer = window.setTimeout(() => {
      if (!art) return;
      prevRate = art.playbackRate || 1;
      boosting = true;
      setBoost(true);
      art.playbackRate = 3;
      try {
        art.video?.play();
      } catch {
        /* ignore */
      }
    }, 320);
  }

  function onTouchStart(e: TouchEvent) {
    if (e.touches.length === 2) {
      stopBoost();
      e.stopPropagation();
      e.preventDefault();
      const [a, b] = [e.touches[0], e.touches[1]];
      startDist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      startScale = scale;
      dragging = false;
    } else if (e.touches.length === 1 && scale > 1.01) {
      e.stopPropagation();
      dragging = true;
      panStartX = e.touches[0].clientX - tx;
      panStartY = e.touches[0].clientY - ty;
    } else if (e.touches.length === 1 && scale <= 1.01) {
      startHold(e.touches[0].clientX, e.touches[0].clientY);
    }
  }

  function onTouchMove(e: TouchEvent) {
    if (holdTimer && e.touches.length === 1) {
      const dx = Math.abs(e.touches[0].clientX - holdStartX);
      const dy = Math.abs(e.touches[0].clientY - holdStartY);
      if (dx > 12 || dy > 12) cancelHold();
    }
    if (e.touches.length === 2) {
      e.stopPropagation();
      e.preventDefault();
      const [a, b] = [e.touches[0], e.touches[1]];
      const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (startDist > 0) {
        scale = Math.min(4, Math.max(1, (startScale * dist) / startDist));
        if (scale < 1.01) {
          tx = 0;
          ty = 0;
        }
        apply();
      }
    } else if (e.touches.length === 1 && dragging && scale > 1.01) {
      e.stopPropagation();
      const limit = ((scale - 1) * (host.clientHeight || 300)) / 2;
      tx = Math.max(-limit, Math.min(limit, e.touches[0].clientX - panStartX));
      ty = Math.max(-limit, Math.min(limit, e.touches[0].clientY - panStartY));
      apply();
    }
  }

  function onTouchEnd() {
    dragging = false;
    stopBoost();
    if (scale < 1.05) resetZoom();
  }

  function cycleRate() {
    const i = RATES.indexOf(rate());
    const next = RATES[(i + 1) % RATES.length];
    setRate(next);
    if (art) art.playbackRate = next;
    if (art) art.notice.show = `${next}x 播放`;
  }

  onMount(() => {
    try {
      art = new Artplayer({
        container: host,
        url: props.src,
        poster: props.poster ?? "",
        theme: "#ffffff",
        lang: "zh-cn",
        volume: 1,
        autoplay: true,
        playsInline: true,
        autoSize: false,
        autoMini: false,
        setting: true,
        playbackRate: true,
        aspectRatio: true,
        fullscreen: true,
        fullscreenWeb: false,
        miniProgressBar: true,
        mutex: true,
        backdrop: true,
        airplay: true,
        hotkey: true,
        pip: true,
        lock: true,
        gesture: false,
        fastForward: false,
        autoOrientation: true,
        moreVideoAttr: { playsinline: true, "webkit-playsinline": true },
      } as never);

      art.on("video:ended", () => props.onClose());
      art.on("video:error", () => setFailed(true));

      // 双指缩放 / 放大后单指拖动画面
      const el = host;
      el.addEventListener("touchstart", onTouchStart, { capture: true, passive: false });
      el.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
      el.addEventListener("touchend", onTouchEnd, { capture: true });
      el.addEventListener("touchcancel", onTouchEnd, { capture: true });
    } catch {
      setFailed(true);
    }

    onCleanup(() => {
      try {
        art?.destroy(false);
      } catch {
        /* ignore */
      }
    });
  });

  return (
    <div class="fixed inset-0 z-50 flex flex-col bg-black">
      <div class="flex items-center gap-2 px-4 pb-2 pt-[calc(12px+env(safe-area-inset-top))]">
        <div class="min-w-0 flex-1 truncate text-[13px] text-white/50">{props.title}</div>
        <button
          class="rounded-full border border-white/15 px-2.5 py-1 text-[12px] font-medium text-white/80"
          onClick={cycleRate}
        >
          {rate()}x
        </button>
        <button class="p-1.5 text-white/60" onClick={props.onClose}>
          <IconX size={19} />
        </button>
      </div>

      <div class="relative min-h-0 flex-1 overflow-hidden">
        <div ref={host} class="h-full w-full" />

        <Show when={boost()}>
          <div class="pointer-events-none absolute left-1/2 top-4 z-10 -translate-x-1/2 rounded-full bg-black/70 px-3 py-1.5 text-[12.5px] font-medium text-white/90">
            3x 加速中
          </div>
        </Show>

        <Show when={zoom() > 1.01}>
          <button
            class="absolute bottom-3 right-3 z-10 flex items-center gap-1 rounded-full bg-black/60 px-3 py-1.5 text-[12px] text-white/80"
            onClick={resetZoom}
          >
            {zoom().toFixed(1)}x
            <IconChevron size={13} class="rotate-90" />
            复位
          </button>
        </Show>

        {props.demo && (
          <div class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 text-center">
            <div class="text-[13px] text-white/60">演示模式</div>
            <div class="px-10 text-[11.5px] leading-5 text-white/25">
              浏览器预览不接手机文件，装到手机后这里会是真实视频
            </div>
          </div>
        )}
        {failed() && !props.demo && (
          <div class="absolute inset-0 flex flex-col items-center justify-center gap-2 px-10 text-center">
            <div class="text-[13px] text-white/60">这个格式播不了</div>
            <div class="text-[11.5px] leading-5 text-white/25">
              内置播放器基于系统 WebView 解码，建议到设置里切换成「系统播放器」
            </div>
          </div>
        )}
      </div>

      <div class="flex gap-2 p-4 pb-[calc(16px+env(safe-area-inset-bottom))]">
        <button
          class="flex-1 rounded-2xl border border-white/15 py-3 text-[13.5px] text-white/70"
          onClick={resetZoom}
        >
          复位画面
        </button>
        <button
          class="flex-1 rounded-2xl bg-white py-3 text-[13.5px] font-semibold text-black"
          onClick={props.onClose}
        >
          关闭并重新隐藏
        </button>
      </div>
    </div>
  );
}
