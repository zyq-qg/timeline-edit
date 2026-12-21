import { hasOwn, setOwn } from '../utils/format.ts';

export type ShortcutGroup = 'global' | 'canvas';

export type ShortcutActionId =
  | 'project.new'
  | 'project.open'
  | 'project.save'
  | 'project.saveAs'
  | 'drafts.open'
  | 'search.open'
  | 'print.open'
  | 'zoom.in'
  | 'zoom.out'
  | 'zoom.reset'
  | 'edit.undo'
  | 'edit.redo'
  | 'edit.selectAll'
  | 'edit.copy'
  | 'edit.cut'
  | 'edit.duplicate'
  | 'help.open'
  | 'node.addAfter'
  | 'node.addChild'
  | 'node.delete'
  | 'node.moveUp'
  | 'node.moveDown'
  | 'canvas.prev'
  | 'canvas.next'
  | 'canvas.first'
  | 'canvas.last'
  | 'selection.clear';

export interface ShortcutAction {
  readonly id: ShortcutActionId;
  readonly group: ShortcutGroup;
  readonly label: string;
  readonly desc: string;
  readonly defaultKey: string;
  readonly aliases?: readonly string[];
  readonly risky?: boolean;
}

export type ShortcutBindings = Record<ShortcutActionId, string | null>;

/** 纯数据结构键盘事件接口，兼容浏览器 KeyboardEvent 与 Node 单元测试模拟对象 */
export interface KeyEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

export type ShortcutValidationResult =
  | { ok: true; combo: string | null; risky?: boolean }
  | {
      ok: false;
      code: 'unknown' | 'invalid' | 'reserved' | 'modifier' | 'conflict';
      message: string;
      conflictAction?: ShortcutActionId;
      combo?: string;
    };

/** 27 项可改绑动作清单（17 项全局命令 + 10 项画布编辑命令） */
export const SHORTCUT_ACTIONS: readonly ShortcutAction[] = [
  /* ---------------- 全局命令：带 Ctrl / Alt，输入框里也生效 ---------------- */
  { id: 'project.new', group: 'global', label: '新建项目', desc: '新建一个空白项目', defaultKey: 'Ctrl+N', risky: true },
  { id: 'project.open', group: 'global', label: '打开项目', desc: '选择本地 zip 项目打开', defaultKey: 'Ctrl+O' },
  { id: 'project.save', group: 'global', label: '保存', desc: '写回当前本地项目文件；没有句柄时另存为', defaultKey: 'Ctrl+S' },
  { id: 'project.saveAs', group: 'global', label: '另存为', desc: '选择新位置保存 zip 项目包', defaultKey: 'Ctrl+Shift+S' },
  { id: 'drafts.open', group: 'global', label: '草稿列表', desc: '保存当前为草稿、恢复或删除草稿', defaultKey: 'Ctrl+Shift+D' },
  { id: 'search.open', group: 'global', label: '搜索节点', desc: '按标题、正文、时刻、链接文字搜索', defaultKey: 'Ctrl+K', aliases: ['Ctrl+F'] },
  { id: 'print.open', group: 'global', label: '打印视图', desc: '生成打印 / PDF / PNG 的排版预览', defaultKey: 'Ctrl+P' },
  { id: 'zoom.in', group: 'global', label: '放大画布', desc: '画布放大一档', defaultKey: 'Ctrl+=' },
  { id: 'zoom.out', group: 'global', label: '缩小画布', desc: '画布缩小一档', defaultKey: 'Ctrl+-' },
  { id: 'zoom.reset', group: 'global', label: '恢复 100%', desc: '画布缩放回到 100%', defaultKey: 'Ctrl+0' },
  { id: 'edit.undo', group: 'global', label: '撤销', desc: '撤销上一步编辑', defaultKey: 'Ctrl+Z' },
  { id: 'edit.redo', group: 'global', label: '重做', desc: '重做被撤销的编辑', defaultKey: 'Ctrl+Y', aliases: ['Ctrl+Shift+Z'] },
  { id: 'edit.selectAll', group: 'global', label: '全选节点', desc: '选中当前页面的全部节点', defaultKey: 'Ctrl+A' },
  { id: 'edit.copy', group: 'global', label: '复制节点', desc: '复制选中的节点', defaultKey: 'Ctrl+C' },
  { id: 'edit.cut', group: 'global', label: '剪切节点', desc: '剪切选中的节点', defaultKey: 'Ctrl+X' },
  { id: 'edit.duplicate', group: 'global', label: '原地复制节点', desc: '原地复制一份选中的节点', defaultKey: 'Ctrl+D' },
  { id: 'help.open', group: 'global', label: '打开帮助', desc: '查看界面布局与功能介绍', defaultKey: 'Ctrl+H' },

  /* ---------------- 画布编辑命令：允许单键，只在画布 / 选中节点时生效 ---------------- */
  { id: 'node.addAfter', group: 'canvas', label: '新增同级节点', desc: '在选中节点后面新增同级节点', defaultKey: 'Enter' },
  { id: 'node.addChild', group: 'canvas', label: '新增子节点', desc: '给选中节点新增一个子节点', defaultKey: 'Tab' },
  { id: 'node.delete', group: 'canvas', label: '删除节点', desc: '删除选中的节点', defaultKey: 'Delete' },
  { id: 'node.moveUp', group: 'canvas', label: '上移节点', desc: '在同级里往前挪一位', defaultKey: 'Alt+ArrowUp' },
  { id: 'node.moveDown', group: 'canvas', label: '下移节点', desc: '在同级里往后挪一位', defaultKey: 'Alt+ArrowDown' },
  { id: 'canvas.prev', group: 'canvas', label: '选择上一个节点', desc: '按显示顺序移到上一个节点', defaultKey: 'ArrowUp' },
  { id: 'canvas.next', group: 'canvas', label: '选择下一个节点', desc: '按显示顺序移到下一个节点', defaultKey: 'ArrowDown' },
  { id: 'canvas.first', group: 'canvas', label: '选择首个节点', desc: '跳到当前页第一个节点', defaultKey: 'Home' },
  { id: 'canvas.last', group: 'canvas', label: '选择末尾节点', desc: '跳到当前页最后一个节点', defaultKey: 'End' },
  { id: 'selection.clear', group: 'canvas', label: '取消选中', desc: '取消当前节点 / 时间轴选择', defaultKey: 'Escape' },
] as const;

export const SHORTCUT_BY_ID: Readonly<Record<ShortcutActionId, ShortcutAction>> = (() => {
  const map = {} as Record<ShortcutActionId, ShortcutAction>;
  for (const action of SHORTCUT_ACTIONS) {
    setOwn(map as Record<string, ShortcutAction>, action.id, action);
  }
  return map;
})();

export const RESERVED_SHORTCUTS: readonly string[] = [
  'Ctrl+T',
  'Ctrl+W',
  'Ctrl+Shift+T',
  'Ctrl+Shift+W',
  'Ctrl+Shift+N',
  'Ctrl+Tab',
  'Ctrl+Shift+Tab',
  'Alt+F4',
  'F5',
  'F11',
  'F12',
] as const;

export const RISKY_SHORTCUTS: readonly string[] = [
  'Ctrl+N',
  'Ctrl+R',
  'Ctrl+Shift+R',
] as const;

const DISPLAY_KEY_MAP: Readonly<Record<string, string>> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Escape: 'Esc',
  Space: 'Space',
};

const MODIFIER_KEYS = new Set([
  'Control',
  'Shift',
  'Alt',
  'Meta',
  'OS',
  'AltGraph',
  'CapsLock',
]);

export function defaultShortcutBindings(): ShortcutBindings {
  const out = {} as ShortcutBindings;
  for (const action of SHORTCUT_ACTIONS) {
    setOwn(out as Record<string, string | null>, action.id, action.defaultKey);
  }
  return out;
}

export function isModifierKey(key: string): boolean {
  return MODIFIER_KEYS.has(key);
}

function normalizeKeyName(key: string | null | undefined): string {
  if (key === undefined || key === null) return '';
  const k = String(key);
  if (!k) return '';
  if (k === ' ' || k === 'Spacebar') return 'Space';
  if (k === 'Esc') return 'Escape';
  if (k.length === 1) {
    return /[a-z]/i.test(k) ? k.toUpperCase() : k;
  }
  const lower = k.toLowerCase();
  if (lower === 'space') return 'Space';
  if (lower === 'escape') return 'Escape';
  if (lower === 'delete' || lower === 'del') return 'Delete';
  if (lower === 'enter' || lower === 'return') return 'Enter';
  if (lower === 'tab') return 'Tab';
  if (lower === 'backspace') return 'Backspace';
  if (lower === 'arrowup' || lower === 'up') return 'ArrowUp';
  if (lower === 'arrowdown' || lower === 'down') return 'ArrowDown';
  if (lower === 'arrowleft' || lower === 'left') return 'ArrowLeft';
  if (lower === 'arrowright' || lower === 'right') return 'ArrowRight';
  if (lower === 'home') return 'Home';
  if (lower === 'end') return 'End';
  if (lower === 'pageup') return 'PageUp';
  if (lower === 'pagedown') return 'PageDown';
  return k;
}

/**
 * 规范化组合键字符串，例如 `'ctrl+shift+s'` -> `'Ctrl+Shift+S'`，`'Ctrl++'` -> `'Ctrl+='`；
 * 非法输入返回 `''`。
 */
export function normalizeCombo(combo: unknown): string {
  if (typeof combo !== 'string') return '';
  const s = combo.trim();
  if (!s) return '';

  let raw = '';
  let keyPart = '';
  if (s.length >= 2 && s.endsWith('++')) {
    raw = s.slice(0, -2);
    keyPart = '+';
  } else {
    const idx = s.lastIndexOf('+');
    if (idx < 0) {
      raw = '';
      keyPart = s;
    } else {
      raw = s.slice(0, idx);
      keyPart = s.slice(idx + 1);
    }
  }

  let ctrl = false;
  let alt = false;
  let shift = false;

  if (raw) {
    for (const part of raw.split('+')) {
      const p = part.trim().toLowerCase();
      if (!p) continue;
      if (p === 'ctrl' || p === 'control' || p === 'meta' || p === 'cmd' || p === 'command') {
        ctrl = true;
      } else if (p === 'alt' || p === 'option') {
        alt = true;
      } else if (p === 'shift') {
        shift = true;
      } else {
        return '';
      }
    }
  }

  let key = normalizeKeyName(keyPart.trim());
  if (!key || isModifierKey(key)) return '';

  // Ctrl+'+'（Shift+'='）与 Ctrl+'=' 视为同一放大快捷键
  if (key === '+' && ctrl) {
    key = '=';
    shift = false;
  }

  const out: string[] = [];
  if (ctrl) out.push('Ctrl');
  if (alt) out.push('Alt');
  if (shift) out.push('Shift');
  out.push(key);
  return out.join('+');
}

/** 把键盘事件转成规范组合键；只按修饰键时返回 `''` */
export function comboFromEvent(ev: KeyEventLike | null | undefined): string {
  if (!ev || isModifierKey(ev.key)) return '';
  let key = normalizeKeyName(ev.key);
  if (!key) return '';

  const ctrl = Boolean(ev.ctrlKey || ev.metaKey);
  const alt = Boolean(ev.altKey);
  let shift = Boolean(ev.shiftKey);

  // Ctrl+'+'（Shift+'='）与 Ctrl+'=' 视为同一个放大快捷键
  if (key === '+' && ctrl) {
    key = '=';
    shift = false;
  }

  const parts: string[] = [];
  if (ctrl) parts.push('Ctrl');
  if (alt) parts.push('Alt');
  if (shift) parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

export function formatCombo(combo: string | null | undefined): string {
  const c = normalizeCombo(combo);
  if (!c) return '';
  return c
    .split('+')
    .map((part) => (hasOwn(DISPLAY_KEY_MAP, part) ? (DISPLAY_KEY_MAP[part] ?? part) : part))
    .join('+');
}

export function isReservedShortcut(combo: string | null | undefined): boolean {
  const c = normalizeCombo(combo);
  return Boolean(c && RESERVED_SHORTCUTS.includes(c));
}

export function isRiskyShortcut(combo: string | null | undefined): boolean {
  const c = normalizeCombo(combo);
  return Boolean(c && RISKY_SHORTCUTS.includes(c));
}

/** 在给定绑定映射里查找与 combo 冲突的其他动作 ID */
export function findShortcutConflict(
  actionId: ShortcutActionId | string,
  combo: string | null | undefined,
  bindings?: Partial<Record<ShortcutActionId, string | null>>
): ShortcutActionId | null {
  const c = normalizeCombo(combo);
  if (!c) return null;
  const map: Partial<Record<ShortcutActionId, string | null>> =
    bindings ?? defaultShortcutBindings();

  for (const action of SHORTCUT_ACTIONS) {
    if (action.id === actionId) continue;
    const bound = hasOwn(map, action.id) ? map[action.id] : undefined;
    if (bound && normalizeCombo(bound) === c) {
      return action.id;
    }
  }
  return null;
}

/** 校验一条新快捷键绑定 */
export function validateShortcutBinding(
  actionId: string,
  combo: string | null | undefined,
  bindings?: Partial<Record<ShortcutActionId, string | null>>
): ShortcutValidationResult {
  if (!hasOwn(SHORTCUT_BY_ID, actionId)) {
    return { ok: false, code: 'unknown', message: '未知命令' };
  }
  const def = SHORTCUT_BY_ID[actionId as ShortcutActionId];

  if (combo === null || combo === '' || combo === undefined) {
    return { ok: true, combo: null };
  }

  const c = normalizeCombo(combo);
  if (!c) {
    return { ok: false, code: 'invalid', message: '这个按键不能用作快捷键' };
  }

  if (isReservedShortcut(c)) {
    return {
      ok: false,
      code: 'reserved',
      message: `${formatCombo(c)} 是浏览器保留的快捷键，无法绑定`,
    };
  }

  if (def.group === 'global') {
    const hasGlobalMod = /(^|\+)(Ctrl|Alt)\+/.test(c);
    if (!hasGlobalMod) {
      return {
        ok: false,
        code: 'modifier',
        message: '全局命令必须包含 Ctrl 或 Alt，避免和普通打字、单键操作冲突',
      };
    }
  }

  const conflict = findShortcutConflict(def.id, c, bindings);
  if (conflict) {
    return {
      ok: false,
      code: 'conflict',
      conflictAction: conflict,
      combo: c,
      message: `${formatCombo(c)} 已被「${SHORTCUT_BY_ID[conflict].label}」使用`,
    };
  }

  return { ok: true, combo: c, risky: isRiskyShortcut(c) };
}

/** 根据当前绑定生成组合键 -> 动作 ID 命中表（含保持默认值时的固定别名） */
export function buildShortcutHitMap(
  bindings?: Partial<Record<ShortcutActionId, string | null>>
): Record<string, ShortcutActionId> {
  const effective = normalizeBindings(bindings);
  const map: Record<string, ShortcutActionId> = {};

  for (const action of SHORTCUT_ACTIONS) {
    const bound = effective[action.id];
    if (bound) {
      const normalized = normalizeCombo(bound);
      if (normalized) {
        setOwn(map, normalized, action.id);
      }
    }
  }

  for (const action of SHORTCUT_ACTIONS) {
    if (effective[action.id] !== action.defaultKey || !action.aliases) continue;
    for (const alias of action.aliases) {
      const normalized = normalizeCombo(alias);
      if (normalized && !hasOwn(map, normalized)) {
        setOwn(map, normalized, action.id);
      }
    }
  }

  return map;
}

function normalizeBindings(
  raw?: Partial<Record<ShortcutActionId, string | null>>
): ShortcutBindings {
  const next = defaultShortcutBindings();
  if (!raw || typeof raw !== 'object') return next;
  for (const action of SHORTCUT_ACTIONS) {
    if (!hasOwn(raw, action.id)) continue;
    const val = raw[action.id];
    if (val === null || val === '') {
      setOwn(next as Record<string, string | null>, action.id, null);
    } else {
      const c = normalizeCombo(val);
      setOwn(next as Record<string, string | null>, action.id, c || action.defaultKey);
    }
  }
  return next;
}

/** 根据键盘事件和当前绑定匹配动作 ID；未命中返回 null */
export function matchShortcutAction(
  ev: KeyEventLike | null | undefined,
  bindings?: Partial<Record<ShortcutActionId, string | null>>
): ShortcutActionId | null {
  const combo = comboFromEvent(ev);
  if (!combo) return null;
  const hitMap = buildShortcutHitMap(bindings);
  return hasOwn(hitMap, combo) ? (hitMap[combo] ?? null) : null;
}
