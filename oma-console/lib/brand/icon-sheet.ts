/**
 * A preview for SVG files that show nothing when opened. Websites often keep all their icons in one file, each as a
 * `<symbol>` that only a page draws; here the first of them are laid out in rows, so a person sees what the file holds.
 */

/** Parts of an SVG that are only kept for use elsewhere in it. */
const kept = /<(symbol|defs|clipPath|mask|pattern|marker|style)\b(?:[^>]*[^/>])?>[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi;
const shape = /<(?:path|rect|circle|ellipse|line|polyline|polygon|text|image|use|foreignObject)\b/i;
const symbol = /<symbol\b[^>]*?\sid=["']([\w:.-]+)["']/gi;

const columns = 6;
const most = 24;
const size = 24;
const gap = 20;

/** The SVG to show for a file: itself when it draws something, its icons in rows, or nothing when there is nothing to draw. */
export function svgPreview(svg: string): string | undefined {
  const inside = /<svg\b[^>]*>([\s\S]*)<\/svg\s*>/i.exec(svg)?.[1] ?? "";
  if (shape.test(inside.replace(kept, ""))) return svg;
  const icons = [...inside.matchAll(symbol)].map(([, id]) => id).slice(0, most);
  if (!icons.length) return undefined;

  const wide = Math.min(columns, Math.ceil(Math.sqrt(icons.length * 1.5)));
  const span = (count: number) => count * (size + gap) - gap;
  const uses = icons.map((id, index) =>
    `<use href="#${id}" x="${(index % wide) * (size + gap)}" y="${Math.floor(index / wide) * (size + gap)}" width="${size}" height="${size}"/>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" color="#14232e" ${ink(inside)}
    viewBox="0 0 ${span(wide)} ${span(Math.ceil(icons.length / wide))}">${inside}${uses.join("")}</svg>`;
}

/** How the page would colour the icons. A file that names no colours leaves that to the page: open paths are line icons. */
function ink(inside: string) {
  if (/\b(?:fill|stroke)\s*[=:]/i.test(inside)) return "";
  const paths = [...inside.matchAll(/\sd=["']([^"']*)["']/g)].map(([, path]) => path);
  if (paths.filter((path) => /z\s*$/i.test(path)).length * 2 > paths.length) return "";
  // A line is a twelfth of the icon's own grid, as icon sets draw them: 2 on a grid of 24.
  const grid = Number(/\sviewBox=["'][^"']*?([\d.]+)\s*["']/i.exec(inside)?.[1]) || size;
  return `fill="none" stroke="currentColor" stroke-width="${grid / 12}" stroke-linecap="round" stroke-linejoin="round"`;
}
