import type { Shield } from '../routing/classify';
import { esc } from './util';

/** Small SVG highway shields in the style of US road signs. */
export function shieldSvg(s: Shield): string {
  const n = esc(s.num);
  const fs = s.num.length >= 3 ? 8.5 : 10.5;
  if (s.kind === 'interstate')
    return `<svg class="shield" viewBox="0 0 26 26" aria-label="Interstate ${n}"><path d="M2 3h22c0 9-2 17-11 21C4 20 2 12 2 3z" fill="#1d4f91" stroke="#fff" stroke-width="1.2"/><path d="M2.2 3h21.6c0 2-.1 3.2-.3 4.6H2.5C2.3 6.2 2.2 5 2.2 3z" fill="#c8102e"/><text x="13" y="17.5" font-size="${fs}" text-anchor="middle" fill="#fff" font-weight="800">${n}</text></svg>`;
  if (s.kind === 'us')
    return `<svg class="shield" viewBox="0 0 26 26" aria-label="US ${n}"><path d="M3 2h20c1 3 0 5 1 8 1 6-4 12-11 14C6 22 1 16 2 10c1-3 0-5 1-8z" fill="#fff" stroke="#111" stroke-width="1.6"/><text x="13" y="16.5" font-size="${fs}" text-anchor="middle" fill="#111" font-weight="800">${n}</text></svg>`;
  if (s.kind === 'historic')
    return `<svg class="shield" viewBox="0 0 26 26" aria-label="Historic route ${n}"><rect x="1" y="2" width="24" height="22" rx="3" fill="#6b3f1d"/><text x="13" y="9" font-size="5.5" text-anchor="middle" fill="#f3e3c3" font-weight="700">HIST</text><text x="13" y="20" font-size="${fs}" text-anchor="middle" fill="#fff" font-weight="800">${n}</text></svg>`;
  return `<svg class="shield" viewBox="0 0 26 26" aria-label="State route ${n}"><ellipse cx="13" cy="13" rx="11.5" ry="10" fill="#fff" stroke="#111" stroke-width="1.5"/>${s.state ? `<text x="13" y="8.6" font-size="4.6" text-anchor="middle" fill="#111" font-weight="700">${esc(s.state)}</text>` : ''}<text x="13" y="${s.state ? 17.5 : 16.5}" font-size="${fs}" text-anchor="middle" fill="#111" font-weight="800">${n}</text></svg>`;
}

export const shieldRow = (list: Shield[]) => (list.length ? `<span class="shields">${list.map(shieldSvg).join('')}</span>` : '');

/** Brown sign for a curated historic route. */
export const routeSign = (label: string) =>
  `<span class="hsign" aria-hidden="true">${esc(label)}</span>`;
