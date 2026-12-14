import { For, Show, createSignal } from "solid-js";
import {
  api,
  type RootInfo,
  type Snapshot,
  type Volume,
} from "./lib/api";

function Section(props: { title: string; children: any }) {
  return (
    <>
      <div class="px-4 pb-2 pt-5 text-[11px] tracking-[1.5px] text-slate-500">{props.title}</div>
      <div class="mx-3 overflow-hidden rounded-2xl border border-white/5 bg-[#12151d]">
        {props.children}
      </div>
    </>
  );
}

function Row(props: { children: any }) {
  return (
    <div class="flex items-center gap-2 border-b border-white/5 px-3 py-3 last:border-0">
      {props.children}
    </div>
  );
}

function Seg<T extends string>(props: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div class="flex gap-1 rounded-xl border border-white/10 bg-[#0f1219] p-1">
      <For each={props.options}>
        {(o) => (
          <button
            class="flex-1 rounded-lg py-2 text-[12.5px]"
            classList={{
              "bg-indigo-500 font-semibold text-white": props.value === o.value,
              "text-slate-400": props.value !== o.value,
            }}
            onClick={() => props.onChange(o.value)}
          >
            {o.label}
          </button>
        )}
      </For>
    </div>
  );
}

const inputCls =
  "min-w-0 flex-1 rounded-xl border border-white/10 bg-[#0f1219] px-3 py-2.5 text-[13px] outline-none focus:border-indigo-500";
const btnCls =
  "shrink-0 rounded-xl bg-indigo-500 px-3.5 py-2.5 text-[12.5px] font-semibold text-white disabled:opacity-40";

export function SettingsPage(props: {
  snap: Snapshot;
  access: RootInfo[];
  volumes: Volume[];
  say: (m: string) => void;
  onChanged: () => void;
}) {
  const [newCat, setNewCat] = createSignal("");
  const [rootInput, setRootInput] = createSignal("");
  const [pwd, setPwd] = createSignal("");
  const [vaultInput, setVaultInput] = createSignal(props.snap.settings.vaultDir);
  const [editing, setEditing] = createSignal<{ id: string; name: string } | null>(null);

  async function run(fn: () => Promise<unknown>, ok: string) {
    try {
      await fn();
      props.say(ok);
      props.onChanged();
    } catch (e) {
      props.say(String(e));
    }
  }

  const s = () => props.snap.settings;

  return (
    <div class="pb-6">
      <Section title="播放">
        <div class="flex flex-col gap-2 px-3 py-3">
          <div class="text-[13px]">默认播放器</div>
          <Seg
            value={s().player}
            options={[
              { value: "builtin", label: "内置播放" },
              { value: "system", label: "系统播放器" },
            ]}
            onChange={(v) => void run(() => api.updateSettings({ player: v }), "已更新")}
          />
          <div class="text-[11.5px] leading-5 text-slate-500">
            内置播放用网页内核，MP4/H.264 最稳；MKV、HEVC 建议系统播放器。
          </div>
        </div>
      </Section>

      <Section title="加密">
        <div class="flex flex-col gap-2 px-3 py-3">
          <div class="text-[13px]">加密方式</div>
          <Seg
            value={s().mode}
            options={[
              { value: "rename", label: "仅改后缀" },
              { value: "aes", label: "AES-256 加密" },
            ]}
            onChange={(v) => {
              if (v === "aes" && !s().hasPassword) {
                props.say("请先在下面设置密码");
                return;
              }
              void run(() => api.updateSettings({ mode: v }), "已更新");
            }}
          />
          <div class="text-[11.5px] leading-5 text-slate-500">
            {s().mode === "aes"
              ? "文件内容用 AES-256-GCM 分块加密，密码丢了无法恢复。"
              : "只把后缀改成 .vhush，速度最快。"}
          </div>
        </div>
        <Row>
          <input
            class={inputCls}
            type="password"
            placeholder={s().hasPassword ? "修改密码（至少 4 位）" : "设置密码（至少 4 位）"}
            value={pwd()}
            onInput={(e) => setPwd(e.currentTarget.value)}
          />
          <button
            class={btnCls}
            onClick={() => {
              if (pwd().length < 4) {
                props.say("密码至少 4 位");
                return;
              }
              void run(() => api.setupPassword(pwd()), "密码已保存");
              setPwd("");
            }}
          >
            保存
          </button>
        </Row>
      </Section>

      <Section title="私密文件存放位置">
        <div class="flex flex-col gap-2 px-3 py-3">
          <div class="truncate text-[13px]">
            {s().vaultDir || "原地保存（留在视频所在目录）"}
          </div>
          <Seg
            value={s().vaultDir ? "custom" : "origin"}
            options={[
              { value: "origin", label: "原地保存" },
              { value: "custom", label: "统一目录" },
            ]}
            onChange={(v) => {
              if (v === "origin") {
                void run(() => api.updateSettings({ vaultDir: "" }), "已切换为原地保存");
              } else if (!vaultInput()) {
                const vol = props.volumes[0]?.path ?? "/storage/emulated/0";
                setVaultInput(`${vol}/VidHush`);
              }
            }}
          />
        </div>
        <div class="flex flex-col gap-2 px-3 pb-3">
          <div class="text-[11.5px] text-slate-500">存放卷（SD 卡按需选择）</div>
          <div class="flex gap-2 overflow-x-auto pb-1">
            <For each={props.volumes}>
              {(v) => (
                <button
                  class="shrink-0 rounded-full border border-white/10 px-3 py-1.5 text-[12px] text-slate-300"
                  onClick={() => {
                    const m = vaultInput().match(/\/VidHush[^/]*$/);
                    setVaultInput(`${v.path}${m ? m[0] : "/VidHush"}`);
                  }}
                >
                  {v.label}
                </button>
              )}
            </For>
          </div>
          <div class="flex gap-2">
            <input
              class={inputCls}
              placeholder="/storage/emulated/0/VidHush"
              value={vaultInput()}
              onInput={(e) => setVaultInput(e.currentTarget.value)}
            />
            <button
              class={btnCls}
              onClick={() => {
                if (!vaultInput().trim()) return;
                void run(
                  () => api.updateSettings({ vaultDir: vaultInput().trim() }),
                  "已更新位置",
                );
              }}
            >
              应用
            </button>
          </div>
          <div class="text-[11.5px] leading-5 text-slate-500">
            改位置只影响以后隐藏的文件，已隐藏的仍在原位。
          </div>
        </div>
      </Section>

      <Section title="扫描目录">
        <For each={props.snap.roots}>
          {(r) => (
            <Row>
              <div class="min-w-0 flex-1">
                <div class="truncate text-[12.5px]">{r}</div>
                <div class="mt-0.5 text-[11px] text-slate-500">
                  {(() => {
                    const info = props.access.find((a) => a.path === r);
                    if (!info) return "—";
                    if (info.readable) return "可读 ✓";
                    return info.exists ? "无权限" : "目录不存在";
                  })()}
                </div>
              </div>
              <button
                class="shrink-0 rounded-lg border border-rose-400/30 px-2.5 py-1.5 text-[11.5px] text-rose-300"
                onClick={() =>
                  void run(
                    () => api.setRoots(props.snap.roots.filter((x) => x !== r)),
                    "已移除",
                  )
                }
              >
                移除
              </button>
            </Row>
          )}
        </For>
        <Row>
          <input
            class={inputCls}
            placeholder="/storage/emulated/0/Movies"
            value={rootInput()}
            onInput={(e) => setRootInput(e.currentTarget.value)}
          />
          <button
            class={btnCls}
            onClick={() => {
              if (!rootInput().trim()) return;
              void run(
                () => api.setRoots([...props.snap.roots, rootInput().trim()]),
                "已添加目录",
              );
              setRootInput("");
            }}
          >
            添加
          </button>
        </Row>
      </Section>

      <Section title="分类">
        <For each={props.snap.categories}>
          {(c) => (
            <Row>
              <div class="min-w-0 flex-1">
                <Show
                  when={editing()?.id === c.id}
                  fallback={
                    <div class="text-[13px]" onClick={() => setEditing({ id: c.id, name: c.name })}>
                      {c.name}
                    </div>
                  }
                >
                  <input
                    class={inputCls}
                    value={editing()?.name ?? ""}
                    autofocus
                    onInput={(e) => setEditing({ id: c.id, name: e.currentTarget.value })}
                    onBlur={() => {
                      const ed = editing();
                      if (ed && ed.name.trim() && ed.name !== c.name) {
                        void run(() => api.renameCategory(c.id, ed.name), "已重命名");
                      }
                      setEditing(null);
                    }}
                  />
                </Show>
                <div class="mt-0.5 text-[11px] text-slate-500">
                  {props.snap.entries.filter((e) => e.category === c.id).length} 个视频
                </div>
              </div>
              <Show when={c.id !== "default"}>
                <button
                  class="shrink-0 rounded-lg border border-rose-400/30 px-2.5 py-1.5 text-[11.5px] text-rose-300"
                  onClick={() => void run(() => api.deleteCategory(c.id), "已删除")}
                >
                  删除
                </button>
              </Show>
            </Row>
          )}
        </For>
        <Row>
          <input
            class={inputCls}
            placeholder="新分类名，如「工作」"
            value={newCat()}
            onInput={(e) => setNewCat(e.currentTarget.value)}
          />
          <button
            class={btnCls}
            onClick={() => {
              if (!newCat().trim()) return;
              void run(() => api.createCategory(newCat()), "已创建");
              setNewCat("");
            }}
          >
            新建
          </button>
        </Row>
      </Section>

      <Section title="关于">
        <Row>
          <div class="min-w-0 flex-1">
            <div class="text-[13px]">VidHush 0.1.0</div>
            <div class="mt-1 flex items-center gap-1.5 text-[11.5px] text-slate-500">
              私密后缀
              <span class="rounded bg-emerald-400/10 px-1.5 py-0.5 text-emerald-300">.vhush</span>
            </div>
          </div>
        </Row>
      </Section>
    </div>
  );
}
