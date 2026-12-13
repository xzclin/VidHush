import { invoke, convertFileSrc } from "@tauri-apps/api/core";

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

export const api = {
  bootstrap: () => invoke<Snapshot>("bootstrap"),
  listVideos: () => invoke<VideoFile[]>("list_videos"),
  listVolumes: () => invoke<Volume[]>("list_volumes"),
  hide: (paths: string[], category: string) =>
    invoke<number>("hide_videos", { paths, category }),
  unhide: (paths: string[]) => invoke<number>("unhide_items", { paths }),
  remove: (paths: string[]) => invoke<number>("delete_items", { paths }),
  setCategory: (paths: string[], category: string) =>
    invoke<void>("set_item_category", { paths, category }),
  createCategory: (name: string) => invoke<Category>("create_category", { name }),
  renameCategory: (id: string, name: string) =>
    invoke<void>("rename_category", { id, name }),
  deleteCategory: (id: string) => invoke<void>("delete_category", { id }),
  setRoots: (roots: string[]) => invoke<Snapshot>("set_roots", { roots }),
  checkAccess: () => invoke<RootInfo[]>("check_access"),
  preparePlay: (path: string) => invoke<string>("prepare_play", { path }),
  finishPlay: (path: string) => invoke<string>("finish_play", { path }),
  setupPassword: (password: string) => invoke<void>("setup_password", { password }),
  unlock: (password: string) => invoke<boolean>("unlock", { password }),
  lock: () => invoke<void>("lock"),
  updateSettings: (patch: {
    mode?: string;
    player?: string;
    vaultDir?: string;
  }) => invoke<void>("update_settings", patch),
  src: (path: string) => convertFileSrc(path),
};

export function formatSize(bytes: number): string {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function formatTime(secs: number): string {
  if (!secs) return "";
  const d = new Date(secs * 1000);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  if (d.toDateString() === now.toDateString()) {
    return `今天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
}
