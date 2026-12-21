/* 新版统一测试入口（v1.0 / R-14.2）：按功能域组织单元与浏览器 E2E 套件，支持最小选测与按节过滤。
 *
 *   node tests/run-all.ts                              # 运行所有已实现的常规套件（单元 + E2E，不含 stress）
 *   node tests/run-all.ts --list                       # 列出注册表内所有套件（未实现标为 (待实现)）
 *   node tests/run-all.ts --only=unit-core,unit-zip    # 仅运行指定套件
 *   node tests/run-all.ts --only=e2e-canvas --section=zoom,pan
 *   node tests/run-all.ts --stress                     # 额外包含低频压力套件 stress
 *   node tests/run-all.ts --log                        # 显式落盘日志到 tests/logs/run-all-<时间戳>.log
 *   node tests/run-all.ts --log=my-change              # 显式落盘日志到 tests/logs/my-change-<时间戳>.log
 *
 * 日志约定：不传 --log 绝不落盘；日志仅写入 next/tests/logs/，严禁写入 tests/ 根目录。 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type SuiteKind = 'unit' | 'e2e' | 'stress';

interface SuiteDefinition {
  readonly id: string;
  readonly kind: SuiteKind;
  readonly label: string;
  readonly coverage: string;
  readonly files: readonly string[];
}

interface SuiteResult {
  readonly suite: SuiteDefinition;
  readonly status: 'pass' | 'fail' | 'skip';
  readonly code: number;
  readonly ms: number;
  readonly reason?: string;
}

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const NEXT_ROOT = path.resolve(TESTS_DIR, '..');
const LOGS_DIR = path.join(TESTS_DIR, 'logs');
const DIST_APP_JS = path.join(NEXT_ROOT, 'dist', 'app.js');

/** 按 REQUIREMENTS.md §R-14.2 定义的功能化套件注册表 */
const SUITES: readonly SuiteDefinition[] = [
  {
    id: 'unit-core',
    kind: 'unit',
    label: '核心层单元测试（纯 Node）',
    coverage: 'R-01, R-02, R-03, R-07.4, R-10.4, R-13.1~13.2',
    files: [
      'tests/unit/unit-core-store.test.ts',
      'tests/unit/unit-core-features.test.ts',
      'tests/unit/unit-core-merge.test.ts',
    ],
  },
  {
    id: 'unit-zip',
    kind: 'unit',
    label: 'ZIP64 流式读写单元测试（纯 Node）',
    coverage: 'R-09.1',
    files: ['tests/unit/unit-zip.test.ts'],
  },
  {
    id: 'unit-markdown',
    kind: 'unit',
    label: 'Markdown 双向映射单元测试（纯 Node）',
    coverage: 'R-11.1~11.4',
    files: ['tests/unit/unit-markdown.test.ts'],
  },
  {
    id: 'e2e-canvas',
    kind: 'e2e',
    label: '画布渲染与视口交互 E2E',
    coverage: 'R-04.1~04.5, R-05.2, R-05.4',
    files: ['tests/e2e/e2e-canvas.ts'],
  },
  {
    id: 'e2e-editing',
    kind: 'e2e',
    label: '节点编辑与撤销重做 E2E',
    coverage: 'R-02.6~02.9, R-03.1~03.6, R-05.1, R-07.1~07.3',
    files: ['tests/e2e/e2e-editing.ts'],
  },
  {
    id: 'e2e-dnd',
    kind: 'e2e',
    label: '拖拽重排与自动滚动画布 E2E',
    coverage: 'R-05.3',
    files: ['tests/e2e/e2e-dnd.ts'],
  },
  {
    id: 'e2e-panel-focus',
    kind: 'e2e',
    label: '详情面板与输入焦点保护 E2E',
    coverage: 'R-06.1~06.4',
    files: ['tests/e2e/e2e-panel-focus.ts'],
  },
  {
    id: 'e2e-a11y-search',
    kind: 'e2e',
    label: '键盘可达性与跨页搜索 E2E',
    coverage: 'R-05.5, R-07.4',
    files: ['tests/e2e/e2e-a11y-search.ts'],
  },
  {
    id: 'e2e-media-links',
    kind: 'e2e',
    label: '多选、跨节点链接与媒体资产 E2E',
    coverage: 'R-08.1~08.4',
    files: ['tests/e2e/e2e-media-links.ts'],
  },
  {
    id: 'e2e-io',
    kind: 'e2e',
    label: '文件句柄与项目读写 E2E',
    coverage: 'R-09.2',
    files: ['tests/e2e/e2e-io.ts'],
  },
  {
    id: 'e2e-drafts-merge',
    kind: 'e2e',
    label: '草稿恢复与三方合并对话框 E2E',
    coverage: 'R-10.1~10.5',
    files: ['tests/e2e/e2e-drafts-merge.ts'],
  },
  {
    id: 'e2e-markdown',
    kind: 'e2e',
    label: 'Markdown 文件夹导出导入 E2E',
    coverage: 'R-11.1~11.4',
    files: ['tests/e2e/e2e-markdown.ts'],
  },
  {
    id: 'e2e-print-png',
    kind: 'e2e',
    label: '打印 PDF 与整图 PNG 导出 E2E',
    coverage: 'R-12.1~12.2',
    files: ['tests/e2e/e2e-print-png.ts'],
  },
  {
    id: 'e2e-settings-help',
    kind: 'e2e',
    label: '设置、自定义快捷键与帮助弹窗 E2E',
    coverage: 'R-13.1~13.4',
    files: ['tests/e2e/e2e-settings-help.ts'],
  },
  {
    id: 'stress',
    kind: 'stress',
    label: '压力测试与性能边界（低频）',
    coverage: '1500 步随机操作 / 3000 层深树 / 2000 节点 <16ms 局部重绘',
    files: ['tests/e2e/stress.ts'],
  },
];

const argv = process.argv.slice(2);
const hasFlag = (name: string): boolean => argv.includes(`--${name}`);
const valueOf = (name: string): string | undefined => {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return undefined;
  const eq = hit.indexOf('=');
  return eq < 0 ? '' : hit.slice(eq + 1);
};

const onlyArg = valueOf('only');
const sectionArg = valueOf('section');
const logArg = valueOf('log');

const only =
  onlyArg === undefined
    ? null
    : onlyArg
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

const sections =
  sectionArg === undefined
    ? null
    : sectionArg
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

function missingFiles(suite: SuiteDefinition): string[] {
  return suite.files.filter((rel) => !fs.existsSync(path.join(NEXT_ROOT, rel)));
}

let selected: SuiteDefinition[];
if (only) {
  if (only.length === 0) {
    console.error('--only 不能为空；可选套件：' + SUITES.map((s) => s.id).join(', '));
    process.exit(2);
  }
  const unknown = only.filter((id) => !SUITES.some((s) => s.id === id));
  if (unknown.length > 0) {
    console.error(
      `未知套件：${unknown.join(', ')}\n可选：${SUITES.map((s) => s.id).join(', ')}`,
    );
    process.exit(2);
  }
  selected = SUITES.filter((s) => only.includes(s.id));
} else if (hasFlag('stress')) {
  selected = SUITES.slice();
} else {
  selected = SUITES.filter((s) => s.kind !== 'stress');
}

if (sections && sections.length > 0) {
  if (!only) {
    console.error('--section 需要配合 --only=<套件> 使用（各套件的节名不同）。');
    process.exit(2);
  }
  const unitSelected = selected.filter((s) => s.kind === 'unit');
  if (unitSelected.length > 0) {
    console.error(
      `单元套件不支持 --section：${unitSelected.map((s) => s.id).join(', ')}`,
    );
    process.exit(2);
  }
}

if (hasFlag('list')) {
  for (const s of selected) {
    const missing = missingFiles(s);
    const statusTag = missing.length > 0 ? ' (待实现)' : '';
    const kindTag = s.kind === 'stress' ? '[stress]' : s.kind === 'unit' ? '[unit]  ' : '[e2e]   ';
    console.log(`${s.id.padEnd(20)} ${kindTag} ${s.label}${statusTag}  [${s.coverage}]`);
  }
  process.exit(0);
}

let logText = '';
function appendLog(text: string): void {
  logText += text;
}
function say(line: string): void {
  console.log(line);
  appendLog(`${line}\n`);
}

function runProcess(args: readonly string[]): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...args], {
      cwd: NEXT_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      output += text;
      process.stdout.write(text);
    });
    child.stderr.on('data', (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      output += text;
      process.stderr.write(text);
    });
    child.on('error', (err) => {
      const msg = `\n进程启动失败：${err.message}\n`;
      output += msg;
      process.stderr.write(msg);
      resolve({ code: 1, output });
    });
    child.on('close', (code) => {
      resolve({ code: code ?? 1, output });
    });
  });
}

async function ensureDistBuilt(): Promise<boolean> {
  if (fs.existsSync(DIST_APP_JS)) return true;
  say('检测到 dist/app.js 不存在，正在执行 node build.mjs...');
  const res = await runProcess(['build.mjs']);
  appendLog(res.output);
  if (res.code !== 0 || !fs.existsSync(DIST_APP_JS)) {
    say(`自动构建失败（退出码 ${res.code}），中止 E2E 测试。`);
    return false;
  }
  say('');
  return true;
}

async function runSuite(suite: SuiteDefinition): Promise<SuiteResult> {
  const missing = missingFiles(suite);
  if (missing.length > 0) {
    const reason = `待实现：缺少 ${missing.join(', ')}`;
    say(`跳过  ${suite.id}（${reason}）`);
    return { suite, status: 'skip', code: 0, ms: 0, reason };
  }

  const started = Date.now();
  const cmdArgs =
    suite.kind === 'unit'
      ? ['--test', ...suite.files]
      : [
          ...suite.files,
          ...(sections && sections.length > 0 ? [`--section=${sections.join(',')}`] : []),
        ];

  const res = await runProcess(cmdArgs);
  const ms = Date.now() - started;
  appendLog(
    `----- ${suite.id} 输出（退出码 ${res.code}，${(ms / 1000).toFixed(2)}s）-----\n`,
  );
  appendLog(res.output);

  return {
    suite,
    status: res.code === 0 ? 'pass' : 'fail',
    code: res.code,
    ms,
  };
}

async function main(): Promise<void> {
  const startedAll = Date.now();
  const sectionNote = sections && sections.length > 0 ? `（节：${sections.join(',')}）` : '';
  say(`将处理 ${selected.length} 个测试套件${sectionNote}：`);
  for (const s of selected) {
    const missing = missingFiles(s);
    const mark = missing.length > 0 ? ' [待实现-将跳过]' : '';
    say(`  - ${s.id.padEnd(18)} ${s.label}${mark}`);
  }
  say('');

  // 若有任意已实现的浏览器套件需要运行且 dist/app.js 缺失，先触发 build.mjs
  const needsBrowserBuild = selected.some(
    (s) => s.kind !== 'unit' && missingFiles(s).length === 0,
  );
  if (needsBrowserBuild) {
    const ok = await ensureDistBuilt();
    if (!ok) {
      process.exitCode = 1;
      return;
    }
  }

  const results: SuiteResult[] = [];
  for (const suite of selected) {
    if (selected.length > 1) {
      say(`===== ${suite.id} =====`);
    }
    const result = await runSuite(suite);
    results.push(result);
  }

  const totalMs = Date.now() - startedAll;
  say('\n================ 汇总 ================');

  let passedCount = 0;
  let failedCount = 0;
  let skippedCount = 0;

  for (const r of results) {
    if (r.status === 'pass') passedCount++;
    else if (r.status === 'fail') failedCount++;
    else skippedCount++;

    const tag = r.status === 'pass' ? '通过  ' : r.status === 'fail' ? '失败  ' : '跳过  ';
    const timeCol = r.status === 'skip' ? '   -- ' : `${(r.ms / 1000).toFixed(2).padStart(5)}s`;
    const suffix = r.reason ? `（${r.reason}）` : '';
    say(`${tag}${r.suite.id.padEnd(20)} ${timeCol}  ${r.suite.label}${suffix}`);
  }

  say('--------------------------------------');
  say(
    `共 ${results.length} 个套件：${passedCount} 通过，${failedCount} 失败，${skippedCount} 跳过，总耗时 ${(totalMs / 1000).toFixed(2)}s`,
  );

  if (logArg !== undefined) {
    fs.mkdirSync(LOGS_DIR, { recursive: true });
    const prefix = (logArg || 'run-all').replace(/[^\w.-]+/g, '_');
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').replace(/\..+$/, '');
    const logFile = path.join(LOGS_DIR, `${prefix}-${stamp}.log`);
    fs.writeFileSync(logFile, logText, 'utf8');
    console.log(`日志已写入 ${path.relative(NEXT_ROOT, logFile)}`);
  }

  process.exitCode = failedCount > 0 ? 1 : 0;
}

await main();
