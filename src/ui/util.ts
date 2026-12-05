export const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function fmtDur(s: number): string {
  const m = Math.round(s / 60);
  const h = Math.floor(m / 60);
  const r = m % 60;
  return h ? `${h} h${r ? ` ${r} min` : ''}` : `${r} min`;
}
export const fmtMi = (m: number) => `${Math.round(m / 1609.344).toLocaleString('en-US')} mi`;
export const short = (name: string) => name.split(',')[0];

export const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T;

export const CLASS_LABEL: Record<string, string> = {
  interstate: 'Interstate & freeways',
  us: 'US highways',
  state: 'State routes',
  historic: 'Historic routes',
  local: 'Backroads & local',
};
export const CLASS_ORDER = ['interstate', 'us', 'state', 'historic', 'local'] as const;

/** Stacked bar of time by road class. */
export function mixBar(t: Record<string, number>): string {
  const total = CLASS_ORDER.reduce((a, k) => a + (t[k] ?? 0), 0) || 1;
  const segs = CLASS_ORDER.filter((k) => (t[k] ?? 0) / total > 0.005)
    .map((k) => `<i class="c-${k}" style="width:${(((t[k] ?? 0) / total) * 100).toFixed(1)}%" title="${CLASS_LABEL[k]}: ${Math.round(((t[k] ?? 0) / total) * 100)}%"></i>`)
    .join('');
  const legend = CLASS_ORDER.filter((k) => (t[k] ?? 0) / total >= 0.02)
    .map((k) => `<span><b class="dot c-${k}"></b>${CLASS_LABEL[k]} ${Math.round(((t[k] ?? 0) / total) * 100)}%</span>`)
    .join('');
  return `<div class="mix" role="img" aria-label="Road mix">${segs}</div><div class="mixkey">${legend}</div>`;
}
