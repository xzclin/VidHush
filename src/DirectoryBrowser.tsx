import { For, Show, createResource, createSignal } from "solid-js";
import { api, errText, formatSize, type BrowseItem } from "./lib/api";
import { isLocalPath, type Choice } from "./lib/selection";
import { IconBack, IconCheck, IconChevron, IconFolder, IconVideo } from "./icons";

export function DirectoryBrowser(props: {
  selected: Map<string, Choice>;
  onToggle: (item: Choice) => void;
}) {
  const [trail, setTrail] = createSignal<string[]>([]);
  const path = () => trail()[trail().length - 1] ?? "";
  const [listing, { refetch }] = createResource(path, async dir => {
    try {
      const entries: BrowseItem[] = dir ? await api.browseVideos(dir) : (await api.listVolumes()).map(v => ({
        path: v.path, name: v.label, size: 0, isDir: true,
      }));
      const unique = new Map<string, BrowseItem>();
      for (const entry of entries) if (isLocalPath(entry.path)) unique.set(entry.path, entry);
      return { entries: [...unique.values()], error: "" };
    } catch (e) {
      return { entries: [], error: errText(e) || "无法读取目录" };
    }
  });

  return <>
    <div class="flex items-center gap-3 border-b border-white/[0.06] px-5 py-3">
      <Show when={path()}>
        <button aria-label="上一级" class="shrink-0 rounded-full border border-white/10 p-2 text-white/60" onClick={() => setTrail(t => t.slice(0, -1))}>
          <IconBack size={16} />
        </button>
      </Show>
      <div class="min-w-0 break-all text-[12px] text-white/55">{path() || "选择存储位置"}</div>
    </div>
    <Show when={!listing.loading} fallback={<p class="px-5 py-4 text-[13px] text-white/45">正在读取…</p>}>
      <Show when={!listing()?.error} fallback={
        <div role="status" class="space-y-2 px-5 py-4 text-[13px] text-amber-100/70">
          <p class="break-all">{listing()?.error}</p>
          <p>请检查文件访问权限和存储卡连接，或返回选择其他目录。</p>
          <button class="rounded-full border border-white/15 px-3 py-1 text-white/65" onClick={() => void refetch()}>重试</button>
        </div>
      }>
        <For each={listing()?.entries} fallback={<p class="px-5 py-4 text-[13px] text-white/40">{path() ? "此目录没有可选视频或子目录" : "未找到可浏览的存储位置"}</p>}>
          {v => <button
            class="flex w-full items-center gap-3 border-b border-white/[0.05] px-5 py-3 text-left active:bg-white/5"
            aria-pressed={v.isDir ? undefined : props.selected.has(v.path)}
            onClick={() => v.isDir ? setTrail(t => [...t, v.path]) : props.onToggle(v)}
          >
            <span class="text-white/45">{v.isDir ? <IconFolder /> : <IconVideo />}</span>
            <span class="min-w-0 flex-1"><span class="block truncate text-[14px]">{v.name}</span>
              <Show when={!path() || !v.isDir}><span class="block truncate text-[12px] text-white/40">{v.isDir ? v.path : formatSize(v.size)}</span></Show>
            </span>
            <Show when={!v.isDir} fallback={<IconChevron size={15} class="text-white/35" />}>
              <span class="grid h-[22px] w-[22px] place-items-center rounded-full border" classList={{
                "border-white bg-white text-black": props.selected.has(v.path), "border-white/20 text-transparent": !props.selected.has(v.path),
              }}><IconCheck size={13} /></span>
            </Show>
          </button>}
        </For>
      </Show>
    </Show>
  </>;
}
