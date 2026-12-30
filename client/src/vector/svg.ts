export function documentSVG(
  paths: string,
  w: number,
  h: number,
  color: string,
  width: number,
  height: number,
) {
  if (!/^#[\da-f]{6}$/i.test(color) || !paths) throw Error("请先保留可见区域并选择颜色");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${w} ${h}"><g fill="${color}" fill-rule="evenodd">${paths}</g></svg>`;
}
