import type { JSX } from "solid-js";
import { IconBack } from "./icons";

export function SubHeader(props: { title: string; onBack: () => void; action?: JSX.Element }) {
  return (
    <header class="flex shrink-0 items-center gap-2 px-3 pb-3 pt-3">
      <button aria-label="返回" class="grid h-9 w-9 place-items-center text-white/50" onClick={props.onBack}>
        <IconBack size={19} />
      </button>
      <div class="flex-1 text-[16px] font-semibold tracking-tight">{props.title}</div>
      {props.action}
    </header>
  );
}
