const SVG_NS = 'http://www.w3.org/2000/svg';

export type DomChild =
  | Node
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly DomChild[];

export interface DomAttrs {
  class?: string | null;
  className?: string | null;
  id?: string | null;
  title?: string | null;
  type?: string | null;
  value?: string | null;
  placeholder?: string | null;
  disabled?: boolean | null;
  checked?: boolean | null;
  selected?: boolean | null;
  hidden?: boolean | null;
  draggable?: boolean | 'true' | 'false' | null;
  tabIndex?: number | null;
  tabindex?: number | string | null;
  role?: string | null;
  for?: string | null;
  htmlFor?: string | null;
  href?: string | null;
  src?: string | null;
  alt?: string | null;
  name?: string | null;
  rows?: number | null;
  cols?: number | null;
  min?: number | string | null;
  max?: number | string | null;
  step?: number | string | null;
  accept?: string | null;
  multiple?: boolean | null;
  target?: string | null;
  rel?: string | null;
  download?: string | null;
  controls?: boolean | null;
  preload?: string | null;
  readOnly?: boolean | null;
  readonly?: boolean | null;
  dataset?: Record<string, string | undefined> | null;
  style?: Record<string, string | undefined> | null;
  [key: `aria-${string}`]: string | number | boolean | null | undefined;
  [key: `data-${string}`]: string | number | boolean | null | undefined;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: `on${string}`]: ((ev: any) => void) | null | undefined;
  [key: string]:
    | string
    | number
    | boolean
    | null
    | undefined
    | Record<string, string | undefined>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    | ((ev: any) => void);
}

function applyDataset(el: HTMLElement, dataset: Record<string, string | undefined>): void {
  for (const [k, v] of Object.entries(dataset)) {
    if (v === undefined) {
      delete el.dataset[k];
    } else {
      el.dataset[k] = v;
    }
  }
}

function applyStyle(el: HTMLElement, style: Record<string, string | undefined>): void {
  for (const [k, v] of Object.entries(style)) {
    if (v === undefined) {
      if (k.startsWith('--') || k.includes('-')) {
        el.style.removeProperty(k);
      } else {
        (el.style as unknown as Record<string, string>)[k] = '';
      }
      continue;
    }
    if (k.startsWith('--') || k.includes('-')) {
      el.style.setProperty(k, v);
    } else {
      (el.style as unknown as Record<string, string>)[k] = v;
    }
  }
}

function applyAttrs(el: HTMLElement, attrs: DomAttrs): void {
  for (const [key, val] of Object.entries(attrs)) {
    if (key === 'class' || key === 'className') {
      if (val != null) el.className = String(val);
      continue;
    }
    if (key === 'dataset') {
      if (val && typeof val === 'object') {
        applyDataset(el, val as Record<string, string | undefined>);
      }
      continue;
    }
    if (key === 'style') {
      if (val && typeof val === 'object') {
        applyStyle(el, val as Record<string, string | undefined>);
      }
      continue;
    }
    if (key.startsWith('on') && typeof val === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), val as EventListener);
      continue;
    }
    if (key === 'draggable') {
      if (val === true || val === 'true') {
        el.setAttribute('draggable', 'true');
      } else if (val === false || val === 'false') {
        // 显式写入 draggable="false"，避免部分元素沿用默认可拖拽行为
        el.setAttribute('draggable', 'false');
      } else if (val == null) {
        el.removeAttribute('draggable');
      }
      continue;
    }
    if (key === 'value') {
      if (val != null) {
        (el as HTMLInputElement).value = String(val);
      }
      continue;
    }
    if (key === 'tabIndex' || key === 'tabindex') {
      if (val != null) {
        el.tabIndex = Number(val);
      } else {
        el.removeAttribute('tabindex');
      }
      continue;
    }
    if (key === 'htmlFor' || key === 'for') {
      if (val != null) el.setAttribute('for', String(val));
      else el.removeAttribute('for');
      continue;
    }
    if (key === 'disabled') {
      if ('disabled' in el) {
        (el as HTMLButtonElement).disabled = Boolean(val);
      } else if (val) {
        el.setAttribute('disabled', '');
      } else {
        el.removeAttribute('disabled');
      }
      continue;
    }
    if (key === 'checked') {
      (el as HTMLInputElement).checked = Boolean(val);
      continue;
    }
    if (key === 'selected') {
      (el as HTMLOptionElement).selected = Boolean(val);
      continue;
    }
    if (key === 'hidden') {
      el.hidden = Boolean(val);
      continue;
    }
    if (key === 'multiple') {
      (el as HTMLSelectElement).multiple = Boolean(val);
      continue;
    }
    if (key === 'controls') {
      (el as HTMLMediaElement).controls = Boolean(val);
      continue;
    }
    if (key === 'readOnly' || key === 'readonly') {
      (el as HTMLInputElement).readOnly = Boolean(val);
      continue;
    }
    if (key.startsWith('aria-')) {
      if (val == null) el.removeAttribute(key);
      else el.setAttribute(key, String(val));
      continue;
    }
    if (val === true) {
      el.setAttribute(key, '');
    } else if (val === false || val == null) {
      el.removeAttribute(key);
    } else {
      el.setAttribute(key, String(val));
    }
  }
}

/** 递归追加 DOM 子节点（跳过 null / undefined / boolean） */
export function append(parent: Node, children?: DomChild): void {
  if (children == null || typeof children === 'boolean') return;
  if (Array.isArray(children)) {
    for (const item of children) {
      append(parent, item);
    }
    return;
  }
  if (children instanceof Node) {
    parent.appendChild(children);
    return;
  }
  parent.appendChild(document.createTextNode(String(children)));
}

/** 清空元素内所有子节点（不使用 innerHTML） */
export function clear(el: Element): void {
  el.replaceChildren();
}

/** 创建 HTML 元素并装配属性与子节点 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: DomAttrs | null,
  children?: DomChild
): HTMLElementTagNameMap[K];
export function h(
  tag: string,
  attrs?: DomAttrs | null,
  children?: DomChild
): HTMLElement;
export function h(
  tag: string,
  attrs?: DomAttrs | null,
  children?: DomChild
): HTMLElement {
  const el = document.createElement(tag);
  if (attrs) applyAttrs(el, attrs);
  if (children !== undefined) append(el, children);
  return el;
}

/** 创建 SVG 元素并设置属性 */
export function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | number | null | undefined> | null,
  children?: DomChild
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v != null) el.setAttribute(k, String(v));
    }
  }
  if (children !== undefined) append(el, children);
  return el;
}

/** 判断事件目标是否处于可输入控件中（输入框 / 文本域 / 下拉框 / contentEditable） */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

/** 判断事件目标是否落在按钮或链接控件内部 */
export function isInteractiveControl(target: EventTarget | null): boolean {
  if (target instanceof Element) {
    return Boolean(target.closest('button, a'));
  }
  if (target instanceof Node && target.parentElement) {
    return Boolean(target.parentElement.closest('button, a'));
  }
  return false;
}
