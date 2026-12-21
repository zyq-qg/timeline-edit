import {
  DEFAULT_TYPOGRAPHY,
  SHORTCUT_ACTIONS,
  SHORTCUT_BY_ID,
  TYPOGRAPHY_ROLES,
  TYPOGRAPHY_ROLE_LABELS,
  comboFromEvent,
  defaultShortcutBindings,
  formatCombo,
  isModifierKey,
  isRiskyShortcut,
  setOwn,
  validateShortcutBinding,
  type ShortcutActionId,
  type ShortcutBindings,
  type TypographyRole,
} from '../../../core/index.ts';
import { clear, h } from '../../dom.ts';
import type { DialogApi, ToastApi } from '../../types.ts';
import {
  fontFamilyOf,
  formatFontBytes,
  type FontsRuntime,
} from './fonts-runtime.ts';
import type { WorkspaceManager } from './workspace.ts';

export type SettingsTab = 'shortcuts' | 'fonts';

export interface SettingsModalOptions {
  workspace: WorkspaceManager;
  fonts: FontsRuntime;
  dialog: DialogApi;
  toast: ToastApi;
  /** 快捷键修改保存后回调（用于刷新顶栏按钮 title 与帮助页） */
  onShortcutsChanged?: (bindings: ShortcutBindings) => void;
}

export interface SettingsModalApi {
  open(opts?: { tab?: SettingsTab }): Promise<void>;
  switchTab(tab: SettingsTab): void;
  readonly isOpen: boolean;
}

const ROLE_META: Readonly<Record<TypographyRole, { label: string; hint: string }>> = {
  ui: { label: TYPOGRAPHY_ROLE_LABELS.ui, hint: '顶栏、页面标签、属性面板、弹窗、菜单等界面文字' },
  title: { label: TYPOGRAPHY_ROLE_LABELS.title, hint: '节点标题、时间轴标题、打印标题' },
  body: { label: TYPOGRAPHY_ROLE_LABELS.body, hint: '节点正文；画布、打印 / PDF、PNG 同步生效' },
  time: { label: TYPOGRAPHY_ROLE_LABELS.time, hint: '节点上的时刻标签；画布、打印 / PDF、PNG 同步生效' },
};

const WEIGHT_OPTIONS: readonly number[] = [100, 200, 300, 400, 500, 600, 700, 800, 900];

function getErrorName(err: unknown): string {
  if (err && typeof err === 'object' && 'name' in err) {
    return String((err as { name?: unknown }).name ?? '');
  }
  return '';
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err ?? '操作失败');
}

function bindingText(combo: string | null | undefined): string {
  if (!combo) return '未绑定';
  return formatCombo(combo);
}

/** 创建顶栏「设置」弹窗（快捷键 + 字体双分页） */
export function createSettingsModal(opts: SettingsModalOptions): SettingsModalApi {
  const { workspace, fonts, dialog, toast, onShortcutsChanged } = opts;

  let boxRef: HTMLElement | null = null;
  let workspaceBar: HTMLElement | null = null;
  let tabsEl: HTMLElement | null = null;
  let panelEl: HTMLElement | null = null;
  let statusEl: HTMLElement | null = null;
  let rowsEl: HTMLElement | null = null;
  let fontTabEl: HTMLElement | null = null;
  let fontListEl: HTMLElement | null = null;
  let fontRolesEl: HTMLElement | null = null;
  let fontStatusEl: HTMLElement | null = null;
  let uploadBtn: HTMLButtonElement | null = null;
  let uploadInput: HTMLInputElement | null = null;

  let activeTab: SettingsTab = 'shortcuts';
  let capturingId: ShortcutActionId | null = null;
  let captureHandler: ((ev: KeyboardEvent) => void) | null = null;
  let unsubWorkspace: (() => void) | null = null;
  let unsubFonts: (() => void) | null = null;

  function isReady(): boolean {
    return workspace.status === 'ready';
  }

  function setShortcutStatus(text: string, kind: '' | 'ok' | 'warn' | 'error' = ''): void {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.className = `shortcut-status${kind ? ` is-${kind}` : ''}`;
  }

  function setFontStatus(text: string, kind: '' | 'ok' | 'warn' | 'error' = ''): void {
    if (!fontStatusEl) return;
    fontStatusEl.textContent = text;
    fontStatusEl.className = `font-status${kind ? ` is-${kind}` : ''}`;
  }

  async function ensureWorkspace(): Promise<boolean> {
    if (isReady()) return true;
    try {
      if (!workspace.getHandle()) {
        await workspace.bindRoot();
      } else {
        await workspace.authorize();
      }
      return isReady();
    } catch (err) {
      if (getErrorName(err) !== 'AbortError') {
        const msg = getErrorMessage(err);
        if (msg) toast.show(msg, { kind: 'warn' });
      }
      return false;
    }
  }

  function stopCapture(): void {
    capturingId = null;
    if (captureHandler) {
      window.removeEventListener('keydown', captureHandler, true);
      captureHandler = null;
    }
  }

  function renderWorkspaceBar(): void {
    if (!workspaceBar) return;
    clear(workspaceBar);

    const st = workspace.status;
    const rootLabel = workspace.rootName ? `「${workspace.rootName}」` : '';
    let text = '';
    let btn: { label: string; onClick: () => void } | null = null;

    if (st === 'ready') {
      text = `已绑定应用根目录${rootLabel} · 配置保存在根目录 settings.json`;
      workspaceBar.className = 'settings-workspace is-ready';
    } else if (st === 'unbound') {
      text = '尚未绑定应用根目录：配置需要保存到应用根目录的 settings.json';
      btn = {
        label: '选择应用根目录',
        onClick: () => {
          void ensureWorkspace().then(() => {
            renderWorkspaceBar();
            if (activeTab === 'fonts') renderFontsAll();
          });
        },
      };
      workspaceBar.className = 'settings-workspace is-warn';
    } else if (st === 'pending' || st === 'denied') {
      text = `工作空间待授权${rootLabel}：点击重新授权后读取与保存根目录配置`;
      btn = {
        label: '重新授权',
        onClick: () => {
          void ensureWorkspace().then(() => {
            renderWorkspaceBar();
            if (activeTab === 'fonts') renderFontsAll();
          });
        },
      };
      workspaceBar.className = 'settings-workspace is-warn';
    } else {
      text = `工作空间不可用：${workspace.error || '无法读取应用根目录'}`;
      btn = {
        label: workspace.getHandle() ? '重试' : '选择应用根目录',
        onClick: () => {
          void ensureWorkspace().then(() => {
            renderWorkspaceBar();
            if (activeTab === 'fonts') renderFontsAll();
          });
        },
      };
      workspaceBar.className = 'settings-workspace is-error';
    }

    workspaceBar.appendChild(h('span', { class: 'settings-workspace-text' }, text));
    if (btn) {
      workspaceBar.appendChild(
        h(
          'button',
          {
            class: 'btn btn-small btn-primary',
            type: 'button',
            'data-action': 'workspace-bind',
            onClick: btn.onClick,
          },
          btn.label
        )
      );
    }
  }

  /* ---------------- 快捷键分页 ---------------- */

  async function applyShortcutChanges(
    mutator: (shortcuts: ShortcutBindings) => void,
    successText: string
  ): Promise<boolean> {
    const saved = await workspace.saveSettings((draft) => {
      mutator(draft.shortcuts);
    });
    renderWorkspaceBar();
    renderShortcutRows();
    if (!saved) {
      setShortcutStatus(workspace.error || '未授权访问应用根目录，修改未保存', 'error');
      return false;
    }
    setShortcutStatus(successText, 'ok');
    onShortcutsChanged?.(workspace.getSettings().shortcuts);
    return true;
  }

  async function applySingleBinding(actionId: ShortcutActionId, combo: string | null): Promise<boolean> {
    const label = SHORTCUT_BY_ID[actionId].label;
    return applyShortcutChanges(
      (shortcuts) => {
        setOwn(shortcuts as Record<string, string | null>, actionId, combo);
      },
      `已保存：${label} → ${combo ? formatCombo(combo) : '未绑定'}`
    );
  }

  function startCapture(actionId: ShortcutActionId): void {
    stopCapture();
    capturingId = actionId;
    setShortcutStatus(`正在录制「${SHORTCUT_BY_ID[actionId].label}」：请按下新的快捷键，Esc 取消。`);
    renderShortcutRows();

    captureHandler = (ev: KeyboardEvent) => {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (ev.key === 'Escape') {
        stopCapture();
        renderShortcutRows();
        setShortcutStatus('已取消录制');
        return;
      }
      if (isModifierKey(ev.key)) return;
      const combo = comboFromEvent(ev);
      if (!combo) return;

      const targetId = capturingId;
      stopCapture();
      renderShortcutRows();
      if (!targetId) return;

      const currentBindings = workspace.getSettings().shortcuts;
      const result = validateShortcutBinding(targetId, combo, currentBindings);
      if (!result.ok) {
        if (result.code === 'conflict' && result.conflictAction && result.combo) {
          const otherDef = SHORTCUT_BY_ID[result.conflictAction];
          const conflictCombo = result.combo;
          void dialog
            .confirm({
              title: '快捷键冲突',
              message: `${formatCombo(conflictCombo)} 已被「${otherDef.label}」使用。替换后「${otherDef.label}」将变为未绑定。`,
              okLabel: '替换',
              cancelLabel: '取消',
            })
            .then((confirmed) => {
              if (!confirmed) {
                setShortcutStatus(`未修改：与「${otherDef.label}」冲突`, 'error');
                return;
              }
              void applyShortcutChanges(
                (shortcuts) => {
                  setOwn(shortcuts as Record<string, string | null>, otherDef.id, null);
                  setOwn(shortcuts as Record<string, string | null>, targetId, conflictCombo);
                },
                `已替换并保存：${SHORTCUT_BY_ID[targetId].label} → ${formatCombo(conflictCombo)}；「${otherDef.label}」已清除`
              );
            });
          return;
        }
        setShortcutStatus(result.message, 'error');
        toast.show(result.message, { kind: 'warn' });
        return;
      }

      const savedCombo = result.combo;
      void applySingleBinding(targetId, savedCombo).then((ok) => {
        if (ok && result.risky && savedCombo) {
          setShortcutStatus(
            `${formatCombo(savedCombo)} 已保存；但 Chrome / Edge 可能把它保留给浏览器自身，如按了没反应请改绑其它组合。`,
            'warn'
          );
        }
      });
    };

    window.addEventListener('keydown', captureHandler, true);
  }

  function renderShortcutRows(): void {
    if (!rowsEl) return;
    clear(rowsEl);

    const bindings = workspace.getSettings().shortcuts;
    const groups: readonly {
      id: 'global' | 'canvas';
      title: string;
      hint: string;
    }[] = [
      {
        id: 'global',
        title: '全局命令（17 项）',
        hint: '带 Ctrl 或 Alt，在输入框里也能用；Ctrl+N / Ctrl+R 可能被浏览器占用。',
      },
      {
        id: 'canvas',
        title: '画布编辑命令（10 项）',
        hint: '只在画布上或选中节点时生效，可以设成单键；在输入框里打字不会触发。',
      },
    ];

    for (const group of groups) {
      const list = h('ul', { class: 'shortcut-list' });
      const items = SHORTCUT_ACTIONS.filter((a) => a.group === group.id);

      for (const action of items) {
        const combo = bindings[action.id];
        const isCap = capturingId === action.id;
        const risky = Boolean(combo && isRiskyShortcut(combo));

        const keyBtn = h(
          'button',
          {
            class: `shortcut-key${isCap ? ' is-capturing' : ''}${!combo ? ' is-unbound' : ''}`,
            type: 'button',
            'data-shortcut-key': action.id,
            title: isCap ? '按下新的快捷键；Esc 取消' : '点击后按下新快捷键',
            onClick: () => {
              if (isCap) {
                stopCapture();
                renderShortcutRows();
                return;
              }
              void ensureWorkspace().then((ok) => {
                if (!ok) {
                  renderWorkspaceBar();
                  return;
                }
                startCapture(action.id);
              });
            },
          },
          isCap ? '请按下新快捷键…' : bindingText(combo)
        );

        const clearBtn = h(
          'button',
          {
            class: 'btn btn-small',
            type: 'button',
            'data-shortcut-clear': action.id,
            title: '清除这个命令的快捷键',
            onClick: () => {
              stopCapture();
              void ensureWorkspace().then((ok) => {
                if (!ok) {
                  renderWorkspaceBar();
                  return;
                }
                void applySingleBinding(action.id, null);
              });
            },
          },
          '清除'
        );

        const resetBtn = h(
          'button',
          {
            class: 'btn btn-small',
            type: 'button',
            'data-shortcut-reset': action.id,
            title: '恢复这个命令的默认快捷键',
            onClick: () => {
              stopCapture();
              void ensureWorkspace().then((ok) => {
                if (!ok) {
                  renderWorkspaceBar();
                  return;
                }
                const conflictCheck = validateShortcutBinding(
                  action.id,
                  action.defaultKey,
                  workspace.getSettings().shortcuts
                );
                if (!conflictCheck.ok && conflictCheck.code === 'conflict' && conflictCheck.conflictAction) {
                  const other = SHORTCUT_BY_ID[conflictCheck.conflictAction];
                  void dialog
                    .confirm({
                      title: '快捷键冲突',
                      message: `默认快捷键 ${formatCombo(action.defaultKey)} 已被「${other.label}」使用。替换后「${other.label}」将变为未绑定。`,
                      okLabel: '替换',
                      cancelLabel: '取消',
                    })
                    .then((yes) => {
                      if (!yes) return;
                      void applyShortcutChanges(
                        (shortcuts) => {
                          setOwn(shortcuts as Record<string, string | null>, other.id, null);
                          setOwn(shortcuts as Record<string, string | null>, action.id, action.defaultKey);
                        },
                        `已恢复默认：${action.label} → ${formatCombo(action.defaultKey)}；「${other.label}」已清除`
                      );
                    });
                  return;
                }
                void applySingleBinding(action.id, action.defaultKey);
              });
            },
          },
          '默认'
        );

        list.appendChild(
          h(
            'li',
            {
              class: `shortcut-row${isCap ? ' is-capturing' : ''}`,
              'data-action': action.id,
            },
            [
              h('div', { class: 'shortcut-info' }, [
                h('div', { class: 'shortcut-name' }, [
                  h('span', null, action.label),
                  risky
                    ? h(
                        'span',
                        {
                          class: 'shortcut-risk',
                          title: 'Chrome / Edge 可能把这个组合留给浏览器自身，导致页面收不到按键',
                        },
                        '浏览器可能占用'
                      )
                    : null,
                ]),
                h('div', { class: 'shortcut-desc' }, action.desc),
              ]),
              h('div', { class: 'shortcut-controls' }, [keyBtn, clearBtn, resetBtn]),
            ]
          )
        );
      }

      rowsEl.appendChild(
        h('section', { class: 'shortcut-group', 'data-group': group.id }, [
          h('div', { class: 'shortcut-group-head' }, [
            h('h3', { class: 'shortcut-group-title' }, group.title),
            h('span', { class: 'shortcut-group-hint' }, group.hint),
          ]),
          list,
        ])
      );
    }
  }

  function buildShortcutsTab(): HTMLElement {
    statusEl = h('div', { class: 'shortcut-status', role: 'status', 'aria-live': 'polite' });
    rowsEl = h('div', { class: 'shortcut-groups' });

    const resetAllBtn = h(
      'button',
      {
        class: 'btn btn-small',
        type: 'button',
        'data-action': 'shortcuts-reset-all',
        title: '把所有命令的快捷键恢复为默认值',
        onClick: () => {
          stopCapture();
          void ensureWorkspace().then(async (ok) => {
            if (!ok) {
              renderWorkspaceBar();
              return;
            }
            const yes = await dialog.confirm({
              title: '全部恢复默认',
              message: '确定把所有快捷键恢复为默认值吗？自定义的绑定会被覆盖。',
              okLabel: '恢复默认',
              cancelLabel: '取消',
            });
            if (!yes) return;
            await applyShortcutChanges((shortcuts) => {
              const defaults = defaultShortcutBindings();
              for (const action of SHORTCUT_ACTIONS) {
                setOwn(
                  shortcuts as Record<string, string | null>,
                  action.id,
                  defaults[action.id]
                );
              }
            }, '已全部恢复默认并保存');
          });
        },
      },
      '全部恢复默认'
    );

    const wrap = h('div', { class: 'settings-tab-body', 'data-tab': 'shortcuts' }, [
      h(
        'p',
        { class: 'dialog-hint settings-lead' },
        '快捷键属于应用级配置，保存在应用根目录的 settings.json，所有项目共用，不会写进项目文件。点击按键后直接按下新的组合；Esc 取消。'
      ),
      rowsEl,
      h('div', { class: 'settings-foot' }, [resetAllBtn, statusEl]),
    ]);

    renderShortcutRows();
    return wrap;
  }

  /* ---------------- 字体分页 ---------------- */

  function roleUsesOfFont(fontId: string): string[] {
    const roles = workspace.getSettings().typography.roles;
    return TYPOGRAPHY_ROLES.filter((role) => roles[role].fontId === fontId).map(
      (role) => ROLE_META[role].label
    );
  }

  function renderFontList(): void {
    if (!fontListEl) return;
    clear(fontListEl);

    const fontEntries = workspace.getSettings().fonts;
    if (fontEntries.length === 0) {
      fontListEl.appendChild(
        h(
          'div',
          { class: 'font-empty' },
          '还没有上传字体。点击「上传字体」添加 woff2 / woff / ttf / otf 文件，字体文件会保存到应用根目录 fonts/，所有项目共用。'
        )
      );
      return;
    }

    const ul = h('ul', { class: 'font-list' });
    const ready = isReady();

    for (const entry of fontEntries) {
      const st = fonts.getStatus(entry.id);
      const stateText =
        st.state === 'loaded'
          ? '已加载'
          : st.state === 'missing'
            ? `无法加载：${st.error}`
            : '加载中…';
      const stateClass =
        st.state === 'loaded' ? 'is-ok' : st.state === 'missing' ? 'is-error' : '';
      const used = roleUsesOfFont(entry.id);
      const previewFamily =
        st.state === 'loaded' ? `"${fontFamilyOf(entry.id)}", var(--font)` : 'var(--font)';

      const nameInput = h('input', {
        class: 'input font-name-input',
        type: 'text',
        value: entry.name,
        maxlength: '60',
        disabled: !ready,
        'data-font-rename': entry.id,
        'aria-label': '字体显示名称',
        title: '修改显示名称后按回车或点别处保存',
        onChange: (ev: Event) => {
          const input = ev.currentTarget as HTMLInputElement;
          const next = input.value.trim();
          if (!next) {
            input.value = entry.name;
            setFontStatus('字体名称不能为空', 'error');
            return;
          }
          if (next === entry.name) return;
          void fonts
            .renameFont(entry.id, next)
            .then((ok) => {
              if (!ok) {
                input.value = entry.name;
                setFontStatus('未授权访问应用根目录，修改未保存', 'error');
                return;
              }
              setFontStatus(`已重命名字体为「${next}」并保存`, 'ok');
              renderFontsAll();
            })
            .catch((err) => {
              input.value = entry.name;
              const msg = getErrorMessage(err);
              setFontStatus(msg, 'error');
              toast.show(msg, { kind: 'warn' });
            });
        },
        onKeyDown: (ev: KeyboardEvent) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            (ev.currentTarget as HTMLInputElement).blur();
          }
          ev.stopPropagation();
        },
      });

      const delBtn = h(
        'button',
        {
          class: 'btn btn-small btn-danger',
          type: 'button',
          disabled: !ready,
          'data-font-delete': entry.id,
          title: '从应用根目录 fonts/ 删除这个字体文件',
          onClick: () => {
            void dialog
              .confirm({
                title: '删除字体',
                message: `删除字体「${entry.name}」？\n字体文件会从应用根目录 fonts/ 移除；正在使用它的排版角色会回退到默认系统字体（保留字号、字重与行高）。`,
                okLabel: '删除',
                cancelLabel: '取消',
                danger: true,
              })
              .then(async (ok) => {
                if (!ok) return;
                const deleted = await fonts.deleteFont(entry.id);
                if (!deleted) {
                  setFontStatus('未授权访问应用根目录，修改未保存', 'error');
                  return;
                }
                setFontStatus(`已删除字体「${entry.name}」`, 'ok');
                renderFontsAll();
              });
          },
        },
        '删除'
      );

      ul.appendChild(
        h('li', { class: 'font-item', 'data-font-id': entry.id }, [
          h('div', { class: 'font-item-main' }, [
            h('div', { class: 'font-preview-line', style: { fontFamily: previewFamily } }, '时间轴 Aa 123'),
            h('div', { class: 'font-name-row' }, [
              nameInput,
              h(
                'span',
                {
                  class: `font-state${stateClass ? ` ${stateClass}` : ''}`,
                  'data-font-state': entry.id,
                },
                stateText
              ),
            ]),
            h('div', { class: 'font-meta' }, [
              `${entry.file} · ${entry.format.toUpperCase()} · ${formatFontBytes(entry.size)}`,
              used.length > 0 ? h('span', { class: 'font-used' }, `使用中：${used.join(' / ')}`) : null,
            ]),
          ]),
          h('div', { class: 'font-item-actions' }, [delBtn]),
        ])
      );
    }

    fontListEl.appendChild(ul);
  }

  function isEditingFontControl(): boolean {
    const active = document.activeElement;
    return Boolean(
      active &&
        fontTabEl?.contains(active) &&
        /INPUT|SELECT|TEXTAREA/.test(active.tagName)
    );
  }

  function refreshFontsAfterRoleChange(): void {
    // 异步保存返回时始终刷新字体列表的「使用中」徽章，但避免销毁用户正在聚焦输入的控件
    renderFontList();
    if (!isEditingFontControl()) {
      renderFontRoles();
    }
  }

  function renderFontRoles(): void {
    if (!fontRolesEl) return;
    clear(fontRolesEl);

    const currentSettings = workspace.getSettings();
    const roles = currentSettings.typography.roles;
    const fontEntries = currentSettings.fonts;
    const ready = isReady();

    for (const role of TYPOGRAPHY_ROLES) {
      const cfg = roles[role] ?? DEFAULT_TYPOGRAPHY[role];
      const meta = ROLE_META[role];

      const fontSelect = h(
        'select',
        {
          class: 'select typo-input',
          disabled: !ready,
          'data-role-font': role,
          onChange: (ev: Event) => {
            const select = ev.currentTarget as HTMLSelectElement;
            void fonts.setRole(role, { fontId: select.value }).then((ok) => {
              if (!ok) {
                setFontStatus('未授权访问应用根目录，修改未保存', 'error');
                refreshFontsAfterRoleChange();
                return;
              }
              setFontStatus(`已保存排版设置：${meta.label}字体`, 'ok');
              refreshFontsAfterRoleChange();
            });
          },
        },
        [
          h('option', { value: '' }, '默认系统字体'),
          ...fontEntries.map((f) => {
            const st = fonts.getStatus(f.id);
            const suffix = st.state === 'missing' ? '（无法加载）' : '';
            return h('option', { value: f.id }, f.name + suffix);
          }),
        ]
      ) as HTMLSelectElement;
      fontSelect.value = cfg.fontId || '';
      if (fontSelect.value !== (cfg.fontId || '')) {
        fontSelect.value = '';
      }

      const sizeInput = h('input', {
        class: 'input typo-input',
        type: 'number',
        min: 8,
        max: 72,
        step: 0.5,
        value: String(cfg.size),
        disabled: !ready,
        'data-role-size': role,
        onChange: (ev: Event) => {
          const input = ev.currentTarget as HTMLInputElement;
          const v = Number(input.value);
          const currentSize = workspace.getSettings().typography.roles[role]?.size ?? cfg.size;
          if (!Number.isFinite(v) || v < 8 || v > 72) {
            input.value = String(currentSize);
            setFontStatus('字号需在 8–72 px 之间', 'error');
            return;
          }
          void fonts.setRole(role, { size: v }).then((ok) => {
            if (!ok) {
              setFontStatus('未授权访问应用根目录，修改未保存', 'error');
              refreshFontsAfterRoleChange();
              return;
            }
            setFontStatus(`已保存排版设置：${meta.label}字号`, 'ok');
            refreshFontsAfterRoleChange();
          });
        },
        onKeyDown: (ev: KeyboardEvent) => {
          ev.stopPropagation();
          if (ev.key === 'Enter') (ev.currentTarget as HTMLInputElement).blur();
        },
      });

      const weightChoices = WEIGHT_OPTIONS.includes(cfg.weight)
        ? WEIGHT_OPTIONS
        : [...WEIGHT_OPTIONS, cfg.weight].sort((a, b) => a - b);
      const weightSelect = h(
        'select',
        {
          class: 'select typo-input',
          disabled: !ready,
          'data-role-weight': role,
          onChange: (ev: Event) => {
            const select = ev.currentTarget as HTMLSelectElement;
            void fonts.setRole(role, { weight: Number(select.value) }).then((ok) => {
              if (!ok) {
                setFontStatus('未授权访问应用根目录，修改未保存', 'error');
                refreshFontsAfterRoleChange();
                return;
              }
              setFontStatus(`已保存排版设置：${meta.label}字重`, 'ok');
              refreshFontsAfterRoleChange();
            });
          },
        },
        weightChoices.map((w) => h('option', { value: String(w) }, String(w)))
      ) as HTMLSelectElement;
      weightSelect.value = String(cfg.weight);

      const lineInput = h('input', {
        class: 'input typo-input',
        type: 'number',
        min: 1,
        max: 3,
        step: 0.05,
        value: String(cfg.lineHeight),
        disabled: !ready,
        'data-role-line': role,
        onChange: (ev: Event) => {
          const input = ev.currentTarget as HTMLInputElement;
          const v = Number(input.value);
          const currentLine =
            workspace.getSettings().typography.roles[role]?.lineHeight ?? cfg.lineHeight;
          if (!Number.isFinite(v) || v < 1 || v > 3) {
            input.value = String(currentLine);
            setFontStatus('行高需在 1–3 之间', 'error');
            return;
          }
          void fonts.setRole(role, { lineHeight: v }).then((ok) => {
            if (!ok) {
              setFontStatus('未授权访问应用根目录，修改未保存', 'error');
              refreshFontsAfterRoleChange();
              return;
            }
            setFontStatus(`已保存排版设置：${meta.label}行高`, 'ok');
            refreshFontsAfterRoleChange();
          });
        },
        onKeyDown: (ev: KeyboardEvent) => {
          ev.stopPropagation();
          if (ev.key === 'Enter') (ev.currentTarget as HTMLInputElement).blur();
        },
      });

      const resetRoleBtn = h(
        'button',
        {
          class: 'btn btn-small',
          type: 'button',
          disabled: !ready,
          'data-role-reset': role,
          title: `将「${meta.label}」排版恢复为默认值`,
          onClick: () => {
            void fonts.resetRole(role).then((ok) => {
              if (!ok) {
                setFontStatus('未授权访问应用根目录，修改未保存', 'error');
                return;
              }
              setFontStatus(`已恢复「${meta.label}」默认排版`, 'ok');
              renderFontsAll();
            });
          },
        },
        '恢复默认'
      );

      fontRolesEl.appendChild(
        h('div', { class: 'typo-role', 'data-role': role }, [
          h('div', { class: 'typo-role-head' }, [
            h('strong', { class: 'typo-role-name' }, meta.label),
            h('span', { class: 'typo-role-hint' }, meta.hint),
            resetRoleBtn,
          ]),
          h('div', { class: 'typo-grid' }, [
            h('label', { class: 'typo-field is-wide' }, [h('span', null, '字体'), fontSelect]),
            h('label', { class: 'typo-field' }, [h('span', null, '字号 px'), sizeInput]),
            h('label', { class: 'typo-field' }, [h('span', null, '字重'), weightSelect]),
            h('label', { class: 'typo-field' }, [h('span', null, '行高'), lineInput]),
          ]),
        ])
      );
    }
  }

  function renderFontsAll(): void {
    if (!fontTabEl) return;
    const ready = isReady();
    if (uploadBtn) uploadBtn.disabled = !ready;
    if (uploadInput) uploadInput.disabled = !ready;
    renderFontList();
    renderFontRoles();
    const sample = fontTabEl.querySelector('.typo-sample');
    if (sample) sample.classList.toggle('is-disabled', !ready);
  }

  async function handleFontFiles(files: readonly File[]): Promise<void> {
    if (files.length === 0) return;
    if (!isReady()) {
      const ok = await ensureWorkspace();
      renderWorkspaceBar();
      if (!ok) {
        setFontStatus('未授权访问应用根目录，修改未保存', 'error');
        return;
      }
    }
    setFontStatus('正在上传并校验字体…');
    const res = await fonts.uploadFiles(files);
    const parts: string[] = [];
    if (res.added.length > 0) {
      parts.push(`已上传 ${res.added.length} 个字体：${res.added.map((f) => f.name).join('、')}`);
    }
    if (res.skipped.length > 0) {
      parts.push(
        `跳过 ${res.skipped.length} 个（${res.skipped.map((x) => `${x.name}：${x.reason}`).join('；')}）`
      );
    }
    if (res.errors.length > 0) {
      parts.push(
        `失败 ${res.errors.length} 个（${res.errors.map((x) => `${x.name}：${x.reason}`).join('；')}）`
      );
    }
    const kind = res.errors.length > 0 ? 'error' : res.skipped.length > 0 ? 'warn' : 'ok';
    setFontStatus(parts.join('；') || '没有可上传的字体', kind);
    if (res.added.length > 0) {
      toast.show(`已上传 ${res.added.length} 个字体并保存到 fonts/`, {
        kind: res.skipped.length > 0 || res.errors.length > 0 ? 'warn' : 'info',
      });
    }
    renderFontsAll();
  }

  function buildFontsTab(): HTMLElement {
    uploadInput = h('input', {
      type: 'file',
      class: 'font-upload-input',
      multiple: true,
      accept: '.woff2,.woff,.ttf,.otf,font/woff2,font/woff,font/ttf,font/otf',
      'aria-label': '选择字体文件',
      onChange: (ev: Event) => {
        const input = ev.currentTarget as HTMLInputElement;
        const files = Array.from(input.files ?? []);
        input.value = '';
        void handleFontFiles(files);
      },
    }) as HTMLInputElement;
    uploadInput.style.display = 'none';

    uploadBtn = h(
      'button',
      {
        class: 'btn btn-primary',
        type: 'button',
        disabled: !isReady(),
        'data-action': 'font-upload',
        title: '上传 woff2 / woff / ttf / otf 字体文件到应用根目录 fonts/',
        onClick: () => {
          if (isReady()) {
            uploadInput?.click();
          } else {
            void ensureWorkspace().then((ok) => {
              renderWorkspaceBar();
              renderFontsAll();
              if (ok) uploadInput?.click();
            });
          }
        },
      },
      '上传字体'
    ) as HTMLButtonElement;

    fontStatusEl = h('div', { class: 'font-status', role: 'status', 'aria-live': 'polite' });
    fontListEl = h('div', { class: 'font-list-box' });
    fontRolesEl = h('div', { class: 'typo-roles' });

    const resetTypoBtn = h(
      'button',
      {
        class: 'btn btn-small',
        type: 'button',
        disabled: !isReady(),
        'data-action': 'typography-reset',
        onClick: () => {
          void dialog
            .confirm({
              title: '恢复默认排版',
              message: '确定把界面、标题、正文、时刻四个角色的字体、字号、字重、行高全部恢复默认吗？',
              okLabel: '恢复默认',
              cancelLabel: '取消',
            })
            .then(async (ok) => {
              if (!ok) return;
              const saved = await fonts.resetTypography();
              if (!saved) {
                setFontStatus('未授权访问应用根目录，修改未保存', 'error');
                return;
              }
              setFontStatus('已恢复默认排版并保存', 'ok');
              renderFontsAll();
            });
        },
      },
      '恢复默认排版'
    );

    fontTabEl = h('div', { class: 'settings-tab-body font-tab', 'data-tab': 'fonts' }, [
      h(
        'p',
        { class: 'dialog-hint settings-lead' },
        '字体库属于整个应用：字体文件保存在应用根目录 fonts/，清单与排版设置写入 settings.json，不进入任何项目 zip；换机或分享项目时缺字体则回退默认系统字体。'
      ),
      h('section', { class: 'font-section' }, [
        h('div', { class: 'font-section-head' }, [
          h('h3', { class: 'font-section-title' }, '全局字体库'),
          h('div', { class: 'font-section-actions' }, [uploadBtn, uploadInput]),
        ]),
        fontListEl,
      ]),
      fontStatusEl,
      h('section', { class: 'font-section' }, [
        h('div', { class: 'font-section-head' }, [
          h('h3', { class: 'font-section-title' }, '排版设置'),
          resetTypoBtn,
        ]),
        h('div', { class: 'typo-sample' }, [
          h('div', { class: 'typo-sample-title' }, '标题示例：产品发布里程碑'),
          h(
            'div',
            { class: 'typo-sample-body' },
            '正文示例：按顺序梳理关键事件、人物与素材，保存为本地项目并输出打印视图。'
          ),
          h('div', { class: 'typo-sample-time' }, '2026-12-19 09:30 · 时刻示例'),
        ]),
        fontRolesEl,
      ]),
    ]);

    renderFontsAll();
    return fontTabEl;
  }

  /* ---------------- 面板切换与生命周期 ---------------- */

  function renderPanel(): void {
    if (!panelEl) return;
    stopCapture();
    clear(panelEl);
    statusEl = null;
    rowsEl = null;
    fontTabEl = null;
    fontListEl = null;
    fontRolesEl = null;
    fontStatusEl = null;
    uploadBtn = null;
    uploadInput = null;

    if (activeTab === 'fonts') {
      panelEl.appendChild(buildFontsTab());
    } else {
      panelEl.appendChild(buildShortcutsTab());
    }

    if (tabsEl) {
      tabsEl.querySelectorAll<HTMLButtonElement>('.settings-tab-btn').forEach((btn) => {
        const on = btn.dataset.tab === activeTab;
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-selected', String(on));
      });
    }

    if (boxRef) {
      const titleEl = boxRef.querySelector('.dialog-title');
      if (titleEl) {
        titleEl.textContent = activeTab === 'fonts' ? '设置 · 字体' : '设置 · 快捷键';
      }
    }

    renderWorkspaceBar();
  }

  function switchTab(tab: SettingsTab): void {
    activeTab = tab === 'fonts' ? 'fonts' : 'shortcuts';
    renderPanel();
  }

  function cleanup(): void {
    stopCapture();
    boxRef = null;
    workspaceBar = null;
    tabsEl = null;
    panelEl = null;
    statusEl = null;
    rowsEl = null;
    fontTabEl = null;
    fontListEl = null;
    fontRolesEl = null;
    fontStatusEl = null;
    uploadBtn = null;
    uploadInput = null;
    unsubWorkspace?.();
    unsubWorkspace = null;
    unsubFonts?.();
    unsubFonts = null;
  }

  function open(openOpts: { tab?: SettingsTab } = {}): Promise<void> {
    if (boxRef) {
      if (openOpts.tab) switchTab(openOpts.tab);
      return Promise.resolve();
    }

    capturingId = null;
    activeTab = openOpts.tab === 'fonts' ? 'fonts' : 'shortcuts';
    workspaceBar = h('div', { class: 'settings-workspace' });
    tabsEl = h('div', { class: 'settings-tabs', role: 'tablist', 'aria-label': '设置分类' }, [
      h(
        'button',
        {
          class: 'settings-tab-btn',
          type: 'button',
          role: 'tab',
          'data-tab': 'shortcuts',
          onClick: () => switchTab('shortcuts'),
        },
        '快捷键'
      ),
      h(
        'button',
        {
          class: 'settings-tab-btn',
          type: 'button',
          role: 'tab',
          'data-tab': 'fonts',
          onClick: () => switchTab('fonts'),
        },
        '字体'
      ),
    ]);
    panelEl = h('div', { class: 'settings-panel' });

    const content = h('div', { class: 'settings-wrap' }, [workspaceBar, tabsEl, panelEl]);

    unsubWorkspace = workspace.subscribe(() => {
      if (!boxRef) return;
      renderWorkspaceBar();
      if (activeTab === 'shortcuts') {
        renderShortcutRows();
      } else {
        const active = document.activeElement;
        if (!active || !fontTabEl?.contains(active) || !/INPUT|SELECT|TEXTAREA/.test(active.tagName)) {
          renderFontsAll();
        }
      }
    });

    unsubFonts = fonts.subscribe(() => {
      if (!boxRef || activeTab !== 'fonts' || !fontTabEl) return;
      const active = document.activeElement;
      if (active && fontTabEl.contains(active) && /INPUT|SELECT|TEXTAREA/.test(active.tagName)) {
        return;
      }
      renderFontsAll();
    });

    return dialog
      .open<null>({
        title: activeTab === 'fonts' ? '设置 · 字体' : '设置 · 快捷键',
        className: 'dialog-settings',
        wide: true,
        content,
        actions: [{ label: '关闭', value: null, primary: true }],
        dismissValue: null,
        onOpen: (box) => {
          boxRef = box;
          renderPanel();
        },
      })
      .then(() => {
        cleanup();
      });
  }

  return {
    open,
    switchTab,
    get isOpen() {
      return boxRef !== null;
    },
  };
}
