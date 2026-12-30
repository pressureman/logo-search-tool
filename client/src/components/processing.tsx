import { useEffect, useState } from "react";
import { useAuiState } from "@assistant-ui/react";
import { Check, ChevronRight, CircleAlert, CircleHelp, LoaderCircle, Minus, X } from "lucide-react";

export type Step = {
  id: number;
  parent?: number;
  kind: string;
  title: string;
  detail: string;
  status: "running" | "done" | "empty" | "partial" | "waiting" | "failed";
};
export type Process = { steps: Step[]; ms: number; live?: boolean };

function duration(ms: number) {
  if (ms < 1000) return "不到 1 秒";
  const seconds = Math.round(ms / 1000);
  return [seconds >= 60 && Math.floor(seconds / 60) + " 分", seconds % 60 && (seconds % 60) + " 秒"]
    .filter(Boolean)
    .join(" ");
}

const symbols = {
  running: LoaderCircle,
  done: Check,
  empty: Minus,
  partial: CircleAlert,
  waiting: CircleHelp,
  failed: X,
};

export function Processing({ process }: { process: Process }) {
  const running = useAuiState((s) => s.message.status?.type === "running");
  const [openedPhase, setOpenedPhase] = useState<boolean | null>(null);
  const [elapsed, setElapsed] = useState(process.ms);
  const live = !!process.live && running;
  const open = openedPhase === live;
  useEffect(() => {
    if (!live) return;
    const start = performance.now() - process.ms;
    const timer = setInterval(() => setElapsed(performance.now() - start), 250);
    return () => clearInterval(timer);
  }, [live, process.ms]);
  const active = process.steps.filter((s) => s.status === "running").at(-1);
  const rows = process.steps.filter(
    (s) =>
      !s.parent ||
      s.status !== "done" ||
      !process.steps.some(
        (parent) =>
          parent.id === s.parent && parent.kind === "process" && parent.status !== "running",
      ),
  );
  const label = live
    ? active
      ? "正在" + active.title
      : "正在整理回复"
    : process.live
      ? "处理已中断"
      : "处理过程";
  return (
    <div className="my-2 text-[13px] leading-5 text-muted-foreground">
      <button
        className="group inline-flex items-center gap-1.5 rounded py-1 hover:text-foreground focus-visible:outline-2"
        aria-expanded={open}
        onClick={() => setOpenedPhase(open ? null : live)}
      >
        {live && <LoaderCircle className="motion-safe:animate-spin" size={14} />}
        <span>{label}</span>
        <span aria-hidden="true">·</span>
        <span className="tabular-nums">
          {live
            ? Math.floor(Math.max(elapsed, process.ms) / 1000) + " 秒"
            : "用时 " + duration(process.ms)}
        </span>
        <ChevronRight size={14} className={"transition-transform " + (open ? "rotate-90" : "")} />
      </button>
      {open && (
        <ol className="my-2 ml-2 space-y-3 border-l pl-5">
          {rows.map((s) => {
            const status = !live && s.status === "running" ? "failed" : s.status;
            const Icon = symbols[status];
            return (
              <li key={s.id} className="relative">
                <span
                  className={
                    "absolute -left-[29px] top-0.5 bg-background p-px " +
                    (status === "failed"
                      ? "text-destructive"
                      : status === "partial"
                        ? "text-amber-600"
                        : "")
                  }
                >
                  <Icon
                    size={14}
                    className={status === "running" ? "motion-safe:animate-spin" : ""}
                  />
                </span>
                <div className={s.parent ? "ml-2" : ""}>
                  <div className="font-medium text-foreground/85">{s.title}</div>
                  {s.detail && <div className="break-words">{s.detail}</div>}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
