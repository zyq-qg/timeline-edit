import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../../src/core/store/store.ts';
import { excerpt, keywords, searchNodes } from '../../src/core/search/search.ts';
import {
  applyParsedOutlineToStore,
  classifyPasteText,
  encodeNodeClipMarker,
} from '../../src/core/paste/parse-paste.ts';
import {
  SHORTCUT_ACTIONS,
  comboFromEvent,
  defaultShortcutBindings,
  matchShortcutAction,
  normalizeCombo,
  validateShortcutBinding,
} from '../../src/core/settings/shortcuts.ts';
import {
  InvalidSettingsError,
  MAX_FONTS,
  MAX_FONT_BYTES,
  computePrintTypographyPt,
  defaultAppSettings,
  normalizeAppSettings,
  parseAppSettingsJson,
  serializeAppSettings,
} from '../../src/core/settings/settings.ts';

describe('unit-core (part 2): 搜索、粘贴五级分流、27 项快捷键与设置校验 (R-03.5, R-07.4, R-13.1~13.3)', () => {
  it('searchNodes：多关键词跨字段 AND、当前页优先、字段权重排序与上下文摘要', () => {
    const s = createStore();
    const p1 = s.activePage().id;
    const ax1 = s.activePage().axes[0]!.id;

    const nBody = s.addNodeToAxis(ax1)!;
    s.setField(nBody, 'title', '普通节点');
    s.setField(nBody, 'body', '这里提到了开场灯光与地板材质细节');

    const nTitle = s.addNodeToAxis(ax1)!;
    s.setField(nTitle, 'title', '开场镜头');
    s.setField(nTitle, 'time', '09:30 地板机位');

    const p2 = s.addPage('第二页');
    const ax2 = s.findPage(p2)!.axes[0]!.id;
    const nOtherPage = s.addNodeToAxis(ax2)!;
    s.setField(nOtherPage, 'title', '开场 地板 全在标题里');

    // 切回第一页：当前页结果必须排在其他页之前；同在第一页时标题+时刻命中 (0+20=20) 排在仅正文命中 (40) 之前
    s.setActivePage(p1);
    const hits = searchNodes(s.content, p1, '开场  地板', { scope: 'all' });
    assert.equal(hits.length, 3);
    assert.equal(hits[0]?.nodeId, nTitle, '当前页标题+时刻跨字段组合命中应排第一');
    assert.equal(hits[1]?.nodeId, nBody, '当前页正文命中应排第二');
    assert.equal(hits[2]?.nodeId, nOtherPage, '非当前页即使标题全命中也排在当前页之后');

    const pageOnlyHits = searchNodes(s.content, p1, '开场 地板', { scope: 'page' });
    assert.equal(pageOnlyHits.length, 2);

    const ex = excerpt('前缀文字'.repeat(10) + '核心关键词位置' + '后缀文字'.repeat(20), keywords('关键词'));
    assert.ok(ex.includes('核心关键词'));
    assert.ok(ex.startsWith('…'));
  });

  it('classifyPasteText & applyParsedOutlineToStore：五级文本分流与大纲单步撤销建树', () => {
    // 1. 节点剪贴板标记
    const marker = encodeNodeClipMarker(['nd_1', 'nd_2']);
    const cNodes = classifyPasteText(marker);
    assert.equal(cNodes.kind, 'nodes');
    if (cNodes.kind === 'nodes') assert.deepEqual(cNodes.ids, ['nd_1', 'nd_2']);

    // 2. 网址（含裸域名自动补 https://，排除盘符路径）
    const cUrl1 = classifyPasteText('  https://example.com/a/b  ');
    assert.deepEqual(cUrl1, { kind: 'url', url: 'https://example.com/a/b' });
    const cUrl2 = classifyPasteText('docs.example.org/guide');
    assert.deepEqual(cUrl2, { kind: 'url', url: 'https://docs.example.org/guide' });

    // 3. 本地文件路径（Windows 盘符 / UNC / Unix）
    assert.deepEqual(classifyPasteText('D:\\素材\\分镜01.pdf'), {
      kind: 'path',
      path: 'D:\\素材\\分镜01.pdf',
    });
    assert.deepEqual(classifyPasteText('\\\\nas-server\\share\\clip.mp4'), {
      kind: 'path',
      path: '\\\\nas-server\\share\\clip.mp4',
    });
    assert.deepEqual(classifyPasteText('/Users/demo/notes.md'), {
      kind: 'path',
      path: '/Users/demo/notes.md',
    });

    // 4. 缩进大纲（混合半角空格、全角空格、Tab 与列表前缀） vs 普通多行段落
    const plainParagraph = classifyPasteText('第一段普通文字\n第二段没有缩进也没有列表符号');
    assert.equal(plainParagraph.kind, 'text', '无缩进无列表符的多行普通段落不得误判为大纲');

    const outlineText = [
      '- 第一幕',
      '  - 场次 A',
      '\t- 镜头 1',
      '\u3000- 场次 B',
      '- 第二幕',
    ].join('\n');
    const cOutline = classifyPasteText(outlineText);
    assert.equal(cOutline.kind, 'outline');

    const s = createStore();
    const ax = s.activePage().axes[0]!.id;
    const host = s.addNodeToAxis(ax)!;
    s.setField(host, 'title', '宿主');
    s.markSaved('file');

    if (cOutline.kind === 'outline') {
      const res = applyParsedOutlineToStore(s, host, cOutline.rows);
      assert.equal(res.count, 5);
      const hostNode = s.findNode(host)!;
      assert.equal(hostNode.children.length, 2, '宿主下应挂第一幕、第二幕两个一级子节点');
      const act1 = s.findNode(hostNode.children[0]!)!;
      assert.equal(act1.title, '第一幕');
      assert.equal(act1.children.length, 2, '第一幕下应挂场次 A、场次 B');
      const sceneA = s.findNode(act1.children[0]!)!;
      assert.equal(sceneA.children.length, 1, '场次 A 下应挂镜头 1');

      // 整批大纲必须一步撤销干净
      assert.equal(s.undo(), '粘贴大纲');
      assert.equal(s.findNode(host)!.children.length, 0);
      assert.equal(s.isDirty(), false);
    }
  });

  it('shortcuts：27 项命令、别名兼容、保留键黑名单、风险提示与冲突检测', () => {
    assert.equal(SHORTCUT_ACTIONS.length, 27);
    const bindings = defaultShortcutBindings();

    // Ctrl++ 归一到 Ctrl+=；Ctrl+F 作为 search.open 别名；Ctrl+Shift+Z 作为 edit.redo 别名
    assert.equal(normalizeCombo('ctrl++'), 'Ctrl+=');
    assert.equal(
      comboFromEvent({ key: '+', ctrlKey: true, shiftKey: true }),
      'Ctrl+='
    );
    assert.equal(
      matchShortcutAction({ key: 'f', ctrlKey: true }, bindings),
      'search.open'
    );
    assert.equal(
      matchShortcutAction({ key: 'Z', ctrlKey: true, shiftKey: true }, bindings),
      'edit.redo'
    );

    // 浏览器保留键拒绝
    const reserved = validateShortcutBinding('project.open', 'Ctrl+W', bindings);
    assert.equal(reserved.ok, false);
    if (!reserved.ok) assert.equal(reserved.code, 'reserved');

    // 全局命令不允许单键
    const noMod = validateShortcutBinding('project.save', 'S', bindings);
    assert.equal(noMod.ok, false);
    if (!noMod.ok) assert.equal(noMod.code, 'modifier');

    // 画布命令允许单键
    const singleKeyOk = validateShortcutBinding('node.addAfter', 'Space', bindings);
    assert.equal(singleKeyOk.ok, true);

    // 冲突检测与风险标注
    const conflict = validateShortcutBinding('project.open', 'Ctrl+S', bindings);
    assert.equal(conflict.ok, false);
    if (!conflict.ok) {
      assert.equal(conflict.code, 'conflict');
      assert.equal(conflict.conflictAction, 'project.save');
    }

    const risky = validateShortcutBinding('project.new', 'Ctrl+N', bindings);
    assert.equal(risky.ok, true);
    if (risky.ok) assert.equal(risky.risky, true);
  });

  it('settings：四角色排版夹紧、打印 pt 比例换算、字体上限过滤与 INVALID_SETTINGS 保护', () => {
    const def = defaultAppSettings();
    const ptDef = computePrintTypographyPt(def.typography.roles);
    assert.equal(ptDef.title, '11.50pt');
    assert.equal(ptDef.body, '11.00pt');
    assert.equal(ptDef.time, '9.50pt');

    // 坏 JSON 必须抛 InvalidSettingsError (code === 'INVALID_SETTINGS')
    assert.throws(
      () => parseAppSettingsJson('{ broken json '),
      (err: unknown) => err instanceof InvalidSettingsError && err.code === 'INVALID_SETTINGS'
    );
    assert.throws(
      () => parseAppSettingsJson('[]'),
      (err: unknown) => err instanceof InvalidSettingsError && err.code === 'INVALID_SETTINGS'
    );

    // 超界排版参数自动夹紧，非法或超量字体被过滤
    const manyFonts = Array.from({ length: MAX_FONTS + 10 }, (_, i) => ({
      id: `ft_${i}`,
      file: `f_${i}.ttf`,
      name: `字体${i}`,
      format: 'ttf',
      size: i === 0 ? MAX_FONT_BYTES + 1 : 1024, // 第 0 个超 30MB 应被剔除
      hash: `hash_${i}`,
      createdAt: '2026-12-20T00:00:00.000Z',
    }));

    const norm = normalizeAppSettings({
      typography: {
        roles: {
          ui: { fontId: 'ft_not_exist', size: 2, weight: 9999, lineHeight: 0.2 },
          title: { fontId: 'ft_1', size: 28, weight: 700, lineHeight: 1.5 },
        },
      },
      fonts: [
        { id: 'ft_bad_path', file: '../evil.ttf', name: '坏路径', format: 'ttf', size: 100, hash: 'h' },
        ...manyFonts,
      ],
      onboarding: { helpSeen: true },
    });

    assert.equal(norm.typography.roles.ui.size, 8);
    assert.equal(norm.typography.roles.ui.weight, 900);
    assert.equal(norm.typography.roles.ui.lineHeight, 1);
    assert.equal(norm.typography.roles.title.size, 28);
    assert.equal(norm.fonts.length, MAX_FONTS);
    assert.equal(norm.fonts.some((f) => f.id === 'ft_0'), false, '超过 30MB 的字体条目应被拒绝');
    assert.equal(norm.fonts.some((f) => f.id === 'ft_bad_path'), false, '含路径穿越的字体条目应被拒绝');
    assert.equal(norm.onboarding.helpSeen, true);

    const ptDouble = computePrintTypographyPt(norm.typography.roles);
    assert.equal(ptDouble.title, '23.00pt', '标题字号翻倍 (28/14) 时打印 pt 应等比翻倍为 23.00pt');

    const roundtrip = parseAppSettingsJson(serializeAppSettings(norm));
    assert.equal(roundtrip.typography.roles.title.size, 28);
  });
});
