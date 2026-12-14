import { createSignal } from "solid-js";
import { api } from "./lib/api";

export function LockScreen(props: { say: (m: string) => void; onUnlock: () => void }) {
  const [pwd, setPwd] = createSignal("");
  const [busy, setBusy] = createSignal(false);

  async function submit() {
    if (!pwd()) return;
    setBusy(true);
    try {
      const ok = await api.unlock(pwd());
      if (ok) {
        setPwd("");
        props.onUnlock();
      } else {
        props.say("密码不对");
      }
    } catch (e) {
      props.say(String(e));
    }
    setBusy(false);
  }

  return (
    <div class="flex h-full flex-col items-center justify-center gap-3 px-8">
      <div class="text-[42px]">🔐</div>
      <div class="text-[18px] font-bold">私密库已锁定</div>
      <div class="text-[12.5px] text-slate-500">输入密码解锁</div>
      <input
        class="mt-2 w-full rounded-xl border border-white/10 bg-[#12151d] px-3 py-3 text-center tracking-[3px] outline-none focus:border-indigo-500"
        type="password"
        placeholder="密码"
        value={pwd()}
        onInput={(e) => setPwd(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void submit();
        }}
      />
      <button
        class="w-full rounded-xl bg-indigo-500 py-3 text-[14px] font-semibold text-white disabled:opacity-40"
        disabled={busy()}
        onClick={() => void submit()}
      >
        解锁
      </button>
    </div>
  );
}
