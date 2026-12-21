/* 浏览器与通用测试辅助：路径常量、PNG/PDF 编解码、按节过滤与套件计数、CDP 页面交互封装。 */

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { sleep } from './cdp.ts';
import type { CdpBrowser, CdpPage } from './cdp.ts';

export { sleep };

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const NEXT_ROOT = path.resolve(__dirname, '../..');
export const DIST_DIR = path.join(NEXT_ROOT, 'dist');
export const DIST_INDEX_URL = pathToFileURL(path.join(DIST_DIR, 'index.html')).href;
export const SHOTS_DIR = path.join(NEXT_ROOT, 'tests', 'shots');
export const DOWNLOADS_DIR = path.join(NEXT_ROOT, 'tests', 'downloads');

export type RgbColor = readonly [number, number, number];

export interface DecodedPng {
  readonly width: number;
  readonly height: number;
  at(x: number, y: number): [number, number, number];
}

export interface PdfTextStats {
  readonly streams: number;
  readonly withText: number;
  readonly pages: number;
}

export interface SuiteFailure {
  readonly name: string;
  readonly err: unknown;
}

export interface TestSuite {
  readonly suiteName: string | undefined;
  readonly passed: number;
  readonly failures: readonly SuiteFailure[];
  wantSection(sectionId: string): boolean;
  section(sectionId: string, fn: () => Promise<void> | void): Promise<void>;
  check(name: string, fn: () => Promise<void> | void): Promise<void>;
  finish(okMessage?: string): boolean;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface BrowserHelper {
  waitFor<T = unknown>(expression: string, label?: string, timeout?: number): Promise<T>;
  click(selector: string): Promise<boolean>;
  realClick(selector: string, alt?: boolean): Promise<void>;
  dblclick(selector: string, fx?: number, fy?: number): Promise<void>;
  pointOf(selector: string, fx?: number, fy?: number): Promise<Point>;
  hover(selector: string, alt?: boolean): Promise<Point>;
  unhover(): Promise<void>;
  press(key: string, extra?: Record<string, unknown>): Promise<boolean>;
  key(name: string, code?: string, vk?: number): Promise<void>;
  type(text: string): Promise<void>;
  altDown(): Promise<void>;
  altUp(): Promise<void>;
  rightClick(selector: string, fx?: number, fy?: number): Promise<Point>;
  dragBetween(fromPoint: Point, toPoint: Point, steps?: number): Promise<void>;
}

/** 生成一张纯色渐变 PNG，用作测试图片 */
export function makePng(width: number, height: number, rgb: RgbColor): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0, 0);
    return Buffer.concat([len, body, crc]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const i = row + 1 + x * 3;
      raw[i] = Math.round(rgb[0] * (0.55 + (0.45 * x) / width));
      raw[i + 1] = Math.round(rgb[1] * (0.55 + (0.45 * y) / height));
      raw[i + 2] = rgb[2];
    }
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 解码 Chrome 截图（8 位 RGB / RGBA、非隔行），返回 { width, height, at(x, y) } */
export function decodePng(buf: Buffer): DecodedPng {
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idat: Buffer[] = [];

  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9] ?? 6;
    } else if (type === 'IDAT') {
      idat.push(data);
    }
    pos += 12 + len;
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(stride * height);

  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    const filter = raw[row] ?? 0;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? (out[y * stride + x - bpp] ?? 0) : 0;
      const b = y > 0 ? (out[(y - 1) * stride + x] ?? 0) : 0;
      const c = x >= bpp && y > 0 ? (out[(y - 1) * stride + x - bpp] ?? 0) : 0;
      let pred = 0;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = b;
      else if (filter === 3) pred = Math.floor((a + b) / 2);
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * stride + x] = ((raw[row + 1 + x] ?? 0) + pred) & 255;
    }
  }

  return {
    width,
    height,
    at(x: number, y: number): [number, number, number] {
      const i = Math.round(y) * stride + Math.round(x) * bpp;
      return [out[i] ?? 0, out[i + 1] ?? 0, out[i + 2] ?? 0];
    },
  };
}

/** PDF 内容流解压并统计含文字操作符（Tj/TJ）的流与页数 */
export function pdfTextStreams(buf: Buffer): PdfTextStats {
  const raw = buf.toString('latin1');
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  let streams = 0;
  let withText = 0;

  while ((m = re.exec(raw)) !== null) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) continue;
    streams++;
    try {
      const body = zlib.inflateSync(Buffer.from(raw.slice(start, end), 'latin1'));
      if (/Tj|TJ/.test(body.toString('latin1'))) withText++;
    } catch {
      /* 未压缩或非 deflate 流，跳过 */
    }
  }

  return {
    streams,
    withText,
    pages: (raw.match(/\/Type\s*\/Page[^s]/g) ?? []).length,
  };
}

/** 解析命令行中的 `--section=a,b`（或 `--section a,b`）；未传时返回 null */
export function parseSectionFilter(argv: readonly string[] = process.argv.slice(2)): Set<string> | null {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg.startsWith('--section=')) {
      const list = arg
        .slice('--section='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return list.length > 0 ? new Set(list) : null;
    }
    if (arg === '--section' && i + 1 < argv.length) {
      const nextArg = argv[i + 1] ?? '';
      const list = nextArg
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return list.length > 0 ? new Set(list) : null;
    }
  }
  return null;
}

/** 创建一个测试套件记录器，支持 `--section=a,b` 过滤与断言统计 */
export function createSuite(suiteName?: string, argv?: readonly string[]): TestSuite {
  const filter = parseSectionFilter(argv);
  let passed = 0;
  const failures: SuiteFailure[] = [];

  if (suiteName) {
    console.log(`[${suiteName}]${filter ? `（仅运行节：${[...filter].join(', ')}）` : ''}`);
  }

  function wantSection(sectionId: string): boolean {
    return filter === null || filter.has(sectionId);
  }

  async function section(sectionId: string, fn: () => Promise<void> | void): Promise<void> {
    if (!wantSection(sectionId)) return;
    console.log(`  -- section: ${sectionId} --`);
    await fn();
  }

  async function check(name: string, fn: () => Promise<void> | void): Promise<void> {
    try {
      await fn();
      passed++;
      console.log(`  ok   ${name}`);
    } catch (err) {
      failures.push({ name, err });
      const message = err instanceof Error ? err.message : String(err);
      console.log(`  FAIL ${name}\n       ${message}`);
    }
  }

  function finish(okMessage?: string): boolean {
    console.log('');
    if (failures.length > 0) {
      console.log(`${failures.length} 项失败，${passed} 项通过`);
      for (const f of failures) {
        const message = f.err instanceof Error ? f.err.message : String(f.err);
        console.log(`  - ${f.name}：${message}`);
      }
      process.exitCode = 1;
      return false;
    }
    const defaultMsg = suiteName ? `${suiteName}：全部 ${passed} 项通过` : `全部 ${passed} 项通过`;
    console.log(okMessage ?? defaultMsg);
    return true;
  }

  return {
    suiteName,
    get passed() {
      return passed;
    },
    get failures() {
      return failures;
    },
    wantSection,
    section,
    check,
    finish,
  };
}

/** 为已打开的 CDP 页面挂载强类型交互辅助 */
export function attachBrowser(_browser: CdpBrowser, page: CdpPage): BrowserHelper {
  const waitFor = async <T = unknown>(
    expression: string,
    label?: string,
    timeout = 4000,
  ): Promise<T> => {
    const deadline = Date.now() + timeout;
    for (;;) {
      const value = await page.evaluate<T>(`return (${expression});`);
      if (value) return value;
      if (Date.now() > deadline) {
        throw new Error(`等待超时：${label ?? expression}`);
      }
      await sleep(50);
    }
  };

  const click = (selector: string): Promise<boolean> =>
    page.evaluate<boolean>(
      `const el = document.querySelector(${JSON.stringify(selector)});` +
        `if (!el) throw new Error("找不到元素 " + ${JSON.stringify(selector)});` +
        `el.click(); return true;`,
    );

  const press = (keyName: string, extra?: Record<string, unknown>): Promise<boolean> =>
    page.evaluate<boolean>(
      `document.body.dispatchEvent(new KeyboardEvent("keydown", Object.assign(` +
        `{key: ${JSON.stringify(keyName)}, bubbles: true, cancelable: true}, ` +
        `${JSON.stringify(extra ?? {})}))); return true;`,
    );

  const pointOf = (selector: string, fx = 0.5, fy = 0.5): Promise<Point> =>
    page.evaluate<Point>(
      `const el = document.querySelector(${JSON.stringify(selector)});` +
        `if (!el) throw new Error("找不到元素 " + ${JSON.stringify(selector)});` +
        `const r = el.getBoundingClientRect();` +
        `return { x: Math.round(r.left + r.width * ${fx}), y: Math.round(r.top + r.height * ${fy}) };`,
    );

  const hover = async (selector: string, alt = false): Promise<Point> => {
    const point = await pointOf(selector);
    await page.call('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: point.x,
      y: point.y,
      button: 'none',
      buttons: 0,
      modifiers: alt ? 1 : 0,
    });
    await sleep(60);
    return point;
  };

  const unhover = async (): Promise<void> => {
    await page.call('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: 4,
      y: 4,
      button: 'none',
      buttons: 0,
    });
    await sleep(60);
  };

  const dblclick = async (selector: string, fx?: number, fy?: number): Promise<void> => {
    const p = await pointOf(selector, fx, fy);
    await page.call('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: p.x,
      y: p.y,
      button: 'none',
      buttons: 0,
    });
    for (let i = 1; i <= 2; i++) {
      await page.call('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: p.x,
        y: p.y,
        button: 'left',
        buttons: 1,
        clickCount: i,
      });
      await page.call('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: p.x,
        y: p.y,
        button: 'left',
        buttons: 0,
        clickCount: i,
      });
    }
    await sleep(60);
  };

  const realClick = async (selector: string, alt = false): Promise<void> => {
    const p = await pointOf(selector);
    const modifiers = alt ? 1 : 0;
    await page.call('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: p.x,
      y: p.y,
      button: 'none',
      buttons: 0,
      modifiers,
    });
    await page.call('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: p.x,
      y: p.y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
      modifiers,
    });
    await page.call('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: p.x,
      y: p.y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
      modifiers,
    });
    await sleep(60);
  };

  const rightClick = async (selector: string, fx?: number, fy?: number): Promise<Point> => {
    const p = await pointOf(selector, fx, fy);
    await page.call('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: p.x,
      y: p.y,
      button: 'none',
      buttons: 0,
    });
    await page.call('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: p.x,
      y: p.y,
      button: 'right',
      buttons: 2,
      clickCount: 1,
    });
    await page.call('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: p.x,
      y: p.y,
      button: 'right',
      buttons: 0,
      clickCount: 1,
    });
    await sleep(60);
    return p;
  };

  const dragBetween = async (fromPoint: Point, toPoint: Point, steps = 10): Promise<void> => {
    const totalSteps = Math.max(1, Math.round(steps));
    await page.call('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: fromPoint.x,
      y: fromPoint.y,
      button: 'none',
      buttons: 0,
    });
    await page.call('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: fromPoint.x,
      y: fromPoint.y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    await sleep(30);
    for (let i = 1; i <= totalSteps; i++) {
      const x = Math.round(fromPoint.x + ((toPoint.x - fromPoint.x) * i) / totalSteps);
      const y = Math.round(fromPoint.y + ((toPoint.y - fromPoint.y) * i) / totalSteps);
      await page.call('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x,
        y,
        button: 'left',
        buttons: 1,
      });
      await sleep(16);
    }
    await page.call('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: toPoint.x,
      y: toPoint.y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    });
    await sleep(60);
  };

  const key = async (name: string, code?: string, vk?: number): Promise<void> => {
    const base: Record<string, unknown> = { key: name };
    if (code !== undefined) base.code = code;
    if (vk !== undefined) base.windowsVirtualKeyCode = vk;
    await page.call('Input.dispatchKeyEvent', { type: 'keyDown', ...base });
    await page.call('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await sleep(40);
  };

  const type = async (text: string): Promise<void> => {
    await page.call('Input.insertText', { text });
  };

  const altDown = async (): Promise<void> => {
    await page.call('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Alt',
      code: 'AltLeft',
      windowsVirtualKeyCode: 18,
      modifiers: 1,
    });
  };

  const altUp = async (): Promise<void> => {
    await page.call('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Alt',
      code: 'AltLeft',
      windowsVirtualKeyCode: 18,
      modifiers: 0,
    });
  };

  return {
    waitFor,
    click,
    realClick,
    dblclick,
    pointOf,
    hover,
    unhover,
    press,
    key,
    type,
    altDown,
    altUp,
    rightClick,
    dragBetween,
  };
}
