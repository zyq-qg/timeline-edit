/* 第 4 阶段 E2E：应用工作空间、自定义快捷键、全局字体库与排版、全屏帮助页。
 *   node tests/e2e/e2e-settings-help.ts
 *   node tests/e2e/e2e-settings-help.ts --section=workspace,shortcuts,fonts,help */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch, sleep, type CdpPage } from '../harness/cdp.ts';
import {
  DIST_INDEX_URL,
  NEXT_ROOT,
  attachBrowser,
  createSuite,
  decodePng,
  type BrowserHelper,
} from '../harness/helpers.ts';

const suite = createSuite('e2e-settings-help');

function findTestTtfFont(): { fileName: string; bytesB64: string } {
  const repoRoot = path.resolve(NEXT_ROOT, '..');
  const candidates: string[] = [
    'C:\\Windows\\Fonts\\verdana.ttf',
    'C:\\Windows\\Fonts\\consola.ttf',
    'C:\\Windows\\Fonts\\arial.ttf',
    'C:\\Windows\\Fonts\\times.ttf',
  ];
  const repoFontsDir = path.join(repoRoot, 'fonts');
  if (fs.existsSync(repoFontsDir)) {
    for (const entry of fs.readdirSync(repoFontsDir)) {
      if (entry.toLowerCase().endsWith('.ttf')) {
        candidates.push(path.join(repoFontsDir, entry));
      }
    }
  }
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const buf = fs.readFileSync(p);
      return {
        fileName: path.basename(p),
        bytesB64: buf.toString('base64'),
      };
    }
  }
  throw new Error('找不到可用的真实 .ttf 测试字体（请确认 Windows Fonts 或仓库 fonts/ 目录）');
}

async function waitForAppReady(page: CdpPage, helper: BrowserHelper): Promise<void> {
  await helper.waitFor(
    '!!(window.TL && TL.readyPromise && TL.workspace && TL.fonts && TL.settingsModal && TL.helpModal)',
    'TL 初始化',
  );
  await page.evaluate('await TL.readyPromise; return true;');
}

/**
 * 在浏览器页面内注入内存模拟 FileSystemDirectoryHandle 工厂，完全兼容 file:// 与 HTTP。
 */
async function installMockFsFactory(page: CdpPage): Promise<void> {
  await page.evaluate(`
    if (!window.__createMockRootDir) {
      window.__createMockRootDir = function (name, opts) {
        const o = opts || {};
        const encoder = new TextEncoder();
        const decoder = new TextDecoder();

        function makeDir(dirName, rootPerm) {
          const files = new Map();
          const dirs = new Map();
          const perm = rootPerm || {
            read: 'granted',
            readwrite: 'granted',
            requestRead: 'granted',
            requestReadwrite: 'granted',
          };

          function makeFileHandle(fileName) {
            return {
              kind: 'file',
              name: fileName,
              async getFile() {
                if (perm.read === 'denied') {
                  throw new DOMException('Permission denied', 'NotAllowedError');
                }
                const data = files.get(fileName) || new Uint8Array(0);
                return new File([new Uint8Array(data)], fileName);
              },
              async createWritable() {
                if (perm.readwrite === 'denied') {
                  throw new DOMException('Permission denied', 'NotAllowedError');
                }
                const chunks = [];
                return {
                  async write(chunk) {
                    if (perm.readwrite === 'denied') {
                      throw new DOMException('Permission denied', 'NotAllowedError');
                    }
                    let raw = chunk;
                    if (raw && typeof raw === 'object' && 'type' in raw && 'data' in raw) {
                      raw = raw.data;
                    }
                    if (typeof raw === 'string') {
                      chunks.push(encoder.encode(raw));
                    } else if (raw instanceof Uint8Array) {
                      chunks.push(new Uint8Array(raw));
                    } else if (raw instanceof ArrayBuffer) {
                      chunks.push(new Uint8Array(raw));
                    } else if (ArrayBuffer.isView(raw)) {
                      chunks.push(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
                    } else if (raw && typeof raw.arrayBuffer === 'function') {
                      chunks.push(new Uint8Array(await raw.arrayBuffer()));
                    }
                  },
                  async close() {
                    let total = 0;
                    for (const c of chunks) total += c.length;
                    const merged = new Uint8Array(total);
                    let offset = 0;
                    for (const c of chunks) {
                      merged.set(c, offset);
                      offset += c.length;
                    }
                    files.set(fileName, merged);
                  },
                  async abort() {},
                };
              },
            };
          }

          return {
            kind: 'directory',
            name: dirName,
            __perm: perm,
            __files: files,
            __dirs: dirs,
            async queryPermission(desc) {
              const mode = desc && desc.mode === 'readwrite' ? 'readwrite' : 'read';
              return perm[mode];
            },
            async requestPermission(desc) {
              const mode = desc && desc.mode === 'readwrite' ? 'readwrite' : 'read';
              const next = mode === 'readwrite' ? perm.requestReadwrite : perm.requestRead;
              if (next === 'granted') {
                perm[mode] = 'granted';
              } else {
                perm[mode] = 'denied';
              }
              return perm[mode];
            },
            async getFileHandle(fileName, options) {
              if (files.has(fileName)) return makeFileHandle(fileName);
              if (options && options.create) {
                if (perm.readwrite === 'denied') {
                  throw new DOMException('Permission denied', 'NotAllowedError');
                }
                files.set(fileName, new Uint8Array(0));
                return makeFileHandle(fileName);
              }
              throw new DOMException('File not found: ' + fileName, 'NotFoundError');
            },
            async getDirectoryHandle(subName, options) {
              if (dirs.has(subName)) return dirs.get(subName);
              if (options && options.create) {
                if (perm.readwrite === 'denied') {
                  throw new DOMException('Permission denied', 'NotAllowedError');
                }
                const sub = makeDir(subName, perm);
                dirs.set(subName, sub);
                return sub;
              }
              throw new DOMException('Directory not found: ' + subName, 'NotFoundError');
            },
            async removeEntry(entryName) {
              if (files.has(entryName)) {
                files.delete(entryName);
                return;
              }
              if (dirs.has(entryName)) {
                dirs.delete(entryName);
                return;
              }
              throw new DOMException('Entry not found: ' + entryName, 'NotFoundError');
            },
            __readText(fileName) {
              const bytes = files.get(fileName);
              return bytes ? decoder.decode(bytes) : null;
            },
            __writeText(fileName, text) {
              files.set(fileName, encoder.encode(text));
            },
          };
        }

        const root = makeDir(name || 'mock-app-root');
        if (o.withIndex !== false) {
          root.__writeText('index.html', '<!doctype html><html></html>');
        }
        if (typeof o.settingsText === 'string') {
          root.__writeText('settings.json', o.settingsText);
        }
        if (o.withFontsDir) {
          root.__dirs.set('fonts', makeDir('fonts', root.__perm));
        }
        return root;
      };
    }
    return true;
  `);
}

const browser = await launch({});
const pages: CdpPage[] = [];

async function openCleanPage(): Promise<{ page: CdpPage; helper: BrowserHelper }> {
  const prev = pages[pages.length - 1];
  if (prev) {
    await prev.evaluate(`
      if (window.TL) {
        await TL.drafts?.abandonCurrent?.();
        await TL.draftDb?.clearAll?.();
      }
      return true;
    `).catch(() => {});
  }
  const page = await browser.newPage(DIST_INDEX_URL);
  pages.push(page);
  const helper = attachBrowser(browser, page);
  await waitForAppReady(page, helper);
  await installMockFsFactory(page);
  return { page, helper };
}

try {
  /* ================================================================= */
  /* 1. workspace：校验目录、无权限保护、损坏 settings.json 不覆盖       */
  /* ================================================================= */
  await suite.section('workspace', async () => {
    const { page, helper } = await openCleanPage();

    await suite.check('拒绝不含 index.html 的目录；未绑定或拒绝 readwrite 时修改不落盘并弹 Toast', async () => {
      // 1) 未绑定时修改设置 -> 返回 false + Toast 提示未保存
      const unboundSave = await page.evaluate<{
        status: string;
        saved: boolean;
        toast: string;
        helpBinding: string | null;
      }>(`
        const saved = await TL.workspace.saveSettings((draft) => {
          draft.shortcuts['help.open'] = 'Ctrl+Shift+H';
        });
        return {
          status: TL.workspace.status,
          saved,
          toast: document.getElementById('toast')?.textContent ?? '',
          helpBinding: TL.workspace.getSettings().shortcuts['help.open'],
        };
      `);
      assert.strictEqual(unboundSave.status, 'unbound');
      assert.strictEqual(unboundSave.saved, false);
      assert.match(unboundSave.toast, /未授权访问应用根目录.*未保存/);
      assert.strictEqual(unboundSave.helpBinding, 'Ctrl+H', '未绑定时内存设置不应被修改');

      // 2) 选择不含 index.html 的目录 -> 抛出 NOT_APP_ROOT 并弹 Toast
      const invalidRoot = await page.evaluate<{
        errCode: string;
        errMsg: string;
        status: string;
        toast: string;
      }>(`
        const badDir = window.__createMockRootDir('bad-dir', { withIndex: false });
        window.showDirectoryPicker = async () => badDir;
        let errCode = '';
        let errMsg = '';
        try {
          await TL.workspace.bindRoot();
        } catch (err) {
          errCode = err && err.code ? String(err.code) : '';
          errMsg = err && err.message ? String(err.message) : String(err);
        }
        return {
          errCode,
          errMsg,
          status: TL.workspace.status,
          toast: document.getElementById('toast')?.textContent ?? '',
        };
      `);
      assert.strictEqual(invalidRoot.errCode, 'NOT_APP_ROOT');
      assert.match(invalidRoot.errMsg, /未找到 index\.html/);
      assert.match(invalidRoot.toast, /未找到 index\.html/);
      assert.strictEqual(invalidRoot.status, 'unbound', '非法目录不得进入 ready 状态');

      // 3) 绑定有效目录后撤回/拒绝 readwrite 权限 -> 修改设置返回 false、弹 Toast、不落盘
      const deniedWrite = await page.evaluate<{
        saved: boolean;
        status: string;
        toast: string;
        bannerHidden: boolean;
        bannerStatus: string;
        diskHelp: string | null;
      }>(`
        const dir = window.__createMockRootDir('valid-root', {
          withIndex: true,
          withFontsDir: true,
          settingsText: JSON.stringify(
            {
              schemaVersion: 1,
              onboarding: { helpSeen: true },
              shortcuts: { 'help.open': 'Ctrl+H' },
            },
            null,
            2,
          ),
        });
        window.showDirectoryPicker = async () => dir;
        await TL.workspace.bindRoot();
        const beforeText = dir.__readText('settings.json');

        // 模拟权限变更为拒绝 readwrite
        dir.__perm.readwrite = 'denied';
        dir.__perm.requestReadwrite = 'denied';

        const saved = await TL.workspace.saveSettings((draft) => {
          draft.shortcuts['help.open'] = 'Ctrl+Alt+H';
        });
        const afterText = dir.__readText('settings.json');
        const banner = document.getElementById('workspace-banner');
        return {
          saved,
          status: TL.workspace.status,
          toast: document.getElementById('toast')?.textContent ?? '',
          bannerHidden: Boolean(banner?.hidden),
          bannerStatus: banner?.dataset?.status ?? '',
          diskHelp: beforeText === afterText ? JSON.parse(afterText).shortcuts['help.open'] : 'CHANGED',
        };
      `);
      assert.strictEqual(deniedWrite.saved, false);
      assert.strictEqual(deniedWrite.status, 'denied');
      assert.match(deniedWrite.toast, /未授权访问应用根目录.*未保存/);
      assert.strictEqual(deniedWrite.bannerHidden, false);
      assert.strictEqual(deniedWrite.bannerStatus, 'denied');
      assert.strictEqual(deniedWrite.diskHelp, 'Ctrl+H', '拒绝写入时绝不能覆盖磁盘 settings.json');
      void helper;
    });

    await suite.check('settings.json 写入损坏 JSON 时进入 error 状态、回退默认配置且原文件绝不被覆盖', async () => {
      const corruptRaw = '{ "broken": [1, 2, ';
      const res = await page.evaluate<{
        errCode: string;
        status: string;
        invalidFlag: boolean;
        toast: string;
        bannerHidden: boolean;
        bannerStatus: string;
        defaultHelp: string | null;
        defaultUiSize: number;
        saveBlocked: boolean;
        saveToast: string;
        diskTextAfter: string | null;
      }>(`
        const corruptDir = window.__createMockRootDir('corrupt-root', {
          withIndex: true,
          withFontsDir: true,
          settingsText: ${JSON.stringify(corruptRaw)},
        });
        window.showDirectoryPicker = async () => corruptDir;
        let errCode = '';
        try {
          await TL.workspace.bindRoot();
        } catch (err) {
          errCode = err && err.code ? String(err.code) : '';
        }
        const status = TL.workspace.status;
        const invalidFlag = TL.workspace.invalidSettingsFile;
        const toast = document.getElementById('toast')?.textContent ?? '';
        const banner = document.getElementById('workspace-banner');
        const settings = TL.workspace.getSettings();

        // 尝试保存设置：必须被拦截，绝不能覆盖损坏的原文件
        const saveBlocked = await TL.workspace.saveSettings((d) => {
          d.shortcuts['zoom.reset'] = 'Ctrl+Alt+9';
        });
        const saveToast = document.getElementById('toast')?.textContent ?? '';

        return {
          errCode,
          status,
          invalidFlag,
          toast,
          bannerHidden: Boolean(banner?.hidden),
          bannerStatus: banner?.dataset?.status ?? '',
          defaultHelp: settings.shortcuts['help.open'],
          defaultUiSize: settings.typography.roles.ui.size,
          saveBlocked,
          saveToast,
          diskTextAfter: corruptDir.__readText('settings.json'),
        };
      `);

      assert.strictEqual(res.errCode, 'INVALID_SETTINGS');
      assert.strictEqual(res.status, 'error');
      assert.strictEqual(res.invalidFlag, true);
      assert.match(res.toast, /不是有效的 JSON|已保留原文件未覆盖/);
      assert.strictEqual(res.bannerHidden, false);
      assert.strictEqual(res.bannerStatus, 'error');
      assert.strictEqual(res.defaultHelp, 'Ctrl+H', '损坏时应回退默认配置继续运行');
      assert.strictEqual(res.defaultUiSize, 14);
      assert.strictEqual(res.saveBlocked, false, 'settings.json 损坏期间必须阻止写回覆盖');
      assert.match(res.saveToast, /已保留原文件未覆盖/);
      assert.strictEqual(res.diskTextAfter, corruptRaw, '损坏的 settings.json 原文件内容必须逐字保留');
    });

    assert.deepStrictEqual(page.errors, [], 'workspace 节不应产生页面错误');
  });

  /* ================================================================= */
  /* 2. shortcuts：27 项动作、录制/生效/同步、校验、冲突替换、清除/默认 */
  /* ================================================================= */
  await suite.section('shortcuts', async () => {
    const { page, helper } = await openCleanPage();

    await suite.check('设置页列出 27 项动作（17 全局 + 10 画布），改绑 Ctrl+Shift+H 写盘并实时同步顶栏与帮助页', async () => {
      await page.evaluate(`
        const dir = window.__createMockRootDir('shortcuts-root', {
          withIndex: true,
          withFontsDir: true,
          settingsText: JSON.stringify(
            {
              schemaVersion: 1,
              onboarding: { helpSeen: true },
              shortcuts: { 'help.open': 'Ctrl+H' },
            },
            null,
            2,
          ),
        });
        window.__scDir = dir;
        window.showDirectoryPicker = async () => dir;
        await TL.workspace.bindRoot();
        return true;
      `);

      await helper.click('#btn-settings');
      await helper.waitFor('!!document.querySelector(".dialog-settings")', '打开设置弹窗');

      const counts = await page.evaluate<{
        globalCount: number;
        canvasCount: number;
        totalCount: number;
      }>(`
        const box = document.querySelector('.dialog-settings');
        return {
          globalCount: box.querySelectorAll('[data-group="global"] .shortcut-row').length,
          canvasCount: box.querySelectorAll('[data-group="canvas"] .shortcut-row').length,
          totalCount: box.querySelectorAll('.shortcut-row').length,
        };
      `);
      assert.strictEqual(counts.globalCount, 17, '全局命令应为 17 项');
      assert.strictEqual(counts.canvasCount, 10, '画布命令应为 10 项');
      assert.strictEqual(counts.totalCount, 27, '总共应为 27 项');

      // 录制 help.open 为 Ctrl+Shift+H
      await helper.click('.shortcut-row[data-action="help.open"] [data-shortcut-key]');
      await helper.waitFor(
        '!!document.querySelector(".shortcut-row[data-action=\\"help.open\\"] .shortcut-key.is-capturing")',
        '进入录制状态',
      );
      await helper.press('H', { ctrlKey: true, shiftKey: true });
      await helper.waitFor(
        'TL.workspace.getSettings().shortcuts["help.open"] === "Ctrl+Shift+H"',
        'help.open 新快捷键写入设置',
      );

      const afterSave = await page.evaluate<{
        diskValue: string | null;
        btnText: string;
        topTitle: string;
      }>(`
        const parsed = JSON.parse(window.__scDir.__readText('settings.json'));
        return {
          diskValue: parsed.shortcuts['help.open'],
          btnText: document.querySelector('.shortcut-row[data-action="help.open"] [data-shortcut-key]')?.textContent ?? '',
          topTitle: document.getElementById('btn-help')?.title ?? '',
        };
      `);
      assert.strictEqual(afterSave.diskValue, 'Ctrl+Shift+H');
      assert.strictEqual(afterSave.btnText, 'Ctrl+Shift+H');
      assert.match(afterSave.topTitle, /Ctrl\+Shift\+H/);

      // 关闭设置，验证旧 Ctrl+H 失效、新 Ctrl+Shift+H 真实生效且帮助页速查表同步更新
      await helper.click('.dialog-settings .dialog-actions .btn-primary');
      await helper.waitFor('!document.querySelector(".dialog-settings")', '关闭设置弹窗');

      await helper.press('h', { ctrlKey: true });
      await sleep(80);
      assert.strictEqual(
        await page.evaluate<boolean>('return !!document.querySelector(".help-overlay");'),
        false,
        '改绑后旧快捷键 Ctrl+H 不应再打开帮助',
      );

      await helper.press('H', { ctrlKey: true, shiftKey: true });
      await helper.waitFor('!!document.querySelector(".help-overlay")', '新快捷键 Ctrl+Shift+H 打开帮助');

      await helper.click('.help-nav-btn[data-tab="shortcuts"]');
      await helper.waitFor('!!document.querySelector("[data-shortcut-row=\\"help.open\\"]")', '帮助页速查表');
      const helpSynced = await page.evaluate<{ rowKey: string; hint: string }>(`
        return {
          rowKey: document.querySelector('[data-shortcut-row="help.open"] kbd')?.textContent ?? '',
          hint: document.querySelector('.help-shortcut-hint')?.textContent ?? '',
        };
      `);
      assert.strictEqual(helpSynced.rowKey, 'Ctrl+Shift+H');
      assert.match(helpSynced.hint, /Ctrl\+Shift\+H/);

      await helper.click('.help-close');
      await helper.waitFor('!document.querySelector(".help-overlay")', '关闭帮助页');
    });

    await suite.check('校验拒绝保留键 Ctrl+W 与全局单键；冲突点替换置 null（未绑定）；单项清除/恢复与全部恢复默认', async () => {
      await helper.click('#btn-settings');
      await helper.waitFor('!!document.querySelector(".dialog-settings")', '重新打开设置弹窗');

      // 1) 全局命令拒绝浏览器保留键 Ctrl+W
      await helper.click('.shortcut-row[data-action="project.open"] [data-shortcut-key]');
      await helper.press('w', { ctrlKey: true });
      await sleep(60);
      const reservedRes = await page.evaluate<{
        binding: string | null;
        status: string;
      }>(`
        return {
          binding: TL.workspace.getSettings().shortcuts['project.open'],
          status: document.querySelector('.shortcut-status')?.textContent ?? '',
        };
      `);
      assert.strictEqual(reservedRes.binding, 'Ctrl+O');
      assert.match(reservedRes.status, /保留的快捷键/);

      // 2) 全局命令拒绝单键 F2
      await helper.click('.shortcut-row[data-action="project.open"] [data-shortcut-key]');
      await helper.press('F2');
      await sleep(60);
      const singleKeyRes = await page.evaluate<{
        binding: string | null;
        status: string;
      }>(`
        return {
          binding: TL.workspace.getSettings().shortcuts['project.open'],
          status: document.querySelector('.shortcut-status')?.textContent ?? '',
        };
      `);
      assert.strictEqual(singleKeyRes.binding, 'Ctrl+O');
      assert.match(singleKeyRes.status, /必须包含 Ctrl 或 Alt/);

      // 3) 录制 edit.undo 为 Ctrl+Shift+H（与 help.open 冲突）-> 弹窗点「替换」-> help.open 变为 null（未绑定）
      await helper.click('.shortcut-row[data-action="edit.undo"] [data-shortcut-key]');
      await helper.press('H', { ctrlKey: true, shiftKey: true });
      await helper.waitFor('document.querySelectorAll(".overlay").length >= 2', '冲突确认框');

      const conflictText = await page.evaluate<string>(
        'return document.querySelector(".overlay:last-child .dialog-text")?.textContent ?? "";',
      );
      assert.match(conflictText, /打开帮助/);
      assert.match(conflictText, /未绑定/);

      await helper.click('.overlay:last-child .btn-primary');
      await helper.waitFor(
        'TL.workspace.getSettings().shortcuts["edit.undo"] === "Ctrl+Shift+H"',
        '冲突替换生效',
      );

      const replaced = await page.evaluate<{
        diskUndo: string | null;
        diskHelp: string | null;
        helpBtnText: string;
        helpIsUnbound: boolean;
      }>(`
        const parsed = JSON.parse(window.__scDir.__readText('settings.json'));
        const helpBtn = document.querySelector('.shortcut-row[data-action="help.open"] [data-shortcut-key]');
        return {
          diskUndo: parsed.shortcuts['edit.undo'],
          diskHelp: parsed.shortcuts['help.open'],
          helpBtnText: helpBtn?.textContent ?? '',
          helpIsUnbound: Boolean(helpBtn?.classList.contains('is-unbound')),
        };
      `);
      assert.strictEqual(replaced.diskUndo, 'Ctrl+Shift+H');
      assert.strictEqual(replaced.diskHelp, null);
      assert.strictEqual(replaced.helpBtnText, '未绑定');
      assert.strictEqual(replaced.helpIsUnbound, true);

      // 4) 单项清除与单项恢复默认
      await helper.click('.shortcut-row[data-action="edit.undo"] [data-shortcut-clear]');
      await helper.waitFor('TL.workspace.getSettings().shortcuts["edit.undo"] === null', '单项清除');
      assert.strictEqual(
        await page.evaluate<string>(
          'return document.querySelector(\'.shortcut-row[data-action="edit.undo"] [data-shortcut-key]\')?.textContent ?? "";',
        ),
        '未绑定',
      );

      await helper.click('.shortcut-row[data-action="edit.undo"] [data-shortcut-reset]');
      await helper.waitFor('TL.workspace.getSettings().shortcuts["edit.undo"] === "Ctrl+Z"', '单项恢复默认');

      // 5) 全部恢复默认
      await helper.click('[data-action="shortcuts-reset-all"]');
      await helper.waitFor('document.querySelectorAll(".overlay").length >= 2', '全部恢复默认确认框');
      await helper.click('.overlay:last-child .btn-primary');
      await helper.waitFor(
        'TL.workspace.getSettings().shortcuts["help.open"] === "Ctrl+H" && TL.workspace.getSettings().shortcuts["edit.undo"] === "Ctrl+Z"',
        '全部恢复默认完成',
      );

      const resetAll = await page.evaluate<{
        allMatch: boolean;
        topTitle: string;
      }>(`
        const parsed = JSON.parse(window.__scDir.__readText('settings.json'));
        const defaults = TL.core.defaultShortcutBindings();
        const allMatch = Object.keys(defaults).every((k) => parsed.shortcuts[k] === defaults[k]);
        return {
          allMatch,
          topTitle: document.getElementById('btn-help')?.title ?? '',
        };
      `);
      assert.strictEqual(resetAll.allMatch, true);
      assert.match(resetAll.topTitle, /Ctrl\+H/);

      await helper.click('.dialog-settings .dialog-actions .btn-primary');
      await helper.waitFor('!document.querySelector(".dialog-settings")', '关闭设置弹窗');
    });

    assert.deepStrictEqual(page.errors, [], 'shortcuts 节不应产生页面错误');
  });

  /* ================================================================= */
  /* 3. fonts：上传真实 .ttf、去重/坏字体拦截、四角色排版、PNG、重命名/删除 */
  /* ================================================================= */
  await suite.section('fonts', async () => {
    const ttf = findTestTtfFont();
    const { page, helper } = await openCleanPage();

    await suite.check('上传真实 .ttf 写入 fonts/ 与清单；重复 SHA-256 去重拦截，损坏 .ttf 拒绝不入库', async () => {
      await page.evaluate(`
        const dir = window.__createMockRootDir('fonts-root', {
          withIndex: true,
          withFontsDir: true,
          settingsText: JSON.stringify(
            {
              schemaVersion: 1,
              onboarding: { helpSeen: true },
              shortcuts: { 'help.open': 'Ctrl+H' },
            },
            null,
            2,
          ),
        });
        window.__fontDir = dir;
        window.showDirectoryPicker = async () => dir;
        await TL.workspace.bindRoot();
        return true;
      `);

      await helper.click('#btn-settings');
      await helper.waitFor('!!document.querySelector(".dialog-settings")', '打开设置弹窗');
      await helper.click('.settings-tab-btn[data-tab="fonts"]');
      await helper.waitFor('!!document.querySelector(".font-tab")', '切换到字体分页');

      // 1) 通过文件输入控件上传真实 .ttf
      await page.evaluate(`
        const bin = atob(${JSON.stringify(ttf.bytesB64)});
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        window.__testTtfBytes = bytes;

        const file = new File([bytes], ${JSON.stringify(ttf.fileName)}, { type: 'font/ttf' });
        const dt = new DataTransfer();
        dt.items.add(file);
        const input = document.querySelector('.font-upload-input');
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      `);
      await helper.waitFor(
        'TL.workspace.getSettings().fonts.length === 1 && document.querySelectorAll(".font-item").length === 1',
        '真实字体上传并加载完成',
        8000,
      );

      const uploaded = await page.evaluate<{
        id: string;
        file: string;
        format: string;
        size: number;
        expectedSize: number;
        hash: string;
        hasCryptoSubtle: boolean;
        diskBytesLen: number;
        state: string;
        manifestCount: number;
      }>(`
        const entry = TL.workspace.getSettings().fonts[0];
        const parsed = JSON.parse(window.__fontDir.__readText('settings.json'));
        const fontsDir = window.__fontDir.__dirs.get('fonts');
        const diskBytes = fontsDir?.__files.get(entry.file);
        return {
          id: entry.id,
          file: entry.file,
          format: entry.format,
          size: entry.size,
          expectedSize: window.__testTtfBytes.length,
          hash: entry.hash,
          hasCryptoSubtle: Boolean(typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function'),
          diskBytesLen: diskBytes ? diskBytes.length : -1,
          state: TL.fonts.getStatus(entry.id).state,
          manifestCount: parsed.fonts.length,
        };
      `);
      assert.strictEqual(uploaded.format, 'ttf');
      assert.strictEqual(uploaded.size, uploaded.expectedSize);
      assert.strictEqual(uploaded.diskBytesLen, uploaded.expectedSize, 'fonts/ 中文件字节长度必须一致');
      assert.strictEqual(uploaded.manifestCount, 1);
      assert.strictEqual(uploaded.state, 'loaded');
      if (uploaded.hasCryptoSubtle) {
        assert.match(uploaded.hash, /^[0-9a-f]{64}$/, '必须记录 64 位 SHA-256 哈希');
      } else {
        assert.ok(uploaded.hash.length > 0, '必须记录内容哈希');
      }

      // 2) 同内容去重拦截 + 伪造损坏字节 .ttf 拒绝
      const rejected = await page.evaluate<{
        addedCount: number;
        skippedCount: number;
        skippedReason: string;
        errorsCount: number;
        errorsReason: string;
        manifestCount: number;
        fontsDirFilesCount: number;
      }>(`
        const dup = new File([window.__testTtfBytes], 'duplicate-copy.ttf', { type: 'font/ttf' });
        const broken = new File([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])], 'broken.ttf', { type: 'font/ttf' });
        const res = await TL.fonts.uploadFiles([dup, broken]);
        const parsed = JSON.parse(window.__fontDir.__readText('settings.json'));
        const fontsDir = window.__fontDir.__dirs.get('fonts');
        return {
          addedCount: res.added.length,
          skippedCount: res.skipped.length,
          skippedReason: res.skipped[0]?.reason ?? '',
          errorsCount: res.errors.length,
          errorsReason: res.errors[0]?.reason ?? '',
          manifestCount: parsed.fonts.length,
          fontsDirFilesCount: fontsDir ? fontsDir.__files.size : -1,
        };
      `);
      assert.strictEqual(rejected.addedCount, 0);
      assert.strictEqual(rejected.skippedCount, 1);
      assert.match(rejected.skippedReason, /内容相同/);
      assert.strictEqual(rejected.errorsCount, 1);
      assert.match(rejected.errorsReason, /不是有效|无法解析/);
      assert.strictEqual(rejected.manifestCount, 1, '重复/损坏文件不得写入清单');
      assert.strictEqual(rejected.fontsDirFilesCount, 1, '重复/损坏文件不得写入 fonts/');
    });

    await suite.check('四角色排版（含 8~72 夹紧）实时更新 :root 变量，自定义字体下 Canvas 2D PNG 正常出图', async () => {
      const fontId = await page.evaluate<string>(
        'return TL.workspace.getSettings().fonts[0].id;',
      );

      // 1) 超界字号：UI 控件拦截 + setRole/normalizeAppSettings 8~72 夹紧
      const clampRes = await page.evaluate<{
        uiInvalidStatus: string;
        clampedHigh: number;
        cssHigh: string;
        clampedLow: number;
        cssLow: string;
      }>(`
        const sizeInput = document.querySelector('[data-role-size="title"]');
        sizeInput.value = '200';
        sizeInput.dispatchEvent(new Event('change', { bubbles: true }));
        const uiInvalidStatus = document.querySelector('.font-status')?.textContent ?? '';

        await TL.fonts.setRole('title', { size: 999 });
        const clampedHigh = TL.workspace.getSettings().typography.roles.title.size;
        const cssHigh = document.documentElement.style.getPropertyValue('--title-size');

        await TL.fonts.setRole('title', { size: 2 });
        const clampedLow = TL.workspace.getSettings().typography.roles.title.size;
        const cssLow = document.documentElement.style.getPropertyValue('--title-size');

        return { uiInvalidStatus, clampedHigh, cssHigh, clampedLow, cssLow };
      `);
      assert.match(clampRes.uiInvalidStatus, /8–72/);
      assert.strictEqual(clampRes.clampedHigh, 72);
      assert.strictEqual(clampRes.cssHigh, '72px');
      assert.strictEqual(clampRes.clampedLow, 8);
      assert.strictEqual(clampRes.cssLow, '8px');

      // 2) 通过 UI 控件配置 ui / title / body / time 四个角色
      const roleConfigs: Array<{
        role: 'ui' | 'title' | 'body' | 'time';
        fontId: string;
        size: number;
        weight: number;
        lineHeight: number;
      }> = [
        { role: 'ui', fontId, size: 15, weight: 500, lineHeight: 1.7 },
        { role: 'title', fontId, size: 20, weight: 700, lineHeight: 1.8 },
        { role: 'body', fontId, size: 14, weight: 400, lineHeight: 1.6 },
        { role: 'time', fontId, size: 13, weight: 600, lineHeight: 1.5 },
      ];

      for (const cfg of roleConfigs) {
        await page.evaluate(`
          const setCtrl = (sel, val) => {
            const el = document.querySelector(sel);
            el.value = String(val);
            el.dispatchEvent(new Event('change', { bubbles: true }));
          };
          setCtrl('[data-role-font="${cfg.role}"]', ${JSON.stringify(cfg.fontId)});
          setCtrl('[data-role-size="${cfg.role}"]', ${cfg.size});
          setCtrl('[data-role-weight="${cfg.role}"]', ${cfg.weight});
          setCtrl('[data-role-line="${cfg.role}"]', ${cfg.lineHeight});
          return true;
        `);
        await helper.waitFor(
          `(() => {
            const r = TL.workspace.getSettings().typography.roles.${cfg.role};
            return r.fontId === ${JSON.stringify(cfg.fontId)} && r.size === ${cfg.size} && r.weight === ${cfg.weight} && r.lineHeight === ${cfg.lineHeight};
          })()`,
          `${cfg.role} 排版角色保存`,
        );
      }

      const cssVars = await page.evaluate<{
        uiSize: string;
        titleFont: string;
        titleSize: string;
        titleWeight: string;
        titleLine: string;
        bodySize: string;
        timeSize: string;
        printTitleSize: string;
        printBodySize: string;
        printTimeSize: string;
      }>(`
        const s = document.documentElement.style;
        return {
          uiSize: s.getPropertyValue('--ui-size'),
          titleFont: s.getPropertyValue('--title-font'),
          titleSize: s.getPropertyValue('--title-size'),
          titleWeight: s.getPropertyValue('--title-weight'),
          titleLine: s.getPropertyValue('--title-line'),
          bodySize: s.getPropertyValue('--body-size'),
          timeSize: s.getPropertyValue('--time-size'),
          printTitleSize: s.getPropertyValue('--print-title-size'),
          printBodySize: s.getPropertyValue('--print-body-size'),
          printTimeSize: s.getPropertyValue('--print-time-size'),
        };
      `);
      const familyToken = `TLFont_${fontId.replace(/[^a-zA-Z0-9_]/g, '_')}`;
      assert.strictEqual(cssVars.uiSize, '15px');
      assert.ok(cssVars.titleFont.includes(familyToken), `:root --title-font 应含自定义字体：${cssVars.titleFont}`);
      assert.strictEqual(cssVars.titleSize, '20px');
      assert.strictEqual(cssVars.titleWeight, '700');
      assert.strictEqual(cssVars.titleLine, '1.8');
      assert.strictEqual(cssVars.bodySize, '14px');
      assert.strictEqual(cssVars.timeSize, '13px');
      assert.strictEqual(cssVars.printTitleSize, `${((11.5 * 20) / 14).toFixed(2)}pt`);
      assert.strictEqual(cssVars.printBodySize, `${((11 * 14) / 12.5).toFixed(2)}pt`);
      assert.strictEqual(cssVars.printTimeSize, `${((9.5 * 13) / 12).toFixed(2)}pt`);

      // 3) 自定义字体下方案 A Canvas 2D PNG 正常出图
      const pngOut = await page.evaluate<{
        width: number;
        height: number;
        b64: string;
      }>(`
        const s = TL.store;
        s.reset();
        const ax = s.activePage().axes[0].id;
        const n = s.addNodeToAxis(ax);
        s.setField(n, 'title', 'Custom Font Title 标题');
        s.setField(n, 'time', '2026-12-21');
        s.setField(n, 'body', 'Body text with custom font.');
        const res = await TL.png.exportOutlineToPng({
          store: s,
          assets: TL.assets,
          scope: { mode: 'page', pageId: s.activePage().id },
          getTypography: () => TL.workspace.getSettings().typography.roles,
          getFontFamilyForRole: (r) => TL.fonts.getFontFamilyForRole(r),
          scale: 1,
        });
        let bin = '';
        for (let i = 0; i < res.bytes.length; i += 0x8000) {
          bin += String.fromCharCode(...res.bytes.subarray(i, i + 0x8000));
        }
        return { width: res.width, height: res.height, b64: btoa(bin) };
      `);
      const decoded = decodePng(Buffer.from(pngOut.b64, 'base64'));
      assert.strictEqual(decoded.width, 856);
      assert.ok(decoded.height >= 240);
      assert.deepStrictEqual(decoded.at(0, 0), [255, 255, 255]);
      let darkPx = 0;
      for (let y = 0; y < decoded.height; y += 2) {
        for (let x = 0; x < decoded.width; x += 2) {
          const [r, g, b] = decoded.at(x, y);
          if (r < 180 && g < 180 && b < 180) darkPx++;
        }
      }
      assert.ok(darkPx > 120, `使用自定义字体导出 PNG 应含清晰文字像素，实际：${darkPx}`);
    });

    await suite.check('重命名字体显示名不改底层文件名；删除使用中字体仅回退 fontId 保留字号/字重/行高', async () => {
      const origEntry = await page.evaluate<{ id: string; file: string }>(
        'const f = TL.workspace.getSettings().fonts[0]; return { id: f.id, file: f.file };',
      );

      // 1) 重命名
      await page.evaluate(`
        const input = document.querySelector('[data-font-rename="${origEntry.id}"]');
        input.value = '测试专属字体';
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      `);
      await helper.waitFor(
        `TL.workspace.getSettings().fonts[0]?.name === "测试专属字体"`,
        '字体重命名保存',
      );
      const renamed = await page.evaluate<{ name: string; file: string }>(`
        const parsed = JSON.parse(window.__fontDir.__readText('settings.json'));
        return { name: parsed.fonts[0].name, file: parsed.fonts[0].file };
      `);
      assert.strictEqual(renamed.name, '测试专属字体');
      assert.strictEqual(renamed.file, origEntry.file, '重命名不得修改底层物理文件名');

      // 2) 删除字体：确认框 -> 确定删除 -> fontId 回退 ''，size/weight/lineHeight 保留
      await helper.click(`[data-font-delete="${origEntry.id}"]`);
      await helper.waitFor('document.querySelectorAll(".overlay").length >= 2', '删除字体确认框');
      await helper.click('.overlay:last-child .btn-danger');
      await helper.waitFor('TL.workspace.getSettings().fonts.length === 0', '字体删除完成');

      const afterDelete = await page.evaluate<{
        manifestFonts: number;
        diskFileExists: boolean;
        roles: Record<string, { fontId: string; size: number; weight: number; lineHeight: number }>;
        titleFontCss: string;
      }>(`
        const parsed = JSON.parse(window.__fontDir.__readText('settings.json'));
        const fontsDir = window.__fontDir.__dirs.get('fonts');
        return {
          manifestFonts: parsed.fonts.length,
          diskFileExists: Boolean(fontsDir?.__files.has(${JSON.stringify(origEntry.file)})),
          roles: parsed.typography.roles,
          titleFontCss: document.documentElement.style.getPropertyValue('--title-font'),
        };
      `);
      assert.strictEqual(afterDelete.manifestFonts, 0);
      assert.strictEqual(afterDelete.diskFileExists, false, 'fonts/ 下物理文件应被删除');
      assert.strictEqual(afterDelete.roles.ui?.fontId, '');
      assert.strictEqual(afterDelete.roles.title?.fontId, '');
      assert.strictEqual(afterDelete.roles.body?.fontId, '');
      assert.strictEqual(afterDelete.roles.time?.fontId, '');
      assert.strictEqual(afterDelete.roles.title?.size, 20, '删除字体后字号必须保留');
      assert.strictEqual(afterDelete.roles.title?.weight, 700, '删除字体后字重必须保留');
      assert.strictEqual(afterDelete.roles.title?.lineHeight, 1.8, '删除字体后行高必须保留');
      assert.ok(!afterDelete.titleFontCss.includes('TLFont_'), 'CSS 字体族应回退系统默认');

      await helper.click('.dialog-settings .dialog-actions .btn-primary');
      await helper.waitFor('!document.querySelector(".dialog-settings")', '关闭设置弹窗');
    });

    assert.deepStrictEqual(page.errors, [], 'fonts 节不应产生页面错误');
  });

  /* ================================================================= */
  /* 4. help：首次绑定自动弹出、helpSeen 持久化不重复、5 板块与按键拦截 */
  /* ================================================================= */
  await suite.section('help', async () => {
    const { page, helper } = await openCleanPage();

    await suite.check('首次绑定 helpSeen=false 根目录自动弹出帮助页（data-auto="1"），关闭后写入 helpSeen=true 且下次不再自动弹出', async () => {
      await page.evaluate(`
        try { window.localStorage.removeItem('timeline-edit.help.localSeen'); } catch {}
        const dir = window.__createMockRootDir('help-root', {
          withIndex: true,
          withFontsDir: true,
          settingsText: JSON.stringify({ schemaVersion: 1, onboarding: { helpSeen: false } }, null, 2),
        });
        window.__helpDir = dir;
        window.showDirectoryPicker = async () => dir;
        await TL.workspace.bindRoot();
        return true;
      `);

      await helper.waitFor('!!document.querySelector(".help-overlay")', '首次绑定自动弹出帮助页');
      const autoAttr = await page.evaluate<string>(
        'return document.querySelector(".help-overlay")?.dataset?.auto ?? "";',
      );
      assert.strictEqual(autoAttr, '1', '首次自动弹出必须带有 data-auto="1"');

      // 关闭帮助页 -> settings.json 中 onboarding.helpSeen 变为 true
      await helper.click('.help-close');
      await helper.waitFor(
        '!document.querySelector(".help-overlay") && TL.workspace.getSettings().onboarding.helpSeen === true',
        '关闭帮助后标记 helpSeen',
      );
      await sleep(80);

      const persistedJson = await page.evaluate<string>(
        'return window.__helpDir.__readText("settings.json") ?? "";',
      );
      const parsed = JSON.parse(persistedJson) as { onboarding?: { helpSeen?: boolean } };
      assert.strictEqual(parsed.onboarding?.helpSeen, true, 'settings.json 必须持久化 helpSeen: true');

      // 模拟刷新/新页面初始化同一个已标记 helpSeen=true 的根目录 -> 不再自动弹出
      const { page: page2, helper: helper2 } = await openCleanPage();
      await page2.evaluate(`
        const dir2 = window.__createMockRootDir('help-root', {
          withIndex: true,
          withFontsDir: true,
          settingsText: ${JSON.stringify(persistedJson)},
        });
        window.showDirectoryPicker = async () => dir2;
        await TL.workspace.bindRoot();
        return true;
      `);
      await sleep(250);
      const reopenedAuto = await page2.evaluate<boolean>(
        'return !!document.querySelector(".help-overlay");',
      );
      assert.strictEqual(reopenedAuto, false, 'helpSeen=true 时再次绑定/初始化绝不应自动弹出帮助页');
      void helper2;
    });

    await suite.check('手动打开帮助页验证 5 板块内容、拦截底层画布快捷键、一键跳转设置与 Esc 关闭', async () => {
      // 先在画布上放一个节点，验证帮助页打开期间底层画布快捷键被拦截
      await page.evaluate(`
        const s = TL.store;
        s.reset();
        const ax = s.activePage().axes[0].id;
        const n = s.addNodeToAxis(ax);
        s.setField(n, 'title', '保护测试节点');
        s.select(n);
        return true;
      `);

      await helper.click('#btn-help');
      await helper.waitFor('!!document.querySelector(".help-overlay")', '手动打开帮助页');

      const overview = await page.evaluate<{
        autoAttr: string;
        tabs: string[];
        mapNums: number;
        legendNums: number;
      }>(`
        const ov = document.querySelector('.help-overlay');
        return {
          autoAttr: ov.dataset.auto ?? '',
          tabs: Array.from(ov.querySelectorAll('.help-nav-btn')).map(b => b.textContent ?? ''),
          mapNums: ov.querySelectorAll('.help-map .help-num').length,
          legendNums: ov.querySelectorAll('.help-legend .help-num').length,
        };
      `);
      assert.strictEqual(overview.autoAttr, '', '手动打开帮助页 data-auto 应为空');
      assert.deepStrictEqual(overview.tabs, [
        '界面布局',
        '快速上手',
        '草稿与合并',
        '字体与排版',
        '快捷键速查',
      ]);
      assert.strictEqual(overview.mapNums, 5, '界面布局示意图应有 ①~⑤ 5 个编号');
      assert.strictEqual(overview.legendNums, 5, '界面布局图例应有 5 条对应说明');

      // 依次切换并校验其余 4 个板块
      await helper.click('.help-nav-btn[data-tab="start"]');
      assert.strictEqual(
        await page.evaluate<number>('return document.querySelectorAll(".help-pane[data-pane=\\"start\\"] .help-step").length;'),
        6,
      );

      await helper.click('.help-nav-btn[data-tab="drafts"]');
      assert.strictEqual(
        await page.evaluate<number>('return document.querySelectorAll(".help-pane[data-pane=\\"drafts\\"] .help-card").length;'),
        4,
      );

      await helper.click('.help-nav-btn[data-tab="fonts"]');
      assert.strictEqual(
        await page.evaluate<number>('return document.querySelectorAll(".help-pane[data-pane=\\"fonts\\"] .help-card").length;'),
        4,
      );

      await helper.click('.help-nav-btn[data-tab="shortcuts"]');
      const scCount = await page.evaluate<number>(
        'return document.querySelectorAll(".help-pane[data-pane=\\"shortcuts\\"] [data-shortcut-row]").length;',
      );
      assert.strictEqual(scCount, 27, '快捷键速查表应展示全部 27 项');

      // 帮助页打开期间拦截底层画布快捷键（Enter/Delete/Ctrl+D 等）
      const intercepted = await page.evaluate<{ nodeCount: number; title: string }>(`
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true, cancelable: true }));
        return {
          nodeCount: TL.store.nodeCount(),
          title: Object.values(TL.store.project.nodes)[0]?.title ?? '',
        };
      `);
      assert.strictEqual(intercepted.nodeCount, 1, '帮助页打开期间不得触发新增或删除节点快捷键');
      assert.strictEqual(intercepted.title, '保护测试节点');

      // 点击「前往快捷键设置」一键跳转至设置弹窗快捷键页
      await helper.click('[data-action="open-shortcut-settings"]');
      await helper.waitFor('!!document.querySelector(".dialog-settings")', '一键跳转到设置弹窗');
      const activeSettingsTab = await page.evaluate<string>(
        'return document.querySelector(".settings-tab-btn.is-active")?.dataset?.tab ?? "";',
      );
      assert.strictEqual(activeSettingsTab, 'shortcuts');

      // 关闭设置弹窗，回到帮助页后按 Esc 关闭帮助页
      await helper.click('.dialog-settings .dialog-actions .btn-primary');
      await helper.waitFor('!document.querySelector(".dialog-settings")', '关闭设置弹窗');
      await page.evaluate(
        'window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); return true;',
      );
      await helper.waitFor('!document.querySelector(".help-overlay")', '按 Esc 关闭帮助页');
    });

    for (const p of pages) {
      assert.deepStrictEqual(p.errors, [], 'help 节不应产生页面错误');
    }
  });

  suite.finish();
} finally {
  await browser.close();
}
