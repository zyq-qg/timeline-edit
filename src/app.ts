import { enablePatches } from 'immer';
import * as Core from './core/index.ts';
import { createAppController, type AppController } from './ui/controller/index.ts';
import { installFeatures } from './ui/features/install-features.ts';

enablePatches();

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
