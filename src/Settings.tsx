import { For, Show, createSignal, createEffect, onCleanup, onMount } from "solid-js";
import type { ScanProgress } from "./lib/progress";
import {
  api,
  errText,
  formatSize,
  type BioStatus,
  type PlayerApp,
  type Snapshot,
  type StorageInfo,
} from "./lib/api";
import { IconChevron, IconPlus, IconTrash } from "./icons";
import { clearCoverCache, thumbError } from "./lib/thumbs";

function Group(props: { label?: string; children: any }) {
  return (
    <div class="mt-6">
      <Show when={props.label}>
        <div class="px-5 pb-2 text-[10.5px] tracking-[0.18em] text-white/25">{props.label}</div>
      </Show>
      <div class="border-y border-white/[0.06]">{props.children}</div>
    </div>
  );
}

function Row(props: {
  label: string;
  value?: string;
  hint?: string;
  onClick?: () => void;
  children?: any;
}) {
  return (
    <div
      class="flex min-h-[52px] items-center gap-3 border-b border-white/[0.06] px-5 last:border-0"
      classList={{ "active:bg-white/[0.03]": !!props.onClick }}
      onClick={() => props.onClick?.()}
    >
      <div class="min-w-0 flex-1">
        <div class="text-[14.5px] text-white/85">{props.label}</div>
        <Show when={props.hint}>
          <div class="mt-0.5 text-[11.5px] leading-4 text-white/25">{props.hint}</div>
        </Show>
      </div>
      {props.children}
      <Show when={props.value}>
        <div class="max-w-[52%] truncate text-[13px] text-white/35">{props.value}</div>
      </Show>
      <Show when={props.onClick}>
        <IconChevron size={14} class="text-white/15" />
      </Show>
    </div>
  );
}

function Seg<T extends string>(props: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div class="flex rounded-full bg-white/[0.06] p-0.5">
      <For each={props.options}>
        {(o) => (
          <button
            class="rounded-full px-3 py-1.5 text-[12.5px] transition-colors"
            classList={{
              "bg-white text-black font-medium": props.value === o.value,
              "text-white/40": props.value !== o.value,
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

export function SettingsPage(props: {
  snap: Snapshot;
  say: (m: string) => void;
  onChanged: () => void;
  onScan: () => void;
  scanning: boolean;
  scanMessage: string;
  scanProgress?: ScanProgress;
}) {
  const [pwdOpen, setPwdOpen] = createSignal(false);
  const [pwd, setPwd] = createSignal("");
  const [newCat, setNewCat] = createSignal("");
  const [vaultOpen, setVaultOpen] = createSignal(false);
  const [vaultInput, setVaultInput] = createSignal(props.snap.settings.vaultDir);
  const [storage, setStorage] = createSignal<StorageInfo | null>(null);
  const [clearing, setClearing] = createSignal(false);
  const [players, setPlayers] = createSignal<PlayerApp[]>([]);
  const [playerSheet, setPlayerSheet] = createSignal(false);
  const [bio, setBio] = createSignal<BioStatus>({ available: false, enabled: false });

  onMount(() => {
    void api
      .bioStatus()
      .then(setBio)
      .catch(() => setBio({ available: false, enabled: false }));
    void api
      .listPlayers()
      .then(setPlayers)
      .catch(() => setPlayers([]));
  });

  createEffect(() => {
    // Scan refresh replaces the library snapshot. Refresh its storage figures too.
    void props.snap;
    let current = true;
    onCleanup(() => { current = false; });
    void api.storageInfo().then(s => { if (current) setStorage(s); })
      .catch(() => { if (current) setStorage(null); });
  });

  async function run(fn: () => Promise<unknown>, ok: string) {
    try {
      await fn();
      props.say(ok);
      props.onChanged();
    } catch (e) {
      props.say(errText(e));
    }
  }

  const s = () => props.snap.settings;

  return (
    <div class="pb-16">
      <Group label="加密">
        <Row label="加密方式">
          <Seg
            value={s().mode}
            options={[
              { value: "rename", label: "改后缀" },
              { value: "aes", label: "AES-256" },
            ]}
            onChange={(v) => {
              if (v === "aes" && !s().hasPassword) {
                setPwdOpen(true);
                props.say("先设置密码");
                return;
              }
              void run(() => api.updateSettings({ mode: v }), "已更新");
            }}
          />
        </Row>
        <Row
          label={s().hasPassword ? "修改密码" : "设置密码"}
          hint={s().hasPassword ? "密码只存在你脑子里，忘了就打不开" : "至少 4 位"}
          onClick={() => setPwdOpen(true)}
        />
        <Show when={pwdOpen()}>
          <div class="flex gap-2 px-5 py-3">
            <input
              class="min-w-0 flex-1 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2.5 text-[14px] outline-none focus:border-white/25"
              type="password"
              placeholder="密码"
              value={pwd()}
              onInput={(e) => setPwd(e.currentTarget.value)}
            />
            <button
              class="rounded-xl bg-white px-4 py-2.5 text-[13px] font-semibold text-black"
              onClick={() => {
                if (pwd().length < 4) {
                  props.say("至少 4 位");
                  return;
                }
                void run(() => api.setupPassword(pwd()), "密码已保存");
                setPwd("");
                setPwdOpen(false);
              }}
            >
              保存
            </button>
          </div>
        </Show>
      </Group>

      <Group label="存放">
        <Row
          label="私密文件位置"
          value={s().vaultDir || "原地"}
          hint={s().vaultDir ? undefined : "留在视频原本的目录里，只改后缀名"}
          onClick={() => setVaultOpen(!vaultOpen())}
        />
        <Show when={vaultOpen()}>
          <div class="space-y-2 border-t border-white/[0.06] px-5 py-3">
            <div class="flex gap-2">
              <button
                class="flex-1 rounded-xl border border-white/10 py-2 text-[12.5px]"
                classList={{ "border-white/40 text-white/90": !s().vaultDir, "text-white/40": !!s().vaultDir }}
                onClick={() => void run(() => api.updateSettings({ vaultDir: "" }), "已改为原地")}
              >
                原地保存
              </button>
              <button
                class="flex-1 rounded-xl border border-white/10 py-2 text-[12.5px]"
                classList={{ "border-white/40 text-white/90": !!s().vaultDir, "text-white/40": !s().vaultDir }}
                onClick={() => {
                  if (!vaultInput()) setVaultInput("/storage/emulated/0/VidHush");
                }}
              >
                统一目录
              </button>
            </div>
            <div class="flex gap-2">
              <input
                class="min-w-0 flex-1 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2.5 text-[12.5px] outline-none focus:border-white/25"
                value={vaultInput()}
                placeholder="/storage/emulated/0/VidHush"
                onInput={(e) => setVaultInput(e.currentTarget.value)}
              />
              <button
                class="rounded-xl bg-white px-3.5 py-2.5 text-[12.5px] font-semibold text-black"
                onClick={() =>
                  void run(
                    () => api.updateSettings({ vaultDir: vaultInput().trim() }),
                    "已更新",
                  )
                }
              >
                应用
              </button>
            </div>
            <div class="text-[11px] text-white/25">
              SD 卡路径一般是 /storage/XXXX-XXXX/VidHush
            </div>
          </div>
        </Show>
      </Group>

      <Group label="找回私密文件">
        <section class="px-5 py-4">
          <button type="button" disabled={props.scanning} onClick={props.onScan}
            class="rounded-full border border-white/20 px-4 py-2 text-[13px] text-white/85 disabled:opacity-50">
            {props.scanning ? "正在扫描…" : "扫描全部可访问存储（含 SD 卡）"}
          </button>
          <p class="mt-2 text-[12px] leading-relaxed text-white/50">将手动改为 .vhush 后缀的文件重新加入私密库，不移动文件。没有原始记录时，无法确定原文件名、后缀或目录。</p>
          <Show when={props.snap.platform === "browser"}><p class="mt-1 text-[12px] text-white/50">浏览器演示仅扫描示例文件，不读取设备存储。</p></Show>
          <div role="status" class="mt-1 text-[13px] text-white/75">
            <Show when={props.scanning} fallback={props.scanMessage}>
              <Show when={props.scanProgress} fallback="正在查找可访问的存储卷…">{p =>
                `已开始扫描 ${p().volumes} 个存储卷 · 检查 ${p().files} 个文件 · 发现 ${p().found} 个候选文件`
              }</Show>
            </Show>
          </div>
        </section>
      </Group>

      <Group label="播放">
        <Row label="默认播放器">
          <Seg
            value={s().player}
            options={[
              { value: "builtin", label: "内置" },
              { value: "system", label: "系统" },
            ]}
            onChange={(v) => {
              void run(() => api.updateSettings({ player: v }), "已更新");
              if (v === "system") void api.listPlayers().then(setPlayers).catch(() => {});
            }}
          />
        </Row>
        <Show when={s().player === "system"}>
          <Row
            label="指定播放器"
            value={
              players().find((p) => p.package === s().playerPkg)?.label ?? "每次都让我选"
            }
            onClick={() => setPlayerSheet(!playerSheet())}
          />
          <Show when={playerSheet()}>
            <div class="px-3 py-2">
              <For each={players()}>
                {(p) => (
                  <button
                    class="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left active:bg-white/5"
                    onClick={() => {
                      void run(() => api.updateSettings({ playerPkg: p.package }), "已选择");
                      setPlayerSheet(false);
                    }}
                  >
                    <span class="text-[13.5px] text-white/80">{p.label}</span>
                    <span class="text-[11px] text-white/25">{p.package}</span>
                  </button>
                )}
              </For>
              <Show when={players().length === 0}>
                <div class="px-3 py-2 text-[12px] text-white/30">没找到可用的视频播放器</div>
              </Show>
              <button
                class="mt-1 w-full rounded-xl px-3 py-2.5 text-left text-[13px] text-white/50 active:bg-white/5"
                onClick={() => {
                  void run(() => api.updateSettings({ playerPkg: "" }), "已选择");
                  setPlayerSheet(false);
                }}
              >
                每次弹系统选择
              </button>
            </div>
          </Show>
        </Show>
      </Group>

      <Group label="分类">
        <For each={props.snap.categories}>
          {(c) => (
            <div class="flex items-center gap-3 border-b border-white/[0.06] px-5 py-3 last:border-0">
              <div class="flex-1 text-[14px] text-white/80">{c.name}</div>
              <div class="text-[12px] text-white/25">
                {props.snap.entries.filter((e) => e.category === c.id).length}
              </div>
              <Show when={c.id !== "default"}>
                <button
                  class="p-1.5 text-white/25"
                  onClick={() => void run(() => api.deleteCategory(c.id), "已删除")}
                >
                  <IconTrash size={16} />
                </button>
              </Show>
            </div>
          )}
        </For>
        <div class="flex gap-2 px-5 py-3">
          <input
            class="min-w-0 flex-1 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2.5 text-[12.5px] outline-none focus:border-white/25"
            placeholder="新建分类"
            value={newCat()}
            onInput={(e) => setNewCat(e.currentTarget.value)}
          />
          <button
            class="grid h-10 w-10 place-items-center rounded-xl border border-white/10 text-white/60"
            onClick={() => {
              if (!newCat().trim()) return;
              void run(() => api.createCategory(newCat()), "已创建");
              setNewCat("");
            }}
          >
            <IconPlus size={16} />
          </button>
        </div>
      </Group>

      <Group label="解锁">
        <Row
          label="指纹 / 人脸解锁"
          value={bio().enabled ? "已开启" : "未开启"}
          hint={
            bio().available
              ? "开启后可以不用输密码，直接验证指纹进入"
              : "这台手机没有录入指纹或人脸"
          }
          onClick={() => {
            if (!bio().available) {
              props.say("这台手机不支持生物识别");
              return;
            }
            if (bio().enabled) {
              void run(async () => {
                await api.bioDisable();
                setBio(await api.bioStatus());
              }, "已关闭");
            } else {
              void run(async () => {
                const key = await api.exportKey();
                await api.bioEnable(key);
                setBio(await api.bioStatus());
              }, "已开启");
            }
          }}
        />
      </Group>

      <Group label="存储">
        <Row
          label="私密视频"
          value={`${storage()?.vaultCount ?? props.snap.entries.length} 个 · ${formatSize(
            storage()?.vaultBytes ?? props.snap.entries.reduce((a, b) => a + b.size, 0),
          )}`}
        />
        <Row
          label="播放临时文件"
          hint="播放时临时解密的视频"
          value={formatSize(storage()?.cacheBytes ?? 0)}
        />
        <Row label="封面缓存" hint="加密保存在应用内，下次浏览无需重新截取" value={storage() ? formatSize(storage()!.thumbnailBytes) : "—"} />
        <Row label={clearing() ? "正在清理封面…" : "清理封面缓存"}
          hint="只删除封面，下次浏览时重新生成"
          onClick={() => {
            if (clearing()) return;
            setClearing(true);
            void run(async () => {
              await clearCoverCache();
              setStorage(await api.storageInfo());
            }, "封面缓存已清理").finally(() => setClearing(false));
          }}
        />
        <Show when={thumbError()}>
          <Row label="封面诊断" hint={thumbError()} />
        </Show>
        <Row
          label="清理播放临时文件"
          hint="不影响已隐藏的视频"
          onClick={() =>
            void run(async () => {
              await api.clearCache();
              setStorage(await api.storageInfo());
            }, "播放临时文件已清理")
          }
        />
      </Group>

      <div class="px-5 pt-8 text-center text-[11px] leading-5 text-white/20">
        VidHush 1.0.0
        <br />
        后缀 .vhush · 文件仍在你自己手机里
      </div>
    </div>
  );
}
