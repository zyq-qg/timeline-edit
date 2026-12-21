import { h } from '../dom.ts';

export const MIN_SCALE = 0.3;
export const MAX_SCALE = 2.5;
export const SCALE_STEP = 0.1;

export interface ZoomController {
  get(): number;
  set(scale: number): number;
  zoomIn(): number;
  zoomOut(): number;
  reset(): number;
  fit(): number;
  syncSizer(): void;
  ensureLayers(): { sizer: HTMLElement; stage: HTMLElement };
  destroy(): void;
  readonly MIN_SCALE: number;
  readonly MAX_SCALE: number;
}

/** 把比例夹到允许区间，并去掉浮点误差（保留 2 位小数） */
function clampScale(value: number): number {
  const next = Math.round(value * 100) / 100;
  return Math.max(MIN_SCALE, Math.min(MAX_SCALE, next));
}

/**
 * 画布缩放与 Alt+滚轮横向滚动控制器。
 *
 * 结构：
 *   .canvas           滚动容器
 *   └ .canvas-sizer   宽高 = 内容尺寸 × scale，撑出正确的滚动范围
 *     └ .canvas-stage transform: scale()，transform-origin: 0 0
 *       └ .axes       视图渲染出来的内容
 */
export function createZoomController(
  canvasEl: HTMLElement,
  panelEl: HTMLElement | null,
  onChange?: (scale: number) => void
): ZoomController {
  let scale = 1;
  let sizer: HTMLElement | null = null;
  let stage: HTMLElement | null = null;

  function ensureLayers(): { sizer: HTMLElement; stage: HTMLElement } {
    if (sizer && stage && sizer.parentNode === canvasEl && stage.parentNode === sizer) {
      return { sizer, stage };
    }
    const existingSizer = canvasEl.querySelector<HTMLElement>(':scope > .canvas-sizer');
    const existingStage = existingSizer?.querySelector<HTMLElement>(':scope > .canvas-stage') ?? null;
    if (existingSizer && existingStage) {
      sizer = existingSizer;
      stage = existingStage;
      stage.style.transformOrigin = '0 0';
      return { sizer, stage };
    }
    sizer = h('div', { class: 'canvas-sizer' });
    stage = h('div', { class: 'canvas-stage', style: { transformOrigin: '0 0' } });
    sizer.appendChild(stage);
    canvasEl.replaceChildren(sizer);
    return { sizer, stage };
  }

  function syncSizer(): void {
    const layers = ensureLayers();
    const content = layers.stage.firstElementChild;
    const host = content instanceof HTMLElement ? content : layers.stage;
    const width = host.offsetWidth;
    const height = host.offsetHeight;

    layers.sizer.style.width = `${Math.ceil(width * scale)}px`;
    layers.sizer.style.height = `${Math.ceil(height * scale)}px`;
    layers.stage.style.transformOrigin = '0 0';
    layers.stage.style.transform = scale === 1 ? '' : `scale(${scale})`;
    canvasEl.dataset.scale = String(scale);
  }

  function set(value: number): number {
    const next = clampScale(value);
    if (next === scale) return scale;
    scale = next;
    syncSizer();
    onChange?.(scale);
    return scale;
  }

  function get(): number {
    return scale;
  }

  function zoomIn(): number {
    return set(scale + SCALE_STEP);
  }

  function zoomOut(): number {
    return set(scale - SCALE_STEP);
  }

  function reset(): number {
    return set(1);
  }

  function fit(): number {
    const layers = ensureLayers();
    const content = layers.stage.firstElementChild;
    if (!(content instanceof HTMLElement)) return set(1);
    const width = content.offsetWidth;
    const height = content.offsetHeight;
    if (!width || !height) return set(1);

    const style = getComputedStyle(canvasEl);
    const padX = (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
    const padY = (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0);
    const availW = canvasEl.clientWidth - padX;
    const availH = canvasEl.clientHeight - padY;
    if (availW <= 0 || availH <= 0) return scale;

    const ratio = Math.min(availW / width, availH / height);
    return set(ratio >= 1 ? 1 : ratio);
  }

  function altWheelToHorizontal(event: WheelEvent): void {
    if (!event.altKey) return;
    const target = event.currentTarget;
    if (!(target instanceof HTMLElement)) return;
    const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    // 只要按着 Alt 就始终拦下默认行为：横向已经滚到头时，浏览器不能回退成纵向滚动
    event.preventDefault();
    if (!delta) return;
    // deltaMode：0 像素、1 行、2 页；后两种换算成像素
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? target.clientWidth : 1;
    target.scrollLeft += delta * unit;
  }

  canvasEl.addEventListener('wheel', altWheelToHorizontal, { passive: false });
  panelEl?.addEventListener('wheel', altWheelToHorizontal, { passive: false });

  // 初始化缩放层与 data-scale 属性
  syncSizer();

  function destroy(): void {
    canvasEl.removeEventListener('wheel', altWheelToHorizontal);
    panelEl?.removeEventListener('wheel', altWheelToHorizontal);
  }

  return {
    get,
    set,
    zoomIn,
    zoomOut,
    reset,
    fit,
    syncSizer,
    ensureLayers,
    destroy,
    MIN_SCALE,
    MAX_SCALE,
  };
}
