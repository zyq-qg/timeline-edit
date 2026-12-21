import {
  BRANCH_COLORS,
  CONNECTOR_STYLES,
  DEFAULT_CONNECTOR,
  type ConnectorStyleId,
} from '../constants.ts';

export function branchColor(index: number): string {
  const len = BRANCH_COLORS.length;
  const idx = ((index % len) + len) % len;
  return BRANCH_COLORS[idx] ?? BRANCH_COLORS[0];
}

function mixColor(hex: string, target: number, amount: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex || '');
  if (!m?.[1]) return hex;
  const n = Number.parseInt(m[1], 16);
  const mix = (c: number): number => Math.round(c + (target - c) * amount);
  const parts = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) =>
    `0${mix(c).toString(16)}`.slice(-2)
  );
  return `#${parts.join('')}`;
}

/** 向白色混合（0~1），用于子节点浅色卡片底色 */
export function tint(hex: string, amount: number): string {
  return mixColor(hex, 255, amount);
}

/** 向黑色混合（0~1），用于卡片文字前景色 */
export function shade(hex: string, amount: number): string {
  return mixColor(hex, 0, amount);
}

export function connectorStyle(value: unknown): ConnectorStyleId {
  const found = CONNECTOR_STYLES.find((s) => s.id === value);
  return found ? found.id : DEFAULT_CONNECTOR;
}
