import { AutomationDashboard } from '../../packages/ui/src/components-react/automation/AutomationDashboard.js';
import { automationJobKey, normalizeCronJobRow } from '../../packages/core/src/automation/cronNormalizer.js';
import { scheduleTemplates } from '../../packages/ui/src/components-react/automation/templates.js';
// Offline rendering fixture for the production settings components. No gateway or account required.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { BUILTIN_BLUEPRINTS } from '../../packages/core/src/automation/blueprintCatalog.js';
import { MobileAutomationScreen } from '../../packages/ui/src/components-react/automation/MobileAutomationScreen.js';
import { MarkdownBlock } from '../../packages/ui/src/components-react/conversation/MarkdownBlock.js';
import { InteractivePromptHost } from '../../packages/ui/src/components-react/interactive/InteractivePromptHost.js';
import { TurnGroup } from '../../packages/ui/src/components-react/conversation/TurnGroup.js';
import { renderToolCapsuleSlot } from '../../packages/ui/src/lib/middlePodHelpers.js';
import { replaceToolMarkup } from '../../packages/ui/src/components-react/conversation/toolDisclosure.js';
import { localeToAppLang, setLocale } from '../../packages/ui/src/i18n/index.js';
import { fluxAppearance, fluxSurface } from '../../packages/ui/src/tokens/flux.js';
import { MobileBotHubScreen } from '../../packages/ui/src/components-react/mobile/MobileBotHubScreen.js';
import { MobileBotSubpagePanel } from '../../packages/ui/src/components-react/mobile/MobileBotSubpage.js';
import { MobileInspectorScreen } from '../../packages/ui/src/components-react/mobile/MobileInspectorScreen.js';
import { MobileSettingsPage } from '../../packages/ui/src/components-react/mobile/MobileSettingsPage.js';
import { MobileNewChatSheet } from '../../packages/ui/src/components-react/mobile/MobileNewChatSheet.js';
import { NewChatDialog } from '../../packages/ui/src/components-react/NewChatDialog.js';
import { GatewayManageSubpage } from '../../packages/ui/src/components-react/settings/GatewayManageSubpage.js';
import { GatewayRelayAccessSubpage } from '../../packages/ui/src/components-react/settings/GatewayRelayAccessSubpage.js';
import { SettingsModal } from '../../packages/ui/src/components-react/settings/SettingsModal.js';
import { draftFromDetail } from '../../packages/core/src/profile/botManagement.js';

const params = new URLSearchParams(location.search);
const screen = params.get('screen');
const mobile = matchMedia('(max-width: 599px)').matches;
const density = mobile ? 'mobile' : 'desktop';
const dark = params.get('theme') === 'dark';
const theme = dark ? 'obsidian-gold' : 'jade-white';
const sizeScale = params.get('scale') || 'medium';
const locale = params.get('locale') || 'zh-CN';
setLocale(locale);
document.documentElement.lang = locale;
document.documentElement.dataset.theme = theme;
document.documentElement.dataset.appearance = fluxAppearance(theme);

const noop = () => {};
const url = 'https://gateway.example.test:1520';
const bound = screen === 'gateway' || screen === 'gateway-window';
const gateway = {
  id: 'lab', name: 'Studio', url, enabled: true, isDefault: true,
  status: screen === 'offline' ? 'offline' : 'connected',
  routeKind: 'lan', activeRouteKind: 'lan', routePolicy: 'auto',
  hasRelay: bound, relayOnline: bound, latencyMs: 12,
  endpoints: [{ id: 'ep1', kind: 'lan', label: 'LAN', url, enabled: true }],
  pluginUpdate: {
    installed: true, nativeManageSupported: true, phase: 'up_to_date',
    currentVersion: '0.1.11', checkedAtMs: 1,
  },
};
const slot = document.getElementById('root');
function ProjectSettings() {
  const [selected, select] = React.useState(gateway.id);
  const auth = screen === 'gateways';
  return <MobileSettingsPage open subpage={auth ? 'gateway' : 'projects'} appearancePref={dark ? 'dark' : 'light'}
    snapshot={{
      gateway, gateways: [{ ...gateway, status: auth ? 'auth_error' : gateway.status },
        { ...gateway, id: 'work', name: 'Work', isDefault: false, url: 'https://work.example.test' }],
      selectedGatewayId: selected, theme, fontPrefs: { sizeScale }, busy: false,
      providerViews: { status: 'ready', data: [] },
      projects: { status: 'ready', data: [{ id: 'sample', name: 'Sample', path: '/workspace/sample' }] },
    }}
    settingsActions={{ onSelectSettingsGateway: select, onAddGateway: noop, onRefreshProjects: noop, onCreateProject: noop, onDeleteProject: noop, onConnectGatewayInstance: noop }}
    onClose={noop} onSelectSubpage={noop} onSetAppearancePreference={noop}
  />;
}
function DesktopPreferences() {
  const [prefs, setPrefs] = React.useState({
    locale: localeToAppLang(locale), presenceLayout: 'stage', followUpMode: 'steer',
    fontPrefs: { sizeScale, uiFont: 'inter', monoFont: 'jetbrains-mono' }, conversationWidth: 'wide',
  });
  const set = key => value => setPrefs(prev => ({ ...prev, [key]: value }));
  return <SettingsModal snapshot={{ ...prefs, section: screen, isOpen: true, theme, gateway, gateways: [gateway] }} actions={{
    onClose: noop, onSelectSection: noop, onLocaleChange: set('locale'),
    onPresenceLayoutChange: set('presenceLayout'), onFollowUpModeChange: set('followUpMode'),
    onFontPrefsChange: set('fontPrefs'), onConversationWidthChange: set('conversationWidth'),
  }} />;
}

function GatewayDetail() {
  const [current, update] = React.useState({
    ...gateway, name: 'Studio Mac', version: '0.22.5', isDefault: false,
    relayInstanceId: screen === 'gateway-window' ? 'studio-relay' : undefined,
  });
  const [open, setOpen] = React.useState(true);
  const patch = changes => update(prev => ({ ...prev, ...changes }));
  const actions = {
    onClose: () => setOpen(false),
    onStartDirectRelayInstall: noop, onCheckGatewayPluginUpdate: noop,
    onUpdateGateway: async (_, { routePolicy, name }) => {
      patch({ routePolicy, name });
      return { ok: true };
    },
    onSetDefaultGateway: async () => { patch({ isDefault: true }); return { ok: true }; },
    onToggleGatewayEnabled: async (_, enabled) => patch({ enabled, status: enabled ? 'connected' : 'disabled' }),
    onDisconnectGatewayInstance: () => patch({ status: 'offline' }),
    onConnectGatewayInstance: async () => patch({ status: 'connected' }),
    onReprobeGatewayRoutes: async () => false,
  };
  if (screen === 'gateway-window') {
    const other = { ...gateway, id: 'office', name: 'Office', url: 'https://office.example.test', isDefault: !current.isDefault };
    return <SettingsModal actions={actions} snapshot={{
      isOpen: open, section: 'gateway', theme, gateway: current, gateways: [current, other],
      selectedGatewayId: current.id, relayAccount: { status: 'signed_in', instances: [] },
    }} />;
  }
  return <GatewayManageSubpage gateway={current} cloudSignedIn hideBackHeader={mobile} mobileSheet={mobile}
    showDefaultOption onBack={noop} onBindRelay={noop} onOpenCloudLogin={noop} actions={actions} />;
}
function ProviderPreview() {
  const [selected, select] = React.useState('lab');
  React.useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.appearance = fluxAppearance(theme);
    root.dataset.fluxDensity = density;
    for (const [name, value] of Object.entries(fluxSurface(theme, density, sizeScale))) {
      root.style.setProperty(name, value);
    }
  }, []);
  const bots = ['Atlas','Pixel','Echo','Nova'].map(displayName => ({profile:displayName.toLowerCase(),displayName}));
  const data = [
    ['openai-codex','ChatGPT','Plus',1,['gpt-5.2','gpt-5.2-codex','gpt-5.1','gpt-5-mini']],
    ['gemini','Gemini','Google AI Pro',4,['gemini-3-pro','gemini-3-flash','gemini-2.5-pro']],
    ['studio','Studio API','',3,['studio-large','studio-small','studio-code']],
    ['openai','OpenAI','',2,['gpt-5.2','gpt-4.1','gpt-4o','o3']],
    ['inference',locale === 'zh-CN' ? '推理服务' : 'Self-hosted inference and development gateway', '',2,['local-1','local-2']],
    ['local','Local Lab','',1,['local-preview','research']],
  ].map(([id,name,detail,count,models]) => ({
    id, key:id, name, detail, models, kind:detail ? 'subscription':'custom',
    availability:count > 1 ? 'active':'ready', logoutProfiles:['atlas'],
    agents:bots.map((bot,i) => ({...bot, models:i<count ? models:[],
      state:screen==='provider-error' && i===2 ? 'error' : i<count ? i===0 && !detail ? 'active':'ready' : 'absent',
      subscription: detail ? {id,name,loggedIn:i<count,flow:'device_code',inherited:i>0 && i<count}:undefined,
    })),
  }));
  const snapshot = {
    isOpen:true,section:'providers',theme,locale,fontPrefs:{sizeScale},bots,scopedProfile:'atlas',
    gateway, gateways:[gateway,{...gateway,name:'Work',id:'work',isDefault:false}],selectedGatewayId:selected,
    providerViews:{status:'ready',data}, subscriptionCatalog:{status:'ready',data:data.slice(0,2).map(v=>({
      ...v.agents[0].subscription, targets:v.agents.map(a=>({profile:a.profile,row:a.subscription})),
    }))},
  };
  const actions = {onClose:noop,onSelectSection:noop,onSelectSettingsGateway:select,onReloadProviders:noop,
    bindSubscription:target=>({
      onStartLogin: async () => ({ok:true,userCode:target.profile,sessionId:'preview',verificationUrl:'https://example.test',flow:'device_code'}),
      onPollLogin:async()=>({status:'pending'}),onCancelLogin:noop,onReloadProviders:noop,
    }),
  };
  return mobile ? <MobileSettingsPage open subpage="providers" appearancePref={dark?'dark':'light'} snapshot={snapshot}
    onClose={noop} onSelectSubpage={noop} onSetAppearancePreference={noop} settingsActions={actions} />
    : <SettingsModal snapshot={snapshot} actions={actions} />;
}
function BotPreview({ mode }) {
  const en = locale === 'en-US';
  const gateways = [
    { ...gateway, id: 'gw-studio', name: 'Studio', status: 'connected', isDefault: true, latencyMs: 12 },
    { ...gateway, id: 'gw-home', name: 'Home', url: 'https://home.example.test', status: 'connected', isDefault: false, latencyMs: 18 },
    { ...gateway, id: 'gw-lab', name: 'Lab', url: 'https://lab.example.test', status: 'offline', isDefault: false, latencyMs: 0 },
  ];
  const makeDetail = (id, name, desc, model, provider, isDefault) => ({
    id, displayName: name, description: desc, model, provider,
    soul: en
      ? 'You are Pixel, a crisp interface design partner.\n\n- Keep visual hierarchy calm and token-driven.\n- Verify narrow viewports and dark mode.'
      : '你是 Pixel，专注 Flux Design System 2.0 的界面设计与走查伙伴。\n\n- 优先复用公共原语与语义 Token。\n- 检查窄屏、深浅双主题与可达性热区。',
    isDefault, avatar: '',
    toolsets: {
      authoritative: true,
      rows: [
        { id: 'terminal', label: en ? 'Terminal' : '终端', description: en ? 'Run shell commands inside the workspace' : '在网关工作区执行命令', enabled: true, toolCount: 4 },
        { id: 'browser', label: en ? 'Browser' : '浏览器', description: en ? 'Inspect web pages and screenshots' : '打开网页检查与截图', enabled: false, toolCount: 8 },
      ],
    },
    skills: {
      authoritative: true,
      rows: [
        { id: 'design-review', label: 'design-review', description: en ? 'Audit DS 2.0 spacing and token usage' : '审查 DS 2.0 间距、层次与 Token 一致性', enabled: true },
        { id: 'accessibility', label: 'accessibility', description: en ? 'Check contrast and 44px touch targets' : '检查对比度与 44px 移动触控热区', enabled: false },
      ],
    },
    mcpServers: {
      authoritative: true,
      rows: [
        { id: 'figma', label: 'Figma', description: en ? 'Read design frames and tokens' : '读取设计稿画板与语义变量', enabled: true, online: true, transport: 'http', toolCount: 3 },
        { id: 'github', label: 'GitHub', description: en ? 'Search PRs and repository issues' : '检索仓库 PR 与工单记录', enabled: false, online: false, transport: 'stdio', toolCount: 5 },
      ],
    },
  });
  const detailsByKey = {
    'gw-studio\0pixel': makeDetail('pixel', 'Pixel', en ? 'Design system & UI review partner' : '负责界面设计、交互原型与视觉走查', 'claude-sonnet-4-5', 'anthropic', true),
    'gw-studio\0mori': makeDetail('mori', 'Mori', en ? 'Knowledge base & release notes' : '整理知识库与发版说明', 'gemini-3-pro', 'google', false),
    'gw-home\0pixel': makeDetail('pixel', 'Pixel', en ? 'Home lab assistant' : '家庭网关相册与笔记助手', 'gpt-5.2', 'openai', false),
  };
  const [selectedGwId, setSelectedGwId] = React.useState('gw-studio');
  const [activeBotId, setActiveBotId] = React.useState('pixel');
  const [draftsByKey, setDraftsByKey] = React.useState({});
  const [subpage, setSubpage] = React.useState(null);
  const currentKey = `${selectedGwId}\0${activeBotId}`;
  const currentGw = gateways.find((g) => g.id === selectedGwId) || gateways[0];
  const activeDetail = currentGw.status === 'connected' ? detailsByKey[currentKey] : undefined;
  const activeDraft = draftsByKey[currentKey];
  const directory = [
    { id: 'pixel', gatewayId: 'gw-studio', displayName: 'Pixel', description: detailsByKey['gw-studio\0pixel'].description, model: 'claude-sonnet-4-5', isDefault: true, hasDraft: Boolean(draftsByKey['gw-studio\0pixel']) },
    { id: 'mori', gatewayId: 'gw-studio', displayName: 'Mori', description: detailsByKey['gw-studio\0mori'].description, model: 'gemini-3-pro', isDefault: false, hasDraft: Boolean(draftsByKey['gw-studio\0mori']) },
    { id: 'pixel', gatewayId: 'gw-home', displayName: 'Pixel', description: detailsByKey['gw-home\0pixel'].description, model: 'gpt-5.2', isDefault: false, hasDraft: Boolean(draftsByKey['gw-home\0pixel']) },
    { id: 'atlas', gatewayId: 'gw-lab', displayName: 'Atlas Research', description: en ? 'Offline research node' : '离线实验记录分析节点', model: 'gpt-5.2', isDefault: false, hasDraft: false },
    { id: 'nova', gatewayId: 'gw-studio', displayName: 'Nova', description: en ? 'Release & changelog assistant' : '发版日志助手', model: 'claude-sonnet-4-5', isDefault: false, hasDraft: false },
    { id: 'kestrel', gatewayId: 'gw-studio', displayName: 'Kestrel', description: en ? 'Code review partner' : '代码审查伙伴', model: 'gpt-5.2', isDefault: false, hasDraft: false },
    { id: 'lumen', gatewayId: 'gw-home', displayName: 'Lumen', description: en ? 'Reading digest' : '阅读摘要助手', model: 'gemini-3-pro', isDefault: false, hasDraft: false },
    { id: 'orion', gatewayId: 'gw-home', displayName: 'Orion', description: en ? 'Automation monitor' : '定时任务巡检', model: 'claude-sonnet-4-5', isDefault: false, hasDraft: false },
    { id: 'zephyr', gatewayId: 'gw-studio', displayName: 'Zephyr', description: en ? 'Doc translator' : '多语文档校对', model: 'gpt-5.2', isDefault: false, hasDraft: false },
  ];
  const roster = directory.filter((r) => r.gatewayId === selectedGwId);
  const availableModels = [
    { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', provider: 'anthropic', providerName: 'Anthropic' },
    { id: 'gpt-5.2', name: 'GPT-5.2', provider: 'openai', providerName: 'OpenAI' },
    { id: 'gemini-3-pro', name: 'Gemini 3 Pro', provider: 'google', providerName: 'Google' },
  ];
  const learningGraph = {
    profile: activeBotId, source: 'rest-graph',
    nodes: [
      { id: 'memory:ds2', kind: 'memory', label: en ? 'DS 2.0 visual tokens' : 'DS 2.0 语义 Token 约定', summary: en ? 'Use fluxSurface and semantic tokens only' : '所有表面与边框仅使用语义 Token', category: 'memory' },
      { id: 'skill:design-review', kind: 'skill', label: 'design-review', summary: en ? 'Audit spacing and hierarchy' : '界面层级与间距走查技能', category: 'skill' },
    ],
    edges: [{ source: 'memory:ds2', target: 'skill:design-review', kind: 'uses' }],
    summary: [], totalSkills: 1, totalMemories: 1, totalSkillLinks: 1, axisStart: '', axisEnd: '',
  };
  const snapshot = {
    isOpen: true, section: 'agents', theme, locale: localeToAppLang(locale), fontPrefs: { sizeScale },
    gateway: currentGw, gateways, selectedGatewayId: selectedGwId,
    botDirectory: directory,
    learningState: { status: 'ready', profile: activeBotId, graph: learningGraph },
    learningDetail: { status: 'ready', id: 'memory:ds2', kind: 'memory', label: learningGraph.nodes[0].label, content: en ? 'All surfaces and borders must reference semantic tokens.' : '所有表面、边框与状态色必须严格引用语义 Token。', profile: activeBotId },
    botManagement: {
      status: { status: 'idle', activeBotId },
      roster, activeBotId, activeDetail, activeDraft, availableModels, isBusy: false,
      wizard: { open: false, draft: { mode: 'blank', name: '', displayName: '', description: '', model: '', provider: '', cloneFrom: '', cloneChannels: false, mirrorCredentials: false }, busy: false },
      exitPrompt: null,
    },
  };
  const actions = {
    onClose: noop, onSelectSection: noop, onSelectSettingsGateway: setSelectedGwId,
    onSelectBotSettle: (id, gwId, opts) => {
      if (!opts?.keepDraft) {
        setDraftsByKey((prev) => { const next = { ...prev }; delete next[currentKey]; return next; });
      }
      if (gwId) setSelectedGwId(gwId);
      setActiveBotId(id);
    },
    onBotDraftChange: (id, patch) => {
      const k = `${selectedGwId}\0${id}`;
      const base = draftsByKey[k] || (activeDetail ? draftFromDetail(activeDetail) : null);
      if (base) setDraftsByKey((prev) => ({ ...prev, [k]: { ...base, ...patch } }));
    },
    onResetBotDraft: (id) => {
      const k = `${selectedGwId}\0${id}`;
      setDraftsByKey((prev) => { const next = { ...prev }; delete next[k]; return next; });
    },
    onSaveBotConfig: async (id) => {
      const k = `${selectedGwId}\0${id}`;
      setDraftsByKey((prev) => { const next = { ...prev }; delete next[k]; return next; });
      return { ok: true };
    },
    onOpenBotWizard: noop, onCloseBotWizard: noop, onBotWizardDraftChange: noop, onSubmitBotWizard: async () => ({ ok: true }),
    onRetryBotList: noop, onCopy: async () => true, onNotify: noop,
    onConnectGatewayInstance: async () => {},
    onLoadLearningGraph: noop, onLoadLearningDetail: noop,
    onInspectSkill: async (name) => ({ ok: true, name, content: `# ${name}\n\n${en ? 'Skill documentation preview.' : '技能说明预览文档。'}` }),
    onTestMcpServer: async () => ({ ok: true, tools: [{ name: 'get_design_context', description: en ? 'Fetch node styles' : '读取节点样式' }], prompts: 0, resources: 0, oauthNeeded: false }),
    onRemoveMcpServer: async () => ({ ok: true }),
  };
  if (mode === 'desktop') {
    return <SettingsModal snapshot={snapshot} actions={actions} />;
  }
  return (
    <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'var(--background)' }}>
      {subpage ? (
        <MobileBotSubpagePanel
          subpage={subpage}
          settingsSnapshot={snapshot}
          settingsActions={actions}
          onBack={() => setSubpage(null)}
          onOpenBotChat={noop}
          onOpenProviders={noop}
          onOpenGateway={noop}
        />
      ) : (
        <MobileBotHubScreen
          allProfiles={roster.map((r) => ({ name: r.id, displayName: r.displayName, gatewayId: r.gatewayId, description: r.description, isDefault: r.isDefault }))}
          activeBotName={activeBotId}
          gatewayConnected={currentGw.status === 'connected'}
          connectionPhase={currentGw.status === 'connected' ? 'connected' : 'offline'}
          settingsSnapshot={snapshot}
          modelDetails={[]}
          onSelectBotSubpage={setSubpage}
          onOpenBotChat={noop}
          onOpenSettingsGateway={noop}
          onOpenBotAutomation={noop}
          onBackToChats={noop}
          botCronCount={2}
          settingsActions={actions}
        />
      )}
    </div>
  );
}
function NewChatPreview() {
  const [open, setOpen] = React.useState(true);
  const [step, setStep] = React.useState('compose');
  const [members, setMembers] = React.useState([]);
  const [name, setName] = React.useState('');
  const [bot, setBot] = React.useState('default');
  const [gateway, setGateway] = React.useState(screen === 'new-chat-ten' ? 'studio' : '');
  const [group, setGroup] = React.useState(false);
  const [project, setProject] = React.useState('');
  const en = locale === 'en-US';
  const offline = screen === 'new-chat-offline';
  const profiles = [
    { name: 'default', isDefault: true, displayName: 'Atlas', description: en ? 'Research, planning and writing' : '整理资料、规划任务与撰写文档' },
    { name: 'pixel', displayName: 'Pixel', description: en ? 'Interface design and prototyping' : '界面设计与原型制作' },
    { name: 'echo', displayName: 'Echo', description: en ? 'Code review and debugging' : '代码审查与问题排查' },
  ];
  const longNames = screen === 'new-chat-long';
  if (screen === 'new-chat-ten' || longNames) {
    for (const [id, zh, english] of [
      ['Beacon', '跟踪产品动态和行业趋势', 'Product and industry trends'],
      ['Iris', '图片分析与视觉创意', 'Image analysis and visual ideas'],
      ['Luna', '多语言翻译与润色', 'Translation and copy editing'],
      ['Nova', '处理表格与分析数据', 'Spreadsheets and data analysis'],
      ['Orbit', '拆解目标与安排计划', 'Goal setting and planning'],
      ['Sage', '检索资料与核对来源', 'Research and fact checking'],
      ['Zen', '整理会议纪要和待办', 'Meeting notes and follow-ups'],
    ]) profiles.push({ name: id.toLowerCase(), displayName: id, description: en ? english : zh });
  }
  const gateways = longNames ? [
    { id: 'studio', label: 'International Studio', connected: true },
    { id: 'remote', label: 'fn', connected: true },
  ] : screen === 'new-chat-ten' ? [{ id: 'studio', label: 'Studio', connected: true }] : [];
  if (longNames) {
    profiles.forEach((profile, i) => {
      profile.gatewayId = gateways[i % 2].id;
      if (i === 0 || i === 3) profile.displayName = 'International Studio · Product Research · ' + profile.displayName;
      if (i === 1) profile.description = en ? 'Product design and prototyping for mobile apps and desktop tools' : '负责移动端和桌面端的界面设计与交互原型制作';
    });
  } else if (screen === 'new-chat-ten') {
    profiles.forEach(profile => { profile.gatewayId = 'studio'; });
  }
  const selectGateway = gw => {
    if (gw === undefined || gw === gateway) return;
    setGateway(gw);
    setProject('');
    setMembers([]);
  };
  const projects = screen === 'new-chat-empty' ? [] : [{ id: 'studio', name: 'Studio', path: '/workspace/studio' }];
  const close = () => setOpen(false);
  if (!mobile) return <NewChatDialog snapshot={{ isOpen: open, initialMode: 'solo', profiles, projects,
    selectedProfile: bot, gateways, gatewayConnected: !offline }} actions={{ onClose: close,
    onSubmit: () => ({ ok: false, error: en ? 'Connection interrupted. Please try again.' : '连接中断，请重试。' }) }} />;
  return <MobileNewChatSheet open={open} step={step} onClose={close}
    onSetStep={next => { setStep(next); if (next === 'group-members' && members.length >= 2) setGroup(true); }}
    targetKind={group ? 'group' : 'bot'} targetBot={bot} allProfiles={profiles} gateways={gateways} selectedGatewayId={gateway}
    groupMembers={members} groupName={name} onSetGroupName={setName}
    onSetGroupMembers={(next, gw) => {
      selectGateway(gw);
      setMembers(next);
      if (next.length >= 2) setGroup(true);
    }}
    onSelectBot={(id, gw) => {
      setBot(id);
      setGroup(false);
      selectGateway(gw);
    }} projects={projects}
    selectedProjectId={project} onSelectProject={setProject} gatewayConnected={!offline}
    stats={{ pluginsCount: 3, mcpCount: 2, skillsCount: 12 }} attachments={[]}
    selectedModel="studio" availableModels={['studio']} modelDetails={[]} onSelectModel={noop}
    onOpenAttachmentPicker={noop} onRemoveAttachment={noop} onSubmitFirstMessage={close} />;
}

if (['new-chat', 'new-chat-offline', 'new-chat-ten', 'new-chat-long', 'new-chat-empty'].includes(screen)) {
  const root = document.documentElement;
  for (const [key, value] of Object.entries(fluxSurface(theme, density, sizeScale))) root.style.setProperty(key, value);
  root.dataset.appearance = fluxAppearance(theme);
  root.dataset.fluxDensity = density;
  document.body.style.background = 'var(--background)';
  createRoot(slot).render(<NewChatPreview />);
} else if (screen?.startsWith('dock-')) {
  const en = locale === 'en-US';
  const prompts = {
    'dock-command': { kind: 'approval', toolName: 'terminal', command: 'npm run build --workspace @hermes-flux/ui',
      choices: ['once', 'session', 'workspace_session', 'always', 'deny'] },
    'dock-diff': { kind: 'approval', toolName: 'patch', smartDenied: true, choices: ['once', 'deny'],
      edit: {file_path: 'scripts/release.ts', diff: "-const target = 'local';\n+const target = 'staging';"} },
    'dock-questions': { kind: 'clarify', lockedAnswers: {}, questions: [
      {qid: 'target', question: en ? 'Which deployment environment should we verify before proceeding?' : '这次发布要先部署到哪个环境？',
        choices: en ? ['Staging', 'Production', 'Only verify the local workspace'] : ['预发布环境', '生产环境', '仅本地验证']},
      {qid: 'checks', question: en ? 'Which checks should we run?' : '需要执行哪些检查？', multi_select: true,
        choices: en ? ['Unit tests','End-to-end tests','Build'] : ['单元测试','端到端测试','构建检查']},
    ] },
    'dock-error': { kind: 'approval', toolName: 'terminal', command: 'npm run build --workspace @hermes-flux/ui',
      errorMessage: en ? 'The gateway did not respond. Try again.' : '网关暂时无响应，请重试。', choices: ['once','deny'] },
  };
  createRoot(slot).render(<div data-flux-island="" data-flux-density={density} data-variant={fluxAppearance(theme)}
    style={{ ...fluxSurface(theme, density, sizeScale), background:'var(--background)', color:'var(--foreground)',
      padding:mobile ? 12 : 32, display:'grid', alignItems:'center', minHeight:'100dvh' }}>
    <div style={{width:'100%',maxWidth:740, minWidth:0,margin:'auto'}}>
      <InteractivePromptHost surface={mobile ? 'mobile-dock':'desktop-dock'}
        prompts={[{canonicalKey:screen, createdAtMs:1, status:'open', ...prompts[screen]}]} onReply={async () => false} />
    </div>
  </div>);
} else if (screen?.startsWith('automation-')) {
  const en = locale === 'en-US';
  const job = { ...normalizeCronJobRow({
    id:'sample', icon:'sun', profile:'default', name:en?'Daily morning briefing':'每日晨报汇总', schedule:'0 8 * * 1-5',
    prompt:en?'Summarize open pull requests, meetings and urgent mail.':'梳理今日日程、GitHub 待审 PR 与紧急邮件，生成不超过 8 点的晨报摘要。如存在会议冲突或截止提醒请置顶标出。',
    enabled:true, timezone:'Asia/Shanghai', deliver:'local,telegram,discord:#daily-brief', skills:['email-inbox-triage'],
    next_run_at:'2026-12-28T08:00:00', failure_deliver:'email',
    enabled_toolsets:['web','gmail','calendar'], model:'gpt-5', provider:'openai', pinned:true,
    reasoning_effort:'medium', catch_up:true, grace_minutes:15, wrap_response:false, continuity:true, workdir:'~/reports',
  }), gatewayId:gateway.id };
  const snapshot = { isOpen:true,
    activeTab: 'jobs', profiles: [{ id: 'default', name: 'default', displayName: 'Default Bot' }],
    jobsState: { status: 'ready', data: [job] }, runStatesByJobId: {}, pendingJobIds: [],
    blueprintsState: { status: 'ready', data: BUILTIN_BLUEPRINTS },
    gatewayConnected: true, gateways: [{...gateway,name:'Studio Local'}], profileFilter: 'all',
  };
  const overlay = screen === 'automation-launch' ? { kind: 'launch', blueprint: scheduleTemplates()[0] }
    : screen === 'automation-create' ? { kind: 'create' } : screen === 'automation-list' ? null : { kind: 'detail', jobKey: automationJobKey(job) };
  // The overlay resolves its portal host during render, before React mounts children.
  slot.className = 'm-shell';
  slot.dataset.fluxIsland = '';
  slot.dataset.fluxDensity = 'mobile';
  slot.dataset.variant = fluxAppearance(theme);
  for (const [name, value] of Object.entries(fluxSurface(theme, density, sizeScale))) {
    slot.style.setProperty(name, value);
  }
  const actions = {onRefresh:noop, onNotify:noop, onClose:noop, onSelectProfileFilter:noop,
    readOptions:async kind=>kind==='runs' ? [1,2].map(id=>({id:String(id),status:'ok',time:new Date(2026,11,26-id,8).getTime(),duration:id===1?14200:12800,name:'Brief',delivery:'delivered'})) :
      [{id:'email-inbox-triage',name:'email-inbox-triage'},{id:'arxiv',name:'arxiv'}],
  };
  function AutomationPreview(){
    const [page,change]=React.useState(overlay);
    return mobile?<MobileAutomationScreen snapshot={snapshot} actions={actions} overlay={page}
      onChangeOverlay={change} onOpenSettingsGateway={noop} />:<AutomationDashboard snapshot={snapshot} actions={actions}/>;
  }
  if(!mobile){ slot.className=''; slot.style.height='100vh'; }
  createRoot(slot).render(<AutomationPreview/>);
} else if (screen === 'code-block') {
  const logs = [
    '15:22:49  WARN gateway token mint failed: control plane request timed out while waiting for the upstream response after 30000 ms',
    '15:39:09  WARN initial authorized devices sync failed: control plane temporarily unavailable',
  ];
  const content = ['~~~', ...logs, '~~~', '', '~~~sh', 'npm run build', '~~~'].join('\n');
  createRoot(slot).render(<div data-flux-island="" data-flux-density={density} data-variant={fluxAppearance(theme)}
    className={mobile ? 'm-shell' : undefined}
    style={{ '--chat-text-code': '12px', '--chat-text-code-lh': '18px', ...fluxSurface(theme, density, sizeScale),
      background: 'var(--card)', color: 'var(--foreground)', padding: 16 }}>
    <div id="conversation-stream" style={{ maxWidth: 760, margin: 'auto', width: '100%' }}>
      <MarkdownBlock content={content} className="conv-message__body" anchorId="demo-code" />
    </div>
  </div>);
} else if (screen === 'turn-trace' || screen === 'turn-history') {
  const en = locale === 'en-US';
  const thoughts = en
    ? ['Read the shared connection metrics.', 'Check whether the delay repeats.', 'Order the events by timestamp.\n\nThe adapter was ready after five seconds. The handshake took another 300 ms.', 'Compare connection timings across all recorded attempts and check the slowest stage.']
    : ['查看共享指标库中的连接记录。', '检查慢连接能否稳定复现。', '按时间顺序整理连接日志。\n\n适配器在 5 秒后就绪，随后用 0.3 秒完成握手。', '对比各阶段耗时，定位连接延迟。'];
  const messages = thoughts.map((thought, i) => ({ id: 'step-' + i, role: 'assistant', content: '', thought, thoughtDurationMs: 2150 }));
  const toolCalls = ['read_file','execute_shell','search_files'].map((name, i) => ({
    id: 'item-' + i, name, status: dark && i === 2 ? 'failed' : 'completed',
    args: ['gateway.log','sqlite3 metrics.db','adapter connected'][i],
    durationMs: [200,800,400][i], output: dark && i === 2 ? 'Permission denied' : 'OK',
  }));
  // Match gateway replay: each call lives on the same history row as its thought.
  toolCalls.forEach((call, i) => { messages[i].toolCalls = [call]; });
  if (screen === 'turn-history') {
    messages.length = 0;
    for (let i = 0; i < 84; i++) {
      messages.push({
        id: 'step-' + i, role: 'assistant', content: '', thought: thoughts[i % thoughts.length],
        toolCalls: [{ ...toolCalls[1], id: 'item-' + i, args: 'inspect-log --entry ' + i }],
      });
    }
  }
  createRoot(slot).render(<div data-flux-island="" data-flux-density={density} data-variant={fluxAppearance(theme)}
    className={mobile ? 'm-shell' : 'flux-body-container'}
    style={{ ...fluxSurface(theme, density, sizeScale), background: 'var(--card)', color: 'var(--foreground)',
      '--chat-text-meta': 'var(--fs-action)', '--chat-text-micro': 'var(--fs-aux)', padding: 16 }}>
    <div id="conversation-stream" style={{ maxWidth: 840, margin: 'auto' }}>
      <TurnGroup messages={messages} mode="scratchpad" compactTrace={mobile} isLastTurn isStreaming={false}/>
    </div>
  </div>);
} else if (screen === 'tools') {
  // Use the same static markup and patch path as the desktop stream writer.
  for (const [name, value] of Object.entries(fluxSurface(theme, 'desktop'))) slot.style.setProperty(name, value);
  slot.setAttribute('data-flux-island', '');
  window.patchTools = toolCalls => replaceToolMarkup(slot, renderToolCapsuleSlot({ content: '', toolCalls }));
} else if (screen === 'bot-desktop' || screen === 'bot-mobile') {
  if (screen === 'bot-mobile') {
    slot.className = 'm-shell';
    slot.dataset.fluxIsland = '';
    slot.dataset.fluxDensity = 'mobile';
    slot.dataset.variant = fluxAppearance(theme);
    for (const [name, value] of Object.entries(fluxSurface(theme, 'mobile', sizeScale))) {
      slot.style.setProperty(name, value);
    }
  }
  createRoot(slot).render(<BotPreview mode={screen === 'bot-desktop' ? 'desktop' : 'mobile'} />);
} else if (screen === 'mobile-inspector-subagents') {
  function MobileInspectorSubagentsPreview() {
    const [tab, setTab] = React.useState('subagents');
    const [detailId, setDetailId] = React.useState(null);
    const now = Date.now();
    const tasks = [
      { subagentId: 'sub-run-1', parentSessionId: 'sess-1', goal: locale === 'zh-CN' ? '核对移动端按钮与安全区规范并输出差异清单' : 'Audit mobile button heights, safe areas, and touch targets', lifecycleStatus: 'running', phaseHint: 'tool', source: 'live_event', toolCount: 4, lastTool: 'read_file', filesRead: ['docs/design-system/buttons.md'], filesWritten: ['packages/ui/src/components-react/status/SubagentRow.tsx'], startedAt: now - 42000, updatedAt: now, targetProfile: 'default', taskTitle: 'Audit', status: 'running', progressPercent: 60, currentActionText: 'read_file: buttons.md', tokensInput: 12400, tokensOutput: 1850 },
      { subagentId: 'deleg:syn:0', parentSessionId: 'sess-1', goal: locale === 'zh-CN' ? '排队等待分配 ID 的并发核验任务' : 'Queued verification awaiting server ID', lifecycleStatus: 'queued', phaseHint: 'idle', source: 'live_event', toolCount: 0, startedAt: now - 8000, updatedAt: now, targetProfile: 'default', taskTitle: 'Queued', status: 'queued', progressPercent: 0 },
      { subagentId: 'sub-done-1', parentSessionId: 'sess-1', goal: locale === 'zh-CN' ? '校验 17 语言词典与占位符一致性' : 'Verify 17-locale dictionary key parity', lifecycleStatus: 'completed', phaseHint: 'idle', source: 'subagent_list', toolCount: 2, summary: locale === 'zh-CN' ? '17 套语言词典已全部对齐，无缺失占位符。' : 'All 17 locales aligned with matching placeholders.', durationSeconds: 28, startedAt: now - 120000, updatedAt: now - 92000, completedAt: now - 92000, targetProfile: 'default', taskTitle: 'i18n', status: 'completed', progressPercent: 100 },
      { subagentId: 'sub-fail-1', parentSessionId: 'sess-1', goal: locale === 'zh-CN' ? '读取远端日志流失败示例' : 'Remote log tail fetch timeout sample', lifecycleStatus: 'failed', phaseHint: 'idle', source: 'subagent_list', toolCount: 1, error: 'Timeout after 30s', durationSeconds: 30, startedAt: now - 180000, updatedAt: now - 150000, completedAt: now - 150000, targetProfile: 'default', taskTitle: 'Fail', status: 'failed', progressPercent: 20 },
    ];
    const selected = detailId ? tasks.find((t) => t.subagentId === detailId) || null : null;
    const status = {
      rightPodMode: selected ? { kind: 'subagent', subagentId: selected.subagentId, returnTo: 'status' } : { kind: 'status' },
      conversationMode: 'scratchpad', isStreaming: true, isFullscreen: false,
      subject: { kind: 'agent', name: 'Hermes', profileName: 'default' }, activeScopeKey: 'session:sess-1', scope: null, effectiveCompressionRatio: null,
      subagents: tasks, selectedSubagent: selected,
      selectedTranscript: selected ? { status: 'degraded_tail', rows: [], nextCursor: null, running: selected.lifecycleStatus === 'running', available: false, transcriptUnsupported: true, updatedAt: now } : null,
      selectedLogs: selected ? [{ seq: 1, timestamp: now - 3000, kind: 'tool_call', text: 'read_file docs/design-system/buttons.md' }, { seq: 2, timestamp: now - 1000, kind: 'stdout', text: locale === 'zh-CN' ? '已检查 32px 描边高度与 44px 触控热区' : 'Verified 32px visible height and 44px hit area' }] : [],
      selectedMessages: [], locale,
      listSyncError: locale === 'zh-CN' ? '部分历史状态同步延迟，已展示本地缓存' : 'Partial sync delay; showing cached state',
    };
    return (
      <div data-flux-island="" data-flux-density="mobile" data-variant={fluxAppearance(theme)} className="m-shell" style={{ ...fluxSurface(theme, 'mobile', sizeScale), position: 'relative', height: '100vh', overflow: 'hidden' }}>
        <div className="m-shell__main">
          <div className="m-shell__track" style={{ transform: 'translate3d(-66.666667%, 0, 0)', transition: 'none' }}>
            <div className="m-pane" />
            <div className="m-pane" />
            <MobileInspectorScreen
              activeFocus={{ type: 'session', sessionId: 'sess-1' }} activeTab={tab} subagentDetailOpen={Boolean(selected)} subagentStatus={status}
              readerOpen={false} readerItem={null} artifacts={[{ id: 'a1', name: 'report.md', type: 'MD', kind: 'markdown', path: '/out/report.md', size: '4 KB' }]}
              gitDiffs={[]} openFiles={[]} fileTreeState={{ status: 'ready', nodes: [], rootPath: '' }} fileTreeExpandedPaths={[]} fileTreeFilterQuery="" activeFilePath="" groupMembers={[]}
              onSelectTab={setTab} onOpenSubagent={setDetailId} onCloseSubagentDetail={() => setDetailId(null)} onInterruptSubagent={noop} onSteerSubagent={async () => true}
              onCopySubagentText={async () => true} onQuoteSubagentToMain={noop} onOpenSubagentFile={noop} onOpenItem={noop} onCloseReader={noop} onCopyText={noop}
              onLoadFileTree={noop} onToggleFileTreeDir={noop} onFilterFileTree={noop} onOpenWorkspaceFile={noop} onDownloadInspectorFile={noop}
            />
          </div>
        </div>
      </div>
    );
  }
  createRoot(slot).render(<MobileInspectorSubagentsPreview />);
} else if (screen === 'relay-access') {
  const relayInstances = [
    { instanceId: 'inst_1', hostname: 'mac-studio', displayName: 'Studio Mac', gwPubKeyHex: 'a'.repeat(64), hasRelay: true, relayEnabled: true, online: true, activePopId: 'p1', activePopRegion: 'Tokyo', activePopHealthy: true, deviceCount: 1 },
    { instanceId: 'inst_2', hostname: 'home-nas', displayName: 'Home NAS', gwPubKeyHex: 'b'.repeat(64), hasRelay: true, relayEnabled: true, online: false, activePopId: null, activePopRegion: null, activePopHealthy: false, deviceCount: 1 },
    { instanceId: 'inst_3', hostname: 'lab-node', displayName: 'Lab Node', gwPubKeyHex: 'c'.repeat(64), hasRelay: true, relayEnabled: false, online: false, activePopId: null, activePopRegion: null, activePopHealthy: false, deviceCount: 0, endpoints: [{ id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.50:9119', enabled: true }] },
  ];
  const relayAccount = { status: 'signed_in', email: 'dev@example.com', maxRelayGateways: 2, instances: relayInstances, devices: [], busy: false };
  const relayGws = [
    { ...gateway, id: 'relay_inst_1', name: 'Studio Mac', relayInstanceId: 'inst_1', hasRelay: true, relayEnabled: true, status: 'connected' },
    { ...gateway, id: 'relay_inst_2', name: 'Home NAS', relayInstanceId: 'inst_2', hasRelay: true, relayEnabled: true, status: 'offline' },
    { ...gateway, id: 'relay_inst_3', name: 'Lab Node', relayInstanceId: 'inst_3', hasRelay: true, relayEnabled: false, status: 'offline' },
  ];
  createRoot(slot).render(<div data-flux-island="" data-open="true" data-variant={fluxAppearance(theme)}
    className={mobile ? 'm-settings-page m-no-swipe m-settings-embedded-panel' : 'flux-settings'}
    style={{ ...fluxSurface(theme, density, sizeScale), background: 'var(--panel)', color: 'var(--foreground)', padding: mobile ? 16 : 24 }}>
    <GatewayRelayAccessSubpage relayAccount={relayAccount} gateways={relayGws} targetInstanceId="inst_3"
      hideBackHeader={mobile} mobileSheet={mobile} onBack={noop} onSave={async () => ({ ok: true })} />
  </div>);
} else if (screen === 'general' || screen === 'appearance') {
  createRoot(slot).render(<DesktopPreferences />);
} else if (screen === 'providers' || screen === 'provider-error') {
  createRoot(slot).render(<ProviderPreview />);
} else if (['projects', 'offline', 'gateways'].includes(screen)) {
  createRoot(slot).render(<ProjectSettings />);
} else {
  createRoot(slot).render(<div data-flux-island="" data-open="true" data-variant={fluxAppearance(theme)}
    className={mobile ? 'm-settings-page m-no-swipe m-settings-embedded-panel' : 'flux-settings'}
    style={{ ...fluxSurface(theme, density, sizeScale), background: 'var(--panel)', color: 'var(--foreground)' }}>
    <GatewayDetail />
  </div>);
}
