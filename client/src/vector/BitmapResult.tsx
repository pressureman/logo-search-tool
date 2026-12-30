import { useEffect, useState } from "react";
import { ArrowDownToLine, SlidersHorizontal } from "lucide-react";
import { readFile } from "./files";
import { viewedVariants, type BitmapCard, type Variant } from "./chat";
import { openBitmap } from "./open";

export function BitmapResult({ card }: { card: BitmapCard }) {
  const [other, select] = useState(
    () =>
      !!card.output &&
      !!card.alternate &&
      viewedVariants.get(card.output)?.mode === card.alternate.settings.mode,
  );
  const variant = other && card.alternate ? card.alternate : card;
  return (
    <div className="my-3 rounded-xl border p-3 text-sm" aria-label="图片处理结果">
      {card.alternate && (
        <div className="mb-3 flex gap-2" role="group" aria-label="单色方案">
          {[card, card.alternate].map((v, i) => (
            <button
              key={i}
              type="button"
              aria-pressed={variant === v}
              className="cursor-pointer rounded-lg border px-3 py-2 text-xs aria-pressed:bg-foreground aria-pressed:text-background"
              onClick={() => {
                select(i === 1);
                if (card.output) viewedVariants.set(card.output, v.settings);
              }}
            >
              {v.settings.mode === "subject" ? "只取标记" : "保留底板"}
              {i === 0 ? " · 推荐" : ""}
            </button>
          ))}
        </div>
      )}
      <VariantPreview
        key={variant.output}
        card={{ ...variant, source: card.source, name: card.name }}
      />
    </div>
  );
}
function VariantPreview({ card }: { card: Variant & { name: string; source: string } }) {
  const [url, set] = useState(""),
    [error, fail] = useState(""),
    [loading, setLoading] = useState(!!card.output);
  useEffect(() => {
    if (!card.output) return;
    let active = true,
      link = "";
    readFile(card.output)
      .then((blob) => {
        if (active) {
          link = URL.createObjectURL(blob);
          set(link);
        }
      })
      .catch(() => {
        if (active) {
          setLoading(false);
          fail("本地文件已清除，请重新发送原图。");
        }
      });
    return () => {
      active = false;
      if (link) URL.revokeObjectURL(link);
    };
  }, [card.output]);
  return (
    <>
      {card.output && (
        <div
          className="vx-pane rounded-lg"
          style={{ height: 210 }}
          data-board={card.settings.color?.toLowerCase() === "#ffffff" ? "深色" : "透明"}
        >
          {loading && !error && (
            <span className="text-muted-foreground text-xs" role="status">
              正在加载预览…
            </span>
          )}
          {url && (
            <img
              alt="单色描摹结果"
              className="absolute h-full w-full object-contain p-4"
              src={url}
              onLoad={() => setLoading(false)}
              onError={() => {
                setLoading(false);
                fail("预览加载失败，请下载文件或重新处理。");
              }}
            />
          )}
        </div>
      )}
      <div className="my-2 break-all font-medium">{card.name}</div>
      <p className="text-muted-foreground text-xs">{card.info}</p>
      {(error || card.warning) && (
        <p className="mt-2 text-xs text-amber-700">{error || card.warning}</p>
      )}
      <div className="mt-3 flex gap-2">
        {url && (
          <a
            href={url}
            download={card.name.replace(/\.[^.]+$/, "") + "-描摹." + card.settings.format}
            className="bg-foreground text-background inline-flex items-center gap-1 rounded-lg px-3 py-2 text-xs"
          >
            <ArrowDownToLine size={14} />
            下载 {card.settings.format?.toUpperCase()}
          </a>
        )}
        <button
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border px-3 py-2 text-xs"
          onClick={() =>
            readFile(card.source)
              .then((file) => openBitmap(file as File, card.settings))
              .catch((e) => fail(e.message))
          }
        >
          <SlidersHorizontal size={14} />
          手动调整
        </button>
      </div>
    </>
  );
}
