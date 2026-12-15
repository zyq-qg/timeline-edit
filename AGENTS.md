# Agent 测试引导（时间轴编辑工具）

> 适用对象：在本仓库里改代码的任何 agent。
> 目标：**改完只跑「可能被这次改动影响到的原有测试」+ 新功能自己的测试**，不要默认跑全量。
> 详细映射表、节名与命令示例见 [tests/TESTING.md](tests/TESTING.md)。

## 硬规则

1. **先看改动，再选测试**：动手前或改完后先执行 `git diff --name-only`（或 `git status --short`）确定改了哪些文件/函数，按 [tests/TESTING.md](tests/TESTING.md) 的影响映射表选最小测试集。
2. **不要默认运行 `node tests/run-all.js`**。它不带参数 = 日常全量（约 1.5 分钟串行），只在发版前、跨模块大改、或测试基础设施变更时使用。
3. **只跑相关套件/相关节**：
   - 套件级：`node tests/run-all.js --only=<套件id>[,<套件id>...]`
   - 节级：`node tests/run-all.js --only=<套件id> --section=<节>[,<节>...]`
   - 直接运行单脚本：`node tests/browser-p1.js --section=zoom`
4. **拿不准才升级**：目标节失败 → 跑它所在的整套件；整套件失败 → 跑日常全量；影响面确实不确定时，先跑 2~3 个最相关套件，仍失败再升级。**一个任务最多在收尾时跑一轮全量。**
5. **这些不要顺手跑**：
   - `tests/shot.js`：截图工具，不是测试；只有改界面且需要目视检查时手动运行。
   - `tests/stress.js`：低频压力/模糊测试（约 27 s）；只改数据层或发版前用 `--stress`。
   - `tests/browser-bugs.js`：已退役，不存在。
6. **新增功能**：只跑新功能自己的测试 + 它复用的模块对应的原有测试，不要因为"保险"全跑。
7. **日志**：不要手动往 `tests/` 根目录写 `.log`。需要留日志时用显式 `--log`（写入 `tests/logs/`）；不加 `--log` 不落盘。截图在 `tests/shots/`，下载在 `tests/downloads/`。
8. **只改测试与文档时**：改了 `tests/helpers.js`、`tests/cdp.js`、`tests/run-all.js` 视为基础设施变更，跑一轮日常全量。

## 常用命令速查

```powershell
# 看这次改了什么
git diff --name-only

# 只跑某个套件（最常用）
node tests/run-all.js --only=browser-drafts
node tests/run-all.js --only=browser-p1 --section=zoom
node tests/run-all.js --only=browser-p2 --section=paste
node tests/run-all.js --only=browser-media --section=import,link

# 只打印将要运行的命令，不实际执行
node tests/run-all.js --only=browser-p1 --section=search --plan

# 显式写日志到 tests/logs/<名称>-<时间戳>.log
node tests/run-all.js --only=browser-ux --log=ux-fix

# 列出所有套件与可用的节
node tests/run-all.js --list

# 发版前 / 数据层大改：日常全量 + 压力测试，并行
node tests/run-all.js --parallel --stress
```

> 浏览器测试需要本机 Chrome 或 Edge，可用环境变量 `CHROME_PATH` 指定；若在沙箱里报 `spawn EPERM` 或 `crash server failed to launch`，属执行环境限制，需放开子进程权限后再跑（见 [tests/STRESS.md](tests/STRESS.md) §1.1）。

## 修改后怎么收尾

- 在交付说明里写清楚：**改了哪些文件 → 跑了哪些套件/节 → 结果（通过/失败项）**；没跑的部分说明原因（例如"未改草稿模块，未跑 browser-drafts"）。
- 失败先看断言信息定位是产品回归还是测试自身问题；不要把真实回归改绿。
- 详细规则、每个源文件对应的最小测试集、节名含义见 [tests/TESTING.md](tests/TESTING.md)。
