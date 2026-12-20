import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/**
 * 模型选择器交互接线守卫 (Model Picker Interaction Wiring Guard)
 *
 * 【设计意图 (Why)】
 *   「分组可折叠」「悬停出行思考级联」「点空白收起」三件事的**渲染产物**已由 ui 单测锁定，
 *   但真正让它们生效的是 renderer 里的事件绑定与状态传递。删掉其中任意一行，
 *   ui 测试依然全绿，而用户侧表现为「点了没反应」——正是这次要修的 bug 形态。
 *
 * 【约束与规则 (Rules)】
 *   只读源码文本、不执行渲染；按「调用块」而不是「全文包含」断言，
 *   防止未来新增合法调用点被误判。
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CASCADE_DOMAIN = path.resolve(__dirname, '../../src/renderer/cascade/modelCascadeManager.ts');
const cascadeSource = existsSync(CASCADE_DOMAIN) ? readFileSync(CASCADE_DOMAIN, 'utf8') : '';
const DROPDOWN_DOMAIN = path.resolve(__dirname, '../../src/renderer/dropdownKeybindController.ts');
const dropdownSource = existsSync(DROPDOWN_DOMAIN) ? readFileSync(DROPDOWN_DOMAIN, 'utf8') : '';
const RENDER_DOMAIN = path.resolve(__dirname, '../../src/renderer/renderCoordinator.ts');
const renderCoordSource = existsSync(RENDER_DOMAIN) ? readFileSync(RENDER_DOMAIN, 'utf8') : '';
const INPUT_DOCK_MOUNT = path.resolve(__dirname, '../../src/renderer/services/inputDockMount.ts');
const inputDockMountSource = existsSync(INPUT_DOCK_MOUNT) ? readFileSync(INPUT_DOCK_MOUNT, 'utf8') : '';
const rendererSource = [
  dropdownSource,
  renderCoordSource,
  cascadeSource,
  inputDockMountSource,
  readFileSync(path.resolve(__dirname, '../../src/renderer/index.ts'), 'utf8'),
].join('\n');

/** 取某个调用（如 `renderInputDock({`）的整段实参块。 */
function callBlocks(marker) {
  const blocks = [];
  let from = 0;
  for (;;) {
    const start = rendererSource.indexOf(marker, from);
    if (start < 0) break;
    let depth = 0;
    let end = start;
    for (let i = start + marker.length - 1; i < rendererSource.length; i += 1) {
      const ch = rendererSource[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    blocks.push(rendererSource.slice(start, end + 1));
    from = end + 1;
  }
  return blocks;
}

test('模型选择器交互接线守卫', async (t) => {
  await t.test('1. 折叠状态必须一路传给渲染层', () => {
    for (const [marker, label] of [
      ['renderInputDock({', 'renderInputDock'],
      ['renderModelPickerTree({', 'renderModelPickerTree'],
    ]) {
      const blocks = callBlocks(marker);
      assert.ok(blocks.length >= 1, `${label} 至少一个调用点`);
      assert.ok(
        inputDockMountSource.includes('collapsedProviders: state.collapsedProviders'),
        'inputDockMount 必须传 collapsedProviders',
      );
      blocks.forEach((block, index) => {
        assert.ok(
          block.includes('collapsedProviders: state.collapsedProviders'),
          `第 ${index + 1} 个 ${label} 调用必须传 collapsedProviders（否则折叠状态永远是空的）`,
        );
      });
    }
  });

  await t.test('2. 分组标题点击必须绑定折叠切换', () => {
    assert.ok(
      rendererSource.includes(".querySelectorAll('.model-provider-group-header')"),
      '必须查询分组标题并绑定点击',
    );
    assert.ok(
      rendererSource.includes('state.collapsedProviders.splice') &&
        rendererSource.includes('state.collapsedProviders.push'),
      '折叠切换必须真正改写 state.collapsedProviders',
    );
    assert.ok(
      rendererSource.includes('updateModelDropdownSubtree()'),
      '折叠必须走列表子树重建，而不是整舱 render（否则搜索框失焦）',
    );
  });

  await t.test('3. 底部 48px 思考深度推拉区必须挂载、实时同步触发文案并安全释放', () => {
    assert.ok(dropdownSource.includes("getElementById('dock-reasoning-scrubber')"), '必须锚定底部推拉区节点');
    assert.ok(dropdownSource.includes('mountReasoningDepthScrubber(root,'), '必须挂载共享思考深度推拉引擎');
    assert.ok(dropdownSource.includes('disposeReasoningScrubber()'), '关闭与卸载必须销毁 rAF 与事件监听');
    assert.ok(dropdownSource.includes('.composer-ctrl__level'), '推拉选档必须实时同步底部按钮思考等级文案');
  });

  await t.test('4. 点空白收起必须走 capture 阶段且白名单完整', () => {
    const pointerdownAt = rendererSource.indexOf("'pointerdown'");
    assert.ok(pointerdownAt > 0, '必须存在 pointerdown 监听');
    const pointerdown = rendererSource.slice(
      rendererSource.lastIndexOf('document.addEventListener', pointerdownAt),
      rendererSource.indexOf("document.addEventListener('mousedown'", pointerdownAt),
    );
    // 【精确匹配】不能用 includes('true,')：注释里随便写一个 true, 就能骗过断言
    assert.match(pointerdown, /\}\s*,\s*true\s*,?\s*\)/, '必须在 capture 阶段注册（冒泡会被行内 stopPropagation 掐断）');
    for (const id of ['dock-model-dropdown', 'dock-model-selector-btn']) {
      assert.ok(pointerdown.includes(`getElementById('${id}')`), `白名单必须包含 ${id}`);
    }
    assert.ok(
      !rendererSource.includes("document.querySelector('.pill-dropdown-wrapper')"),
      '旧的白名单选择器必须删除：只取第一个 wrapper 会误判菜单内外',
    );
  });

  await t.test('5. 输入舱 footer 不得再保留思考下拉绑定', () => {
    assert.ok(!rendererSource.includes('dock-reasoning-toggle-btn'), '旧思考按钮绑定必须移除');
    assert.ok(!rendererSource.includes('dock-reasoning-dropdown'), '旧思考下拉引用必须移除');
  });

  await t.test('6. 键盘路径：模型行支持上下/首尾/确认，推拉与选档走白名单校验', () => {
    assert.ok(dropdownSource.includes('el.onkeydown = (e) => {'), '模型行必须有键盘导航');
    for (const key of ['Enter', 'ArrowDown', 'ArrowUp', 'Home', 'End']) {
      assert.ok(dropdownSource.includes(`'${key}'`), `模型行键盘导航缺失按键 ${key}`);
    }
    const pickBlock = dropdownSource.slice(
      dropdownSource.indexOf('function pickReasoningLevel'),
      dropdownSource.indexOf('function scheduleHideModelCascade'),
    );
    assert.ok(pickBlock.length > 0, '必须保留 pickReasoningLevel 入口');
    assert.match(pickBlock, /const level = normalizeReasoningScrubLevel\(raw\);\s*if \(level !== raw\) return;[\s\S]*switchReasoning\(level\)/, '必须先经过共享档位白名单，拒绝归一化后不一致的输入');
    assert.doesNotMatch(pickBlock, /raw\s+as\b/, '禁止对未经校验的 data-level 直接断言类型');
  });

  await t.test('7. 关闭、选模型与 dispose 均须销毁推拉动画句柄防止后台空转', () => {
    const hideBlock = dropdownSource.slice(
      dropdownSource.indexOf('function hideModelCascade'),
      dropdownSource.indexOf('function bindModelDropdownEvents'),
    );
    assert.ok(hideBlock.includes('disposeReasoningScrubber()'), 'hideModelCascade 必须释放推拉句柄');
    const disposeBlock = dropdownSource.slice(dropdownSource.indexOf('function dispose()'));
    assert.ok(disposeBlock.includes('disposeReasoningScrubber()'), 'dispose 必须释放推拉句柄');
  });

  await t.test('8. 打开下拉必须先清空搜索词，避免看到上一次过滤后的残缺列表', () => {
    const openBlock = rendererSource.slice(
      rendererSource.indexOf('modelBtn.onclick'),
      rendererSource.indexOf('// Bind dropdown options'),
    );
    assert.ok(openBlock.includes('resetModelSearchOnOpen()'), '打开时必须无条件调用 resetModelSearchOnOpen()');
    const fnBlock = dropdownSource.slice(
      dropdownSource.indexOf('function resetModelSearchOnOpen'),
      dropdownSource.indexOf('function showModelCascade'),
    );
    assert.ok(fnBlock.length > 0, '必须存在 resetModelSearchOnOpen');
    assert.ok(fnBlock.includes("state.modelSearchQuery = ''"), '函数体必须清空搜索词');
    assert.ok(fnBlock.includes('lastInputDockSnapshot'), '清空搜索词时必须对齐 inputDock 快照，否则下次 render 会整舱重建');
    assert.ok(fnBlock.includes('updateModelDropdownSubtree()'), '函数体必须重建列表子树');
    assert.ok(
      !/if\s*\(\s*state\.modelSearchQuery\s*\)/.test(fnBlock),
      '清空逻辑不得挂在 if (state.modelSearchQuery) 里——条件为假时整段跳过',
    );
  });

  await t.test('11. 打开/关闭必须同步 aria-expanded 与 lastInputDockSnapshot.modelMenuOpen', () => {
    const openBlock = rendererSource.slice(
      rendererSource.indexOf('modelBtn.onclick'),
      rendererSource.indexOf('// Bind dropdown options'),
    );
    assert.ok(openBlock.includes("modelBtn.setAttribute('aria-expanded'"), '点击打开/关闭必须实时同步 aria-expanded');
    assert.ok(openBlock.includes('modelMenuOpen: state.modelMenuOpen'), '直写 DOM 打开时必须同步对齐 lastInputDockSnapshot.modelMenuOpen，否则不选模型直接点空白无法收起');

    const closeBlock = rendererSource.slice(
      rendererSource.indexOf('function closeModelMenu'),
      rendererSource.indexOf('function updateModelDropdownSubtree'),
    );
    assert.ok(closeBlock.includes('hideModelCascade()'), 'closeModelMenu 必须收起级联');
    assert.ok(closeBlock.includes("dropdown.style.display = 'none'"), 'closeModelMenu 必须直写 DOM display: none 兜底');
    assert.ok(closeBlock.includes("trigger.setAttribute('aria-expanded', 'false')"), 'closeModelMenu 必须同步 aria-expanded=false');

    const pointerdownAt = rendererSource.indexOf("'pointerdown'");
    const pointerdown = rendererSource.slice(
      rendererSource.lastIndexOf('document.addEventListener', pointerdownAt),
      rendererSource.indexOf("document.addEventListener('mousedown'", pointerdownAt),
    );
    assert.ok(pointerdown.includes('closeModelMenu()'), '点空白必须走 closeModelMenu()');
    const escBlock = rendererSource.slice(
      rendererSource.indexOf("if (e.key === 'Escape')"),
      rendererSource.indexOf("if (e.key === 'Enter' && state.confirmModal)"),
    );
    assert.ok(escBlock.includes('closeModelMenu()'), 'Escape 必须走 closeModelMenu()');
  });
});
