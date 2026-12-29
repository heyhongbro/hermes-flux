/**
 * shadcn primitives 消费守卫。
 *
 * 【为什么需要】primitives 入库后一度零消费（grep 全域无 import），等价于入库即死代码，
 *   与历史上 accordion / tabs / avatar 三个死文件的失效模式完全相同。
 * 【本探针怎么守】
 *   1. 每个 primitive 必须在登记表里有明确状态：`consumed`（有生产消费者）或 `pending`（尚未消费，且写明落地 PR）。
 *   2. `consumed` 集合只增不减：谁把消费改回去，这里立刻变红。
 *   3. `pending` 集合只减不增：禁止再新增"入库即死"的组件。
 *   4. 登记为 consumed 的组件必须真有生产代码 import 并渲染，不能只写在表里。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const UI_SRC = path.resolve(import.meta.dirname, '../src');
const PRIMITIVES_DIR = path.join(UI_SRC, 'components-react/primitives');

/**
 * 消费登记表。
 * 【约束】consumed 至少一项；pending 的每项必须写清消费它的后续 PR，禁止"以后再说"。
 */
const CONSUMPTION = {
  ActivityIndicator: {
    state: 'consumed',
    consumers: [
      'components-react/RailEntityRow.tsx',
      'components-react/GroupedLeftRail.tsx',
      'components-react/settings/AppearanceSettingsPanel.tsx',
      'components-react/conversation/CompactTraceCapsule.tsx',
      'components-react/mobile/MobileEntityRow.tsx',
      'components-react/mobile/MobileHomeScreen.tsx',
      'components-react/mobile/MobileInspectorSubagentsPane.tsx',
      'components-react/mobile/MobileSubagentSheet.tsx',
    ],
  },
  Button: {
    state: 'consumed',
    consumers: [
      'components-react/automation/AutomationWorkspace.tsx',
      'components-react/automation/ScheduleBuilder.tsx',
      'components-react/automation/TaskDetail.tsx',
      'components-react/automation/TaskEditor.tsx',
      'components-react/automation/TaskPicker.tsx',
      'components-react/ConfirmModal.tsx',
      'components-react/RailEntityRow.tsx',
      'components-react/RailOrgContainers.tsx',
      'components-react/RailBrandFooter.tsx',
      'components-react/ConnectionStatusPill.tsx',
      'components-react/GroupedLeftRail.tsx',
      'components-react/Titlebar.tsx',
      'components-react/GatewayHealthPopover.tsx',
      'components-react/NewChatDialog.tsx',
      'components-react/conversation/MessageFooter.tsx',
      'components-react/conversation/TurnDeliverables.tsx',
      'components-react/conversation/MediaLightbox.tsx',
      'components-react/learning/CognitiveStarMapPanel.tsx',
      'components-react/learning/ConstellationNodeDetailDialog.tsx',
      'components-react/patterns/CodeBlock.tsx',
      'components-react/patterns/GatewaySwitcher.tsx',
      'components-react/patterns/LanguagePicker.tsx',
      'components-react/patterns/ModalShell.tsx',
      'components-react/patterns/ModelSelector.tsx',
      'components-react/patterns/RightInspectorShell.tsx',
      'components-react/status/SessionStatusPanel.tsx',
      'components-react/status/SubagentRow.tsx',
      'components-react/status/SubagentDetailView.tsx',
      'components-react/inspector/ArtifactsPane.tsx',
      'components-react/inspector/InspectionPod.tsx',
      'components-react/settings/SettingsModal.tsx',
      'components-react/settings/UpdatePanel.tsx',
      'components-react/settings/GatewaySettingsPanel.tsx',
      'components-react/settings/GatewayCloudAccountCard.tsx',
      'components-react/settings/GatewayDirectSubpage.tsx',
      'components-react/settings/GatewayManageSubpage.tsx',
      'components-react/settings/GatewayPluginSection.tsx',
      'components-react/settings/GatewayMobileViews.tsx',
      'components-react/settings/GatewayMobileSubpages.tsx',
      'components-react/settings/GatewayDevicesSubpage.tsx',
      'components-react/settings/CloudBindGatewaySection.tsx',
      'components-react/onboarding/GatewayOnboardingDirectForm.tsx',
      'components-react/onboarding/GatewayOnboardingCloudSteps.tsx',
      'components-react/onboarding/GatewayOnboardingFlow.tsx',
      'components-react/onboarding/FullscreenOnboardingScreen.tsx',
      'components-react/settings/LoadBoundary.tsx',
      'components-react/settings/ProvidersAdminPanel.tsx',
      'components-react/settings/AddProviderDialog.tsx',
      'components-react/settings/SwitchDefaultProviderDialog.tsx',
      'components-react/settings/ModelPicker.tsx',
      'components-react/settings/BotManagerView.tsx',
      'components-react/settings/BotGalleryView.tsx',
      'components-react/settings/BotAvatarPickerPanel.tsx',
      'components-react/settings/BotBasicInfoForm.tsx',
      'components-react/settings/BotCapabilityWorkbench.tsx',
      'components-react/settings/BotDiscardDialog.tsx',
      'components-react/settings/BotModelPickerPanel.tsx',
      'components-react/settings/BotProfileHeader.tsx',
      'components-react/settings/BotDetailSubpage.tsx',
      'components-react/patterns/BotRosterList.tsx',
      'components-react/patterns/SearchField.tsx',
      'components-react/patterns/RelayClientLimitModal.tsx',
      'components-react/patterns/CapabilityNotice.tsx',
      'components-react/patterns/RelaySessionStatusBar.tsx',
      'components-react/patterns/CapabilityNotice.tsx',
      'components-react/settings/McpAddDialog.tsx',
      'components-react/settings/McpRemoveConfirmDialog.tsx',
      'components-react/settings/SkillDetailDialog.tsx',
      'components-react/settings/SkillInstallDialog.tsx',
      'components-react/settings/LoginPanel.tsx',
      'components-react/settings/ProjectDirectoryPicker.tsx',
      'components-react/settings/CreateProjectDialog.tsx',
      'components-react/telemetry/TelemetryConsentModal.tsx',
      'components-react/gallery/Gallery.tsx',
      'components-react/interactive/PromptCardFrame.tsx',
      'components-react/interactive/ClarifyCard.tsx',
      'components-react/interactive/ApprovalCard.tsx',
      'components-react/interactive/CredentialPromptCard.tsx',
      'components-react/interactive/ConnectionPromptCard.tsx',
      'components-react/interactive/BackgroundPromptTopPill.tsx',
      'components-react/automation/AutomationDashboard.tsx',
      'components-react/automation/BlueprintCard.tsx',
      'components-react/automation/BlueprintLaunchDialog.tsx',
      'components-react/automation/CronJobCard.tsx',
      'components-react/automation/AutomationForm.tsx',
      'components-react/automation/CronJobDetailPanel.tsx',
      'components-react/automation/MobileAutomationScreen.tsx',
      'components-react/mobile/MobileBotHubScreen.tsx',
      'components-react/mobile/MobileBotSubpage.tsx',
      'components-react/mobile/MobileConversationScreen.tsx',
      'components-react/settings/BotWizardForm.tsx',
      'components-react/mobile/MobileHomeScreen.tsx',
      'components-react/mobile/MobileInspectorScreen.tsx',
      'components-react/mobile/MobileInspectorSubagentsPane.tsx',
      'components-react/mobile/MobileMenuPrimitives.tsx',
      'components-react/mobile/MobileMorphingComposer.tsx',
      'components-react/mobile/MobileNewChatSheet.tsx',
      'components-react/mobile/MobileSettingsPage.tsx',
      'components-react/mobile/MobileSubagentSheet.tsx',
      'components-react/mobile/MobileWorkspaceShell.tsx',
      'components-react/input-dock/InputDock.tsx',
      'components-react/patterns/CollectionFilterBar.tsx',
      'components-react/patterns/BatchActionBar.tsx',
      'components-react/settings/GatewayDirectInstallModal.tsx',
      'components-react/settings/GatewayRouteSection.tsx',
      'components-react/settings/GatewaySettingsDialogs.tsx',
      'components-react/settings/GatewayRelayAccessSubpage.tsx',
      'components-react/settings/MobileRoutePickerSheet.tsx',
      'components-react/kanban/KanbanCreateModal.tsx',
      'components-react/kanban/KanbanMobileFilterSheet.tsx',
      'components-react/kanban/KanbanOrchestrationModal.tsx',
      'components-react/kanban/KanbanTaskCard.tsx',
      'components-react/kanban/KanbanTaskDetail.tsx',
      'components-react/kanban/KanbanWorkspace.tsx',
    ],
  },
  Input: {
    state: 'consumed',
    consumers: [
      'components-react/automation/AutomationWorkspace.tsx',
      'components-react/automation/ScheduleBuilder.tsx',
      'components-react/automation/TaskEditor.tsx',
      'components-react/automation/TaskPicker.tsx',
      'components-react/inspector/InspectionPod.tsx',
      'components-react/ConfirmModal.tsx',
      'components-react/RailEntityRow.tsx',
      'components-react/GroupedLeftRail.tsx',
      'components-react/learning/CognitiveSkillList.tsx',
      'components-react/patterns/CodeBlock.tsx',
      'components-react/patterns/ModelSelector.tsx',
      'components-react/inspector/ArtifactsPane.tsx',
      'components-react/status/SubagentDetailView.tsx',
      'components-react/settings/SettingsModal.tsx',
      'components-react/settings/GatewaySettingsPanel.tsx',
      'components-react/settings/GatewaySettingsDialogs.tsx',
      'components-react/settings/GatewayDirectSubpage.tsx',
      'components-react/settings/GatewayManageSubpage.tsx',
      'components-react/settings/GatewayMobileViews.tsx',
      'components-react/settings/GatewayMobileSubpages.tsx',
      'components-react/onboarding/GatewayOnboardingDirectForm.tsx',
      'components-react/onboarding/GatewayOnboardingCloudSteps.tsx',
      'components-react/settings/ProvidersAdminPanel.tsx',
      'components-react/settings/ProviderDirectory.tsx',
      'components-react/settings/AddProviderDialog.tsx',
      'components-react/settings/ModelPicker.tsx',
      'components-react/settings/BotGalleryView.tsx',
      'components-react/settings/BotBasicInfoForm.tsx',
      'components-react/settings/BotProfileHeader.tsx',
      'components-react/patterns/SearchField.tsx',
      'components-react/settings/McpAddDialog.tsx',
      'components-react/settings/SkillInstallDialog.tsx',
      'components-react/settings/LoginPanel.tsx',
      'components-react/settings/ProjectDirectoryPicker.tsx',
      'components-react/settings/CreateProjectDialog.tsx',
      'components-react/interactive/CredentialPromptCard.tsx',
      'components-react/interactive/ConnectionPromptCard.tsx',
      'components-react/automation/AutomationDashboard.tsx',
      'components-react/automation/BlueprintLaunchDialog.tsx',
      'components-react/automation/CronJobCreateDialog.tsx',
      'components-react/automation/MobileAutomationScreen.tsx',
      'components-react/settings/BotWizardForm.tsx',
      'components-react/mobile/MobileHomeScreen.tsx',
      'components-react/mobile/MobileInspectorScreen.tsx',
      'components-react/mobile/MobileMorphingComposer.tsx',
      'components-react/mobile/MobileNewChatSheet.tsx',
      'components-react/mobile/MobileSettingsPage.tsx',
      'components-react/mobile/MobileWorkspaceShell.tsx',
      'components-react/input-dock/InputDock.tsx',
      'components-react/kanban/KanbanCreateModal.tsx',
      'components-react/kanban/KanbanTaskDetail.tsx',
      'components-react/kanban/KanbanWorkspace.tsx',
    ],
  },
  Select: {
    state: 'consumed',
    consumers: [
      'components-react/automation/AutomationWorkspace.tsx',
      'components-react/automation/ScheduleBuilder.tsx',
      'components-react/automation/TaskEditor.tsx',
      'components-react/automation/TaskPicker.tsx',
      'components-react/interactive/ApprovalCard.tsx',
      'components-react/patterns/ModelSelector.tsx',
      'components-react/NewChatDialog.tsx',
      'components-react/patterns/BotSelector.tsx',
      'components-react/patterns/OptionSwitcher.tsx',
      'components-react/gallery/Gallery.tsx',
      'components-react/settings/BotWizardForm.tsx',
      'components-react/settings/AppearanceSettingsPanel.tsx',
      'components-react/automation/AutomationDashboard.tsx',
      'components-react/automation/BlueprintLaunchDialog.tsx',
      'components-react/patterns/CollectionFilterBar.tsx',
      'components-react/kanban/KanbanCreateModal.tsx',
      'components-react/kanban/KanbanWorkspace.tsx',
    ],
  },
  Tabs: {
    state: 'consumed',
    consumers: ['components-react/patterns/FilterTabs.tsx', 'components-react/settings/BotManagerView.tsx'],
  },
  Textarea: { state: 'consumed', consumers: ['components-react/automation/TaskEditor.tsx', 'components-react/settings/BotWizardForm.tsx', 'components-react/learning/ConstellationNodeDetailDialog.tsx', 'components-react/settings/BotBasicInfoForm.tsx', 'components-react/settings/BotSoulEditorForm.tsx', 'components-react/settings/McpAddDialog.tsx', 'components-react/interactive/ClarifyCard.tsx', 'components-react/automation/BlueprintLaunchDialog.tsx', 'components-react/automation/CronJobCreateDialog.tsx', 'components-react/kanban/KanbanCreateModal.tsx', 'components-react/kanban/KanbanOrchestrationModal.tsx', 'components-react/kanban/KanbanTaskDetail.tsx'] },
  Badge: {
    state: 'consumed',
    consumers: [
      'components-react/automation/AutomationWorkspace.tsx',
      'components-react/automation/TaskEditor.tsx',
      'components-react/learning/ConstellationNodeDetailDialog.tsx',
      'components-react/settings/SettingsModal.tsx',
      'components-react/settings/GatewaySettingsPanel.tsx',
      'components-react/settings/GatewayManageSubpage.tsx',
      'components-react/settings/GatewayDirectInstallModal.tsx',
      'components-react/settings/GatewayPluginSection.tsx',
      'components-react/settings/GatewayMobileViews.tsx',
      'components-react/settings/GatewayDevicesSubpage.tsx',
      'components-react/settings/GatewayRelayAccessSubpage.tsx',
      'components-react/onboarding/GatewayOnboardingCloudSteps.tsx',
      'components-react/settings/ProvidersAdminPanel.tsx',
      'components-react/settings/ProviderDirectory.tsx',
      'components-react/settings/SwitchDefaultProviderDialog.tsx',
      'components-react/settings/McpAddDialog.tsx',
      'components-react/settings/SkillDetailDialog.tsx',
      'components-react/settings/SkillInstallDialog.tsx',
      'components-react/gallery/Gallery.tsx',
      'components-react/patterns/BotAvatarDeck.tsx',
      'components-react/patterns/BotRosterList.tsx',
      'components-react/patterns/RelayClientLimitModal.tsx',
      'components-react/patterns/CapabilityNotice.tsx',
      'components-react/status/SubagentRow.tsx',
      'components-react/status/SubagentDetailView.tsx',
      'components-react/mobile/MobileInspectorSubagentsPane.tsx',
      'components-react/settings/BotCapabilityWorkbench.tsx',
      'components-react/settings/BotModelPickerPanel.tsx',
      'components-react/settings/BotProfileHeader.tsx',
      'components-react/mobile/MobileSettingsPage.tsx',
      'components-react/interactive/PromptCardFrame.tsx',
      'components-react/interactive/ClarifyCard.tsx',
      'components-react/interactive/ApprovalCard.tsx',
      'components-react/interactive/CredentialPromptCard.tsx',
      'components-react/interactive/ConnectionPromptCard.tsx',
      'components-react/automation/BlueprintCard.tsx',
      'components-react/automation/CronJobDetailPanel.tsx',
      'components-react/kanban/KanbanCreateModal.tsx',
      'components-react/kanban/KanbanOrchestrationModal.tsx',
      'components-react/kanban/KanbanTaskCard.tsx',
      'components-react/kanban/KanbanTaskDetail.tsx',
    ],
  },
  Dialog: {
    state: 'consumed',
    consumers: [
      'components-react/automation/AutomationWorkspace.tsx',
      'components-react/automation/TaskDetail.tsx',
      'components-react/automation/TaskPicker.tsx',
      'components-react/NewChatDialog.tsx',
      'components-react/learning/ConstellationNodeDetailDialog.tsx',
      'components-react/patterns/ModalShell.tsx',
      'components-react/patterns/ModelSelector.tsx',
      'components-react/patterns/LanguagePicker.tsx',
      'components-react/settings/SettingsModal.tsx',
    ],
  },
  Menu: {
    state: 'consumed',
    consumers: [
      'components-react/patterns/ModelSelector.tsx',
      'components-react/settings/ModelPicker.tsx',
    ],
  },
  OptionCardList: {
    state: 'consumed',
    consumers: [
      'components-react/patterns/BotSelector.tsx',
      'components-react/patterns/OptionSwitcher.tsx',
    ],
  },
  ReasoningDepthBar: { state: 'consumed', consumers: ['components-react/mobile/MobileMorphingComposer.tsx', 'components-react/input-dock/InputDock.tsx'] },
  Switch: {
    state: 'consumed',
    consumers: [
      'components-react/automation/TaskDetail.tsx',
      'components-react/automation/TaskEditor.tsx',
      'components-react/gallery/Gallery.tsx',
      'components-react/settings/SettingsModal.tsx',
      'components-react/settings/GeneralSettingsPanel.tsx',
      'components-react/settings/GatewaySettingsPanel.tsx',
      'components-react/settings/GatewayManageSubpage.tsx',
      'components-react/settings/GatewayMobileViews.tsx',
      'components-react/settings/GatewayMobileSubpages.tsx',
      'components-react/settings/GatewayRelayAccessSubpage.tsx',
      'components-react/settings/GatewayRouteSection.tsx',
      'components-react/settings/AddProviderDialog.tsx',
      'components-react/settings/FanOutMemberList.tsx',
      'components-react/settings/ProvidersAdminPanel.tsx',
      'components-react/settings/BotBasicInfoForm.tsx',
      'components-react/settings/BotCapabilityWorkbench.tsx',
      'components-react/settings/BotProfileHeader.tsx',
      'components-react/settings/PrivacyDiagnosticsPanel.tsx',
      'components-react/settings/BotWizardForm.tsx',
      'components-react/mobile/MobileSettingsPage.tsx',
      'components-react/automation/BlueprintLaunchDialog.tsx',
      'components-react/automation/CronJobCard.tsx',
      'components-react/automation/CronJobCreateDialog.tsx',
      'components-react/automation/CronJobDetailPanel.tsx',
      'components-react/kanban/KanbanWorkspace.tsx',
    ],
  },
  /**
   * 业务原子（Surface / ListRow / Toolbar / Stat）。
   *
   * 设计意图 (Why)：
   *   这 4 个原子是"设计系统唯一拼装入口"的落地物，消费者的正确形态是业务视图，
   *   而当前唯一真实渲染面是 Gallery 审查页（等同 Storybook 的角色）。
   *   把它们登记为 consumed 而不是 pending，是因为 pending 的语义是"尚未有任何渲染面"，
   *   而它们已经有可运行、可截图、可断言计算样式的真实渲染面。
   *
   * 约束与规则 (Rules)：
   *   后续业务视图接入时，必须把新消费者补进本清单（测试会强制枚举，禁止隐式消费）。
   */
  Surface: {
    state: 'consumed',
    consumers: [
      'components-react/gallery/Gallery.tsx',
      'components-react/patterns/SkillMarkdownView.tsx',
      'components-react/patterns/CapabilityNotice.tsx',
      'components-react/learning/ConstellationNodeDetailDialog.tsx',
      'components-react/settings/SettingsModal.tsx',
      'components-react/settings/UpdatePanel.tsx',
      'components-react/settings/GatewaySettingsPanel.tsx',
      'components-react/settings/GatewayHandshakeNotice.tsx',
      'components-react/settings/ProvidersAdminPanel.tsx',
      'components-react/settings/SwitchDefaultProviderDialog.tsx',
      'components-react/settings/AddProviderDialog.tsx',
      'components-react/settings/InlineStrip.tsx',
      'components-react/settings/LoginPanel.tsx',
      'components-react/settings/LoadBoundary.tsx',
      'components-react/settings/McpAddDialog.tsx',
      'components-react/settings/McpRemoveConfirmDialog.tsx',
      'components-react/settings/SkillDetailDialog.tsx',
      'components-react/settings/SkillInstallDialog.tsx',
      'components-react/settings/BotDetailSubpage.tsx',
      'components-react/onboarding/GatewayOnboardingCloudSteps.tsx',
    ],
  },
  ListRow: { state: 'consumed', consumers: ['components-react/gallery/Gallery.tsx'] },
  Toolbar: { state: 'consumed', consumers: ['components-react/gallery/Gallery.tsx'] },
  Stat: { state: 'consumed', consumers: ['components-react/gallery/Gallery.tsx'] },
  /**
   * 骨架块。
   *
   * 设计意图 (Why)：首屏加载骨架是"加载 ≠ 空"的唯一视觉出口，消费者是左轨与会话区的首屏占位，
   *   不是演示页，因此登记为 consumed。
   */
  Skeleton: { state: 'consumed', consumers: ['components-react/RailEntityRow.tsx', 'components-react/GroupedLeftRail.tsx', 'components-react/conversation/ConversationSkeleton.tsx', 'components-react/settings/BotManagerView.tsx', 'components-react/settings/BotCapabilityWorkbench.tsx', 'components-react/settings/BotDetailSubpage.tsx', 'components-react/settings/SkillDetailDialog.tsx', 'components-react/automation/AutomationDashboard.tsx', 'components-react/kanban/KanbanOrchestrationModal.tsx', 'components-react/kanban/KanbanWorkspace.tsx'] },
  /**
   * Tooltip 微组件。
   *
   * 设计意图 (Why)：阻断浏览器原生 title 黑块墨渍，为控件注入 data-tooltip 属性，
   *   生产消费者为 GroupedLeftRail / RailEntityRow 等。
   */
  Tooltip: {
    state: 'consumed',
    consumers: [
      'components-react/RailEntityRow.tsx',
      'components-react/RailOrgContainers.tsx',
      'components-react/RailBrandFooter.tsx',
      'components-react/Titlebar.tsx',
      'components-react/onboarding/FullscreenOnboardingScreen.tsx',
      'components-react/NewChatDialog.tsx',
      'components-react/learning/CognitiveSkillList.tsx',
      'components-react/inspector/ArtifactsPane.tsx',
      'components-react/patterns/BatchActionBar.tsx',
      'components-react/patterns/ModalShell.tsx',
      'components-react/conversation/TurnDeliverables.tsx',
      'components-react/settings/BotManagerView.tsx',
      'components-react/settings/SettingsModal.tsx',
      'components-react/settings/ProvidersAdminPanel.tsx',
      'components-react/settings/ProviderDirectory.tsx',
      'components-react/settings/AddProviderDialog.tsx',
      'components-react/settings/ModelPicker.tsx',
      'components-react/settings/ProjectDirectoryPicker.tsx',
      'components-react/interactive/PromptCardFrame.tsx',
      'components-react/automation/AutomationDashboard.tsx',
      'components-react/automation/CronJobCard.tsx',
      'components-react/kanban/KanbanTaskDetail.tsx',
      'components-react/kanban/KanbanWorkspace.tsx',
    ],
  },
};

/** 收集 ui 包内所有未被排除的生产源文件（排除 primitives 自身与 barrel）。 */
function productionSources() {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'primitives' || entry.name === 'i18n') continue;
        walk(full);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(entry.name) || entry.name.endsWith('.d.ts')) continue;
      const rel = path.relative(UI_SRC, full).split(path.sep).join('/');
      if (rel === 'index.ts') continue;
      out.push({ rel, source: fs.readFileSync(full, 'utf8') });
    }
  };
  walk(UI_SRC);
  return out;
}

test('primitives 消费守卫：登记表结构完整且状态合法', async (t) => {
  const primitiveNames = fs.readdirSync(PRIMITIVES_DIR)
    .filter((name) => name.endsWith('.tsx'))
    .map((name) => name.replace(/\.tsx$/, ''))
    .sort();

  await t.test('磁盘上的每个 primitive 都在登记表里，不存在漏登记的组件', () => {
    assert.deepEqual(primitiveNames, Object.keys(CONSUMPTION).sort(), '新增 primitive 必须同步登记消费状态');
  });

  await t.test('每项状态只能是 consumed / pending，且 pending 必须写明落地 PR', () => {
    for (const [name, entry] of Object.entries(CONSUMPTION)) {
      assert.ok(['consumed', 'pending'].includes(entry.state), `${name} 状态非法`);
      if (entry.state === 'pending') {
        assert.ok(entry.target && entry.target.length > 0, `${name} 标为 pending 时必须写明消费它的 PR`);
      } else {
        assert.ok(Array.isArray(entry.consumers) && entry.consumers.length > 0, `${name} 标为 consumed 时必须列出消费者`);
      }
    }
  });

  await t.test('consumed 集合至少三项，且只允许增长', () => {
    const consumed = Object.entries(CONSUMPTION).filter(([, entry]) => entry.state === 'consumed').map(([name]) => name).sort();
    assert.ok(consumed.length >= 3, `已消费 primitives 不得少于 3 个，当前 ${consumed.length}`);
    // 冻结当前消费集合：删除任何一项都必须先解释清楚，不能悄悄发生
    // 2026-11-13：BOT 能力矩阵接入逐项开关，Switch 由 pending 转正为 consumed。
    // 2026-11-19：设置中心三处弹窗收编 primitives/Dialog（焦点陷阱 + Esc 分层），Dialog 由 pending 转正。
    // 2026-11-20：Tooltip 微组件入库并由 LeftRail 新建按钮消费，Tooltip 登记为 consumed。
    assert.deepEqual(consumed, ['ActivityIndicator', 'Badge', 'Button', 'Dialog', 'Input', 'ListRow', 'Menu', 'OptionCardList', 'ReasoningDepthBar', 'Select', 'Skeleton', 'Stat', 'Surface', 'Switch', 'Tabs', 'Textarea', 'Toolbar', 'Tooltip'], '已消费集合只增不减；若确有迁移请同步更新本断言并在 PR 里说明');
  });
});

test('primitives 消费守卫：consumed 的组件必须真有生产消费者', async (t) => {
  const sources = productionSources();

  for (const [name, entry] of Object.entries(CONSUMPTION)) {
    if (entry.state !== 'consumed') continue;

    await t.test(`${name} 必须被声明的消费者真实 import 并渲染`, () => {
      for (const consumerRel of entry.consumers) {
        const consumer = sources.find((file) => file.rel === consumerRel);
        assert.ok(consumer, `${name} 声明的消费者 ${consumerRel} 不存在`);
        const importRe = new RegExp(`from\\s+['"][^'"]*primitives/${name}\\.js['"]`);
        assert.ok(importRe.test(consumer.source), `${consumerRel} 必须 import ${name}`);
        const usageRe = new RegExp(`<${name}[\\s>]`);
        assert.ok(usageRe.test(consumer.source), `${consumerRel} 必须真实渲染 <${name}>`);
      }
    });

    await t.test(`${name} 的消费者不止声明的那一处时也必须可枚举`, () => {
      const importRe = new RegExp(`from\\s+['"][^'"]*primitives/${name}\\.js['"]`);
      const actual = sources.filter((file) => importRe.test(file.source)).map((file) => file.rel).sort();
      for (const file of actual) {
        assert.ok(
          entry.consumers.includes(file),
          `${name} 出现未登记的消费者 ${file}；请把它补进登记表，让消费面始终可枚举`,
        );
      }
    });
  }
});

test('primitives 消费守卫：pending 的组件不得被"顺带"用上却仍标记 pending', async (t) => {
  const sources = productionSources();

  for (const [name, entry] of Object.entries(CONSUMPTION)) {
    if (entry.state !== 'pending') continue;

    await t.test(`${name} 标为 pending 期间不得已有生产消费者（否则应转正）`, () => {
      const importRe = new RegExp(`from\\s+['"][^'"]*primitives/${name}\\.js['"]`);
      const consumers = sources.filter((file) => importRe.test(file.source)).map((file) => file.rel);
      assert.deepEqual(
        consumers,
        [],
        `${name} 已被 ${consumers.join(', ')} 消费，必须把登记表状态改为 consumed 并补上消费者清单`,
      );
    });
  }
});
