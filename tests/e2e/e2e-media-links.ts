/* 第 4 阶段 E2E 测试：媒体导入/重关联、图片灯箱与音视频预览、四类链接跳转与右键节点链接剪贴板。
 *   node tests/e2e/e2e-media-links.ts
 *   node tests/e2e/e2e-media-links.ts --section=import,player,links
 */

import assert from 'node:assert/strict';
import { launch, sleep, type CdpPage } from '../harness/cdp.ts';
import {
  DIST_INDEX_URL,
  attachBrowser,
  createSuite,
  makePng,
  type BrowserHelper,
} from '../harness/helpers.ts';

interface SetupIds {
  pageId: string;
  axisId: string;
  a: string;
  b: string;
}

async function waitForReady(page: CdpPage): Promise<void> {
  await page.evaluate('await TL.readyPromise; return true;');
}

async function nextFrames(page: CdpPage, count = 2): Promise<void> {
  await page.evaluate(
    `for (let i = 0; i < ${count}; i++) {` +
      `  await new Promise((r) => requestAnimationFrame(r));` +
      `} return true;`,
  );
}

async function resetWithTwoNodes(page: CdpPage): Promise<SetupIds> {
  return page.evaluate<SetupIds>(`
    await TL.drafts.abandonCurrent();
    TL.store.reset();
    TL.fsio.reset();
    const pageId = TL.store.activePage().id;
    const axisId = TL.store.activePage().axes[0].id;
    const a = TL.store.addNodeToAxis(axisId);
    TL.store.setField(a, 'title', '节点甲');
    const b = TL.store.addNodeToAxis(axisId);
    TL.store.setField(b, 'title', '节点乙');
    TL.store.select(null);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return { pageId, axisId, a, b };
  `);
}

async function clickMenuItem(page: CdpPage, hlp: BrowserHelper, label: string): Promise<void> {
  await hlp.waitFor('!!document.querySelector(".menu")', '右键菜单打开');
  const ok = await page.evaluate<boolean>(
    `const item = Array.from(document.querySelectorAll('.menu .menu-item'))` +
      `  .find((el) => el.querySelector('.menu-label')?.textContent === ${JSON.stringify(label)});` +
      `if (!item) throw new Error('找不到菜单项：' + ${JSON.stringify(label)});` +
      `if (item.disabled) throw new Error('菜单项已禁用：' + ${JSON.stringify(label)});` +
      `item.click(); return true;`,
  );
  assert.strictEqual(ok, true);
  await nextFrames(page);
}

const suite = createSuite('e2e-media-links');
const browser = await launch({});

try {
  const page = await browser.newPage(DIST_INDEX_URL);
  const hlp = attachBrowser(browser, page);
  await waitForReady(page);

  const pngBytesA = [...makePng(120, 80, [210, 95, 65])];
  const pngBytesB = [...makePng(80, 60, [65, 165, 210])];
  const pngBytesC = [...makePng(60, 60, [85, 185, 110])];

  /* ================================================================= *
   * 1. import：导入模式弹窗、embed/path、>200MB 提示、缺失重关联、失败保护
   * ================================================================= */
  await suite.section('import', async () => {
    await suite.check('导入模式弹窗初始未选中主按钮禁用；选嵌入与只存路径分别登记并渲染缩略图', async () => {
      const ids = await resetWithTwoNodes(page);

      // 先导入 embed 模式
      await page.evaluate(`
        const file = new File([new Uint8Array(${JSON.stringify(pngBytesA)})], 'embed-pic.png', { type: 'image/png' });
        window.__importPromise = TL.importer.importMediaFiles(${JSON.stringify(ids.a)}, [file]);
        return true;
      `);
      await hlp.waitFor('document.querySelectorAll(".overlay .choice").length === 2', '导入模式弹窗');

      const initialState = await page.evaluate<{
        pickedCount: number;
        checkedStates: Array<string | null>;
        primaryDisabled: boolean;
        modes: Array<string | undefined>;
      }>(`
        const choices = Array.from(document.querySelectorAll('.overlay .choice'));
        const primary = document.querySelector('.overlay .dialog .btn-primary');
        return {
          pickedCount: document.querySelectorAll('.overlay .choice.is-picked').length,
          checkedStates: choices.map((c) => c.getAttribute('aria-checked')),
          primaryDisabled: Boolean(primary?.disabled),
          modes: choices.map((c) => c.dataset.mode),
        };
      `);
      assert.strictEqual(initialState.pickedCount, 0, '初始两项均不应选中');
      assert.deepStrictEqual(initialState.checkedStates, ['false', 'false']);
      assert.strictEqual(initialState.primaryDisabled, true, '未选择方式前主按钮应禁用');
      assert.deepStrictEqual(initialState.modes, ['embed', 'path']);

      // 未选时尝试点击主按钮：弹窗不应关闭
      await page.evaluate(`document.querySelector('.overlay .dialog .btn-primary').click(); return true;`);
      await sleep(50);
      assert.strictEqual(
        await page.evaluate<boolean>('return !!document.querySelector(".overlay .choice");'),
        true,
        '未选模式时主按钮禁用且不关闭弹窗',
      );

      // 选择「嵌入项目」
      await hlp.click('.overlay .choice[data-mode="embed"]');
      const afterPick = await page.evaluate<{
        pickedMode: string | undefined;
        ariaChecked: string | null;
        primaryDisabled: boolean;
      }>(`
        const btn = document.querySelector('.overlay .choice[data-mode="embed"]');
        const primary = document.querySelector('.overlay .dialog .btn-primary');
        return {
          pickedMode: btn?.classList.contains('is-picked') ? btn.dataset.mode : undefined,
          ariaChecked: btn?.getAttribute('aria-checked') ?? null,
          primaryDisabled: Boolean(primary?.disabled),
        };
      `);
      assert.strictEqual(afterPick.pickedMode, 'embed');
      assert.strictEqual(afterPick.ariaChecked, 'true');
      assert.strictEqual(afterPick.primaryDisabled, false, '选中后主按钮应启用');

      await hlp.click('.overlay .dialog .btn-primary');
      await page.evaluate('await window.__importPromise; return true;');
      await hlp.waitFor(
        `document.querySelectorAll('li.node[data-node-id="${ids.a}"] .thumb-zoom img').length === 1`,
        'embed 缩略图渲染',
      );

      // 再导入 path 模式
      await page.evaluate(`
        const file = new File([new Uint8Array(${JSON.stringify(pngBytesB)})], 'path-pic.png', { type: 'image/png' });
        window.__importPromise = TL.importer.importMediaFiles(${JSON.stringify(ids.a)}, [file]);
        return true;
      `);
      await hlp.waitFor('document.querySelectorAll(".overlay .choice").length === 2', '第二次导入弹窗');
      await hlp.click('.overlay .choice[data-mode="path"]');
      await hlp.click('.overlay .dialog .btn-primary');
      await page.evaluate('await window.__importPromise; return true;');
      await hlp.waitFor(
        `document.querySelectorAll('li.node[data-node-id="${ids.a}"] .thumb-zoom img').length === 2`,
        'path 缩略图渲染',
      );

      const verify = await page.evaluate<{
        assets: Array<{ id: string; mode: string; file: string; name: string; hasBytes: boolean; url: string | null }>;
        panelBadges: string[];
        imgSrcs: Array<string | null>;
      }>(`
        TL.store.select(${JSON.stringify(ids.a)});
        await new Promise((r) => requestAnimationFrame(r));
        const node = TL.store.findNode(${JSON.stringify(ids.a)});
        const assets = node.media.map((m) => {
          const a = TL.store.project.assets[m.asset];
          return {
            id: m.asset,
            mode: a.mode,
            file: a.file,
            name: a.name,
            hasBytes: TL.assets.has(m.asset),
            url: TL.assets.urlOf(m.asset),
          };
        });
        const panelBadges = Array.from(document.querySelectorAll('#panel .panel-image .badge')).map((e) => e.textContent ?? '');
        const imgSrcs = Array.from(document.querySelectorAll('li.node[data-node-id="${ids.a}"] .thumb-zoom img')).map((img) => img.getAttribute('src'));
        return { assets, panelBadges, imgSrcs };
      `);
      assert.strictEqual(verify.assets.length, 2);
      assert.strictEqual(verify.assets[0]?.mode, 'embed');
      assert.strictEqual(verify.assets[0]?.file, `assets/${verify.assets[0]?.id}.png`);
      assert.strictEqual(verify.assets[0]?.hasBytes, true);
      assert.ok(verify.assets[0]?.url?.startsWith('blob:'));
      assert.strictEqual(verify.assets[1]?.mode, 'path');
      assert.strictEqual(verify.assets[1]?.file, '');
      assert.strictEqual(verify.assets[1]?.hasBytes, true);
      assert.ok(verify.assets[1]?.url?.startsWith('blob:'));
      assert.deepStrictEqual(verify.panelBadges, ['嵌入', '仅路径']);
      assert.ok(verify.imgSrcs.every((s) => typeof s === 'string' && s.startsWith('blob:')));
    });

    await suite.check('超过 200MB 的媒体提示体积偏大但不阻断导入', async () => {
      const ids = await resetWithTwoNodes(page);
      await page.evaluate(`
        const file = new File([new Uint8Array(${JSON.stringify(pngBytesA)})], 'huge-cover.png', { type: 'image/png' });
        Object.defineProperty(file, 'size', { value: TL.core.MAX_EMBED_BYTES + 1024 });
        const dt = new DataTransfer();
        dt.items.add(file);
        const card = document.querySelector('li.node[data-node-id="' + ${JSON.stringify(ids.a)} + '"] .node-card');
        card.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
        return true;
      `);
      await hlp.waitFor('!!document.querySelector(".overlay .choice[data-mode=\\"embed\\"]")', '超限文件导入弹窗');
      await hlp.click('.overlay .choice[data-mode="embed"]');
      await hlp.click('.overlay .dialog .btn-primary');
      await hlp.waitFor('/项目文件会很大/.test(document.getElementById("toast")?.textContent ?? "")', '超限提示文案');

      const res = await page.evaluate<{
        toastText: string;
        toastWarn: boolean;
        mediaCount: number;
        assetCount: number;
        thumbCount: number;
      }>(`
        const toast = document.getElementById('toast');
        return {
          toastText: toast?.textContent ?? '',
          toastWarn: Boolean(toast?.classList.contains('toast-warn')),
          mediaCount: TL.store.findNode(${JSON.stringify(ids.a)})?.media.length ?? 0,
          assetCount: Object.keys(TL.store.project.assets).length,
          thumbCount: document.querySelectorAll('li.node[data-node-id="' + ${JSON.stringify(ids.a)} + '"] .thumb-zoom img').length,
        };
      `);
      assert.ok(/项目文件会很大/.test(res.toastText), `应提示体积偏大，实际：${res.toastText}`);
      assert.strictEqual(res.toastWarn, true);
      assert.strictEqual(res.mediaCount, 1);
      assert.strictEqual(res.assetCount, 1);
      assert.strictEqual(res.thumbCount, 1, '超限提示不应阻断缩略图渲染');
    });

    await suite.check('会话缺失字节时卡片与状态栏显示未关联数，按文件名批量 relink 后立即恢复缩略图', async () => {
      const ids = await resetWithTwoNodes(page);
      await page.evaluate(`
        TL.store.addAsset({ id: 'as_miss_1', name: 'scene-a.png', mime: 'image/png', mode: 'path', path: 'Z:\\\\old\\\\scene-a.png', size: 100 }, ${JSON.stringify(ids.a)});
        TL.store.addAsset({ id: 'as_miss_2', name: 'scene-b.png', mime: 'image/png', mode: 'path', path: 'Z:\\\\old\\\\scene-b.png', size: 120 }, ${JSON.stringify(ids.b)});
        TL.store.select(null);
        return true;
      `);
      await hlp.waitFor('document.querySelectorAll(".thumb-missing").length === 2', '卡片显示未关联占位');

      const missingState = await page.evaluate<{
        missingTexts: string[];
        missingNames: string[];
        statusText: string;
        hasRelinkBtn: boolean;
      }>(`
        return {
          missingTexts: Array.from(document.querySelectorAll('.thumb-missing-text')).map((e) => e.textContent ?? ''),
          missingNames: Array.from(document.querySelectorAll('.thumb-missing-name')).map((e) => e.textContent ?? ''),
          statusText: document.getElementById('status')?.textContent ?? '',
          hasRelinkBtn: Array.from(document.querySelectorAll('#panel button')).some((b) => b.textContent === '重新关联缺失素材'),
        };
      `);
      assert.deepStrictEqual(missingState.missingTexts, ['未关联', '未关联']);
      assert.deepStrictEqual(missingState.missingNames, ['scene-a.png', 'scene-b.png']);
      assert.ok(/2 个素材未关联/.test(missingState.statusText), `状态栏应显示 2 个素材未关联，实际：${missingState.statusText}`);
      assert.strictEqual(missingState.hasRelinkBtn, true);

      // 不匹配的文件调用 relink 不应关联
      const unmatched = await page.evaluate<{ matched: number; stillMissing: number }>(`
        const wrong = new File([new Uint8Array(${JSON.stringify(pngBytesC)})], 'unrelated.png', { type: 'image/png' });
        return TL.fsio.relink([wrong]);
      `);
      assert.deepStrictEqual(unmatched, { matched: 0, stillMissing: 2 });

      // 通过界面「重新关联缺失素材」按钮触发 importer.relinkFlow，批量传入同名文件
      await page.evaluate(`
        const origClick = HTMLInputElement.prototype.click;
        HTMLInputElement.prototype.click = function () {
          if (this.type === 'file') {
            const dt = new DataTransfer();
            dt.items.add(new File([new Uint8Array(${JSON.stringify(pngBytesA)})], 'scene-a.png', { type: 'image/png' }));
            dt.items.add(new File([new Uint8Array(${JSON.stringify(pngBytesB)})], 'scene-b.png', { type: 'image/png' }));
            dt.items.add(new File([new Uint8Array(${JSON.stringify(pngBytesC)})], 'extra.png', { type: 'image/png' }));
            this.files = dt.files;
            this.dispatchEvent(new Event('change'));
            HTMLInputElement.prototype.click = origClick;
            return;
          }
          return origClick.apply(this, arguments);
        };
        const btn = Array.from(document.querySelectorAll('#panel button')).find((b) => b.textContent === '重新关联缺失素材');
        if (!btn) throw new Error('找不到重新关联缺失素材按钮');
        btn.click();
        return true;
      `);

      await hlp.waitFor('document.querySelectorAll(".thumb-zoom img").length === 2', '重关联后立即恢复缩略图');
      const recovered = await page.evaluate<{
        missingElCount: number;
        hasA: boolean;
        hasB: boolean;
        statusText: string;
        toastText: string;
      }>(`
        return {
          missingElCount: document.querySelectorAll('.thumb-missing').length,
          hasA: TL.assets.has('as_miss_1'),
          hasB: TL.assets.has('as_miss_2'),
          statusText: document.getElementById('status')?.textContent ?? '',
          toastText: document.getElementById('toast')?.textContent ?? '',
        };
      `);
      assert.strictEqual(recovered.missingElCount, 0);
      assert.strictEqual(recovered.hasA, true);
      assert.strictEqual(recovered.hasB, true);
      assert.ok(!/未关联/.test(recovered.statusText), `重关联后状态栏应清除未关联提示，实际：${recovered.statusText}`);
      assert.ok(/已关联 2 个素材/.test(recovered.toastText), `实际提示：${recovered.toastText}`);
    });

    await suite.check('坏文件、空列表及非媒体文件读取失败不留脏记录', async () => {
      const ids = await resetWithTwoNodes(page);
      await page.evaluate(`TL.store.markSaved('file'); return true;`);

      // 1) 空列表
      const emptyRes = await page.evaluate<{
        askRes: unknown;
        importRes: unknown;
        overlays: number;
        dirty: boolean;
      }>(`
        const askRes = await TL.importer.askMode([]);
        const importRes = await TL.importer.importMediaFiles(${JSON.stringify(ids.a)}, []);
        return {
          askRes,
          importRes,
          overlays: document.querySelectorAll('.overlay').length,
          dirty: TL.store.isDirty(),
        };
      `);
      assert.strictEqual(emptyRes.askRes, null);
      assert.strictEqual(emptyRes.importRes, '');
      assert.strictEqual(emptyRes.overlays, 0);
      assert.strictEqual(emptyRes.dirty, false);

      // 2) 非媒体文件拖放
      await page.evaluate(`
        const txt = new File(['hello'], 'readme.txt', { type: 'text/plain' });
        const dt = new DataTransfer();
        dt.items.add(txt);
        const card = document.querySelector('li.node[data-node-id="' + ${JSON.stringify(ids.a)} + '"] .node-card');
        card.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
        return true;
      `);
      await hlp.waitFor('/只支持图片、视频、音频/.test(document.getElementById("toast")?.textContent ?? "")', '不支持类型提示');

      // 3) 伪造坏文件（无法被 FileReader 读取）
      await page.evaluate(`
        const broken = { name: 'broken.png', type: 'image/png', size: 32 };
        window.__brokenPromise = TL.importer.importMediaFiles(${JSON.stringify(ids.a)}, [broken]);
        return true;
      `);
      await hlp.waitFor('!!document.querySelector(".overlay .choice[data-mode=\\"embed\\"]")', '坏文件导入方式弹窗');
      await hlp.click('.overlay .choice[data-mode="embed"]');
      await hlp.click('.overlay .dialog .btn-primary');
      const failMsg = await page.evaluate<string>('return await window.__brokenPromise;');
      assert.strictEqual(failMsg, '没有文件读取成功');

      const after = await page.evaluate<{
        assetCount: number;
        mediaLen: number;
        dirty: boolean;
        toastText: string;
        toastError: boolean;
      }>(`
        const toast = document.getElementById('toast');
        return {
          assetCount: Object.keys(TL.store.project.assets).length,
          mediaLen: TL.store.findNode(${JSON.stringify(ids.a)})?.media.length ?? -1,
          dirty: TL.store.isDirty(),
          toastText: toast?.textContent ?? '',
          toastError: Boolean(toast?.classList.contains('toast-error')),
        };
      `);
      assert.strictEqual(after.assetCount, 0, '失败后不应登记任何素材');
      assert.strictEqual(after.mediaLen, 0, '失败后节点上不应留下媒体引用');
      assert.strictEqual(after.dirty, false, '失败后项目不应变脏');
      assert.ok(/没有文件读取成功/.test(after.toastText));
      assert.strictEqual(after.toastError, true);
    });

    assert.deepStrictEqual(page.errors, [], 'import 节不应产生页面错误');
  });

  /* ================================================================= *
   * 2. player：灯箱交互（缩放/拖拽/双击/循环/Esc）与音视频预览窗
   * ================================================================= */
  await suite.section('player', async () => {
    await suite.check('点击缩略图打开灯箱；Ctrl+点击不弹灯箱让位新标签页', async () => {
      const ids = await resetWithTwoNodes(page);
      await page.evaluate(`
        const bytes = new Uint8Array(${JSON.stringify(pngBytesA)});
        TL.assets.adopt('as_img1', bytes, 'image/png');
        TL.store.addAsset({ id: 'as_img1', name: 'first.png', mime: 'image/png', mode: 'embed', size: bytes.length }, ${JSON.stringify(ids.a)});
        TL.store.setMediaCaption(${JSON.stringify(ids.a)}, 0, '首图说明');
        return true;
      `);
      await hlp.waitFor('!!document.querySelector(".thumb-zoom img")', '图片缩略图渲染');

      const linkAttrs = await page.evaluate<{ href: string | null; target: string; rel: string }>(`
        const a = document.querySelector('.thumb-zoom');
        return { href: a.getAttribute('href'), target: a.target, rel: a.rel };
      `);
      assert.ok(linkAttrs.href?.startsWith('blob:'));
      assert.strictEqual(linkAttrs.target, '_blank');
      assert.strictEqual(linkAttrs.rel, 'noopener');

      // Ctrl+点击：不阻止默认行为，不打开灯箱
      // node-card.ts 中 a.onclick 会先调用 event.stopPropagation() 阻断向 window 冒泡，
      // 因此直接在 a 自身挂载同阶段一次性监听器（在应用监听器之后运行），记录后再 preventDefault() 避免无头 Chrome 真开新标签页夺走焦点
      const ctrlClick = await page.evaluate<{
        intercepted: boolean;
        preventedByApp: boolean;
        lightboxOpen: boolean;
      }>(`
        const a = document.querySelector('.thumb-zoom');
        let intercepted = false;
        let preventedByApp = false;
        a.addEventListener('click', (e) => {
          intercepted = true;
          preventedByApp = e.defaultPrevented;
          e.preventDefault();
        }, { once: true });
        const ev = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true, button: 0 });
        a.dispatchEvent(ev);
        return {
          intercepted,
          preventedByApp,
          lightboxOpen: !!document.querySelector('.dialog-lightbox'),
        };
      `);
      assert.strictEqual(ctrlClick.intercepted, true, '测试拦截器应触发以阻止新标签页夺走焦点');
      assert.strictEqual(ctrlClick.preventedByApp, false, 'Ctrl+点击不应被 intercept');
      assert.strictEqual(ctrlClick.lightboxOpen, false, 'Ctrl+点击不应弹灯箱');

      // 真实左键点击打开灯箱
      await hlp.realClick('.thumb-zoom img');
      await hlp.waitFor('!!document.querySelector(".dialog-lightbox .lightbox-image")', '灯箱打开');
      await hlp.waitFor('document.querySelector(".lightbox-image").naturalWidth === 120', '大图加载');

      const opened = await page.evaluate<{
        isOpen: boolean;
        zoomLabel: string | null;
        title: string | null;
        hint: string | null;
      }>(`
        return {
          isOpen: TL.player.isOpen,
          zoomLabel: document.querySelector('.player-zoom-label')?.textContent ?? null,
          title: document.querySelector('.dialog-lightbox .dialog-title')?.textContent ?? null,
          hint: document.querySelector('.dialog-lightbox .dialog-hint')?.textContent ?? null,
        };
      `);
      assert.strictEqual(opened.isOpen, true);
      assert.strictEqual(opened.zoomLabel, '100%');
      assert.strictEqual(opened.title, 'first.png');
      assert.ok(opened.hint?.includes('首图说明'));

      await hlp.key('Escape', 'Escape', 27);
      await hlp.waitFor('!document.querySelector(".dialog-lightbox")', 'Esc 关闭灯箱');
      assert.strictEqual(await page.evaluate<boolean>('return TL.player.isOpen;'), false);
    });

    await suite.check('灯箱滚轮与按钮缩放（100%~800%）、拖拽平移、0/适应重置、双击切换 100%/200%', async () => {
      const ids = await resetWithTwoNodes(page);
      await page.evaluate(`
        const bytes = new Uint8Array(${JSON.stringify(pngBytesA)});
        TL.assets.adopt('as_zoom', bytes, 'image/png');
        TL.store.addAsset({ id: 'as_zoom', name: 'zoom.png', mime: 'image/png', mode: 'embed', size: bytes.length }, ${JSON.stringify(ids.a)});
        return true;
      `);
      await hlp.waitFor('!!document.querySelector(".thumb-zoom img")', '缩略图就绪');
      await hlp.realClick('.thumb-zoom img');
      await hlp.waitFor('document.querySelector(".lightbox-image")?.naturalWidth === 120', '灯箱大图就绪');

      // 滚轮缩小下限 100% & 滚轮放大 110%
      const wheelRes = await page.evaluate<{
        downAtMin: string | null;
        upPrevented: boolean;
        afterUp: string | null;
        transformAfterUp: string;
      }>(`
        const img = document.querySelector('.lightbox-image');
        img.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 }));
        const downAtMin = document.querySelector('.player-zoom-label')?.textContent ?? null;
        const r = img.getBoundingClientRect();
        const upEv = new WheelEvent('wheel', {
          bubbles: true, cancelable: true, deltaY: -120,
          clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
        });
        img.dispatchEvent(upEv);
        return {
          downAtMin,
          upPrevented: upEv.defaultPrevented,
          afterUp: document.querySelector('.player-zoom-label')?.textContent ?? null,
          transformAfterUp: img.style.transform,
        };
      `);
      assert.strictEqual(wheelRes.downAtMin, '100%');
      assert.strictEqual(wheelRes.upPrevented, true);
      assert.strictEqual(wheelRes.afterUp, '110%');
      assert.ok(/scale\(1\.1\)/.test(wheelRes.transformAfterUp));

      // 按 0 重置，验证键盘 +/- 缩放，再双击在 100% 与 200% 间切换
      await hlp.key('0', 'Digit0', 48);
      assert.strictEqual(
        await page.evaluate<string>('return document.querySelector(".player-zoom-label")?.textContent ?? "";'),
        '100%',
      );

      await hlp.key('+', 'Equal', 187);
      assert.strictEqual(
        await page.evaluate<string>('return document.querySelector(".player-zoom-label")?.textContent ?? "";'),
        '125%',
        '按 + 键应放大 25%',
      );
      await hlp.key('-', 'Minus', 189);
      assert.strictEqual(
        await page.evaluate<string>('return document.querySelector(".player-zoom-label")?.textContent ?? "";'),
        '100%',
        '按 - 键应缩小 25%',
      );

      await hlp.dblclick('.lightbox-image');
      assert.strictEqual(
        await page.evaluate<string>('return document.querySelector(".player-zoom-label")?.textContent ?? "";'),
        '200%',
        '100% 时双击应切到 200%',
      );
      await hlp.dblclick('.lightbox-image');
      assert.strictEqual(
        await page.evaluate<string>('return document.querySelector(".player-zoom-label")?.textContent ?? "";'),
        '100%',
        '非 100% 时双击应重置回 100%',
      );

      // 按钮缩放上限 800% 与缩小按钮
      const btnZoom = await page.evaluate<{ atMax: string | null; afterMinus: string | null }>(`
        const plus = document.querySelector('.dialog-lightbox button[title="放大（+）"]');
        const minus = document.querySelector('.dialog-lightbox button[title="缩小（-）"]');
        for (let i = 0; i < 40; i++) plus.click();
        const atMax = document.querySelector('.player-zoom-label')?.textContent ?? null;
        minus.click();
        const afterMinus = document.querySelector('.player-zoom-label')?.textContent ?? null;
        return { atMax, afterMinus };
      `);
      assert.strictEqual(btnZoom.atMax, '800%', '缩放上限应夹紧到 800%');
      assert.strictEqual(btnZoom.afterMinus, '775%');

      // 重置 -> 放大到 200% -> 派发 mousedown/mousemove/mouseup 平移 -> 点「适应」重置
      await hlp.click('.dialog-lightbox button[title="回到适应窗口（0）"]');
      assert.strictEqual(
        await page.evaluate<string>('return document.querySelector(".player-zoom-label")?.textContent ?? "";'),
        '100%',
      );
      await hlp.dblclick('.lightbox-image');
      const panResult = await page.evaluate<{
        cursorZoomed: string;
        cursorDragging: string;
        cursorAfter: string;
        before: string;
        after: string;
      }>(`
        const img = document.querySelector('.lightbox-image');
        const cursorZoomed = img.style.cursor;
        const before = img.style.transform;
        const rect = img.getBoundingClientRect();
        img.dispatchEvent(new MouseEvent('mousedown', {
          bubbles: true, cancelable: true, button: 0,
          clientX: rect.left + 30, clientY: rect.top + 20,
        }));
        const cursorDragging = img.style.cursor;
        document.dispatchEvent(new MouseEvent('mousemove', {
          bubbles: true,
          clientX: rect.left + 110, clientY: rect.top + 70,
        }));
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        const cursorAfter = img.style.cursor;
        await new Promise((r) => requestAnimationFrame(r));
        return {
          cursorZoomed,
          cursorDragging,
          cursorAfter,
          before,
          after: img.style.transform,
        };
      `);
      assert.strictEqual(panResult.cursorZoomed, 'grab');
      assert.strictEqual(panResult.cursorDragging, 'grabbing');
      assert.strictEqual(panResult.cursorAfter, 'grab');
      assert.notStrictEqual(panResult.after, panResult.before, `拖动后 transform 应变化：${panResult.after}`);
      const match = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(panResult.after);
      assert.ok(match, `拖动后应有 translate，实际：${panResult.after}`);
      assert.ok(Math.abs(Number(match[1])) >= 40 && Math.abs(Number(match[2])) >= 25, `平移量不足：${panResult.after}`);

      await hlp.click('.dialog-lightbox button[title="回到适应窗口（0）"]');
      const afterFit = await page.evaluate<{ label: string | null; transform: string }>(`
        return {
          label: document.querySelector('.player-zoom-label')?.textContent ?? null,
          transform: document.querySelector('.lightbox-image')?.style.transform ?? '',
        };
      `);
      assert.strictEqual(afterFit.label, '100%');
      assert.strictEqual(afterFit.transform, 'translate(0px, 0px) scale(1)');

      await hlp.key('Escape', 'Escape', 27);
      await hlp.waitFor('!document.querySelector(".dialog-lightbox")', '关闭灯箱');
    });

    await suite.check('ArrowLeft / ArrowRight 在同节点多张图片间循环切换，Escape 关闭', async () => {
      const ids = await resetWithTwoNodes(page);
      await page.evaluate(`
        const add = (id, name, arr) => {
          const b = new Uint8Array(arr);
          TL.assets.adopt(id, b, 'image/png');
          TL.store.addAsset({ id, name, mime: 'image/png', mode: 'embed', size: b.length }, ${JSON.stringify(ids.a)});
        };
        add('as_1', 'pic-1.png', ${JSON.stringify(pngBytesA)});
        add('as_2', 'pic-2.png', ${JSON.stringify(pngBytesB)});
        add('as_3', 'pic-3.png', ${JSON.stringify(pngBytesC)});
        return true;
      `);
      await hlp.waitFor('document.querySelectorAll(".thumb-zoom img").length === 3', '3 张缩略图就绪');
      await hlp.realClick('.thumb-zoom img');
      await hlp.waitFor('!!document.querySelector(".dialog-lightbox")', '打开多图灯箱');

      const readState = () =>
        page.evaluate<{ title: string | null; hint: string | null; zoom: string | null }>(`
          return {
            title: document.querySelector('.dialog-lightbox .dialog-title')?.textContent ?? null,
            hint: document.querySelector('.dialog-lightbox .dialog-hint')?.textContent ?? null,
            zoom: document.querySelector('.player-zoom-label')?.textContent ?? null,
          };
        `);

      const s1 = await readState();
      assert.strictEqual(s1.title, 'pic-1.png');
      assert.ok(s1.hint?.includes('1 / 3'));

      // 先放大再切换，确认切图重置缩放
      await hlp.click('.dialog-lightbox button[title="放大（+）"]');
      assert.strictEqual((await readState()).zoom, '125%');

      await hlp.key('ArrowRight', 'ArrowRight', 39);
      const s2 = await readState();
      assert.strictEqual(s2.title, 'pic-2.png');
      assert.ok(s2.hint?.includes('2 / 3'));
      assert.strictEqual(s2.zoom, '100%', '切换图片后缩放应重置');

      await hlp.key('ArrowRight', 'ArrowRight', 39);
      const s3 = await readState();
      assert.strictEqual(s3.title, 'pic-3.png');
      assert.ok(s3.hint?.includes('3 / 3'));

      await hlp.key('ArrowRight', 'ArrowRight', 39);
      const wrapForward = await readState();
      assert.strictEqual(wrapForward.title, 'pic-1.png', '末张按右键应循环回第一张');
      assert.ok(wrapForward.hint?.includes('1 / 3'));

      await hlp.key('ArrowLeft', 'ArrowLeft', 37);
      const wrapBackward = await readState();
      assert.strictEqual(wrapBackward.title, 'pic-3.png', '首张按左键应循环到最后一张');
      assert.ok(wrapBackward.hint?.includes('3 / 3'));

      await hlp.key('Escape', 'Escape', 27);
      await hlp.waitFor('!document.querySelector(".dialog-lightbox")', 'Esc 关闭');
      assert.strictEqual(await page.evaluate<boolean>('return TL.player.isOpen;'), false);
    });

    await suite.check('视频与音频卡片样式区分，点击打开 <video>/<audio> 预览并在关闭时清空 src', async () => {
      const ids = await resetWithTwoNodes(page);
      await page.evaluate(`
        const vBytes = new Uint8Array([0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
        TL.assets.adopt('as_vid', vBytes, 'video/mp4');
        TL.store.addAsset({ id: 'as_vid', name: 'clip.mp4', mime: 'video/mp4', mode: 'embed', size: vBytes.length }, ${JSON.stringify(ids.a)});
        const aBytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00]);
        TL.assets.adopt('as_aud', aBytes, 'audio/mpeg');
        TL.store.addAsset({ id: 'as_aud', name: 'bgm.mp3', mime: 'audio/mpeg', mode: 'embed', size: aBytes.length }, ${JSON.stringify(ids.b)});
        return true;
      `);
      await hlp.waitFor('document.querySelectorAll(".thumb-play").length === 2', '音视频播放块渲染');

      const tiles = await page.evaluate<Array<{
        kind: string | null;
        icon: string | null;
        name: string | null;
        waveCount: number;
        bg: string;
        color: string;
      }>>(`
        return Array.from(document.querySelectorAll('.thumb-play')).map((el) => {
          const cs = getComputedStyle(el);
          return {
            kind: el.querySelector('.thumb-play-kind')?.textContent ?? null,
            icon: el.querySelector('.thumb-play-icon')?.textContent ?? null,
            name: el.querySelector('.thumb-play-name')?.textContent ?? null,
            waveCount: el.querySelectorAll('.thumb-wave i').length,
            bg: cs.backgroundColor,
            color: cs.color,
          };
        });
      `);
      const lumOf = (rgb: string): number => {
        const m = /(\d+),\s*(\d+),\s*(\d+)/.exec(rgb);
        if (!m) return -1;
        return 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
      };
      assert.strictEqual(tiles[0]?.kind, '视频');
      assert.strictEqual(tiles[0]?.icon, '▶');
      assert.strictEqual(tiles[0]?.name, 'clip.mp4');
      assert.strictEqual(tiles[0]?.waveCount, 0);
      assert.ok(lumOf(tiles[0]?.bg ?? '') < 100, `视频块应为深色背景，实际：${tiles[0]?.bg}`);

      assert.strictEqual(tiles[1]?.kind, '音频');
      assert.strictEqual(tiles[1]?.icon, '♪');
      assert.strictEqual(tiles[1]?.name, 'bgm.mp3');
      assert.strictEqual(tiles[1]?.waveCount, 6, '音频块应渲染 6 条波形');
      assert.ok(lumOf(tiles[1]?.bg ?? '') > 200, `音频块应为浅色背景，实际：${tiles[1]?.bg}`);
      assert.notStrictEqual(tiles[0]?.color, tiles[1]?.color);

      // 打开视频预览窗并验证关闭后清空 src
      await hlp.click('.thumb-video .thumb-play');
      await hlp.waitFor('!!document.querySelector(".dialog-player.is-video")', '视频预览弹窗');
      const vidOpen = await page.evaluate<{
        tag: string | null;
        controls: boolean;
        hasBlobSrc: boolean;
        hasAudioIcon: boolean;
      }>(`
        const media = document.querySelector('.dialog-player .player-media');
        window.__testMediaEl = media;
        return {
          tag: media?.tagName ?? null,
          controls: Boolean(media?.controls),
          hasBlobSrc: /^blob:/.test(media?.getAttribute('src') ?? ''),
          hasAudioIcon: !!document.querySelector('.player-audio-icon'),
        };
      `);
      assert.strictEqual(vidOpen.tag, 'VIDEO');
      assert.strictEqual(vidOpen.controls, true);
      assert.strictEqual(vidOpen.hasBlobSrc, true);
      assert.strictEqual(vidOpen.hasAudioIcon, false);

      await hlp.key('Escape', 'Escape', 27);
      await hlp.waitFor('!document.querySelector(".dialog-player")', '关闭视频预览');
      const vidClosed = await page.evaluate<{ hasSrcAttr: boolean; paused: boolean; isOpen: boolean }>(`
        const el = window.__testMediaEl;
        return {
          hasSrcAttr: el.hasAttribute('src'),
          paused: el.paused,
          isOpen: TL.player.isOpen,
        };
      `);
      assert.strictEqual(vidClosed.hasSrcAttr, false, '关闭视频窗时必须移除 src 属性');
      assert.strictEqual(vidClosed.paused, true);
      assert.strictEqual(vidClosed.isOpen, false);

      // 打开音频预览窗并点击关闭按钮验证清空 src
      await hlp.click('.thumb-audio .thumb-play');
      await hlp.waitFor('!!document.querySelector(".dialog-player.is-audio")', '音频预览弹窗');
      const audOpen = await page.evaluate<{
        tag: string | null;
        controls: boolean;
        hasBlobSrc: boolean;
        hasAudioIcon: boolean;
      }>(`
        const media = document.querySelector('.dialog-player .player-media');
        window.__testMediaEl = media;
        return {
          tag: media?.tagName ?? null,
          controls: Boolean(media?.controls),
          hasBlobSrc: /^blob:/.test(media?.getAttribute('src') ?? ''),
          hasAudioIcon: !!document.querySelector('.player-audio-icon'),
        };
      `);
      assert.strictEqual(audOpen.tag, 'AUDIO');
      assert.strictEqual(audOpen.controls, true);
      assert.strictEqual(audOpen.hasBlobSrc, true);
      assert.strictEqual(audOpen.hasAudioIcon, true);

      await hlp.click('.dialog-player .player-head-actions button');
      await hlp.waitFor('!document.querySelector(".dialog-player")', '点击关闭音频预览');
      const audClosed = await page.evaluate<{ hasSrcAttr: boolean; paused: boolean; isOpen: boolean }>(`
        const el = window.__testMediaEl;
        return {
          hasSrcAttr: el.hasAttribute('src'),
          paused: el.paused,
          isOpen: TL.player.isOpen,
        };
      `);
      assert.strictEqual(audClosed.hasSrcAttr, false, '关闭音频窗时必须移除 src 属性');
      assert.strictEqual(audClosed.paused, true);
      assert.strictEqual(audClosed.isOpen, false);
    });

    assert.deepStrictEqual(page.errors, [], 'player 节不应产生页面错误');
  });

  /* ================================================================= *
   * 3. links：网页自动补全、本地文件复制、时间轴跳转、跨页展开折叠与节点链接剪贴板
   * ================================================================= */
  await suite.section('links', async () => {
    await suite.check('网页无协议头自动补 https://，本地文件弹出路径框并支持复制', async () => {
      const ids = await resetWithTwoNodes(page);
      await page.evaluate(`
        TL.store.addLink(${JSON.stringify(ids.a)}, { type: 'web', target: 'example.com/guide', label: '无协议网址' });
        TL.store.addLink(${JSON.stringify(ids.a)}, { type: 'web', target: 'http://legacy.example.com', label: 'HTTP网址' });
        TL.store.addLink(${JSON.stringify(ids.a)}, { type: 'file', target: 'D:\\\\资料\\\\分镜脚本.pdf', label: '' });
        return true;
      `);
      await hlp.waitFor(`document.querySelectorAll('li.node[data-node-id="${ids.a}"] .chip-link').length === 3`, '链接渲染');

      const openedUrls = await page.evaluate<string[]>(`
        const captured = [];
        const origOpen = window.open;
        window.open = function (url) { captured.push(url); return null; };
        try {
          const chips = document.querySelectorAll('li.node[data-node-id="' + ${JSON.stringify(ids.a)} + '"] .chip-link');
          chips[0].click();
          chips[1].click();
        } finally {
          window.open = origOpen;
        }
        return captured;
      `);
      assert.deepStrictEqual(openedUrls, ['https://example.com/guide', 'http://legacy.example.com']);

      // 本地文件链接：弹窗并复制路径
      await page.evaluate(`
        window.__copiedPath = null;
        window.__origClipboard = navigator.clipboard;
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: { writeText: async (text) => { window.__copiedPath = text; } },
        });
        const chips = document.querySelectorAll('li.node[data-node-id="' + ${JSON.stringify(ids.a)} + '"] .chip-link');
        chips[2].click();
        return true;
      `);
      await hlp.waitFor('!!document.querySelector(".overlay .dialog")', '本地路径弹窗');

      const fileDialog = await page.evaluate<{ title: string | null; text: string | null; hint: string | null }>(`
        return {
          title: document.querySelector('.overlay .dialog-title')?.textContent ?? null,
          text: document.querySelector('.overlay .dialog-text')?.textContent ?? null,
          hint: document.querySelector('.overlay .dialog-hint')?.textContent ?? null,
        };
      `);
      assert.strictEqual(fileDialog.title, '本地路径');
      assert.strictEqual(fileDialog.text, 'D:\\资料\\分镜脚本.pdf');
      assert.ok(fileDialog.hint?.includes('不允许网页直接打开本地文件'));

      await hlp.click('.overlay .dialog .btn-primary');
      await hlp.waitFor('!document.querySelector(".overlay .dialog") && /已复制路径/.test(document.getElementById("toast")?.textContent ?? "")', '复制路径成功');

      const copied = await page.evaluate<string | null>(`
        const val = window.__copiedPath;
        if (window.__origClipboard !== undefined) {
          Object.defineProperty(navigator, 'clipboard', { configurable: true, value: window.__origClipboard });
        }
        return val;
      `);
      assert.strictEqual(copied, 'D:\\资料\\分镜脚本.pdf');
    });

    await suite.check('时间轴链接：点击跳转到目标页并选中目标时间轴', async () => {
      const ids = await resetWithTwoNodes(page);
      const p2Info = await page.evaluate<{ page2: string; ax2: string }>(`
        const page2 = TL.store.addPage('第二页');
        const ax2 = TL.store.addAxis(page2, '目标时间轴');
        TL.store.setActivePage(${JSON.stringify(ids.pageId)});
        TL.store.addLink(${JSON.stringify(ids.a)}, { type: 'axis', target: ax2, label: '跳转时间轴' });
        return { page2, ax2 };
      `);
      await hlp.waitFor(`document.querySelectorAll('li.node[data-node-id="${ids.a}"] .chip-link').length === 1`, '时间轴链接芯片');
      await hlp.click(`li.node[data-node-id="${ids.a}"] .chip-link`);
      await hlp.waitFor(`TL.store.viewState.activePage === ${JSON.stringify(p2Info.page2)}`, '切到目标页');

      const after = await page.evaluate<{
        activePage: string;
        selectedAxis: string | null;
        selectedNode: string | null;
        panelTitle: string | null;
        axisFocused: boolean;
      }>(`
        return {
          activePage: TL.store.viewState.activePage,
          selectedAxis: TL.store.selection.axisId,
          selectedNode: TL.store.selection.nodeId,
          panelTitle: document.querySelector('#panel .panel-title')?.textContent ?? null,
          axisFocused: !!document.querySelector('.axis[data-axis-id="' + ${JSON.stringify(p2Info.ax2)} + '"].is-selected'),
        };
      `);
      assert.strictEqual(after.activePage, p2Info.page2);
      assert.strictEqual(after.selectedAxis, p2Info.ax2);
      assert.strictEqual(after.selectedNode, null);
      assert.strictEqual(after.panelTitle, '时间轴');
      assert.strictEqual(after.axisFocused, true);
    });

    await suite.check('跨页节点链接：自动切页、展开沿途折叠祖先、选中目标并滚入视野', async () => {
      const ids = await resetWithTwoNodes(page);
      const targetInfo = await page.evaluate<{
        page2: string;
        gp: string;
        par: string;
        tgt: string;
      }>(`
        const page2 = TL.store.addPage('目标页面');
        const ax2 = TL.store.findPage(page2).axes[0].id;
        for (let i = 0; i < 10; i++) {
          const pad = TL.store.addNodeToAxis(ax2);
          TL.store.setField(pad, 'title', '前置占位节点 ' + i);
        }
        const gp = TL.store.addNodeToAxis(ax2);
        TL.store.setField(gp, 'title', '祖父节点');
        const par = TL.store.addChild(gp);
        TL.store.setField(par, 'title', '父节点');
        const tgt = TL.store.addChild(par);
        TL.store.setField(tgt, 'title', '深层目标节点');
        TL.store.toggleCollapse(par);
        TL.store.toggleCollapse(gp);
        TL.store.setActivePage(${JSON.stringify(ids.pageId)});
        TL.store.addLink(${JSON.stringify(ids.a)}, { type: 'node', target: tgt, label: '前往深层目标' });
        return { page2, gp, par, tgt };
      `);

      // 确认跨页跳转前祖先处于折叠状态
      const before = await page.evaluate<{ gpCollapsed: boolean; parCollapsed: boolean }>(`
        return {
          gpCollapsed: TL.store.isCollapsed(${JSON.stringify(targetInfo.gp)}),
          parCollapsed: TL.store.isCollapsed(${JSON.stringify(targetInfo.par)}),
        };
      `);
      assert.strictEqual(before.gpCollapsed, true);
      assert.strictEqual(before.parCollapsed, true);

      await hlp.waitFor(`document.querySelectorAll('li.node[data-node-id="${ids.a}"] .chip-link').length === 1`, '跨页链接芯片');
      await hlp.click(`li.node[data-node-id="${ids.a}"] .chip-link`);
      await hlp.waitFor(
        `TL.store.viewState.activePage === ${JSON.stringify(targetInfo.page2)} && TL.store.selection.nodeId === ${JSON.stringify(targetInfo.tgt)}`,
        '跨页跳转并选中目标',
      );
      await nextFrames(page);

      const after = await page.evaluate<{
        activePage: string;
        gpCollapsed: boolean;
        parCollapsed: boolean;
        selectedNode: string | null;
        inView: boolean;
        tabLabel: string | null;
      }>(`
        const card = document.querySelector('li.node[data-node-id="' + ${JSON.stringify(targetInfo.tgt)} + '"] > .node-card.is-selected');
        const canvas = document.getElementById('canvas');
        let inView = false;
        if (card && canvas) {
          const cr = canvas.getBoundingClientRect();
          const rr = card.getBoundingClientRect();
          inView = rr.top >= cr.top - 2 && rr.bottom <= cr.bottom + 2 && rr.width > 0 && rr.height > 0;
        }
        return {
          activePage: TL.store.viewState.activePage,
          gpCollapsed: TL.store.isCollapsed(${JSON.stringify(targetInfo.gp)}),
          parCollapsed: TL.store.isCollapsed(${JSON.stringify(targetInfo.par)}),
          selectedNode: TL.store.selection.nodeId,
          inView,
          tabLabel: document.querySelector('#page-tabs .tab.is-active .tab-label')?.textContent ?? null,
        };
      `);
      assert.strictEqual(after.activePage, targetInfo.page2);
      assert.strictEqual(after.tabLabel, '目标页面');
      assert.strictEqual(after.gpCollapsed, false, '祖父节点应被自动展开');
      assert.strictEqual(after.parCollapsed, false, '父节点应被自动展开');
      assert.strictEqual(after.selectedNode, targetInfo.tgt);
      assert.strictEqual(after.inView, true, '目标节点卡片应滚入画布可视区域');
    });

    await suite.check('右键「复制节点链接」→ 另一节点「粘贴节点链接」成功，贴给自身被拒绝并提示', async () => {
      const ids = await resetWithTwoNodes(page);

      // 1) 右键节点甲：未复制前「粘贴节点链接」禁用；点击「复制节点链接」
      await hlp.rightClick(`li.node[data-node-id="${ids.a}"] > .node-card`);
      await hlp.waitFor('!!document.querySelector(".menu")', '节点甲右键菜单');
      const pasteDisabledInitially = await page.evaluate<boolean>(`
        const btn = Array.from(document.querySelectorAll('.menu .menu-item'))
          .find((el) => el.querySelector('.menu-label')?.textContent === '粘贴节点链接');
        return Boolean(btn?.disabled);
      `);
      assert.strictEqual(pasteDisabledInitially, true, '复制前粘贴节点链接应禁用');
      await clickMenuItem(page, hlp, '复制节点链接');
      await hlp.waitFor('/已复制节点链接/.test(document.getElementById("toast")?.textContent ?? "")', '复制节点链接提示');

      // 2) 贴给自身：拒绝并提示
      await hlp.rightClick(`li.node[data-node-id="${ids.a}"] > .node-card`);
      await clickMenuItem(page, hlp, '粘贴节点链接');
      await hlp.waitFor('/不能链接到节点自己/.test(document.getElementById("toast")?.textContent ?? "")', '贴给自身拒绝提示');
      assert.strictEqual(
        await page.evaluate<number>(`return TL.store.findNode(${JSON.stringify(ids.a)})?.links.length ?? -1;`),
        0,
        '贴给自身不应写入链接',
      );

      // 3) 贴给节点乙：成功并渲染芯片
      await hlp.rightClick(`li.node[data-node-id="${ids.b}"] > .node-card`);
      await clickMenuItem(page, hlp, '粘贴节点链接');
      await hlp.waitFor(`document.querySelectorAll('li.node[data-node-id="${ids.b}"] .chip-link').length === 1`, '节点乙出现链接芯片');

      const pasted = await page.evaluate<{
        links: Array<{ type: string; target: string; label: string }>;
        chipText: string | null;
        toastText: string;
      }>(`
        return {
          links: TL.store.findNode(${JSON.stringify(ids.b)})?.links ?? [],
          chipText: document.querySelector('li.node[data-node-id="' + ${JSON.stringify(ids.b)} + '"] .chip-link .chip-text')?.textContent ?? null,
          toastText: document.getElementById('toast')?.textContent ?? '',
        };
      `);
      assert.deepStrictEqual(pasted.links, [{ type: 'node', target: ids.a, label: '节点甲' }]);
      assert.strictEqual(pasted.chipText, '节点甲');
      assert.ok(/已添加指向「节点甲」的链接/.test(pasted.toastText));
    });

    assert.deepStrictEqual(page.errors, [], 'links 节不应产生页面错误');
  });
} finally {
  await browser.close();
}

suite.finish(`e2e-media-links：全部 ${suite.passed} 项媒体与链接 E2E 通过`);
