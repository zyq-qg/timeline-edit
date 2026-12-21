import {
  COLOR_CHOICES,
  branchColor,
  formatSize,
  mediaKind,
  nodePath,
  type LinkRef,
  type LinkType,
  type MediaKind,
  type TimelineNode,
  type TimelineStore,
} from '../../core/index.ts';
import { clear, h, type DomChild } from '../dom.ts';
import type { AssetRuntimeProvider, UiActionHooks } from '../types.ts';

export interface PropertyPanelOptions {
  panelEl: HTMLElement;
  store: TimelineStore;
  assets: AssetRuntimeProvider;
  hooks: UiActionHooks;
  onFieldEdited?: () => void;
}

export interface PropertyPanel {
  render(): void;
}

interface SelectOption {
  value: string;
  label: string;
}

interface DraftLinkState {
  nodeId: string;
  type: LinkType;
  target: string;
  label: string;
}

const COLOR_LABELS = [
  '自动',
  '珊瑚红',
  '杏橙',
  '鹅黄',
  '薄荷绿',
  '天蓝',
  '淡紫',
  '粉',
  '青灰',
] as const;

const KIND_LABEL: Readonly<Record<MediaKind, string>> = {
  image: '图片',
  video: '视频',
  audio: '音频',
  other: '素材',
};

const KIND_ICON: Readonly<Record<MediaKind, string>> = {
  image: '▢',
  video: '▶',
  audio: '♪',
  other: '?',
};

const LINK_TYPE_OPTIONS: readonly SelectOption[] = [
  { value: 'web', label: '网页' },
  { value: 'node', label: '节点' },
  { value: 'axis', label: '时间轴' },
  { value: 'file', label: '本地文件' },
];

function isLinkType(value: string): value is LinkType {
  return value === 'web' || value === 'node' || value === 'axis' || value === 'file';
}

function field(label: string, control: HTMLElement, hint?: string): HTMLLabelElement {
  return h('label', { class: 'field' }, [
    h('span', { class: 'field-label' }, label),
    control,
    hint ? h('span', { class: 'field-hint' }, hint) : null,
  ]);
}

function textInput(
  value: string,
  placeholder: string,
  onInput: (value: string) => void,
  dataField?: string,
  onKeyDown?: (ev: KeyboardEvent) => void
): HTMLInputElement {
  return h('input', {
    class: 'input',
    type: 'text',
    value,
    placeholder,
    dataset: dataField ? { field: dataField } : null,
    oninput: (ev: Event) => {
      onInput((ev.target as HTMLInputElement).value);
    },
    onkeydown: onKeyDown ?? null,
  });
}

function textArea(
  value: string,
  placeholder: string,
  onInput: (value: string) => void,
  dataField?: string
): HTMLTextAreaElement {
  return h(
    'textarea',
    {
      class: 'input textarea',
      rows: 5,
      placeholder,
      dataset: dataField ? { field: dataField } : null,
      oninput: (ev: Event) => {
        onInput((ev.target as HTMLTextAreaElement).value);
      },
    },
    value
  );
}

function selectControl(
  options: readonly SelectOption[],
  value: string,
  onChange: (value: string) => void,
  dataField?: string
): HTMLSelectElement {
  return h(
    'select',
    {
      class: 'input',
      dataset: dataField ? { field: dataField } : null,
      onchange: (ev: Event) => {
        onChange((ev.target as HTMLSelectElement).value);
      },
    },
    options.map((opt) =>
      h('option', { value: opt.value, selected: opt.value === value }, opt.label)
    )
  );
}

/** 节点所在分支的颜色（「自动」色块显示它） */
function autoColorOf(store: TimelineStore, nodeId: string): string {
  const loc = store.locate(nodeId);
  if (!loc) return branchColor(0);
  const found = store.findAxis(loc.axisId);
  if (!found) return branchColor(0);
  let top = nodeId;
  const visited = new Set<string>();
  while (!visited.has(top)) {
    visited.add(top);
    const current = store.locate(top);
    if (!current || !current.parentId) break;
    top = current.parentId;
  }
  const index = found.axis.nodes.indexOf(top);
  return branchColor(index >= 0 ? index : 0);
}

function swatchRow(
  current: string,
  autoColor: string,
  onPick: (color: string) => void
): HTMLDivElement {
  return h(
    'div',
    { class: 'swatches' },
    COLOR_CHOICES.map((value, i) => {
      const shown = value || autoColor;
      const colorLabel = COLOR_LABELS[i] ?? shown;
      return h('button', {
        class:
          'swatch' +
          (current === value ? ' is-active' : '') +
          (value ? '' : ' swatch-auto'),
        type: 'button',
        title: colorLabel,
        'aria-label': `标记色：${colorLabel}`,
        style: { '--swatch': shown },
        onclick: () => onPick(value),
      });
    })
  );
}

function targetOptions(
  store: TimelineStore,
  type: LinkType,
  selfId: string
): SelectOption[] {
  const options: SelectOption[] = [{ value: '', label: '请选择…' }];
  if (type === 'node') {
    for (const page of store.project.pages) {
      const pageLabel = page.title || '未命名页面';
      for (const id of store.pageOrder(page.id)) {
        if (id === selfId) continue;
        if (!store.findNode(id)) continue;
        const pathText = nodePath(store.content, id);
        options.push({ value: id, label: `${pageLabel} / ${pathText}` });
      }
    }
  } else if (type === 'axis') {
    for (const page of store.project.pages) {
      const pageLabel = page.title || '未命名页面';
      for (const axis of page.axes) {
        const axisLabel = axis.title || '未命名时间轴';
        options.push({ value: axis.id, label: `${pageLabel} / ${axisLabel}` });
      }
    }
  }
  return options;
}

/**
 * 右侧属性面板：按当前选择状态渲染四种形态——
 * 多选批量面板 / 单选节点面板 / 选中时间轴面板 / 默认项目与当前页属性面板。
 */
export function createPropertyPanel(opts: PropertyPanelOptions): PropertyPanel {
  const { panelEl, store, assets, hooks, onFieldEdited } = opts;

  let draftLink: DraftLinkState | null = null;

  function notifyEdited(): void {
    onFieldEdited?.();
  }

  function focusDraftTarget(index: number): void {
    const el = panelEl.querySelector(`[data-field="link:${index}:target"]`);
    if (el instanceof HTMLElement) {
      el.focus({ preventScroll: true });
    }
  }

  /* ------------------------------------------------------------------ */
  /* 媒体                                                                */
  /* ------------------------------------------------------------------ */

  function mediaRow(node: TimelineNode, index: number): HTMLLIElement | null {
    const ref = node.media[index];
    if (!ref) return null;
    const asset = store.project.assets[ref.asset];
    const assetName = asset?.name ?? ref.asset;
    const url = assets.urlOf(ref.asset);
    const linked = assets.has(ref.asset);
    const kind: MediaKind = asset ? mediaKind(asset.mime) : 'other';
    const playable = Boolean(url && (kind === 'video' || kind === 'audio'));

    let preview: HTMLElement;
    if (url && kind === 'image') {
      preview = h(
        'button',
        {
          class: 'panel-thumb-btn',
          type: 'button',
          title: '放大查看',
          onclick: () => hooks.onOpenMediaPreview(ref.asset, node.id),
        },
        h('img', { class: 'panel-thumb', src: url, alt: ref.caption || assetName })
      );
    } else {
      preview = h(
        'div',
        { class: `panel-thumb panel-thumb-missing is-${kind}` },
        linked
          ? [
              h('span', { class: 'panel-thumb-icon' }, KIND_ICON[kind]),
              h('span', null, KIND_LABEL[kind]),
            ]
          : '未关联'
      );
    }

    const modeBadge = asset
      ? h(
          'span',
          { class: `badge ${asset.mode === 'embed' ? 'badge-embed' : 'badge-path'}` },
          asset.mode === 'embed' ? '嵌入' : '仅路径'
        )
      : h('span', { class: 'badge badge-path' }, '缺失');

    return h('li', { class: 'panel-image' }, [
      preview,
      h('div', { class: 'panel-image-main' }, [
        h('div', { class: 'panel-image-name' }, [assetName, modeBadge]),
        textInput(
          ref.caption,
          '说明（可留空）',
          (value) => {
            store.setMediaCaption(node.id, index, value, 'panel');
            notifyEdited();
          },
          `media:${index}`
        ),
        h('div', { class: 'panel-image-actions' }, [
          url && kind === 'image'
            ? h(
                'a',
                {
                  class: 'btn btn-small',
                  href: url,
                  target: '_blank',
                  rel: 'noopener',
                  title: '在新标签页打开这张图片',
                },
                '新标签页打开'
              )
            : null,
          playable
            ? h(
                'button',
                {
                  class: 'btn btn-small',
                  type: 'button',
                  onclick: () => hooks.onOpenMediaPreview(ref.asset, node.id),
                },
                kind === 'video' ? '播放视频' : '播放音频'
              )
            : null,
          linked
            ? null
            : h(
                'button',
                {
                  class: 'btn btn-small',
                  type: 'button',
                  onclick: () => hooks.onRequestRelinkAssets(ref.asset),
                },
                '重新关联'
              ),
        ]),
      ]),
      h(
        'button',
        {
          class: 'icon-btn',
          type: 'button',
          title: '移除这个媒体',
          'aria-label': '移除这个媒体',
          onclick: () => {
            store.removeMedia(node.id, index);
          },
        },
        '×'
      ),
    ]);
  }

  /* ------------------------------------------------------------------ */
  /* 链接                                                                */
  /* ------------------------------------------------------------------ */

  function createLinkTargetControl(
    type: LinkType,
    nodeId: string,
    target: string,
    index: number,
    onChange: (value: string) => void,
    onKeyDown?: (ev: KeyboardEvent) => void
  ): HTMLInputElement | HTMLSelectElement {
    const fieldName = `link:${index}:target`;
    if (type === 'web') {
      return textInput(target, 'https://…', onChange, fieldName, onKeyDown);
    }
    if (type === 'file') {
      return textInput(target, '例如 D:\\文档\\a.pdf', onChange, fieldName, onKeyDown);
    }
    return selectControl(targetOptions(store, type, nodeId), target, onChange, fieldName);
  }

  /** 已存链接的行内编辑控件；切换类型但目标未填妥时先停留在草稿态，填妥后才提交覆盖原链接。 */
  function linkRow(nodeId: string, index: number): HTMLLIElement {
    let draftType: LinkType | null = null;
    const row = h('li', { class: 'panel-link' });
    let typeControl: HTMLSelectElement | null = null;
    let targetControl: HTMLInputElement | HTMLSelectElement | null = null;
    let labelControl: HTMLInputElement | null = null;
    let openButton: HTMLButtonElement | null = null;

    function stored(): LinkRef | undefined {
      return store.findNode(nodeId)?.links[index];
    }

    function commit(): void {
      if (!typeControl || !targetControl || !labelControl || !openButton) return;
      const rawType = typeControl.value;
      const type: LinkType = isLinkType(rawType) ? rawType : 'web';
      const target = targetControl.value.trim();
      const label = labelControl.value;
      const next: LinkRef = { type, target, label };
      const complete = Boolean(target);

      if (complete) {
        store.setLink(nodeId, index, next, 'panel');
        const freshLink = stored();
        if (freshLink && freshLink.type === next.type) {
          draftType = null;
        }
        notifyEdited();
      }
      row.classList.toggle('is-incomplete', !complete);
      openButton.disabled = !complete;
    }

    function build(): void {
      const link = stored();
      if (!link) return;
      const fresh = Boolean(draftType && draftType !== link.type);
      const activeType: LinkType = fresh && draftType ? draftType : link.type;
      const activeTarget = fresh ? '' : link.target;

      const nextTypeControl = selectControl(
        LINK_TYPE_OPTIONS,
        activeType,
        (value) => {
          const base = stored();
          if (!base || !isLinkType(value)) return;
          draftType = value === base.type ? null : value;
          clear(row);
          build();
          typeControl?.focus();
        }
      );
      const nextTargetControl = createLinkTargetControl(
        activeType,
        nodeId,
        activeTarget,
        index,
        () => commit()
      );
      const nextLabelControl = textInput(
        link.label,
        '显示文字（可留空）',
        () => commit(),
        `link:${index}:label`
      );
      const nextOpenButton = h(
        'button',
        {
          class: 'btn btn-small',
          type: 'button',
          disabled: fresh,
          onclick: () => {
            const current = stored();
            if (current) hooks.onFollowLink(current, nodeId);
          },
        },
        '打开'
      );

      typeControl = nextTypeControl;
      targetControl = nextTargetControl;
      labelControl = nextLabelControl;
      openButton = nextOpenButton;

      row.classList.toggle('is-incomplete', fresh);
      row.appendChild(
        h('div', { class: 'panel-link-head' }, [
          nextTypeControl,
          h(
            'button',
            {
              class: 'icon-btn',
              type: 'button',
              title: '移除这个链接',
              'aria-label': '移除这个链接',
              onclick: () => {
                store.removeLink(nodeId, index);
              },
            },
            '×'
          ),
        ])
      );
      row.appendChild(nextTargetControl);
      row.appendChild(nextLabelControl);
      row.appendChild(nextOpenButton);
      row.appendChild(
        h(
          'span',
          { class: 'panel-link-hint' },
          '请先填写链接目标，填好后才会替换原来的链接'
        )
      );
    }

    build();
    return row;
  }

  /** 新增链接的行内草稿编辑行：填妥目标后提交到 store */
  function draftLinkRow(draft: DraftLinkState, index: number): HTMLLIElement {
    const row = h('li', { class: 'panel-link is-incomplete' });
    let openButton: HTMLButtonElement | null = null;
    let saveButton: HTMLButtonElement | null = null;

    function syncComplete(): void {
      const complete = Boolean(draft.target.trim());
      row.classList.toggle('is-incomplete', !complete);
      if (openButton) openButton.disabled = !complete;
      if (saveButton) saveButton.disabled = !complete;
    }

    function submitDraft(): void {
      const target = draft.target.trim();
      if (!target) return;
      const candidate: LinkRef = {
        type: draft.type,
        target,
        label: draft.label,
      };
      if (store.addLink(draft.nodeId, candidate)) {
        draftLink = null;
      }
    }

    function onEnter(ev: KeyboardEvent): void {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        submitDraft();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        draftLink = null;
        render();
      }
    }

    const typeControl = selectControl(LINK_TYPE_OPTIONS, draft.type, (value) => {
      if (!isLinkType(value)) return;
      draft.type = value;
      draft.target = '';
      render();
      focusDraftTarget(index);
    });

    const targetControl = createLinkTargetControl(
      draft.type,
      draft.nodeId,
      draft.target,
      index,
      (value) => {
        draft.target = value;
        syncComplete();
        // 下拉选择节点 / 时间轴时选中即提交，减少额外点击
        if ((draft.type === 'node' || draft.type === 'axis') && value.trim()) {
          submitDraft();
        }
      },
      onEnter
    );

    const labelControl = textInput(
      draft.label,
      '显示文字（可留空）',
      (value) => {
        draft.label = value;
      },
      `link:${index}:label`,
      onEnter
    );

    const hasTarget = Boolean(draft.target.trim());
    saveButton = h(
      'button',
      {
        class: 'btn btn-small btn-primary',
        type: 'button',
        disabled: !hasTarget,
        onclick: submitDraft,
      },
      '添加'
    );
    openButton = h(
      'button',
      {
        class: 'btn btn-small',
        type: 'button',
        disabled: !hasTarget,
        onclick: () => {
          const target = draft.target.trim();
          if (!target) return;
          hooks.onFollowLink(
            { type: draft.type, target, label: draft.label },
            draft.nodeId
          );
        },
      },
      '打开'
    );

    row.classList.toggle('is-incomplete', !hasTarget);
    row.appendChild(
      h('div', { class: 'panel-link-head' }, [
        typeControl,
        h(
          'button',
          {
            class: 'icon-btn',
            type: 'button',
            title: '取消新增链接',
            'aria-label': '取消新增链接',
            onclick: () => {
              draftLink = null;
              render();
            },
          },
          '×'
        ),
      ])
    );
    row.appendChild(targetControl);
    row.appendChild(labelControl);
    row.appendChild(h('div', { class: 'panel-actions' }, [saveButton, openButton]));
    row.appendChild(
      h('span', { class: 'panel-link-hint' }, '请先填写链接目标，填好后保存链接')
    );

    return row;
  }

  /* ------------------------------------------------------------------ */
  /* 四种面板形态                                                        */
  /* ------------------------------------------------------------------ */

  function nodePanel(node: TimelineNode): DomChild[] {
    const loc = store.locate(node.id);
    const subtree = store.subtreeIds(node.id).length - 1;
    const activeDraft = draftLink && draftLink.nodeId === node.id ? draftLink : null;
    const linkItems: DomChild[] = node.links.map((_, index) => linkRow(node.id, index));
    if (activeDraft) {
      linkItems.push(draftLinkRow(activeDraft, node.links.length));
    }

    return [
      h('h2', { class: 'panel-title' }, '节点'),
      field(
        '标题',
        textInput(
          node.title,
          '例如：出发',
          (value) => {
            store.setField(node.id, 'title', value, 'panel');
            notifyEdited();
          },
          'title'
        )
      ),
      field(
        '时刻',
        textInput(
          node.time,
          '例如：2026-03-01 09:30',
          (value) => {
            store.setField(node.id, 'time', value, 'panel');
            notifyEdited();
          },
          'time'
        ),
        '只是备注文字，不影响排序'
      ),
      field(
        '正文',
        textArea(
          node.body,
          '补充说明…',
          (value) => {
            store.setField(node.id, 'body', value, 'panel');
            notifyEdited();
          },
          'body'
        )
      ),
      field(
        '标记色',
        swatchRow(node.color, autoColorOf(store, node.id), (value) => {
          store.setField(node.id, 'color', value, 'panel');
        }),
        '默认跟随所在分支的颜色；可以单独指定'
      ),

      h('div', { class: 'panel-section' }, [
        h('div', { class: 'panel-section-head' }, [
          h('span', { class: 'field-label' }, `媒体（${node.media.length}）`),
          h('span', { class: 'panel-section-actions' }, [
            h(
              'button',
              {
                class: 'btn btn-small',
                type: 'button',
                onclick: () => hooks.onRequestImportMedia(node.id, 'image'),
              },
              '＋ 图片'
            ),
            h(
              'button',
              {
                class: 'btn btn-small',
                type: 'button',
                onclick: () => hooks.onRequestImportMedia(node.id, 'av'),
              },
              '＋ 视频 / 音频'
            ),
          ]),
        ]),
        node.media.length > 0
          ? h(
              'ul',
              { class: 'panel-images' },
              node.media.map((_, index) => mediaRow(node, index))
            )
          : h('p', { class: 'panel-hint' }, '可以把图片、视频、音频文件直接拖到节点上'),
      ]),

      h('div', { class: 'panel-section' }, [
        h('div', { class: 'panel-section-head' }, [
          h('span', { class: 'field-label' }, `链接（${node.links.length}）`),
          h(
            'button',
            {
              class: 'btn btn-small',
              type: 'button',
              onclick: () => {
                if (!draftLink || draftLink.nodeId !== node.id) {
                  draftLink = {
                    nodeId: node.id,
                    type: 'web',
                    target: '',
                    label: '',
                  };
                  render();
                }
                focusDraftTarget(node.links.length);
              },
            },
            '＋ 链接'
          ),
        ]),
        linkItems.length > 0
          ? h('ul', { class: 'panel-links' }, linkItems)
          : h(
              'p',
              { class: 'panel-hint' },
              '可以链接到网页、别的节点、时间轴或本地文件'
            ),
      ]),

      h('div', { class: 'panel-section' }, [
        h('div', { class: 'panel-section-head' }, [
          h('span', { class: 'field-label' }, `子节点（${node.children.length}）`),
          h(
            'button',
            {
              class: 'btn btn-small',
              type: 'button',
              onclick: () => {
                store.addChild(node.id);
              },
            },
            '＋ 子节点'
          ),
        ]),
        h(
          'p',
          { class: 'panel-hint' },
          loc?.parentId ? '它是一个子节点' : '它是这条时间轴的顶层节点'
        ),
      ]),

      h('div', { class: 'panel-footer' }, [
        h(
          'button',
          {
            class: 'btn btn-small',
            type: 'button',
            onclick: () => {
              store.addSiblingBefore(node.id);
            },
          },
          '在前面插入同级节点'
        ),
        h(
          'button',
          {
            class: 'btn btn-small',
            type: 'button',
            onclick: () => {
              store.addSibling(node.id);
            },
          },
          '在后面新增同级节点'
        ),
        h(
          'button',
          {
            class: 'btn btn-small btn-danger',
            type: 'button',
            onclick: () => hooks.onDeleteNodes([node.id]),
          },
          subtree > 0 ? `删除（含 ${subtree} 个下级节点）` : '删除节点'
        ),
      ]),
    ];
  }

  function multiPanel(ids: readonly string[]): DomChild[] {
    const idList = [...ids];
    const total = idList.reduce((sum, id) => sum + store.subtreeIds(id).length, 0);

    return [
      h('h2', { class: 'panel-title' }, `已选 ${idList.length} 个节点`),
      h(
        'p',
        { class: 'panel-hint' },
        `连同下级节点共 ${total} 个。Ctrl+点击 加选，Shift+点击 范围选择。`
      ),
      field(
        '统一标记色',
        swatchRow('', branchColor(0), (value) => {
          store.setColorForNodes(idList, value);
        })
      ),
      h('div', { class: 'panel-section' }, [
        h('span', { class: 'field-label' }, '批量操作'),
        h('div', { class: 'panel-actions' }, [
          h(
            'button',
            {
              class: 'btn btn-small',
              type: 'button',
              onclick: () => hooks.onCopyNodes(idList),
            },
            '复制'
          ),
          h(
            'button',
            {
              class: 'btn btn-small',
              type: 'button',
              onclick: () => hooks.onCutNodes(idList),
            },
            '剪切'
          ),
          h(
            'button',
            {
              class: 'btn btn-small',
              type: 'button',
              onclick: () => hooks.onDuplicateNodes(idList),
            },
            '原地复制'
          ),
          h(
            'button',
            {
              class: 'btn btn-small btn-danger',
              type: 'button',
              onclick: () => hooks.onDeleteNodes(idList),
            },
            `删除这 ${idList.length} 个`
          ),
        ]),
      ]),
      h('p', { class: 'panel-hint' }, '把选中的节点拖到别的位置，可以整批移动。'),
    ];
  }

  function axisPanel(axisId: string): DomChild[] {
    const found = store.findAxis(axisId);
    if (!found) return projectPanel();
    const { axis, page, index } = found;
    const onlyOneAxis = page.axes.length <= 1;

    return [
      h('h2', { class: 'panel-title' }, '时间轴'),
      field(
        '名称',
        textInput(
          axis.title,
          '时间轴名称',
          (value) => {
            store.setAxisTitle(axisId, value, 'panel');
            notifyEdited();
          },
          'axis-title'
        )
      ),
      h(
        'p',
        { class: 'panel-hint' },
        `${axis.nodes.length} 个顶层节点 · 所在页面：${page.title}`
      ),
      h('div', { class: 'panel-section' }, [
        h(
          'button',
          {
            class: 'btn btn-small',
            type: 'button',
            onclick: () => {
              store.addNodeToAxis(axisId);
            },
          },
          '＋ 在末尾新增节点'
        ),
      ]),
      h('div', { class: 'panel-footer' }, [
        h(
          'button',
          {
            class: 'btn btn-small',
            type: 'button',
            disabled: index === 0,
            onclick: () => {
              store.moveAxis(axisId, index - 1);
            },
          },
          '上移'
        ),
        h(
          'button',
          {
            class: 'btn btn-small',
            type: 'button',
            disabled: index === page.axes.length - 1,
            onclick: () => {
              store.moveAxis(axisId, index + 1);
            },
          },
          '下移'
        ),
        h(
          'button',
          {
            class: 'btn btn-small btn-danger',
            type: 'button',
            disabled: onlyOneAxis,
            title: onlyOneAxis ? '每个页面至少保留一条时间轴' : '',
            onclick: () => hooks.onDeleteAxis(axisId),
          },
          '删除时间轴'
        ),
      ]),
    ];
  }

  function assetSummary(): HTMLElement {
    const project = store.project;
    const ids = Object.keys(project.assets);
    const embedded = ids.filter((id) => project.assets[id]?.mode === 'embed');
    const pathOnly = ids.filter((id) => project.assets[id]?.mode === 'path');
    const missing = assets.missingIds(project);
    const linkedPath = pathOnly.filter((id) => assets.has(id));

    return h('div', { class: 'panel-section' }, [
      h('div', { class: 'panel-section-head' }, [
        h('span', { class: 'field-label' }, `素材（${ids.length}）`),
      ]),
      h(
        'p',
        { class: 'panel-hint' },
        `嵌入 ${embedded.length} 个，约 ${formatSize(assets.embeddedSize(project))}；仅路径 ${pathOnly.length} 个` +
          (missing.length > 0 ? `，其中 ${missing.length} 个未关联` : '')
      ),
      h('div', { class: 'panel-actions' }, [
        missing.length > 0
          ? h(
              'button',
              {
                class: 'btn btn-small',
                type: 'button',
                onclick: () => hooks.onRequestRelinkAssets(),
              },
              '重新关联缺失素材'
            )
          : null,
        linkedPath.length > 0
          ? h(
              'button',
              {
                class: 'btn btn-small',
                type: 'button',
                title: '把本次会话里已关联的路径素材写进项目包',
                onclick: () => hooks.onRequestEmbedPathAssets(linkedPath),
              },
              `把 ${linkedPath.length} 个路径素材嵌入项目`
            )
          : null,
      ]),
    ]);
  }

  function projectPanel(): DomChild[] {
    const page = store.activePage();
    const totalAxes = store.project.pages.reduce((sum, p) => sum + p.axes.length, 0);
    const onlyOnePage = store.project.pages.length <= 1;

    return [
      h('h2', { class: 'panel-title' }, '项目'),
      field(
        '项目名',
        textInput(
          store.project.meta.title,
          '未命名项目',
          (value) => {
            store.setProjectTitle(value, 'panel');
            notifyEdited();
          },
          'project-title'
        )
      ),
      field(
        '当前页面',
        textInput(
          page.title,
          '页面名称',
          (value) => {
            store.setPageTitle(page.id, value, 'panel');
            notifyEdited();
          },
          'page-title'
        )
      ),
      h(
        'p',
        { class: 'panel-hint' },
        `共 ${store.project.pages.length} 页、${totalAxes} 条时间轴、${store.nodeCount()} 个节点。在左侧选中节点或时间轴，可在这里编辑它的内容。右键节点有更多操作。`
      ),
      assetSummary(),
      h('div', { class: 'panel-footer' }, [
        h(
          'button',
          {
            class: 'btn btn-small',
            type: 'button',
            onclick: () => {
              store.addPage();
            },
          },
          '＋ 新页面'
        ),
        h(
          'button',
          {
            class: 'btn btn-small btn-danger',
            type: 'button',
            disabled: onlyOnePage,
            title: onlyOnePage ? '至少保留一个页面' : '',
            onclick: () => hooks.onDeletePage(page.id),
          },
          '删除当前页面'
        ),
      ]),
    ];
  }

  function render(): void {
    const { selection } = store;
    const validIds = selection.nodeIds.filter((id) => Boolean(store.findNode(id)));
    let parts: DomChild[];

    if (validIds.length > 1) {
      draftLink = null;
      parts = multiPanel(validIds);
    } else if (selection.nodeId) {
      const node = store.findNode(selection.nodeId);
      if (node) {
        if (draftLink && draftLink.nodeId !== node.id) {
          draftLink = null;
        }
        parts = nodePanel(node);
      } else {
        draftLink = null;
        parts = projectPanel();
      }
    } else if (selection.axisId && store.findAxis(selection.axisId)) {
      draftLink = null;
      parts = axisPanel(selection.axisId);
    } else {
      draftLink = null;
      parts = projectPanel();
    }

    clear(panelEl);
    panelEl.appendChild(h('div', { class: 'panel-inner' }, parts));
  }

  return { render };
}
