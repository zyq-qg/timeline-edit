import {
  SHORTCUT_ACTIONS,
  formatCombo,
  isRiskyShortcut,
  type ShortcutActionId,
  type ShortcutBindings,
} from '../../../core/index.ts';
import { clear, h, svgEl } from '../../dom.ts';
import type { DialogApi } from '../../types.ts';
import type { SettingsTab } from './settings-modal.ts';
import type { WorkspaceManager } from './workspace.ts';

export type HelpTabId = 'layout' | 'start' | 'drafts' | 'fonts' | 'shortcuts';

export interface HelpModalOptions {
  workspace: WorkspaceManager;
  dialog: DialogApi;
  getBindings?: () => ShortcutBindings;
  onOpenSettings?: (tab: SettingsTab) => void;
}

export interface HelpModalApi {
  open(opts?: { auto?: boolean; tab?: HelpTabId }): Promise<void>;
  close(): void;
  selectTab(id: HelpTabId): void;
  refreshShortcuts(): void;
  maybeAutoShow(): void;
  readonly isOpen: boolean;
}

const LOCAL_SEEN_KEY = 'timeline-edit.help.localSeen';

function getLocalSeen(): boolean {
  try {
    return window.localStorage.getItem(LOCAL_SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

function setLocalSeen(): void {
  try {
    window.localStorage.setItem(LOCAL_SEEN_KEY, '1');
  } catch {
    /* 隐私模式忽略 */
  }
}

function clearLocalSeen(): void {
  try {
    window.localStorage.removeItem(LOCAL_SEEN_KEY);
  } catch {
    /* 忽略 */
  }
}

function badge(n: number): HTMLElement {
  return h('span', { class: 'help-num' }, String(n));
}

function stepCard(n: number, title: string, text: string): HTMLElement {
  return h('li', { class: 'help-step' }, [
    h('span', { class: 'help-step-num' }, String(n)),
    h('div', null, [
      h('div', { class: 'help-step-title' }, title),
      h('div', { class: 'help-step-text' }, text),
    ]),
  ]);
}

function infoCard(title: string, text: string): HTMLElement {
  return h('div', { class: 'help-card' }, [
    h('div', { class: 'help-card-title' }, title),
    h('div', { class: 'help-card-text' }, text),
  ]);
}

function buildConnectorSvg(): SVGSVGElement {
  return svgEl(
    'svg',
    {
      viewBox: '0 0 110 110',
      width: '92',
      height: '92',
      'aria-hidden': 'true',
      style: 'position:absolute;left:18px;top:14px;pointer-events:none;overflow:visible;',
    },
    [
      // 根节点到两个子节点的平滑贝塞尔分支示意线
      svgEl('path', {
        d: 'M 28 24 C 54 24, 54 58, 72 58',
        fill: 'none',
        stroke: '#9bb4d8',
        'stroke-width': '2',
        'stroke-linecap': 'round',
      }),
      svgEl('path', {
        d: 'M 28 24 C 54 24, 54 96, 72 96',
        fill: 'none',
        stroke: '#9bb4d8',
        'stroke-width': '2',
        'stroke-linecap': 'round',
      }),
    ]
  );
}

/** 创建全屏 5 板块图文帮助页 */
export function createHelpModal(opts: HelpModalOptions): HelpModalApi {
  const { workspace, dialog, getBindings, onOpenSettings } = opts;

  let overlay: HTMLElement | null = null;
  let lastFocus: HTMLElement | null = null;
  let closeResolve: (() => void) | null = null;
  let activeTab: HelpTabId = 'layout';
  let shortcutBox: HTMLElement | null = null;
  let autoShown = false;

  function currentBindings(): ShortcutBindings {
    return getBindings ? getBindings() : workspace.getSettings().shortcuts;
  }

  function kbdOf(id: ShortcutActionId): string {
    const combo = currentBindings()[id];
    return combo ? formatCombo(combo) : '未绑定';
  }

  /* ---------------- 五个板块 ---------------- */

  function buildLayoutTab(): HTMLElement {
    const map = h(
      'div',
      {
        class: 'help-map',
        role: 'img',
        'aria-label': '时间轴编辑工具界面布局示意图',
      },
      [
        h('div', { class: 'help-map-topbar' }, [
          h('div', { class: 'help-map-brand' }, [badge(1), h('span', null, '未命名项目')]),
          h(
            'div',
            { class: 'help-map-topbtns' },
            '新建 · 打开 · 保存 · 另存为 · 草稿 · Markdown · 撤销 / 重做 · 搜索 · 视图 · 缩放 · 设置 · 帮助 · 打印视图'
          ),
        ]),
        h('div', { class: 'help-map-tabs' }, [badge(2), '页面标签：页面一　页面二　＋']),
        h('div', { class: 'help-map-main' }, [
          h('div', { class: 'help-map-canvas' }, [
            h('div', { class: 'help-map-canvas-title' }, [badge(3), '画布（时间轴树形分支）']),
            h('div', { class: 'help-map-axis' }, [
              h('div', { class: 'help-map-axis-line' }),
              buildConnectorSvg(),
              h('div', { class: 'help-map-node' }, [
                h('span', { class: 'help-map-ring' }),
                '节点卡片',
              ]),
              h('div', { class: 'help-map-node is-child' }, [
                h('span', { class: 'help-map-dot' }),
                '子节点',
              ]),
              h('div', { class: 'help-map-node is-child' }, [
                h('span', { class: 'help-map-dot' }),
                '子节点',
              ]),
            ]),
            h('div', { class: 'help-map-unfiled' }, '未归类区（有未归类节点时显示在画布底部）'),
          ]),
          h('div', { class: 'help-map-panel' }, [
            h('div', { class: 'help-map-panel-title' }, [badge(4), '属性面板']),
            h('div', { class: 'help-map-field' }, '标题'),
            h('div', { class: 'help-map-field' }, '时刻'),
            h('div', { class: 'help-map-field is-tall' }, '正文'),
            h('div', { class: 'help-map-field' }, '媒体 / 链接 / 标记色'),
          ]),
        ]),
        h('div', { class: 'help-map-status' }, [
          badge(5),
          '状态栏：页数 / 时间轴数 / 节点数 / 保存状态',
        ]),
      ]
    );

    const legend: readonly { n: number; title: string; text: string }[] = [
      {
        n: 1,
        title: '顶栏',
        text: '文件与项目：新建、打开、保存、另存为、草稿、Markdown；中间是撤销重做、搜索、纵向 / 横向视图、连接线样式与画布缩放；右侧是帮助、设置和打印视图。',
      },
      {
        n: 2,
        title: '页面标签',
        text: '一个项目可以有多页；点标签切换页面，双击标签改名，点「＋」新建页面，右键有更多页面操作。',
      },
      {
        n: 3,
        title: '画布',
        text: '每条时间轴是一条主轴，顶层节点是轴上的圆环，向右（横向视图向下）展开子节点。可以拖拽排序 / 变成子节点，Alt+悬停出现新增加号，空白处右键有画布菜单。',
      },
      {
        n: 4,
        title: '属性面板',
        text: '选中节点或时间轴后，在右侧修改标题、时刻、正文、媒体、链接、标记色。输入时画布实时同步，不会丢焦点。',
      },
      {
        n: 5,
        title: '状态栏',
        text: '显示页数、时间轴数、节点数、未关联素材数与保存状态；底部还列出常用操作提示。',
      },
    ];

    return h('div', { class: 'help-pane', 'data-pane': 'layout' }, [
      h('h3', { class: 'help-pane-title' }, '界面布局一览'),
      h('p', { class: 'help-pane-lead' }, '整个编辑界面由五块组成。先认位置，再看下面的快速上手。'),
      map,
      h(
        'div',
        { class: 'help-legend' },
        legend.map((it) =>
          h('div', { class: 'help-legend-item' }, [
            badge(it.n),
            h('div', null, [
              h('div', { class: 'help-legend-title' }, it.title),
              h('div', { class: 'help-legend-text' }, it.text),
            ]),
          ])
        )
      ),
    ]);
  }

  function buildStartTab(): HTMLElement {
    return h('div', { class: 'help-pane', 'data-pane': 'start' }, [
      h('h3', { class: 'help-pane-title' }, '快速上手'),
      h('p', { class: 'help-pane-lead' }, '从空白到一份可打印的时间轴，通常只需要下面几步。'),
      h('ol', { class: 'help-steps' }, [
        stepCard(
          1,
          '新建或打开项目',
          '点顶栏「新建」开始空白项目，或点「打开」选择本地 zip 项目包。当前有未保存修改时会先询问是否放弃。'
        ),
        stepCard(
          2,
          '增插节点',
          `按住 Alt 把鼠标停在节点上，点上 / 下加号新增同级、点右方加号新增子节点；也可以选中节点后按 ${kbdOf('node.addAfter')} 新增同级、按 ${kbdOf('node.addChild')} 新增子节点。`
        ),
        stepCard(
          3,
          '面板编辑',
          '选中节点，在右侧属性面板改标题、时刻、正文、媒体与链接；双击节点标题或卡片空白处可快速改名。'
        ),
        stepCard(
          4,
          '拖拽整理',
          `拖动卡片：靠上 / 靠下是排序，拖到中间成为子节点，拖到轴空白处回到顶层。选中后可用 ${kbdOf('node.moveUp')} / ${kbdOf('node.moveDown')} 在同级里挪动。`
        ),
        stepCard(
          5,
          '保存或存草稿',
          `顶栏「保存」写回本地 zip（${kbdOf('project.save')}），「另存为」换位置（${kbdOf('project.saveAs')}）；「草稿」把当前内容存进浏览器本地（${kbdOf('drafts.open')}），不打包、不下载。`
        ),
        stepCard(
          6,
          '打印 / PNG / Markdown',
          `点「打印视图」（${kbdOf('print.open')}）预览并打印 / 存为 PDF / 导出 PNG；点「Markdown」可导入导出 Markdown 或带媒体的 zip。`
        ),
      ]),
      h('div', { class: 'help-tip' }, [
        h('strong', null, '小提示：'),
        '页面底部状态栏会一直显示常用按键；本页的按键会跟着「设置 → 快捷键」实时更新。',
      ]),
    ]);
  }

  function buildDraftsTab(): HTMLElement {
    return h('div', { class: 'help-pane', 'data-pane': 'drafts' }, [
      h('h3', { class: 'help-pane-title' }, '草稿与合并'),
      h(
        'p',
        { class: 'help-pane-lead' },
        '草稿是浏览器本地的临时工作副本；zip 才是可以移动、分享的项目文件。'
      ),
      h('div', { class: 'help-cards' }, [
        infoCard(
          '双态草稿记录了什么',
          '草稿区分「已保存 / 未保存修改」两种状态，只保存文字与结构（不含图片 / 视频 / 音频字节）。如果当前项目已经保存过本地 zip，还会记下本地文件句柄、文件名和当时的内容基准。'
        ),
        infoCard(
          '本地句柄三方比较',
          '打开带本地位置的草稿时，应用会读取本地 zip，与草稿、基准快照做三方比较：只有一边改过的字段和节点自动合并；两边改成不同值、一边删除一边修改、两边移到不同位置或排出不同顺序时，列出全部冲突。'
        ),
        infoCard(
          '冲突逐项选择与覆盖',
          '每项冲突都可以选择「本地」或「草稿」，也支持批量选择。你可以「合并并写回本地」，或二次确认后「用草稿完全覆盖本地」，也可「取消」保持不变。写回时会保留本地包中同 ID 的嵌入素材字节。'
        ),
        infoCard(
          '写回前备份与一键撤销',
          '每次写回前自动保留一份原本地 zip 与草稿状态（只留最新一份）。写回后的提示条可点「撤销写回」，草稿列表底部也有「恢复备份」入口；本地文件被移动、删除或损坏时，可重新选择或仅恢复草稿内容。'
        ),
      ]),
      h('div', { class: 'help-tip' }, [
        h('strong', null, '注意：'),
        '草稿存在当前浏览器里，不会跨设备同步；换电脑或清理浏览器数据前，请先保存 zip 项目包。',
      ]),
    ]);
  }

  function buildFontsTab(): HTMLElement {
    return h('div', { class: 'help-pane', 'data-pane': 'fonts' }, [
      h('h3', { class: 'help-pane-title' }, '字体与排版'),
      h(
        'p',
        { class: 'help-pane-lead' },
        '字体库与排版设置属于整个应用，所有项目共用，保存在应用根目录。'
      ),
      h('div', { class: 'help-cards' }, [
        infoCard(
          '全局字体库',
          '到「设置 → 字体」上传 woff2 / woff / ttf / otf 字体文件，二进制保存在应用根目录 fonts/，清单与 SHA-256 哈希写入 settings.json。可修改显示名称或删除；相同内容的字体自动去重，损坏或不支持的文件不会被加入。'
        ),
        infoCard(
          '四角色独立排版',
          '界面：顶栏、页面标签、属性面板、弹窗、菜单等；标题：节点标题、时间轴标题、打印标题；正文：节点正文；时刻：节点上的时刻标签。每个角色都能独立设置字体、字号、字重、行高，修改后立即生效。'
        ),
        infoCard(
          '打印与 PNG 同步生效',
          '内容角色同时作用于画布、打印 / PDF 和 PNG 导出。字体加载完成后卡片与连接线会自动重新测量；PNG 导出会直接使用对应角色字体并将自定义字体内嵌进图片，避免导出后字体走样。'
        ),
        infoCard(
          '换机安全回退',
          '字体不写进项目 zip，换电脑或把项目分享给别人时，缺少或校验不符的字体会提示并安全回退到默认系统字体。删除正在使用的字体时，仅将该角色的字体族回退默认，字号、字重、行高完整保留。'
        ),
      ]),
      h('div', { class: 'help-tip' }, [
        h('strong', null, '提示：'),
        '字体上传需要先绑定应用根目录并获得写入权限；请只上传你有权使用的字体文件。',
      ]),
    ]);
  }

  function buildShortcutBox(): HTMLElement {
    const wrap = h('div', { class: 'help-shortcuts' });
    const bindings = currentBindings();

    const groups: readonly { id: 'global' | 'canvas'; title: string; hint: string }[] = [
      { id: 'global', title: '全局命令', hint: '带 Ctrl / Alt，在输入框里也能用' },
      { id: 'canvas', title: '画布编辑命令', hint: '在画布上或选中节点时生效' },
    ];

    for (const group of groups) {
      const rows = SHORTCUT_ACTIONS.filter((a) => a.group === group.id).map((action) => {
        const combo = bindings[action.id];
        const text = combo ? formatCombo(combo) : '未绑定';
        const risky = Boolean(combo && isRiskyShortcut(combo));
        return h('tr', { 'data-shortcut-row': action.id }, [
          h('td', { class: 'help-sc-label' }, action.label),
          h('td', { class: 'help-sc-key' }, [
            h('kbd', { class: combo ? '' : 'is-unbound' }, text),
            risky ? h('span', { class: 'shortcut-risk' }, '浏览器可能占用') : null,
          ]),
        ]);
      });

      wrap.appendChild(
        h('section', { class: 'help-sc-group' }, [
          h('h4', { class: 'help-sc-title' }, `${group.title} · ${group.hint}`),
          h('table', { class: 'help-sc-table' }, [h('tbody', null, rows)]),
        ])
      );
    }

    return wrap;
  }

  function buildShortcutsTab(): HTMLElement {
    shortcutBox = h('div', { class: 'help-sc-box' }, [buildShortcutBox()]);
    return h('div', { class: 'help-pane', 'data-pane': 'shortcuts' }, [
      h('h3', { class: 'help-pane-title' }, '快捷键速查'),
      h(
        'p',
        { class: 'help-pane-lead' },
        '下面显示的是当前生效的绑定（未绑定项会明确标注）。想修改，请点击下方按钮前往「设置 → 快捷键」，配置保存在应用根目录的 settings.json。'
      ),
      shortcutBox,
      h('div', { class: 'help-pane-actions' }, [
        h(
          'button',
          {
            class: 'btn btn-primary',
            type: 'button',
            'data-action': 'open-shortcut-settings',
            onClick: () => {
              onOpenSettings?.('shortcuts');
            },
          },
          '前往快捷键设置'
        ),
      ]),
    ]);
  }

  const tabs: readonly { id: HelpTabId; label: string; build: () => HTMLElement }[] = [
    { id: 'layout', label: '界面布局', build: buildLayoutTab },
    { id: 'start', label: '快速上手', build: buildStartTab },
    { id: 'drafts', label: '草稿与合并', build: buildDraftsTab },
    { id: 'fonts', label: '字体与排版', build: buildFontsTab },
    { id: 'shortcuts', label: '快捷键速查', build: buildShortcutsTab },
  ];

  /* ---------------- 浮层交互 ---------------- */

  function focusables(): HTMLElement[] {
    if (!overlay) return [];
    const list = overlay.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
    );
    return Array.from(list).filter(
      (el) => !(el as HTMLButtonElement).disabled && el.offsetParent !== null
    );
  }

  function onKey(ev: KeyboardEvent): void {
    if (!overlay) return;
    // 若上方叠加着设置弹窗 / 确认框，交给它们处理
    if (dialog.openCount > 0) return;

    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      close();
      return;
    }

    if (ev.key === 'Tab') {
      const list = focusables();
      if (list.length === 0) return;
      const first = list[0];
      const last = list[list.length - 1];
      if (!first || !last) return;
      if (ev.shiftKey && document.activeElement === first) {
        ev.preventDefault();
        last.focus();
      } else if (!ev.shiftKey && document.activeElement === last) {
        ev.preventDefault();
        first.focus();
      }
      return;
    }

    // 拦截底层应用的 Ctrl / Alt 快捷键，防止操作帮助页时误触发新建/保存/删除等
    if (ev.ctrlKey || ev.metaKey || ev.altKey) {
      const k = ev.key.toLowerCase();
      if (k !== 'r' && k !== 'c' && k !== 'a' && k !== 'f12') {
        ev.stopPropagation();
      }
    }
  }

  function selectTab(id: HelpTabId): void {
    activeTab = id;
    if (!overlay) return;
    overlay.querySelectorAll<HTMLButtonElement>('.help-nav-btn').forEach((btn) => {
      const on = btn.dataset.tab === id;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', String(on));
    });
    const paneBox = overlay.querySelector<HTMLElement>('.help-content');
    if (!paneBox) return;
    clear(paneBox);
    shortcutBox = null;
    const def = tabs.find((t) => t.id === id) ?? tabs[0];
    if (def) {
      paneBox.appendChild(def.build());
    }
    paneBox.scrollTop = 0;
  }

  function refreshShortcuts(): void {
    if (!overlay) return;
    const hint = overlay.querySelector<HTMLElement>('.help-shortcut-hint');
    if (hint) {
      hint.textContent = `打开帮助：${kbdOf('help.open')}`;
    }
    if (shortcutBox) {
      clear(shortcutBox);
      shortcutBox.appendChild(buildShortcutBox());
    }
  }

  function markSeen(): void {
    if (workspace.status === 'ready') {
      if (workspace.getSettings().onboarding.helpSeen === true) {
        clearLocalSeen();
        return;
      }
      void workspace
        .saveSettings((draft) => {
          draft.onboarding.helpSeen = true;
        })
        .then((saved) => {
          if (saved) clearLocalSeen();
          else setLocalSeen();
        });
      return;
    }
    setLocalSeen();
  }

  function open(openOpts: { auto?: boolean; tab?: HelpTabId } = {}): Promise<void> {
    if (overlay) {
      if (openOpts.tab) selectTab(openOpts.tab);
      return Promise.resolve();
    }
    if (openOpts.tab) {
      activeTab = openOpts.tab;
    }

    lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    overlay = h('div', {
      class: 'help-overlay',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': '功能介绍与界面布局',
      'data-auto': openOpts.auto ? '1' : '',
    });

    const page = h('div', { class: 'help-page' });
    const header = h('header', { class: 'help-header' }, [
      h('div', null, [
        h('h2', { class: 'help-title' }, '时间轴编辑工具 · 功能介绍'),
        h(
          'p',
          { class: 'help-subtitle' },
          '界面布局、快速上手、草稿与合并、字体与排版说明，以及当前生效的快捷键速查。'
        ),
      ]),
      h('div', { class: 'help-header-actions' }, [
        h('span', { class: 'help-shortcut-hint' }, `打开帮助：${kbdOf('help.open')}`),
        h(
          'button',
          {
            class: 'btn help-close',
            type: 'button',
            'data-action': 'help-close',
            title: '关闭帮助（Esc）',
            onClick: () => close(),
          },
          '关闭（Esc）'
        ),
      ]),
    ]);

    const nav = h(
      'nav',
      { class: 'help-nav', role: 'tablist', 'aria-label': '帮助目录' },
      tabs.map((t) =>
        h(
          'button',
          {
            class: `help-nav-btn${t.id === activeTab ? ' is-active' : ''}`,
            type: 'button',
            role: 'tab',
            'aria-selected': String(t.id === activeTab),
            'data-tab': t.id,
            onClick: () => selectTab(t.id),
          },
          t.label
        )
      )
    );

    const content = h('div', { class: 'help-content' });
    page.appendChild(header);
    page.appendChild(h('div', { class: 'help-body' }, [nav, content]));
    overlay.appendChild(page);
    document.body.appendChild(overlay);
    document.body.classList.add('help-open');
    window.addEventListener('keydown', onKey, true);

    shortcutBox = null;
    selectTab(activeTab);

    const closeBtn = overlay.querySelector<HTMLButtonElement>('.help-close');
    closeBtn?.focus();

    return new Promise<void>((resolve) => {
      closeResolve = resolve;
    });
  }

  function close(): void {
    if (!overlay) return;
    const box = overlay;
    overlay = null;
    shortcutBox = null;
    window.removeEventListener('keydown', onKey, true);
    box.remove();
    document.body.classList.remove('help-open');

    if (lastFocus) {
      try {
        lastFocus.focus();
      } catch {
        /* 焦点元素可能已被卸载 */
      }
    }
    lastFocus = null;

    markSeen();
    const resolve = closeResolve;
    closeResolve = null;
    resolve?.();
  }

  /** 首次启动自动弹出一次：只在工作空间 ready 且 settings.onboarding.helpSeen !== true 时触发 */
  function maybeAutoShow(): void {
    if (autoShown || overlay) return;
    if (workspace.status !== 'ready') return;
    if (workspace.getSettings().onboarding.helpSeen === true) {
      clearLocalSeen();
      return;
    }
    autoShown = true;
    if (getLocalSeen()) {
      // 此前未绑定时已手动看过帮助，补写 helpSeen 标记避免再次弹出
      void workspace
        .saveSettings((draft) => {
          draft.onboarding.helpSeen = true;
        })
        .then((ok) => {
          if (ok) clearLocalSeen();
        });
      return;
    }
    void open({ auto: true });
  }

  return {
    open,
    close,
    selectTab,
    refreshShortcuts,
    maybeAutoShow,
    get isOpen() {
      return overlay !== null;
    },
  };
}
