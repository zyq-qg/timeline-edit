/* 第 4 阶段 E2E：草稿生命周期、草稿列表、启动恢复、三方合并写回与备份撤销。
 *   node tests/e2e/e2e-drafts-merge.ts
 *   node tests/e2e/e2e-drafts-merge.ts --section=lifecycle,list,startup,merge,backup
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { launch, sleep, type CdpBrowser, type CdpPage } from '../harness/cdp.ts';
import {
  attachBrowser,
  createSuite,
  DIST_DIR,
  DOWNLOADS_DIR,
  makePng,
  type BrowserHelper,
} from '../harness/helpers.ts';

interface DialogSnapshot {
  title: string;
  text: string;
  hints: string[];
  buttons: string[];
  hasMute: boolean;
}

interface DraftListItemSnapshot {
  key: string;
  title: string;
  badge: string;
  meta: string;
  current: boolean;
  manual: boolean;
  restoreDisabled: boolean;
}

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const DOWNLOAD_SUBDIR = path.join(DOWNLOADS_DIR, 'drafts-merge');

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

function startDistServer(): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer((req, res) => {
    const rawUrl = (req.url ?? '/').split('?')[0] ?? '/';
    const rel = decodeURIComponent(rawUrl).replace(/^\/+/, '') || 'index.html';
    const filePath = path.resolve(DIST_DIR, rel);
    if (!filePath.startsWith(DIST_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'content-type': MIME_TYPES[ext] ?? 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('无法获取本地测试服务器端口'));
        return;
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}/index.html` });
    });
  });
}

async function waitForAppReady(page: CdpPage, hlp: BrowserHelper): Promise<void> {
  await hlp.waitFor('!!(window.TL && TL.readyPromise)', 'TL 初始化', 8000);
  await page.evaluate('await TL.readyPromise; return true;');
  await sleep(60);
}

async function nextFrames(page: CdpPage, count = 2): Promise<void> {
  await page.evaluate(
    `for (let i = 0; i < ${count}; i++) {` +
      `  await new Promise((r) => requestAnimationFrame(r));` +
      `} return true;`,
  );
}

async function resetClean(page: CdpPage): Promise<void> {
  await page.evaluate(
    `TL.controller.dialog.closeAll();` +
      `await new Promise((r) => setTimeout(r, 40));` +
      `TL.drafts.cancelPending();` +
      `await TL.draftDb.clearAll();` +
      `await TL.draftDb.clearBackup();` +
      `TL.drafts.resetSession();` +
      `TL.draftDb.setMuted(false);` +
      `TL.fsio.reset();` +
      `TL.assets.clear();` +
      `TL.store.reset();` +
      `await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));` +
      `return true;`,
  );
}

async function reloadAndReady(page: CdpPage, hlp: BrowserHelper): Promise<void> {
  await page.evaluate('window.__reloadMarker = 1; return true;');
  await page.call('Page.reload', {});
  await hlp.waitFor(
    'typeof window.__reloadMarker === "undefined" && !!(window.TL && TL.readyPromise)',
    '页面重载就绪',
    8000,
  );
  await page.evaluate('await TL.readyPromise; return true;');
  await sleep(140);
}

async function readTopDialog(page: CdpPage): Promise<DialogSnapshot | null> {
  return page.evaluate<DialogSnapshot | null>(
    `const boxes = document.querySelectorAll('.overlay');` +
      `const box = boxes[boxes.length - 1];` +
      `if (!box) return null;` +
      `return {` +
      `  title: box.querySelector('.dialog-title')?.textContent ?? '',` +
      `  text: box.querySelector('.dialog-text')?.textContent ?? '',` +
      `  hints: Array.from(box.querySelectorAll('.dialog-hint')).map((el) => el.textContent ?? ''),` +
      `  buttons: Array.from(box.querySelectorAll('.dialog-actions .btn')).map((b) => b.textContent?.trim() ?? ''),` +
      `  hasMute: !!box.querySelector('.check input[type="checkbox"]'),` +
      `};`,
  );
}

async function clickTopDialogBtn(page: CdpPage, label: string): Promise<void> {
  await page.evaluate(
    `const boxes = document.querySelectorAll('.overlay');` +
      `const box = boxes[boxes.length - 1];` +
      `if (!box) throw new Error('当前没有弹窗');` +
      `const btns = Array.from(box.querySelectorAll('.dialog-actions .btn'));` +
      `const target = btns.find((b) => (b.textContent?.trim() ?? '') === ${JSON.stringify(label)});` +
      `if (!target) throw new Error('弹窗中找不到按钮：' + ${JSON.stringify(label)} + '，现有：' + btns.map((b) => b.textContent?.trim()).join('/'));` +
      `target.click();` +
      `return true;`,
  );
  await sleep(120);
}

async function readDraftList(page: CdpPage): Promise<DraftListItemSnapshot[]> {
  return page.evaluate<DraftListItemSnapshot[]>(
    `return Array.from(document.querySelectorAll('.dialog-drafts .draft-item')).map((li) => ({` +
      `  key: li.dataset.draftKey ?? '',` +
      `  title: li.querySelector('.draft-title')?.textContent ?? '',` +
      `  badge: li.querySelector('.draft-badge')?.textContent ?? '',` +
      `  meta: li.querySelector('.draft-meta')?.textContent ?? '',` +
      `  current: li.classList.contains('is-current'),` +
      `  manual: li.classList.contains('is-manual'),` +
      `  restoreDisabled: Boolean(li.querySelector('.draft-actions .btn')?.disabled),` +
      `}));`,
  );
}

interface ConflictScenarioSetup {
  key: string;
  fileName: string;
  nodeId: string;
  draftNodeId: string;
  localNodeId: string;
  pngBytes: number[];
}

async function setupOpfsConflictScenario(
  page: CdpPage,
  png: Buffer,
  tag: string,
): Promise<ConflictScenarioSetup> {
  return page.evaluate<ConflictScenarioSetup>(
    `const dir = await navigator.storage.getDirectory();` +
      `const fileName = ${JSON.stringify(tag)} + '-' + Date.now() + '.zip';` +
      `const handle = await dir.getFileHandle(fileName, { create: true });` +
      `window.showSaveFilePicker = async () => handle;` +
      `window.showOpenFilePicker = async () => [handle];` +
      `const s = TL.store;` +
      `const ax = s.activePage().axes[0].id;` +
      `const nodeId = s.addNodeToAxis(ax);` +
      `s.setProjectTitle('三方合并工程');` +
      `s.setField(nodeId, 'title', '基准标题');` +
      `s.setField(nodeId, 'body', '第一行\\n第二行\\n第三行');` +
      `s.setField(nodeId, 'time', '09:00');` +
      `const pngBytes = new Uint8Array(${JSON.stringify([...png])});` +
      `TL.assets.adopt('as_img1', pngBytes, 'image/png');` +
      `s.addAsset({ id: 'as_img1', name: 'pic.png', mime: 'image/png', mode: 'embed', size: pngBytes.length }, nodeId);` +
      `await TL.actions.saveAs();` +
      `await new Promise((r) => setTimeout(r, 80));` +
      `const baseJson = TL.fsio.baseJson;` +
      `await TL.drafts.saveManual();` +
      `s.setField(nodeId, 'title', '草稿标题');` +
      `s.setField(nodeId, 'body', '第一行\\n草稿改的第二行\\n第三行\\n草稿新增第四行');` +
      `const draftNodeId = s.addNodeToAxis(ax);` +
      `s.setField(draftNodeId, 'title', '草稿新增节点');` +
      `await TL.drafts.saveManual();` +
      `const key = TL.drafts.currentKey;` +
      `const local = JSON.parse(baseJson);` +
      `local.nodes[nodeId].title = '本地标题';` +
      `local.nodes[nodeId].body = '第一行\\n本地改的第二行\\n第三行';` +
      `local.nodes[nodeId].time = '10:30';` +
      `const localNodeId = 'n_local_' + Date.now().toString(36);` +
      `local.nodes[localNodeId] = { id: localNodeId, title: '本地新增节点', body: '', time: '', color: '', media: [], links: [], children: [] };` +
      `local.pages[0].axes[0].nodes.push(localNodeId);` +
      `const packed = await TL.fsio.packProject(local, { as_img1: pngBytes });` +
      `const w = await handle.createWritable();` +
      `await w.write(packed.bytes);` +
      `await w.close();` +
      `window.__mergeTest = { dir, handle, fileName, key, nodeId, draftNodeId, localNodeId, pngBytes };` +
      `TL.store.reset(); TL.assets.clear(); TL.fsio.reset(); TL.drafts.resetSession();` +
      `return { key, fileName, nodeId, draftNodeId, localNodeId, pngBytes: Array.from(pngBytes) };`,
  );
}

async function main(): Promise<void> {
  clearDownloadDir();
  const { server, baseUrl } = await startDistServer();
  const browser: CdpBrowser = await launch({ downloadPath: DOWNLOAD_SUBDIR });

  try {
    const page = await browser.newPage(baseUrl);
    const suite = createSuite('e2e-drafts-merge');
    const hlp = attachBrowser(browser, page);
    await waitForAppReady(page, hlp);

    /* ================================================================ *
     * 1. lifecycle: 稳定草稿 ID、主动草稿常驻、临时草稿自动清理、删除抑制与串行防复活
     * ================================================================ */
    await suite.section('lifecycle', async () => {
      await suite.check('稳定草稿 ID：改项目名、防抖自动保存与重复主动保存均维持同一 currentKey', async () => {
        await resetClean(page);
        const r = await page.evaluate<{
          k1: string | null;
          k2: string | null;
          k3: string | null;
          k4: string | null;
          count: number;
          title: string;
          manual: boolean;
          dirty: boolean;
          savedKind: string;
          status: string;
        }>(
          `const s = TL.store;` +
            `const ax = s.activePage().axes[0].id;` +
            `const n1 = s.addNodeToAxis(ax);` +
            `s.setField(n1, 'title', '节点一');` +
            `s.setProjectTitle('第一版项目名');` +
            `await new Promise((res) => setTimeout(res, TL.core.DRAFT_DEBOUNCE_MS + 350));` +
            `const k1 = TL.drafts.currentKey;` +
            `s.setProjectTitle('第二版项目名');` +
            `await new Promise((res) => setTimeout(res, TL.core.DRAFT_DEBOUNCE_MS + 350));` +
            `const k2 = TL.drafts.currentKey;` +
            `TL.actions.openDrafts();` +
            `await new Promise((res) => setTimeout(res, 200));` +
            `document.querySelector('.drafts-top [data-action="save-draft"]').click();` +
            `await new Promise((res) => setTimeout(res, 250));` +
            `const k3 = TL.drafts.currentKey;` +
            `document.querySelector('.drafts-top [data-action="save-draft"]').click();` +
            `await new Promise((res) => setTimeout(res, 250));` +
            `const k4 = TL.drafts.currentKey;` +
            `const list = await TL.draftDb.list();` +
            `return {` +
            `  k1, k2, k3, k4,` +
            `  count: list.length,` +
            `  title: list[0]?.title ?? '',` +
            `  manual: Boolean(list[0]?.manual),` +
            `  dirty: Boolean(list[0]?.dirty),` +
            `  savedKind: list[0]?.savedKind ?? '',` +
            `  status: document.getElementById('status')?.textContent ?? '',` +
            `};`,
        );
        assert.ok(r.k1 && r.k1.startsWith('dr_'), `应生成 dr_ 稳定键，实际：${String(r.k1)}`);
        assert.strictEqual(r.k2, r.k1);
        assert.strictEqual(r.k3, r.k1);
        assert.strictEqual(r.k4, r.k1);
        assert.strictEqual(r.count, 1);
        assert.strictEqual(r.title, '第二版项目名');
        assert.strictEqual(r.manual, true);
        assert.strictEqual(r.dirty, false);
        assert.strictEqual(r.savedKind, 'draft');
        assert.match(r.status, /已保存为草稿/);
        assert.match(r.status, /草稿保存于/);
      });

      await suite.check('主动保存草稿常驻：另存为 zip 与新建项目均保留同一记录', async () => {
        const r = await page.evaluate<{
          keyBefore: string | null;
          keyAfterSaveAs: string | null;
          afterSaveAsCount: number;
          afterSaveAsManual: boolean;
          afterSaveAsKind: string;
          afterSaveAsFile: string;
          afterNewCount: number;
          afterNewKey: string | null;
          keptAfterNew: boolean;
          nodeCountAfterNew: number;
        }>(
          `TL.controller.dialog.closeAll();` +
            `const dir = await navigator.storage.getDirectory();` +
            `const fileName = 'lifecycle-saveas-' + Date.now() + '.zip';` +
            `const handle = await dir.getFileHandle(fileName, { create: true });` +
            `window.showSaveFilePicker = async () => handle;` +
            `const keyBefore = TL.drafts.currentKey;` +
            `await TL.actions.saveAs();` +
            `await new Promise((res) => setTimeout(res, 150));` +
            `const list1 = await TL.draftDb.list();` +
            `const keyAfterSaveAs = TL.drafts.currentKey;` +
            `await TL.actions.newProject();` +
            `await new Promise((res) => setTimeout(res, 150));` +
            `const list2 = await TL.draftDb.list();` +
            `return {` +
            `  keyBefore,` +
            `  keyAfterSaveAs,` +
            `  afterSaveAsCount: list1.length,` +
            `  afterSaveAsManual: Boolean(list1[0]?.manual),` +
            `  afterSaveAsKind: list1[0]?.savedKind ?? '',` +
            `  afterSaveAsFile: list1[0]?.fileName ?? '',` +
            `  afterNewCount: list2.length,` +
            `  afterNewKey: TL.drafts.currentKey,` +
            `  keptAfterNew: list2.some((x) => x.key === keyBefore),` +
            `  nodeCountAfterNew: TL.store.nodeCount(),` +
            `};`,
        );
        assert.strictEqual(r.keyAfterSaveAs, r.keyBefore);
        assert.strictEqual(r.afterSaveAsCount, 1);
        assert.strictEqual(r.afterSaveAsManual, true);
        assert.strictEqual(r.afterSaveAsKind, 'file');
        assert.match(r.afterSaveAsFile, /^lifecycle-saveas-/);
        assert.strictEqual(r.afterNewCount, 1);
        assert.strictEqual(r.keptAfterNew, true);
        assert.strictEqual(r.afterNewKey, null);
        assert.strictEqual(r.nodeCountAfterNew, 0);
      });

      await suite.check('临时自动草稿：防抖/flush 生成，保存 zip 成功或放弃修改新建项目后自动清掉', async () => {
        await resetClean(page);
        // 1) 防抖生成临时草稿 -> 保存 zip 后清掉
        const afterZip = await page.evaluate<{
          beforeCount: number;
          beforeManual: boolean;
          afterCount: number;
          afterKey: string | null;
        }>(
          `const s = TL.store;` +
            `const ax = s.activePage().axes[0].id;` +
            `const n1 = s.addNodeToAxis(ax);` +
            `s.setField(n1, 'title', '未主动保存节点');` +
            `await new Promise((res) => setTimeout(res, TL.core.DRAFT_DEBOUNCE_MS + 350));` +
            `const beforeList = await TL.draftDb.list();` +
            `const dir = await navigator.storage.getDirectory();` +
            `const handle = await dir.getFileHandle('temp-save-' + Date.now() + '.zip', { create: true });` +
            `window.showSaveFilePicker = async () => handle;` +
            `await TL.actions.saveAs();` +
            `await new Promise((res) => setTimeout(res, 150));` +
            `const afterList = await TL.draftDb.list();` +
            `return {` +
            `  beforeCount: beforeList.length,` +
            `  beforeManual: Boolean(beforeList[0]?.manual),` +
            `  afterCount: afterList.length,` +
            `  afterKey: TL.drafts.currentKey,` +
            `};`,
        );
        assert.strictEqual(afterZip.beforeCount, 1);
        assert.strictEqual(afterZip.beforeManual, false);
        assert.strictEqual(afterZip.afterCount, 0);
        assert.strictEqual(afterZip.afterKey, null);

        // 2) flush 生成临时草稿 -> 放弃修改新建项目后清掉
        await page.evaluate(
          `const s = TL.store;` +
            `const n2 = s.addNodeToAxis(s.activePage().axes[0].id);` +
            `s.setField(n2, 'title', '待放弃临时改动');` +
            `await TL.drafts.flush();` +
            `return true;`,
        );
        const beforeDiscardCount = await page.evaluate<number>('return (await TL.draftDb.list()).length;');
        assert.strictEqual(beforeDiscardCount, 1);

        await page.evaluate('void TL.actions.newProject(); return true;');
        await hlp.waitFor('!!document.querySelector(".overlay .dialog")', '放弃修改确认框');
        const dlg = await readTopDialog(page);
        assert.strictEqual(dlg?.title, '放弃未保存的修改？');
        await clickTopDialogBtn(page, '放弃修改');
        await hlp.waitFor('!document.querySelector(".overlay")', '新建完成');
        await sleep(120);

        const afterDiscard = await page.evaluate<{ count: number; key: string | null; nodes: number }>(
          `return {` +
            `  count: (await TL.draftDb.list()).length,` +
            `  key: TL.drafts.currentKey,` +
            `  nodes: TL.store.nodeCount(),` +
            `};`,
        );
        assert.strictEqual(afterDiscard.count, 0);
        assert.strictEqual(afterDiscard.key, null);
        assert.strictEqual(afterDiscard.nodes, 0);
      });

      await suite.check('临时自动草稿：Ctrl+Z 撤销回干净保存点后自动清掉', async () => {
        await resetClean(page);
        const nodeId = await page.evaluate<string>(
          `const s = TL.store;` +
            `const id = s.addNodeToAxis(s.activePage().axes[0].id);` +
            `s.setField(id, 'title', '干净基准');` +
            `const dir = await navigator.storage.getDirectory();` +
            `const handle = await dir.getFileHandle('temp-undo-' + Date.now() + '.zip', { create: true });` +
            `window.showSaveFilePicker = async () => handle;` +
            `await TL.actions.saveAs();` +
            `return id;`,
        );
        await sleep(550);
        const afterFlush = await page.evaluate<{ count: number; manual: boolean; dirty: boolean }>(
          `TL.store.setField(${JSON.stringify(nodeId)}, 'title', '临时改动');` +
            `await TL.drafts.flush();` +
            `const list = await TL.draftDb.list();` +
            `return { count: list.length, manual: Boolean(list[0]?.manual), dirty: TL.store.isDirty() };`,
        );
        assert.strictEqual(afterFlush.count, 1);
        assert.strictEqual(afterFlush.manual, false);
        assert.strictEqual(afterFlush.dirty, true);

        await page.evaluate('document.activeElement?.blur?.(); return true;');
        await hlp.press('z', { ctrlKey: true });
        await hlp.waitFor('!TL.store.isDirty()', '撤销回到干净保存点');
        await sleep(150);

        const afterUndo = await page.evaluate<{
          count: number;
          key: string | null;
          title: string;
        }>(
          `return {` +
            `  count: (await TL.draftDb.list()).length,` +
            `  key: TL.drafts.currentKey,` +
            `  title: TL.store.findNode(${JSON.stringify(nodeId)})?.title ?? '',` +
            `};`,
        );
        assert.strictEqual(afterUndo.count, 0);
        assert.strictEqual(afterUndo.key, null);
        assert.strictEqual(afterUndo.title, '干净基准');
      });

      await suite.check('删除当前草稿保留编辑区内容且标为未保存，下次编辑前不重生，串行队列不复活已删草稿', async () => {
        await resetClean(page);
        const nodeId = await page.evaluate<string>(
          `const s = TL.store;` +
            `const id = s.addNodeToAxis(s.activePage().axes[0].id);` +
            `s.setField(id, 'title', '删草稿后保留的内容');` +
            `await TL.drafts.saveManual();` +
            `TL.actions.openDrafts();` +
            `await new Promise((res) => setTimeout(res, 200));` +
            `document.querySelector('.draft-item.is-current .btn-danger').click();` +
            `return id;`,
        );
        await hlp.waitFor('document.querySelectorAll(".overlay").length >= 2', '删除当前草稿确认框');
        const confirmDlg = await readTopDialog(page);
        assert.strictEqual(confirmDlg?.title, '删除这份草稿？');
        assert.ok(confirmDlg?.hints.some((h) => /不会自动重新生成草稿/.test(h)));
        await clickTopDialogBtn(page, '删除草稿');
        await sleep(150);

        const immediate = await page.evaluate<{
          count: number;
          currentKey: string | null;
          suppressAuto: boolean;
          dirty: boolean;
          status: string;
          nodeTitle: string;
        }>(
          `return {` +
            `  count: (await TL.draftDb.list()).length,` +
            `  currentKey: TL.drafts.currentKey,` +
            `  suppressAuto: TL.drafts.suppressAuto,` +
            `  dirty: TL.store.isDirty(),` +
            `  status: document.getElementById('status')?.textContent ?? '',` +
            `  nodeTitle: TL.store.findNode(${JSON.stringify(nodeId)})?.title ?? '',` +
            `};`,
        );
        assert.strictEqual(immediate.count, 0);
        assert.strictEqual(immediate.currentKey, null);
        assert.strictEqual(immediate.suppressAuto, true);
        assert.strictEqual(immediate.dirty, true);
        assert.match(immediate.status, /已修改，尚未保存/);
        assert.strictEqual(immediate.nodeTitle, '删草稿后保留的内容');

        // 瞬态操作 + 等超过防抖，不应重生
        await clickTopDialogBtn(page, '关闭');
        const afterTransient = await page.evaluate<{ count: number; key: string | null }>(
          `TL.store.select(null);` +
            `TL.store.setView('horizontal');` +
            `await new Promise((res) => setTimeout(res, TL.core.DRAFT_DEBOUNCE_MS + 350));` +
            `TL.store.setView('vertical');` +
            `return { count: (await TL.draftDb.list()).length, key: TL.drafts.currentKey };`,
        );
        assert.strictEqual(afterTransient.count, 0);
        assert.strictEqual(afterTransient.key, null);

        // 串行写队列防复活验证：先排队一次 write({ manual: false })，紧接 remove(rec)
        const queueGuard = await page.evaluate<{ afterQueueCount: number; afterEditCount: number }>(
          `const s = TL.store;` +
            `s.setField(${JSON.stringify(nodeId)}, 'title', '触发队列校验');` +
            `await TL.drafts.flush();` +
            `const rec = (await TL.draftDb.list())[0];` +
            `s.setField(${JSON.stringify(nodeId)}, 'body', '排队中的自动写');` +
            `const pWrite = TL.drafts.write({ manual: false });` +
            `const pRemove = TL.drafts.remove(rec);` +
            `await Promise.all([pWrite, pRemove]);` +
            `const afterQueueCount = (await TL.draftDb.list()).length;` +
            `s.setField(${JSON.stringify(nodeId)}, 'title', '真正再次编辑');` +
            `await TL.drafts.flush();` +
            `const afterEditCount = (await TL.draftDb.list()).length;` +
            `return { afterQueueCount, afterEditCount };`,
        );
        assert.strictEqual(queueGuard.afterQueueCount, 0, '串行队列不得复活已删除草稿');
        assert.strictEqual(queueGuard.afterEditCount, 1, '下次真正编辑后应重新生成新草稿');
      });
    });

    /* ================================================================ *
     * 2. list: Ctrl+Shift+D、四类状态徽章、当前禁用、三选一恢复、删除刷新
     * ================================================================ */
    await suite.section('list', async () => {
      await suite.check('Ctrl+Shift+D 打开列表，校验全部状态徽章与当前「恢复」按钮禁用', async () => {
        await resetClean(page);
        await page.evaluate(
          `const s = TL.store;` +
            `const ax = s.activePage().axes[0].id;` +
            `const n = s.addNodeToAxis(ax);` +
            `s.setField(n, 'title', '当前节点');` +
            `s.setProjectTitle('当前草稿');` +
            `const baseJson = s.serialize();` +
            `const now = Date.now();` +
            `await TL.draftDb.put({` +
            `  key: 'dr_other_clean', title: '非当前已保存', fileName: '', json: baseJson,` +
            `  createdAt: new Date(now - 3000).toISOString(), updatedAt: new Date(now - 3000).toISOString(),` +
            `  savedAt: new Date(now - 3000).toISOString(), savedKind: 'draft', manual: true, dirty: false,` +
            `});` +
            `await TL.draftDb.put({` +
            `  key: 'dr_other_dirty', title: '非当前有改动', fileName: '', json: baseJson,` +
            `  createdAt: new Date(now - 2000).toISOString(), updatedAt: new Date(now - 2000).toISOString(),` +
            `  savedAt: new Date(now - 2000).toISOString(), savedKind: 'draft', manual: true, dirty: true,` +
            `});` +
            `await TL.draftDb.put({` +
            `  key: 'dr_other_temp', title: '非当前临时', fileName: '', json: baseJson,` +
            `  createdAt: new Date(now - 1000).toISOString(), updatedAt: new Date(now - 1000).toISOString(),` +
            `  savedAt: '', savedKind: '', manual: false, dirty: true,` +
            `});` +
            `await TL.drafts.saveManual();` +
            `document.activeElement?.blur?.();` +
            `return true;`,
        );

        await hlp.press('d', { ctrlKey: true, shiftKey: true });
        await hlp.waitFor('!!document.querySelector(".dialog-drafts .draft-item")', 'Ctrl+Shift+D 打开草稿列表');
        const listClean = await readDraftList(page);
        assert.strictEqual(listClean.length, 4);

        const curItem = listClean.find((x) => x.current);
        const otherClean = listClean.find((x) => x.key === 'dr_other_clean');
        const otherDirty = listClean.find((x) => x.key === 'dr_other_dirty');
        const otherTemp = listClean.find((x) => x.key === 'dr_other_temp');

        assert.strictEqual(curItem?.badge, '当前 · 已保存草稿');
        assert.strictEqual(curItem?.restoreDisabled, true);
        assert.strictEqual(otherClean?.badge, '已保存草稿');
        assert.strictEqual(otherClean?.restoreDisabled, false);
        assert.strictEqual(otherDirty?.badge, '有未保存的改动');
        assert.strictEqual(otherTemp?.badge, '自动草稿（临时）');

        // 当前项目再改脏并 flush，检查「当前 · 有未保存的改动」徽章
        await clickTopDialogBtn(page, '关闭');
        await page.evaluate(
          `const id = Object.keys(TL.store.project.nodes)[0];` +
            `TL.store.setField(id, 'title', '当前未保存改动');` +
            `await TL.drafts.flush();` +
            `return true;`,
        );
        await hlp.press('d', { ctrlKey: true, shiftKey: true });
        await hlp.waitFor('!!document.querySelector(".dialog-drafts .draft-item")', '再次打开列表');
        const listDirty = await readDraftList(page);
        const curDirty = listDirty.find((x) => x.current);
        assert.strictEqual(curDirty?.badge, '当前 · 有未保存的改动');
        assert.strictEqual(curDirty?.restoreDisabled, true);
        await clickTopDialogBtn(page, '关闭');
      });

      await suite.check('当前有未保存修改时恢复其它草稿：三选一（「先存为草稿再恢复 / 直接恢复 / 取消」）', async () => {
        await resetClean(page);
        const setup = await page.evaluate<{ keyA: string; keyB: string }>(
          `const s = TL.store;` +
            `const ax = s.activePage().axes[0].id;` +
            `const na = s.addNodeToAxis(ax);` +
            `s.setProjectTitle('草稿甲');` +
            `s.setField(na, 'title', '甲内容');` +
            `await TL.drafts.saveManual();` +
            `const keyA = TL.drafts.currentKey;` +
            `await TL.actions.newProject();` +
            `const nb = s.addNodeToAxis(s.activePage().axes[0].id);` +
            `s.setProjectTitle('草稿乙');` +
            `s.setField(nb, 'title', '乙内容');` +
            `await TL.drafts.saveManual();` +
            `const keyB = TL.drafts.currentKey;` +
            `s.setField(nb, 'title', '乙-待处理改动');` +
            `return { keyA, keyB };`,
        );

        // 1) 点恢复 -> 弹三选一 -> 点「取消」
        await hlp.press('d', { ctrlKey: true, shiftKey: true });
        await hlp.waitFor('document.querySelectorAll(".dialog-drafts .draft-item").length === 2', '列表加载两项');
        await page.evaluate(
          `const li = document.querySelector('.draft-item[data-draft-key=' + ${JSON.stringify(setup.keyA)} + ']');` +
            `li.querySelector('.draft-actions .btn').click(); return true;`,
        );
        await hlp.waitFor('document.querySelectorAll(".overlay").length >= 2', '三选一确认框');
        const choiceDlg = await readTopDialog(page);
        assert.strictEqual(choiceDlg?.title, '恢复草稿前，先处理当前的改动');
        assert.deepStrictEqual(choiceDlg?.buttons, ['取消', '直接恢复', '先存为草稿再恢复']);
        await clickTopDialogBtn(page, '取消');

        const afterCancel = await page.evaluate<{ title: string; key: string | null }>(
          `return { title: TL.store.project.meta.title, key: TL.drafts.currentKey };`,
        );
        assert.strictEqual(afterCancel.title, '草稿乙');
        assert.strictEqual(afterCancel.key, setup.keyB);

        // 2) 点恢复 -> 选「先存为草稿再恢复」
        await page.evaluate(
          `const li = document.querySelector('.draft-item[data-draft-key=' + ${JSON.stringify(setup.keyA)} + ']');` +
            `li.querySelector('.draft-actions .btn').click(); return true;`,
        );
        await hlp.waitFor('document.querySelectorAll(".overlay").length >= 2', '三选一确认框');
        await clickTopDialogBtn(page, '先存为草稿再恢复');
        await hlp.waitFor('!document.querySelector(".overlay")', '恢复并关闭列表');

        const afterSaveAndRestore = await page.evaluate<{
          nowTitle: string;
          nowKey: string | null;
          savedBDirty: boolean;
          savedBManual: boolean;
          savedBNodeTitle: string;
        }>(
          `const recB = await TL.draftDb.get(${JSON.stringify(setup.keyB)});` +
            `return {` +
            `  nowTitle: TL.store.project.meta.title,` +
            `  nowKey: TL.drafts.currentKey,` +
            `  savedBDirty: Boolean(recB?.dirty),` +
            `  savedBManual: Boolean(recB?.manual),` +
            `  savedBNodeTitle: recB ? (Object.values(JSON.parse(recB.json).nodes)[0]?.title ?? '') : '',` +
            `};`,
        );
        assert.strictEqual(afterSaveAndRestore.nowTitle, '草稿甲');
        assert.strictEqual(afterSaveAndRestore.nowKey, setup.keyA);
        assert.strictEqual(afterSaveAndRestore.savedBManual, true);
        assert.strictEqual(afterSaveAndRestore.savedBDirty, false);
        assert.strictEqual(afterSaveAndRestore.savedBNodeTitle, '乙-待处理改动');

        // 3) 修改当前甲 -> 选「直接恢复」回乙，验证甲保留先前保存内容
        await page.evaluate(
          `const id = Object.keys(TL.store.project.nodes)[0];` +
            `TL.store.setField(id, 'title', '甲-将被直接丢弃的修改'); return true;`,
        );
        await hlp.press('d', { ctrlKey: true, shiftKey: true });
        await hlp.waitFor('document.querySelectorAll(".dialog-drafts .draft-item").length === 2', '列表加载');
        await page.evaluate(
          `const li = document.querySelector('.draft-item[data-draft-key=' + ${JSON.stringify(setup.keyB)} + ']');` +
            `li.querySelector('.draft-actions .btn').click(); return true;`,
        );
        await hlp.waitFor('document.querySelectorAll(".overlay").length >= 2', '三选一确认框');
        await clickTopDialogBtn(page, '直接恢复');
        await hlp.waitFor('!document.querySelector(".overlay")', '直接恢复完成');

        const afterDiscardRestore = await page.evaluate<{
          nowTitle: string;
          nowKey: string | null;
          recANodeTitle: string;
        }>(
          `const recA = await TL.draftDb.get(${JSON.stringify(setup.keyA)});` +
            `return {` +
            `  nowTitle: TL.store.project.meta.title,` +
            `  nowKey: TL.drafts.currentKey,` +
            `  recANodeTitle: recA ? (Object.values(JSON.parse(recA.json).nodes)[0]?.title ?? '') : '',` +
            `};`,
        );
        assert.strictEqual(afterDiscardRestore.nowTitle, '草稿乙');
        assert.strictEqual(afterDiscardRestore.nowKey, setup.keyB);
        assert.strictEqual(afterDiscardRestore.recANodeTitle, '甲内容');
      });

      await suite.check('删除非当前草稿：原地刷新列表，当前编辑区内容不受影响', async () => {
        await hlp.press('d', { ctrlKey: true, shiftKey: true });
        await hlp.waitFor('document.querySelectorAll(".dialog-drafts .draft-item").length === 2', '打开列表');
        const targetKey = await page.evaluate<string>(
          `const li = document.querySelector('.dialog-drafts .draft-item:not(.is-current)');` +
            `const key = li.dataset.draftKey;` +
            `li.querySelector('.btn-danger').click();` +
            `return key;`,
        );
        await hlp.waitFor('document.querySelectorAll(".overlay").length >= 2', '删除确认框');
        const dlg = await readTopDialog(page);
        assert.strictEqual(dlg?.title, '删除这份草稿？');
        await clickTopDialogBtn(page, '删除草稿');
        await hlp.waitFor('document.querySelectorAll(".dialog-drafts .draft-item").length === 1', '列表原地刷新');

        const after = await page.evaluate<{
          listOpen: boolean;
          remainingKeys: string[];
          curTitle: string;
          nodes: number;
        }>(
          `return {` +
            `  listOpen: !!document.querySelector('.dialog-drafts'),` +
            `  remainingKeys: (await TL.draftDb.list()).map((x) => x.key),` +
            `  curTitle: TL.store.project.meta.title,` +
            `  nodes: TL.store.nodeCount(),` +
            `};`,
        );
        assert.strictEqual(after.listOpen, true);
        assert.strictEqual(after.remainingKeys.includes(targetKey), false);
        assert.strictEqual(after.remainingKeys.length, 1);
        assert.strictEqual(after.curTitle, '草稿乙');
        assert.strictEqual(after.nodes, 1);
        await clickTopDialogBtn(page, '关闭');
      });
    });

    /* ================================================================ *
     * 3. startup: 启动恢复弹窗、sessionStorage 静音、仅手动草稿不弹框
     * ================================================================ */
    await suite.section('startup', async () => {
      await suite.check('存在 manual: false 临时草稿时，页面重载弹出「恢复上次的草稿？」并可恢复', async () => {
        await resetClean(page);
        await page.evaluate(
          `const s = TL.store;` +
            `const id = s.addNodeToAxis(s.activePage().axes[0].id);` +
            `s.setField(id, 'title', '崩溃前临时节点');` +
            `await TL.drafts.flush();` +
            `return true;`,
        );
        await reloadAndReady(page, hlp);
        await hlp.waitFor('!!document.querySelector(".overlay .dialog")', '启动恢复弹窗');
        const dlg = await readTopDialog(page);
        assert.strictEqual(dlg?.title, '恢复上次的草稿？');
        assert.strictEqual(dlg?.hasMute, true);
        assert.deepStrictEqual(dlg?.buttons, ['丢弃草稿', '恢复']);

        await clickTopDialogBtn(page, '恢复');
        await hlp.waitFor('!document.querySelector(".overlay")', '恢复后关闭弹窗');
        const restored = await page.evaluate<{
          titles: string[];
          dirty: boolean;
          status: string;
          key: string | null;
        }>(
          `return {` +
            `  titles: Object.values(TL.store.project.nodes).map((n) => n.title),` +
            `  dirty: TL.store.isDirty(),` +
            `  status: document.getElementById('status')?.textContent ?? '',` +
            `  key: TL.drafts.currentKey,` +
            `};`,
        );
        assert.ok(restored.titles.includes('崩溃前临时节点'));
        assert.strictEqual(restored.dirty, true);
        assert.match(restored.status, /已修改，尚未保存/);
        assert.ok(restored.key && restored.key.startsWith('dr_'));
      });

      await suite.check('勾选「本次会话不再提示」（sessionStorage）后同会话不再弹框而静默恢复', async () => {
        await resetClean(page);
        await page.evaluate(
          `const s = TL.store;` +
            `const id = s.addNodeToAxis(s.activePage().axes[0].id);` +
            `s.setField(id, 'title', '首次触发静音');` +
            `await TL.drafts.flush();` +
            `return true;`,
        );
        await reloadAndReady(page, hlp);
        await hlp.waitFor('!!document.querySelector(".overlay .dialog")', '启动恢复弹窗');
        await page.evaluate(
          `const box = document.querySelector('.overlay .check input[type="checkbox"]');` +
            `if (!box) throw new Error('找不到不再提示勾选框');` +
            `box.checked = true;` +
            `box.dispatchEvent(new Event('change', { bubbles: true }));` +
            `return true;`,
        );
        await clickTopDialogBtn(page, '丢弃草稿');
        await hlp.waitFor('!document.querySelector(".overlay")', '丢弃后关闭');

        const muted = await page.evaluate<{ flag: string | null; apiMuted: boolean }>(
          `return { flag: sessionStorage.getItem('timeline-edit.draft.muted'), apiMuted: TL.draftDb.muted };`,
        );
        assert.strictEqual(muted.flag, '1');
        assert.strictEqual(muted.apiMuted, true);

        // 再建一条临时草稿并调用 checkStartupRecovery / 重载：应不弹框并自动静默恢复
        await page.evaluate(
          `const s = TL.store;` +
            `const id = s.addNodeToAxis(s.activePage().axes[0].id);` +
            `s.setField(id, 'title', '静音后静默恢复节点');` +
            `await TL.drafts.flush();` +
            `return true;`,
        );
        await reloadAndReady(page, hlp);

        const silent = await page.evaluate<{
          overlay: boolean;
          titles: string[];
          muted: boolean;
        }>(
          `return {` +
            `  overlay: !!document.querySelector('.overlay'),` +
            `  titles: Object.values(TL.store.project.nodes).map((n) => n.title),` +
            `  muted: TL.draftDb.muted,` +
            `};`,
        );
        assert.strictEqual(silent.muted, true);
        assert.strictEqual(silent.overlay, false, '静音期间启动不应弹出询问框');
        assert.ok(silent.titles.includes('静音后静默恢复节点'));
      });

      await suite.check('只有 manual: true 已保存草稿时，启动不弹恢复框', async () => {
        await resetClean(page);
        await page.evaluate(
          `const s = TL.store;` +
            `const id = s.addNodeToAxis(s.activePage().axes[0].id);` +
            `s.setField(id, 'title', '仅已保存草稿');` +
            `await TL.drafts.saveManual();` +
            `return true;`,
        );
        await reloadAndReady(page, hlp);
        const state = await page.evaluate<{ overlay: boolean; count: number; manual: boolean }>(
          `const list = await TL.draftDb.list();` +
            `return {` +
            `  overlay: !!document.querySelector('.overlay'),` +
            `  count: list.length,` +
            `  manual: Boolean(list[0]?.manual),` +
            `};`,
        );
        assert.strictEqual(state.overlay, false);
        assert.strictEqual(state.count, 1);
        assert.strictEqual(state.manual, true);
      });
    });

    /* ================================================================ *
     * 4. merge: 一致静默恢复、三方合并冲突拦截/写回保留 PNG、完全覆盖、缺失/损坏重选
     * ================================================================ */
    await suite.section('merge', async () => {
      const png = makePng(4, 4, [200, 80, 60]);

      await suite.check('本地 zip 与草稿完全一致：不弹对比窗，静默关联句柄并从本地包恢复嵌入 PNG 字节', async () => {
        await resetClean(page);
        const res = await page.evaluate<{
          restored: boolean;
          mergeShown: boolean;
          hasHandle: boolean;
          dirty: boolean;
          toast: string;
          restoredBytes: number[];
        }>(
          `const dir = await navigator.storage.getDirectory();` +
            `const handle = await dir.getFileHandle('same-' + Date.now() + '.zip', { create: true });` +
            `window.showSaveFilePicker = async () => handle;` +
            `const s = TL.store;` +
            `const n = s.addNodeToAxis(s.activePage().axes[0].id);` +
            `s.setField(n, 'title', '一致项目节点');` +
            `const pngBytes = new Uint8Array(${JSON.stringify([...png])});` +
            `TL.assets.adopt('as_same', pngBytes, 'image/png');` +
            `s.addAsset({ id: 'as_same', name: 'same.png', mime: 'image/png', mode: 'embed', size: pngBytes.length }, n);` +
            `await TL.actions.saveAs();` +
            `for (let i = 0; i < 40 && !TL.fsio.hasHandle; i++) await new Promise((r) => setTimeout(r, 20));` +
            `await TL.drafts.saveManual();` +
            `const rec = await TL.draftDb.get(TL.drafts.currentKey);` +
            `TL.store.reset(); TL.assets.clear(); TL.fsio.reset(); TL.drafts.resetSession();` +
            `const beforeClear = TL.assets.bytesOf('as_same');` +
            `if (beforeClear !== null) throw new Error('测试前应已清空内存图片');` +
            `const restored = await TL.drafts.restore(rec);` +
            `return {` +
            `  restored,` +
            `  mergeShown: !!document.querySelector('.dialog-merge'),` +
            `  hasHandle: TL.fsio.hasHandle,` +
            `  dirty: TL.store.isDirty(),` +
            `  toast: document.getElementById('toast')?.textContent ?? '',` +
            `  restoredBytes: Array.from(TL.assets.bytesOf('as_same') ?? []),` +
            `};`,
        );
        assert.strictEqual(res.restored, true);
        assert.strictEqual(res.mergeShown, false);
        assert.strictEqual(res.hasHandle, true);
        assert.strictEqual(res.dirty, false);
        assert.match(res.toast, /草稿与本地文件一致/);
        assert.deepStrictEqual(res.restoredBytes, [...png]);
      });

      await suite.check('单边改动 + 双边冲突（标题 + 多行正文）：行级差异高亮、自动合并项展示、未选完拦截并写回保留 PNG', async () => {
        await resetClean(page);
        const setup = await setupOpfsConflictScenario(page, png, 'merge-conflict');

        await page.evaluate(
          `const rec = await TL.draftDb.get(${JSON.stringify(setup.key)});` +
            `window.__restorePromise = TL.drafts.restore(rec);` +
            `return true;`,
        );
        await hlp.waitFor('!!document.querySelector(".dialog-merge")', '三方合并对比弹窗');

        const view = await page.evaluate<{
          conflictIds: string[];
          hasDelLine: boolean;
          hasAddLine: boolean;
          autoItems: number;
          autoText: string;
          mergeBtnBefore: string;
        }>(
          `const box = document.querySelector('.dialog-merge');` +
            `return {` +
            `  conflictIds: Array.from(box.querySelectorAll('.merge-conflict')).map((el) => el.dataset.conflictId ?? ''),` +
            `  hasDelLine: !!box.querySelector('.merge-diff-line.is-del'),` +
            `  hasAddLine: !!box.querySelector('.merge-diff-line.is-add'),` +
            `  autoItems: box.querySelectorAll('.merge-auto-item').length,` +
            `  autoText: box.querySelector('.merge-auto')?.textContent ?? '',` +
            `  mergeBtnBefore: box.querySelector('.btn-primary')?.textContent ?? '',` +
            `};`,
        );
        assert.strictEqual(view.conflictIds.length, 2);
        assert.ok(view.conflictIds.includes(`node:${setup.nodeId}:title`));
        assert.ok(view.conflictIds.includes(`node:${setup.nodeId}:body`));
        assert.strictEqual(view.hasDelLine, true, '多行正文冲突应渲染 .is-del 差异行');
        assert.strictEqual(view.hasAddLine, true, '多行正文冲突应渲染 .is-add 差异行');
        assert.ok(view.autoItems >= 3, `应列出至少 3 项自动合并改动，实际 ${view.autoItems}`);
        assert.match(view.autoText, /时刻/);
        assert.match(view.mergeBtnBefore, /还有 2 项/);

        // 1) 0 项已选直接点合并 -> 被拦截
        await page.evaluate('document.querySelector(".dialog-merge .btn-primary").click(); return true;');
        const blocked1 = await page.evaluate<{ open: boolean; warn: string }>(
          `return {` +
            `  open: !!document.querySelector('.dialog-merge'),` +
            `  warn: document.querySelector('.dialog-merge .merge-warning')?.textContent ?? '',` +
            `};`,
        );
        assert.strictEqual(blocked1.open, true);
        assert.match(blocked1.warn, /还有 2 项冲突没有选择/);

        // 2) 只选第 1 项再点合并 -> 仍被拦截
        await page.evaluate(
          `const first = document.querySelector('.dialog-merge .merge-conflict[data-conflict-id$=":title"] input[value="draft"]');` +
            `first.click();` +
            `document.querySelector('.dialog-merge .btn-primary').click();` +
            `return true;`,
        );
        const blocked2 = await page.evaluate<{ open: boolean; warn: string; btn: string }>(
          `return {` +
            `  open: !!document.querySelector('.dialog-merge'),` +
            `  warn: document.querySelector('.dialog-merge .merge-warning')?.textContent ?? '',` +
            `  btn: document.querySelector('.dialog-merge .btn-primary')?.textContent ?? '',` +
            `};`,
        );
        assert.strictEqual(blocked2.open, true);
        assert.match(blocked2.warn, /还有 1 项冲突没有选择/);
        assert.match(blocked2.btn, /还有 1 项/);

        // 3) 批量「全部用本地」后，把标题改选为「草稿」，形成混合决策后写回本地
        const btnReady = await page.evaluate<string>(
          `document.querySelector('.dialog-merge [data-action="all-local"]').click();` +
            `document.querySelector('.dialog-merge .merge-conflict[data-conflict-id$=":title"] input[value="draft"]').click();` +
            `return document.querySelector('.dialog-merge .btn-primary')?.textContent ?? '';`,
        );
        assert.strictEqual(btnReady, '合并并写回本地');

        await page.evaluate('document.querySelector(".dialog-merge .btn-primary").click(); return true;');
        const written = await page.evaluate<{
          ok: boolean;
          localTitle: string;
          localBody: string;
          localTime: string;
          hasDraftNode: boolean;
          hasLocalNode: boolean;
          zipAssetBytes: number[];
          editorAssetBytes: number[];
          hasBackup: boolean;
          toast: string;
          hasUndoAction: boolean;
        }>(
          `const ok = await window.__restorePromise;` +
            `const m = window.__mergeTest;` +
            `const raw = new Uint8Array(await (await m.handle.getFile()).arrayBuffer());` +
            `const entries = await TL.core.readZip(raw);` +
            `const projEntry = entries.find((e) => e.name === 'project.json');` +
            `const localProj = JSON.parse(new TextDecoder().decode(projEntry.bytes));` +
            `const assetEntry = entries.find((e) => e.name === 'assets/as_img1.png');` +
            `return {` +
            `  ok,` +
            `  localTitle: localProj.nodes[m.nodeId].title,` +
            `  localBody: localProj.nodes[m.nodeId].body,` +
            `  localTime: localProj.nodes[m.nodeId].time,` +
            `  hasDraftNode: !!localProj.nodes[m.draftNodeId],` +
            `  hasLocalNode: !!localProj.nodes[m.localNodeId],` +
            `  zipAssetBytes: assetEntry ? Array.from(assetEntry.bytes) : [],` +
            `  editorAssetBytes: Array.from(TL.assets.bytesOf('as_img1') ?? []),` +
            `  hasBackup: !!(await TL.draftDb.getBackup()),` +
            `  toast: document.getElementById('toast')?.textContent ?? '',` +
            `  hasUndoAction: !!document.querySelector('#toast .toast-action'),` +
            `};`,
        );
        assert.strictEqual(written.ok, true);
        assert.strictEqual(written.localTitle, '草稿标题');
        assert.strictEqual(written.localBody, '第一行\n本地改的第二行\n第三行');
        assert.strictEqual(written.localTime, '10:30');
        assert.strictEqual(written.hasDraftNode, true);
        assert.strictEqual(written.hasLocalNode, true);
        assert.deepStrictEqual(written.zipAssetBytes, setup.pngBytes, '写回后的本地 zip 必须完好保留同 ID 嵌入 PNG 字节');
        assert.deepStrictEqual(written.editorAssetBytes, setup.pngBytes);
        assert.strictEqual(written.hasBackup, true);
        assert.match(written.toast, /已恢复草稿并写回本地/);
        assert.strictEqual(written.hasUndoAction, true);
      });

      await suite.check('二次确认「用草稿完全覆盖本地」：取消回退对比窗，确认后覆盖本地并保留嵌入 PNG', async () => {
        // 先还原备份回到合并前冲突状态
        const reverted = await page.evaluate<boolean>('return await TL.draftMerge.restoreLatestBackup();');
        assert.strictEqual(reverted, true);

        await page.evaluate(
          `const m = window.__mergeTest;` +
            `TL.store.reset(); TL.assets.clear(); TL.fsio.reset(); TL.drafts.resetSession();` +
            `const fresh = await TL.draftDb.get(m.key);` +
            `window.__restorePromise = TL.drafts.restore(fresh);` +
            `return true;`,
        );
        await hlp.waitFor('!!document.querySelector(".dialog-merge")', '合并对比弹窗');

        // 点危险按钮「用草稿完全覆盖本地」-> 弹出二次确认 -> 先点「再想想」取消
        await page.evaluate('document.querySelector(".dialog-merge .btn-danger").click(); return true;');
        await hlp.waitFor('document.querySelectorAll(".overlay").length >= 2', '完全覆盖二次确认框');
        const confirmDlg = await readTopDialog(page);
        assert.strictEqual(confirmDlg?.title, '完全覆盖本地项目？');
        await clickTopDialogBtn(page, '再想想');

        const stayedInMerge = await page.evaluate<boolean>(
          `return !!document.querySelector('.dialog-merge') && document.querySelectorAll('.overlay').length === 1;`,
        );
        assert.strictEqual(stayedInMerge, true);

        // 再点「用草稿完全覆盖本地」并点「覆盖本地」确认
        await page.evaluate('document.querySelector(".dialog-merge .btn-danger").click(); return true;');
        await hlp.waitFor('document.querySelectorAll(".overlay").length >= 2', '完全覆盖二次确认框');
        await clickTopDialogBtn(page, '覆盖本地');

        const overwritten = await page.evaluate<{
          ok: boolean;
          localTitle: string;
          localTime: string;
          localBody: string;
          hasDraftNode: boolean;
          hasLocalNode: boolean;
          zipAssetBytes: number[];
        }>(
          `const ok = await window.__restorePromise;` +
            `const m = window.__mergeTest;` +
            `const raw = new Uint8Array(await (await m.handle.getFile()).arrayBuffer());` +
            `const entries = await TL.core.readZip(raw);` +
            `const localProj = JSON.parse(new TextDecoder().decode(entries.find((e) => e.name === 'project.json').bytes));` +
            `const assetEntry = entries.find((e) => e.name === 'assets/as_img1.png');` +
            `return {` +
            `  ok,` +
            `  localTitle: localProj.nodes[m.nodeId].title,` +
            `  localTime: localProj.nodes[m.nodeId].time,` +
            `  localBody: localProj.nodes[m.nodeId].body,` +
            `  hasDraftNode: !!localProj.nodes[m.draftNodeId],` +
            `  hasLocalNode: !!localProj.nodes[m.localNodeId],` +
            `  zipAssetBytes: assetEntry ? Array.from(assetEntry.bytes) : [],` +
            `};`,
        );
        assert.strictEqual(overwritten.ok, true);
        assert.strictEqual(overwritten.localTitle, '草稿标题');
        assert.strictEqual(overwritten.localTime, '09:00', '完全覆盖后本地独有的时刻应被草稿替换');
        assert.match(overwritten.localBody, /草稿新增第四行/);
        assert.strictEqual(overwritten.hasDraftNode, true);
        assert.strictEqual(overwritten.hasLocalNode, false);
        assert.deepStrictEqual(overwritten.zipAssetBytes, [...png]);
      });

      await suite.check('本地句柄文件缺失或损坏时弹出「无法读取本地项目」，支持「仅恢复草稿」与「重新选择本地文件」', async () => {
        // 1) 删除 OPFS 文件 -> 触发 missing -> 选「仅恢复草稿」
        await page.evaluate(
          `const m = window.__mergeTest;` +
            `await m.dir.removeEntry(m.fileName);` +
            `TL.store.reset(); TL.assets.clear(); TL.fsio.reset(); TL.drafts.resetSession();` +
            `const rec = await TL.draftDb.get(m.key);` +
            `window.__missingRestore = TL.drafts.restore(rec);` +
            `return true;`,
        );
        await hlp.waitFor('!!document.querySelector(".overlay .dialog")', '无法读取本地项目弹窗（缺失）');
        const missingDlg = await readTopDialog(page);
        assert.strictEqual(missingDlg?.title, '无法读取本地项目');
        assert.match(missingDlg?.text ?? '', /找不到本地文件/);
        assert.deepStrictEqual(missingDlg?.buttons, ['取消', '仅恢复草稿', '重新选择本地文件']);
        await clickTopDialogBtn(page, '仅恢复草稿');
        const onlyDraftOk = await page.evaluate<{ ok: boolean; title: string }>(
          `const ok = await window.__missingRestore;` +
            `return { ok, title: TL.store.findNode(window.__mergeTest.nodeId)?.title ?? '' };`,
        );
        assert.strictEqual(onlyDraftOk.ok, true);
        assert.strictEqual(onlyDraftOk.title, '草稿标题');

        // 2) 损坏本地 zip -> 触发 invalid -> 选「重新选择本地文件」指向有效 zip
        await page.evaluate(
          `const m = window.__mergeTest;` +
            `const badHandle = await m.dir.getFileHandle('corrupt-' + Date.now() + '.zip', { create: true });` +
            `const bw = await badHandle.createWritable();` +
            `await bw.write(new Uint8Array([1, 2, 3, 4, 5, 6]));` +
            `await bw.close();` +
            `const goodHandle = await m.dir.getFileHandle('reselected.zip', { create: true });` +
            `const rec = await TL.draftDb.get(m.key);` +
            `const draftProj = JSON.parse(rec.json);` +
            `const packed = await TL.fsio.packProject(draftProj, { as_img1: m.pngBytes });` +
            `const gw = await goodHandle.createWritable();` +
            `await gw.write(packed.bytes);` +
            `await gw.close();` +
            `rec.fileHandle = badHandle;` +
            `await TL.draftDb.put(rec);` +
            `window.showOpenFilePicker = async () => [goodHandle];` +
            `TL.store.reset(); TL.assets.clear(); TL.fsio.reset(); TL.drafts.resetSession();` +
            `window.__reselectRestore = TL.drafts.restore(await TL.draftDb.get(m.key));` +
            `return true;`,
        );
        await hlp.waitFor('!!document.querySelector(".overlay .dialog")', '无法读取本地项目弹窗（损坏）');
        const corruptDlg = await readTopDialog(page);
        assert.strictEqual(corruptDlg?.title, '无法读取本地项目');
        assert.match(corruptDlg?.text ?? '', /本地文件无法解析/);
        await clickTopDialogBtn(page, '重新选择本地文件');
        await hlp.waitFor('!document.querySelector(".overlay")', '重选文件恢复完成');

        const reselected = await page.evaluate<{
          ok: boolean;
          fileName: string;
          hasHandle: boolean;
          assetBytes: number[];
        }>(
          `const ok = await window.__reselectRestore;` +
            `return {` +
            `  ok,` +
            `  fileName: TL.fsio.fileName,` +
            `  hasHandle: TL.fsio.hasHandle,` +
            `  assetBytes: Array.from(TL.assets.bytesOf('as_img1') ?? []),` +
            `};`,
        );
        assert.strictEqual(reselected.ok, true);
        assert.strictEqual(reselected.fileName, 'reselected.zip');
        assert.strictEqual(reselected.hasHandle, true);
        assert.deepStrictEqual(reselected.assetBytes, [...png]);
      });
    });

    /* ================================================================ *
     * 5. backup: Toast「撤销写回」、列表底部「恢复备份」、写权限失效降级下载
     * ================================================================ */
    await suite.section('backup', async () => {
      const png = makePng(4, 4, [60, 140, 210]);

      await suite.check('合并写回后点 Toast「撤销写回」：本地 zip 字节、草稿记录与编辑区全部还原', async () => {
        await resetClean(page);
        const setup = await setupOpfsConflictScenario(page, png, 'backup-toast');
        const preSnapshot = await page.evaluate<{
          preBytes: number[];
          preRecJson: string;
          preRecTitle: string;
        }>(
          `const m = window.__mergeTest;` +
            `const preBytes = new Uint8Array(await (await m.handle.getFile()).arrayBuffer());` +
            `const rec = await TL.draftDb.get(m.key);` +
            `window.__preBytes = preBytes;` +
            `window.__preRec = rec;` +
            `window.__restorePromise = TL.drafts.restore(rec);` +
            `return { preBytes: Array.from(preBytes), preRecJson: rec.json, preRecTitle: rec.title };`,
        );
        await hlp.waitFor('!!document.querySelector(".dialog-merge")', '合并对比弹窗');
        await page.evaluate(
          `document.querySelector('.dialog-merge [data-action="all-draft"]').click();` +
            `document.querySelector('.dialog-merge .btn-primary').click(); return true;`,
        );
        const ok = await page.evaluate<boolean>('return await window.__restorePromise;');
        assert.strictEqual(ok, true);

        await hlp.waitFor('!!document.querySelector("#toast .toast-action")', 'Toast 撤销写回按钮');
        await hlp.click('#toast .toast-action');
        await hlp.waitFor('!(await TL.draftDb.getBackup())', '备份已还原并清除');
        await sleep(100);

        const afterUndo = await page.evaluate<{
          localBytes: number[];
          recJson: string;
          editorTitle: string;
          currentKey: string | null;
        }>(
          `const m = window.__mergeTest;` +
            `const localBytes = new Uint8Array(await (await m.handle.getFile()).arrayBuffer());` +
            `const rec = await TL.draftDb.get(m.key);` +
            `return {` +
            `  localBytes: Array.from(localBytes),` +
            `  recJson: rec?.json ?? '',` +
            `  editorTitle: TL.store.findNode(m.nodeId)?.title ?? '',` +
            `  currentKey: TL.drafts.currentKey,` +
            `};`,
        );
        assert.deepStrictEqual(afterUndo.localBytes, preSnapshot.preBytes, '本地 zip 字节应完全还原');
        assert.strictEqual(afterUndo.recJson, preSnapshot.preRecJson, '草稿记录应完全还原');
        assert.strictEqual(afterUndo.editorTitle, '草稿标题', '编辑区应载入写回前的草稿内容');
        assert.strictEqual(afterUndo.currentKey, setup.key);
      });

      await suite.check('覆盖写回后在草稿列表底部点「恢复备份」：原地刷新并还原本地与草稿', async () => {
        // 先重新触发覆盖写回
        await page.evaluate(
          `const m = window.__mergeTest;` +
            `TL.store.reset(); TL.assets.clear(); TL.fsio.reset(); TL.drafts.resetSession();` +
            `window.__restorePromise = TL.drafts.restore(await TL.draftDb.get(m.key));` +
            `return true;`,
        );
        await hlp.waitFor('!!document.querySelector(".dialog-merge")', '合并对比弹窗');
        await page.evaluate('document.querySelector(".dialog-merge .btn-danger").click(); return true;');
        await hlp.waitFor('document.querySelectorAll(".overlay").length >= 2', '覆盖确认框');
        await clickTopDialogBtn(page, '覆盖本地');
        const ok = await page.evaluate<boolean>('return await window.__restorePromise;');
        assert.strictEqual(ok, true);

        // 打开草稿列表，验证底部备份条并点击「恢复备份」
        await hlp.press('d', { ctrlKey: true, shiftKey: true });
        await hlp.waitFor(
          '!!document.querySelector(".dialog-drafts [data-action=\\"restore-backup\\"]")',
          '草稿列表底部恢复备份按钮',
        );
        await hlp.click('.dialog-drafts [data-action="restore-backup"]');
        await hlp.waitFor(
          '!document.querySelector(".dialog-drafts [data-role=\\"writeback-backup\\"]")',
          '备份条原地消失',
        );

        const afterBar = await page.evaluate<{
          localBytes: number[];
          preBytes: number[];
          recJson: string;
          preRecJson: string;
          localTimeRestored: string;
        }>(
          `const m = window.__mergeTest;` +
            `const localBytes = new Uint8Array(await (await m.handle.getFile()).arrayBuffer());` +
            `const entries = await TL.core.readZip(localBytes);` +
            `const localProj = JSON.parse(new TextDecoder().decode(entries.find((e) => e.name === 'project.json').bytes));` +
            `const rec = await TL.draftDb.get(m.key);` +
            `return {` +
            `  localBytes: Array.from(localBytes),` +
            `  preBytes: Array.from(window.__preBytes),` +
            `  recJson: rec?.json ?? '',` +
            `  preRecJson: window.__preRec.json,` +
            `  localTimeRestored: localProj.nodes[m.nodeId].time,` +
            `};`,
        );
        assert.deepStrictEqual(afterBar.localBytes, afterBar.preBytes);
        assert.strictEqual(afterBar.recJson, afterBar.preRecJson);
        assert.strictEqual(afterBar.localTimeRestored, '10:30');
        await clickTopDialogBtn(page, '关闭');
      });

      await suite.check('原句柄写权限失效时「恢复备份」自动降级为触发浏览器下载备份 zip', async () => {
        // 先再做一次合并写回生成 backup
        await page.evaluate(
          `const m = window.__mergeTest;` +
            `TL.store.reset(); TL.assets.clear(); TL.fsio.reset(); TL.drafts.resetSession();` +
            `window.__restorePromise = TL.drafts.restore(await TL.draftDb.get(m.key));` +
            `return true;`,
        );
        await hlp.waitFor('!!document.querySelector(".dialog-merge")', '合并对比弹窗');
        await page.evaluate(
          `document.querySelector('.dialog-merge [data-action="all-draft"]').click();` +
            `document.querySelector('.dialog-merge .btn-primary').click(); return true;`,
        );
        assert.strictEqual(await page.evaluate<boolean>('return await window.__restorePromise;'), true);

        clearDownloadDir();
        const fallback = await page.evaluate<{
          ok: boolean;
          toast: string;
          backupBytes: number[];
          stillHasBackup: boolean;
        }>(
          `const backup = await TL.draftDb.getBackup();` +
            `const proto = FileSystemFileHandle.prototype;` +
            `const origQuery = proto.queryPermission;` +
            `const origReq = proto.requestPermission;` +
            `proto.queryPermission = async () => 'denied';` +
            `proto.requestPermission = async () => 'denied';` +
            `let ok;` +
            `try {` +
            `  ok = await TL.draftMerge.restoreLatestBackup();` +
            `} finally {` +
            `  proto.queryPermission = origQuery;` +
            `  proto.requestPermission = origReq;` +
            `}` +
            `return {` +
            `  ok,` +
            `  toast: document.getElementById('toast')?.textContent ?? '',` +
            `  backupBytes: Array.from(backup.bytes),` +
            `  stillHasBackup: !!(await TL.draftDb.getBackup()),` +
            `};`,
        );
        assert.strictEqual(fallback.ok, false);
        assert.match(fallback.toast, /已下载写回前备份/);
        assert.strictEqual(fallback.stillHasBackup, true);

        const dl = await waitDownload(/\.zip$/);
        assert.deepStrictEqual([...dl.bytes], fallback.backupBytes, '下载的备份 zip 字节必须与备份记录一致');
      });
    });

    await resetClean(page);
    assert.deepStrictEqual(page.errors, [], `页面不应有异常：${page.errors.join(' | ')}`);
    suite.finish();
  } finally {
    clearDownloadDir();
    await browser.close();
    server.close();
  }
}

await main();
