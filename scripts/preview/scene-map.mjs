/**
 * PR UI 预览唯一共享路径路由表 (Single Source of Truth)
 *
 * 【设计意图 (Why)】
 *   供 `detect-ci-scope.mjs`、`verify-ui-preview-coverage.mjs` 与 `record-pr-preview.mjs`
 *   三处共同导入，将全仓文件路径确定性分流到 3 个桶（`visual` / `sharedUi` / `nonVisual`，
 *   加上 `infra` 预览基础设施自触发与 fail-closed `unmapped`），彻底消除路径脱节与 0 截图死锁。
 */

export const SHARED_UI_CANARY_SCENES = ['chat', 'inspector', 'mobile'];

export const SCENE_ORDER = [
  'onboarding',
  'chat',
  'inspector',
  'settings',
  'relay',
  'kanban',
  'mobile',
  'mobile-automation',
  'mobile-kanban',
];

export const VISUAL_COMPONENT_DIR_MAP = {
  onboarding: ['onboarding'],
  conversation: ['chat'],
  'input-dock': ['chat'],
  interactive: ['chat'],
  'middle-pod': ['chat'],
  inspector: ['inspector'],
  status: ['inspector'],
  automation: ['inspector', 'mobile-automation'],
  settings: ['settings'],
  telemetry: ['settings'],
  mobile: ['mobile'],
  learning: ['mobile'],
  kanban: ['kanban', 'mobile-kanban'],
};

export const SHARED_UI_COMPONENT_DIRS = new Set(['primitives', 'patterns', 'gallery']);

export const TOP_LEVEL_COMPONENT_FILE_MAP = {
  'AgentPresence.tsx': ['chat'],
  'ConfirmModal.tsx': ['settings'],
  'ConnectionStatusPill.tsx': ['chat', 'mobile'],
  'ContextMenu.tsx': ['chat'],
  'GatewayHealthPopover.tsx': ['relay'],
  'GroupedLeftRail.tsx': ['chat'],
  'LeftRail.tsx': ['chat'],
  'NewChatDialog.tsx': ['chat'],
  'RailBrandFooter.tsx': ['chat'],
  'RailEntityRow.tsx': ['chat'],
  'RailOrgContainers.tsx': ['chat'],
  'StatusBar.tsx': ['chat'],
  'Titlebar.tsx': ['chat'],
  'mount-shell-components.tsx': ['chat'],
};

export const STYLE_FILE_MAP = {
  'appearance.css': ['settings'],
  'automation.css': ['inspector', 'mobile-automation'],
  'bot-pages.css': ['settings', 'mobile'],
  'constellation.css': ['mobile'],
  'conversation.css': ['chat'],
  'flow-pages.css': ['onboarding', 'settings'],
  'kanban.css': ['kanban', 'mobile-kanban'],
  'mobile-shell.css': ['mobile'],
  'status-pod.css': ['inspector'],
  'trace.css': ['chat'],
  'workspace.css': ['chat', 'inspector'],
};

export const I18N_MESSAGE_FILE_MAP = {
  'agents.ts': ['settings'],
  'automation.ts': ['inspector', 'mobile-automation'],
  'bot.ts': ['settings', 'mobile'],
  'chrome.ts': ['chat'],
  'conversation.ts': ['chat'],
  'dock.ts': ['chat'],
  'gatewayDetails.ts': ['settings', 'relay'],
  'inspector.ts': ['inspector'],
  'interactive.ts': ['chat'],
  'kanban.ts': ['kanban', 'mobile-kanban'],
  'mobile.ts': ['mobile'],
  'relayAccess.ts': ['relay'],
  'settings.ts': ['settings'],
  'slash.ts': ['chat'],
  'statusPod.ts': ['inspector'],
};

export const DESKTOP_VISUAL_FILE_MAP = {
  'packages/desktop/src/renderer/index.html': ['chat', 'inspector'],
  'packages/desktop/src/renderer/styles.css': ['chat', 'inspector'],
};

export const PREVIEW_SCENE_FILE_MAP = {
  'onboarding.mjs': ['onboarding'],
  'chat.mjs': ['chat'],
  'inspector.mjs': ['inspector'],
  'settings.mjs': ['settings'],
  'relay.mjs': ['relay'],
  'kanban.mjs': ['kanban', 'mobile-kanban'],
  'mobile.mjs': ['mobile', 'mobile-automation'],
};

export const PREVIEW_INFRA_FILES = new Set([
  'scripts/preview/scene-map.mjs',
  'scripts/preview/record-pr-preview.mjs',
  'scripts/preview/publish-pr-preview.mjs',
  'scripts/preview/seeded-preview-harness.mjs',
  'scripts/preview/seeded-compat-routes.mjs',
  'scripts/preview/cursor-overlay.mjs',
  'scripts/preview/scene-helpers.mjs',
  'scripts/gates/verify-ui-preview-coverage.mjs',
  'scripts/gates/detect-ci-scope.mjs',
  'scripts/gates/lib/test-targets.mjs',
  '.github/workflows/pr-ui-preview.yml',
]);

export function normalizeRepoPath(raw) {
  return String(raw || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
}

/**
 * 将单个仓库相对路径归类为 `visual` / `sharedUi` / `nonVisual` / `infra` / `unmapped`。
 *
 * @param {string} rawPath
 * @returns {{
 *   bucket: 'visual' | 'sharedUi' | 'nonVisual' | 'infra' | 'unmapped',
 *   scenes: string[],
 *   triggersFluxGallery: boolean,
 *   reason?: string,
 * }}
 */
export function classifyPreviewPath(rawPath) {
  const file = normalizeRepoPath(rawPath);
  if (!file) {
    return { bucket: 'nonVisual', scenes: [], triggersFluxGallery: false };
  }

  // 1. Desktop renderer visual entrypoints vs non-visual glue
  if (DESKTOP_VISUAL_FILE_MAP[file]) {
    return { bucket: 'visual', scenes: [...DESKTOP_VISUAL_FILE_MAP[file]], triggersFluxGallery: false };
  }
  if (file.startsWith('packages/desktop/src/renderer/')) {
    return { bucket: 'nonVisual', scenes: [], triggersFluxGallery: false };
  }

  // 2. Preview infrastructure & scene modules
  if (file === 'scripts/preview/seeded-kanban-routes.mjs') {
    return { bucket: 'visual', scenes: ['kanban', 'mobile-kanban'], triggersFluxGallery: false };
  }
  if (PREVIEW_INFRA_FILES.has(file)) {
    return { bucket: 'infra', scenes: [...SHARED_UI_CANARY_SCENES], triggersFluxGallery: false };
  }
  if (file === 'scripts/preview/flux-gallery.jsx' || file === 'scripts/preview/flux-gallery.css' || file === 'scripts/preview/flux-settings.jsx') {
    return { bucket: 'sharedUi', scenes: [...SHARED_UI_CANARY_SCENES], triggersFluxGallery: true };
  }
  const sceneFileMatch = /^scripts\/preview\/scenes\/([^/]+)$/.exec(file);
  if (sceneFileMatch) {
    const mapped = PREVIEW_SCENE_FILE_MAP[sceneFileMatch[1]];
    if (mapped) {
      return { bucket: 'visual', scenes: [...mapped], triggersFluxGallery: false };
    }
    return { bucket: 'infra', scenes: [...SHARED_UI_CANARY_SCENES], triggersFluxGallery: false };
  }

  // 3. Explicit non-visual UI/mobile glue
  if (
    file.startsWith('packages/ui/src/lib/') ||
    file.startsWith('packages/ui/src/utils/') ||
    file.startsWith('packages/ui/src/components/') ||
    file === 'packages/ui/src/index.ts' ||
    file.startsWith('packages/mobile/src/')
  ) {
    return { bucket: 'nonVisual', scenes: [], triggersFluxGallery: false };
  }

  // 4. Shared UI tokens / tailwind / locales / icons / motion
  if (
    file.startsWith('packages/ui/src/tokens/') ||
    file === 'packages/ui/src/tailwind-entry.css' ||
    file.startsWith('packages/ui/src/i18n/messages/locales/') ||
    file === 'packages/ui/src/i18n/messages/gallery.ts' ||
    file.startsWith('packages/ui/src/icons/') ||
    file.startsWith('packages/ui/src/motion/') ||
    /^packages\/ui\/src\/i18n\/[^/]+\.ts$/.test(file)
  ) {
    return { bucket: 'sharedUi', scenes: [...SHARED_UI_CANARY_SCENES], triggersFluxGallery: true };
  }

  // 5. packages/ui/src/components-react/<dir>/... or top-level files
  const compDirMatch = /^packages\/ui\/src\/components-react\/([^/]+)\//.exec(file);
  if (compDirMatch) {
    const dir = compDirMatch[1];
    if (SHARED_UI_COMPONENT_DIRS.has(dir)) {
      return { bucket: 'sharedUi', scenes: [...SHARED_UI_CANARY_SCENES], triggersFluxGallery: true };
    }
    const mapped = VISUAL_COMPONENT_DIR_MAP[dir];
    if (mapped) {
      const scenes = [...mapped];
      if ((dir === 'settings' || dir === 'onboarding') && /relay/i.test(file) && !scenes.includes('relay')) {
        scenes.push('relay');
      }
      return { bucket: 'visual', scenes, triggersFluxGallery: false };
    }
    return {
      bucket: 'unmapped',
      scenes: [],
      triggersFluxGallery: false,
      reason: `Unmapped UI component directory "packages/ui/src/components-react/${dir}/"`,
    };
  }

  const topCompMatch = /^packages\/ui\/src\/components-react\/([^/]+)$/.exec(file);
  if (topCompMatch) {
    const name = topCompMatch[1];
    if (TOP_LEVEL_COMPONENT_FILE_MAP[name]) {
      return { bucket: 'visual', scenes: [...TOP_LEVEL_COMPONENT_FILE_MAP[name]], triggersFluxGallery: false };
    }
    if (name.endsWith('.ts') && !name.endsWith('.tsx')) {
      return { bucket: 'visual', scenes: ['chat'], triggersFluxGallery: false };
    }
    return {
      bucket: 'unmapped',
      scenes: [],
      triggersFluxGallery: false,
      reason: `Unmapped top-level UI component "${file}"`,
    };
  }

  // 6. packages/ui/src/styles/*.css
  const styleMatch = /^packages\/ui\/src\/styles\/([^/]+\.css)$/.exec(file);
  if (styleMatch) {
    const mapped = STYLE_FILE_MAP[styleMatch[1]];
    if (mapped) {
      return { bucket: 'visual', scenes: [...mapped], triggersFluxGallery: false };
    }
    return {
      bucket: 'unmapped',
      scenes: [],
      triggersFluxGallery: false,
      reason: `Unmapped UI stylesheet "${file}"`,
    };
  }

  // 7. packages/ui/src/i18n/messages/*.ts
  const i18nMatch = /^packages\/ui\/src\/i18n\/messages\/([^/]+\.ts)$/.exec(file);
  if (i18nMatch) {
    const mapped = I18N_MESSAGE_FILE_MAP[i18nMatch[1]];
    if (mapped) {
      return { bucket: 'visual', scenes: [...mapped], triggersFluxGallery: false };
    }
    return {
      bucket: 'unmapped',
      scenes: [],
      triggersFluxGallery: false,
      reason: `Unmapped i18n message dictionary "${file}"`,
    };
  }

  // 8. Everything else is non-visual
  return { bucket: 'nonVisual', scenes: [], triggersFluxGallery: false };
}

/**
 * 汇总一组变更文件的预览路由结果（去重、按 SCENE_ORDER 排序、标记 sharedUi / unmapped）。
 *
 * @param {readonly string[]} changedFiles
 */
export function resolvePreviewRouting(changedFiles = []) {
  const sceneSet = new Set();
  const unmapped = [];
  let hasVisual = false;
  let hasSharedUi = false;
  let hasInfra = false;
  let triggersFluxGallery = false;

  for (const raw of Array.isArray(changedFiles) ? changedFiles : []) {
    const file = normalizeRepoPath(raw);
    if (!file) continue;
    const res = classifyPreviewPath(file);
    if (res.bucket === 'visual') hasVisual = true;
    if (res.bucket === 'sharedUi') hasSharedUi = true;
    if (res.bucket === 'infra') hasInfra = true;
    if (res.triggersFluxGallery) triggersFluxGallery = true;
    if (res.bucket === 'unmapped') {
      unmapped.push({ file, reason: res.reason || `Unmapped visual file "${file}"` });
    }
    for (const id of res.scenes) sceneSet.add(id);
  }

  const sceneIds = SCENE_ORDER.filter((id) => sceneSet.has(id));
  const shouldRunUiPreview = hasVisual || hasSharedUi || hasInfra || unmapped.length > 0;

  return {
    shouldRunUiPreview,
    sceneIds,
    hasVisual,
    hasSharedUi,
    hasInfra,
    triggersFluxGallery,
    unmapped,
  };
}
