import type { Config } from "./mono";
export type Settings = Partial<Config> & { format?: string; scale?: number };
export type Source = { file: File; settings?: Settings };
export function openBitmap(file: File, settings?: Settings) {
  window.dispatchEvent(new CustomEvent("logo:bitmap", { detail: { file, settings } }));
}
export async function loadResult(
  sessionId: string,
  id: string,
  revision: string,
  name: string,
  format: string,
  signal?: AbortSignal,
) {
  const r = await fetch("/chat", {
    signal,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Logo-Owner": localStorage.getItem("logobot:owner") || "",
    },
    body: JSON.stringify({
      message: "读取位图原件",
      sessionId,
      action: { type: "raster-source", id, revision },
    }),
  });
  if (!r.ok || !r.headers.get("content-type")?.startsWith("image/"))
    throw Error("无法读取当前原件，请重新选择素材");
  const blob = await r.blob();
  return new File([blob], name + "." + format, { type: blob.type });
}

export async function openResult(session:string,id:string,revision:string,name:string,format:string,settings?:Settings){
 openBitmap(await loadResult(session,id,revision,name,format),settings)
}
