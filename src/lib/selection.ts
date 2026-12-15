import type { PickedVideo } from "./api";

// Native pickers supply absolute paths. Never infer a missing path from a URI
// or a display name: two volumes can legitimately contain the same filename.
export type Choice = Pick<PickedVideo, "path" | "name" | "size">;
export function isLocalPath(path: unknown): path is string {
  return typeof path === "string" && path.startsWith("/") && !path.includes("\0") &&
    path.slice(1).split("/").every(part => !!part && part !== "." && part !== "..");
}

export function mergeSystemChoices(current: Map<string, Choice>, items: PickedVideo[]) {
  const selected = new Map(current);
  const unresolved = new Set<string>();
  for (const [i, item] of items.entries()) {
    if (!isLocalPath(item?.path)) {
      unresolved.add(item?.uri || `row:${i}`);
      continue;
    }
    selected.set(item.path, { path: item.path, name: item.name || item.path.slice(item.path.lastIndexOf("/") + 1), size: item.size });
  }
  return { selected, skipped: unresolved.size };
}
