import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./styles.css";
import {
  api,
  formatSize,
  formatTime,
  type Entry,
  type RootInfo,
  type Settings as AppSettings,
  type Snapshot,
  type VideoFile,
  type Volume,
} from "./lib/api";

type Tab = "vault" | "add" | "settings";
type PlayerState = { entry: Entry; playPath: string; src: string };

const ALL = "__all__";

export default function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [tab, setTab] = useState<Tab>("vault");
  const [videos, setVideos] = useState<VideoFile[]>([]);
  const [filter, setFilter] = useState<string>(ALL);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [targetCat, setTargetCat] = useState<string>("default");
  const [player, setPlayer] = useState<PlayerState | null>(null);
  const [systemTemp, setSystemTemp] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState("");
  const [access, setAccess] = useState<RootInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [unlocked, setUnlocked] = useState(false);
  const toastTimer = useRef<number | null>(null);
  const playerRef = useRef<PlayerState | null>(null);

  const say = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 2400);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const s = await api.bootstrap();
      setSnap(s);
      setTargetCat((prev) =>
        prev && s.categories.some((c) => c.id === prev)
          ? prev
          : s.categories[0]?.id ?? "default",
      );
    } catch (e) {
      say(`读取失败：${String(e)}`);
    }
    try {
      setAccess(await api.checkAccess());
    } catch {
      setAccess([]);
    }
    setLoading(false);
  }, [say]);

  const loadVideos = useCallback(async () => {
    try {
      setVideos(await api.listVideos());
    } catch (e) {
      say(`扫描失败：${String(e)}`);
    }
  }, [say]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (tab === "add") void loadVideos();
  }, [tab, loadVideos]);

  useEffect(() => {
    playerRef.current = player;
  }, [player]);

  // 系统播放器：回到应用后把临时文件重新隐藏
  useEffect(() => {
    if (!systemTemp) return;
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      const p = systemTemp;
      setSystemTemp(null);
      void api
        .finishPlay(p)
        .then(() => refresh())
        .catch(() => {});
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [systemTemp, refresh]);

  const entries = snap?.entries ?? [];
  const categories = snap?.categories ?? [];
  const settings: AppSettings | undefined = snap?.settings;

  const counts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const e of entries) m[e.category] = (m[e.category] ?? 0) + 1;
    return m;
  }, [entries]);

  const visible = useMemo(
    () => (filter === ALL ? entries : entries.filter((e) => e.category === filter)),
    [entries, filter],
  );

  const noAccess = access.length > 0 && access.every((r) => !r.readable);

  function toggle(path: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function selectAll(list: { path: string }[]) {
    if (selected.size === list.length && list.length > 0) setSelected(new Set());
    else setSelected(new Set(list.map((x) => x.path)));
  }

  async function openPlayer(e: Entry) {
    try {
      const temp = await api.preparePlay(e.path);
      if (settings?.player === "system") {
        try {
          const { openPath } = await import("@tauri-apps/plugin-opener");
          setSystemTemp(temp);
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
    const p = player;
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
    if (selected.size === 0) return;
    setBusy(true);
    try {
      const n = await api.unhide(Array.from(selected));
      setSelected(new Set());
      await refresh();
      say(`已解除私密 ${n} 个`);
    } catch (e) {
      say(String(e));
    }
    setBusy(false);
  }

  async function doDelete() {
    if (selected.size === 0) return;
    if (!window.confirm(`确定永久删除选中的 ${selected.size} 个文件？不可恢复。`)) return;
    setBusy(true);
    try {
      const n = await api.remove(Array.from(selected));
      setSelected(new Set());
      await refresh();
      say(`已删除 ${n} 个`);
    } catch (e) {
      say(String(e));
    }
    setBusy(false);
  }

  async function doHide() {
    if (selected.size === 0) return;
    setBusy(true);
    try {
      const n = await api.hide(Array.from(selected), targetCat);
      setSelected(new Set());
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
    if (selected.size === 0) return;
    setBusy(true);
    try {
      await api.setCategory(Array.from(selected), cat);
      setSelected(new Set());
      await refresh();
      say("已移动分类");
    } catch (e) {
      say(String(e));
    }
    setBusy(false);
  }

  if (loading) {
    return (
      <div className="app">
        <div className="empty">正在读取私密库…</div>
      </div>
    );
  }

  if (settings && settings.locked && !unlocked) {
    return (
      <LockScreen
        say={say}
        onUnlock={() => {
          setUnlocked(true);
          void refresh();
        }}
      />
    );
  }

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <span className="logo">🔒</span>
          <span>VidHush</span>
        </div>
        <div className="spacer" />
        {settings?.mode === "aes" && (
          <button
            className="pill"
            onClick={async () => {
              await api.lock().catch(() => {});
              setUnlocked(false);
              void refresh();
            }}
          >
            🔐 锁定
          </button>
        )}
        <button className="pill" onClick={() => void refresh()}>
          刷新
        </button>
      </header>

      {noAccess && (
        <div className="hintbox">
          还没有「所有文件访问权限」。请到
          <b> 系统设置 → 应用 → VidHush → 权限 → 所有文件访问权限 </b>
          开启后点刷新。
        </div>
      )}

      <div className="content">
        {tab === "vault" && (
          <>
            <div className="chips">
              <button
                className={`pill${filter === ALL ? " on" : ""}`}
                onClick={() => {
                  setFilter(ALL);
                  setSelected(new Set());
                }}
              >
                全部 {entries.length}
              </button>
              {categories.map((c) => (
                <button
                  key={c.id}
                  className={`pill${filter === c.id ? " on" : ""}`}
                  onClick={() => {
                    setFilter(c.id);
                    setSelected(new Set());
                  }}
                >
                  {c.name} {counts[c.id] ?? 0}
                </button>
              ))}
            </div>

            {visible.length === 0 ? (
              <div className="empty">
                <div className="big">🗄️</div>
                这里还没有私密视频
                <br />
                去「添加」里把视频藏进来
              </div>
            ) : (
              <>
                <div className="section-title" style={{ display: "flex" }}>
                  <span>私密视频 · {visible.length}</span>
                  <span className="spacer" />
                  <span onClick={() => selectAll(visible)} style={{ cursor: "pointer" }}>
                    {selected.size === visible.length ? "取消全选" : "全选"}
                  </span>
                </div>
                <div className="card">
                  {visible.map((e) => (
                    <div className="row" key={e.path}>
                      <button
                        className={`tick${selected.has(e.path) ? " on" : ""}`}
                        onClick={() => toggle(e.path)}
                      >
                        ✓
                      </button>
                      <button className="thumb" onClick={() => void openPlayer(e)}>
                        {e.encrypted ? "🔐" : "▶"}
                      </button>
                      <button
                        className="meta"
                        style={{ textAlign: "left" }}
                        onClick={() => void openPlayer(e)}
                      >
                        <div className="name">{e.name}</div>
                        <div className="sub">
                          <span className="tag ext">{e.ext || "video"}</span>
                          <span>{formatSize(e.size)}</span>
                          <span>{formatTime(e.addedAt || e.modified)}</span>
                        </div>
                      </button>
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}

        {tab === "add" && (
          <>
            <div className="section-title" style={{ display: "flex" }}>
              <span>可隐藏的普通视频 · {videos.length}</span>
              <span className="spacer" />
              <span onClick={() => selectAll(videos)} style={{ cursor: "pointer" }}>
                {selected.size === videos.length && videos.length > 0 ? "取消全选" : "全选"}
              </span>
            </div>
            {videos.length === 0 ? (
              <div className="empty">
                <div className="big">🎬</div>
                没找到视频
                <br />
                检查「设置」里的扫描目录
              </div>
            ) : (
              <div className="card">
                {videos.map((v) => (
                  <div className="row" key={v.path} onClick={() => toggle(v.path)}>
                    <div className={`tick${selected.has(v.path) ? " on" : ""}`}>✓</div>
                    <div className="thumb">🎞️</div>
                    <div className="meta">
                      <div className="name">{v.name}</div>
                      <div className="sub">
                        <span className="tag ext">{v.ext}</span>
                        <span>{formatSize(v.size)}</span>
                        <span>{formatTime(v.modified)}</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div style={{ display: "flex", gap: 10, margin: "16px 4px" }}>
              <button className="btn" disabled={busy} onClick={() => void loadVideos()}>
                重新扫描
              </button>
            </div>
          </>
        )}

        {tab === "settings" && snap && (
          <SettingsScreen snap={snap} access={access} say={say} onChanged={() => void refresh()} />
        )}
      </div>

      {selected.size > 0 && (
        <div className="selbar">
          {tab === "add" ? (
            <>
              <select
                className="input"
                value={targetCat}
                onChange={(ev) => setTargetCat(ev.target.value)}
                style={{ flex: 0.9 }}
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <button className="btn primary" disabled={busy} onClick={() => void doHide()}>
                隐藏 {selected.size}
              </button>
            </>
          ) : (
            <>
              <button className="btn" disabled={busy} onClick={() => void doUnhide()}>
                解除 {selected.size}
              </button>
              <select
                className="input"
                value=""
                onChange={(ev) => {
                  if (ev.target.value) void moveCategory(ev.target.value);
                }}
                style={{ flex: 0.8 }}
              >
                <option value="">移动分类</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <button className="btn danger" disabled={busy} onClick={() => void doDelete()}>
                删除
              </button>
            </>
          )}
        </div>
      )}

      <nav className="tabbar" style={{ visibility: player ? "hidden" : "visible" }}>
        <button className={tab === "vault" ? "active" : ""} onClick={() => setTab("vault")}>
          <span className="ico">🔒</span>私密库
        </button>
        <button className={tab === "add" ? "active" : ""} onClick={() => setTab("add")}>
          <span className="ico">➕</span>添加
        </button>
        <button className={tab === "settings" ? "active" : ""} onClick={() => setTab("settings")}>
          <span className="ico">⚙️</span>设置
        </button>
      </nav>

      {player && (
        <div className="player">
          <div className="bar">
            <div className="name">{player.entry.name}</div>
            <button className="iconbtn" onClick={() => void closePlayer()}>
              ✕
            </button>
          </div>
          <video
            src={player.src}
            controls
            autoPlay
            playsInline
            onEnded={() => void closePlayer()}
            onError={() => say("这个格式可能不支持内置播放，试试系统播放器")}
          />
          <div className="bar">
            <button className="btn primary" onClick={() => void closePlayer()}>
              关闭并重新隐藏
            </button>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

function LockScreen({ say, onUnlock }: { say: (m: string) => void; onUnlock: () => void }) {
  const [pwd, setPwd] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!pwd) return;
    setBusy(true);
    try {
      const ok = await api.unlock(pwd);
      if (ok) {
        setPwd("");
        onUnlock();
      } else {
        say("密码不对");
      }
    } catch (e) {
      say(String(e));
    }
    setBusy(false);
  }

  return (
    <div className="app">
      <div className="lockbox">
        <div className="lockicon">🔐</div>
        <div className="locktitle">私密库已锁定</div>
        <div className="small">输入密码解锁</div>
        <input
          className="input lockinput"
          type="password"
          value={pwd}
          placeholder="密码"
          onChange={(e) => setPwd(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void submit();
          }}
        />
        <button className="btn primary lockbtn" disabled={busy} onClick={() => void submit()}>
          解锁
        </button>
      </div>
    </div>
  );
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="seg">
      {options.map((o) => (
        <button
          key={o.value}
          className={`segitem${value === o.value ? " on" : ""}`}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function SettingsScreen({
  snap,
  access,
  say,
  onChanged,
}: {
  snap: Snapshot;
  access: RootInfo[];
  say: (m: string) => void;
  onChanged: () => void;
}) {
  const [newCat, setNewCat] = useState("");
  const [rootInput, setRootInput] = useState("");
  const [pwd, setPwd] = useState("");
  const [vaultInput, setVaultInput] = useState(snap.settings.vaultDir);
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);

  useEffect(() => {
    void api.listVolumes().then(setVolumes).catch(() => {});
  }, []);

  async function run(fn: () => Promise<unknown>, ok: string) {
    try {
      await fn();
      say(ok);
      onChanged();
    } catch (e) {
      say(String(e));
    }
  }

  const s = snap.settings;

  return (
    <>
      <div className="section-title">播放</div>
      <div className="card">
        <div className="settings-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
          <div className="name">默认播放器</div>
          <Segmented
            value={s.player}
            options={[
              { value: "builtin", label: "内置播放" },
              { value: "system", label: "系统播放器" },
            ]}
            onChange={(v) => void run(() => api.updateSettings({ player: v }), "已更新")}
          />
          <div className="small">
            内置播放用网页内核，MP4/H.264 最稳；MKV、HEVC 建议选系统播放器。
          </div>
        </div>
      </div>

      <div className="section-title">加密</div>
      <div className="card">
        <div className="settings-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
          <div className="name">加密方式</div>
          <Segmented
            value={s.mode}
            options={[
              { value: "rename", label: "仅改后缀" },
              { value: "aes", label: "AES-256 加密" },
            ]}
            onChange={(v) => {
              if (v === "aes" && !s.hasPassword) {
                say("请先在下面设置密码");
                return;
              }
              void run(() => api.updateSettings({ mode: v }), "已更新");
            }}
          />
          <div className="small">
            {s.mode === "aes"
              ? "文件内容会被 AES-256-GCM 分块加密，密码丢了无法恢复。"
              : "只把后缀改成 .vhush，速度最快，适合低性能场景。"}
          </div>
        </div>
        <div className="settings-row">
          <input
            className="input"
            type="password"
            placeholder={s.hasPassword ? "修改密码（至少 4 位）" : "设置密码（至少 4 位）"}
            value={pwd}
            onChange={(e) => setPwd(e.target.value)}
          />
          <button
            className="btn primary"
            style={{ flex: "none", padding: "11px 14px" }}
            onClick={() => {
              if (pwd.length < 4) {
                say("密码至少 4 位");
                return;
              }
              void run(() => api.setupPassword(pwd), "密码已保存").then(() => setPwd(""));
            }}
          >
            保存
          </button>
        </div>
      </div>

      <div className="section-title">私密文件存放位置</div>
      <div className="card">
        <div className="settings-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
          <div className="name">
            {s.vaultDir ? s.vaultDir : "原地保存（留在视频所在目录）"}
          </div>
          <Segmented
            value={s.vaultDir ? "custom" : "origin"}
            options={[
              { value: "origin", label: "原地保存" },
              { value: "custom", label: "统一目录" },
            ]}
            onChange={(v) => {
              if (v === "origin") {
                void run(() => api.updateSettings({ vaultDir: "" }), "已切换为原地保存");
              } else if (!vaultInput) {
                const vol = volumes[0]?.path ?? "/storage/emulated/0";
                setVaultInput(`${vol}/VidHush`);
              }
            }}
          />
        </div>
        <div className="settings-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
          <div className="small">存放卷（SD 卡按需选择）</div>
          <div className="chips" style={{ padding: 0 }}>
            {volumes.map((v) => (
              <button
                key={v.path}
                className="pill"
                onClick={() => {
                  const sub = vaultInput.replace(/^.*?\/(VidHush[^/]*)$/, "$1") || "VidHush";
                  setVaultInput(`${v.path}/${sub}`);
                }}
              >
                {v.label}
              </button>
            ))}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              className="input"
              placeholder="/storage/emulated/0/VidHush"
              value={vaultInput}
              onChange={(e) => setVaultInput(e.target.value)}
            />
            <button
              className="btn primary"
              style={{ flex: "none", padding: "11px 14px" }}
              onClick={() => {
                if (!vaultInput.trim()) return;
                void run(() => api.updateSettings({ vaultDir: vaultInput.trim() }), "已更新位置");
              }}
            >
              应用
            </button>
          </div>
          <div className="small">
            改位置只影响以后隐藏的文件；已隐藏的仍留在原来位置。
          </div>
        </div>
      </div>

      <div className="section-title">扫描目录</div>
      <div className="card">
        {snap.roots.map((r) => {
          const info = access.find((a) => a.path === r);
          return (
            <div className="settings-row" key={r}>
              <div className="meta">
                <div className="name" style={{ fontSize: 13 }}>
                  {r}
                </div>
                <div className="sub">
                  {info ? (info.readable ? "可读 ✓" : info.exists ? "无权限" : "目录不存在") : "—"}
                </div>
              </div>
              <button
                className="btn danger"
                style={{ flex: "none", padding: "8px 12px" }}
                onClick={() =>
                  void run(() => api.setRoots(snap.roots.filter((x) => x !== r)), "已移除")
                }
              >
                移除
              </button>
            </div>
          );
        })}
        <div className="settings-row">
          <input
            className="input"
            placeholder="/storage/emulated/0/Movies"
            value={rootInput}
            onChange={(e) => setRootInput(e.target.value)}
          />
          <button
            className="btn primary"
            style={{ flex: "none", padding: "11px 14px" }}
            onClick={() => {
              if (!rootInput.trim()) return;
              void run(() => api.setRoots([...snap.roots, rootInput.trim()]), "已添加目录");
              setRootInput("");
            }}
          >
            添加
          </button>
        </div>
      </div>

      <div className="section-title">分类</div>
      <div className="card">
        {snap.categories.map((c) => (
          <div className="settings-row" key={c.id}>
            <div className="meta">
              {editing?.id === c.id ? (
                <input
                  className="input"
                  value={editing.name}
                  autoFocus
                  onChange={(e) => setEditing({ id: c.id, name: e.target.value })}
                  onBlur={() => {
                    if (editing.name.trim() && editing.name !== c.name) {
                      void run(() => api.renameCategory(c.id, editing.name), "已重命名");
                    }
                    setEditing(null);
                  }}
                />
              ) : (
                <div className="name" onClick={() => setEditing({ id: c.id, name: c.name })}>
                  {c.name}
                </div>
              )}
              <div className="sub">
                {snap.entries.filter((e) => e.category === c.id).length} 个视频
              </div>
            </div>
            {c.id !== "default" && (
              <button
                className="btn danger"
                style={{ flex: "none", padding: "8px 12px" }}
                onClick={() => void run(() => api.deleteCategory(c.id), "已删除")}
              >
                删除
              </button>
            )}
          </div>
        ))}
        <div className="settings-row">
          <input
            className="input"
            placeholder="新分类名，如「工作」"
            value={newCat}
            onChange={(e) => setNewCat(e.target.value)}
          />
          <button
            className="btn primary"
            style={{ flex: "none", padding: "11px 14px" }}
            onClick={() => {
              if (!newCat.trim()) return;
              void run(() => api.createCategory(newCat), "已创建");
              setNewCat("");
            }}
          >
            新建
          </button>
        </div>
      </div>

      <div className="section-title">关于</div>
      <div className="card">
        <div className="settings-row">
          <div className="meta">
            <div className="name">VidHush 0.1.0</div>
            <div className="sub">
              私密后缀 <span className="tag">.vhush</span>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
