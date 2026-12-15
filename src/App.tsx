import { For, Show, batch, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import {
  api,
  formatSize,
  formatTime,
  errText,
  type Entry,
  type Snapshot,
} from "./lib/api";
import { createPlayPrepare, newJobId, playPrepView, type PlayPrep, type ScanProgress } from "./lib/progress";
import { coverEpoch, dropCoverSession, fallbackGradient, loadCover, peekCover } from "./lib/thumbs";
import {
  IconChevron,
  IconGrid,
  IconKey,
  IconLock,
  IconMore,
  IconPlay,
  IconPlus,
  IconRows,
  IconSettings,
  IconShield,
  IconTrash,
  IconUnlock,
  IconX,
} from "./icons";
import { SettingsPage } from "./Settings";
import { LockScreen } from "./Lock";
import Player from "./Player";
import { SubHeader } from "./SubHeader";
import { VideoPicker } from "./VideoPicker";

type Screen = "vault" | "picker" | "settings";
type View = "list" | "grid";
const ALL = "__all__";

export default function App() {
  const [snap, setSnap] = createSignal<Snapshot | null>(null);
  const [screen, setScreen] = createSignal<Screen>("vault");
  const [filter, setFilter] = createSignal(ALL);
  const [targetCat, setTargetCat] = createSignal("default");
  const [sheet, setSheet] = createSignal<Entry | null>(null);
  const [playing, setPlaying] = createSignal<{ entry: Entry; path: string } | null>(null);
  const [toast, setToast] = createSignal("");
  const [prepState, setPrepState] = createSignal<PlayPrep | null>(null);
  const prepView = createMemo(() => playPrepView(prepState()));
  // Preparation owns the blocking modal from the first tap until the player is handed off.
  const playPrepare = createPlayPrepare({
    prepare: (path, jobId, receive, signal) => api.preparePlay(path, jobId, receive, signal),
    onChange: setPrepState,
    discard: path => { void api.finishPlay(path).catch(() => {}); },
  });
  const [loading, setLoading] = createSignal(true);
  // A privacy boundary disarms mounted cards until a fresh snapshot confirms access.
  const [authorizedEpoch, setAuthorizedEpoch] = createSignal<number>();
  const activeCoverEpoch = createMemo(() => {
    const epoch = coverEpoch();
    return authorizedEpoch() === epoch ? epoch : undefined;
  });
  const [dismissed, setDismissed] = createSignal(false);
  const [noAccess, setNoAccess] = createSignal(false);
  const [view, setView] = createSignal<View>(
    (localStorage.getItem("vh-view") as View) || "list",
  );

  // Keep the scan owned by the app so leaving/reopening Settings cannot start a second scan.
  const [scanning, setScanning] = createSignal(false);
  const [scanMessage, setScanMessage] = createSignal("");
  const [scanProgress, setScanProgress] = createSignal<ScanProgress>();
  const lifetime = new AbortController();
  onCleanup(() => {
    playPrepare.cancel();
    lifetime.abort();
    dropCoverSession();
  });

  async function scanVault() {
    if (scanning()) return;
    setScanning(true); setScanProgress(undefined); setScanMessage("");
    try {
      const r = await api.scanVaultFiles(newJobId(), p => setScanProgress(p), lifetime.signal);
      setScanMessage(`已读取 ${r.volumes} 个存储卷：新加入 ${r.added} 个，已在库 ${r.existing} 个，跳过 ${r.skipped} 个。` +
        (r.errors ? `有 ${r.errors} 处无法访问或读取，扫描可能不完整。` : ""));
      await refresh();
    } catch (e) {
      setScanMessage(`扫描失败：${errText(e)}`);
    } finally { setScanning(false); }
  }

  let toastTimer: number | undefined;
  const say = (m: string) => {
    setToast(m);
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => setToast(""), 2000);
  };

  function toggleView() {
    const next = view() === "list" ? "grid" : "list";
    setView(next);
    localStorage.setItem("vh-view", next);
  }

  let refreshId = 0;
  async function refresh() {
    if (lifetime.signal.aborted) return;
    const id = ++refreshId;
    const epoch = coverEpoch();
    const [snapshot, access] = await Promise.allSettled([api.bootstrap(), api.checkAccess()]);
    if (id !== refreshId || lifetime.signal.aborted || epoch !== coverEpoch()) return;
    batch(() => {
      const readable = access.status === "fulfilled" && access.value.some(r => r.readable);
      setNoAccess(!readable);
      if (snapshot.status === "fulfilled") {
        const s = snapshot.value;
        // Preserve row identity on unchanged refreshes. Removed/replaced files
        // (including ones at the same path) must not leave reusable plaintext.
        const previous = new Map(snap()?.entries.map(e => [e.path, e]));
        const entries = s.entries.map(e => {
          const old = previous.get(e.path);
          if (old && (Object.keys(e) as (keyof Entry)[]).every(k => old[k] === e[k]) && old.demoUrl === e.demoUrl) {
            previous.delete(e.path);
            return old;
          }
          return e;
        });
        if (s.settings.locked || !readable || previous.size) dropCoverSession();
        setSnap({ ...s, entries });
        if (!s.categories.some(c => c.id === targetCat())) {
          setTargetCat(s.categories[0]?.id ?? "default");
        }
        if (!s.settings.locked && readable && !document.hidden) setAuthorizedEpoch(coverEpoch());
      } else {
        dropCoverSession();
        say(errText(snapshot.reason));
      }
      setLoading(false);
    });
  }

  onMount(() => {
    const onVisibilityChange = () => {
      if (document.hidden) dropCoverSession();
      else void refresh(); // Permissions or the vault key may have changed outside this WebView.
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    onCleanup(() => document.removeEventListener("visibilitychange", onVisibilityChange));
    void refresh();
  });

  const entries = () => snap()?.entries ?? [];
  const categories = () => snap()?.categories ?? [];
  const locked = () => !!snap()?.settings.locked;

  const visible = createMemo(() => {
    const f = filter();
    return f === ALL ? entries() : entries().filter((e) => e.category === f);
  });

  const openPicker = () => setScreen("picker");

  async function play(e: Entry) {
    if (playPrepare.busy) return;
    setSheet(null);
    try {
      const temp = await playPrepare.start(e.name, e.path);
      if (temp === undefined) return;
      if (lifetime.signal.aborted) {
        playPrepare.close();
        void api.finishPlay(temp).catch(() => {});
        return;
      }
      const st = snap()?.settings;
      if (st?.player === "system") {
        try {
          await api.openWithPlayer(temp, st.playerPkg || "");
          // The returned path must still be re-hidden even if this component
          // unmounted while the system player was being launched.
          const onVisible = () => {
            if (document.visibilityState !== "visible") return;
            document.removeEventListener("visibilitychange", onVisible);
            void api.finishPlay(temp).then(refresh).catch(() => {});
          };
          document.addEventListener("visibilitychange", onVisible);
          playPrepare.close();
          return;
        } catch {
          say("系统播放器打不开，改用内置播放");
        }
      }
      if (lifetime.signal.aborted) {
        playPrepare.close();
        void api.finishPlay(temp).catch(() => {});
        return;
      }
      setPlaying({ entry: e, path: temp });
      playPrepare.close();
    } catch (err) {
      playPrepare.close();
      if (!lifetime.signal.aborted) say(errText(err));
    }
  }

  async function closePlayer() {
    const p = playing();
    setPlaying(null);
    if (!p) return;
    try {
      await api.finishPlay(p.path);
    } catch {
      /* ignore */
    }
    await refresh();
  }

  async function removeOrUnhide(e: Entry, remove: boolean) {
    setSheet(null);
    if (remove && !window.confirm(`永久删除「${e.name}」？`)) return;
    try {
      if (remove) await api.remove([e.path]);
      else await api.unhide([e.path]);
      say(remove ? "已删除" : "已解除私密");
    } catch (err) {
      say(errText(err));
    } finally {
      // Even a partially failed filesystem operation may have changed this path.
      if (!lifetime.signal.aborted) {
        dropCoverSession();
        await refresh();
      }
    }
  }

  async function moveTo(e: Entry, cat: string) {
    setSheet(null);
    try {
      await api.setCategory([e.path], cat);
      await refresh();
      say("已移动");
    } catch (err) {
      say(errText(err));
    }
  }

  return (
    <div class="flex h-full flex-col bg-[#08090a] pt-[env(safe-area-inset-top)] text-white/90">
      <Show when={!loading()} fallback={<Center>正在读取…</Center>}>
        <Show
          when={!locked()}
          fallback={
            <LockScreen
              say={say}
              onUnlock={() => void refresh()}
            />
          }
        >
          <Show when={noAccess() && !dismissed()}>
            <div class="mx-4 mt-3 flex items-start gap-3 rounded-2xl border border-amber-300/15 bg-amber-300/[0.06] px-4 py-3">
              <div class="mt-0.5 text-amber-200/70">
                <IconShield size={16} />
              </div>
              <div class="flex-1 text-[12.5px] leading-relaxed text-amber-100/60">
                没有「所有文件访问权限」，读不到视频目录。到 系统设置 → 应用 → VidHush →
                权限里开启后刷新。
              </div>
              <button class="text-white/30" onClick={() => setDismissed(true)}>
                <IconX size={14} />
              </button>
            </div>
          </Show>

          <Show when={screen() === "vault"}>
            <header class="shrink-0 px-5 pb-3 pt-4">
              <div class="flex items-start justify-between">
                <div>
                  <div class="text-[10.5px] font-medium tracking-[0.22em] text-white/25">
                    VIDHUSH
                  </div>
                  <h1 class="mt-1.5 text-[27px] font-semibold leading-none tracking-tight text-white/95">
                    私密库
                  </h1>
                </div>
                <div class="flex items-center gap-1 pt-1">
                  <button
                    class="grid h-9 w-9 place-items-center rounded-full text-white/40"
                    onClick={toggleView}
                  >
                    <Show when={view() === "list"} fallback={<IconRows size={18} />}>
                      <IconGrid size={18} />
                    </Show>
                  </button>
                  <button
                    class="grid h-9 w-9 place-items-center rounded-full border border-white/10 text-white/70"
                    onClick={openPicker}
                  >
                    <IconPlus size={17} />
                  </button>
                  <button
                    class="grid h-9 w-9 place-items-center rounded-full text-white/40"
                    onClick={() => setScreen("settings")}
                  >
                    <IconSettings size={19} />
                  </button>
                </div>
              </div>
              <div class="mt-3 text-[12px] text-white/25">{entries().length} 个已隐藏</div>
            </header>

            <div class="flex shrink-0 gap-6 overflow-x-auto border-b border-white/[0.06] px-5">
              <Tab active={filter() === ALL} onClick={() => setFilter(ALL)}>
                全部
              </Tab>
              <For each={categories()}>
                {(c) => (
                  <Tab active={filter() === c.id} onClick={() => setFilter(c.id)}>
                    {c.name}
                  </Tab>
                )}
              </For>
            </div>

            <main class="min-h-0 flex-1 overflow-y-auto">
              <Show
                when={visible().length > 0}
                fallback={
                  <div class="flex h-full flex-col items-center justify-center gap-3 px-10 text-center">
                    <div class="text-white/15">
                      <IconLock size={34} stroke={1.2} />
                    </div>
                    <div class="text-[14px] text-white/40">还没有私密视频</div>
                    <button
                      class="mt-1 rounded-full border border-white/10 px-4 py-2 text-[13px] text-white/70"
                      onClick={openPicker}
                    >
                      选择视频隐藏
                    </button>
                  </div>
                }
              >
                <Show
                  when={view() === "grid"}
                  fallback={
                    <div class="pt-1">
                      <For each={visible()}>
                        {(e) => (
                          <ListRow
                            entry={e} coverSession={activeCoverEpoch()}
                            onPlay={() => void play(e)}
                            onMore={() => setSheet(e)}
                          />
                        )}
                      </For>
                    </div>
                  }
                >
                  <div class="grid grid-cols-2 gap-x-3 gap-y-4 px-4 pb-4 pt-4">
                    <For each={visible()}>
                      {(e) => (
                        <GridCard
                          entry={e} coverSession={activeCoverEpoch()}
                          onPlay={() => void play(e)}
                          onMore={() => setSheet(e)}
                        />
                      )}
                    </For>
                  </div>
                </Show>
                <div class="h-6" />
              </Show>
            </main>
          </Show>

          <Show when={screen() === "picker"}>
            <VideoPicker categories={categories()} category={targetCat()} onCategory={setTargetCat}
              onClose={() => setScreen("vault")} onRefresh={refresh}
              onHidden={count => { setScreen("vault"); void refresh(); say(`已隐藏 ${count} 个`); }} />
          </Show>

          <Show when={screen() === "settings" && snap()}>
            <SubHeader title="设置" onBack={() => setScreen("vault")} />
            <main class="min-h-0 flex-1 overflow-y-auto">
              <SettingsPage
                snap={snap() as Snapshot}
                say={say}
                onChanged={() => void refresh()}
                onScan={() => void scanVault()} scanning={scanning()}
                scanMessage={scanMessage()} scanProgress={scanProgress()}
              />
            </main>
          </Show>

          <Show when={sheet()}>
            {(e) => (
              <div class="fixed inset-0 z-40 flex flex-col justify-end">
                <div class="flex-1 bg-black/60" onClick={() => setSheet(null)} />
                <div class="rounded-t-[22px] border-t border-white/[0.08] bg-[#111214] px-4 pb-[calc(16px+env(safe-area-inset-bottom))] pt-3">
                  <div class="mx-auto mb-3 h-1 w-9 rounded-full bg-white/15" />
                  <div class="mb-1 truncate px-2 text-[13px] text-white/40">{e().name}</div>
                  <SheetItem
                    icon={<IconPlay size={17} />}
                    label="播放"
                    onClick={() => void play(e())}
                  />
                  <SheetItem
                    icon={<IconUnlock size={17} />}
                    label="解除私密"
                    hint="按可用的文件名与目录信息导出"
                    onClick={() => void removeOrUnhide(e(), false)}
                  />
                  <div class="mt-1 border-t border-white/[0.06] pt-1">
                    <div class="px-2 pb-1 pt-1 text-[11px] tracking-widest text-white/25">
                      移动到
                    </div>
                    <div class="flex gap-2 overflow-x-auto px-2 pb-2">
                      <For each={categories()}>
                        {(c) => (
                          <button
                            class="shrink-0 rounded-full border border-white/10 px-3 py-1.5 text-[12.5px] text-white/60"
                            classList={{ "opacity-40": c.id === e().category }}
                            onClick={() => void moveTo(e(), c.id)}
                          >
                            {c.name}
                          </button>
                        )}
                      </For>
                    </div>
                  </div>
                  <SheetItem
                    icon={<IconTrash size={17} />}
                    label="删除"
                    danger
                    onClick={() => void removeOrUnhide(e(), true)}
                  />
                  <button
                    class="mt-2 w-full rounded-2xl bg-white/[0.06] py-3 text-[14px] text-white/60"
                    onClick={() => setSheet(null)}
                  >
                    取消
                  </button>
                </div>
              </div>
            )}
          </Show>

          <Show when={playing()}>
            {(p) => (
              <Player
                src={p().entry.demoUrl ?? api.src(p().path)}
                title={p().entry.name}
                demo={!p().entry.demoUrl && snap()?.platform === "browser"}
                onClose={() => void closePlayer()}
              />
            )}
          </Show>

          <Show when={toast()}>
            <div class="pointer-events-none fixed bottom-28 left-1/2 z-[60] -translate-x-1/2 rounded-full border border-white/10 bg-[#1a1b1f] px-4 py-2 text-[12.5px] text-white/80">
              {toast()}
            </div>
          </Show>
        </Show>
      </Show>

      <Show when={prepView()}>
        {(p) => (
          <div
            class="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 px-6 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]"
            role="dialog"
            aria-modal="true"
            aria-label="准备播放"
            aria-busy={p().indeterminate}
            aria-live="polite"
          >
            <div class="w-full max-w-[320px] rounded-2xl border border-white/10 bg-[#111214] p-5 text-center shadow-2xl">
              <div class="truncate text-[13px] text-white/50">{p().fileName}</div>
              <div class="mt-4 flex justify-center">
                <span
                  class="h-6 w-6 animate-spin rounded-full border-2 border-white/15 border-t-white/80"
                  aria-hidden="true"
                />
              </div>
              <div class="mt-3 text-[14px] font-medium text-white/85">{p().label}</div>
              <Show
                when={!p().indeterminate}
                fallback={
                  <div class="mt-3 h-1.5 overflow-hidden rounded-full bg-white/10">
                    <div class="h-full w-1/3 animate-pulse rounded-full bg-white/45" />
                  </div>
                }
              >
                <div class="mt-3 h-1.5 overflow-hidden rounded-full bg-white/10">
                  <div
                    class="h-full rounded-full bg-white/70 transition-[width] duration-200"
                    style={{ width: `${p().percent ?? 0}%` }}
                  />
                </div>
                <div class="mt-2 text-[11.5px] text-white/35">
                  {p().percent ?? 0}%{p().rate ? ` · ${formatSize(p().rate ?? 0)}/s` : ""}
                </div>
              </Show>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
}

// Row and tile share one viewport controller. Solid signals ignore duplicate
// notifications, so an already displayed image is never reset on a repeated entry.
function useCover(entry: Entry, session: () => number | undefined) {
  let element!: HTMLElement;
  const [nearby, setNearby] = createSignal(false);
  const [thumb, setThumb] = createSignal<string>();
  const [status, setStatus] = createSignal("");
  onCleanup(() => { setThumb(undefined); setStatus(""); });
  createEffect(on(() => nearby() ? session() : undefined, epoch => {
    if (epoch === undefined) {
      setThumb(undefined);
      setStatus("");
      return;
    }
    const hit = peekCover(entry);
    if (hit) {
      setStatus("");
      setThumb(hit); // Restore synchronously, before any loading state or queued work.
      return;
    }
    setThumb(undefined);
    setStatus("");
    let current = true;
    onCleanup(() => { current = false; });
    void loadCover(entry, () => current, () => {
      if (current) setStatus("正在读取封面");
    }).then(image => {
      if (!current) return;
      setThumb(image);
      setStatus(image ? "" : "暂无封面");
    });
  }));
  onMount(() => {
    const root = element.closest("main");
    if (typeof IntersectionObserver !== "undefined") {
      const observer = new IntersectionObserver(items => {
        setNearby(items[items.length - 1].isIntersecting);
      }, { root, rootMargin: "160px 0px" });
      observer.observe(element);
      onCleanup(() => observer.disconnect());
    } else {
      // Older WebViews: do not bind decrypted images to the entire library.
      const scroller = root ?? window;
      const check = () => {
        const box = element.getBoundingClientRect(), bounds = root?.getBoundingClientRect();
        setNearby(box.bottom >= (bounds?.top ?? 0) - 160 && box.top <= (bounds?.bottom ?? window.innerHeight) + 160);
      };
      scroller.addEventListener("scroll", check, { passive: true });
      window.addEventListener("resize", check);
      check();
      onCleanup(() => {
        scroller.removeEventListener("scroll", check);
        window.removeEventListener("resize", check);
      });
    }
  });
  return { thumb, status, ref: (node: HTMLElement) => { element = node; } };
}

type CardProps = { entry: Entry; coverSession?: number; onPlay: () => void; onMore: () => void };

function ListRow(props: CardProps) {
  const { thumb, status, ref } = useCover(props.entry, () => props.coverSession);

  return (
    <div class="flex items-center gap-3.5 px-5 py-2.5">
      <button
        ref={ref} title={status()}
        class="relative h-12 w-[68px] shrink-0 overflow-hidden rounded-[10px] border border-white/[0.07]"
        style={{ background: fallbackGradient(props.entry.name) }}
        onClick={props.onPlay}
      >
        <Show when={thumb()}>
          <img src={thumb()} class="h-full w-full object-cover" alt="" />
        </Show>
        <Show when={!thumb()}>
          <div class="absolute inset-0 grid place-items-center text-white/35">
            <Show when={props.entry.encrypted} fallback={<IconPlay size={15} />}>
              <IconKey size={15} />
            </Show>
          </div>
        </Show>
      </button>
      <button class="min-w-0 flex-1 text-left" onClick={props.onPlay}>
        <div class="truncate text-[15px] font-medium tracking-tight text-white/90">
          {props.entry.name}
        </div>
        <div class="mt-1 flex items-center gap-1.5 text-[12px] text-white/30">
          <span class="uppercase">{props.entry.ext}</span>
          <span class="text-white/15">·</span>
          <span>{formatSize(props.entry.size)}</span>
          <span class="text-white/15">·</span>
          <span>{formatTime(props.entry.addedAt || props.entry.modified)}</span>
        </div>
      </button>
      <button class="p-1 text-white/20" onClick={props.onMore}>
        <IconMore size={18} />
      </button>
    </div>
  );
}

function GridCard(props: CardProps) {
  const { thumb, status, ref } = useCover(props.entry, () => props.coverSession);

  return (
    <div>
      <div
        ref={ref}
        class="relative aspect-[4/3] w-full overflow-hidden rounded-[14px] border border-white/[0.07]"
        style={{ background: fallbackGradient(props.entry.name) }}
        onClick={props.onPlay}
      >
        <Show when={thumb()}>
          <img src={thumb()} class="h-full w-full object-cover" alt="" />
        </Show>
        <Show when={!thumb()}>
          <div class="absolute inset-0 grid place-items-center text-white/25">
            <Show when={props.entry.encrypted} fallback={<IconPlay size={22} />}>
              <IconKey size={22} />
            </Show>
            <span class="absolute bottom-1.5 right-2 text-[10px] text-white/55">{status()}</span>
          </div>
        </Show>
        <div class="absolute bottom-1.5 left-2 text-[10.5px] uppercase tracking-wide text-white/55 drop-shadow">
          {props.entry.ext}
        </div>
        <button
          class="absolute right-1.5 top-1.5 grid h-6 w-6 place-items-center rounded-full bg-black/45 text-white/70"
          onClick={(ev) => {
            ev.stopPropagation();
            props.onMore();
          }}
        >
          <IconMore size={14} />
        </button>
      </div>
      <div class="mt-1.5 truncate px-0.5 text-[12.5px] text-white/75">{props.entry.name}</div>
      <div class="mt-0.5 px-0.5 text-[11px] text-white/25">{formatSize(props.entry.size)}</div>
    </div>
  );
}

function Center(props: { children: string }) {
  return <div class="grid h-full place-items-center text-[13px] text-white/30">{props.children}</div>;
}

function Tab(props: { active: boolean; onClick: () => void; children: any }) {
  return (
    <button
      class="relative shrink-0 pb-2.5 pt-1 text-[13.5px] transition-colors"
      classList={{
        "text-white/90": props.active,
        "text-white/30": !props.active,
      }}
      onClick={props.onClick}
    >
      {props.children}
      <Show when={props.active}>
        <span class="absolute inset-x-0 -bottom-px h-px bg-white/70" />
      </Show>
    </button>
  );
}

function SheetItem(props: {
  icon: any;
  label: string;
  hint?: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      class="flex w-full items-center gap-3 rounded-xl px-2 py-3 text-left active:bg-white/5"
      onClick={props.onClick}
    >
      <span classList={{ "text-white/40": !props.danger, "text-rose-400/80": !!props.danger }}>
        {props.icon}
      </span>
      <span class="flex-1">
        <span
          classList={{
            "text-[14.5px]": true,
            "text-white/85": !props.danger,
            "text-rose-300/90": !!props.danger,
          }}
        >
          {props.label}
        </span>
        <Show when={props.hint}>
          <span class="ml-2 text-[11.5px] text-white/25">{props.hint}</span>
        </Show>
      </span>
      <IconChevron size={15} class="text-white/15" />
    </button>
  );
}
