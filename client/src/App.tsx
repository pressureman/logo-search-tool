import {TooltipProvider} from "@/components/ui/tooltip";
import { VectorHost } from "./vector/Studio";
import {loadResult} from "./vector/open";
import {processBitmap,type BitmapCard} from "./vector/chat"
import {attachments,clearFiles,saveFile} from "./vector/files"
import type { Process, Step } from "@/components/processing";
import { useEffect, useState, type FC } from "react";
import {
  AssistantRuntimeProvider,
  useLocalRuntime,
  useRemoteThreadListRuntime,
  type ChatModelAdapter,
  type ChatModelRunResult,
  type SuggestionAdapter,
} from "@assistant-ui/react";
import { createLocalStorageAdapter } from "@assistant-ui/core/react";
import { MenuIcon } from "lucide-react";
import type { Results } from "@/components/logo-results";
import { Thread } from "@/components/assistant-ui/thread";
import { ThreadList } from "@/components/assistant-ui/thread-list";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";

// ── 本地持久化（localStorage） ────────────────────────────────────────────────
// 每个 thread = 一个 session。线程列表元数据、各线程消息均由
// createLocalStorageAdapter 写入 localStorage；删除线程会一并清掉其消息。

const STORAGE_PREFIX = "logobot:";

function chatHeaders() {
  const key = STORAGE_PREFIX + "owner";
  let owner = localStorage.getItem(key);
  if (!owner) {
    owner = crypto.randomUUID();
    localStorage.setItem(key, owner);
  }
  return { "Content-Type": "application/json", "X-Logo-Owner": owner };
}

const browserStorage = {
  async getItem(key: string) {
    return localStorage.getItem(key);
  },
  async setItem(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "QuotaExceededError")) throw e;
      // Keep the current download available even when browser history storage is full.
      window.dispatchEvent(new Event("logoman:quota"));
    }
  },
  async removeItem(key: string) {
    if (key.startsWith(STORAGE_PREFIX + "messages:")) {
      const saved=localStorage.getItem(key)||"{}";
      const repo = JSON.parse(saved);
      const sessionId = repo.messages?.find(
        (m: { message: { role: string } }) => m.message.role === "user",
      )?.message.id;
      if (sessionId) {
        const response = await fetch("/chat", {
          method: "DELETE",
          headers: chatHeaders(),
          body: JSON.stringify({ sessionId }),
        });
        if (!response.ok) throw new Error("删除对话失败，请重试");
      }
      await clearFiles(saved);
    }
    localStorage.removeItem(key);
  },
};

// 线程标题取第一条用户消息文本
const titleGenerator = {
  async generateTitle(messages: readonly { role: string; content: readonly unknown[] }[]) {
    const firstUser = messages.find((m) => m.role === "user");
    const text = (firstUser?.content as { type: string; text?: string }[] | undefined)?.find(
      (c) => c.type === "text",
    )?.text;
    return text?.trim().slice(0, 40) || "新对话";
  },
};

// ── API 类型 ──────────────────────────────────────────────────────────────────

type ApiItem =
  | { type: "results"; data: Results }
  | { type: "options"; data: { revision: string; labels: string[] } }
  | { type: "text"; data: string }
  | { type: "image"; data: string; mimeType?: string; ext?: string; name?: string }
  | { type: "file"; data: string; ext?: string; name?: string; mimeType?: string };

// ── ChatModelAdapter ──────────────────────────────────────────────────────────

// A single row is the only layout where “left” and “right” unambiguously select an item.
function visibleRow() {
  const panel = Array.from(document.querySelectorAll<HTMLElement>("[data-logo-revision]")).at(-1);
  if (!panel) return;
  const cards = Array.from(panel.querySelectorAll<HTMLElement>("[data-logo-id]"));
  if (cards.length < 2 || cards.some((c) => !c.offsetWidth || c.offsetTop !== cards[0].offsetTop))
    return;
  return {
    revision: panel.dataset.logoRevision,
    ids: cards.sort((a, b) => a.offsetLeft - b.offsetLeft).map((c) => c.dataset.logoId),
  };
}

const logoBotAdapter: ChatModelAdapter = {
  async *run({ messages, abortSignal }) {
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const userText = lastUser?.content.find((c) => c.type === "text")?.text ?? "";

    // use first user message id as stable per-thread session key
    const firstUser = messages.find((m) => m.role === "user");
    const sessionId = firstUser?.id ?? crypto.randomUUID();

    const attachment=lastUser?.attachments?.[0]
    const prev=[...messages].reverse().find(m=>m.role==='assistant')
    const prior=prev?.content.find(p=>p.type==='data'&&p.name==='bitmap')
    const priorCard=prior?.type==='data'?prior.data as BitmapCard:undefined
    const input=attachment?{source:attachment.id,name:attachment.name,sharePreview:(attachment as {sharePreview?:boolean}).sharePreview}:priorCard
    if(input&&!lastUser?.metadata?.custom?.action){
     yield {content:[{type:'text' as const,text:'正在分析图片和处理要求…'}]}
     const result=await processBitmap(input,userText,abortSignal,!!attachment)
     if(result){yield result;return}
    }
    let resp: Response;
    try {
      resp = await fetch("/chat", {
        method: "POST",
        headers: { ...chatHeaders(), Accept: "application/x-ndjson" },
        body: JSON.stringify({
          message: userText,
          sessionId,
          requestId: lastUser?.id,
          view: visibleRow(),
          action: lastUser?.metadata?.custom?.action,
        }),
        signal: abortSignal,
      });
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      throw new Error(`网络连接失败，请检查网络后重试\n\n错误详情：${raw}`, { cause: e });
    }

    if (!resp.ok) {
      let friendly = "服务器开小差了，请稍后重试";
      let detail = `HTTP ${resp.status}`;
      try {
        const body = await resp.json();
        if (body?.error) friendly = body.error;
        if (body?.detail) detail += ` ${body.detail}`;
      } catch {
        // 响应体非 JSON，保留 HTTP 状态码即可
      }
      throw new Error(`${friendly}\n\n错误详情：${detail}`);
    }

    let items: ApiItem[] | undefined;
    let process: Process | undefined;
    try {
      if (resp.headers.get("content-type")?.includes("application/x-ndjson") && resp.body) {
        const reader = resp.body.pipeThrough(new TextDecoderStream()).getReader();
        const steps = new Map<number, Step>();
        let pending = "";
        while (!items) {
          const { value, done } = await reader.read();
          if (done) throw new Error("处理过程意外中断");
          pending += value;
          const lines = pending.split("\n");
          pending = lines.pop()!;
          for (const line of lines) {
            if (!line) continue;
            const event = JSON.parse(line);
            if (event.type === "result") {
              items = event.items;
              process = event.process;
              break;
            }
            if (event.type === "progress") {
              steps.set(event.step.id, event.step);
              process = { ms: event.ms, steps: [...steps.values()], live: true };
            }
          }
          if (!items && process && lines.length)
            yield { content: [{ type: "data", name: "process", data: process }] };
        }
      } else items = (await resp.json()) as ApiItem[];
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      throw new Error(`返回内容解析失败，请稍后重试\n\n错误详情：${raw}`, { cause: e });
    }
    type Part = NonNullable<ChatModelRunResult["content"]>[number];
    const result = items.find((i) => i.type === "results");
    if (result?.data.vectorRequest) {
      const { id, settings } = result.data.vectorRequest;
      const c = result.data.items.find((c) => c.id === id);
      if (c?.raster)
        try {
          const file=await loadResult(sessionId,id,result.data.revision,c.name,c.raster,abortSignal)
          const out=await processBitmap({source:await saveFile(file),name:file.name,settings},userText,abortSignal,true,true)
          if(out){yield out;return}
        } catch {
          items.push({ type: "text", data: "未能读取原始位图，请重试。" });
        }
    }
    const image = items.find((i) => i.type === "image");
    const parts: Part[] = items.flatMap((item): Part[] => {
      if (item.type === "text") return [{ type: "text" as const, text: item.data }];
      if (item.type === "options")
        return [{ type: "data" as const, name: "options", data: item.data }];
      if (item.type === "results") {
        const download = image && {
          name: image.name,
          href: "data:" + image.mimeType + ";base64," + image.data,
        };
        return [
          { type: "data" as const, name: "logos", data: { ...item.data, sessionId, download } },
        ];
      }
      if (item.type === "image") {
        if (result) return [];
        const mime = item.ext === "svg" ? "image/svg+xml" : `image/${item.ext ?? "png"}`;
        return [
          {
            type: "image" as const,
            image: `data:${mime};base64,${item.data}`,
            filename: item.name,
          },
        ];
      }
      if (item.type === "file") {
        const mime = item.mimeType ?? "application/octet-stream";
        return [
          {
            type: "file" as const,
            data: `data:${mime};base64,${item.data}`,
            mimeType: mime,
            filename: item.name ?? "download",
          },
        ];
      }
      return [];
    });
    if (process) parts.unshift({ type: "data", name: "process", data: process });
    yield { content: parts.length ? parts : [{ type: "text", text: "（没有内容）" }] };
  },
};

// ── 固定建议词 ────────────────────────────────────────────────────────────────

const suggestionAdapter: SuggestionAdapter = {
  async generate() {
    return [
      { prompt: "给我 3Chat logo，PNG 格式" },
      { prompt: "微信 logo，蓝色，512px" },
      { prompt: "Apple logo，黑色，SVG" },
      { prompt: "GitHub logo，白色背景" },
    ];
  },
};

// ── 自定义欢迎区域 ─────────────────────────────────────────────────────────────

const LogoBotWelcome: FC = () => (
  <div className="mb-6 flex flex-col items-center px-4 text-center">
    <img
      src="/favicon.svg"
      alt="Logoman"
      className="mb-3 h-12 w-12 shrink-0 max-w-none object-contain"
    />
    <h1 className="fade-in slide-in-from-bottom-1 animate-in fill-mode-both text-2xl font-semibold duration-200">
      Logoman
    </h1>
    <p className="text-muted-foreground mt-2 text-sm">输入品牌、样式和格式，或指定网站查找 Logo</p>
  </div>
);

// ── Runtime Provider ──────────────────────────────────────────────────────────

function LogoBotRuntimeProvider({ children }: { children: React.ReactNode }) {
  const runtime = useRemoteThreadListRuntime({
    // 每个线程一个本地 runtime；history 由下方 adapter 的 Provider 按线程注入
    runtimeHook: function useLogoRuntime() {
      return useLocalRuntime(logoBotAdapter, {
        adapters: { suggestion: suggestionAdapter,attachments },
      });
    },
    adapter: createLocalStorageAdapter({
      storage: browserStorage,
      prefix: STORAGE_PREFIX,
      titleGenerator,
    }),
  });

  return <AssistantRuntimeProvider runtime={runtime}><TooltipProvider>{children}</TooltipProvider></AssistantRuntimeProvider>;
}

// ── 侧边栏内容（桌面侧栏 / 移动抽屉共用） ──────────────────────────────────────

// onNavigate：点击「新对话」或某个线程后回调（移动端用来收起抽屉）
const SidebarNav: FC<{ onNavigate?: () => void }> = ({ onNavigate }) => (
  <div
    className="flex min-h-0 flex-1 flex-col"
    onClickCapture={(e) => {
      // 捕获阶段处理，避免 assistant-ui 在线程入口 stopPropagation 后收不到事件。
      // 只有点到「新建对话」或线程入口才收起抽屉，重命名/删除等操作保持打开。
      if (!onNavigate) return;
      const el = e.target as HTMLElement;
      if (el.closest(".aui-thread-list-new, .aui-thread-list-item-trigger")) {
        onNavigate();
      }
    }}
  >
    <div className="mb-3 flex items-center gap-2 px-2.5">
      <img src="/favicon.svg" alt="Logoman" className="size-6 object-contain" />
      <span className="text-sm font-semibold">Logoman</span>
    </div>
    <ThreadList />
  </div>
);

// ── 移动端顶栏 + 抽屉 ──────────────────────────────────────────────────────────

const MobileTopBar: FC = () => {
  const [open, setOpen] = useState(false);
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-sidebar-border px-2 md:hidden">
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>
          <Button variant="ghost" size="icon" className="size-9" aria-label="打开菜单">
            <MenuIcon className="size-5" />
          </Button>
        </SheetTrigger>
        <SheetContent side="left" className="px-2 py-3">
          <SheetTitle className="sr-only">导航</SheetTitle>
          <SidebarNav onNavigate={() => setOpen(false)} />
        </SheetContent>
      </Sheet>
      <div className="flex items-center gap-2">
        <img src="/favicon.svg" alt="Logoman" className="size-6 object-contain" />
        <span className="text-sm font-semibold">Logoman</span>
      </div>
    </header>
  );
};

// ── App ───────────────────────────────────────────────────────────────────────

export default function App() {
  const [storageFull, setStorageFull] = useState(false);
  useEffect(() => {
    const warn = () => setStorageFull(true);
    window.addEventListener("logoman:quota", warn);
    return () => window.removeEventListener("logoman:quota", warn);
  }, []);
  return (
    <LogoBotRuntimeProvider>
      <VectorHost />
      {/* 两栏布局：左侧边栏 + 右侧对话区 */}
      <div className="bg-background flex h-dvh overflow-hidden">
        {/* 桌面侧边栏（移动端隐藏） */}
        <aside className="bg-sidebar text-sidebar-foreground hidden w-56 shrink-0 flex-col border-r border-sidebar-border px-2 py-3 md:flex">
          <SidebarNav />
        </aside>

        {/* 主内容区 */}
        <main className="flex flex-1 flex-col overflow-hidden">
          <MobileTopBar />
          {storageFull && (
            <p role="status" className="bg-amber-50 p-2 text-center text-sm text-amber-900">
              本地历史记录空间已满，请先下载文件，刷新后新消息可能丢失。
            </p>
          )}
          <Thread components={{ Welcome: LogoBotWelcome }} />
        </main>
      </div>
    </LogoBotRuntimeProvider>
  );
}
