export function detectRules(
  pixels: Uint8ClampedArray,
  w: number,
  h: number,
  x0: number,
  y0: number,
) {
  const dark = (x: number, y: number) => {
    const k = (y * w + x) * 4;
    const lum = 0.2126 * pixels[k] + 0.7152 * pixels[k + 1] + 0.0722 * pixels[k + 2];
    return lum < 165;
  };
  const horizontal: number[] = [],
    vertical: number[] = [];
  // Only inspect the outer bands of the text box. The previous implementation
  // scanned through the glyphs themselves, mistook letter strokes for table
  // rules, and then extended those strokes across the entire mask as stripes.
  const edgeY = Math.max(2, Math.floor(h * 0.18)),
    edgeX = Math.max(2, Math.floor(w * 0.12));
  const addClusters = (values: number[], out: number[]) => {
    if (!values.length) return;
    let first = values[0],
      last = first;
    for (let i = 1; i <= values.length; i++) {
      const v = values[i];
      if (v !== undefined && v <= last + 1) {
        last = v;
        continue;
      }
      out.push(Math.round((first + last) / 2));
      first = v;
      last = v;
    }
  };
  const hRows: number[] = [];
  for (let y = 0; y < h; y++) {
    if (y >= edgeY && y < h - edgeY) continue;
    let count = 0;
    for (let x = 0; x < w; x++) if (dark(x, y)) count++;
    if (count >= Math.max(6, w * 0.78)) hRows.push(y0 + y);
  }
  addClusters(hRows, horizontal);
  const vCols: number[] = [];
  for (let x = 0; x < w; x++) {
    if (x >= edgeX && x < w - edgeX) continue;
    let count = 0;
    for (let y = 0; y < h; y++) if (dark(x, y)) count++;
    if (count >= Math.max(6, h * 0.78)) vCols.push(x0 + x);
  }
  addClusters(vCols, vertical);
  return { horizontal, vertical };
}
