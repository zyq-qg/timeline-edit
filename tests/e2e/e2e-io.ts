/* 第 4 阶段 E2E 测试：文件选择器 ID 共用、句柄读写往返、另存为嵌入路径素材、拖放打开与损坏包/脏数据保护。
 *   node tests/e2e/e2e-io.ts
 *   node tests/e2e/e2e-io.ts --section=picker,handle,saveas-embed,drop-protect
 */

import assert from 'node:assert/strict';
import { launch, sleep, type CdpPage } from '../harness/cdp.ts';
import {
  DIST_INDEX_URL,
  attachBrowser,
  createSuite,
  makePng,
} from '../harness/helpers.ts';

async function waitForReady(page: CdpPage): Promise<void> {
  await page.evaluate('await TL.readyPromise; return true;');
}

async function resetClean(page: CdpPage): Promise<void> {
  await page.evaluate(`
    await TL.drafts.abandonCurrent();
    TL.store.reset();
    TL.fsio.reset();
    TL.store.select(null);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return true;
  `);
}

const MEMORY_HANDLE_HELPER = `
  function createMemoryHandle(initialName, initialBytes) {
    let stored = initialBytes ? new Uint8Array(initialBytes) : new Uint8Array(0);
    return {
      name: initialName,
      getBytes() {
        return new Uint8Array(stored);
      },
      async getFile() {
        return new File([stored], initialName, { type: 'application/zip' });
      },
      async createWritable() {
        const chunks = [];
        return {
          async write(data) {
            if (data instanceof Uint8Array) {
              chunks.push(new Uint8Array(data));
            } else if (data instanceof ArrayBuffer) {
              chunks.push(new Uint8Array(data));
            } else if (data instanceof Blob) {
              chunks.push(new Uint8Array(await data.arrayBuffer()));
            } else {
              throw new TypeError('不支持的写入数据类型');
            }
          },
          async close() {
            const total = chunks.reduce((s, c) => s + c.byteLength, 0);
            const merged = new Uint8Array(total);
            let offset = 0;
            for (const c of chunks) {
              merged.set(c, offset);
              offset += c.byteLength;
            }
            stored = merged;
          },
        };
      },
    };
  }
`;

const suite = createSuite('e2e-io');
const browser = await launch({});

try {
  const page = await browser.newPage(DIST_INDEX_URL);
  const hlp = attachBrowser(browser, page);
  await waitForReady(page);

  const samplePng = [...makePng(32, 24, [90, 140, 220])];
  const dropPng = [...makePng(24, 24, [200, 110, 80])];

  /* ================================================================= *
   * 1. picker：打开 / 首次无句柄保存 / 另存为共用同一 picker id 且建议 .zip
   * ================================================================= */
  await suite.section('picker', async () => {
    await suite.check('打开、首次无句柄保存与另存为全部共用 timeline-edit-project 且建议 .zip', async () => {
      await resetClean(page);
      const res = await page.evaluate<{
        openCalls: Array<{ id?: string; multiple?: boolean; acceptZip?: string[] }>;
        saveCalls: Array<{ id?: string; suggestedName?: string; acceptZip?: string[] }>;
        hasHandleAfterSave: boolean;
      }>(`
        ${MEMORY_HANDLE_HELPER}
        const ax = TL.store.activePage().axes[0].id;
        const n = TL.store.addNodeToAxis(ax);
        TL.store.setField(n, 'title', '目录记忆测试');
        TL.store.setProjectTitle('我的时间轴故事');
        const packed = await TL.fsio.pack();
        const memHandle = createMemoryHandle('memory-project.zip', packed.bytes);

        const openCalls = [];
        const saveCalls = [];
        const origOpen = window.showOpenFilePicker;
        const origSave = window.showSaveFilePicker;
        window.showOpenFilePicker = async (opts) => {
          openCalls.push({
            id: opts?.id,
            multiple: opts?.multiple,
            acceptZip: opts?.types?.[0]?.accept?.['application/zip'],
          });
          return [memHandle];
        };
        window.showSaveFilePicker = async (opts) => {
          saveCalls.push({
            id: opts?.id,
            suggestedName: opts?.suggestedName,
            acceptZip: opts?.types?.[0]?.accept?.['application/zip'],
          });
          return memHandle;
        };

        try {
          // 1) 打开
          await TL.fsio.open();
          // 2) 清空句柄后首次保存（应走 saveAs 并使用同一 id）
          TL.fsio.reset();
          await TL.fsio.save();
          // 3) 已有句柄时再保存（应直接写回，不再弹 showSaveFilePicker）
          await TL.fsio.save();
          // 4) 显式另存为
          await TL.fsio.saveAs();
        } finally {
          window.showOpenFilePicker = origOpen;
          window.showSaveFilePicker = origSave;
        }

        return {
          openCalls,
          saveCalls,
          hasHandleAfterSave: TL.fsio.hasHandle,
        };
      `);

      assert.strictEqual(res.openCalls.length, 1);
      assert.strictEqual(res.saveCalls.length, 2, '首次无句柄保存 + 另存为各弹 1 次，有句柄保存不再弹');
      assert.strictEqual(res.hasHandleAfterSave, true);

      const expectedId = 'timeline-edit-project';
      assert.ok(expectedId.length <= 32, 'picker id 长度不能超过 32');
      assert.strictEqual(res.openCalls[0]?.id, expectedId);
      assert.strictEqual(res.openCalls[0]?.multiple, false);
      assert.ok(res.openCalls[0]?.acceptZip?.includes('.zip'));

      for (const call of res.saveCalls) {
        assert.strictEqual(call.id, expectedId, '保存与打开必须共用同一个 picker id');
        assert.ok(call.suggestedName && /\.zip$/.test(call.suggestedName), `建议文件名应以 .zip 结尾，实际：${call.suggestedName}`);
        assert.ok(call.acceptZip?.includes('.zip'));
      }
    });

    assert.deepStrictEqual(page.errors, [], 'picker 节不应产生页面错误');
  });

  /* ================================================================= *
   * 2. handle：内存句柄另存为 ZIP64 → 修改后保存写回同句柄 → 重置重开 100% 恢复
   * ================================================================= */
  await suite.section('handle', async () => {
    await suite.check('内存句柄：另存为 ZIP64 包 → 修改标题后直接保存写回 → 重置重开 100% 完整恢复', async () => {
      await resetClean(page);

      const setup = await page.evaluate<{
        p1: string;
        p2: string;
        n1: string;
        c1: string;
        n2: string;
      }>(`
        ${MEMORY_HANDLE_HELPER}
        const memHandle = createMemoryHandle('rich-project.zip');
        window.__ioMemHandle = memHandle;
        window.__ioPickerCounts = { open: 0, save: 0 };
        window.__ioOrigPickers = {
          open: window.showOpenFilePicker,
          save: window.showSaveFilePicker,
        };
        window.showOpenFilePicker = async () => {
          window.__ioPickerCounts.open++;
          return [memHandle];
        };
        window.showSaveFilePicker = async () => {
          window.__ioPickerCounts.save++;
          return memHandle;
        };

        const s = TL.store;
        s.setProjectTitle('多页完整往返项目');
        const p1 = s.activePage().id;
        s.setPageTitle(p1, '首页剧本');
        const ax1 = s.activePage().axes[0].id;
        const n1 = s.addNodeToAxis(ax1);
        s.setField(n1, 'title', '初始节点标题');
        s.setField(n1, 'time', '2026-05-01 10:00');
        s.setField(n1, 'body', '第一行正文\\n第二行正文');
        s.setField(n1, 'color', '#e8837e');

        const c1 = s.addChild(n1);
        s.setField(c1, 'title', '子节点标题');
        s.addLink(c1, { type: 'web', target: 'https://example.org/scene', label: '分镜参考' });

        const pngBytes = new Uint8Array(${JSON.stringify(samplePng)});
        TL.assets.adopt('as_h1', pngBytes, 'image/png');
        s.addAsset({ id: 'as_h1', name: 'hero.png', mime: 'image/png', mode: 'embed', size: pngBytes.length }, n1);

        const p2 = s.addPage('第二页支线');
        const ax2 = s.findPage(p2).axes[0].id;
        const n2 = s.addNodeToAxis(ax2);
        s.setField(n2, 'title', '第二页目标');
        s.addLink(n1, { type: 'node', target: n2, label: '跨页引用' });

        // 设置浏览状态：横向视图、圆角连接线、折叠 n1、激活第二页
        s.setView('horizontal');
        s.setConnector('rounded');
        s.toggleCollapse(n1);
        s.setActivePage(p2);
        s.select(null);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return { p1, p2, n1, c1, n2 };
      `);

      try {
        // 1) 另存为写入 ZIP64 包
        await hlp.click('#btn-save-as');
        await hlp.waitFor(
          'TL.fsio.hasHandle === true && TL.store.isDirty() === false && /已保存到/.test(document.getElementById("toast")?.textContent ?? "")',
          '另存为写入句柄完成',
        );

        const afterSaveAs = await page.evaluate<{
          saveCalls: number;
          fileName: string;
          entryNames: string[];
          version: number;
          format: string;
          titleInZip: string;
          pngMatched: boolean;
        }>(`
          const bytes = window.__ioMemHandle.getBytes();
          const entries = await TL.core.readZip(bytes);
          const jsonEntry = entries.find((e) => e.name === 'project.json');
          const imgEntry = entries.find((e) => e.name === 'assets/as_h1.png');
          const parsed = JSON.parse(new TextDecoder().decode(jsonEntry.bytes));
          const expectedPng = ${JSON.stringify(samplePng)};
          const actualPng = imgEntry ? Array.from(imgEntry.bytes) : [];
          return {
            saveCalls: window.__ioPickerCounts.save,
            fileName: TL.fsio.fileName,
            entryNames: entries.map((e) => e.name),
            version: parsed.version,
            format: parsed.format,
            titleInZip: parsed.nodes[${JSON.stringify(setup.n1)}]?.title ?? '',
            pngMatched: actualPng.length === expectedPng.length && actualPng.every((v, i) => v === expectedPng[i]),
          };
        `);
        assert.strictEqual(afterSaveAs.saveCalls, 1);
        assert.strictEqual(afterSaveAs.fileName, 'rich-project.zip');
        assert.strictEqual(afterSaveAs.version, 4);
        assert.strictEqual(afterSaveAs.format, 'timeline-edit');
        assert.strictEqual(afterSaveAs.titleInZip, '初始节点标题');
        assert.ok(afterSaveAs.entryNames.includes('project.json'));
        assert.ok(afterSaveAs.entryNames.includes('assets/as_h1.png'));
        assert.strictEqual(afterSaveAs.pngMatched, true, 'ZIP 内嵌入的 PNG 字节应 100% 一致');

        // 2) 修改节点标题后调用保存（应直接写回同一句柄，不再弹 showSaveFilePicker）
        await page.evaluate(`
          TL.store.setField(${JSON.stringify(setup.n1)}, 'title', '写回后的新标题');
          return true;
        `);
        assert.strictEqual(await page.evaluate<boolean>('return TL.store.isDirty();'), true);

        await hlp.click('#btn-save');
        await hlp.waitFor('TL.store.isDirty() === false', '修改后保存写回完成');

        const afterSave = await page.evaluate<{ saveCalls: number; titleInZip: string }>(`
          const entries = await TL.core.readZip(window.__ioMemHandle.getBytes());
          const jsonEntry = entries.find((e) => e.name === 'project.json');
          const parsed = JSON.parse(new TextDecoder().decode(jsonEntry.bytes));
          return {
            saveCalls: window.__ioPickerCounts.save,
            titleInZip: parsed.nodes[${JSON.stringify(setup.n1)}]?.title ?? '',
          };
        `);
        assert.strictEqual(afterSave.saveCalls, 1, '再次保存应直接写回原句柄，不再弹选择器');
        assert.strictEqual(afterSave.titleInZip, '写回后的新标题');

        // 3) 完全重置后从同一句柄重新打开，验证文字、多页、层级、链接、浏览状态与 PNG 字节 100% 恢复
        await resetClean(page);
        assert.strictEqual(await page.evaluate<number>('return TL.store.nodeCount();'), 0);
        assert.strictEqual(await page.evaluate<boolean>('return TL.assets.has("as_h1");'), false);

        await hlp.click('#btn-open');
        await hlp.waitFor(
          `TL.store.nodeCount() === 3 && /已打开 rich-project\\.zip/.test(document.getElementById("toast")?.textContent ?? "")`,
          '重新打开项目完成',
        );

        const restored = await page.evaluate<{
          openCalls: number;
          hasHandle: boolean;
          projectTitle: string;
          pageTitles: string[];
          n1Title: string;
          n1Time: string;
          n1Body: string;
          n1Color: string;
          n1Children: string[];
          c1Title: string;
          n1Links: Array<{ type: string; target: string; label: string }>;
          c1Links: Array<{ type: string; target: string; label: string }>;
          n2Title: string;
          view: string;
          connector: string;
          activePage: string;
          n1Collapsed: boolean;
          hasAsset: boolean;
          pngMatched: boolean;
          blobUrl: string | null;
        }>(`
          const s = TL.store;
          const n1 = s.findNode(${JSON.stringify(setup.n1)});
          const c1 = s.findNode(${JSON.stringify(setup.c1)});
          const n2 = s.findNode(${JSON.stringify(setup.n2)});
          const bytes = TL.assets.bytesOf('as_h1');
          const expectedPng = ${JSON.stringify(samplePng)};
          const actualPng = bytes ? Array.from(bytes) : [];
          return {
            openCalls: window.__ioPickerCounts.open,
            hasHandle: TL.fsio.hasHandle,
            projectTitle: s.project.meta.title,
            pageTitles: s.project.pages.map((p) => p.title),
            n1Title: n1?.title ?? '',
            n1Time: n1?.time ?? '',
            n1Body: n1?.body ?? '',
            n1Color: n1?.color ?? '',
            n1Children: n1?.children ?? [],
            c1Title: c1?.title ?? '',
            n1Links: n1?.links ?? [],
            c1Links: c1?.links ?? [],
            n2Title: n2?.title ?? '',
            view: s.viewState.view,
            connector: s.viewState.connector,
            activePage: s.viewState.activePage,
            n1Collapsed: s.isCollapsed(${JSON.stringify(setup.n1)}),
            hasAsset: TL.assets.has('as_h1'),
            pngMatched: actualPng.length === expectedPng.length && actualPng.every((v, i) => v === expectedPng[i]),
            blobUrl: TL.assets.urlOf('as_h1'),
          };
        `);

        assert.strictEqual(restored.openCalls, 1);
        assert.strictEqual(restored.hasHandle, true);
        assert.strictEqual(restored.projectTitle, '多页完整往返项目');
        assert.deepStrictEqual(restored.pageTitles, ['首页剧本', '第二页支线']);
        assert.strictEqual(restored.n1Title, '写回后的新标题');
        assert.strictEqual(restored.n1Time, '2026-05-01 10:00');
        assert.strictEqual(restored.n1Body, '第一行正文\n第二行正文');
        assert.strictEqual(restored.n1Color, '#e8837e');
        assert.deepStrictEqual(restored.n1Children, [setup.c1]);
        assert.strictEqual(restored.c1Title, '子节点标题');
        assert.deepStrictEqual(restored.n1Links, [{ type: 'node', target: setup.n2, label: '跨页引用' }]);
        assert.deepStrictEqual(restored.c1Links, [{ type: 'web', target: 'https://example.org/scene', label: '分镜参考' }]);
        assert.strictEqual(restored.n2Title, '第二页目标');
        assert.strictEqual(restored.view, 'horizontal');
        assert.strictEqual(restored.connector, 'rounded');
        assert.strictEqual(restored.activePage, setup.p2);
        assert.strictEqual(restored.n1Collapsed, true);
        assert.strictEqual(restored.hasAsset, true);
        assert.strictEqual(restored.pngMatched, true, '重新打开后 PNG 字节必须 100% 完整恢复');
        assert.ok(restored.blobUrl?.startsWith('blob:'));
      } finally {
        await page.evaluate(`
          if (window.__ioOrigPickers) {
            window.showOpenFilePicker = window.__ioOrigPickers.open;
            window.showSaveFilePicker = window.__ioOrigPickers.save;
          }
          return true;
        `);
      }
    });

    assert.deepStrictEqual(page.errors, [], 'handle 节不应产生页面错误');
  });

  /* ================================================================= *
   * 3. saveas-embed：另存为前询问收进已加载字节的 path 素材
   * ================================================================= */
  await suite.section('saveas-embed', async () => {
    await suite.check('另存为时询问是否收进已加载的 path 图片：选收进后转为 embed 并写入字节', async () => {
      await resetClean(page);
      await page.evaluate(`
        ${MEMORY_HANDLE_HELPER}
        const memHandle = createMemoryHandle('embedded-saveas.zip');
        window.__saveAsHandle = memHandle;
        window.__saveAsPickerCount = 0;
        window.__origSavePicker = window.showSaveFilePicker;
        window.showSaveFilePicker = async () => {
          window.__saveAsPickerCount++;
          return memHandle;
        };

        const ax = TL.store.activePage().axes[0].id;
        const n = TL.store.addNodeToAxis(ax);
        TL.store.setField(n, 'title', '含路径图片节点');
        const bytes = new Uint8Array(${JSON.stringify(samplePng)});
        TL.assets.adopt('as_path1', bytes, 'image/png');
        TL.store.addAsset({
          id: 'as_path1',
          name: 'linked.png',
          mime: 'image/png',
          mode: 'path',
          path: 'D:\\\\素材\\\\linked.png',
          size: bytes.length,
        }, n);
        return true;
      `);

      try {
        // 1) 点另存为先弹询问框；点「取消」时不触发保存，素材保持 path
        await hlp.click('#btn-save-as');
        await hlp.waitFor('!!document.querySelector(".overlay .dialog")', '另存为路径询问框');
        const promptText = await page.evaluate<{ title: string | null; text: string | null }>(`
          return {
            title: document.querySelector('.overlay .dialog-title')?.textContent ?? null,
            text: document.querySelector('.overlay .dialog-text')?.textContent ?? null,
          };
        `);
        assert.strictEqual(promptText.title, '另存为');
        assert.ok(promptText.text?.includes('只存路径') && promptText.text.includes('一并收进'));

        await page.evaluate(`
          const cancelBtn = Array.from(document.querySelectorAll('.overlay .dialog-actions .btn')).find((b) => b.textContent === '取消');
          cancelBtn.click();
          return true;
        `);
        await hlp.waitFor('!document.querySelector(".overlay .dialog")', '取消另存为关闭弹窗');
        assert.strictEqual(await page.evaluate<number>('return window.__saveAsPickerCount;'), 0);
        assert.strictEqual(await page.evaluate<string>('return TL.store.project.assets.as_path1.mode;'), 'path');

        // 2) 再次点另存为并选「收进文件」
        await hlp.click('#btn-save-as');
        await hlp.waitFor('!!document.querySelector(".overlay .dialog .btn-primary")', '再次弹出收进询问框');
        await hlp.click('.overlay .dialog .btn-primary');
        await hlp.waitFor(
          '!document.querySelector(".overlay .dialog") && TL.fsio.hasHandle === true && TL.store.isDirty() === false',
          '收进并另存为完成',
        );

        const result = await page.evaluate<{
          pickerCalls: number;
          modeAfter: string;
          fileAfter: string;
          zipHasImage: boolean;
          zipAssetMode: string;
          pngMatched: boolean;
        }>(`
          const entries = await TL.core.readZip(window.__saveAsHandle.getBytes());
          const main = JSON.parse(new TextDecoder().decode(entries.find((e) => e.name === 'project.json').bytes));
          const imgEntry = entries.find((e) => e.name === 'assets/as_path1.png');
          const expected = ${JSON.stringify(samplePng)};
          const actual = imgEntry ? Array.from(imgEntry.bytes) : [];
          return {
            pickerCalls: window.__saveAsPickerCount,
            modeAfter: TL.store.project.assets.as_path1.mode,
            fileAfter: TL.store.project.assets.as_path1.file,
            zipHasImage: Boolean(imgEntry),
            zipAssetMode: main.assets.as_path1?.mode ?? '',
            pngMatched: actual.length === expected.length && actual.every((v, i) => v === expected[i]),
          };
        `);
        assert.strictEqual(result.pickerCalls, 1);
        assert.strictEqual(result.modeAfter, 'embed');
        assert.strictEqual(result.fileAfter, 'assets/as_path1.png');
        assert.strictEqual(result.zipAssetMode, 'embed');
        assert.strictEqual(result.zipHasImage, true);
        assert.strictEqual(result.pngMatched, true, '新包内必须包含完整的 PNG 图片字节');
      } finally {
        await page.evaluate(`
          window.showSaveFilePicker = window.__origSavePicker;
          return true;
        `);
      }
    });

    assert.deepStrictEqual(page.errors, [], 'saveas-embed 节不应产生页面错误');
  });

  /* ================================================================= *
   * 4. drop-protect：拖入打开 .zip、坏包保护当前节点与图片 URL、脏状态确认拦截
   * ================================================================= */
  await suite.section('drop-protect', async () => {
    await suite.check('向窗口派发拖入单个 .zip 文件可正常打开项目并恢复图片', async () => {
      await resetClean(page);
      await page.evaluate(`
        const ax = TL.store.activePage().axes[0].id;
        const n = TL.store.addNodeToAxis(ax);
        TL.store.setField(n, 'title', '拖入打开的节点');
        const png = new Uint8Array(${JSON.stringify(dropPng)});
        TL.assets.adopt('as_drop', png, 'image/png');
        TL.store.addAsset({ id: 'as_drop', name: 'drop.png', mime: 'image/png', mode: 'embed', size: png.length }, n);
        const packed = await TL.fsio.pack();
        window.__droppedZipBytes = packed.bytes;

        TL.store.reset();
        TL.fsio.reset();
        const file = new File([window.__droppedZipBytes], 'dropped-project.zip', { type: 'application/zip' });
        const dt = new DataTransfer();
        dt.items.add(file);
        window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
        return true;
      `);

      await hlp.waitFor(
        'TL.store.nodeCount() === 1 && /已打开 dropped-project\\.zip/.test(document.getElementById("toast")?.textContent ?? "")',
        '拖入 zip 打开项目',
      );
      await hlp.waitFor('document.querySelector(".thumb-zoom img")?.naturalWidth === 24', '拖入项目图片渲染完成');

      const opened = await page.evaluate<{ title: string; hasImg: boolean; fileName: string }>(`
        const id = TL.store.activePage().axes[0].nodes[0];
        return {
          title: TL.store.findNode(id)?.title ?? '',
          hasImg: TL.assets.has('as_drop'),
          fileName: TL.fsio.fileName,
        };
      `);
      assert.strictEqual(opened.title, '拖入打开的节点');
      assert.strictEqual(opened.hasImg, true);
      assert.strictEqual(opened.fileName, 'dropped-project.zip');
    });

    await suite.check('已有节点与已加载图片时载入损坏 zip（缺 project.json / 坏 CRC）报错拦截且现场毫发无损', async () => {
      await resetClean(page);
      const safe = await page.evaluate<{ nodeId: string; beforeUrl: string; imgSrc: string | null }>(`
        const ax = TL.store.activePage().axes[0].id;
        const n = TL.store.addNodeToAxis(ax);
        TL.store.setField(n, 'title', '不可丢失的节点');
        TL.store.setField(n, 'body', '正在编辑的正文');
        const png = new Uint8Array(${JSON.stringify(dropPng)});
        const beforeUrl = TL.assets.adopt('as_safe', png, 'image/png');
        TL.store.addAsset({ id: 'as_safe', name: 'safe.png', mime: 'image/png', mode: 'embed', size: png.length }, n);
        TL.store.markSaved('file');
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const img = document.querySelector('li.node[data-node-id="' + n + '"] .thumb-zoom img');
        return { nodeId: n, beforeUrl, imgSrc: img?.getAttribute('src') ?? null };
      `);
      await hlp.waitFor('document.querySelector(".thumb-zoom img")?.naturalWidth === 24', '已有图片就绪');
      assert.strictEqual(safe.imgSrc, safe.beforeUrl);

      // 在页面内包装 console.error，仅拦截本用例预期触发的「损坏 zip」错误日志，其余意外错误仍正常上报
      await page.evaluate(`
        window.__expectedOpenErrors = [];
        window.__origConsoleError = console.error;
        console.error = function (...args) {
          const msg = args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ');
          if (/project\\.json|CRC|校验失败|不是有效|损坏/.test(msg)) {
            window.__expectedOpenErrors.push(msg);
            return;
          }
          return window.__origConsoleError.apply(console, args);
        };
        return true;
      `);

      try {
        // 1) 缺 project.json 的 zip
        await page.evaluate(`
          const badNoJson = await TL.core.writeZip([{ name: 'readme.txt', bytes: 'not a timeline project' }]);
          const dt = new DataTransfer();
          dt.items.add(new File([badNoJson], 'missing-json.zip', { type: 'application/zip' }));
          window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
          return true;
        `);
        await hlp.waitFor('!!document.querySelector(".overlay .dialog")', '缺 project.json 报错弹窗');
        const err1 = await page.evaluate<{ title: string | null; msg: string | null }>(`
          return {
            title: document.querySelector('.overlay .dialog-title')?.textContent ?? null,
            msg: document.querySelector('.overlay .dialog-text')?.textContent ?? null,
          };
        `);
        assert.strictEqual(err1.title, '打开失败');
        assert.ok(err1.msg?.includes('project.json'), `应提示缺 project.json，实际：${err1.msg}`);
        await hlp.click('.overlay .dialog .btn-primary');
        await hlp.waitFor('!document.querySelector(".overlay .dialog")', '关闭报错弹窗 1');

        // 2) 损坏 CRC 的 zip（篡改嵌入素材字节，触发 CRC32 校验失败）
        await page.evaluate(`
          const tempStore = TL.core.createStore();
          const ax = tempStore.activePage().axes[0].id;
          const tn = tempStore.addNodeToAxis(ax);
          tempStore.setField(tn, 'title', '坏包节点');
          const markerBytes = new TextEncoder().encode('CORRUPT-CRC-TARGET-PAYLOAD-123456');
          tempStore.addAsset({ id: 'as_bad', name: 'bad.bin', mime: 'application/octet-stream', mode: 'embed', size: markerBytes.length }, tn);
          const zipBytes = await TL.core.writeZip([
            { name: 'project.json', bytes: tempStore.serialize() },
            { name: 'assets/as_bad.bin', bytes: markerBytes },
          ]);
          const needle = new TextEncoder().encode('CORRUPT-CRC-TARGET');
          let hit = -1;
          outer: for (let i = 0; i <= zipBytes.length - needle.length; i++) {
            for (let j = 0; j < needle.length; j++) {
              if (zipBytes[i + j] !== needle[j]) continue outer;
            }
            hit = i;
            break;
          }
          if (hit < 0) throw new Error('未找到 CRC 篡改锚点');
          zipBytes[hit] = zipBytes[hit] ^ 0xff;
          const dt = new DataTransfer();
          dt.items.add(new File([zipBytes], 'corrupt-crc.zip', { type: 'application/zip' }));
          window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
          return true;
        `);
        await hlp.waitFor('!!document.querySelector(".overlay .dialog")', '坏 CRC 报错弹窗');
        const err2 = await page.evaluate<{ title: string | null; msg: string | null }>(`
          return {
            title: document.querySelector('.overlay .dialog-title')?.textContent ?? null,
            msg: document.querySelector('.overlay .dialog-text')?.textContent ?? null,
          };
        `);
        assert.strictEqual(err2.title, '打开失败');
        assert.ok(/CRC|损坏|校验失败/.test(err2.msg ?? ''), `应提示 CRC 损坏，实际：${err2.msg}`);
        await hlp.click('.overlay .dialog .btn-primary');
        await hlp.waitFor('!document.querySelector(".overlay .dialog")', '关闭报错弹窗 2');

        // 验证当前正在编辑的节点与已加载图片 URL 毫发无损
        const intact = await page.evaluate<{
          expectedErrorCount: number;
          nodeCount: number;
          title: string;
          body: string;
          hasAsset: boolean;
          currentUrl: string | null;
          domSrc: string | null;
          naturalWidth: number;
        }>(`
          const node = TL.store.findNode(${JSON.stringify(safe.nodeId)});
          const img = document.querySelector('li.node[data-node-id="' + ${JSON.stringify(safe.nodeId)} + '"] .thumb-zoom img');
          return {
            expectedErrorCount: window.__expectedOpenErrors.length,
            nodeCount: TL.store.nodeCount(),
            title: node?.title ?? '',
            body: node?.body ?? '',
            hasAsset: TL.assets.has('as_safe'),
            currentUrl: TL.assets.urlOf('as_safe'),
            domSrc: img?.getAttribute('src') ?? null,
            naturalWidth: img?.naturalWidth ?? 0,
          };
        `);
        assert.strictEqual(intact.expectedErrorCount, 2);
        assert.strictEqual(intact.nodeCount, 1);
        assert.strictEqual(intact.title, '不可丢失的节点');
        assert.strictEqual(intact.body, '正在编辑的正文');
        assert.strictEqual(intact.hasAsset, true);
        assert.strictEqual(intact.currentUrl, safe.beforeUrl, '已加载图片的 ObjectURL 必须保持原样未重建/未清空');
        assert.strictEqual(intact.domSrc, safe.beforeUrl);
        assert.strictEqual(intact.naturalWidth, 24);
      } finally {
        await page.evaluate(`
          if (window.__origConsoleError) {
            console.error = window.__origConsoleError;
          }
          return true;
        `);
      }
    });

    await suite.check('有未保存修改时执行新建、打开或拖入 zip 先弹放弃修改确认框，点取消保留现场', async () => {
      await resetClean(page);
      const state = await page.evaluate<{ nodeId: string; beforeUrl: string }>(`
        const ax = TL.store.activePage().axes[0].id;
        const n = TL.store.addNodeToAxis(ax);
        TL.store.setField(n, 'title', '未保存的编辑现场');
        const png = new Uint8Array(${JSON.stringify(dropPng)});
        const beforeUrl = TL.assets.adopt('as_dirty', png, 'image/png');
        TL.store.addAsset({ id: 'as_dirty', name: 'dirty.png', mime: 'image/png', mode: 'embed', size: png.length }, n);

        window.__dirtyOpenPickerCalls = 0;
        window.__dirtyOrigOpenPicker = window.showOpenFilePicker;
        window.showOpenFilePicker = async () => {
          window.__dirtyOpenPickerCalls++;
          return [];
        };
        return { nodeId: n, beforeUrl };
      `);
      assert.strictEqual(await page.evaluate<boolean>('return TL.store.isDirty();'), true);

      try {
        // 1) 点击「新建项目」→ 弹确认框 → 点「返回」保留现场
        await hlp.click('#btn-new');
        await hlp.waitFor('!!document.querySelector(".overlay .dialog")', '新建放弃确认框');
        const newConfirm = await page.evaluate<{ title: string | null; msg: string | null }>(`
          return {
            title: document.querySelector('.overlay .dialog-title')?.textContent ?? null,
            msg: document.querySelector('.overlay .dialog-text')?.textContent ?? null,
          };
        `);
        assert.strictEqual(newConfirm.title, '放弃未保存的修改？');
        assert.ok(newConfirm.msg?.includes('新建项目'));
        await hlp.click('.overlay .dialog-actions .btn:first-child');
        await hlp.waitFor('!document.querySelector(".overlay .dialog")', '取消新建关闭确认框');

        // 2) 点击「打开项目」→ 弹确认框 → 点「返回」保留现场且不调起选择器
        await hlp.click('#btn-open');
        await hlp.waitFor('!!document.querySelector(".overlay .dialog")', '打开放弃确认框');
        const openConfirm = await page.evaluate<{ title: string | null; msg: string | null }>(`
          return {
            title: document.querySelector('.overlay .dialog-title')?.textContent ?? null,
            msg: document.querySelector('.overlay .dialog-text')?.textContent ?? null,
          };
        `);
        assert.strictEqual(openConfirm.title, '放弃未保存的修改？');
        assert.ok(openConfirm.msg?.includes('打开别的项目'));
        await hlp.click('.overlay .dialog-actions .btn:first-child');
        await hlp.waitFor('!document.querySelector(".overlay .dialog")', '取消打开关闭确认框');
        await sleep(50);

        // 3) 拖入一个有效 .zip → 同样先弹放弃确认框 → 点「返回」保留现场
        await page.evaluate(`
          const otherStore = TL.core.createStore();
          const ax = otherStore.activePage().axes[0].id;
          otherStore.setField(otherStore.addNodeToAxis(ax), 'title', '外来项目');
          const zipBytes = await TL.core.writeZip([{ name: 'project.json', bytes: otherStore.serialize() }]);
          const dt = new DataTransfer();
          dt.items.add(new File([zipBytes], 'incoming.zip', { type: 'application/zip' }));
          window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
          return true;
        `);
        await hlp.waitFor('!!document.querySelector(".overlay .dialog")', '拖入 zip 放弃确认框');
        await hlp.click('.overlay .dialog-actions .btn:first-child');
        await hlp.waitFor('!document.querySelector(".overlay .dialog")', '取消拖入关闭确认框');

        const preserved = await page.evaluate<{
          openCalls: number;
          dirty: boolean;
          title: string;
          url: string | null;
        }>(`
          return {
            openCalls: window.__dirtyOpenPickerCalls,
            dirty: TL.store.isDirty(),
            title: TL.store.findNode(${JSON.stringify(state.nodeId)})?.title ?? '',
            url: TL.assets.urlOf('as_dirty'),
          };
        `);
        assert.strictEqual(preserved.openCalls, 0, '取消放弃确认时不应调起系统文件选择器');
        assert.strictEqual(preserved.dirty, true);
        assert.strictEqual(preserved.title, '未保存的编辑现场');
        assert.strictEqual(preserved.url, state.beforeUrl);
      } finally {
        await page.evaluate(`
          window.showOpenFilePicker = window.__dirtyOrigOpenPicker;
          return true;
        `);
      }
    });

    assert.deepStrictEqual(page.errors, [], 'drop-protect 节不应产生页面错误');
  });
} finally {
  await browser.close();
}

suite.finish(`e2e-io：全部 ${suite.passed} 项文件读写与保护 E2E 通过`);
