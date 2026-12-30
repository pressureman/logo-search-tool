declare module "wasm_vtracer/wasm_vtracer_bg.js" {
  export { TracerConfig, convertImageToSvg } from "wasm_vtracer";
  export function __wbg_set_wasm(instance: WebAssembly.Exports): void;
}
