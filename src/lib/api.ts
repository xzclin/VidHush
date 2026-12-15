import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { demoThumbBytes, dropCoverSession } from "./thumbs";
import { nativeJob, type HideProgress, type PlayProgress, type ScanProgress, type ScanResult } from "./progress";

export type Category = { id: string; name: string };
export type Entry = {
  path: string;
  name: string;
  ext: string;
  size: number;
  modified: number;
  category: string;
  addedAt: number;
  encrypted: boolean;
  originDir: string;
  demoUrl?: string;
};
export type VideoFile = {
  path: string;
  name: string;
  ext: string;
  size: number;
  modified: number;
  hidden: boolean;
};
export type Settings = {
  mode: "rename" | "aes";
  player: "builtin" | "system";
  vaultDir: string;
  playerPkg: string;
  hasPassword: boolean;
  locked: boolean;
};
export type Snapshot = {
  roots: string[];
  categories: Category[];
  entries: Entry[];
  platform: string;
  settings: Settings;
};
export type RootInfo = { path: string; exists: boolean; readable: boolean };
export type Volume = { path: string; label: string; removable: boolean };
export type BrowseItem = { name: string; path: string; isDir: boolean; size: number };
export type PickedVideo = {
  uri: string;
  name: string;
  size: number;
  path: string;
  thumb: string;
};
export type BioStatus = { available: boolean; enabled: boolean };
export type PlayerApp = { package: string; label: string };
export type StorageInfo = { vaultBytes: number; vaultCount: number; cacheBytes: number; thumbnailBytes: number };

/** 浏览器里跑（pnpm dev）时用假数据，方便预览界面 */
const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const demo = {
  categories: [
    { id: "default", name: "私密" },
    { id: "c1", name: "工作" },
    { id: "c2", name: "旅行" },
  ] as Category[],
  entries: [
    {
      path: "/storage/emulated/0/Movies/海边的下午.mov.vhush",
      name: "海边的下午.mov",
      ext: "mov",
      size: 4_368_435,
      modified: Math.floor(Date.now() / 1000) - 3600,
      category: "c2",
      addedAt: Math.floor(Date.now() / 1000) - 3600,
      encrypted: false,
      originDir: "/storage/emulated/0/Movies",
      demoUrl: "/demo/clip-1.mp4",
    },
    {
      path: "/storage/emulated/0/Movies/flower.mp4.vhush",
      name: "flower.mp4",
      ext: "mp4",
      size: 1_136_730,
      modified: Math.floor(Date.now() / 1000) - 86400,
      category: "default",
      addedAt: Math.floor(Date.now() / 1000) - 86400,
      encrypted: false,
      originDir: "/storage/emulated/0/Movies",
      demoUrl: "/demo/clip-3.mp4",
    },
    {
      path: "/storage/emulated/0/VidHush/city-night.mp4.vhush",
      name: "city-night.mp4",
      ext: "mp4",
      size: 2_852_733,
      modified: Math.floor(Date.now() / 1000) - 172800,
      category: "c1",
      addedAt: Math.floor(Date.now() / 1000) - 172800,
      encrypted: false,
      originDir: "/storage/emulated/0/Download",
      demoUrl: "/demo/clip-4.mp4",
    },
    {
      path: "/storage/emulated/0/Movies/meeting-1108.mkv.vhush",
      name: "meeting-1108.mkv",
      ext: "mkv",
      size: 892_338_176,
      modified: Math.floor(Date.now() / 1000) - 3 * 86400,
      category: "c1",
      addedAt: Math.floor(Date.now() / 1000) - 3 * 86400,
      encrypted: true,
      demoUrl: "/demo/clip-3.mp4",
      originDir: "/storage/emulated/0/Download",
    },
    {
      path: "/storage/emulated/0/Movies/舞蹈练习.mov.vhush",
      name: "舞蹈练习.mov",
      ext: "mov",
      size: 306_184_192,
      modified: Math.floor(Date.now() / 1000) - 9 * 86400,
      category: "c2",
      addedAt: Math.floor(Date.now() / 1000) - 9 * 86400,
      encrypted: false,
      originDir: "/storage/emulated/0/Movies",
      demoUrl: "/demo/clip-1.mp4",
    },
    {
      path: "/storage/emulated/0/VidHush/2026-10-杭州.mkv.vhush",
      name: "2026-10-杭州.mkv",
      ext: "mkv",
      size: 1_507_231_744,
      modified: Math.floor(Date.now() / 1000) - 14 * 86400,
      category: "c2",
      addedAt: Math.floor(Date.now() / 1000) - 14 * 86400,
      encrypted: true,
      demoUrl: "/demo/clip-4.mp4",
      originDir: "/storage/emulated/0/Movies",
    },
  ] as Entry[],
  videos: [
    { name: "DJI_0142.MP4", ext: "mp4", size: 734_003_200, day: 0 },
    { name: "screen-2026-11-30.mp4", ext: "mp4", size: 42_991_616, day: 1 },
    { name: "旅行片段.mov", ext: "mov", size: 1_073_741_824, day: 2 },
    { name: "playback.mkv", ext: "mkv", size: 268_435_456, day: 5 },
    { name: "DJI_0142.MP4", ext: "mp4", size: 64_003_200, day: 4, dir: "/storage/1A2B-3C4D/DCIM" },
  ].map((v, i) => ({
    path: `${v.dir ?? "/storage/emulated/0/Download"}/${v.name}`,
    name: v.name,
    ext: v.ext,
    size: v.size,
    modified: Math.floor(Date.now() / 1000) - v.day * 86400 - i,
    hidden: false,
  })) as VideoFile[],
  // Unindexed files in the browser fixture, not files from the user's device.
  unindexed: [
    { path: "/storage/emulated/0/Download/示例录像.mp4.vhush", size: 2_852_733 },
    { path: "/storage/1A2B-3C4D/DCIM/示例片段.mov.vhush", size: 4_368_435 },
  ],
  mode: "aes" as "rename" | "aes",
  player: "builtin" as "builtin" | "system",
  vaultDir: "/storage/emulated/0/VidHush",
  hasPassword: true,
  roots: ["/storage/emulated/0/Movies", "/storage/emulated/0/Download"],
};

const wait = (ms = 120) => new Promise((r) => setTimeout(r, ms));

function demoSettings(): Settings {
  return {
    mode: demo.mode,
    player: demo.player,
    vaultDir: demo.vaultDir,
    playerPkg: "",
    hasPassword: demo.hasPassword,
    locked: false,
  };
}


const hexToBase64 = (hex: string): string => {
  const bytes = hex.match(/../g) ?? [];
  return btoa(String.fromCharCode(...bytes.map((h) => parseInt(h, 16))));
};

const base64ToHex = (b64: string): string => {
  let out = "";
  const raw = atob(b64);
  for (let i = 0; i < raw.length; i++) {
    out += raw.charCodeAt(i).toString(16).padStart(2, "0");
  }
  return out;
};


/** 调插件命令；命令名在 snake_case / camelCase 之间自动重试，兼容旧前端包 */
async function invokePlugin<T>(plugin: string, cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(`plugin:${plugin}|${cmd}`, args);
  } catch (e) {
    const msg = typeof e === "string" ? e : JSON.stringify(e ?? "");
    if (/No command/i.test(msg)) {
      const alt = cmd.includes("_")
        ? cmd.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase())
        : cmd.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`);
      return await invoke<T>(`plugin:${plugin}|${alt}`, args);
    }
    throw e;
  }
}

export const api = {
  bootstrap: async (): Promise<Snapshot> => {
    if (!inTauri) {
      await wait();
      return {
        roots: demo.roots,
        categories: demo.categories,
        entries: demo.entries,
        platform: "browser",
        settings: demoSettings(),
      };
    }
    return invoke<Snapshot>("bootstrap");
  },
  pickVideos: async (): Promise<PickedVideo[]> => {
    if (!inTauri) {
      await wait(80);
      return demo.videos.slice(0, 3).map((v) => ({
        uri: v.path,
        name: v.name,
        size: v.size,
        path: v.path,
        thumb: "",
      }));
    }
    const res = await invokePlugin<{ items: PickedVideo[] }>("picker", "pick_videos");
    return res?.items ?? [];
  },
  listPlayers: async (): Promise<PlayerApp[]> => {
    if (!inTauri) {
      return [
        { package: "com.mxtech.videoplayer.ad", label: "MX 播放器" },
        { package: "org.videolan.vlc", label: "VLC for Android" },
        { package: "com.miui.videoplayer", label: "小米视频" },
      ];
    }
    const res = await invokePlugin<{ items: PlayerApp[] }>("picker", "list_players");
    return res?.items ?? [];
  },
  openWithPlayer: async (path: string, pkg: string): Promise<void> => {
    if (!inTauri) return;
    return invokePlugin<void>("picker", "open_with_player", { path, pkg });
  },
  listVideos: async (): Promise<VideoFile[]> => {
    if (!inTauri) {
      await wait();
      return demo.videos;
    }
    return invoke<VideoFile[]>("list_videos");
  },
  listVolumes: async (): Promise<Volume[]> => {
    if (!inTauri) {
      return [
        { path: "/storage/emulated/0", label: "内部存储", removable: false },
        { path: "/storage/1A2B-3C4D", label: "SD 卡", removable: true },
      ];
    }
    return invoke<Volume[]>("list_volumes");
  },
  browseVideos: async (path: string): Promise<BrowseItem[]> => {
    if (inTauri) return invoke<BrowseItem[]>("browse_videos", { path });
    const dirs = ["/storage/emulated/0/Download", "/storage/emulated/0/Movies", "/storage/1A2B-3C4D/DCIM"];
    await wait();
    return [
      ...dirs.map(dir => ({ path: dir, name: dir.slice(dir.lastIndexOf("/") + 1), isDir: true, size: 0 })),
      ...demo.videos.map(({ path, name, size }) => ({ path, name, size, isDir: false })),
    ].filter(item => item.path.slice(0, item.path.lastIndexOf("/")) === path);
  },
  hide: async (paths: string[], category: string, jobId: string, receive: (p: HideProgress) => void, signal: AbortSignal): Promise<number> => {
    if (inTauri) return nativeJob("hide-progress", jobId, receive, signal,
      () => invoke<number>("hide_videos", { paths, category, jobId }));
    let count = 0;
    for (const [i, path] of paths.entries()) {
      const v = demo.videos.find(v => v.path === path);
      if (!v) continue;
      if (!signal.aborted) receive({ jobId, fileIndex: i + 1, fileCount: paths.length,
        fileName: v.name, bytesDone: 0, bytesTotal: v.size, phase: "demo" });
      await wait(300);
      demo.entries = [{ path: `${path}.vhush`, name: v.name, ext: v.ext, size: v.size,
        modified: v.modified, category, addedAt: Math.floor(Date.now() / 1000),
        encrypted: demo.mode === "aes", originDir: path.slice(0, path.lastIndexOf("/")),
      }, ...demo.entries];
      demo.videos = demo.videos.filter(item => item !== v);
      count++;
    }
    return count;
  },
  scanVaultFiles: async (jobId: string, receive: (p: ScanProgress) => void, signal: AbortSignal): Promise<ScanResult> => {
    if (inTauri) return nativeJob("vault-scan-progress", jobId, receive, signal,
      () => invoke<ScanResult>("scan_vault_files", { jobId }));
    let files = 0, found = 0, existing = 0, added = 0, volumes = 0;
    const indexed = demo.entries.map(e => e.path);
    for (const volume of ["/storage/emulated/0/", "/storage/1A2B-3C4D/"]) {
      volumes++;
      const known = indexed.filter(p => p.startsWith(volume)).length;
      existing += known; found += known;
      files += known + demo.videos.filter(v => v.path.startsWith(volume)).length;
      for (const f of demo.unindexed.filter(f => f.path.startsWith(volume))) {
        const name = f.path.slice(f.path.lastIndexOf("/") + 1, -".vhush".length);
        demo.entries = [{ path: f.path, size: f.size, name, ext: name.split(".").pop() ?? "",
          addedAt: Math.floor(Date.now() / 1000), modified: 0, originDir: "", category: "default", encrypted: false,
        }, ...demo.entries];
        files++; found++; added++;
      }
      if (!signal.aborted) receive({ jobId, files, found, volumes });
      await wait(220);
    }
    demo.unindexed = [];
    return { added, existing, skipped: 0, volumes, errors: 0 };
  },
  unhide: async (paths: string[]): Promise<number> => {
    if (!inTauri) {
      demo.entries = demo.entries.filter((e) => !paths.includes(e.path));
      return paths.length;
    }
    return invoke<number>("unhide_items", { paths });
  },
  remove: async (paths: string[]): Promise<number> => {
    if (!inTauri) {
      demo.entries = demo.entries.filter((e) => !paths.includes(e.path));
      return paths.length;
    }
    return invoke<number>("delete_items", { paths });
  },
  setCategory: async (paths: string[], category: string): Promise<void> => {
    if (!inTauri) {
      demo.entries = demo.entries.map((e) =>
        paths.includes(e.path) ? { ...e, category } : e,
      );
      return;
    }
    return invoke<void>("set_item_category", { paths, category });
  },
  createCategory: async (name: string): Promise<Category> => {
    if (!inTauri) {
      const c = { id: `c${Date.now()}`, name };
      demo.categories = [...demo.categories, c];
      return c;
    }
    return invoke<Category>("create_category", { name });
  },
  renameCategory: async (id: string, name: string): Promise<void> => {
    if (!inTauri) {
      demo.categories = demo.categories.map((c) => (c.id === id ? { ...c, name } : c));
      return;
    }
    return invoke<void>("rename_category", { id, name });
  },
  deleteCategory: async (id: string): Promise<void> => {
    if (!inTauri) {
      demo.categories = demo.categories.filter((c) => c.id !== id);
      return;
    }
    return invoke<void>("delete_category", { id });
  },
  setRoots: async (roots: string[]): Promise<Snapshot> => {
    if (!inTauri) {
      demo.roots = roots;
      return {
        roots,
        categories: demo.categories,
        entries: demo.entries,
        platform: "browser",
        settings: demoSettings(),
      };
    }
    return invoke<Snapshot>("set_roots", { roots });
  },
  checkAccess: async (): Promise<RootInfo[]> => {
    if (!inTauri) {
      return demo.roots.map((path) => ({ path, exists: true, readable: true }));
    }
    return invoke<RootInfo[]>("check_access");
  },
  preparePlay: async (
    path: string, jobId: string, receive: (p: PlayProgress) => void, signal: AbortSignal,
  ): Promise<string> => {
    if (!inTauri) {
      if (signal.aborted) throw new Error("操作未开始");
      // Browser preview has no decryption to report. Emit lifecycle phases with
      // zero bytes so the UI shows an indeterminate preparation, never a fake percentage.
      const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.vhush$/, "");
      receive({ jobId, fileName: name, bytesDone: 0, bytesTotal: 0, phase: "preparing" });
      if (!signal.aborted) {
        receive({ jobId, fileName: name, bytesDone: 0, bytesTotal: 0, phase: "ready" });
      }
      return path;
    }
    return nativeJob("play-progress", jobId, receive, signal,
      () => invoke<string>("prepare_play", { path, jobId }));
  },
  finishPlay: async (path: string): Promise<string> => {
    if (!inTauri) return path;
    return invoke<string>("finish_play", { path });
  },
  setupPassword: async (password: string): Promise<void> => {
    if (!inTauri) {
      demo.hasPassword = true;
      dropCoverSession();
      return;
    }
    await invoke<void>("setup_password", { password });
    dropCoverSession();
  },
  unlock: async (password: string): Promise<boolean> => {
    if (!inTauri) {
      if (password.length < 4) return false;
      dropCoverSession();
      return true;
    }
    const ok = await invoke<boolean>("unlock", { password });
    if (ok) dropCoverSession();
    return ok;
  },
  storageInfo: async (): Promise<StorageInfo> => {
    if (!inTauri) {
      return {
        vaultBytes: demo.entries.reduce((a, b) => a + b.size, 0),
        vaultCount: demo.entries.length,
        cacheBytes: 0,
        thumbnailBytes: demoThumbBytes(),
      };
    }
    return invoke<StorageInfo>("storage_info");
  },
  clearCache: async (): Promise<number> => {
    if (!inTauri) return 0;
    return invoke<number>("clear_cache");
  },
  bioStatus: async (): Promise<BioStatus> => {
    if (!inTauri) return { available: false, enabled: false };
    return invokePlugin<BioStatus>("biometric", "status");
  },
  bioEnable: async (secretHex: string): Promise<void> => {
    if (!inTauri) return;
    return invokePlugin<void>("biometric", "enable", { secret: hexToBase64(secretHex) });
  },
  bioUnlock: async (): Promise<string> => {
    if (!inTauri) throw new Error("浏览器不支持");
    const res = await invokePlugin<{ secret: string }>("biometric", "unlock");
    return base64ToHex(res.secret);
  },
  bioDisable: async (): Promise<void> => {
    if (!inTauri) return;
    return invokePlugin<void>("biometric", "disable");
  },
  exportKey: async (): Promise<string> => invoke<string>("export_key"),
  unlockWithKey: async (keyHex: string): Promise<boolean> => {
    const ok = await invoke<boolean>("unlock_with_key", { keyHex });
    if (ok) dropCoverSession();
    return ok;
  },
  lock: async (): Promise<void> => {
    dropCoverSession();
    if (!inTauri) return;
    return invoke<void>("lock");
  },
  updateSettings: async (patch: {
    mode?: string;
    player?: string;
    vaultDir?: string;
    playerPkg?: string;
  }): Promise<void> => {
    if (!inTauri) {
      if (patch.mode) demo.mode = patch.mode as "rename" | "aes";
      if (patch.player) demo.player = patch.player as "builtin" | "system";
      if (patch.vaultDir !== undefined) demo.vaultDir = patch.vaultDir;
      return;
    }
    return invoke<void>("update_settings", patch);
  },
  src: (path: string) => (inTauri ? convertFileSrc(path) : path),
};

/** 把 Tauri 抛出的各种形态的错误变成人能读的文字 */
export function errText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  if (e && typeof e === "object") {
    const anyObj = e as Record<string, unknown>;
    if (typeof anyObj.message === "string") return anyObj.message;
    try {
      const s = JSON.stringify(e);
      if (s && s !== "{}") return s;
    } catch {
      /* ignore */
    }
  }
  return String(e);
}

export function formatSize(bytes: number): string {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function formatTime(secs: number): string {
  if (!secs) return "";
  const d = new Date(secs * 1000);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const diff = (Date.now() - secs * 1000) / 86400000;
  if (diff < 1 && d.getDate() === now.getDate()) return `今天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (diff < 2) return "昨天";
  if (diff < 7) return `${Math.floor(diff)} 天前`;
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
}
