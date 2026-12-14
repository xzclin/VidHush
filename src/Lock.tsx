import { Show, createSignal, onMount } from "solid-js";
import { api, errText, type BioStatus } from "./lib/api";
import { IconLock } from "./icons";

export function LockScreen(props: { say: (m: string) => void; onUnlock: () => void }) {
  const [pwd, setPwd] = createSignal("");
  const [bio, setBio] = createSignal<BioStatus>({ available: false, enabled: false });

  async function tryBio(auto = false) {
    try {
      const key = await api.bioUnlock();
      const ok = await api.unlockWithKey(key);
      if (ok) props.onUnlock();
      else props.say("指纹解锁失败，请用密码");
    } catch (e) {
      if (!auto) props.say(errText(e));
    }
  }

  onMount(async () => {
    try {
      const st = await api.bioStatus();
      setBio(st);
      if (st.enabled && st.available) void tryBio(true);
    } catch {
      /* ignore */
    }
  });

  async function submit() {
    if (!pwd()) return;
    try {
      const ok = await api.unlock(pwd());
      if (ok) {
        setPwd("");
        props.onUnlock();
      } else {
        props.say("密码不对");
      }
    } catch (e) {
      props.say(errText(e));
    }
  }

  return (
    <div class="flex h-full flex-col items-center justify-center px-9">
      <div class="text-white/20">
        <IconLock size={30} stroke={1.2} />
      </div>
      <div class="mt-5 text-[16px] font-medium tracking-tight text-white/85">私密库已锁定</div>
      <div class="mt-1 text-[12.5px] text-white/30">输入密码继续</div>
      <input
        class="mt-7 w-full rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3 text-center text-[15px] tracking-[0.2em] text-white/90 outline-none focus:border-white/25"
        type="password"
        placeholder="密码"
        value={pwd()}
        onInput={(e) => setPwd(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void submit();
        }}
      />
      <button
        class="mt-3 w-full rounded-xl bg-white py-3 text-[14px] font-semibold text-black"
        onClick={() => void submit()}
      >
        解锁
      </button>
      <Show when={bio().enabled && bio().available}>
        <button
          class="mt-2 w-full rounded-xl border border-white/15 py-3 text-[14px] text-white/70"
          onClick={() => void tryBio()}
        >
          用指纹 / 人脸解锁
        </button>
      </Show>
    </div>
  );
}
