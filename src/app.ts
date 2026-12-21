import { enablePatches, produceWithPatches, applyPatches } from 'immer';
import * as Core from './core/index.ts';
import { createAppController, type AppController } from './ui/controller/index.ts';
import { installFeatures } from './ui/features/install-features.ts';
import * as v from 'valibot';
import { marked } from 'marked';
import { diffLines } from 'diff';
import { nanoid } from 'nanoid';
import { openDB } from 'idb';
import {
  BlobReader,
  BlobWriter,
  TextReader,
  TextWriter,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
  configure as configureZip,
} from '@zip.js/zip.js';

enablePatches();

export interface Phase0Report {
  protocol: string;
  origin: string;
  immerPatchesOk: boolean;
  valibotOk: boolean;
  markedOk: boolean;
  diffOk: boolean;
  nanoidOk: boolean;
  blobWorkerOk: boolean;
  blobWorkerError?: string;
  dataWorkerOk: boolean;
  dataWorkerError?: string;
  zip64NoWorkerOk: boolean;
  zip64WithWorkerOk: boolean;
  zip64WorkerError?: string;
  zipCrcDetectOk: boolean;
  indexedDbOk: boolean;
  indexedDbError?: string;
  canvasCustomFontOk: boolean;
  canvasPngBytes: number;
  fsAccessApiPresent: boolean;
}

const WORKER_SCRIPT = `
self.onmessage = function(e) {
  const view = new Uint8Array(e.data);
  let sum = 0;
  for (let i = 0; i < view.length; i++) sum = (sum + view[i]) >>> 0;
  self.postMessage({ sum, byteLength: view.byteLength });
};
`;

function testWorkerUrl(url: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(url);
    } catch (err) {
      reject(err);
      return;
    }
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new Error('Worker timeout'));
    }, 3000);
    worker.onerror = (ev) => {
      clearTimeout(timer);
      worker.terminate();
      reject(new Error(ev.message || 'Worker error event'));
    };
    worker.onmessage = (ev) => {
      clearTimeout(timer);
      worker.terminate();
      const data = ev.data as { sum: number; byteLength: number };
      if (data.sum === 15 && data.byteLength === 5) resolve(true);
      else reject(new Error('Unexpected worker response'));
    };
    const buf = new Uint8Array([1, 2, 3, 4, 5]).buffer;
    worker.postMessage(buf, [buf]);
  });
}

async function runZipRoundtrip(useWebWorkers: boolean): Promise<boolean> {
  configureZip({ useWebWorkers });
  const blobWriter = new BlobWriter('application/zip');
  const writer = new ZipWriter(blobWriter, { zip64: true, level: 0 });
  await writer.add('project.json', new TextReader(JSON.stringify({ title: '中文时间轴测试' })));
  await writer.add('assets/测试图片.bin', new Uint8ArrayReader(new Uint8Array([10, 20, 30, 40])));
  const zipBlob = await writer.close();

  const reader = new ZipReader(new BlobReader(zipBlob));
  const entries = await reader.getEntries();
  const jsonEntry = entries.find((e) => e.filename === 'project.json');
  const binEntry = entries.find((e) => e.filename === 'assets/测试图片.bin');
  if (!jsonEntry || !('getData' in jsonEntry) || !binEntry || !('getData' in binEntry)) {
    await reader.close();
    return false;
  }
  const text = await jsonEntry.getData(new TextWriter());
  const bytes = await binEntry.getData(new Uint8ArrayWriter());
  await reader.close();
  return text.includes('中文时间轴测试') && bytes.length === 4 && bytes[2] === 30;
}

async function runZipCrcCorruptionCheck(): Promise<boolean> {
  configureZip({ useWebWorkers: false });
  const blobWriter = new BlobWriter('application/zip');
  const writer = new ZipWriter(blobWriter, { zip64: true, level: 0 });
  await writer.add('hello.txt', new TextReader('hello-crc-check-payload'));
  const zipBlob = await writer.close();

  const raw = new Uint8Array(await zipBlob.arrayBuffer());
  // Corrupt one byte inside the stored payload ("hello-crc-check-payload")
  const marker = new TextEncoder().encode('hello-crc');
  let idx = -1;
  outer: for (let i = 0; i <= raw.length - marker.length; i++) {
    for (let j = 0; j < marker.length; j++) {
      if (raw[i + j] !== marker[j]) continue outer;
    }
    idx = i;
    break;
  }
  if (idx < 0) return false;
  raw[idx] = raw[idx]! ^ 0xff;

  const reader = new ZipReader(new BlobReader(new Blob([raw])), { checkSignature: true });
  try {
    const entries = await reader.getEntries();
    const first = entries[0];
    if (!first || !('getData' in first)) return false;
    await first.getData(new TextWriter(), { checkSignature: true });
    return false; // Should have thrown CRC error
  } catch {
    return true;
  } finally {
    await reader.close().catch(() => {});
  }
}

export async function verifyPhase0(fontBase64?: string): Promise<Phase0Report> {
  // 1. Immer patches
  const base = { nodes: { n1: { title: '旧标题', count: 1 } } };
  const [next, patches, inversePatches] = produceWithPatches(base, (draft) => {
    draft.nodes.n1.title = '新标题';
  });
  const reverted = applyPatches(next, inversePatches);
  const reapplied = applyPatches(reverted, patches);
  const immerPatchesOk =
    reverted.nodes.n1.title === '旧标题' && reapplied.nodes.n1.title === '新标题';

  // 2. Valibot
  const Schema = v.object({ format: v.literal('timeline-edit'), version: v.literal(4) });
  const okParse = v.safeParse(Schema, { format: 'timeline-edit', version: 4 });
  const badParse = v.safeParse(Schema, { format: 'other', version: 1 });
  const valibotOk = okParse.success && !badParse.success;

  // 3. Marked
  const tokens = marked.lexer('# 顶层\n\n```md\n# 代码里的井号\n```\n');
  const headings = tokens.filter((t) => t.type === 'heading');
  const markedOk = headings.length === 1;

  // 4. Diff
  const changes = diffLines('第一行\n第二行\n', '第一行\n改过的第二行\n');
  const diffOk = changes.some((c) => c.added) && changes.some((c) => c.removed);

  // 5. Nanoid
  const id = nanoid(12);
  const nanoidOk = typeof id === 'string' && id.length === 12;

  // 6. Workers under file://
  let blobWorkerOk = false;
  let blobWorkerError: string | undefined;
  try {
    const blobUrl = URL.createObjectURL(new Blob([WORKER_SCRIPT], { type: 'text/javascript' }));
    blobWorkerOk = await testWorkerUrl(blobUrl);
    URL.revokeObjectURL(blobUrl);
  } catch (err) {
    blobWorkerError = err instanceof Error ? err.message : String(err);
  }

  let dataWorkerOk = false;
  let dataWorkerError: string | undefined;
  try {
    const dataUrl = 'data:text/javascript;base64,' + btoa(WORKER_SCRIPT);
    dataWorkerOk = await testWorkerUrl(dataUrl);
  } catch (err) {
    dataWorkerError = err instanceof Error ? err.message : String(err);
  }

  // 7. ZIP64 + CRC
  const zip64NoWorkerOk = await runZipRoundtrip(false);
  let zip64WithWorkerOk = false;
  let zip64WorkerError: string | undefined;
  try {
    zip64WithWorkerOk = await runZipRoundtrip(true);
  } catch (err) {
    zip64WorkerError = err instanceof Error ? err.message : String(err);
  }
  const zipCrcDetectOk = await runZipCrcCorruptionCheck();

  // 8. IndexedDB via idb
  let indexedDbOk = false;
  let indexedDbError: string | undefined;
  try {
    const db = await openDB('tl-phase0-verify', 1, {
      upgrade(d) {
        d.createObjectStore('kv');
      },
    });
    await db.put('kv', { hello: 'world' }, 'k1');
    const got = (await db.get('kv', 'k1')) as { hello?: string } | undefined;
    await db.delete('kv', 'k1');
    db.close();
    indexedDbOk = got?.hello === 'world';
  } catch (err) {
    indexedDbError = err instanceof Error ? err.message : String(err);
  }

  // 9. FontFace + Canvas 2D PNG export
  let canvasCustomFontOk = false;
  let canvasPngBytes = 0;
  if (fontBase64 && fontBase64.length > 0) {
    const binStr = atob(fontBase64);
    const arr = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) arr[i] = binStr.charCodeAt(i);
    const face = new FontFace('Phase0CustomFont', arr.buffer);
    await face.load();
    document.fonts.add(face);
    await document.fonts.ready;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 80;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 320, 80);
    ctx.fillStyle = '#111111';
    ctx.font = fontBase64?.length
      ? '24px "Phase0CustomFont", sans-serif'
      : '24px sans-serif';
    ctx.fillText('时间轴 Canvas 导出 123', 16, 48);
    const imgData = ctx.getImageData(0, 0, 320, 80).data;
    let darkPixels = 0;
    for (let i = 0; i < imgData.length; i += 4) {
      if (imgData[i]! < 128) darkPixels++;
    }
    const pngBlob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
    canvasPngBytes = pngBlob ? pngBlob.size : 0;
    canvasCustomFontOk = darkPixels > 50 && canvasPngBytes > 200;
  }

  const fsAccessApiPresent =
    typeof (window as unknown as Record<string, unknown>).showOpenFilePicker === 'function' &&
    typeof (window as unknown as Record<string, unknown>).showSaveFilePicker === 'function' &&
    typeof (window as unknown as Record<string, unknown>).showDirectoryPicker === 'function';

  return {
    protocol: location.protocol,
    origin: location.origin,
    immerPatchesOk,
    valibotOk,
    markedOk,
    diffOk,
    nanoidOk,
    blobWorkerOk,
    blobWorkerError,
    dataWorkerOk,
    dataWorkerError,
    zip64NoWorkerOk,
    zip64WithWorkerOk,
    zip64WorkerError,
    zipCrcDetectOk,
    indexedDbOk,
    indexedDbError,
    canvasCustomFontOk,
    canvasPngBytes,
    fsAccessApiPresent,
  };
}

(window as unknown as Record<string, unknown>).TLPhase0 = { verifyPhase0 };
(window as unknown as Record<string, unknown>).TLCore = Core;

export function bootstrapApp(): AppController | null {
  if (typeof document === 'undefined' || !document.getElementById('canvas')) {
    return null;
  }
  const controller = createAppController();
  const installed = installFeatures(controller);
  const tlGlobal = {
    store: controller.store,
    assets: controller.assets,
    ui: {
      toast: controller.toast,
      dialog: controller.dialog,
    },
    menu: controller.menu,
    search: controller.searchModal,
    zoom: controller.canvasView.zoom,
    canvas: controller.canvasView,
    panel: controller.panel,
    actions: controller.actions,
    core: Core,
    registerFeatures: controller.registerFeatures,
    controller,
    // 第 4 阶段五大功能模块
    fsio: installed.fsio,
    importer: installed.importer,
    player: installed.player,
    draftDb: installed.draftDb,
    drafts: installed.drafts,
    draftList: installed.draftList,
    draftMerge: installed.draftMerge,
    markdownUi: installed.markdownUi,
    print: installed.print,
    png: installed.png,
    workspace: installed.workspace,
    fonts: installed.fonts,
    settingsModal: installed.settingsModal,
    helpModal: installed.helpModal,
    readyPromise: installed.readyPromise,
  };
  (window as unknown as Record<string, unknown>).TL = tlGlobal;
  return controller;
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      bootstrapApp();
    }, { once: true });
  } else {
    bootstrapApp();
  }
}
