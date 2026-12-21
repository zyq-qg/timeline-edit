/* 第 4 阶段 E2E：Markdown 导出选区联动、范围外链接预检、多级导入与全功能往返。
 *   node tests/e2e/e2e-markdown.ts
 *   node tests/e2e/e2e-markdown.ts --section=export,precheck,import,roundtrip
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch, sleep, type CdpBrowser, type CdpPage } from '../harness/cdp.ts';
import {
  attachBrowser,
  createSuite,
  DIST_INDEX_URL,
  DOWNLOADS_DIR,
  makePng,
  type BrowserHelper,
} from '../harness/helpers.ts';

interface DialogSnapshot {
  title: string;
  text: string;
  buttons: string[];
}

interface CrossPageIds {
  page1: string;
  page2: string;
  axis1: string;
  axis2: string;
  a: string;
  b: string;
  c: string;
}

const DOWNLOAD_SUBDIR = path.join(DOWNLOADS_DIR, 'markdown');

function clearDownloadDir(): void {
  fs.mkdirSync(DOWNLOAD_SUBDIR, { recursive: true });
  for (const name of fs.readdirSync(DOWNLOAD_SUBDIR)) {
    try {
      fs.rmSync(path.join(DOWNLOAD_SUBDIR, name), { recursive: true, force: true });
    } catch {
      /* 忽略清理异常 */
    }
  }
}

async function waitDownload(
  pattern: RegExp,
  timeout = 6000,
): Promise<{ name: string; bytes: Buffer }> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const files = fs
      .readdirSync(DOWNLOAD_SUBDIR)
      .filter((f) => pattern.test(f) && !f.endsWith('.crdownload'));
    const first = files[0];
    if (first) {
      const fullPath = path.join(DOWNLOAD_SUBDIR, first);
      try {
        const sizeBefore = fs.statSync(fullPath).size;
        await sleep(80);
        if (fs.statSync(fullPath).size === sizeBefore && sizeBefore > 0) {
          return { name: first, bytes: fs.readFileSync(fullPath) };
        }
      } catch {
        /* 浏览器仍在落盘 */
      }
    }
    if (Date.now() > deadline) {
      throw new Error(
        `等待下载超时：${String(pattern)}，目录内容：${fs.readdirSync(DOWNLOAD_SUBDIR).join(', ')}`,
      );
    }
    await sleep(60);
  }
}

async function waitForAppReady(page: CdpPage, hlp: BrowserHelper): Promise<void> {
  await hlp.waitFor('!!(window.TL && TL.readyPromise)', 'TL 初始化', 8000);
  await page.evaluate('await TL.readyPromise; return true;');
  await sleep(60);
}

async function resetApp(page: CdpPage): Promise<void> {
  await page.evaluate(
    `TL.controller.dialog.closeAll();` +
      `await new Promise((r) => setTimeout(r, 40));` +
      `TL.drafts.cancelPending();` +
      `await TL.draftDb.clearAll();` +
      `await TL.draftDb.clearBackup();` +
      `TL.drafts.resetSession();` +
      `TL.draftDb.setMuted(true);` +
      `TL.fsio.reset();` +
      `TL.assets.clear();` +
      `TL.store.reset();` +
      `await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));` +
      `return true;`,
  );
}

async function readDialog(page: CdpPage): Promise<DialogSnapshot | null> {
  return page.evaluate<DialogSnapshot | null>(
    `const boxes = document.querySelectorAll('.overlay');` +
      `const box = boxes[boxes.length - 1];` +
      `if (!box) return null;` +
      `return {` +
      `  title: box.querySelector('.dialog-title')?.textContent ?? '',` +
      `  text: box.textContent ?? '',` +
      `  buttons: Array.from(box.querySelectorAll('.dialog-actions .btn')).map((b) => b.textContent?.trim() ?? ''),` +
      `};`,
  );
}

async function clickDialogBtn(page: CdpPage, label: string): Promise<void> {
  await page.evaluate(
    `const boxes = document.querySelectorAll('.overlay');` +
      `const box = boxes[boxes.length - 1];` +
      `if (!box) throw new Error('当前没有弹窗');` +
      `const btns = Array.from(box.querySelectorAll('.dialog-actions .btn'));` +
      `const target = btns.find((b) => (b.textContent?.trim() ?? '') === ${JSON.stringify(label)});` +
      `if (!target) throw new Error('弹窗找不到按钮：' + ${JSON.stringify(label)} + '，现有：' + btns.map((b) => b.textContent?.trim()).join('/'));` +
      `if (target.disabled) throw new Error('弹窗按钮处于禁用态：' + ${JSON.stringify(label)});` +
      `target.click();` +
      `return true;`,
  );
  await sleep(80);
}

async function openExportModalViaTopbar(page: CdpPage, hlp: BrowserHelper): Promise<void> {
  await hlp.click('#btn-markdown');
  await hlp.waitFor(
    'document.querySelector(".overlay .dialog-title")?.textContent === "Markdown"',
    'Markdown 入口弹窗',
  );
  await clickDialogBtn(page, '导出 Markdown');
  await hlp.waitFor(
    'document.querySelector(".overlay .dialog-title")?.textContent === "导出 Markdown"',
    '导出 Markdown 弹窗',
  );
}

async function setupCrossPageProject(
  page: CdpPage,
  withExternalLinks: boolean,
): Promise<CrossPageIds> {
  await resetApp(page);
  return page.evaluate<CrossPageIds>(
    `const s = TL.store;` +
      `s.setProjectTitle('跨页项目');` +
      `const page1 = s.activePage().id;` +
      `s.setPageTitle(page1, '第一页');` +
      `const axis1 = s.activePage().axes[0].id;` +
      `const a = s.addNodeToAxis(axis1);` +
      `s.setField(a, 'title', '甲');` +
      `s.setField(a, 'body', '甲的正文');` +
      `s.setField(a, 'time', '2026-03-01 09:30');` +
      `const b = s.addNodeToAxis(axis1);` +
      `s.setField(b, 'title', '乙');` +
      `s.addLink(a, { type: 'node', target: b, label: '到乙' });` +
      `s.addLink(a, { type: 'web', target: 'https://example.com', label: '网页' });` +
      `const page2 = s.addPage('第二页');` +
      `const axis2 = s.findPage(page2).axes[0].id;` +
      `s.setAxisTitle(axis2, '支线');` +
      `const c = s.addNodeToAxis(axis2);` +
      `s.setField(c, 'title', '丙');` +
      `s.addLink(c, { type: 'node', target: a, label: '回甲' });` +
      (withExternalLinks
        ? `s.addLink(a, { type: 'node', target: c, label: '去丙' });` +
          `s.addLink(a, { type: 'axis', target: axis2, label: '去支线' });`
        : '') +
      `s.setActivePage(page1);` +
      `s.select(null);` +
      `await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));` +
      `return { page1, page2, axis1, axis2, a, b, c };`,
  );
}

async function main(): Promise<void> {
  clearDownloadDir();
  const browser: CdpBrowser = await launch({ downloadPath: DOWNLOAD_SUBDIR });

  try {
    const page = await browser.newPage(DIST_INDEX_URL);
    const suite = createSuite('e2e-markdown');
    const hlp = attachBrowser(browser, page);
    await waitForAppReady(page, hlp);

    /* ================================================================ *
     * 1. export: 入口弹窗、全选/半选/0选禁用、四种导出形态
     * ================================================================ */
    await suite.section('export', async () => {
      await suite.check('顶栏「Markdown」入口弹窗及导出弹窗全选/半选(indeterminate)/0选禁用联动', async () => {
        await resetApp(page);
        const ids = await page.evaluate<{ p1: string; p2: string; ax1: string; ax2: string; ax3: string }>(
          `const s = TL.store;` +
            `const p1 = s.activePage().id;` +
            `const ax1 = s.activePage().axes[0].id;` +
            `const ax2 = s.addAxis(p1, '副轴');` +
            `const p2 = s.addPage('第二页');` +
            `const ax3 = s.findPage(p2).axes[0].id;` +
            `s.setActivePage(p1);` +
            `return { p1, p2, ax1, ax2, ax3 };`,
        );

        await hlp.click('#btn-markdown');
        await hlp.waitFor('!!document.querySelector(".overlay .dialog")', 'Markdown 入口弹窗');
        const entry = await readDialog(page);
        assert.strictEqual(entry?.title, 'Markdown');
        assert.deepStrictEqual(entry?.buttons, ['取消', '导入 Markdown', '导出 Markdown']);

        await clickDialogBtn(page, '导出 Markdown');
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "导出 Markdown"',
          '导出弹窗',
        );

        const initial = await page.evaluate<{
          p1Checked: boolean;
          p1Indeterminate: boolean;
          p2Checked: boolean;
          nextDisabled: boolean;
          hint: string;
        }>(
          `const p1Box = document.querySelector('input[data-page-id=' + ${JSON.stringify(ids.p1)} + ']');` +
            `const p2Box = document.querySelector('input[data-page-id=' + ${JSON.stringify(ids.p2)} + ']');` +
            `const nextBtn = document.querySelector('.overlay .dialog-actions .btn-primary');` +
            `const hints = Array.from(document.querySelectorAll('.overlay .dialog-hint')).map((el) => el.textContent ?? '');` +
            `return {` +
            `  p1Checked: p1Box.checked,` +
            `  p1Indeterminate: p1Box.indeterminate,` +
            `  p2Checked: p2Box.checked,` +
            `  nextDisabled: nextBtn.disabled,` +
            `  hint: hints[0] ?? '',` +
            `};`,
        );
        assert.strictEqual(initial.p1Checked, true);
        assert.strictEqual(initial.p1Indeterminate, false);
        assert.strictEqual(initial.p2Checked, false);
        assert.strictEqual(initial.nextDisabled, false);
        assert.match(initial.hint, /已选 2 条时间轴/);

        // 取消一条时间轴 -> 页面框进入 indeterminate 半选态
        await page.evaluate(
          `document.querySelector('input[data-axis-id=' + ${JSON.stringify(ids.ax1)} + ']').click(); return true;`,
        );
        const partial = await page.evaluate<{
          p1Checked: boolean;
          p1Indeterminate: boolean;
          nextDisabled: boolean;
          hint: string;
        }>(
          `const p1Box = document.querySelector('input[data-page-id=' + ${JSON.stringify(ids.p1)} + ']');` +
            `const nextBtn = document.querySelector('.overlay .dialog-actions .btn-primary');` +
            `const hints = Array.from(document.querySelectorAll('.overlay .dialog-hint')).map((el) => el.textContent ?? '');` +
            `return {` +
            `  p1Checked: p1Box.checked,` +
            `  p1Indeterminate: p1Box.indeterminate,` +
            `  nextDisabled: nextBtn.disabled,` +
            `  hint: hints[0] ?? '',` +
            `};`,
        );
        assert.strictEqual(partial.p1Checked, false);
        assert.strictEqual(partial.p1Indeterminate, true);
        assert.strictEqual(partial.nextDisabled, false);
        assert.match(partial.hint, /已选 1 条时间轴/);

        // 再取消第二条 -> 0 选，「下一步」禁用
        await page.evaluate(
          `document.querySelector('input[data-axis-id=' + ${JSON.stringify(ids.ax2)} + ']').click(); return true;`,
        );
        const empty = await page.evaluate<{
          p1Checked: boolean;
          p1Indeterminate: boolean;
          nextDisabled: boolean;
          hint: string;
        }>(
          `const p1Box = document.querySelector('input[data-page-id=' + ${JSON.stringify(ids.p1)} + ']');` +
            `const nextBtn = document.querySelector('.overlay .dialog-actions .btn-primary');` +
            `const hints = Array.from(document.querySelectorAll('.overlay .dialog-hint')).map((el) => el.textContent ?? '');` +
            `return {` +
            `  p1Checked: p1Box.checked,` +
            `  p1Indeterminate: p1Box.indeterminate,` +
            `  nextDisabled: nextBtn.disabled,` +
            `  hint: hints[0] ?? '',` +
            `};`,
        );
        assert.strictEqual(empty.p1Checked, false);
        assert.strictEqual(empty.p1Indeterminate, false);
        assert.strictEqual(empty.nextDisabled, true);
        assert.match(empty.hint, /请至少选择一条时间轴/);

        // 重新点击页面框 -> 全选整页两轴，按钮恢复可用
        await page.evaluate(
          `document.querySelector('input[data-page-id=' + ${JSON.stringify(ids.p1)} + ']').click(); return true;`,
        );
        const rechecked = await page.evaluate<{
          ax1Checked: boolean;
          ax2Checked: boolean;
          p1Indeterminate: boolean;
          nextDisabled: boolean;
        }>(
          `const p1Box = document.querySelector('input[data-page-id=' + ${JSON.stringify(ids.p1)} + ']');` +
            `return {` +
            `  ax1Checked: document.querySelector('input[data-axis-id=' + ${JSON.stringify(ids.ax1)} + ']').checked,` +
            `  ax2Checked: document.querySelector('input[data-axis-id=' + ${JSON.stringify(ids.ax2)} + ']').checked,` +
            `  p1Indeterminate: p1Box.indeterminate,` +
            `  nextDisabled: document.querySelector('.overlay .dialog-actions .btn-primary').disabled,` +
            `};`,
        );
        assert.strictEqual(rechecked.ax1Checked, true);
        assert.strictEqual(rechecked.ax2Checked, true);
        assert.strictEqual(rechecked.p1Indeterminate, false);
        assert.strictEqual(rechecked.nextDisabled, false);
        await clickDialogBtn(page, '取消');
      });

      await suite.check('单轴无媒体导出：仅勾单条轴下载单个 .md 文件', async () => {
        const ids = await setupCrossPageProject(page, false);
        await openExportModalViaTopbar(page, hlp);
        await page.evaluate(
          `document.querySelector('input[data-page-id=' + ${JSON.stringify(ids.page1)} + ']').click();` +
            `document.querySelector('input[data-axis-id=' + ${JSON.stringify(ids.axis1)} + ']').click();` +
            `return true;`,
        );
        clearDownloadDir();
        await clickDialogBtn(page, '下一步');
        const dl = await waitDownload(/\.md$/);
        assert.strictEqual(dl.name, '主时间轴.md');
        const md = dl.bytes.toString('utf8');
        assert.match(md, /# 甲/);
        assert.match(md, /> 时刻：2026-03-01 09:30/);
        assert.match(md, /甲的正文/);
        assert.match(md, /- \[到乙\]\(#乙\)/);
        assert.match(md, /- \[网页\]\(https:\/\/example\.com\)/);
        assert.ok(!/<a\s|<!--/.test(md));
      });

      await suite.check('单轴有媒体导出：下载根目录含 .md 与 assets/ 的 .zip', async () => {
        await resetApp(page);
        const png = makePng(4, 4, [200, 80, 60]);
        await page.evaluate(
          `const s = TL.store;` +
            `const ax = s.activePage().axes[0].id;` +
            `s.setAxisTitle(ax, '带图轴');` +
            `const a = s.addNodeToAxis(ax);` +
            `s.setField(a, 'title', '有图节点');` +
            `const bytes = new Uint8Array(${JSON.stringify([...png])});` +
            `const { id } = s.addAsset({ name: '图片.png', mime: 'image/png', mode: 'embed', size: bytes.length }, a);` +
            `TL.assets.adopt(id, bytes, 'image/png');` +
            `s.setMediaCaption(a, 0, '图注');` +
            `s.select(null);` +
            `return true;`,
        );
        await openExportModalViaTopbar(page, hlp);
        await page.evaluate(
          `document.querySelector('.md-page-title input[type="checkbox"]').click();` +
            `document.querySelector('.md-axis input[type="checkbox"]').click();` +
            `return true;`,
        );
        clearDownloadDir();
        await clickDialogBtn(page, '下一步');
        const dl = await waitDownload(/带图轴\.zip$/);
        const info = await page.evaluate<{ names: string[]; md: string; pngBytes: number[] }>(
          `const entries = await TL.core.readZip(new Uint8Array(${JSON.stringify([...dl.bytes])}));` +
            `const mdEntry = entries.find((e) => e.name.endsWith('.md'));` +
            `const pngEntry = entries.find((e) => e.name.endsWith('.png'));` +
            `return {` +
            `  names: entries.map((e) => e.name),` +
            `  md: mdEntry ? new TextDecoder().decode(mdEntry.bytes) : '',` +
            `  pngBytes: pngEntry ? Array.from(pngEntry.bytes) : [],` +
            `};`,
        );
        assert.deepStrictEqual(info.names.sort(), ['assets/图片.png', '带图轴.md']);
        assert.match(info.md, /\*\*媒体：\*\*/);
        assert.match(info.md, /!\[图注\]\(assets\/图片\.png\)/);
        assert.deepStrictEqual(info.pngBytes, [...png]);
      });

      await suite.check('单页多轴与跨页多选导出：分别下载页面级与项目级 .zip', async () => {
        await resetApp(page);
        const ids = await page.evaluate<{ p1: string; p2: string }>(
          `const s = TL.store;` +
            `s.setProjectTitle('多轴跨页工程');` +
            `const p1 = s.activePage().id;` +
            `s.setPageTitle(p1, '故事页');` +
            `const ax1 = s.activePage().axes[0].id;` +
            `s.setAxisTitle(ax1, '主线');` +
            `const a = s.addNodeToAxis(ax1);` +
            `s.setField(a, 'title', '开场');` +
            `const ax2 = s.addAxis(p1, '支线');` +
            `const c = s.addNodeToAxis(ax2);` +
            `s.setField(c, 'title', '支线节点');` +
            `s.addLink(a, { type: 'node', target: c, label: '去支线' });` +
            `const p2 = s.addPage('番外页');` +
            `const ax3 = s.findPage(p2).axes[0].id;` +
            `s.setAxisTitle(ax3, '尾声');` +
            `const d = s.addNodeToAxis(ax3);` +
            `s.setField(d, 'title', '尾声节点');` +
            `s.setActivePage(p1);` +
            `s.select(null);` +
            `return { p1, p2 };`,
        );

        // 1) 单页多轴 -> 页面级 zip
        await openExportModalViaTopbar(page, hlp);
        clearDownloadDir();
        await clickDialogBtn(page, '下一步');
        const pageZip = await waitDownload(/故事页\.zip$/);
        const pageResult = await page.evaluate<{ names: string[]; md: string }>(
          `const entries = await TL.core.readZip(new Uint8Array(${JSON.stringify([...pageZip.bytes])}));` +
            `const mainMd = entries.find((e) => e.name === '故事页/主线.md');` +
            `return {` +
            `  names: entries.map((e) => e.name),` +
            `  md: mainMd ? new TextDecoder().decode(mainMd.bytes) : '',` +
            `};`,
        );
        assert.deepStrictEqual(pageResult.names.sort(), ['故事页/主线.md', '故事页/支线.md']);
        assert.match(pageResult.md, /- \[去支线\]\(\.\/支线\.md#支线节点\)/);

        // 2) 跨页多选 -> 项目级 zip
        await openExportModalViaTopbar(page, hlp);
        await page.evaluate(
          `document.querySelector('input[data-page-id=' + ${JSON.stringify(ids.p2)} + ']').click(); return true;`,
        );
        clearDownloadDir();
        await clickDialogBtn(page, '下一步');
        const projZip = await waitDownload(/多轴跨页工程\.zip$/);
        const projNames = await page.evaluate<string[]>(
          `const entries = await TL.core.readZip(new Uint8Array(${JSON.stringify([...projZip.bytes])}));` +
            `return entries.map((e) => e.name);`,
        );
        assert.deepStrictEqual(projNames.sort(), [
          '多轴跨页工程/故事页/主线.md',
          '多轴跨页工程/故事页/支线.md',
          '多轴跨页工程/番外页/尾声.md',
        ]);
      });
    });

    /* ================================================================ *
     * 2. precheck: 范围外链接预检清单、取消返回、仍然导出降级、一并导出扩展
     * ================================================================ */
    await suite.section('precheck', async () => {
      await suite.check('跨轴链接只勾源轴弹出预检清单，「取消，返回选择」保留原勾选', async () => {
        const ids = await setupCrossPageProject(page, true);
        await openExportModalViaTopbar(page, hlp);
        await clickDialogBtn(page, '下一步');
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "有链接指向导出范围之外"',
          '范围外链接预检弹窗',
        );

        const pre = await readDialog(page);
        assert.deepStrictEqual(pre?.buttons, ['取消，返回选择', '仍然导出', '一并导出目标所在的时间轴']);
        assert.match(pre?.text ?? '', /去丙/);
        assert.match(pre?.text ?? '', /去支线/);

        await clickDialogBtn(page, '取消，返回选择');
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "导出 Markdown"',
          '返回导出选择弹窗',
        );
        const kept = await page.evaluate<{ p1: boolean; p2: boolean; checkedAxes: number }>(
          `return {` +
            `  p1: document.querySelector('input[data-page-id=' + ${JSON.stringify(ids.page1)} + ']').checked,` +
            `  p2: document.querySelector('input[data-page-id=' + ${JSON.stringify(ids.page2)} + ']').checked,` +
            `  checkedAxes: Array.from(document.querySelectorAll('.md-axis input')).filter((i) => i.checked).length,` +
            `};`,
        );
        assert.strictEqual(kept.p1, true);
        assert.strictEqual(kept.p2, false);
        assert.strictEqual(kept.checkedAxes, 1);
      });

      await suite.check('预检点「仍然导出」：范围外链接降级为「〔失效链接：…〕」文本', async () => {
        clearDownloadDir();
        await clickDialogBtn(page, '下一步');
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "有链接指向导出范围之外"',
          '范围外链接预检弹窗',
        );
        await clickDialogBtn(page, '仍然导出');
        const dl = await waitDownload(/第一页\.zip$/);
        const md = await page.evaluate<string>(
          `const entries = await TL.core.readZip(new Uint8Array(${JSON.stringify([...dl.bytes])}));` +
            `return new TextDecoder().decode(entries[0].bytes);`,
        );
        assert.match(md, /去丙〔失效链接：目标未导出/);
        assert.match(md, /去支线〔失效链接：目标未导出/);

        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "Markdown 已导出"',
          '导出完成报告',
        );
        const report = await readDialog(page);
        assert.match(report?.text ?? '', /2 条链接已降级为失效链接文本/);
        await clickDialogBtn(page, '知道了');
      });

      await suite.check('预检点「一并导出目标所在的时间轴」：自动扩选目标轴并输出跨页相对链接', async () => {
        await setupCrossPageProject(page, true);
        await openExportModalViaTopbar(page, hlp);
        clearDownloadDir();
        await clickDialogBtn(page, '下一步');
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "有链接指向导出范围之外"',
          '范围外链接预检弹窗',
        );
        await clickDialogBtn(page, '一并导出目标所在的时间轴');
        const dl = await waitDownload(/跨页项目\.zip$/);
        const files = await page.evaluate<Record<string, string>>(
          `const entries = await TL.core.readZip(new Uint8Array(${JSON.stringify([...dl.bytes])}));` +
            `const out = {};` +
            `for (const e of entries) out[e.name] = new TextDecoder().decode(e.bytes);` +
            `return out;`,
        );
        assert.deepStrictEqual(Object.keys(files).sort(), [
          '跨页项目/第一页/主时间轴.md',
          '跨页项目/第二页/支线.md',
        ]);
        assert.match(files['跨页项目/第一页/主时间轴.md'] ?? '', /- \[去丙\]\(\.\.\/第二页\/支线\.md#丙\)/);
        assert.match(files['跨页项目/第一页/主时间轴.md'] ?? '', /- \[去支线\]\(\.\.\/第二页\/支线\.md\)/);
        assert.match(files['跨页项目/第二页/支线.md'] ?? '', /- \[回甲\]\(\.\.\/第一页\/主时间轴\.md#甲\)/);
      });
    });

    /* ================================================================ *
     * 3. import: 时间轴级 .md / 页面级 .zip / 项目级 .zip / 裸 .md 媒体选择
     * ================================================================ */
    await suite.section('import', async () => {
      await suite.check('时间轴级 .md 导入：空白页直接替换、指定页/新建页与一步 Ctrl+Z 撤销', async () => {
        await resetApp(page);
        const md = '# 导入甲\n\n> 时刻：08:00\n\n正文\n\n## 导入乙\n\n**链接：**\n\n- [到甲](#导入甲)\n';

        // 1) 空白初始项目直接替换不留空页
        await page.evaluate(
          `const f = new File([${JSON.stringify(md)}], '导入轴.md', { type: 'text/markdown' });` +
            `window.__importPromise = TL.markdownUi.importFiles([f]);` +
            `return true;`,
        );
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "导入 Markdown · 时间轴"',
          '时间轴导入弹窗',
        );
        await clickDialogBtn(page, '导入');
        await page.evaluate('await window.__importPromise; return true;');
        await hlp.waitFor('!document.querySelector(".overlay")', '导入完成');

        const afterFirst = await page.evaluate<{
          pages: number;
          axes: string[];
          nodes: number;
          time: string;
        }>(
          `const pg = TL.store.activePage();` +
            `const jia = Object.values(TL.store.project.nodes).find((n) => n.title === '导入甲');` +
            `return {` +
            `  pages: TL.store.project.pages.length,` +
            `  axes: pg.axes.map((a) => a.title),` +
            `  nodes: TL.store.nodeCount(),` +
            `  time: jia?.time ?? '',` +
            `};`,
        );
        assert.strictEqual(afterFirst.pages, 1);
        assert.deepStrictEqual(afterFirst.axes, ['导入轴']);
        assert.strictEqual(afterFirst.nodes, 2);
        assert.strictEqual(afterFirst.time, '08:00');

        // 一步 Ctrl+Z 撤销
        await page.evaluate('document.activeElement?.blur?.(); return true;');
        await hlp.press('z', { ctrlKey: true });
        await hlp.waitFor('TL.store.nodeCount() === 0', '一步 Ctrl+Z 撤销导入');

        // 2) 选择「新建页面并建立时间轴」
        await page.evaluate(
          `const f = new File([${JSON.stringify(md)}], '导入轴.md', { type: 'text/markdown' });` +
            `window.__importPromise = TL.markdownUi.importFiles([f]);` +
            `return true;`,
        );
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "导入 Markdown · 时间轴"',
          '时间轴导入弹窗',
        );
        await page.evaluate(
          `document.querySelector('input[name="md-target"][value="new"]').click();` +
            `const inp = document.getElementById('md-new-page-title');` +
            `inp.value = '新导入页';` +
            `inp.dispatchEvent(new Event('input', { bubbles: true }));` +
            `return true;`,
        );
        await clickDialogBtn(page, '导入');
        await page.evaluate('await window.__importPromise; return true;');

        const afterNewPage = await page.evaluate<{ pages: string[]; axes: string[] }>(
          `return {` +
            `  pages: TL.store.project.pages.map((p) => p.title),` +
            `  axes: TL.store.activePage().axes.map((a) => a.title),` +
            `};`,
        );
        assert.deepStrictEqual(afterNewPage.pages, ['新导入页']);
        assert.deepStrictEqual(afterNewPage.axes, ['导入轴']);

        // 3) 非空白页追加为新轴，Ctrl+Z 一步撤销
        await page.evaluate(
          `const f = new File(['# 追加轴节点\\n'], '第二轴.md', { type: 'text/markdown' });` +
            `window.__importPromise = TL.markdownUi.importFiles([f]);` +
            `return true;`,
        );
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "导入 Markdown · 时间轴"',
          '时间轴导入弹窗',
        );
        await clickDialogBtn(page, '导入');
        await page.evaluate('await window.__importPromise; return true;');
        assert.deepStrictEqual(
          await page.evaluate<string[]>('return TL.store.activePage().axes.map((a) => a.title);'),
          ['导入轴', '第二轴'],
        );

        await page.evaluate('document.activeElement?.blur?.(); return true;');
        await hlp.press('z', { ctrlKey: true });
        await hlp.waitFor('TL.store.activePage().axes.length === 1', '撤销追加时间轴');
      });

      await suite.check('页面级 .zip 导入：追加页面并接通页内跨轴链接', async () => {
        await resetApp(page);
        await page.evaluate(
          `const id = TL.store.addNodeToAxis(TL.store.activePage().axes[0].id);` +
            `TL.store.setField(id, 'title', '已有节点');` +
            `const enc = new TextEncoder();` +
            `const bytes = await TL.core.writeZip([` +
            `  { name: '导入页/轴一.md', bytes: enc.encode('# 甲\\n\\n**链接：**\\n\\n- [去乙轴](./轴二.md#乙)\\n') },` +
            `  { name: '导入页/轴二.md', bytes: enc.encode('# 乙\\n') },` +
            `]);` +
            `const f = new File([bytes], '导入页.zip', { type: 'application/zip' });` +
            `window.__importPromise = TL.markdownUi.importFiles([f]);` +
            `return true;`,
        );
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "导入 Markdown · 页面"',
          '页面导入弹窗',
        );
        await clickDialogBtn(page, '追加页面');
        await page.evaluate('await window.__importPromise; return true;');

        const state = await page.evaluate<{
          pages: string[];
          axes: string[];
          linked: boolean;
        }>(
          `const nodes = Object.values(TL.store.project.nodes);` +
            `const jia = nodes.find((n) => n.title === '甲');` +
            `const yi = nodes.find((n) => n.title === '乙');` +
            `return {` +
            `  pages: TL.store.project.pages.map((p) => p.title),` +
            `  axes: TL.store.activePage().axes.map((a) => a.title),` +
            `  linked: Boolean(jia && yi && jia.links[0]?.type === 'node' && jia.links[0]?.target === yi.id),` +
            `};`,
        );
        assert.deepStrictEqual(state.pages, ['页面一', '导入页']);
        assert.deepStrictEqual(state.axes, ['轴一', '轴二']);
        assert.strictEqual(state.linked, true);

        await page.evaluate('document.activeElement?.blur?.(); return true;');
        await hlp.press('z', { ctrlKey: true });
        await hlp.waitFor('TL.store.project.pages.length === 1', '一步撤销追加页面');
      });

      await suite.check('项目级 .zip 导入：替换当前项目（带未保存提醒）与追加页面', async () => {
        await resetApp(page);
        const png = makePng(3, 3, [30, 160, 90]);
        await page.evaluate(
          `const s = TL.store;` +
            `const id = s.addNodeToAxis(s.activePage().axes[0].id);` +
            `s.setField(id, 'title', '当前未保存节点');` +
            `const enc = new TextEncoder();` +
            `window.__projZipBytes = await TL.core.writeZip([` +
            `  { name: '导入项目/页面一/轴一.md', bytes: enc.encode('# 项目甲\\n\\n**媒体：**\\n\\n![封面](assets/封面.png)\\n\\n**链接：**\\n\\n- [去二页](../页面二/轴二.md#项目乙)\\n') },` +
            `  { name: '导入项目/页面一/assets/封面.png', bytes: new Uint8Array(${JSON.stringify([...png])}) },` +
            `  { name: '导入项目/页面二/轴二.md', bytes: enc.encode('# 项目乙\\n') },` +
            `]);` +
            `window.__importPromise = TL.markdownUi.importFiles([new File([window.__projZipBytes], '导入项目.zip', { type: 'application/zip' })]);` +
            `return true;`,
        );
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "导入 Markdown · 项目"',
          '项目导入弹窗',
        );
        await clickDialogBtn(page, '打开此项目');
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "放弃未保存的修改？"',
          '未保存提醒',
        );
        await clickDialogBtn(page, '返回');
        await page.evaluate('await window.__importPromise; return true;');
        assert.strictEqual(await page.evaluate<number>('return TL.store.nodeCount();'), 1);

        // 确认替换
        await page.evaluate(
          `window.__importPromise = TL.markdownUi.importFiles([new File([window.__projZipBytes], '导入项目.zip', { type: 'application/zip' })]);` +
            `return true;`,
        );
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "导入 Markdown · 项目"',
          '项目导入弹窗',
        );
        await clickDialogBtn(page, '打开此项目');
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "放弃未保存的修改？"',
          '未保存提醒',
        );
        await clickDialogBtn(page, '放弃修改');
        await page.evaluate('await window.__importPromise; return true;');

        const replaced = await page.evaluate<{
          title: string;
          pages: string[];
          canUndo: boolean;
          dirty: boolean;
          linked: boolean;
          bytes: number[];
        }>(
          `const s = TL.store;` +
            `const nodes = Object.values(s.project.nodes);` +
            `const a = nodes.find((n) => n.title === '项目甲');` +
            `const b = nodes.find((n) => n.title === '项目乙');` +
            `return {` +
            `  title: s.project.meta.title,` +
            `  pages: s.project.pages.map((p) => p.title),` +
            `  canUndo: s.canUndo(),` +
            `  dirty: s.isDirty(),` +
            `  linked: Boolean(a && b && a.links[0]?.target === b.id),` +
            `  bytes: a?.media[0] ? Array.from(TL.assets.bytesOf(a.media[0].asset) ?? []) : [],` +
            `};`,
        );
        assert.strictEqual(replaced.title, '导入项目');
        assert.deepStrictEqual(replaced.pages, ['页面一', '页面二']);
        assert.strictEqual(replaced.canUndo, false);
        assert.strictEqual(replaced.dirty, true);
        assert.strictEqual(replaced.linked, true);
        assert.deepStrictEqual(replaced.bytes, [...png]);

        // 追加页面到当前项目 + 一步 Ctrl+Z 撤销
        await page.evaluate(
          `const enc = new TextEncoder();` +
            `const bytes = await TL.core.writeZip([` +
            `  { name: '追加项目/页X/轴X.md', bytes: enc.encode('# 追加甲\\n') },` +
            `]);` +
            `window.__importPromise = TL.markdownUi.importFiles([new File([bytes], '追加项目.zip', { type: 'application/zip' })]);` +
            `return true;`,
        );
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "导入 Markdown · 项目"',
          '项目导入弹窗（追加）',
        );
        await clickDialogBtn(page, '追加页面到当前项目');
        await page.evaluate('await window.__importPromise; return true;');
        assert.deepStrictEqual(
          await page.evaluate<string[]>('return TL.store.project.pages.map((p) => p.title);'),
          ['页面一', '页面二', '页X'],
        );

        await page.evaluate('document.activeElement?.blur?.(); return true;');
        await hlp.press('z', { ctrlKey: true });
        await hlp.waitFor('TL.store.project.pages.length === 2', '一步撤销追加项目页面');
      });

      await suite.check('普通 .md 含独立图片行：选「降级为普通正文」保留原文本', async () => {
        await resetApp(page);
        const md = '# 媒体节点\n\n正文\n\n![图注](pic.png)\n\n[视频：片段](clip.mp4)\n';
        await page.evaluate(
          `const f = new File([${JSON.stringify(md)}], '普通.md', { type: 'text/markdown' });` +
            `window.__importPromise = TL.markdownUi.importFiles([f]);` +
            `return true;`,
        );
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "导入 Markdown · 发现媒体"',
          '发现媒体二选一弹窗',
        );
        const dlg = await readDialog(page);
        assert.deepStrictEqual(dlg?.buttons, ['取消', '降级为普通正文', '选择目标文件并导入']);
        await clickDialogBtn(page, '降级为普通正文');
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "导入 Markdown · 时间轴"',
          '目标页面选择弹窗',
        );
        await clickDialogBtn(page, '导入');
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "Markdown 已导入"',
          '降级提示报告',
        );
        await clickDialogBtn(page, '知道了');
        await page.evaluate('await window.__importPromise; return true;');

        const state = await page.evaluate<{ media: number; body: string }>(
          `const n = Object.values(TL.store.project.nodes)[0];` +
            `return { media: n.media.length, body: n.body };`,
        );
        assert.strictEqual(state.media, 0);
        assert.match(state.body, /!\[图注\]\(pic\.png\)/);
        assert.match(state.body, /\[视频：片段\]\(clip\.mp4\)/);
      });

      await suite.check('普通 .md 含独立图片行：提供匹配本地图片文件转为 embed 素材，未匹配保留正文', async () => {
        await resetApp(page);
        const png = makePng(4, 4, [15, 200, 90]);
        const md = '# 媒体节点\n\n正文\n\n![图注](pic.png)\n\n[视频：片段](clip.mp4)\n';

        await page.evaluate(
          `window.__origInputClick = HTMLInputElement.prototype.click;` +
            `HTMLInputElement.prototype.click = function () {` +
            `  if (this.type === 'file') {` +
            `    const dt = new DataTransfer();` +
            `    dt.items.add(new File([new Uint8Array(${JSON.stringify([...png])})], 'pic.png', { type: 'image/png' }));` +
            `    Object.defineProperty(this, 'files', { value: dt.files, configurable: true });` +
            `    this.dispatchEvent(new Event('change'));` +
            `    return;` +
            `  }` +
            `  return window.__origInputClick.apply(this, arguments);` +
            `};` +
            `const f = new File([${JSON.stringify(md)}], '普通.md', { type: 'text/markdown' });` +
            `window.__importPromise = TL.markdownUi.importFiles([f]);` +
            `return true;`,
        );

        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "导入 Markdown · 发现媒体"',
          '发现媒体二选一弹窗',
        );
        await clickDialogBtn(page, '选择目标文件并导入');
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "导入 Markdown · 时间轴"',
          '目标页面选择弹窗',
        );
        await clickDialogBtn(page, '导入');
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "Markdown 已导入"',
          '导入报告弹窗',
        );
        const report = await readDialog(page);
        assert.match(report?.text ?? '', /clip\.mp4/);
        await clickDialogBtn(page, '知道了');
        await page.evaluate(
          `HTMLInputElement.prototype.click = window.__origInputClick;` +
            `delete window.__origInputClick;` +
            `await window.__importPromise; return true;`,
        );

        const state = await page.evaluate<{
          media: number;
          caption: string;
          mode: string;
          bytes: number[];
          body: string;
        }>(
          `const s = TL.store;` +
            `const n = Object.values(s.project.nodes)[0];` +
            `const ref = n.media[0];` +
            `const asset = ref ? s.project.assets[ref.asset] : null;` +
            `return {` +
            `  media: n.media.length,` +
            `  caption: ref?.caption ?? '',` +
            `  mode: asset?.mode ?? '',` +
            `  bytes: ref ? Array.from(TL.assets.bytesOf(ref.asset) ?? []) : [],` +
            `  body: n.body,` +
            `};`,
        );
        assert.strictEqual(state.media, 1);
        assert.strictEqual(state.caption, '图注');
        assert.strictEqual(state.mode, 'embed');
        assert.deepStrictEqual(state.bytes, [...png]);
        assert.strictEqual(state.body, '正文\n\n[视频：片段](clip.mp4)');
      });
    });

    /* ================================================================ *
     * 4. roundtrip: 多页、多层级、时刻、四类链接、正文转义字符、嵌入图片全往返
     * ================================================================ */
    await suite.section('roundtrip', async () => {
      await suite.check('界面导出多页/多层级/时刻/四类链接/正文转义/嵌入图片 .zip 再导入新项目全部还原', async () => {
        await resetApp(page);
        const png = makePng(4, 4, [20, 120, 220]);
        const trickyBody = '正文第一行\n\n# 不是标题\n> 不是引用\n**媒体：**';

        const p2Id = await page.evaluate<string>(
          `const s = TL.store;` +
            `s.setProjectTitle('往返全功能');` +
            `const p1 = s.activePage().id;` +
            `s.setPageTitle(p1, '主线页');` +
            `const ax1 = s.activePage().axes[0].id;` +
            `s.setAxisTitle(ax1, '主轴');` +
            `const ax2 = s.addAxis(p1, '支线轴');` +
            `const n1b = s.addNodeToAxis(ax2);` +
            `s.setField(n1b, 'title', '支线节点');` +
            `const n1 = s.addNodeToAxis(ax1);` +
            `s.setField(n1, 'title', '开场 #');` +
            `s.setField(n1, 'time', '2026-04-01 10:00');` +
            `s.setField(n1, 'body', ${JSON.stringify(trickyBody)});` +
            `const n1_1 = s.addChild(n1);` +
            `s.setField(n1_1, 'title', '子镜头');` +
            `const bytes = new Uint8Array(${JSON.stringify([...png])});` +
            `const { id: aid } = s.addAsset({ name: 'cover.png', mime: 'image/png', mode: 'embed', size: bytes.length }, n1_1);` +
            `TL.assets.adopt(aid, bytes, 'image/png');` +
            `s.setMediaCaption(n1_1, 0, '封面图');` +
            `const p2 = s.addPage('番外页');` +
            `const ax3 = s.findPage(p2).axes[0].id;` +
            `s.setAxisTitle(ax3, '番外轴');` +
            `const n2_1 = s.addNodeToAxis(ax3);` +
            `s.setField(n2_1, 'title', '番外节点');` +
            `s.addLink(n1, { type: 'web', target: 'https://example.com/ref', label: '参考网页' });` +
            `s.addLink(n1, { type: 'file', target: 'C:\\\\docs\\\\script.txt', label: '剧本文件' });` +
            `s.addLink(n1, { type: 'node', target: n2_1, label: '去番外节点' });` +
            `s.addLink(n1, { type: 'axis', target: ax2, label: '去支线轴' });` +
            `s.setActivePage(p1);` +
            `s.select(null);` +
            `return p2;`,
        );

        await openExportModalViaTopbar(page, hlp);
        await page.evaluate(
          `document.querySelector('input[data-page-id=' + ${JSON.stringify(p2Id)} + ']').click(); return true;`,
        );
        clearDownloadDir();
        await clickDialogBtn(page, '下一步');
        const exported = await waitDownload(/往返全功能\.zip$/);

        // 重置为干净新项目后导入导出的 zip
        await resetApp(page);
        await page.evaluate(
          `const bytes = new Uint8Array(${JSON.stringify([...exported.bytes])});` +
            `const f = new File([bytes], ${JSON.stringify(exported.name)}, { type: 'application/zip' });` +
            `window.__importPromise = TL.markdownUi.importFiles([f]);` +
            `return true;`,
        );
        await hlp.waitFor(
          'document.querySelector(".overlay .dialog-title")?.textContent === "导入 Markdown · 项目"',
          '导入往返项目弹窗',
        );
        await clickDialogBtn(page, '打开此项目');
        await page.evaluate('await window.__importPromise; return true;');
        await hlp.waitFor('!document.querySelector(".overlay")', '往返导入完成');

        const restored = await page.evaluate<{
          projectTitle: string;
          pages: string[];
          axesByPage: string[][];
          n1Title: string;
          n1Time: string;
          n1Body: string;
          childTitle: string;
          links: Array<{ type: string; label: string; target: string }>;
          targetNodeTitle: string;
          targetAxisTitle: string;
          mediaCount: number;
          mediaCaption: string;
          mediaBytes: number[];
        }>(
          `const s = TL.store;` +
            `const nodes = Object.values(s.project.nodes);` +
            `const n1 = nodes.find((n) => n.title.startsWith('开场'));` +
            `const child = n1?.children[0] ? s.findNode(n1.children[0]) : null;` +
            `const nodeLink = n1?.links.find((l) => l.type === 'node');` +
            `const axisLink = n1?.links.find((l) => l.type === 'axis');` +
            `const ref = child?.media[0];` +
            `return {` +
            `  projectTitle: s.project.meta.title,` +
            `  pages: s.project.pages.map((p) => p.title),` +
            `  axesByPage: s.project.pages.map((p) => p.axes.map((a) => a.title)),` +
            `  n1Title: n1?.title ?? '',` +
            `  n1Time: n1?.time ?? '',` +
            `  n1Body: n1?.body ?? '',` +
            `  childTitle: child?.title ?? '',` +
            `  links: (n1?.links ?? []).map((l) => ({ type: l.type, label: l.label, target: l.target })),` +
            `  targetNodeTitle: nodeLink ? (s.findNode(nodeLink.target)?.title ?? '') : '',` +
            `  targetAxisTitle: axisLink ? (s.findAxis(axisLink.target)?.axis.title ?? '') : '',` +
            `  mediaCount: child?.media.length ?? 0,` +
            `  mediaCaption: ref?.caption ?? '',` +
            `  mediaBytes: ref ? Array.from(TL.assets.bytesOf(ref.asset) ?? []) : [],` +
            `};`,
        );

        assert.strictEqual(restored.projectTitle, '往返全功能');
        assert.deepStrictEqual(restored.pages, ['主线页', '番外页']);
        assert.deepStrictEqual(restored.axesByPage, [['主轴', '支线轴'], ['番外轴']]);
        assert.strictEqual(restored.n1Title, '开场 #');
        assert.strictEqual(restored.n1Time, '2026-04-01 10:00');
        assert.strictEqual(restored.n1Body, trickyBody, '正文转义字符应无损往返还原');
        assert.strictEqual(restored.childTitle, '子镜头');

        const webLink = restored.links.find((l) => l.type === 'web');
        const fileLink = restored.links.find((l) => l.type === 'file');
        const nodeLink = restored.links.find((l) => l.type === 'node');
        const axisLink = restored.links.find((l) => l.type === 'axis');

        assert.strictEqual(webLink?.target, 'https://example.com/ref');
        assert.strictEqual(webLink?.label, '参考网页');
        assert.strictEqual(fileLink?.target, 'C:\\docs\\script.txt');
        assert.strictEqual(fileLink?.label, '剧本文件');
        assert.strictEqual(restored.targetNodeTitle, '番外节点');
        assert.strictEqual(nodeLink?.label, '去番外节点');
        assert.strictEqual(restored.targetAxisTitle, '支线轴');
        assert.strictEqual(axisLink?.label, '去支线轴');

        assert.strictEqual(restored.mediaCount, 1);
        assert.strictEqual(restored.mediaCaption, '封面图');
        assert.deepStrictEqual(restored.mediaBytes, [...png]);
      });
    });

    await resetApp(page);
    assert.deepStrictEqual(page.errors, [], `页面不应有异常：${page.errors.join(' | ')}`);
    suite.finish();
  } finally {
    clearDownloadDir();
    await browser.close();
  }
}

await main();
