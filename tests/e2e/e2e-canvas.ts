/* 浏览器 E2E（画布渲染与视口交互）：layout / connectors / alt / zoom / unfiled
 *   node tests/e2e/e2e-canvas.ts
 *   node tests/e2e/e2e-canvas.ts --section=layout,connectors,alt,zoom,unfiled
 */

import assert from 'node:assert/strict';
import { launch, sleep, type CdpPage } from '../harness/cdp.ts';
import {
  attachBrowser,
  createSuite,
  decodePng,
  DIST_INDEX_URL,
  type BrowserHelper,
} from '../harness/helpers.ts';

interface AxisSegMeasure {
  left: number;
  top: number;
  w: number;
  h: number;
  color: string;
}

interface AxisRingMeasure {
  cx: number;
  cy: number;
  w: number;
  h: number;
  border: number;
  color: string;
  bg: string;
  cardLeft: number;
  cardTop: number;
  cardCx: number;
  cardCy: number;
}

interface AxisMeasure {
  body: { left: number; top: number; right: number; bottom: number };
  headBottom: number;
  segs: AxisSegMeasure[];
  rings: AxisRingMeasure[];
}

interface SamplePageIds {
  pageId: string;
  axisId: string;
  a: string;
  a1: string;
  b: string;
}

type RgbPixel = [number, number, number];

function isSpinePixel(px: RgbPixel): boolean {
  return (
    Math.abs(px[0] - 208) <= 3 &&
    Math.abs(px[1] - 209) <= 3 &&
    Math.abs(px[2] - 212) <= 3
  );
}

function isWhitePixel(px: RgbPixel): boolean {
  return px[0] >= 250 && px[1] >= 250 && px[2] >= 250;
}

async function nextFrames(page: CdpPage, count = 2): Promise<void> {
  await page.evaluate(
    `for (let i = 0; i < ${count}; i++) {` +
      `  await new Promise((r) => requestAnimationFrame(r));` +
      `} return true;`,
  );
}

async function setupSamplePage(page: CdpPage): Promise<SamplePageIds> {
  const ids = await page.evaluate<SamplePageIds>(`
    const s = TL.store;
    s.reset();
    const pageId = s.activePage().id;
    const axisId = s.activePage().axes[0].id;
    const a = s.addNodeToAxis(axisId);
    s.setField(a, 'title', '甲');
    const a1 = s.addChild(a);
    s.setField(a1, 'title', '甲-1');
    const b = s.addNodeToAxis(axisId);
    s.setField(b, 'title', '乙');
    s.select(null);
    return { pageId, axisId, a, a1, b };
  `);
  await nextFrames(page);
  return ids;
}

async function measureAxis(page: CdpPage): Promise<AxisMeasure> {
  return page.evaluate<AxisMeasure>(`
    const body = document.querySelector('.axis-body');
    const head = document.querySelector('.axis-head');
    if (!body || !head) throw new Error('找不到 .axis-body 或 .axis-head');
    const br = body.getBoundingClientRect();
    const hr = head.getBoundingClientRect();
    const lis = Array.from(body.querySelectorAll(':scope > .node-root'));
    const segs = lis.map((li) => {
      const r = li.getBoundingClientRect();
      const cs = getComputedStyle(li, '::before');
      return {
        left: r.left + parseFloat(cs.left),
        top: r.top + parseFloat(cs.top),
        w: parseFloat(cs.width),
        h: parseFloat(cs.height),
        color: cs.backgroundColor,
      };
    });
    const rings = lis.map((li) => {
      const anchor = li.querySelector(':scope > .node-card > .node-anchor');
      if (!anchor || !(anchor.parentNode instanceof HTMLElement)) {
        throw new Error('找不到 .node-anchor');
      }
      const ar = anchor.getBoundingClientRect();
      const cs = getComputedStyle(anchor, '::before');
      const card = anchor.parentNode.getBoundingClientRect();
      return {
        cx: ar.left + parseFloat(cs.left) + parseFloat(cs.width) / 2,
        cy: ar.top + parseFloat(cs.top) + parseFloat(cs.height) / 2,
        w: parseFloat(cs.width),
        h: parseFloat(cs.height),
        border: parseFloat(cs.borderTopWidth),
        color: cs.borderTopColor,
        bg: cs.backgroundColor,
        cardLeft: card.left,
        cardTop: card.top,
        cardCx: card.left + card.width / 2,
        cardCy: card.top + card.height / 2,
      };
    });
    return {
      body: { left: br.left, top: br.top, right: br.right, bottom: br.bottom },
      headBottom: hr.bottom,
      segs,
      rings,
    };
  `);
}

async function shotRegion(
  page: CdpPage,
  x: number,
  y: number,
  width: number,
  height: number,
): Promise<{ at(px: number, py: number): RgbPixel }> {
  const ox = Math.floor(x);
  const oy = Math.floor(y);
  const { data } = await page.call<{ data: string }>('Page.captureScreenshot', {
    format: 'png',
    clip: {
      x: ox,
      y: oy,
      width: Math.max(1, Math.ceil(width)),
      height: Math.max(1, Math.ceil(height)),
      scale: 1,
    },
  });
  const img = decodePng(Buffer.from(data, 'base64'));
  return {
    at: (px: number, py: number) => img.at(px - ox, py - oy),
  };
}

async function runLayoutSection(
  suite: ReturnType<typeof createSuite>,
  page: CdpPage,
  ui: BrowserHelper,
): Promise<void> {
  await suite.check('纵向视图：主轴 5px、止于末圆环圆心、19px 白底断轴、主轴到卡 44px', async () => {
    const ids = await setupSamplePage(page);
    await page.evaluate(
      `TL.store.setField(${JSON.stringify(ids.a)}, 'body', '这一段正文比较长，会把卡片撑高。');` +
        `TL.store.select(null); return true;`,
    );
    await ui.unhover();
    await nextFrames(page);
    await sleep(80);

    const m = await measureAxis(page);
    assert.strictEqual(m.segs.length, 2, '应有两个顶层节点');
    const first = m.segs[0]!;
    const last = m.segs[m.segs.length - 1]!;
    const lastRing = m.rings[m.rings.length - 1]!;

    assert.strictEqual(first.w, 5, '纵向主轴应为 5px 宽');
    assert.strictEqual(first.color, 'rgb(208, 209, 212)', '主轴颜色应为 #d0d1d4');

    m.rings.forEach((ring, i) => {
      const seg = m.segs[i]!;
      assert.strictEqual(ring.w, 19, '圆环外径应为 19px');
      assert.strictEqual(ring.h, 19, '圆环外径应为 19px');
      assert.strictEqual(ring.border, 3, '圆环边框应为 3px');
      assert.strictEqual(ring.color, 'rgb(103, 109, 116)', '圆环边框色应为 #676d74');
      assert.strictEqual(ring.bg, 'rgb(255, 255, 255)', '圆环内部应为白底');
      assert.ok(
        Math.abs(ring.cx - (seg.left + seg.w / 2)) <= 0.6,
        `第 ${i + 1} 个圆环圆心应落在主轴中心`,
      );
      assert.ok(
        Math.abs(ring.cy - ring.cardCy) <= 0.6,
        `第 ${i + 1} 个圆环应与卡片垂直居中`,
      );
      assert.ok(
        Math.abs(ring.cardLeft - (seg.left + seg.w) - 44) <= 0.6,
        '主轴右沿到顶层卡片应为 44px',
      );
      assert.ok(
        seg.top <= ring.cy + 0.6 && seg.top + seg.h >= ring.cy - 0.6,
        '主轴应经过圆环',
      );
    });

    for (let i = 1; i < m.segs.length; i++) {
      const prev = m.segs[i - 1]!;
      const curr = m.segs[i]!;
      assert.ok(curr.top <= prev.top + prev.h + 0.6, '主轴各段应首尾相接');
    }
    assert.ok(Math.abs(first.top - m.body.top) <= 0.6, '主轴应从 .axis-body 顶部开始');
    assert.ok(
      m.body.top - m.headBottom >= 8 && m.body.top - m.headBottom <= 12,
      '标题与主轴间应留约 10px 间距',
    );
    assert.ok(
      Math.abs(last.top + last.h - lastRing.cy) <= 0.6,
      '主轴应止于最后一个圆环的圆心',
    );

    const sx = first.left + first.w / 2;
    const shot = await shotRegion(
      page,
      first.left - 20,
      m.body.top - 20,
      120,
      m.body.bottom - m.body.top + 40,
    );
    m.rings.forEach((ring, i) => {
      assert.ok(
        isWhitePixel(shot.at(sx, ring.cy)),
        `第 ${i + 1} 个圆环内部应为白底断轴，实际 ${shot.at(sx, ring.cy).join(',')}`,
      );
      assert.ok(
        isSpinePixel(shot.at(sx, ring.cy - ring.h / 2 - 6)),
        '圆环上方应能看到主轴颜色',
      );
    });
    assert.ok(
      isWhitePixel(shot.at(sx, lastRing.cy + lastRing.h / 2 + 4)),
      '主轴不应伸出最后一个圆环下方',
    );
  });

  await suite.check('横向视图：主轴 5px、止于末圆环圆心、白底断轴、主轴到卡 44px 与子树方向', async () => {
    const ids = await setupSamplePage(page);
    await page.evaluate("TL.store.setView('horizontal'); TL.store.select(null); return true;");
    await ui.unhover();
    await nextFrames(page);
    await sleep(80);

    const orientation = await page.evaluate<{
      canvasAttr: string | undefined;
      hasHorizontalClass: boolean;
      dx: number;
      dy: number;
    }>(`
      const canvas = document.getElementById('canvas');
      const aCard = document.querySelector('li.node[data-node-id="${ids.a}"] > .node-card').getBoundingClientRect();
      const kCard = document.querySelector('li.node[data-node-id="${ids.a1}"] > .node-card').getBoundingClientRect();
      return {
        canvasAttr: canvas?.dataset.orientation,
        hasHorizontalClass: Boolean(document.querySelector('.axes.axes-horizontal .axis.axis-horizontal')),
        dx: kCard.left - aCard.right,
        dy: kCard.top - aCard.bottom,
      };
    `);
    assert.strictEqual(orientation.canvasAttr, 'horizontal');
    assert.strictEqual(orientation.hasHorizontalClass, true);
    assert.ok(orientation.dy > 0, '横向视图子节点应展开在父节点下方');
    assert.ok(orientation.dx < 0, '横向视图子节点应与父节点大致垂直对齐');

    const m = await measureAxis(page);
    assert.strictEqual(m.segs.length, 2, '应有两个顶层节点');
    const first = m.segs[0]!;
    const last = m.segs[m.segs.length - 1]!;
    const lastRing = m.rings[m.rings.length - 1]!;

    assert.strictEqual(first.h, 5, '横向主轴应为 5px 粗');
    assert.strictEqual(first.color, 'rgb(208, 209, 212)', '横向主轴颜色应为 #d0d1d4');

    m.rings.forEach((ring, i) => {
      const seg = m.segs[i]!;
      assert.strictEqual(ring.w, 19, '横向圆环外径应为 19px');
      assert.strictEqual(ring.h, 19, '横向圆环外径应为 19px');
      assert.ok(
        Math.abs(ring.cy - (seg.top + seg.h / 2)) <= 0.6,
        `第 ${i + 1} 个圆环应落在横向主轴中心`,
      );
      assert.ok(Math.abs(ring.cx - ring.cardCx) <= 0.6, '圆环应与卡片水平居中');
      assert.ok(
        Math.abs(ring.cardTop - (seg.top + seg.h) - 44) <= 0.6,
        '主轴下沿到卡片应为 44px',
      );
      assert.ok(
        seg.left <= ring.cx + 0.6 && seg.left + seg.w >= ring.cx - 0.6,
        '横向主轴应经过圆环',
      );
    });

    for (let i = 1; i < m.segs.length; i++) {
      const prev = m.segs[i - 1]!;
      const curr = m.segs[i]!;
      assert.ok(curr.left <= prev.left + prev.w + 0.6, '横向主轴各段应首尾相接');
    }
    assert.ok(Math.abs(first.left - m.body.left) <= 0.6, '横向主轴应从轴体左端开始');
    assert.ok(
      Math.abs(last.left + last.w - lastRing.cx) <= 0.6,
      '横向主轴应止于最后一个圆环圆心',
    );

    const sy = first.top + first.h / 2;
    const shot = await shotRegion(
      page,
      m.body.left - 20,
      first.top - 20,
      m.body.right - m.body.left + 40,
      80,
    );
    m.rings.forEach((ring, i) => {
      assert.ok(
        isWhitePixel(shot.at(ring.cx, sy)),
        `横向第 ${i + 1} 个圆环内部应为白底断轴`,
      );
      assert.ok(
        isSpinePixel(shot.at(ring.cx - ring.w / 2 - 6, sy)),
        '横向圆环左侧应能看到主轴',
      );
    });
    assert.ok(
      isWhitePixel(shot.at(lastRing.cx + lastRing.w / 2 + 4, sy)),
      '横向主轴不应伸出最后一个圆环右侧',
    );

    await page.evaluate("TL.store.setView('vertical'); return true;");
  });

  await suite.check('顶层时刻在主轴另一侧 ~2/3 距离（~29.3px）与 .has-root-times 预留空间', async () => {
    const ids = await setupSamplePage(page);

    const beforeTime = await page.evaluate<{
      hasClass: boolean;
      padLeft: number;
    }>(`
      const axis = document.querySelector('.axis');
      const body = axis.querySelector('.axis-body');
      return {
        hasClass: axis.classList.contains('has-root-times'),
        padLeft: parseFloat(getComputedStyle(body).paddingLeft),
      };
    `);
    assert.strictEqual(beforeTime.hasClass, false, '无顶层时刻时不该有 .has-root-times');
    assert.ok(
      Math.abs(beforeTime.padLeft - 49) <= 1,
      `无顶层时刻时左侧预留应为 5+44=49px，实际 ${beforeTime.padLeft}`,
    );

    // 给子节点设时刻：不应触发 .has-root-times，且保留在卡片内部
    await page.evaluate(
      `TL.store.setField(${JSON.stringify(ids.a1)}, 'time', '12:00'); return true;`,
    );
    await nextFrames(page);
    const childTime = await page.evaluate<{
      hasClass: boolean;
      hasOutside: boolean;
    }>(`
      const axis = document.querySelector('.axis');
      const t = document.querySelector('li.node[data-node-id="${ids.a1}"] .node-time');
      return {
        hasClass: axis.classList.contains('has-root-times'),
        hasOutside: Boolean(t && t.classList.contains('node-time-outside')),
      };
    `);
    assert.strictEqual(childTime.hasClass, false, '子节点设时刻不该触发 .has-root-times');
    assert.strictEqual(childTime.hasOutside, false, '子节点时刻应留在卡片内部');

    // 给顶层节点设时刻
    await page.evaluate(
      `TL.store.setField(${JSON.stringify(ids.a)}, 'time', '2026-03-01 09:30'); return true;`,
    );
    await nextFrames(page);

    interface TimeMeasure {
      hasClass: boolean;
      padLeft: number;
      padTop: number;
      spine: { left: number; right: number; top: number; bottom: number };
      card: { left: number; top: number };
      ring: { cx: number; cy: number };
      time: {
        left: number;
        right: number;
        top: number;
        bottom: number;
        cx: number;
        cy: number;
      };
    }

    const measureTime = (): Promise<TimeMeasure> =>
      page.evaluate<TimeMeasure>(`
        const axis = document.querySelector('.axis');
        const body = axis.querySelector('.axis-body');
        const bcs = getComputedStyle(body);
        const li = document.querySelector('li.node[data-node-id="${ids.a}"]');
        const lr = li.getBoundingClientRect();
        const cs = getComputedStyle(li, '::before');
        const left = lr.left + parseFloat(cs.left);
        const top = lr.top + parseFloat(cs.top);
        const spine = {
          left,
          top,
          right: left + parseFloat(cs.width),
          bottom: top + parseFloat(cs.height),
        };
        const card = li.querySelector('.node-card').getBoundingClientRect();
        const anchor = li.querySelector('.node-anchor').getBoundingClientRect();
        const time = li.querySelector('.node-time-outside').getBoundingClientRect();
        return {
          hasClass: axis.classList.contains('has-root-times'),
          padLeft: parseFloat(bcs.paddingLeft),
          padTop: parseFloat(bcs.paddingTop),
          spine,
          card: { left: card.left, top: card.top },
          ring: { cx: anchor.left, cy: anchor.top },
          time: {
            left: time.left,
            right: time.right,
            top: time.top,
            bottom: time.bottom,
            cx: time.left + time.width / 2,
            cy: time.top + time.height / 2,
          },
        };
      `);

    const v = await measureTime();
    assert.strictEqual(v.hasClass, true, '顶层节点有时刻时应加 .has-root-times');
    assert.ok(v.padLeft > 150, `纵向 .has-root-times 应预留右侧外时刻空间，实际 ${v.padLeft}`);
    const vSpineToCard = v.card.left - v.spine.right;
    const vTimeToSpine = v.spine.left - v.time.right;
    assert.ok(Math.abs(vSpineToCard - 44) <= 0.6, '主轴右沿到卡片 44px');
    assert.ok(v.time.right < v.spine.left, '顶层时刻应在主轴另一侧');
    assert.ok(
      Math.abs(vTimeToSpine - (vSpineToCard * 2) / 3) <= 0.8,
      `时刻到主轴应约 29.3px（2/3），实际 ${vTimeToSpine.toFixed(2)}px`,
    );
    assert.ok(Math.abs(v.time.cy - v.ring.cy) <= 0.6, '时刻应与圆环垂直居中');

    // 横向视图
    await page.evaluate("TL.store.setView('horizontal'); return true;");
    await nextFrames(page);
    const h = await measureTime();
    assert.strictEqual(h.hasClass, true, '横向也应有 .has-root-times');
    assert.ok(
      Math.abs(h.padTop - 124) <= 1,
      `横向 .has-root-times 顶部预留应为 44+80=124px，实际 ${h.padTop}`,
    );
    const hSpineToCard = h.card.top - h.spine.bottom;
    const hTimeToSpine = h.spine.top - h.time.bottom;
    assert.ok(Math.abs(hSpineToCard - 44) <= 0.6, '横向主轴下沿到卡片 44px');
    assert.ok(h.time.bottom < h.spine.top, '横向顶层时刻应在主轴上方另一侧');
    assert.ok(
      Math.abs(hTimeToSpine - (hSpineToCard * 2) / 3) <= 0.8,
      `横向时刻到主轴应约 29.3px（2/3），实际 ${hTimeToSpine.toFixed(2)}px`,
    );
    assert.ok(Math.abs(h.time.cx - h.ring.cx) <= 0.6, '横向时刻应与圆环水平居中');

    await page.evaluate("TL.store.setView('vertical'); return true;");
  });

  await suite.check('8 色分支循环配色、根饱和色/子孙浅色 tint 与显式色向下继承', async () => {
    const setup = await page.evaluate<{
      roots: string[];
      kid: string;
      grand: string;
      palette: string[];
    }>(`
      const s = TL.store;
      s.reset();
      const ax = s.activePage().axes[0].id;
      const roots = [];
      for (let i = 0; i < 10; i++) {
        const id = s.addNodeToAxis(ax);
        s.setField(id, 'title', '分支 ' + i);
        roots.push(id);
      }
      const kid = s.addChild(roots[0]);
      s.setField(kid, 'title', '子');
      const grand = s.addChild(kid);
      s.setField(grand, 'title', '孙');
      s.select(null);
      return { roots, kid, grand, palette: Array.from(TL.core.BRANCH_COLORS) };
    `);
    await nextFrames(page);

    const colors = await page.evaluate<{
      rootBranches: string[];
      root0Bg: string;
      kidBranch: string;
      grandBranch: string;
      kidBg: string;
      grandBg: string;
      expectedTint: string;
    }>(`
      const varOf = (el, name) => getComputedStyle(el).getPropertyValue(name).trim();
      const rootEls = ${JSON.stringify(setup.roots)}.map((id) =>
        document.querySelector('li.node[data-node-id="' + id + '"]')
      );
      const kidEl = document.querySelector('li.node[data-node-id="${setup.kid}"]');
      const grandEl = document.querySelector('li.node[data-node-id="${setup.grand}"]');
      const root0Branch = varOf(rootEls[0], '--branch');
      return {
        rootBranches: rootEls.map((el) => varOf(el, '--branch')),
        root0Bg: varOf(rootEls[0].querySelector(':scope > .node-card'), '--card-bg'),
        kidBranch: varOf(kidEl, '--branch'),
        grandBranch: varOf(grandEl, '--branch'),
        kidBg: varOf(kidEl.querySelector(':scope > .node-card'), '--card-bg'),
        grandBg: varOf(grandEl.querySelector(':scope > .node-card'), '--card-bg'),
        expectedTint: TL.core.tint(root0Branch, 0.62),
      };
    `);

    assert.strictEqual(setup.palette.length, 8, '分支色板应为 8 色');
    for (let i = 0; i < 10; i++) {
      assert.strictEqual(
        colors.rootBranches[i],
        setup.palette[i % 8],
        `第 ${i + 1} 个分支应按 8 色循环配色`,
      );
    }
    assert.strictEqual(colors.root0Bg, colors.rootBranches[0], '分支根应使用饱和色');
    assert.strictEqual(colors.kidBranch, colors.rootBranches[0], '子节点应继承分支色');
    assert.strictEqual(colors.grandBranch, colors.rootBranches[0], '孙节点应继承分支色');
    assert.strictEqual(colors.kidBg, colors.expectedTint, '子节点底色应为 tint(0.62) 浅色');
    assert.strictEqual(colors.grandBg, colors.expectedTint, '孙节点底色应为 tint(0.62) 浅色');
    assert.notStrictEqual(colors.kidBg, colors.root0Bg, '子孙底色应浅于根卡片');

    // 显式指定节点色应向下继承到子树，不影响其它分支
    const customColor = '#7fb4d6';
    await page.evaluate(
      `TL.store.setField(${JSON.stringify(setup.roots[0]!)}, 'color', ${JSON.stringify(customColor)}); return true;`,
    );
    await nextFrames(page);

    const inherited = await page.evaluate<{
      rootBranch: string;
      rootBg: string;
      kidBranch: string;
      grandBranch: string;
      kidBg: string;
      otherBranch: string;
      expectedTint: string;
    }>(`
      const varOf = (el, name) => getComputedStyle(el).getPropertyValue(name).trim();
      const rootEl = document.querySelector('li.node[data-node-id="${setup.roots[0]}"]');
      const kidEl = document.querySelector('li.node[data-node-id="${setup.kid}"]');
      const grandEl = document.querySelector('li.node[data-node-id="${setup.grand}"]');
      const otherEl = document.querySelector('li.node[data-node-id="${setup.roots[1]}"]');
      return {
        rootBranch: varOf(rootEl, '--branch'),
        rootBg: varOf(rootEl.querySelector(':scope > .node-card'), '--card-bg'),
        kidBranch: varOf(kidEl, '--branch'),
        grandBranch: varOf(grandEl, '--branch'),
        kidBg: varOf(kidEl.querySelector(':scope > .node-card'), '--card-bg'),
        otherBranch: varOf(otherEl, '--branch'),
        expectedTint: TL.core.tint(${JSON.stringify(customColor)}, 0.62),
      };
    `);
    assert.strictEqual(inherited.rootBranch, customColor);
    assert.strictEqual(inherited.rootBg, customColor);
    assert.strictEqual(inherited.kidBranch, customColor, '子节点应继承显式指定色');
    assert.strictEqual(inherited.grandBranch, customColor, '孙节点应继承显式指定色');
    assert.strictEqual(inherited.kidBg, inherited.expectedTint, '子节点底色应随显式色 tint');
    assert.notStrictEqual(inherited.otherBranch, customColor, '其它分支不应受影响');
  });
}

async function runConnectorsSection(
  suite: ReturnType<typeof createSuite>,
  page: CdpPage,
): Promise<void> {
  await suite.check('4 种连接线样式切换生成有效 SVG path 且不标脏项目', async () => {
    await setupSamplePage(page);
    await page.evaluate("TL.store.markSaved('file'); return true;");
    await nextFrames(page);

    const styles = ['curve', 'rounded', 'orthogonal', 'straight'] as const;
    const pathsByStyle: Record<string, string> = {};

    for (const style of styles) {
      const res = await page.evaluate<{
        connector: string;
        dirty: boolean;
        svgOk: boolean;
        pathCount: number;
        d: string;
      }>(`
        const sel = document.getElementById('sel-connector');
        sel.value = ${JSON.stringify(style)};
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const svg = document.querySelector('svg.links.connectors');
        const paths = svg ? Array.from(svg.querySelectorAll('path')) : [];
        return {
          connector: TL.store.viewState.connector,
          dirty: TL.store.isDirty(),
          svgOk: Boolean(svg),
          pathCount: paths.length,
          d: paths[0]?.getAttribute('d') ?? '',
        };
      `);

      assert.strictEqual(res.connector, style, `连接线样式应切换为 ${style}`);
      assert.strictEqual(res.dirty, false, `切换连接线样式 ${style} 不应把干净项目标脏`);
      assert.strictEqual(res.svgOk, true, '应渲染 <svg class="links connectors">');
      assert.ok(res.pathCount >= 1, `${style} 样式下应生成连接线 path`);
      assert.ok(res.d.startsWith('M'), `${style} 路径应以 M 开头，实际 ${res.d}`);
      pathsByStyle[style] = res.d;
    }

    assert.ok(pathsByStyle.curve!.includes('C'), 'curve 应包含三次贝塞尔指令 C');
    assert.ok(pathsByStyle.rounded!.includes('Q'), 'rounded 应包含圆角二次贝塞尔指令 Q');
    assert.ok(
      !pathsByStyle.orthogonal!.includes('C') &&
        !pathsByStyle.orthogonal!.includes('Q') &&
        (pathsByStyle.orthogonal!.match(/L/g) ?? []).length === 3,
      `orthogonal 应为 3 段直线折线，实际 ${pathsByStyle.orthogonal}`,
    );
    assert.ok(
      !pathsByStyle.straight!.includes('C') &&
        !pathsByStyle.straight!.includes('Q') &&
        (pathsByStyle.straight!.match(/L/g) ?? []).length === 1,
      `straight 应为单段直线，实际 ${pathsByStyle.straight}`,
    );

    const uniquePaths = new Set(Object.values(pathsByStyle));
    assert.strictEqual(uniquePaths.size, 4, '4 种连接线样式生成的 d 路径应互不相同');
  });

  await suite.check('切换纵横视图与折叠节点不标脏，且横向连接线随布局重绘', async () => {
    const ids = await setupSamplePage(page);
    await page.evaluate("TL.store.markSaved('file'); return true;");
    await nextFrames(page);

    const verticalPath = await page.evaluate<string>(
      "return document.querySelector('svg.links.connectors path')?.getAttribute('d') ?? '';",
    );
    assert.ok(verticalPath.length > 0, '纵向视图应有连接线');

    await page.evaluate("document.getElementById('btn-horizontal').click(); return true;");
    await nextFrames(page);
    const horizontalState = await page.evaluate<{
      view: string;
      dirty: boolean;
      d: string;
    }>(`
      return {
        view: TL.store.viewState.view,
        dirty: TL.store.isDirty(),
        d: document.querySelector('svg.links.connectors path')?.getAttribute('d') ?? '',
      };
    `);
    assert.strictEqual(horizontalState.view, 'horizontal');
    assert.strictEqual(horizontalState.dirty, false, '切为横向视图不应标脏项目');
    assert.ok(horizontalState.d.length > 0, '横向视图应生成连接线 path');
    assert.notStrictEqual(horizontalState.d, verticalPath, '横向与纵向连接线坐标应不同');

    // 折叠节点也不标脏，且折叠后连接线消失
    await page.evaluate(`TL.store.toggleCollapse(${JSON.stringify(ids.a)}); return true;`);
    await nextFrames(page);
    const collapsedState = await page.evaluate<{
      collapsed: boolean;
      dirty: boolean;
      pathCount: number;
    }>(`
      return {
        collapsed: TL.store.isCollapsed(${JSON.stringify(ids.a)}),
        dirty: TL.store.isDirty(),
        pathCount: document.querySelectorAll('svg.links.connectors path').length,
      };
    `);
    assert.strictEqual(collapsedState.collapsed, true, 'v4 应通过 isCollapsed(id) 判定折叠');
    assert.strictEqual(collapsedState.dirty, false, '折叠节点不应标脏项目');
    assert.strictEqual(collapsedState.pathCount, 0, '折叠后子节点连接线应隐藏');

    await page.evaluate("document.getElementById('btn-vertical').click(); return true;");
    await nextFrames(page);
    assert.strictEqual(
      await page.evaluate<boolean>('return TL.store.isDirty();'),
      false,
      '切回纵向视图也不应标脏项目',
    );
  });
}

async function runAltSection(
  suite: ReturnType<typeof createSuite>,
  page: CdpPage,
  ui: BrowserHelper,
): Promise<void> {
  await suite.check('未按 Alt 悬停不显示三向加号，.node-toggle 折叠按钮可点', async () => {
    const ids = await setupSamplePage(page);
    const cardSel = `li.node[data-node-id="${ids.a}"] .node-card`;
    await ui.unhover();
    await ui.hover(cardSel, false);

    const state = await page.evaluate<
      Record<'before' | 'after' | 'child' | 'toggle', { opacity: string; pe: string }>
    >(`
      const el = document.querySelector(${JSON.stringify(cardSel)});
      const edge = el.querySelector('.node-edge');
      const cs = (n) => {
        const s = getComputedStyle(n);
        return { opacity: s.opacity, pe: s.pointerEvents };
      };
      return {
        before: cs(el.querySelector('.node-add-before')),
        after: cs(el.querySelector('.node-add-after')),
        child: cs(edge.querySelector('.node-add')),
        toggle: cs(edge.querySelector('.node-toggle')),
      };
    `);
    for (const key of ['before', 'after', 'child'] as const) {
      assert.strictEqual(state[key].opacity, '0', `未按 Alt 时 ${key} 加号应隐藏`);
      assert.strictEqual(state[key].pe, 'none', `未按 Alt 时 ${key} 加号不可点`);
    }
    assert.strictEqual(state.toggle.opacity, '1', '折叠按钮应可见');
    assert.notStrictEqual(state.toggle.pe, 'none', '折叠按钮应可点');

    await ui.realClick(`li.node[data-node-id="${ids.a}"] .node-toggle`, false);
    await ui.waitFor(`TL.store.isCollapsed(${JSON.stringify(ids.a)}) === true`, '点击折叠');
    await ui.realClick(`li.node[data-node-id="${ids.a}"] .node-toggle`, false);
    await ui.waitFor(`TL.store.isCollapsed(${JSON.stringify(ids.a)}) === false`, '再次点击展开');
    await ui.unhover();
  });

  await suite.check('按住 Alt 悬停浮现三向加号并顶替折叠按钮，点击可增插节点，松开恢复折叠按钮', async () => {
    const ids = await setupSamplePage(page);
    const cardB = `li.node[data-node-id="${ids.b}"] .node-card`;
    const cardA = `li.node[data-node-id="${ids.a}"] .node-card`;
    const edgeA = `li.node[data-node-id="${ids.a}"] .node-edge`;

    const styleOf = (sel: string) =>
      page.evaluate<{ opacity: string; pe: string }>(
        `const s = getComputedStyle(document.querySelector(${JSON.stringify(sel)}));` +
          `return { opacity: s.opacity, pe: s.pointerEvents };`,
      );

    await ui.unhover();
    await ui.hover(cardB, false);
    assert.strictEqual((await styleOf(`${cardB} .node-add-after`)).opacity, '0');

    await ui.altDown();
    await sleep(60);
    const shown = await styleOf(`${cardB} .node-add-after`);
    assert.strictEqual(shown.opacity, '1', '按住 Alt 后加号应浮现');
    assert.strictEqual(shown.pe, 'auto', '按住 Alt 后加号应可点击');

    // 有子节点时，加号顶替 .node-toggle
    await ui.hover(cardA, true);
    const edgeState = await page.evaluate<{
      toggleOpacity: string;
      togglePe: string;
      addOpacity: string;
      addPe: string;
    }>(`
      const edge = document.querySelector(${JSON.stringify(edgeA)});
      const ts = getComputedStyle(edge.querySelector('.node-toggle'));
      const as = getComputedStyle(edge.querySelector('.node-add'));
      return {
        toggleOpacity: ts.opacity,
        togglePe: ts.pointerEvents,
        addOpacity: as.opacity,
        addPe: as.pointerEvents,
      };
    `);
    assert.strictEqual(edgeState.toggleOpacity, '0', 'Alt 悬停时 .node-toggle 应让位隐藏');
    assert.strictEqual(edgeState.togglePe, 'none', 'Alt 悬停时 .node-toggle 不可点');
    assert.strictEqual(edgeState.addOpacity, '1', 'Alt 悬停时子节点加号应显示');
    assert.strictEqual(edgeState.addPe, 'auto', 'Alt 悬停时子节点加号应可点');

    // 纵向三向位置：上(before)、下(after)、右(child)
    await ui.hover(cardB, true);
    const vLayout = await page.evaluate<{
      before: { top: number; bottom: number; left: number; right: number };
      after: { top: number; bottom: number; left: number; right: number; cx: number };
      child: { top: number; bottom: number; left: number; right: number };
      card: { top: number; bottom: number; left: number; right: number };
    }>(`
      const el = document.querySelector(${JSON.stringify(cardB)});
      const c = el.getBoundingClientRect();
      const box = (sel) => {
        const r = el.querySelector(sel).getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, cx: r.left + r.width / 2 };
      };
      return {
        before: box('.node-add-before'),
        after: box('.node-add-after'),
        child: box('.node-edge > .node-add'),
        card: { top: c.top, bottom: c.bottom, left: c.left, right: c.right },
      };
    `);
    assert.ok(vLayout.before.bottom <= vLayout.card.top, '纵向 before 加号应在卡片上方');
    assert.ok(vLayout.after.top >= vLayout.card.bottom, '纵向 after 加号应在卡片下方');
    assert.ok(vLayout.child.right > vLayout.card.right, '纵向 child 加号应在卡片右沿');
    assert.ok(
      Math.abs(vLayout.after.cx - (vLayout.card.left + vLayout.card.right) / 2) < 2,
      '纵向 after 加号应水平居中',
    );

    const clickAdd = async (selector: string): Promise<void> => {
      await ui.hover(cardB, true);
      await ui.realClick(selector, true);
    };

    // 1. 下方加号：后面新增同级
    await clickAdd(`${cardB} .node-add-after`);
    await ui.waitFor('TL.store.activePage().axes[0].nodes.length === 3', '点击下方加号新增同级');
    const afterAddOrder = await page.evaluate<string[]>(
      'return TL.store.activePage().axes[0].nodes.slice();',
    );
    assert.strictEqual(afterAddOrder[1], ids.b, '乙应在原位');
    const appendedId = afterAddOrder[2]!;

    // 2. 上方加号：前面插入同级
    await clickAdd(`${cardB} .node-add-before`);
    await ui.waitFor('TL.store.activePage().axes[0].nodes.length === 4', '点击上方加号前插同级');
    const afterBeforeOrder = await page.evaluate<string[]>(
      'return TL.store.activePage().axes[0].nodes.slice();',
    );
    assert.strictEqual(afterBeforeOrder[0], ids.a);
    assert.notStrictEqual(afterBeforeOrder[1], ids.b, '新节点应插在乙前面');
    assert.strictEqual(afterBeforeOrder[2], ids.b, '乙应后移一位');
    assert.strictEqual(afterBeforeOrder[3], appendedId);

    // 3. 右方加号：新增子节点
    await clickAdd(`${cardB} .node-edge > .node-add`);
    await ui.waitFor(
      `TL.store.findNode(${JSON.stringify(ids.b)}).children.length === 1`,
      '点击右方加号新增子节点',
    );

    // 验证横向三向位置：左(before)、右(after)、下(child)
    await page.evaluate("TL.store.setView('horizontal'); return true;");
    await nextFrames(page);
    await ui.hover(cardB, true);
    const hLayout = await page.evaluate<{
      before: { top: number; bottom: number; left: number; right: number };
      after: { top: number; bottom: number; left: number; right: number };
      child: { top: number; bottom: number; left: number; right: number };
      card: { top: number; bottom: number; left: number; right: number };
    }>(`
      const el = document.querySelector(${JSON.stringify(cardB)});
      const c = el.getBoundingClientRect();
      const box = (sel) => {
        const r = el.querySelector(sel).getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
      };
      return {
        before: box('.node-add-before'),
        after: box('.node-add-after'),
        child: box('.node-edge > .node-add'),
        card: { top: c.top, bottom: c.bottom, left: c.left, right: c.right },
      };
    `);
    assert.ok(hLayout.before.right <= hLayout.card.left, '横向 before 加号应在卡片左侧');
    assert.ok(hLayout.after.left >= hLayout.card.right, '横向 after 加号应在卡片右侧');
    assert.ok(hLayout.child.bottom > hLayout.card.bottom, '横向 child 加号应在卡片下沿');

    // 松开 Alt：加号消失，折叠按钮恢复可点
    await page.evaluate("TL.store.setView('vertical'); return true;");
    await nextFrames(page);
    await ui.altUp();
    await ui.hover(cardA, false);
    await sleep(60);

    const restored = await page.evaluate<{
      addOpacity: string;
      toggleOpacity: string;
      togglePe: string;
    }>(`
      const edge = document.querySelector(${JSON.stringify(edgeA)});
      const as = getComputedStyle(edge.querySelector('.node-add'));
      const ts = getComputedStyle(edge.querySelector('.node-toggle'));
      return {
        addOpacity: as.opacity,
        toggleOpacity: ts.opacity,
        togglePe: ts.pointerEvents,
      };
    `);
    assert.strictEqual(restored.addOpacity, '0', '松开 Alt 后加号应隐藏');
    assert.strictEqual(restored.toggleOpacity, '1', '松开 Alt 后折叠按钮应恢复显示');
    assert.notStrictEqual(restored.togglePe, 'none', '松开 Alt 后折叠按钮应恢复可点');

    await ui.realClick(`${edgeA} > .node-toggle`, false);
    await ui.waitFor(`TL.store.isCollapsed(${JSON.stringify(ids.a)}) === true`, '松开 Alt 后折叠按钮仍可点击');
    await ui.unhover();
  });
}

async function runZoomSection(
  suite: ReturnType<typeof createSuite>,
  page: CdpPage,
): Promise<void> {
  await suite.check('30% ~ 250% 放大/缩小/恢复 100% 与快捷键同步', async () => {
    await setupSamplePage(page);

    const initial = await page.evaluate<{
      scale: number;
      label: string | null;
      transform: string;
      min: number;
      max: number;
    }>(`
      TL.zoom.reset();
      await new Promise((r) => requestAnimationFrame(r));
      return {
        scale: TL.zoom.get(),
        label: document.getElementById('btn-zoom-reset')?.textContent ?? null,
        transform: document.querySelector('.canvas-stage')?.style.transform ?? '',
        min: TL.zoom.MIN_SCALE,
        max: TL.zoom.MAX_SCALE,
      };
    `);
    assert.strictEqual(initial.scale, 1);
    assert.strictEqual(initial.label, '100%');
    assert.strictEqual(initial.transform, '');
    assert.strictEqual(initial.min, 0.3);
    assert.strictEqual(initial.max, 2.5);

    const stepped = await page.evaluate<{
      afterIn: number;
      afterOut: number;
      label: string | null;
      afterReset: number;
    }>(`
      document.activeElement?.blur?.();
      const press = (key) =>
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true })
        );
      press('=');
      await new Promise((r) => requestAnimationFrame(r));
      const afterIn = TL.zoom.get();
      press('-');
      press('-');
      await new Promise((r) => requestAnimationFrame(r));
      const afterOut = TL.zoom.get();
      const label = document.getElementById('btn-zoom-reset')?.textContent ?? null;
      press('0');
      await new Promise((r) => requestAnimationFrame(r));
      return { afterIn, afterOut, label, afterReset: TL.zoom.get() };
    `);
    assert.ok(stepped.afterIn > 1, 'Ctrl+= 应放大');
    assert.ok(stepped.afterOut < stepped.afterIn, 'Ctrl+- 应缩小');
    assert.strictEqual(stepped.label, `${Math.round(stepped.afterOut * 100)}%`, '顶栏百分比应同步');
    assert.strictEqual(stepped.afterReset, 1, 'Ctrl+0 应恢复 100%');

    const clamped = await page.evaluate<{ low: number; high: number }>(`
      for (let i = 0; i < 40; i++) TL.zoom.zoomOut();
      const low = TL.zoom.get();
      for (let i = 0; i < 60; i++) TL.zoom.zoomIn();
      const high = TL.zoom.get();
      TL.zoom.reset();
      return { low, high };
    `);
    assert.strictEqual(clamped.low, 0.3, '最小缩放应夹在 30%');
    assert.strictEqual(clamped.high, 2.5, '最大缩放应夹在 250%');
  });

  await suite.check('适应窗口：内容不溢出保持 100%，溢出时缩小', async () => {
    const res = await page.evaluate<{ small: number; big: number; reset: number }>(`
      const s = TL.store;
      s.reset();
      TL.zoom.reset();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      document.getElementById('btn-zoom-fit').click();
      const small = TL.zoom.get();
      const ax = s.activePage().axes[0].id;
      for (let i = 0; i < 30; i++) s.addNodeToAxis(ax);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      document.getElementById('btn-zoom-fit').click();
      const big = TL.zoom.get();
      document.getElementById('btn-zoom-reset').click();
      const reset = TL.zoom.get();
      return { small, big, reset };
    `);
    assert.strictEqual(res.small, 1, '未溢出时适应窗口应保持 100%');
    assert.ok(res.big < 1 && res.big >= 0.3, `溢出时应缩放到 0.3~1 之间，实际 ${res.big}`);
    assert.strictEqual(res.reset, 1, '点击百分比按钮应恢复 100%');
  });

  await suite.check('.canvas-sizer 尺寸随缩放变化，且缩放后连接线坐标仍贴合卡片边缘', async () => {
    const res = await page.evaluate<{
      sizer100: { w: number; h: number };
      sizer50: { w: number; h: number };
      sizer150: { w: number; h: number };
      at100: { dx1: number; dy1: number; dx2: number; dy2: number } | null;
      at60: { dx1: number; dy1: number; dx2: number; dy2: number } | null;
      at150: { dx1: number; dy1: number; dx2: number; dy2: number } | null;
    }>(`
      const s = TL.store;
      s.reset();
      const ax = s.activePage().axes[0].id;
      const a = s.addNodeToAxis(ax);
      s.setField(a, 'title', '父节点');
      const kid = s.addChild(a);
      s.setField(kid, 'title', '子节点');
      for (let i = 0; i < 16; i++) {
        const n = s.addNodeToAxis(ax);
        s.setField(n, 'title', '节点 ' + i);
      }
      s.select(null);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const readSizer = () => {
        const sz = document.querySelector('.canvas-sizer');
        return { w: sz.offsetWidth, h: sz.offsetHeight };
      };
      const measureEdge = () => {
        const path = document.querySelector('svg.links.connectors path');
        if (!path) return null;
        const nums = (path.getAttribute('d') ?? '').match(/-?\\d+(\\.\\d+)?/g).map(Number);
        const sx = nums[0];
        const sy = nums[1];
        const ex = nums[nums.length - 2];
        const ey = nums[nums.length - 1];
        const parent = document.querySelector('li.node[data-node-id="' + a + '"] .node-card').getBoundingClientRect();
        const child = document.querySelector('li.node[data-node-id="' + kid + '"] .node-card').getBoundingClientRect();
        const host = document.querySelector('.axes').getBoundingClientRect();
        const scale = TL.zoom.get();
        return {
          dx1: Math.abs(sx * scale + host.left - parent.right),
          dy1: Math.abs(sy * scale + host.top - (parent.top + parent.height / 2)),
          dx2: Math.abs(ex * scale + host.left - child.left),
          dy2: Math.abs(ey * scale + host.top - (child.top + child.height / 2)),
        };
      };

      TL.zoom.reset();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const sizer100 = readSizer();
      const at100 = measureEdge();

      TL.zoom.set(0.5);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const sizer50 = readSizer();

      TL.zoom.set(0.6);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const at60 = measureEdge();

      TL.zoom.set(1.5);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const sizer150 = readSizer();
      const at150 = measureEdge();

      TL.zoom.reset();
      return { sizer100, sizer50, sizer150, at100, at60, at150 };
    `);

    assert.ok(res.sizer100.h > 0 && res.sizer100.w > 0);
    assert.ok(
      Math.abs(res.sizer50.w - res.sizer100.w * 0.5) <= 2 &&
        Math.abs(res.sizer50.h - res.sizer100.h * 0.5) <= 2,
      '50% 缩放时 .canvas-sizer 宽高应约为 100% 的一半',
    );
    assert.ok(
      Math.abs(res.sizer150.w - res.sizer100.w * 1.5) <= 2 &&
        Math.abs(res.sizer150.h - res.sizer100.h * 1.5) <= 2,
      '150% 缩放时 .canvas-sizer 宽高应约为 100% 的 1.5 倍',
    );

    for (const [label, edge] of [
      ['100%', res.at100],
      ['60%', res.at60],
      ['150%', res.at150],
    ] as const) {
      assert.ok(edge !== null, `${label} 时应存在连接线`);
      assert.ok(
        edge.dx1 <= 2 && edge.dy1 <= 2 && edge.dx2 <= 2 && edge.dy2 <= 2,
        `${label} 缩放后连接线应准确贴合卡片边缘，偏差 ${JSON.stringify(edge)}`,
      );
    }
  });

  await suite.check('按住 Alt + 滚轮触发横向滚动（scrollLeft 增加且 scrollTop 不变）', async () => {
    await page.evaluate(`
      const s = TL.store;
      s.reset();
      s.setView('horizontal');
      const ax = s.activePage().axes[0].id;
      for (let i = 0; i < 12; i++) {
        const id = s.addNodeToAxis(ax);
        s.setField(id, 'title', '横向节点 ' + i);
      }
      s.select(null);
      return true;
    `);
    await nextFrames(page);
    await page.evaluate(`
      const c = document.getElementById('canvas');
      c.scrollLeft = 0;
      c.scrollTop = 0;
      return true;
    `);
    await sleep(40);

    const wheel = (deltaY: number, altKey: boolean, deltaMode = 0) =>
      page.evaluate<{
        dx: number;
        dy: number;
        prevented: boolean;
        canScrollX: boolean;
      }>(`
        const c = document.getElementById('canvas');
        const bx = c.scrollLeft;
        const by = c.scrollTop;
        const ev = new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaY: ${deltaY},
          deltaX: 0,
          deltaMode: ${deltaMode},
          altKey: ${altKey ? 'true' : 'false'},
        });
        c.dispatchEvent(ev);
        return {
          dx: c.scrollLeft - bx,
          dy: c.scrollTop - by,
          prevented: ev.defaultPrevented,
          canScrollX: c.scrollWidth > c.clientWidth,
        };
      `);

    const plain = await wheel(120, false);
    assert.strictEqual(plain.canScrollX, true, '测试前提：画布应横向溢出');
    assert.strictEqual(plain.prevented, false, '不按 Alt 时不拦截滚轮');
    assert.strictEqual(plain.dx, 0, '不按 Alt 时 scrollLeft 不变');

    const alt = await wheel(120, true);
    assert.strictEqual(alt.prevented, true, '按住 Alt 滚轮应拦截默认行为');
    assert.strictEqual(alt.dx, 120, '按住 Alt 滚轮应使 scrollLeft 增加 120');
    assert.strictEqual(alt.dy, 0, '按住 Alt 滚轮时 scrollTop 应保持不变');

    const back = await wheel(-60, true);
    assert.strictEqual(back.dx, -60, '反向滚轮应回滚 60px');
    assert.strictEqual(back.dy, 0);

    const lineMode = await wheel(3, true, 1);
    assert.strictEqual(lineMode.dx, 48, 'deltaMode=1 时 3 行应换算为 48px');
    assert.strictEqual(lineMode.dy, 0);

    await page.evaluate("TL.store.setView('vertical'); return true;");
  });
}

async function runUnfiledSection(
  suite: ReturnType<typeof createSuite>,
  page: CdpPage,
): Promise<void> {
  await suite.check('page.unfiled 为空时不渲染 .axis-unfiled；有节点时渲染虚线框且无主轴圆环', async () => {
    const ids = await setupSamplePage(page);

    const emptyCheck = await page.evaluate<{
      unfiledCount: number;
      elExists: boolean;
    }>(`
      return {
        unfiledCount: TL.store.activePage().unfiled.length,
        elExists: Boolean(document.querySelector('.axis-unfiled')),
      };
    `);
    assert.strictEqual(emptyCheck.unfiledCount, 0);
    assert.strictEqual(emptyCheck.elExists, false, 'unfiled 为空时不该渲染 .axis-unfiled');

    const unfiledNodeId = await page.evaluate<string>(`
      const uid = TL.store.addUnfiled(${JSON.stringify(ids.pageId)});
      TL.store.setField(uid, 'title', '散落节点');
      TL.store.setField(uid, 'time', '10:00');
      return uid;
    `);
    await nextFrames(page);

    const rendered = await page.evaluate<{
      exists: boolean;
      containerId: string | undefined;
      expectedContainerId: string;
      borderStyle: string;
      title: string | null;
      anchorDisplay: string;
      spineBeforeDisplay: string;
      timeStatic: boolean;
    }>(`
      const box = document.querySelector('.axis-unfiled');
      const li = box.querySelector('li.node[data-node-id="${unfiledNodeId}"]');
      const anchor = li.querySelector('.node-anchor');
      const time = li.querySelector('.node-time');
      return {
        exists: Boolean(box),
        containerId: box.dataset.containerId,
        expectedContainerId: TL.store.unfiledId(${JSON.stringify(ids.pageId)}),
        borderStyle: getComputedStyle(box).borderTopStyle,
        title: box.querySelector('.axis-title')?.textContent ?? null,
        anchorDisplay: anchor ? getComputedStyle(anchor).display : 'none',
        spineBeforeDisplay: getComputedStyle(li, '::before').display,
        timeStatic: Boolean(time && !time.classList.contains('node-time-outside')),
      };
    `);
    assert.strictEqual(rendered.exists, true, '有未归类节点时应渲染 .axis-unfiled');
    assert.strictEqual(rendered.containerId, rendered.expectedContainerId);
    assert.strictEqual(rendered.borderStyle, 'dashed', '.axis-unfiled 应为虚线框');
    assert.strictEqual(rendered.title, '未归类');
    assert.strictEqual(rendered.anchorDisplay, 'none', '未归类区不应显示主轴圆环');
    assert.strictEqual(rendered.spineBeforeDisplay, 'none', '未归类区不应绘制主轴');
    assert.strictEqual(rendered.timeStatic, true, '未归类节点时刻应留在卡片内');

    // 删除该未归类节点后，.axis-unfiled 应消失
    await page.evaluate(`TL.store.deleteNode(${JSON.stringify(unfiledNodeId)}); return true;`);
    await nextFrames(page);
    assert.strictEqual(
      await page.evaluate<boolean>("return Boolean(document.querySelector('.axis-unfiled'));"),
      false,
      '清空未归类节点后 .axis-unfiled 应移除',
    );
  });
}

async function main(): Promise<void> {
  const suite = createSuite('e2e-canvas');
  const browser = await launch();

  try {
    const page = await browser.newPage(DIST_INDEX_URL);
    const ui = attachBrowser(browser, page);
    await ui.waitFor('Boolean(window.TL)', '等待应用挂载 TL');

    await suite.section('layout', () => runLayoutSection(suite, page, ui));
    await suite.section('connectors', () => runConnectorsSection(suite, page));
    await suite.section('alt', () => runAltSection(suite, page, ui));
    await suite.section('zoom', () => runZoomSection(suite, page));
    await suite.section('unfiled', () => runUnfiledSection(suite, page));

    await suite.check('全程零控制台错误与未捕获异常', () => {
      assert.strictEqual(page.errors.length, 0, `发现异常：${page.errors.join(' | ')}`);
    });
  } finally {
    await browser.close();
  }

  suite.finish();
}

await main();
