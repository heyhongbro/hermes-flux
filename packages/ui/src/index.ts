// 此 barrel 仅供打包消费者使用（例如 esbuild bundle）。裸浏览器模块环境禁止直接导入，避免解析 react/jsx-runtime 等裸依赖失败。
export * from './tokens/tokens.js';
export * from './tokens/types.js';
export * from './tokens/skins.js';
export * from './i18n/index.js';
export {
  buildLeftRailModel,
  buildEntityGatewayBadge,
  toSnippet,
  formatLeftRailTime,
  isSessionFocused,
  isGroupFocused,
  isBotFocused,
  isAgentScopeActive,
  type LeftRailModel,
  type LeftRailModelInput,
  type LeftRailSession,
  type LeftRailGroupRoom,
  type LeftRailProfile,
  type LeftRailActiveFocus,
  type LeftRailFolder,
  type RailEntityGatewayBadge,
  type ActivityState as LeftRailActivityState,
  type ActivityTransition,
} from './components-react/leftRailModel.js';
export { renderGroupCollageAvatar } from './utils/botAvatar.js';
export type { LeftRailProject } from './components/LeftRail/types.js';
export {
  getCleanReasoningSummary,
  renderToolCapsuleSlot,
  isLikelyHttpUrl,
  formatInlineCodeOrLink,
  highlightCodeSyntax,
  renderMarkdown,
  type MessageViewModel,
  type ContextGaugeUsage,
  type SideAgentCapsuleView,
  type MiddlePodProps,
} from './lib/middlePodHelpers.js';
export * from './components-react/middle-pod/index.js';
export { mountFileTypeSprite, renderFileTypeIcon, resolveFileTypeIcon } from './lib/fileTypeIcons.js';
export { handleCodeBlockCopyClick } from './lib/codeCopy.js';
export { flashCopyButtonSuccess, type CopyFeedbackButton } from './lib/messageCopyFeedback.js';
export {
  handleMarkdownPreviewClick,
  hydrateMarkdownPreviewAssets,
  SAFE_HYDRATE_MEDIA_URL_RE,
  type HydrateMarkdownDomOptions,
  type MarkdownPreviewClickOptions,
} from './lib/markdownDomHydrator.js';
export { warmUpHighlighting, isHighlightReady } from './lib/highlight.js';
export { extractToolTarget, isLikelyFilePath } from './lib/text.js';
export { collectTouchedFiles } from './lib/fileRefs.js';
export {
  buildDeliverableListItems,
  formatDeliverableExtLabel,
  resolveDeliverableDisplayName,
  type DeliverableListRowVM,
} from './lib/deliverableViewModel.js';
export * from './lib/promptNavigator.js';
export {
  UI_FONT_OPTIONS,
  MONO_FONT_OPTIONS,
  getUiFontSelectOptions,
  DEFAULT_UI_FONT,
  DEFAULT_MONO_FONT,
  resolveFontStack,
  type UiFontId,
  type MonoFontId,
  type FontSizeScale,
} from './tokens/fonts.js';
export {
  loadFontPreferences,
  saveFontPreferences,
  applyFontPreferences,
  DEFAULT_FONT_PREFERENCES,
  type FontPreferences,
} from './tokens/fontPreferences.js';
export {
  ACTIVITY_INDICATOR_VARIANTS,
  DEFAULT_ACTIVITY_INDICATOR_VARIANT,
  ACTIVITY_INDICATOR_STORAGE_KEY,
  POINT_CLOUD_SPECS,
  POINT_CLOUD_SPEC_MAP,
  getPointCloudSpec,
  resolveActivityIndicatorVariant,
  loadActivityIndicatorVariant,
  saveActivityIndicatorVariant,
  type ActivityIndicatorVariant,
  type PointCloudShape,
  type PointCloudSpec,
} from './tokens/activityIndicator.js';
export * from './tokens/conversationWidth.js';
export * from './tokens/leftRailLayout.js';
export * from './tokens/followUpMode.js';
export * from './tokens/conversationOrgPrefs.js';
export * from './lib/safeStorage.js';
export * from './components-react/input-dock/index.js';
export {
  InspectionPod,
  InspectorFilesPane,
  InspectorVerticalRail,
  type InspectionPodProps,
  type InspectorVerticalRailProps,
  type InspectorTab,
  type FileViewMode,
  type OpenFileItem,
  type OpenFilePreviewProjection,
} from './components-react/inspector/InspectionPod.js';
export {
  filterDeliverableRows,
  matchesArtifactCategory,
  type ArtifactsCategoryFilter,
  type ArtifactsViewMode,
} from './lib/inspectorViewHelpers.js';
export {
  ContextMenu,
  type ContextMenuProps,
  type ContextMenuFolderOption,
  type ContextMenuViewProps,
} from './components-react/ContextMenu.js';
export * from './lib/globalTooltip.js';
export * from './lib/autoHideScrollbars.js';
export * from './lib/reasoningDepthScrubber.js';
export * from './utils/imagePreprocessor.js';
export * from './components-react/primitives/index.js';
export * from './components-react/patterns/index.js';
export {
  ArtifactsPane,
  mountArtifactsPane,
  type ArtifactsPaneProps,
  type ArtifactsPaneSnapshot,
  type ArtifactsPaneActions,
} from './components-react/inspector/ArtifactsPane.js';
export { StatusBar, type StatusBarProps } from './components-react/StatusBar.js';
export { Titlebar, type TitlebarProps as ReactTitlebarProps } from './components-react/Titlebar.js';
export {
  GatewayHealthPopover,
  resolveGatewayDotToneClass,
  formatGatewayHealthMeta,
  formatGatewayRouteLabel,
  type GatewayHealthPopoverProps,
  type TitlebarGatewayHealthItem,
} from './components-react/GatewayHealthPopover.js';
export { LeftRail as ReactLeftRail, type LeftRailProps as ReactLeftRailProps } from './components-react/LeftRail.js';
export { RailEntityRow, type RailEntityRowProps } from './components-react/RailEntityRow.js';
export { GroupedLeftRail, type GroupedLeftRailProps } from './components-react/GroupedLeftRail.js';
export {
  buildGroupedLeftRailModel,
  type GroupedLeftRailModel,
  type GroupedLeftRailModelInput,
  type GroupedArchivedSessionVM,
} from './components-react/groupedLeftRailModel.js';
export { NewChatDialog, type NewChatDialogProps } from './components-react/NewChatDialog.js';
export {
  resolveDefaultBotName,
  resolveInitialGroupMembers,
  resolveInitialGatewayId,
  filterProfilesForGateway,
  filterProjectsForGateway,
  makeNewChatProfileKey,
  sortNewChatProfiles,
  stabilizeNewChatProfileOrder,
  isMultiGatewayProfiles,
  resolveNewChatProfileGatewayMeta,
  hasAnyConnectedGateway,
  resolveValidProjectId,
  shouldSubmitNewChatComposerKey,
  syncDialogSelectionOnProfiles,
  toggleGroupMember,
  buildNewChatSubmitPayload,
  buildAutoGroupTitle,
  createNewChatSubmitGate,
  type NewChatMode,
  type NewChatGatewayOption,
  type NewChatProfileGatewayMeta,
  type NewChatProjectOption,
  type NewChatDialogSnapshot,
  type NewChatSubmitPayload,
  type NewChatSubmitResult,
  type NewChatDialogActions,
  type NewChatSubmitGate,
  type NewChatDraftInput,
  type NewChatBuildOutcome,
} from './components-react/newChatModel.js';
export * from './components-react/loadPhase.js';
export * from './components-react/conversation/index.js';
export { renderLeftRailHtml, type LeftRailHtmlSnapshot } from './components-react/leftRailStaticRender.js';
export { renderBotAvatar, escapeHtml } from './utils/botAvatar.js';
export {
  mountStatusBar,
  mountTitlebar,
  mountLeftRail,
  mountRightPod,
  mountNewChatDialog,
  mountInteractivePromptHost,
  mountInteractiveTopPill,
  type StatusBarSnapshot,
  type TitlebarSnapshot,
  type LeftRailSnapshot,
  type LeftRailActions,
  type RightPodSnapshot,
  type RightPodActions,
  type InteractivePromptHostSnapshot,
  type InteractiveTopPillSnapshot,
} from './components-react/mount-shell-components.js';
export * from './components-react/interactive/index.js';
export type { StatusSubjectIdentity } from './components-react/status/types.js';
export { StatusPanelGlyph } from './icons/titlebarGlyphs.js';
export {
  BrandSwiftMark,
  renderBrandSwiftHtml,
  BRAND_SPEC,
  type BrandSwiftVariant,
  type BrandSwiftMotion,
  type BrandSwiftMarkProps,
  type BrandSwiftHtmlOptions,
  type BrandSpec,
  type BrandFacet,
  type BrandFacetPart,
  type BrandVariantTransform,
} from './icons/BrandMark.js';
export { RightPodRoot } from './components-react/status/RightPodRoot.js';
export { SessionStatusPanel } from './components-react/status/SessionStatusPanel.js';
export { SubagentRow } from './components-react/status/SubagentRow.js';
export { ContextBreakdownDrawer } from './components-react/status/ContextBreakdownDrawer.js';
export { SubagentDetailView } from './components-react/status/SubagentDetailView.js';
export {
  formatDurationSecondsCompact,
  formatElapsedCompact,
  resolveTaskDurationLabel,
  tailKindLabel,
} from './components-react/status/statusFormatters.js';
export {
  AgentPresence,
  type AgentPresenceSnapshot,
  type AgentPresenceIdentitySolo,
  type AgentPresenceIdentityGroup,
} from './components-react/AgentPresence.js';
export {
  ConnectionStatusPill,
  mountConnectionStatusPill,
  type ConnectionStatusPillProps,
  type ConnectionStatusPillHandle,
  type ConnectionPillLayout,
} from './components-react/ConnectionStatusPill.js';
export * from './components-react/settings/index.js';
export { mapDirectoryErrorToCapabilityFeedback } from './components-react/settings/ProjectDirectoryPicker.js';
export { GatewayHandshakeNotice, type GatewayHandshakeNoticeProps } from './components-react/settings/GatewayHandshakeNotice.js';
export {
  DesktopOnboardingScreen,
  type DesktopOnboardingScreenProps,
  type DesktopOnboardingChromeSnapshot,
  type DesktopOnboardingPlatform,
} from './components-react/onboarding/FullscreenOnboardingScreen.js';
export {
  GatewayOnboardingFlow,
  type GatewayOnboardingFlowProps,
  type OnboardingScreenId,
} from './components-react/onboarding/GatewayOnboardingFlow.js';
export {
  mountGatewayOnboarding,
  type MountGatewayOnboardingOptions,
  type GatewayOnboardingMountHandle,
} from './components-react/onboarding/mount.js';
export * from './components-react/learning/index.js';
export * from './components-react/automation/index.js';
export * from './components-react/kanban/index.js';
export { ConfirmModal, type ConfirmModalProps } from './components-react/ConfirmModal.js';
export { getStatusBarSnapshot, getTitlebarSnapshot, mountConfirmModal, mountContextMenu, mountInspectorFilesPane, mountConversationCanvas } from './components-react/mount-shell-components.js';
export * from './components-react/mobile/index.js';
export * from './motion/index.js';


export * from './tokens/flux.js';
export * from './components-react/conversation/ConversationTrace.js';
export { replaceToolMarkup } from './components-react/conversation/toolDisclosure.js';
