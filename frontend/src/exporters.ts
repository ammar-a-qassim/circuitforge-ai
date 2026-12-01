// Export helpers: save a blob, and turn the live schematic <svg> into a standalone SVG / PNG.

export function saveBlob(blob: Blob, filename: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export const safeName = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, "_") || "circuit";

/** Standalone SVG of the schematic: same-origin CSS inlined, light theme, cropped to the drawing, grid removed. */
export function schematicSvg(): { svg: string; w: number; h: number } | null {
  const live = document.querySelector<SVGSVGElement>("svg.canvas");
  if (!live) return null;
  const clone = live.cloneNode(true) as SVGSVGElement;
  // crop to what is drawn (parts + wires), with a margin
  const drawn = Array.from(live.querySelectorAll<SVGGraphicsElement>(".part, line.wire, .junction")).map((e) => e.getBBox());
  if (!drawn.length) return null;
  const bx0 = Math.min(...drawn.map((b) => b.x)), by0 = Math.min(...drawn.map((b) => b.y));
  const bx1 = Math.max(...drawn.map((b) => b.x + b.width)), by1 = Math.max(...drawn.map((b) => b.y + b.height));
  const m = 30;
  const x = Math.floor(bx0 - m), y = Math.floor(by0 - m), w = Math.ceil(bx1 - bx0 + 2 * m), h = Math.ceil(by1 - by0 + 2 * m);
  clone.setAttribute("viewBox", `${x} ${y} ${w} ${h}`);
  clone.setAttribute("width", String(w)); clone.setAttribute("height", String(h));
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("data-theme", "light");
  clone.querySelectorAll(".grid-bg, .cursor, .wire.preview").forEach((e) => e.remove());
  let css = "";
  for (const sheet of Array.from(document.styleSheets)) {
    try { for (const r of Array.from(sheet.cssRules)) css += r.cssText + "\n"; } catch { /* cross-origin (fonts) */ }
  }
  const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
  style.textContent = css;
  clone.insertBefore(style, clone.firstChild);
  const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  Object.entries({ x, y, width: w, height: h, fill: "#ffffff" }).forEach(([k, v]) => bg.setAttribute(k, String(v)));
  clone.insertBefore(bg, style.nextSibling);
  return { svg: new XMLSerializer().serializeToString(clone), w, h };
}

export async function svgToPng(svg: string, w: number, h: number, scale = 2): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    await new Promise((ok, fail) => { img.onload = ok; img.onerror = () => fail(new Error("could not render the SVG")); img.src = url; });
    const c = document.createElement("canvas");
    c.width = w * scale; c.height = h * scale;
    const g = c.getContext("2d")!;
    g.scale(scale, scale); g.drawImage(img, 0, 0, w, h);
    return await new Promise((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error("PNG encoding failed"))), "image/png"));
  } finally { URL.revokeObjectURL(url); }
}
