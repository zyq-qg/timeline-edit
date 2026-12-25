# Agent 测试与开发引导（时间轴编辑工具 v1.0）

> 适用对象：在本仓库里改代码的任何 agent。
> 目标：**改完只跑「可能被这次改动影响到的原有测试」+ 新功能自己的测试**，不要默认跑全量。
> 构建产物位于 `dist/`（双击 [dist/index.html](dist/index.html) 直接在 `file://` 下运行）；改了 `src/` 源码后先执行 `npm run typecheck` 与 `npm run build`。

## 硬规则

1. **先看改动，再选测试**：动手前或改完后先执行 `git diff --name-only`（或 `git status --short`）确定改了哪些模块，按 [tests/TESTING.md](tests/TESTING.md) 中的源文件→最小测试集映射表选最小测试集。
2. **不要默认运行无参 `node tests/run-all.ts`**（全量串行含全部单元与 11 套浏览器 E2E），只在发版前、跨模块大改、或修改 `tests/harness/*` / `tests/run-all.ts` 基础设施时使用。
3. **只跑相关套件 / 相关节**：
   - 列出所有套件：`node tests/run-all.ts --list`
   - 套件级：`node tests/run-all.ts --only=unit-core,e2e-canvas`
   - 节级：`node tests/run-all.ts --only=e2e-canvas --section=zoom`
   - 纯核心层改动优先跑：`npm run test:unit`（约 0.5 s）
4. **低频压力测试**：`tests/e2e/stress.ts` 仅在改核心数据层或发版前通过 `--stress` 或 `--only=stress` 运行（`npm run test:stress`）。
5. **日志纪律**：不要手动往 `tests/` 根目录写 `.log`；需要落盘日志时显式加 `--log`（写入 `tests/logs/`）。
6. **子代理分工原则**：主控模型负责架构决策与整体统筹；具体代码、测试与文档编写优先拆解交由 `Hydrogen` / `Helium` 子代理完成以节省额度。
