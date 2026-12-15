import { For, Show, createSignal, onCleanup } from "solid-js";
import { hidePhaseLabel, measureHideRate, newJobId, type HideProgress } from "./lib/progress";
import { api, errText, formatSize, type Category } from "./lib/api";
import { mergeSystemChoices, type Choice } from "./lib/selection";
import { DirectoryBrowser } from "./DirectoryBrowser";
import { SubHeader } from "./SubHeader";
import { IconFolder, IconVideo, IconX } from "./icons";

export function VideoPicker(props: {
  categories: Category[]; category: string; onCategory: (id: string) => void;
  onClose: () => void; onHidden: (count: number) => void; onRefresh: () => Promise<void>;
}) {
  const [selected, setSelected] = createSignal(new Map<string, Choice>());
  const [browsing, setBrowsing] = createSignal(false);
  const [pending, setPending] = createSignal<"system" | "hide" | null>(null);
  const [notice, setNotice] = createSignal("");
  const [progress, setProgress] = createSignal<HideProgress | null>(null);
  const [rate, setRate] = createSignal<number>();
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const toggle = (v: Choice) => {
    const next = new Map(selected());
    if (!next.delete(v.path)) next.set(v.path, v);
    setSelected(next);
  };
  async function pickSystem() {
    if (pending()) return;
    setPending("system");
    try {
      const items = await api.pickVideos();
      const { selected: merged, skipped } = mergeSystemChoices(selected(), items);
      setSelected(merged);
      setNotice(skipped ? `${skipped} 个视频无法确认本地路径，未加入。请用「浏览本机 / SD 卡」从原目录选择。` :
        !items.length ? "系统选择器未返回视频。若无法确认选择，请用「浏览本机 / SD 卡」。" : "");
    } catch (e) {
      setNotice(`系统选择失败：${errText(e)}。可改用「浏览本机 / SD 卡」。`);
    } finally { setPending(null); }
  }
  async function hide() {
    const paths = [...selected().keys()];
    if (!paths.length || pending()) return;
    setPending("hide");
    setProgress(null); setRate(undefined); setNotice("");
    const speed = measureHideRate();
    try {
      const count = await api.hide(paths, props.category, newJobId(), p => {
        setRate(speed(p)); setProgress(p);
      }, lifetime.signal);
      if (lifetime.signal.aborted) return;
      if (count === paths.length) { props.onHidden(count); return; }
      if (count > 0) setSelected(new Map()); // Backend returns a count, not the successful paths.
      setNotice(`已隐藏 ${count}/${paths.length} 个，${paths.length - count} 个未完成。请检查文件访问权限，从原目录重新选择。`);
      await props.onRefresh();
    } catch (e) {
      setNotice(`隐藏失败：${errText(e)}`);
    } finally { setPending(null); }
  }
  const close = () => { if (!pending()) browsing() ? setBrowsing(false) : props.onClose(); };
  return <>
    <SubHeader title={browsing() ? "浏览本机 / SD 卡" : "选择视频"} onBack={close} action={
      <Show when={browsing()} fallback={
        <button class="rounded-full bg-white px-4 py-1.5 text-[13px] font-semibold text-black disabled:opacity-25" disabled={!selected().size || !!pending()} onClick={() => void hide()}>
          {pending() === "hide" ? "正在隐藏…" : `隐藏${selected().size ? ` ${selected().size}` : ""}`}
        </button>
      }><button class="rounded-full bg-white px-4 py-1.5 text-[13px] font-semibold text-black" onClick={close}>完成选择{selected().size ? ` ${selected().size}` : ""}</button></Show>
    } />
    <Show when={!browsing()} fallback={<main class="min-h-0 flex-1 overflow-y-auto"><DirectoryBrowser selected={selected()} onToggle={toggle} /></main>}>
      <div class="flex shrink-0 items-center gap-3 border-b border-white/[0.06] px-5 pb-3">
        <select aria-label="隐藏后归入的分类" disabled={!!pending()} class="rounded-full border border-white/10 bg-transparent px-3 py-1.5 text-[12px] text-white/60" value={props.category} onChange={ev => props.onCategory(ev.currentTarget.value)}>
          <For each={props.categories}>{c => <option value={c.id}>{c.name}</option>}</For>
        </select><span class="text-[12px] text-white/35">隐藏后归入该分类</span>
      </div>
      <Show when={pending() === "hide"}>
        <section aria-label="隐藏进度" class="mx-5 mt-3 shrink-0 rounded-xl bg-white/[0.06] px-4 py-3 text-[13px]">
          <Show when={progress()} fallback={<p role="status">正在准备文件…</p>}>{p => <>
            <p role="status">{hidePhaseLabel(p().phase)} · {p().fileIndex} / {p().fileCount}</p>
            <p class="truncate text-white/60">{p().fileName}</p>
            <Show when={p().bytesTotal > 0 && p().phase !== "demo"}>
              <progress aria-label="本批文件字节进度" class="mt-2 h-1.5 w-full accent-white" value={p().bytesDone} max={p().bytesTotal} />
              <p class="mt-1 text-[12px] tabular-nums text-white/55">已处理 {formatSize(p().bytesDone)} / {formatSize(p().bytesTotal)}（{Math.min(100, Math.floor(100 * p().bytesDone / p().bytesTotal))}%）
                {rate() !== undefined ? ` · ${formatSize(rate()!)}/s` : ""}</p>
            </Show>
          </>}</Show>
        </section>
      </Show>
      <main class="min-h-0 flex-1 overflow-y-auto pb-5">
        <div class="flex flex-wrap items-center gap-2 px-5 pt-4">
          <button class="flex items-center gap-2 rounded-full bg-white px-4 py-2 text-[13px] font-semibold text-black" disabled={!!pending()} onClick={() => setBrowsing(true)}>
            <IconFolder size={16} />浏览本机 / SD 卡
          </button>
          <button class="rounded-full border border-white/15 px-4 py-2 text-[13px] text-white/65" disabled={!!pending()} onClick={() => void pickSystem()}>
            {pending() === "system" ? "正在选择…" : "系统文件选择器"}
          </button>
        </div>
        <Show when={notice()}><p role="status" class="mx-5 mt-3 break-words rounded-xl border border-amber-300/15 bg-amber-300/[0.06] px-3 py-2 text-[12px] leading-relaxed text-amber-100/70">{notice()}</p></Show>
        <p class="px-5 pb-1 pt-4 text-[12px] text-white/40">{selected().size ? `已选 ${selected().size} 个视频` : "可从多个目录勾选视频，再点「隐藏」。"}</p>
        <For each={[...selected().values()]}>{v =>
          <div class="flex items-center gap-3 px-5 py-3">
            <IconVideo size={20} class="shrink-0 text-white/35" />
            <div class="min-w-0 flex-1"><p class="truncate text-[15px]">{v.name}</p>
              <p class="break-all text-[12px] text-white/45">{formatSize(v.size)} · {v.path.slice(0, v.path.lastIndexOf("/"))}</p>
            </div>
            <button aria-label={`移除 ${v.path}`} class="shrink-0 rounded-full p-2 text-white/45" disabled={!!pending()} onClick={() => toggle(v)}><IconX size={15} /></button>
          </div>
        }</For>
      </main>
    </Show>
  </>;
}
