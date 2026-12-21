import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../../src/core/store/store.ts';
import { readZip, toBytes } from '../../src/core/zip/zip.ts';
import {
  applyMarkdownImportToStore,
  buildMarkdownExport,
  collectMediaRefs,
  createSlugger,
  escapeMarkdownBody,
  expandExportSelectionForLinks,
  exportMarkdown,
  inspectMarkdownZipEntries,
  parseMarkdown,
  precheckMarkdownExport,
  prepareMarkdownImport,
  safeMdName,
  unescapeMarkdownBody,
} from '../../src/core/markdown/index.ts';

describe('unit-markdown: 纯 Markdown 导出、链接预检、三级包识别与导入往返 (R-11.1 ~ R-11.4)', () => {
  it('锚点生成、重名加 -1/-2、安全文件名（含 Windows 保留名）与正文结构字符无损转义', () => {
    const slugger = createSlugger();
    assert.equal(slugger.next('第一章：开端 & 伏笔！'), '第一章开端-伏笔');
    assert.equal(slugger.next('第一章：开端 & 伏笔！'), '第一章开端-伏笔-1');
    assert.equal(slugger.next('第一章：开端 & 伏笔！'), '第一章开端-伏笔-2');
    assert.equal(slugger.next('???'), 'section');

    assert.equal(safeMdName('CON', '默认'), '_CON');
    assert.equal(safeMdName('a/b:c*d?.md', '默认').includes('/'), false);

    const trickyBody = [
      '# 这不是标题',
      '> 时刻：这不是时刻字段',
      '![这不是媒体](fake.png)',
      '```js',
      '# 围栏里的井号',
      '```',
      '- 普通列表项',
    ].join('\n');
    const escaped = escapeMarkdownBody(trickyBody);
    assert.ok(!/^# /m.test(escaped), '转义后行首不应裸露 ATX 标题 #');
    assert.equal(unescapeMarkdownBody(escaped), trickyBody);
  });

  it('四种导出形态（单轴无媒体 .md、单轴有媒体 .zip、页面级 .zip、项目级 .zip）与第 7 层降级', async () => {
    const s = createStore();
    s.setProjectTitle('史诗项目');
    const p1 = s.activePage().id;
    s.setPageTitle(p1, '第一卷');
    const ax1 = s.activePage().axes[0]!.id;
    s.setAxisTitle(ax1, '主线');

    // 建 7 层嵌套树测试 H1-H6 与第 7 层降级为 H6 正文
    let cur = s.addNodeToAxis(ax1)!;
    s.setField(cur, 'title', '第1层');
    s.setField(cur, 'time', '2026-01-01');
    s.setField(cur, 'body', '# 正文里的井号不会变标题');
    for (let d = 2; d <= 7; d++) {
      cur = s.addChild(cur)!;
      s.setField(cur, 'title', `第${d}层`);
      if (d === 7) s.setField(cur, 'body', '深层降级正文');
    }

    // 1. 单轴无媒体 -> 单个 .md，不含任何 HTML
    const singleMd = buildMarkdownExport(s.project, [ax1]);
    assert.equal(singleMd.kind, 'md');
    if (singleMd.kind === 'md') {
      assert.equal(singleMd.fileName, '主线.md');
      assert.ok(!/<a\b|<!--/.test(singleMd.text), '纯 Markdown 不得含 HTML');
      assert.ok(singleMd.text.includes('###### 第6层'));
      assert.ok(!singleMd.text.includes('####### '), '不应出现 7 个井号');
      assert.ok(singleMd.text.includes('**第7层**'), '第 7 层应加粗降级进 H6 正文');
    }

    // 2. 给第 1 层加一张嵌入图片 -> 单轴有媒体 -> 根目录 md + assets/ 的 zip
    const rootNodeId = s.activePage().axes[0]!.nodes[0]!;
    const fakePng = toBytes('PNG_BINARY_DATA');
    const { id: assetId } = s.addAsset(
      { name: 'cover.png', mime: 'image/png', mode: 'embed' },
      rootNodeId
    );
    s.setMediaCaption(rootNodeId, 0, '封面图注');

    const singleWithMedia = await exportMarkdown(s.project, [ax1], (id) =>
      id === assetId ? fakePng : null
    );
    assert.equal(singleWithMedia.kind, 'zip');
    if (singleWithMedia.kind === 'zip') {
      assert.equal(singleWithMedia.fileName, '主线.zip');
      const unzipped = await readZip(singleWithMedia.bytes);
      assert.ok(unzipped.some((e) => e.name === '主线.md'));
      assert.ok(unzipped.some((e) => e.name.startsWith('assets/')));
      assert.equal(inspectMarkdownZipEntries(unzipped).level, 'axis');
    }

    // 3. 同页加第二条时间轴 -> 页面级 zip
    const ax2 = s.addAxis(p1, '支线')!;
    const nAx2 = s.addNodeToAxis(ax2)!;
    s.setField(nAx2, 'title', '支线起点');
    const pageExport = await exportMarkdown(s.project, [ax1, ax2], (id) =>
      id === assetId ? fakePng : null
    );
    assert.equal(pageExport.kind, 'zip');
    if (pageExport.kind === 'zip') {
      assert.equal(pageExport.fileName, '第一卷.zip');
      const unzipped = await readZip(pageExport.bytes);
      assert.equal(inspectMarkdownZipEntries(unzipped).level, 'page');
    }

    // 4. 新增第二页并跨页导出 -> 项目级 zip
    const p2 = s.addPage('第二卷');
    const ax3 = s.findPage(p2)!.axes[0]!.id;
    s.setAxisTitle(ax3, '终章');
    const nAx3 = s.addNodeToAxis(ax3)!;
    s.setField(nAx3, 'title', '大结局');
    // 跨页链接：第一卷主线 -> 第二卷终章大结局
    s.addLink(rootNodeId, { type: 'node', target: nAx3, label: '直达结局' });

    // 范围外链接预检：只勾 ax1 时，应检出指向 ax3 的范围外链接，且支持一键扩展把 ax3 加入
    const pre = precheckMarkdownExport(s.project, [ax1]);
    assert.equal(pre.warnings.length, 1);
    assert.equal(pre.warnings[0]?.resolvableByExpanding, true);
    const expanded = expandExportSelectionForLinks(s.project, [ax1]);
    assert.ok(expanded.axisIds.includes(ax3));
    assert.equal(expanded.warnings.length, 0);

    // 指向未归类节点的链接无法靠扩轴解决
    const unfiledNode = s.addUnfiled(p1)!;
    s.setField(unfiledNode, 'title', '草稿碎片');
    s.addLink(nAx2, { type: 'node', target: unfiledNode, label: '看未归类' });
    const preUnfiled = precheckMarkdownExport(s.project, [ax2]);
    assert.equal(preUnfiled.unresolvableWarnings.length, 1);

    // 完整跨页导出 -> 导入往返验证
    const projExport = await exportMarkdown(s.project, [ax1, ax3], (id) =>
      id === assetId ? fakePng : null
    );
    assert.equal(projExport.kind, 'zip');
    if (projExport.kind === 'zip') {
      const entries = await readZip(projExport.bytes);
      const source = inspectMarkdownZipEntries(entries);
      assert.equal(source.level, 'project');
      const prepared = prepareMarkdownImport(source);

      const targetStore = createStore(); // 初始空白页
      assert.equal(targetStore.isInitialBlank(), true);
      const applied = applyMarkdownImportToStore(targetStore, prepared, { mode: 'append' });
      assert.equal(targetStore.project.pages.length, 2, '初始空白页追加导入应直接替换空白页而非多留一页空页');
      assert.equal(applied.embeddedAssets.size, 1);

      // 验证跨页节点链接在重生成全新 ID 后仍然精确接上！
      const importedP1Root = targetStore.project.pages[0]!.axes[0]!.nodes[0]!;
      const importedP2Target = targetStore.project.pages[1]!.axes[0]!.nodes[0]!;
      assert.notEqual(importedP1Root, rootNodeId);
      assert.equal(
        targetStore.findNode(importedP1Root)?.links[0]?.target,
        importedP2Target,
        '导入后跨页相对锚点链接必须重映射到新节点 ID'
      );

      // 一步撤销回初始空白页
      assert.ok(targetStore.undo());
      assert.equal(targetStore.isInitialBlank(), true);
    }
  });

  it('普通 Markdown 解析：忽略代码围栏内 #、前言节点、跳级标题挂最近上级、独立媒体行二选一策略', () => {
    const md = [
      '这是第一个标题之前的前言段落。',
      '',
      '# 顶层章节',
      '',
      '```markdown',
      '# 代码块里的假标题',
      '![代码块里的假图片](code.png)',
      '```',
      '',
      '![独立插图](diagram.png)',
      '',
      '#### 跳级子标题',
      '',
      '正文内容。',
    ].join('\n');

    const mediaRefs = collectMediaRefs(md);
    assert.equal(mediaRefs.length, 1, '代码块外的独立图片行应被检出，代码块内的应忽略');
    assert.equal(mediaRefs[0]?.dest, 'diagram.png');

    const parsed = parseMarkdown(md, { extractBodyMedia: true });
    assert.equal(parsed.nodes.length, 2, '应包含「前言」与「顶层章节」两个顶层节点');
    assert.equal(parsed.nodes[0]?.title, '前言');
    assert.equal(parsed.nodes[1]?.title, '顶层章节');
    assert.equal(parsed.nodes[1]?.children[0]?.title, '跳级子标题');

    // 策略 A：降级为普通正文
    const downgraded = prepareMarkdownImport(
      {
        level: 'axis',
        title: '笔记',
        pages: [{ title: '默认页', axes: [{ title: '笔记', path: '笔记.md', text: md, assets: {} }] }],
        warnings: [],
      },
      { bodyMedia: true, mediaStrategy: 'downgrade' }
    );
    assert.equal(Object.keys(downgraded.assets).length, 0);

    // 策略 B：提供本地文件字节按文件名匹配导入为 embed 素材
    const matched = prepareMarkdownImport(
      {
        level: 'axis',
        title: '笔记',
        pages: [{ title: '默认页', axes: [{ title: '笔记', path: '笔记.md', text: md, assets: {} }] }],
        warnings: [],
      },
      {
        bodyMedia: true,
        mediaStrategy: 'embed',
        mediaFiles: {
          'diagram.png': { name: 'diagram.png', bytes: toBytes('IMG'), mime: 'image/png' },
        },
      }
    );
    assert.equal(matched.embeddedAssets.size, 1);
  });
});
