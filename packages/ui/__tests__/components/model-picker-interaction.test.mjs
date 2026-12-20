/**
 * 模型选择器交互契约单测 (Model Picker Interaction)
 *
 * 【覆盖目标】
 *   1. provider 分组必须能真正折叠/展开：DOM 要带可被宿主读取的状态（`data-collapsed` / `aria-expanded`），
 *      且折叠只影响该分组自身；
 *   2. 搜索必须无视折叠——否则命中的模型被折叠起来，用户会以为「搜不到」；
 *   3. 思考深度固定在模型列表下方，按模型能力显示档位，显示值与当前选择一致。
 *   4. 搜索、收藏与提供方切换保留宿主事件绑定所需的语义标记。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { renderInputDock, renderModelPickerTree } from '../../dist/components-react/input-dock/index.js';

const CATALOG = [
  {
    id: 'anthropic/claude-opus-5',
    providerSlug: 'cpa',
    providerName: 'cpa',
    name: 'Opus 5',
    displayName: 'Opus 5',
    variant: '',
    quant: '',
    context: '',
    route: '',
    date: '',
    vendor: 'Anthropic',
    vendorId: 'anthropic',
    featured: false,
    unavailable: false,
  },
  {
    id: 'deepseek-v4.1-flash',
    providerSlug: 'cpa',
    providerName: 'cpa',
    name: 'DeepSeek V4.1 Flash',
    displayName: 'DeepSeek V4.1 Flash',
    variant: 'Flash',
    quant: '',
    context: '',
    route: '',
    date: '',
    vendor: 'DeepSeek',
    vendorId: 'deepseek',
    featured: false,
    unavailable: false,
  },
  {
    id: 'grok-4.20',
    providerSlug: 'xai-oauth',
    providerName: 'xAI Grok OAuth',
    name: 'Grok 4.20',
    displayName: 'Grok 4.20',
    variant: '',
    quant: '',
    context: '',
    route: '',
    date: '',
    vendor: 'xAI',
    vendorId: 'xai',
    featured: false,
    unavailable: false,
  },
];

const baseProps = { selectedModel: '', reasoningLevel: 'high', approvalMode: 'auto', isStreaming: false };

test('provider 分组折叠 - DOM 必须携带可驱动的状态', async (t) => {
  await t.test('标题带 data-provider / data-collapsed / aria-expanded', () => {
    const html = renderModelPickerTree({ ...baseProps, modelCatalog: CATALOG });
    assert.ok(html.includes('data-provider="cpa"'), '标题必须带 provider slug，否则宿主无法定位');
    assert.ok(html.includes('data-collapsed="false"'), '默认展开必须显式声明');
    assert.ok(html.includes('aria-expanded="true"'), '展开态必须可被读屏与测试读取');
    assert.ok(html.includes('role="button"'), '标题必须是可聚焦控件，支持键盘折叠');
    assert.ok(html.includes('tabindex="0"'), '标题必须能进入 Tab 序');
  });

  await t.test('折叠后该组 aria-expanded=false 且列表 display:none', () => {
    const html = renderModelPickerTree({ ...baseProps, modelCatalog: CATALOG, collapsedProviders: ['cpa'] });
    assert.ok(html.includes('data-collapsed="true"'));
    assert.ok(html.includes('aria-expanded="false"'));
    assert.ok(/display:\s*none\b/.test(html), '折叠组的模型容器必须隐藏');
    // 未折叠的组不受影响
    const xaiSection = html.slice(html.indexOf('data-provider="xai-oauth"'));
    assert.ok(/display:\s*block\b/.test(xaiSection), '其它分组不得被连带折叠');
  });
});

test('搜索必须无视折叠状态', async (t) => {
  await t.test('折叠组里的模型命中搜索时仍然可见', () => {
    const collapsed = renderModelPickerTree({
      ...baseProps,
      modelCatalog: CATALOG,
      collapsedProviders: ['cpa'],
      modelSearchQuery: 'deepseek',
    });
    assert.ok(collapsed.includes('DeepSeek V4.1 Flash'), '命中的模型必须出现');
    assert.ok(/display:\s*block\b/.test(collapsed), '搜索期间不得保留折叠隐藏');
    assert.ok(!collapsed.includes('data-collapsed="true"'), '搜索期间折叠状态被临时忽略');
  });

  await t.test('搜索不命中的 provider 整组消失', () => {
    const html = renderModelPickerTree({ ...baseProps, modelCatalog: CATALOG, modelSearchQuery: 'deepseek' });
    assert.ok(!html.includes('data-provider="xai-oauth"'), '未命中的 provider 不得占位');
  });

  await t.test('空查询恢复折叠状态', () => {
    const html = renderModelPickerTree({
      ...baseProps,
      modelCatalog: CATALOG,
      collapsedProviders: ['cpa'],
      modelSearchQuery: '   ',
    });
    assert.ok(html.includes('data-collapsed="true"'), '空白查询等同无查询，折叠状态回来');
  });
});

test('思考深度推拉区 - 48px 极简推拉条内嵌于模型下拉底部', async (t) => {
  await t.test('输入舱 footer 不再有思考下拉入口', () => {
    const html = renderInputDock({ ...baseProps, modelCatalog: CATALOG, modelMenuOpen: true });
    assert.ok(!html.includes('dock-reasoning-toggle-btn'), '思考按钮必须从输入舱移除');
    assert.ok(!html.includes('dock-reasoning-dropdown'), '旧思考下拉必须移除');
    assert.ok(!html.includes('id="model-reasoning-cascade"'), '悬空侧边二级级联必须已由底部推拉条取代');
  });

  await t.test('只展示当前提供商支持的档位，禁用关闭并清除失效选项', () => {
    const modelCatalog = ['a', 'b'].map(providerSlug => ({
      ...CATALOG[0], providerSlug, capabilities: { reasoning: true, can_disable_reasoning: false,
        reasoning_efforts: providerSlug === 'a' ? ['high'] : ['xhigh', 'medium', 'minimal', 'medium', 'unknown'] },
    }));
    const html = renderInputDock({ ...baseProps, selectedModel: CATALOG[0].id, currentProvider: 'b', modelCatalog, modelMenuOpen: true, reasoningLevel: 'high' });
    assert.deepEqual([...html.matchAll(/class="reasoning-scrub__stop(?: is-active)?" data-level="([^"]+)"/g)].map(m => m[1]), ['none', 'default', 'minimal', 'medium', 'xhigh']);
    assert.match(html, /aria-valuemin="1" aria-valuemax="4" aria-valuenow="1"/);
    assert.match(html, /disabled="" class="reasoning-scrub__stop" data-level="none"/);
  });

  await t.test('推拉区完整列出通用档位并标出当前值', () => {
    const html = renderInputDock({ ...baseProps, modelCatalog: CATALOG, modelMenuOpen: true, reasoningLevel: 'max' });
    assert.ok(html.includes('id="dock-reasoning-scrubber"'), '思考深度推拉区必须挂在模型下拉底部');
    assert.ok(html.includes('role="slider"'), '推拉轨道必须声明 slider 角色');
    assert.match(html, /id="model-picker-scroll-list"[\s\S]*class="model-dropdown__reasoning-wrap"[\s\S]*id="dock-reasoning-scrubber"/);
    assert.match(html, /class="reasoning-scrub__value"[^>]*>(最高|Max)</);
    for (const level of ['none', 'default', 'low', 'medium', 'high', 'max']) {
      assert.ok(html.includes(`data-level="${level}"`), `缺少等级 ${level}`);
    }
    const activeStop = html.match(/class="reasoning-scrub__stop is-active"[^>]*data-level="([^"]+)"/);
    assert.ok(activeStop, '必须标出当前生效等级');
    assert.equal(activeStop[1], 'max');
  });

  await t.test('默认等级与历史别名保持一致，且只高亮一档', () => {
    const html = renderInputDock({ ...baseProps, modelCatalog: CATALOG, modelMenuOpen: true, reasoningLevel: 'high' });
    const actives = [...html.matchAll(/class="reasoning-scrub__stop is-active"[^>]*data-level="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(actives, ['high'], '同一时刻只能有一档被激活，否则用户看不出当前等级');
  });

  await t.test('折叠态必须带可辨的视觉弱化与可点击暗示', () => {
    const css = fs.readFileSync(new URL('../../src/styles/conversation.css', import.meta.url), 'utf8');
    assert.match(
      css,
      /\.model-provider-group-header\[data-collapsed="true"\]\s*\{[^}]*opacity/,
      '折叠态必须有整体弱化，否则只靠箭头翻转在 1x 屏看不出来',
    );
    assert.match(
      css,
      /\.model-provider-group-header:hover\s*\{[^}]*background:\s*var\(--card-hover\)/,
      '分组标题必须有 hover 反馈，否则看不出能点',
    );
    assert.match(
      css,
      /\.model-provider-group-header\[data-search-open="true"\][\s\S]*?visibility:\s*hidden/,
      '搜索期间折叠失效，箭头必须隐藏，避免出现点了不动的死控件',
    );
  });

  await t.test('行悬停底色必须由 CSS 承担，模板内不得再写内联 background', () => {
    const html = renderModelPickerTree({ ...baseProps, modelCatalog: CATALOG });
    // 【规则】必须逐行取完整开标签再判：`class="model-option"` 与 `data-model=` 相邻，
    // 若按这两者切片，切出来的只有 20 来个字符，`style` 里的 background 永远不在区间内，
    // 断言恒真——正是这个假绿让「内联 background 压死 CSS hover」溜了过去。
    const rowTags = [...html.matchAll(/<div class="model-option[^"]*"([^>]*)>/g)].map((m) => m[1]);
    assert.equal(rowTags.length, 3, '必须取到全部模型行的开标签');
    rowTags.forEach((attrs, i) => {
      assert.ok(!/background\s*:/.test(attrs), `第 ${i + 1} 行的内联样式不得写 background（会压死 CSS :hover）`);
    });

    const css = fs.readFileSync(new URL('../../src/styles/conversation.css', import.meta.url), 'utf8');
    // 【规则】选中行用实底 + 主前景色，不用 accent：ayu-light 的 accent 压白底只有 2.6:1，
    //   且浮层里命令名/文件名一律主前景色，模型行用蓝色会与整套语言冲突。
    assert.match(css, /\.model-option\.active\s*\{[^}]*background:\s*color-mix\(in srgb, var\(--info\) 13%/, '选中态底色必须由 CSS 定义');
    assert.match(
      css,
      /\.model-option:not\(\.active\):not\(\.is-locked\):hover[\s\S]{0,80}background:\s*var\(--card-hover\)/,
      '悬停底色必须由 CSS 定义',
    );
  });

  await t.test('模型行与 48px 推拉区必须支持键盘且 aria 语义完整', () => {
    const html = renderModelPickerTree({ ...baseProps, modelCatalog: CATALOG });
    assert.ok(html.includes('role="option"'), '模型行必须是 option 角色');
    assert.ok(html.includes('tabindex="0"'), '模型行必须可聚焦');
    assert.ok(!html.includes('aria-haspopup="menu"'), '模型行不再挂悬空二级菜单');

    const dock = renderInputDock({ ...baseProps, modelCatalog: CATALOG, modelMenuOpen: true, favoriteModels: ['anthropic/claude-opus-5'], recentModels: ['grok-4.20'] });
    assert.ok(dock.includes('role="slider"'), '底部思考深度推拉区必须是 slider');
    assert.ok(dock.includes('aria-valuemin="0"') && dock.includes('aria-valuemax="5"'), 'slider 必须声明 0..5 范围');
    // 【ARIA 树完整性】option 不能悬空，祖先必须是 listbox，分组容器必须是 group
    assert.match(dock, /id="model-picker-scroll-list"[^>]*role="listbox"/, '列表容器必须是 listbox');
    const providerGroups = dock.match(/class="model-provider-items"[^>]*>/g) ?? [];
    assert.equal(providerGroups.length, 2, '每个 provider 分组都需要独立 group 容器');
    providerGroups.forEach((tag, i) => {
      assert.ok(tag.includes('role="group"') && tag.includes('aria-label='), `第 ${i + 1} 个 provider 容器缺 role="group" 或 aria-label`);
    });
    assert.equal((dock.match(/class="model-picker-section"/g) ?? []).length, 0, '全部列表按提供方分组，收藏和最近不重复展示');
    assert.ok(dock.indexOf('id="dock-model-search-input"') < dock.indexOf('data-model-tab="all"'));
    assert.match(dock, /data-testid="model-provider-filter"/);
    assert.doesNotMatch(dock, /model-source-rail__pill/);
    for (const modelFilterTab of ['fav', 'recent']) {
      const list = renderModelPickerTree({ ...baseProps, modelCatalog: CATALOG, modelFilterTab, favoriteModels: [CATALOG[0].id], recentModels: [CATALOG[0].id] });
      assert.match(list, /class="model-picker-section" role="group" aria-label=/);
    }
    const stops = dock.match(/class="reasoning-scrub__stop(?:\s+is-active)?"[^>]*>/g) ?? [];
    assert.equal(stops.length, 6, '推拉区必须完整输出 6 个可点击档位按钮');
  });

  await t.test('renderInputDock 的 div 开闭标签必须严格配对（净深度 === 0）', () => {
    for (const opts of [
      { modelMenuOpen: false, notice: '' },
      { modelMenuOpen: true, notice: '告警测试', favoriteModels: ['anthropic/claude-opus-5'] },
    ]) {
      const dock = renderInputDock({ ...baseProps, modelCatalog: CATALOG, ...opts });
      const opens = (dock.match(/<div\b/g) ?? []).length;
      const closes = (dock.match(/<\/div>/g) ?? []).length;
      assert.equal(opens, closes, `div 开闭不匹配（opens=${opens}, closes=${closes}），多/少闭合标签会破坏外层宿主容器`);
    }
  });

  await t.test('触发按钮 aria-haspopup/aria-expanded 与锁定行 aria-haspopup 语义一致', () => {
    const closed = renderInputDock({ ...baseProps, modelCatalog: CATALOG, modelMenuOpen: false });
    assert.match(closed, /id="dock-model-selector-btn"[^>]*aria-haspopup="listbox"/);
    assert.match(closed, /id="dock-model-selector-btn"[^>]*aria-expanded="false"/);

    const opened = renderInputDock({
      ...baseProps,
      modelCatalog: [
        ...CATALOG,
        { ...CATALOG[0], id: 'locked/model-x', name: 'Locked X', displayName: 'Locked X', unavailable: true },
      ],
      modelMenuOpen: true,
    });
    assert.match(opened, /id="dock-model-selector-btn"[^>]*aria-expanded="true"/);
    const lockedTag = opened.match(/<div class="model-option[^"]*"[^>]*data-model="locked\/model-x"[^>]*>/)?.[0] ?? '';
    assert.ok(lockedTag.length > 0, '必须找到锁定行');
    assert.ok(!lockedTag.includes('aria-haspopup="menu"'), '锁定行永远弹不出级联，不得声明 aria-haspopup="menu"');

    const css = fs.readFileSync(new URL('../../src/styles/conversation.css', import.meta.url), 'utf8');
    assert.match(css, /\.model-dropdown-menu\s*\{[^}]*max-width:\s*calc\(100vw - 24px\)/, '窄屏下拉必须限宽防水平溢出');
    assert.match(css, /\.model-cascade--inset\s*\{[^}]*right:\s*8px/, '双侧空间不足时级联必须有内缩停靠样式');
  });

  await t.test('移除思考入口后，发送键必须留在右侧紧凑组内（不留中间空洞）', () => {
    const dock = renderInputDock({ ...baseProps, modelCatalog: CATALOG, modelMenuOpen: false });
    const startMarker = '<div class="composer-dock__footer-group composer-dock__footer-group--end">';
    const startAt = dock.indexOf(startMarker);
    assert.ok(startAt > 0, '必须存在右端紧凑组');
    const afterStart = dock.slice(startAt);
    // 【规则】用语义断言代替 div 计数：任何包裹层变动都不该让这条测试变红，
    //   真正要守的是「发送键属于右端紧凑组、且落在动作列内」。
    const stackAt = afterStart.indexOf('composer-action-stack');
    const sendAt = afterStart.indexOf('id="dock-send-btn"');
    assert.ok(stackAt > 0, '右端紧凑组内必须有 .composer-action-stack');
    assert.ok(sendAt > stackAt, '发送键必须排在动作列开标签之后');
    assert.ok(
      afterStart.indexOf('</div>', sendAt) > 0,
      '发送键之后必须仍有闭合结构，说明它没有溢到容器外',
    );
  });

  await t.test('思考等级历史别名必须归一，当前档位始终可见', () => {
    const activeOf = (level) => {
      const html = renderInputDock({ ...baseProps, modelCatalog: CATALOG, modelMenuOpen: true, reasoningLevel: level });
      return [...html.matchAll(/class="reasoning-scrub__stop is-active"[^>]*data-level="([^"]+)"/g)].map((m) => m[1]);
    };
    assert.deepEqual(activeOf('off'), ['none'], 'off 必须归一到 none');
    assert.deepEqual(activeOf('medium'), ['medium'], 'medium 独立于 high');
    assert.deepEqual(activeOf('none'), ['none']);
    assert.deepEqual(activeOf('max'), ['max']);
    assert.deepEqual(activeOf(''), ['default'], '空串必须回退 default，不得全部暗淡');
  });

  await t.test('下划线标签支持全部/收藏/最近筛选与空态兜底', () => {
    const providerResults = renderInputDock({
      ...baseProps, modelCatalog: CATALOG, modelMenuOpen: true,
      modelFilterTab: 'fav', modelSearchQuery: 'grok', modelProviderFilter: 'xai-oauth',
    });
    assert.match(providerResults, /data-model-tab="all"[^>]*aria-selected="true"/);
    assert.match(providerResults, /data-model="grok-4\.20"/);
    assert.doesNotMatch(providerResults, /data-model="deepseek-v4\.1-flash"/);
    const dockFav = renderInputDock({ ...baseProps, modelCatalog: CATALOG, modelMenuOpen: true, modelFilterTab: 'fav' });
    assert.match(dockFav, /data-model-tab="all"[^>]*aria-selected="false"/);
    assert.match(dockFav, /class="model-dropdown__tab is-active"[^>]*data-model-tab="fav"[^>]*aria-selected="true"/);
    assert.match(dockFav, /data-model-tab="recent"[^>]*aria-selected="false"/);

    const dockAll = renderInputDock({ ...baseProps, modelCatalog: CATALOG, modelMenuOpen: true, reasoningLevel: 'max' });
    assert.match(dockAll, /class="model-dropdown__tab is-active"[^>]*data-model-tab="all"[^>]*aria-selected="true"/);
    assert.match(dockAll, /data-track-style="solid"/);
    assert.match(dockAll, /class="reasoning-scrub__fill"\s+style="width:\s*100%;?"/);
    assert.match(dockAll, /class="reasoning-scrub__needle"\s+style="left:\s*100%;?"/);
    for (let i = 0; i <= 5; i += 1) {
      assert.match(dockAll, new RegExp(`data-tick="${i}"[^>]*style="left:\\s*${i * 20}%;?"`));
    }
    assert.match(dockAll, /class="reasoning-scrub__stop is-active"[^>]*data-level="max"[^>]*aria-pressed="true"/);
    assert.match(dockAll, /class="reasoning-scrub__stop"[^>]*data-level="none"[^>]*aria-pressed="false"/);

    const favOnly = renderModelPickerTree({
      ...baseProps,
      modelCatalog: CATALOG,
      selectedModel: 'anthropic/claude-opus-5',
      favoriteModels: ['anthropic/claude-opus-5'],
      modelFilterTab: 'fav',
    });
    assert.ok(favOnly.includes('Opus 5') && !favOnly.includes('Grok 4.20'));
    assert.ok(favOnly.includes('model-option__icon-well'));
    assert.ok(favOnly.includes('btn-toggle-favorite model-option__fav is-on'));
    assert.ok(favOnly.includes('model-option__check-slot" aria-hidden="true"><span class="model-option__check">'));

    const favEmpty = renderModelPickerTree({ ...baseProps, modelCatalog: CATALOG, favoriteModels: [], modelFilterTab: 'fav' });
    assert.ok(favEmpty.includes('model-dropdown__empty'));

    const recentOnly = renderModelPickerTree({
      ...baseProps,
      modelCatalog: CATALOG,
      favoriteModels: ['anthropic/claude-opus-5'],
      recentModels: ['grok-4.20', 'anthropic/claude-opus-5'],
      modelFilterTab: 'recent',
    });
    assert.ok(recentOnly.includes('Grok 4.20') && recentOnly.includes('Opus 5'));
    assert.equal((recentOnly.match(/btn-toggle-favorite model-option__fav is-on/g) ?? []).length, 1);

    const searchOverridesTab = renderModelPickerTree({
      ...baseProps,
      modelCatalog: CATALOG,
      favoriteModels: [],
      modelSearchQuery: 'grok',
      modelFilterTab: 'fav',
    });
    assert.ok(searchOverridesTab.includes('Grok 4.20') && !searchOverridesTab.includes('model-dropdown__empty'));

    const recentEmpty = renderModelPickerTree({ ...baseProps, modelCatalog: CATALOG, recentModels: [], modelFilterTab: 'recent' });
    assert.ok(recentEmpty.includes('model-dropdown__empty'));
  });

  await t.test('底部思考深度推拉区严格保持 48px 克制高度，且模型行不残留侧边箭头', () => {
    const html = renderModelPickerTree({ ...baseProps, modelCatalog: CATALOG });
    assert.equal((html.match(/class="model-option__cascade"/g) ?? []).length, 0, '模型行不得残留侧边级联箭头');
    const css = fs.readFileSync(new URL('../../src/styles/conversation.css', import.meta.url), 'utf8');
    assert.match(css, /\.reasoning-scrub__body\s*\{[^}]*height:\s*44px/, '思考深度推拉区轨道体必须保持 44px 克制高度');
  });
});
