/* 极简强类型 Chrome DevTools Protocol 客户端：仅使用 Node 24 内置 WebSocket 与标准模块，不依赖 puppeteer。 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface LaunchOptions {
  width?: number;
  height?: number;
  downloadPath?: string;
}

export interface DownloadItem {
  guid: string;
  url?: string;
  suggestedFilename?: string;
  state?: string;
  [key: string]: unknown;
}

export interface CdpPage {
  call<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<T>;
  evaluate<T = unknown>(expression: string): Promise<T>;
  screenshot(file: string, media?: string): Promise<string>;
  setMedia(media?: string): Promise<Record<string, unknown>>;
  readonly errors: string[];
  readonly downloads: DownloadItem[];
  readonly sessionId: string;
}

export interface CdpBrowser {
  newPage(url: string): Promise<CdpPage>;
  close(): Promise<void>;
  send<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<T>;
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { message: string; data?: string };
  sessionId?: string;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
}

interface ExceptionDetails {
  text?: string;
  lineNumber?: number;
  columnNumber?: number;
  exception?: { description?: string };
}

interface RuntimeEvaluateResult {
  result: { value?: unknown };
  exceptionDetails?: ExceptionDetails;
}

const CHROME_CANDIDATES: readonly string[] = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter((p): p is string => typeof p === 'string' && p.length > 0);

/** 探测本机可用的 Chrome / Edge 可执行文件 */
export function findChrome(): string {
  const found = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error('找不到 Chrome / Edge，可用环境变量 CHROME_PATH 指定');
  }
  return found;
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function formatExceptionDetails(details: ExceptionDetails): string {
  return details.exception?.description || details.text || '未知脚本异常';
}

/** 启动无头 Chrome/Edge 并建立 CDP 会话 */
export async function launch(options: LaunchOptions = {}): Promise<CdpBrowser> {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-chrome-'));
  const width = options.width ?? 1440;
  const height = options.height ?? 900;

  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--hide-scrollbars',
    `--window-size=${width},${height}`,
    '--disable-extensions',
    '--disable-background-networking',
  ];

  // 受限账户里 Chrome 的多进程会崩在命名管道上；设 TL_CHROME_SINGLE_PROCESS=1 改用单进程模式。
  if (process.env.TL_CHROME_SINGLE_PROCESS === '1') {
    args.push(
      '--no-sandbox',
      '--no-zygote',
      '--single-process',
      '--disable-features=RendererCodeIntegrity',
    );
  }
  args.push('about:blank');

  const proc = spawn(findChrome(), args, { stdio: ['ignore', 'ignore', 'pipe'] });

  // 收集 stderr 尾部：启动失败时（如沙箱拦截子进程 / crashpad）输出清晰诊断信息
  let stderrTail = '';
  if (proc.stderr) {
    proc.stderr.on('data', (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      stderrTail = (stderrTail + text).slice(-2000);
    });
    proc.stderr.on('error', () => {
      /* 忽略流关闭错误 */
    });
  }

  const exitState: { info: { code: number | null; signal: NodeJS.Signals | null } | null } = {
    info: null,
  };
  proc.on('exit', (code, signal) => {
    exitState.info = { code, signal };
  });

  const portFile = path.join(profile, 'DevToolsActivePort');
  let port: number | null = null;
  let wsPath = '';

  for (let i = 0; i < 100 && port === null; i++) {
    if (fs.existsSync(portFile)) {
      try {
        const lines = fs
          .readFileSync(portFile, 'utf8')
          .split('\n')
          .map((s) => s.trim());
        const firstLine = lines[0];
        if (firstLine) {
          const parsedPort = Number(firstLine);
          if (Number.isFinite(parsedPort) && parsedPort > 0) {
            port = parsedPort;
            wsPath = lines[1] ?? '';
          }
        }
      } catch (err) {
        // Chrome 正在写这个文件时可能短暂 EBUSY / EACCES / EPERM：下一轮再读
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (code !== 'EBUSY' && code !== 'EACCES' && code !== 'EPERM') {
          throw err;
        }
      }
    }
    if (port === null) await sleep(100);
  }

  if (port === null) {
    try {
      proc.kill();
    } catch {
      /* 进程可能已退出 */
    }
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {
      /* 忽略清理失败 */
    }
    const detail = [
      exitState.info
        ? `进程已退出（code=${String(exitState.info.code)}, signal=${String(exitState.info.signal)}）`
        : '',
      stderrTail.trim(),
    ]
      .filter(Boolean)
      .join('\n');
    throw new Error(
      'Chrome 没有在 10 秒内给出调试端口' +
        (detail ? `\n浏览器 stderr 尾部：\n${detail}` : '\n浏览器没有输出任何 stderr'),
    );
  }

  // DevToolsActivePort 第二行已包含完整的 WebSocket 路径（如 /devtools/browser/<id>）
  const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new Error('连接 Chrome 调试端口失败')), {
      once: true,
    });
  });

  let nextId = 1;
  const pending = new Map<number, PendingRequest>();
  const listeners: Array<(msg: CdpMessage) => void> = [];

  ws.addEventListener('message', (event: MessageEvent) => {
    const raw = typeof event.data === 'string' ? event.data : String(event.data);
    const msg = JSON.parse(raw) as CdpMessage;
    if (msg.id !== undefined) {
      const entry = pending.get(msg.id);
      if (entry) {
        pending.delete(msg.id);
        if (msg.error) {
          entry.reject(
            new Error(msg.error.message + (msg.error.data ? `：${msg.error.data}` : '')),
          );
        } else {
          entry.resolve(msg.result);
        }
        return;
      }
    }
    // 拷贝快照避免回调内部移除监听器时跳过后续监听
    for (const fn of listeners.slice()) {
      fn(msg);
    }
  });

  ws.addEventListener('close', () => {
    for (const [, entry] of pending) {
      entry.reject(new Error('CDP WebSocket 连接已关闭'));
    }
    pending.clear();
  });

  function send<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<T> {
    const id = nextId++;
    const payload: Record<string, unknown> = {
      id,
      method,
      params: params ?? {},
    };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      ws.send(JSON.stringify(payload));
    });
  }

  async function newPage(url: string): Promise<CdpPage> {
    const { targetId } = await send<{ targetId: string }>('Target.createTarget', {
      url: 'about:blank',
    });
    const { sessionId } = await send<{ sessionId: string }>('Target.attachToTarget', {
      targetId,
      flatten: true,
    });

    const call = <T = Record<string, unknown>>(
      method: string,
      params?: Record<string, unknown>,
    ): Promise<T> => send<T>(method, params, sessionId);

    const errors: string[] = [];
    const downloads: DownloadItem[] = [];

    listeners.push((msg) => {
      if (msg.sessionId !== sessionId) return;
      const params = msg.params ?? {};

      if (msg.method === 'Runtime.exceptionThrown') {
        const d = params.exceptionDetails as ExceptionDetails | undefined;
        errors.push(`未捕获异常：${d ? formatExceptionDetails(d) : '未知错误'}`);
      } else if (msg.method === 'Runtime.consoleAPICalled' && params.type === 'error') {
        const args = Array.isArray(params.args)
          ? (params.args as Array<{ value?: unknown; description?: string }>)
          : [];
        const text = args
          .map((a) => (a.value !== undefined ? String(a.value) : a.description ?? ''))
          .join(' ');
        errors.push(`console.error：${text}`);
      } else if (msg.method === 'Browser.downloadWillBegin') {
        downloads.push({ ...(params as DownloadItem) });
      } else if (msg.method === 'Browser.downloadProgress') {
        const guid = typeof params.guid === 'string' ? params.guid : '';
        const item = downloads.find((d) => d.guid === guid);
        if (item && typeof params.state === 'string') {
          item.state = params.state;
        }
      } else if (msg.method === 'Page.javascriptDialogOpening') {
        // 页面有未保存改动时 beforeunload 会弹原生确认框导致 reload 卡死；测试中统一自动确定
        call('Page.handleJavaScriptDialog', { accept: true }).catch(() => {
          /* 忽略对话框已关闭的情况 */
        });
      }
    });

    await call('Page.enable');
    await call('Runtime.enable');

    if (options.downloadPath) {
      fs.mkdirSync(options.downloadPath, { recursive: true });
      await call('Browser.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: options.downloadPath,
        eventsEnabled: true,
      });
    }

    await call('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const loaded = new Promise<void>((resolve) => {
      const onLoad = (msg: CdpMessage) => {
        if (msg.sessionId === sessionId && msg.method === 'Page.loadEventFired') {
          const idx = listeners.indexOf(onLoad);
          if (idx >= 0) listeners.splice(idx, 1);
          resolve();
        }
      };
      listeners.push(onLoad);
    });

    await call('Page.navigate', { url });
    await loaded;

    async function evaluate<T = unknown>(expression: string): Promise<T> {
      const res = await call<RuntimeEvaluateResult>('Runtime.evaluate', {
        expression: `(async () => { ${expression} })()`,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (res.exceptionDetails) {
        const d = res.exceptionDetails;
        const where =
          d.lineNumber !== undefined && d.columnNumber !== undefined
            ? `（第 ${d.lineNumber + 1} 行第 ${d.columnNumber + 1} 列）`
            : '';
        throw new Error(
          `页面内执行失败：${formatExceptionDetails(d)}${where}\n执行的是：${expression.slice(0, 400)}`,
        );
      }
      return res.result.value as T;
    }

    async function screenshot(file: string, media?: string): Promise<string> {
      if (media) await call('Emulation.setEmulatedMedia', { media });
      const { data } = await call<{ data: string }>('Page.captureScreenshot', { format: 'png' });
      if (media) await call('Emulation.setEmulatedMedia', { media: '' });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      return file;
    }

    const setMedia = (media?: string): Promise<Record<string, unknown>> =>
      call('Emulation.setEmulatedMedia', { media: media ?? '' });

    return {
      call,
      evaluate,
      screenshot,
      setMedia,
      errors,
      downloads,
      sessionId,
    };
  }

  async function close(): Promise<void> {
    try {
      await send('Browser.close');
    } catch {
      /* 浏览器可能已退出 */
    }
    try {
      ws.close();
    } catch {
      /* 忽略关闭错误 */
    }
    await sleep(300);
    try {
      proc.kill();
    } catch {
      /* 忽略进程已退出 */
    }
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {
      /* 忽略临时目录清理错误 */
    }
  }

  return { newPage, close, send };
}
