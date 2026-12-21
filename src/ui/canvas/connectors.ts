import { connectorStyle, type ConnectorStyleId, type TimelineStore } from '../../core/index.ts';
import { clear, svgEl } from '../dom.ts';

const CORNER_RADIUS = 12;

export interface ConnectorsController {
  refresh(): void;
  schedule(): void;
  destroy(): void;
}

/**
 * 生成一条从 (x1, y1) 到 (x2, y2) 的 SVG 路径。
 * 纵向视图先横后竖，横向视图先竖后横；统一换算到 (a, c) 主/交叉坐标系绘制。
 */
export function buildConnectorPath(
  style: ConnectorStyleId,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  vertical: boolean
): string {
  const f = (n: number): number => Math.round(n * 10) / 10;

  const a1 = vertical ? x1 : y1;
  const c1 = vertical ? y1 : x1;
  const a2 = vertical ? x2 : y2;
  const c2 = vertical ? y2 : x2;
  const p = (a: number, c: number): string => (vertical ? `${f(a)} ${f(c)}` : `${f(c)} ${f(a)}`);

  const mid = (a1 + a2) / 2;
  const across = c2 - c1;

  if (style === 'straight') {
    return `M${p(a1, c1)}L${p(a2, c2)}`;
  }

  if (style === 'curve') {
    return `M${p(a1, c1)}C${p(mid, c1)} ${p(mid, c2)} ${p(a2, c2)}`;
  }

  if (style === 'orthogonal') {
    return `M${p(a1, c1)}L${p(mid, c1)}L${p(mid, c2)}L${p(a2, c2)}`;
  }

  // rounded：直角折线，两个拐角倒圆，最大倒角半径 12
  const r = Math.max(0, Math.min(CORNER_RADIUS, Math.abs(across) / 2, Math.abs(a2 - a1) / 2));
  const s = across >= 0 ? 1 : -1;
  return (
    `M${p(a1, c1)}` +
    `L${p(mid - r, c1)}` +
    `Q${p(mid, c1)} ${p(mid, c1 + s * r)}` +
    `L${p(mid, c2 - s * r)}` +
    `Q${p(mid, c2)} ${p(mid + r, c2)}` +
    `L${p(a2, c2)}`
  );
}

function directCardOf(el: Element | null): HTMLElement | null {
  if (!el) return null;
  for (let i = 0; i < el.children.length; i++) {
    const child = el.children[i];
    if (child instanceof HTMLElement && child.classList.contains('node-card')) {
      return child;
    }
  }
  return null;
}

/**
 * 在 `.axes` 容器内绘制父子节点的 SVG 连接线。
 * 测量父子 `.node-card` 的视口坐标，减去 `.axes` 偏移后除以当前缩放比转为 SVG 用户坐标。
 */
export function createConnectors(
  canvasEl: HTMLElement,
  store: TimelineStore,
  getScale: () => number
): ConnectorsController {
  let svg: SVGSVGElement | null = null;
  let observer: ResizeObserver | null = null;
  let frame = 0;
  let destroyed = false;

  function ensureSvg(host: HTMLElement): SVGSVGElement {
    if (svg && svg.parentNode === host) return svg;
    // 同时挂上 .links 与 .connectors，兼容 app.css 的 .links 样式与新类名查询
    svg = svgEl('svg', { class: 'links connectors', 'aria-hidden': 'true' });
    host.insertBefore(svg, host.firstChild);
    return svg;
  }

  function drawAxis(
    targetSvg: SVGSVGElement,
    frag: DocumentFragment,
    axisEl: Element,
    vertical: boolean,
    style: ConnectorStyleId,
    ox: number,
    oy: number,
    scale: number
  ): void {
    void targetSvg;
    const lists = axisEl.querySelectorAll('.node-children');
    for (let i = 0; i < lists.length; i++) {
      const list = lists[i]!;
      const parentLi = list.parentElement;
      const parentCard = directCardOf(parentLi);
      if (!parentLi || !parentCard) continue;
      const color = parentLi.style.getPropertyValue('--branch').trim() || '#cccccc';
      const pr = parentCard.getBoundingClientRect();
      const x1 = ((vertical ? pr.right : pr.left + pr.width / 2) - ox) / scale;
      const y1 = ((vertical ? pr.top + pr.height / 2 : pr.bottom) - oy) / scale;

      for (let j = 0; j < list.children.length; j++) {
        const li = list.children[j]!;
        if (!li.classList.contains('node')) continue;
        const card = directCardOf(li);
        if (!card) continue;
        const cr = card.getBoundingClientRect();
        const x2 = ((vertical ? cr.left : cr.left + cr.width / 2) - ox) / scale;
        const y2 = ((vertical ? cr.top + cr.height / 2 : cr.top) - oy) / scale;
        frag.appendChild(
          svgEl('path', {
            class: 'link',
            d: buildConnectorPath(style, x1, y1, x2, y2, vertical),
            stroke: color,
            'stroke-width': 2,
            fill: 'none',
          })
        );
      }
    }
  }

  function draw(): void {
    frame = 0;
    if (destroyed) return;
    const host = canvasEl.querySelector<HTMLElement>('.axes');
    if (!host) return;
    const currentSvg = ensureSvg(host);
    clear(currentSvg);

    const vertical =
      canvasEl.dataset.orientation !== 'horizontal' && !host.classList.contains('axes-horizontal');
    const style = connectorStyle(store.viewState.connector);
    const base = host.getBoundingClientRect();
    const rawScale = getScale();
    const scale = rawScale > 0 ? rawScale : 1;

    const frag = document.createDocumentFragment();
    const axes = host.querySelectorAll('.axis');
    for (let i = 0; i < axes.length; i++) {
      drawAxis(currentSvg, frag, axes[i]!, vertical, style, base.left, base.top, scale);
    }
    currentSvg.appendChild(frag);

    currentSvg.setAttribute('width', String(Math.ceil(host.offsetWidth)));
    currentSvg.setAttribute('height', String(Math.ceil(host.offsetHeight)));
  }

  function schedule(): void {
    if (destroyed || frame) return;
    frame = requestAnimationFrame(draw);
  }

  function observe(): void {
    if (observer) observer.disconnect();
    if (destroyed || typeof ResizeObserver === 'undefined') return;
    observer = new ResizeObserver(schedule);
    observer.observe(canvasEl);
    const targets = canvasEl.querySelectorAll('.axes, .node-card');
    for (let i = 0; i < targets.length; i++) {
      observer.observe(targets[i]!);
    }
  }

  function refresh(): void {
    if (destroyed) return;
    observe();
    draw();
  }

  window.addEventListener('resize', schedule);
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready
      .then(() => {
        if (!destroyed) schedule();
      })
      .catch(() => {
        // 忽略字体检测异常
      });
  }
  canvasEl.addEventListener('load', schedule, true);

  function destroy(): void {
    destroyed = true;
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    window.removeEventListener('resize', schedule);
    canvasEl.removeEventListener('load', schedule, true);
  }

  return { refresh, schedule, destroy };
}
