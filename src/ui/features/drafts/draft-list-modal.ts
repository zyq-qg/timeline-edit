import { formatTime } from '../../../core/index.ts';
import type { DraftBackupRecord, DraftRecord } from '../../../platform/draft-db.ts';
import { clear, h } from '../../dom.ts';
import type { DraftSession } from './draft-session.ts';

export interface DraftListModalController {
  openDraftsModal(): Promise<string | null>;
  refreshList(statusMessage?: string): void;
}

function statusOf(rec: DraftRecord, isCurrent: boolean): string {
  if (isCurrent) {
    return rec.manual && !rec.dirty ? '当前 · 已保存草稿' : '当前 · 有未保存的改动';
  }
  if (rec.manual) {
    return rec.dirty ? '有未保存的改动' : '已保存草稿';
  }
  return '自动草稿（临时）';
}

function renderBackupBar(
  backup: DraftBackupRecord,
  onRestoreBackup: () => void
): HTMLElement {
  return h('div', { class: 'draft-backup', 'data-role': 'writeback-backup' }, [
    h(
      'span',
      { class: 'draft-backup-text' },
      `上次写回本地前的备份：${backup.fileName || '本地项目'} · ${formatTime(backup.at, true)}`
    ),
    h(
      'button',
      {
        class: 'btn btn-small',
        type: 'button',
        'data-action': 'restore-backup',
        title: '把本地 zip 还原为上次写回前的内容，并恢复当时的草稿记录',
        onclick: onRestoreBackup,
      },
      '恢复备份'
    ),
  ]);
}

/**
 * 草稿列表弹窗控制器：单实例防重入，自动跟随会话手动保存事件原地刷新。
 */
export function createDraftListModal(session: DraftSession): DraftListModalController {
  const { db, dialog, merge } = session;

  let listBox: HTMLElement | null = null;
  let closeActive: ((val: string | null) => void) | null = null;
  let renderSeq = 0;

  async function renderList(box: HTMLElement): Promise<void> {
    const body = box.querySelector<HTMLElement>('.drafts-body');
    if (!body) return;

    const seq = ++renderSeq;
    const [records, backup] = await Promise.all([db.list(), db.getBackup()]);
    // 弹窗已关闭或已有更新的刷新请求在先，忽略过期结果
    if (!document.body.contains(box) || seq !== renderSeq) return;

    clear(body);

    const backupHandler = (): void => {
      void merge.restoreLatestBackup().then((ok) => {
        if (ok && document.body.contains(box)) {
          void renderList(box);
        }
      });
    };

    if (records.length === 0) {
      body.appendChild(
        h(
          'div',
          { class: 'drafts-empty' },
          '还没有保存过草稿。点「保存当前为草稿」把现在的项目存进这里；改动后也会自动留一份临时草稿，用来在崩溃或误关页面后恢复。'
        )
      );
      if (backup) {
        body.appendChild(renderBackupBar(backup, backupHandler));
      }
      return;
    }

    const list = h('ul', { class: 'drafts-list' });
    for (const rec of records) {
      const isCurrent = rec.key === session.currentKey;
      const title = rec.title || '未命名项目';
      const metaParts = [`最后修改 ${formatTime(rec.updatedAt, true)}`];
      if (rec.manual && rec.savedAt) {
        const kindText = rec.savedKind === 'file' ? '上次存为文件 ' : '上次存为草稿 ';
        metaParts.push(`${kindText}${formatTime(rec.savedAt, true)}`);
      }
      if (rec.fileName) {
        metaParts.push(`${rec.fileHandle ? '本地文件 ' : ''}${rec.fileName}`);
      }

      const restoreBtn = h(
        'button',
        {
          class: 'btn btn-small',
          type: 'button',
          disabled: isCurrent,
          title: isCurrent ? '当前正在编辑这份草稿' : '恢复这份草稿到编辑区',
          onclick: () => {
            void handleRestore(rec, box);
          },
        },
        '恢复'
      );

      const deleteBtn = h(
        'button',
        {
          class: 'btn btn-small btn-danger',
          type: 'button',
          onclick: () => {
            void handleDelete(rec, box);
          },
        },
        '删除'
      );

      list.appendChild(
        h(
          'li',
          {
            class:
              `draft-item${isCurrent ? ' is-current' : ''}` +
              (rec.manual ? ' is-manual' : ' is-temp'),
            'data-draft-key': rec.key,
          },
          [
            h('div', { class: 'draft-main' }, [
              h('div', { class: 'draft-head' }, [
                h('span', { class: 'draft-title' }, title),
                h(
                  'span',
                  { class: `draft-badge${rec.manual ? ' is-manual' : ' is-temp'}` },
                  statusOf(rec, isCurrent)
                ),
              ]),
              h('div', { class: 'draft-meta' }, metaParts.join(' · ')),
            ]),
            h('div', { class: 'draft-actions' }, [restoreBtn, deleteBtn]),
          ]
        )
      );
    }

    body.appendChild(list);
    body.appendChild(
      h(
        'p',
        { class: 'dialog-hint drafts-foot' },
        '草稿只存文字和结构（不含图片 / 视频 / 音频本身），只保存在这个浏览器里；恢复后缺失的素材需要重新关联。'
      )
    );
    if (backup) {
      body.appendChild(renderBackupBar(backup, backupHandler));
    }
  }

  function refreshList(statusMessage?: string): void {
    if (!listBox || !document.body.contains(listBox)) return;
    if (statusMessage !== undefined) {
      const status = listBox.querySelector<HTMLElement>('.drafts-status');
      if (status) status.textContent = statusMessage;
    }
    void renderList(listBox);
  }

  async function handleRestore(rec: DraftRecord, box: HTMLElement): Promise<void> {
    const ok = await session.restore(rec);
    if (!ok) return;
    if (document.body.contains(box) && closeActive) {
      closeActive('restored');
    } else if (document.body.contains(box)) {
      void renderList(box);
    }
  }

  async function handleDelete(rec: DraftRecord, box: HTMLElement): Promise<void> {
    const isCurrent = rec.key === session.currentKey;
    const title = rec.title || '未命名项目';
    const detail = h('div', { class: 'drafts-confirm-detail' }, [
      h('p', { class: 'dialog-text' }, `「${title}」的草稿会被永久删除，无法恢复。`),
      h(
        'p',
        { class: 'dialog-hint' },
        isCurrent
          ? '这是当前正在编辑的草稿：编辑区里的内容不会丢，但会变成「尚未保存」；在你继续修改之前，不会自动重新生成草稿。'
          : '其它草稿和当前编辑区的内容不受影响。'
      ),
    ]);

    const confirmed = await dialog.open<boolean>({
      title: '删除这份草稿？',
      content: detail,
      actions: [
        { label: '取消', value: false },
        { label: '删除草稿', value: true, danger: true },
      ],
      dismissValue: false,
    });

    if (!confirmed) return;
    await session.remove(rec);
    if (document.body.contains(box)) {
      const closeBtn = box.querySelector<HTMLElement>('.dialog-actions .btn');
      if (closeBtn) {
        try {
          closeBtn.focus();
        } catch {
          // 忽略焦点异常
        }
      }
      void renderList(box);
    }
  }

  async function openDraftsModal(): Promise<string | null> {
    if (listBox) return null;

    const content = h('div', { class: 'drafts-wrap' }, [
      h('div', { class: 'drafts-top' }, [
        h(
          'p',
          { class: 'dialog-hint drafts-lead' },
          '草稿存在这个浏览器里，不生成 zip 文件。同一项目只保留一份草稿；主动保存后它会一直留着，直到你删除它。'
        ),
        h(
          'button',
          {
            class: 'btn btn-primary',
            type: 'button',
            'data-action': 'save-draft',
            title: '把当前项目立刻存成草稿（不打包、不下载）',
            onclick: () => {
              void session.saveManual();
            },
          },
          '保存当前为草稿'
        ),
      ]),
      h('div', { class: 'drafts-status', role: 'status', 'aria-live': 'polite' }),
      h('div', { class: 'drafts-body' }, '正在读取草稿…'),
    ]);

    const unsubscribeSaved = session.onManualSaved((record) => {
      refreshList(`草稿已保存于 ${formatTime(record.savedAt)}`);
    });

    try {
      return await dialog.open<string | null>({
        title: '草稿',
        className: 'dialog-drafts',
        wide: true,
        content,
        actions: [{ label: '关闭', value: null }],
        dismissValue: null,
        onOpen: (box, close) => {
          listBox = box;
          closeActive = close;
          void renderList(box);
        },
      });
    } finally {
      unsubscribeSaved();
      listBox = null;
      closeActive = null;
    }
  }

  return {
    openDraftsModal,
    refreshList,
  };
}
