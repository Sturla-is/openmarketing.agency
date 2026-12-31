/** Where a link may go. The window shows only OMA's own pages; every other site opens in the person's browser. */
export type Target = 'inside' | 'browser' | 'blank' | 'nowhere';

export function targetOf(url: string, consoleOrigin: string | undefined): Target {
  if (url === 'about:blank') return 'blank';
  let parsed: URL;
  try { parsed = new URL(url); } catch { return 'nowhere'; }
  if (consoleOrigin && parsed.origin === consoleOrigin) return 'inside';
  return ['https:', 'http:', 'mailto:'].includes(parsed.protocol) ? 'browser' : 'nowhere';
}
