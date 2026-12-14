import { For, Show, createMemo, createSignal, onMount } from "solid-js";
import {
  api,
  formatSize,
  formatTime,
  type Entry,
  type RootInfo,
  type Snapshot,
  type VideoFile,
  type Volume,
} from "./lib/api";
import { SettingsPage } from "./Settings";
import { LockScreen } from "./Lock";

type Tab = "vault" | "add" | "settings";

const ALL = "__all__";
const PAGE = 120;

export default function App() {
  const [snap, setSnap] = createSignal<Snapshot | null>(null);
  const [tab, setTab] = createSignal<Tab>("vault");
  const [videos, setVideos] = createSignal<VideoFile[]>([]);
  const [filter, setFilter] = createSignal(ALL);
  const [selected, setSelected] = createSignal<Set<string>>(new Set<string>());
  const [targetCat, setTargetCat] = createSignal("default");
  const [player, setPlayer] = createSignal<{
    entry: Entry;
    playPath: string;
    src: string;
  } | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [toast, setToast] = createSignal("");
  const [access, setAccess] = createSignal<RootInfo[]>([]);
  const [volumes, setVolumes] = createSignal<Volume[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [unlocked, setUnlocked] = createSignal(false);
  const [limit, setLimit] = createSignal(PAGE);

  let toastTimer: number | undefined;
  const say = (msg: string) => {
    setToast(msg);
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => setToast(""), 2200);
  };

  async function refresh() {
    try {
      const s = await api.bootstrap();
      setSnap(s);
      const cats = s.categories;
      if (!cats.some((c) => c.id === targetCat())) {
        setTargetCat(cats[0]?.id ?? "default");
      }
    } catch (e) {
      say(`读取失败：${String(e)}`);
    }
    try {
      setAccess(await api.checkAccess());
    } catch {
      setAccess([]);
    }
    setLoading(false);
  }

  async function loadVideos() {
    try {
      setVideos(await api.listVideos());
    } catch (e) {
      say(`扫描失败：${String(e)}`);
    }
  }

  onMount(() => {
    void refresh();
    void api.listVolumes().then(setVolumes).catch(() => {});
  });

  // 系统播放器：回到前台后重新隐藏
  const watchSystemPlayer = (path: string) => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", onVisible);
      void api.finishPlay(path).then(refresh).catch(() => {});
    };
    document.addEventListener("visibilitychange", onVisible);
  };

  const entries = () => snap()?.entries ?? [];
  const categories = () => snap()?.categories ?? [];
  const settings = () => snap()?.settings;

  const counts = createMemo(() => {
    const m: Record<string, number> = {};
    for (const e of entries()) m[e.category] = (m[e.category] ?? 0) + 1;
    return m;
  });

  const visible = createMemo(() => {
    const f = filter();
    return f === ALL ? entries() : entries().filter((e) => e.category === f);
  });

  const shown = createMemo(() => visible().slice(0, limit()));

  const noAccess = createMemo(() => {
    const a = access();
    return a.length > 0 && a.every((r) => !r.readable);
  });

  const toggle = (path: string) => {
    const next = new Set(selected());
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setSelected(next);
  };

  const selectAll = (list: { path: string }[]) => {
    if (selected().size === list.length && list.length > 0) setSelected(new Set<string>());
    else setSelected(new Set(list.map((x) => x.path)));
  };

  async function openPlayer(e: Entry) {
    try {
      const temp = await api.preparePlay(e.path);
      if (settings()?.player === "system") {
        try {
          const { openPath } = await import("@tauri-apps/plugin-opener");
          watchSystemPlayer(temp);
          await openPath(temp);
          return;
        } catch {
          say("系统播放器不可用，改用内置播放");
        }
      }
      setPlayer({ entry: e, playPath: temp, src: api.src(temp) });
    } catch (err) {
      say(String(err));
    }
  }

  async function closePlayer() {
    const p = player();
    setPlayer(null);
    if (!p) return;
    try {
      await api.finishPlay(p.playPath);
    } catch (err) {
      say(String(err));
    }
    await refresh();
  }

  async function doUnhide() {
    if (!selected().size) return;
    setBusy(true);
    try {
      const n = await api.unhide(Array.from(selected()));
      setSelected(new Set<string>());
      await refresh();
      say(`已解除私密 ${n} 个`);
    } catch (e) {
      say(String(e));
    }
    setBusy(false);
  }

  async function doDelete() {
    const n0 = selected().size;
    if (!n0) return;
    if (!window.confirm(`确定永久删除选中的 ${n0} 个文件？不可恢复。`)) return;
    setBusy(true);
    try {
      const n = await api.remove(Array.from(selected()));
      setSelected(new Set<string>());
      await refresh();
      say(`已删除 ${n} 个`);
    } catch (e) {
      say(String(e));
    }
    setBusy(false);
  }

  async function doHide() {
    if (!selected().size) return;
    setBusy(true);
    try {
      const n = await api.hide(Array.from(selected()), targetCat());
      setSelected(new Set<string>());
      await loadVideos();
      await refresh();
      say(`已私密 ${n} 个`);
      setTab("vault");
    } catch (e) {
      say(String(e));
    }
    setBusy(false);
  }

  async function moveCategory(cat: string) {
    if (!selected().size) return;
    setBusy(true);
    try {
      await api.setCategory(Array.from(selected()), cat);
      setSelected(new Set<string>());
      await refresh();
      say("已移动分类");
    } catch (e) {
      say(String(e));
    }
    setBusy(false);
  }

  function switchTab(t: Tab) {
    setTab(t);
    setSelected(new Set<string>());
    setLimit(PAGE);
    if (t === "add") void loadVideos();
  }

  return (
    <div class="flex h-full flex-col pt-[env(safe-area-inset-top)]">
      <Show when={!loading()} fallback={<Center>正在读取私密库…</Center>}>
        <Show
          when={!(settings()?.locked && !unlocked())}
          fallback={
            <LockScreen
              say={say}
              onUnlock={() => {
                setUnlocked(true);
                void refresh();
              }}
            />
          }
        >
          <header class="flex items-center gap-2 px-4 pb-2 pt-3">
            <div class="grid h-7 w-7 place-items-center rounded-lg bg-gradient-to-br from-indigo-500 to-sky-500 text-[13px]">
              🔒
            </div>
            <h1 class="text-[17px] font-bold tracking-wide">VidHush</h1>
            <div class="flex-1" />
            <Show when={settings()?.mode === "aes"}>
              <button
                class="rounded-full border border-white/10 px-3 py-1.5 text-xs text-slate-300"
                onClick={async () => {
                  await api.lock().catch(() => {});
                  setUnlocked(false);
                  void refresh();
                }}
              >
                🔐 锁定
              </button>
            </Show>
            <button
              class="rounded-full border border-white/10 px-3 py-1.5 text-xs text-slate-300"
              onClick={() => void refresh()}
            >
              刷新
            </button>
          </header>

          <Show when={noAccess()}>
            <div class="mx-4 mb-2 rounded-xl border border-rose-400/25 bg-rose-500/10 p-3 text-[12.5px] leading-relaxed text-rose-200">
              还没有「所有文件访问权限」。请到 系统设置 → 应用 → VidHush → 权限 →
              所有文件访问权限 开启后点刷新。
            </div>
          </Show>

          <main class="flex-1 overflow-y-auto overscroll-contain pb-28">
            <Show when={tab() === "vault"}>
              <div class="flex gap-2 overflow-x-auto px-4 py-2 [scrollbar-width:none]">
                <Chip active={filter() === ALL} onClick={() => setFilter(ALL)}>
                  全部 {entries().length}
                </Chip>
                <For each={categories()}>
                  {(c) => (
                    <Chip active={filter() === c.id} onClick={() => setFilter(c.id)}>
                      {c.name} {counts()[c.id] ?? 0}
                    </Chip>
                  )}
                </For>
              </div>

              <Show
                when={visible().length > 0}
                fallback={
                  <div class="px-8 py-20 text-center text-[13.5px] leading-8 text-slate-500">
                    <div class="mb-2 text-4xl opacity-40">🗄️</div>
                    这里还没有私密视频
                    <br />
                    去「添加」里把视频藏进来
                  </div>
                }
              >
                <div class="flex items-center px-4 pb-2 pt-1 text-[11px] tracking-widest text-slate-500">
                  <span>私密视频 · {visible().length}</span>
                  <div class="flex-1" />
                  <button
                    class="text-[11px] text-indigo-300"
                    onClick={() => selectAll(visible())}
                  >
                    {selected().size === visible().length ? "取消全选" : "全选"}
                  </button>
                </div>

                <div class="overflow-hidden rounded-2xl border border-white/5 bg-[#12151d] mx-3">
                  <For each={shown()}>
                    {(e) => (
                      <div class="flex items-center gap-3 border-b border-white/5 px-3 py-2.5 last:border-0 active:bg-white/5">
                        <button
                          class="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full border text-[11px]"
                          classList={{
                            "border-indigo-500 bg-indigo-500 text-white": selected().has(e.path),
                            "border-white/15 text-transparent": !selected().has(e.path),
                          }}
                          onClick={() => toggle(e.path)}
                        >
                          ✓
                        </button>
                        <button
                          class="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-white/5 text-[15px] text-slate-400"
                          onClick={() => void openPlayer(e)}
                        >
                          {e.encrypted ? "🔐" : "▶"}
                        </button>
                        <button class="min-w-0 flex-1 text-left" onClick={() => void openPlayer(e)}>
                          <div class="truncate text-[14px] font-medium">{e.name}</div>
                          <div class="mt-1 flex items-center gap-2 text-[11.5px] text-slate-500">
                            <span class="rounded bg-emerald-400/10 px-1.5 py-0.5 text-emerald-300">
                              {e.ext || "video"}
                            </span>
                            <span>{formatSize(e.size)}</span>
                            <span>{formatTime(e.addedAt || e.modified)}</span>
                          </div>
                        </button>
                      </div>
                    )}
                  </For>
                </div>

                <Show when={visible().length > limit()}>
                  <button
                    class="mx-3 mt-3 w-[calc(100%-1.5rem)] rounded-xl border border-white/10 py-3 text-[13px] text-slate-300"
                    onClick={() => setLimit(limit() + PAGE)}
                  >
                    加载更多（还剩 {visible().length - limit()}）
                  </button>
                </Show>
              </Show>
            </Show>

            <Show when={tab() === "add"}>
              <div class="flex items-center px-4 pb-2 pt-3 text-[11px] tracking-widest text-slate-500">
                <span>可隐藏的普通视频 · {videos().length}</span>
                <div class="flex-1" />
                <button class="text-[11px] text-indigo-300" onClick={() => selectAll(videos())}>
                  {selected().size === videos().length && videos().length > 0
                    ? "取消全选"
                    : "全选"}
                </button>
              </div>
              <Show
                when={videos().length > 0}
                fallback={
                  <div class="px-8 py-20 text-center text-[13.5px] leading-8 text-slate-500">
                    <div class="mb-2 text-4xl opacity-40">🎬</div>
                    没找到视频
                    <br />
                    检查「设置」里的扫描目录
                  </div>
                }
              >
                <div class="mx-3 overflow-hidden rounded-2xl border border-white/5 bg-[#12151d]">
                  <For each={videos()}>
                    {(v) => (
                      <div
                        class="flex items-center gap-3 border-b border-white/5 px-3 py-2.5 last:border-0 active:bg-white/5"
                        onClick={() => toggle(v.path)}
                      >
                        <div
                          class="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full border text-[11px]"
                          classList={{
                            "border-indigo-500 bg-indigo-500 text-white": selected().has(v.path),
                            "border-white/15 text-transparent": !selected().has(v.path),
                          }}
                        >
                          ✓
                        </div>
                        <div class="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-white/5 text-[15px]">
                          🎞️
                        </div>
                        <div class="min-w-0 flex-1">
                          <div class="truncate text-[14px] font-medium">{v.name}</div>
                          <div class="mt-1 flex items-center gap-2 text-[11.5px] text-slate-500">
                            <span class="rounded bg-emerald-400/10 px-1.5 py-0.5 text-emerald-300">
                              {v.ext}
                            </span>
                            <span>{formatSize(v.size)}</span>
                            <span>{formatTime(v.modified)}</span>
                          </div>
                        </div>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
              <button
                class="mx-3 mt-3 w-[calc(100%-1.5rem)] rounded-xl border border-white/10 py-3 text-[13px] text-slate-300"
                onClick={() => void loadVideos()}
              >
                重新扫描
              </button>
            </Show>

            <Show when={tab() === "settings" && snap()}>
              <SettingsPage
                snap={snap() as Snapshot}
                access={access()}
                volumes={volumes()}
                say={say}
                onChanged={() => void refresh()}
              />
            </Show>
          </main>

          <Show when={selected().size > 0}>
            <div class="fixed inset-x-3 bottom-[calc(72px+env(safe-area-inset-bottom))] z-20 flex gap-2 rounded-2xl border border-white/10 bg-[#181c26] p-2">
              <Show
                when={tab() === "add"}
                fallback={
                  <>
                    <ActionBtn onClick={() => void doUnhide()} disabled={busy()}>
                      解除 {selected().size}
                    </ActionBtn>
                    <select
                      class="flex-1 rounded-xl border border-white/10 bg-[#0f1219] px-2 text-[13px]"
                      value=""
                      onChange={(ev) => {
                        const v = ev.currentTarget.value;
                        if (v) void moveCategory(v);
                      }}
                    >
                      <option value="">移动分类</option>
                      <For each={categories()}>
                        {(c) => <option value={c.id}>{c.name}</option>}
                      </For>
                    </select>
                    <ActionBtn danger onClick={() => void doDelete()} disabled={busy()}>
                      删除
                    </ActionBtn>
                  </>
                }
              >
                <select
                  class="flex-1 rounded-xl border border-white/10 bg-[#0f1219] px-2 text-[13px]"
                  value={targetCat()}
                  onChange={(ev) => setTargetCat(ev.currentTarget.value)}
                >
                  <For each={categories()}>{(c) => <option value={c.id}>{c.name}</option>}</For>
                </select>
                <button
                  class="flex-1 rounded-xl bg-indigo-500 py-2.5 text-[13px] font-semibold text-white disabled:opacity-40"
                  disabled={busy()}
                  onClick={() => void doHide()}
                >
                  隐藏 {selected().size}
                </button>
              </Show>
            </div>
          </Show>

          <nav class="fixed inset-x-0 bottom-0 flex border-t border-white/5 bg-[#0b0d12] px-2 pb-[env(safe-area-inset-bottom)] pt-1">
            <TabBtn active={tab() === "vault"} icon="🔒" label="私密库" onClick={() => switchTab("vault")} />
            <TabBtn active={tab() === "add"} icon="➕" label="添加" onClick={() => switchTab("add")} />
            <TabBtn
              active={tab() === "settings"}
              icon="⚙️"
              label="设置"
              onClick={() => switchTab("settings")}
            />
          </nav>

          <Show when={player()}>
            {(p) => (
              <div class="fixed inset-0 z-50 flex flex-col bg-black">
                <div class="flex items-center gap-2 px-[14px] pb-3 pt-[calc(10px+env(safe-area-inset-top))]">
                  <div class="min-w-0 flex-1 truncate text-[13px] text-slate-300">
                    {p().entry.name}
                  </div>
                  <button
                    class="grid h-9 w-9 place-items-center rounded-full bg-white/10 text-[15px]"
                    onClick={() => void closePlayer()}
                  >
                    ✕
                  </button>
                </div>
                <video
                  class="min-h-0 flex-1 bg-black object-contain"
                  src={p().src}
                  controls
                  autoplay
                  playsinline
                  onEnded={() => void closePlayer()}
                  onError={() => say("这个格式可能不支持内置播放，试试系统播放器")}
                />
                <div class="flex gap-2 p-3 pb-[calc(12px+env(safe-area-inset-bottom))]">
                  <button
                    class="flex-1 rounded-xl bg-indigo-500 py-3 text-[13.5px] font-semibold text-white"
                    onClick={() => void closePlayer()}
                  >
                    关闭并重新隐藏
                  </button>
                </div>
              </div>
            )}
          </Show>

          <Show when={toast()}>
            <div class="pointer-events-none fixed bottom-32 left-1/2 z-[60] max-w-[86vw] -translate-x-1/2 truncate rounded-full border border-white/10 bg-[#1e2230] px-4 py-2.5 text-[13px]">
              {toast()}
            </div>
          </Show>
        </Show>
      </Show>
    </div>
  );
}

function Center(props: { children: string }) {
  return <div class="grid h-full place-items-center text-[13.5px] text-slate-500">{props.children}</div>;
}

function Chip(props: { active?: boolean; onClick: () => void; children: any }) {
  return (
    <button
      class="shrink-0 rounded-full border px-3 py-1.5 text-[12.5px]"
      classList={{
        "border-indigo-500 bg-indigo-500/15 text-indigo-200": !!props.active,
        "border-white/10 text-slate-400": !props.active,
      }}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

function ActionBtn(props: {
  children: any;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      class="flex-1 rounded-xl border py-2.5 text-[13px] font-semibold disabled:opacity-40"
      classList={{
        "border-rose-400/30 text-rose-300": !!props.danger,
        "border-white/10 text-slate-200": !props.danger,
      }}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

function TabBtn(props: {
  active: boolean;
  icon: string;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      class="flex flex-1 flex-col items-center gap-0.5 rounded-xl py-2 text-[10.5px]"
      classList={{
        "text-slate-100": props.active,
        "text-slate-500": !props.active,
      }}
      onClick={props.onClick}
    >
      <span class="text-[17px]">{props.icon}</span>
      {props.label}
    </button>
  );
}
