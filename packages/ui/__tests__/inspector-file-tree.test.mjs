/**
 * 右侧常驻无边框融合竖栏 + 四边框悬浮工具窗 + 工作区文件树浏览渲染单测
 * (packages/ui/__tests__/inspector-file-tree.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { renderInspectionPodHtml as renderInspectionPod } from '../dist/components-react/inspector/inspectionPodStaticRender.js';
import { detectFileLanguage, filterDeliverableRows, renderFileTab, renderInspectorArtifactsPane, renderInspectorFileContent } from '../dist/lib/inspectorViewHelpers.js';
import { buildDeliverableListItems, formatDeliverableTime } from '../dist/lib/deliverableViewModel.js';
import { t, setLocale } from '../dist/i18n/index.js';

const ROOT = path.resolve(import.meta.dirname, '../../..');

test('InspectionPod 右侧常驻竖栏与悬浮文件树分栏全状态渲染', async (tCtx) => {
  await tCtx.test('1. 收起态：悬浮窗隐藏但右侧常驻竖栏保持可见且未高亮', () => {
    const html = renderInspectionPod({
      collapsed: true,
      gatewayConnected: true,
    });

    assert.ok(html.includes('id="flux-inspector-shell"'), '必须包裹在 #flux-inspector-shell 中');
    assert.ok(html.includes('id="flux-inspector-rail"'), '收起态右侧竖栏必须继续常驻渲染');
    assert.ok(html.includes('data-tab="preview"'), '竖栏必须保留文件树与预览入口');
    assert.ok(!html.includes('vertical-tab-item active-tab'), '收起态竖栏按钮不得处于激活态');
    assert.ok(html.includes('class="flux-inspector-pod inspector-collapsed"'), '收起态 pod 必须折叠隐藏');
  });

  await tCtx.test('2. 展开态：四边框悬浮窗同屏渲染左树与右预览，支持折叠文件树切换', () => {
    const readyTree = {
      status: 'ready',
      rootPath: '/repo',
      source: 'local_fs',
      nodes: [
        {
          name: 'src',
          path: '/repo/src',
          isDirectory: true,
          childrenLoaded: true,
          children: [
            { name: 'app.ts', path: '/repo/src/app.ts', isDirectory: false },
          ],
        },
        {
          name: 'docs',
          path: '/repo/docs',
          isDirectory: true,
          childrenLoaded: true,
          children: [
            { name: 'guide.md', path: '/repo/docs/guide.md', isDirectory: false },
          ],
        },
        { name: 'README.md', path: '/repo/README.md', isDirectory: false },
      ],
    };

    const html = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      activeTab: 'preview',
      workspaceRootName: 'repo',
      fileTreeState: readyTree,
      fileTreeExpandedPaths: ['/repo/src'],
      fileTreeFilterQuery: '',
      fileTreeCollapsed: false,
      openFiles: [
        { path: '/repo/src/app.ts', content: 'const x = 1;' },
        { path: '/repo/photo.png', content: 'data:image/png;base64,AAAA' },
      ],
      activeFilePath: '/repo/src/app.ts',
    });

    assert.ok(html.includes('class="inspector-floating-window"'), '必须包在四边框悬浮窗容器中');
    assert.ok(html.includes('class="inspector-file-tree-pane"'), '默认渲染左侧文件树面板');
    assert.ok(
      html.includes(`class="inspector-tree-resize-handle" data-inspector-tree-handle="true" role="separator" aria-orientation="vertical" tabindex="0" title="${t('inspector.treeResizeHandleTitle')}"`),
      '展开左侧树时必须渲染带国际化 title 的拖拽调宽分隔条',
    );
    const collapsedNoPlaceholderHtml = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      activeTab: 'preview',
      fileTreeCollapsed: true,
      innerOnly: true,
      openFiles: [{ path: '/repo/src/app.ts', content: 'const x = 1;' }],
      activeFilePath: '/repo/src/app.ts',
    });
    assert.ok(!collapsedNoPlaceholderHtml.includes('data-inspector-tree-handle'));
    assert.ok(!collapsedNoPlaceholderHtml.includes('Stryker was here!'));
    assert.ok(html.includes('data-tree-dir="/repo/src"'), '目录节点必须挂载 data-tree-dir');
    assert.ok(html.includes('data-tree-dir="/repo/docs"') && html.includes('aria-expanded="false"'), '未展开目录必须显示关闭态且不渲染子项');
    assert.equal(html.includes('data-tree-file="/repo/docs/guide.md"'), false);
    assert.ok(html.includes('data-tree-file="/repo/src/app.ts"'), '已展开目录的子文件必须可见');
    assert.ok(html.includes('data-tree-file="/repo/src/app.ts"') && html.includes('inspector-tree-file active'), '当前激活文件必须高亮');
    assert.ok(html.includes('vertical-tab-item active-tab'), '展开态常驻竖栏按钮必须激活高亮');

    // 成果物清单页签展开时同样必须渲染拖拽调宽分隔条
    const artifactsPaneHtml = renderInspectionPod({
      collapsed: false,
      activeTab: 'artifacts',
      gatewayConnected: true,
      deliverables: [],
    });
    assert.ok(artifactsPaneHtml.includes('inspector-tree-resize-handle') && artifactsPaneHtml.includes('data-inspector-tree-handle="true"'));

    const automationTabHtml = renderInspectionPod({
      collapsed: false,
      activeTab: 'automation',
      gatewayConnected: true,
      automationActiveCount: 3,
    });
    assert.ok(automationTabHtml.includes('data-tab="automation"'));
    assert.ok(automationTabHtml.includes('data-inspector-tab="automation"'));
    assert.ok(automationTabHtml.includes('data-testid="desktop-automation-badge"') && automationTabHtml.includes('>3<'));
    assert.ok(automationTabHtml.includes('id="react-automation-host"'));
    assert.equal(automationTabHtml.includes('class="inspector-floating-window"'), false);

    // 过滤状态自动展开并支持关键字无匹配态
    const filtered = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      fileTreeState: readyTree,
      fileTreeExpandedPaths: [],
      fileTreeFilterQuery: 'app.ts',
    });
    assert.ok(filtered.includes('data-tree-file="/repo/src/app.ts"'), '过滤命中深层文件时必须自动展开祖先渲染');

    const noMatch = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      fileTreeState: readyTree,
      fileTreeFilterQuery: 'definitely-not-found',
    });
    assert.ok(noMatch.includes('未找到匹配的文件'));

    // 折叠左侧树后必须展示右侧标签栏展开入口，且文件树宿主内不渲染分隔条
    const collapsedTreeHtml = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      fileTreeState: readyTree,
      fileTreeCollapsed: true,
    });
    const collapsedInnerHtml = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      fileTreeState: readyTree,
      fileTreeCollapsed: true,
      innerOnly: true,
    });
    assert.equal(collapsedTreeHtml.includes('class="inspector-file-tree-pane"'), false);
    assert.equal(collapsedInnerHtml.includes('data-inspector-tree-handle="true"'), false);
    assert.ok(collapsedTreeHtml.includes('id="btn-file-tree-expand"'));
  });

  await tCtx.test('3. 文件树 loading / error / empty / 重试及预览内容全分支（图片/HTML/Diff/搜索/换行）', () => {
    setLocale('zh-CN');

    const loadingHtml = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      fileTreeState: { status: 'loading' },
    });
    assert.ok(loadingHtml.includes('正在读取工作区目录...'));

    const errorHtml = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      fileTreeState: { status: 'error', message: 'permission denied' },
    });
    assert.ok(errorHtml.includes('permission denied'));
    assert.ok(errorHtml.includes('id="btn-file-tree-retry"'));

    const emptyHtml = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      fileTreeState: { status: 'ready', rootPath: '/empty', nodes: [], source: 'local_fs' },
    });
    assert.ok(emptyHtml.includes('当前目录为空'));

    // 图片就绪 + 图片缺失占位
    const imgOk = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      previewFile: { path: 'a.png', content: 'data:image/png;base64,ABC' },
    });
    assert.ok(imgOk.includes('<img src="data:image/png;base64,ABC"'));

    const imgMissing = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      previewFile: { path: 'b.jpg', content: 'remote missing' },
    });
    assert.ok(imgMissing.includes('图片未能加载'));

    // HTML 渲染态
    const htmlPreview = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      viewMode: 'rendered',
      previewFile: { path: 'index.html', content: '<h1>Hello</h1>' },
    });
    assert.ok(htmlPreview.includes('<iframe srcdoc='));

    // Diff + 搜索高亮 + 提示行 + 换行 + 无行号
    const diffContent = [
      '--- a/file.ts',
      '+++ b/file.ts',
      '@@ -1,3 +1,3 @@',
      '-const oldVal = 1;',
      '+const newVal = 2;',
      '正在从工作区加载最新版本内容...',
    ].join('\n');
    const diffHtml = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      viewMode: 'raw',
      showLineNumbers: false,
      wordWrap: true,
      searchOpen: true,
      searchQuery: 'newVal',
      previewFile: { path: 'patch.diff', content: diffContent, isDiff: true },
    });
    assert.ok(diffHtml.includes('id="inspector-search-container"'));
    assert.ok(diffHtml.includes('<mark'));
    assert.ok(diffHtml.includes('pre-wrap'));
    assert.equal(diffHtml.includes('<td class="line-number"'), false);

    // Language 探测全扩展名 + 行号/空行/Embedded CLI/Markdown rendered/http图片/artifacts 兜底/全屏
    const exts = ['a.ts', 'a.tsx', 'a.js', 'a.jsx', 'a.mjs', 'a.json', 'a.css', 'a.md', 'a.markdown', 'a.py', 'a.html', 'a.htm', 'a.txt', 'trailing.'];
    assert.deepEqual(
      exts.map((p) => detectFileLanguage(p)),
      ['typescript', 'typescript', 'javascript', 'javascript', 'javascript', 'json', 'css', 'markdown', 'markdown', 'python', 'html', 'html', 'text', 'text'],
    );
    assert.equal(detectFileLanguage(''), 'text');
    assert.ok(renderFileTab({ path: 'dir/', content: '' }, false).includes('dir/'));

    const mdDoc = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      isFullscreen: true,
      viewMode: 'rendered',
      artifacts: [
        {
          id: '1',
          name: 'doc.md',
          type: 'md',
          size: '1kb',
          preview: '---\ntitle: Quarterly Review\nauthor: Hermes\n---\n# Title\n\nBody copy',
        },
      ],
    });
    assert.ok(mdDoc.includes('inspector-rendered-markdown'));
    assert.ok(mdDoc.includes('flux-doc-markdown'));
    assert.ok(mdDoc.includes('flux-doc-frontmatter'));
    assert.ok(mdDoc.includes('Quarterly Review'));
    assert.ok(mdDoc.includes('inspector-shell-fullscreen'));

    const plainMd = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      viewMode: 'rendered',
      previewFile: { path: 'NOTES.md', content: '# Plain Heading\n\nNo frontmatter here' },
    });
    assert.ok(plainMd.includes('flux-doc-markdown'));
    assert.equal(plainMd.includes('flux-doc-frontmatter'), false);

    const textLoading = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      previewFile: { path: 'src/index.ts', content: '', isLoading: true },
    });
    assert.ok(textLoading.includes('data-testid="inspector-file-loading"'));
    assert.equal(textLoading.includes('class="inspector-nonpreview-sub"'), false);

    const trailingSlashBin = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      previewFile: { path: 'trailing-entry/', content: '', isBinary: true },
    });
    assert.ok(trailingSlashBin.includes('trailing-entry/'));

    const imgHttp = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      previewFile: { path: 'logo.webp', content: 'https://example.com/logo.webp' },
    });
    assert.ok(imgHttp.includes('https://example.com/logo.webp'));

    const cliRaw = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      viewMode: 'raw',
      showLineNumbers: true,
      wordWrap: false,
      previewFile: { path: 'snippet.', content: '1: one\n2: two\n3: \n4: four' },
    });
    assert.ok(cliRaw.includes('<td class="line-number"'));
    assert.ok(cliRaw.includes('white-space: pre;'));
  });

  await tCtx.test('4. 二进制 (.exe) 与超大文件信息下载卡片渲染、工具栏禁能与悬浮窗零阴影断言', () => {
    setLocale('zh-CN');

    const exeHtml = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      searchOpen: true,
      openFiles: [
        { path: '/opt/data/workspace/setup.exe', content: '', isBinary: true, byteSize: 3 * 1024 * 1024 },
      ],
      activeFilePath: '/opt/data/workspace/setup.exe',
    });
    const statusCss = fs.readFileSync(path.join(ROOT, 'packages/ui/src/styles/status-pod.css'), 'utf8');
    assert.ok(exeHtml.includes('data-pod-mode="files"'), '文件预览展开态必须标注 data-pod-mode="files"');
    assert.match(statusCss, /#flux-inspector-pod\[data-pod-mode="files"\]\s*\{[^}]*min-width:\s*380px;/, 'files 态展开最小宽度必须在 CSS 中设为 380px');
    assert.ok(exeHtml.includes('class="inspector-nonpreview-card"'), '二进制文件必须渲染专用下载卡片');
    assert.ok(exeHtml.includes('id="btn-preview-download-file"'), '下载卡片必须包含下载按钮');
    assert.ok(exeHtml.includes('setup.exe'), '卡片必须展示文件名');
    assert.ok(exeHtml.includes('EXE') && exeHtml.includes('3.0 MB'), '卡片必须展示扩展名与格式化体积徽章');
    assert.ok(exeHtml.includes('二进制文件暂不支持直接预览'), '卡片必须展示中文二进制提示标题');
    assert.ok(exeHtml.includes('id="btn-file-toggle-mode"') && exeHtml.includes('disabled'), '不可读文件必须禁能不适用的文本模式切换按钮');
    assert.equal(exeHtml.includes('id="inspector-search-container"'), false, '二进制/超大不可预览文件不得展开文本搜索栏');

    const tabMarkup = renderFileTab({ path: '/repo/README.md', content: '# hi' }, true);
    assert.ok(tabMarkup.includes('type="button"'), '关闭标签按钮必须显式声明 type="button"');
    assert.equal(tabMarkup.includes('style="'), false, '文件标签必须全面迁移至 CSS 类而非内联 style');

    const largeHtml = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      openFiles: [
        { path: '/opt/data/workspace/app.log', content: '', isTooLarge: true, byteSize: 8 * 1024 * 1024 },
        { path: 'noext', content: '', isBinary: true },
      ],
      activeFilePath: '/opt/data/workspace/app.log',
    });
    assert.ok(largeHtml.includes('8.0 MB') && largeHtml.includes('文件体积较大，已跳过直接渲染'), '超大文件必须展示大文件提示卡片');

    const noExtBinHtml = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      openFiles: [{ path: '/usr/local/bin/worker', content: '', isBinary: true }],
      activeFilePath: '/usr/local/bin/worker',
    });
    assert.ok(noExtBinHtml.includes('二进制') && noExtBinHtml.includes('worker'));

    // 切换英文语言后同样输出准确文案
    setLocale('en-US');
    const enBinHtml = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      openFiles: [{ path: '/opt/data/workspace/setup.exe', content: '', isBinary: true }],
      activeFilePath: '/opt/data/workspace/setup.exe',
    });
    assert.ok(enBinHtml.includes('Binary file cannot be previewed inline') && enBinHtml.includes('Download File'));
    setLocale('zh-CN');

    const styles = fs.readFileSync(path.join(ROOT, 'packages/desktop/src/renderer/styles.css'), 'utf8');
    const floatWinStart = styles.indexOf('\n.inspector-floating-window {');
    const floatWinRule = styles.slice(floatWinStart, styles.indexOf('}', floatWinStart) + 1);
    assert.ok(/box-shadow:\s*none;/.test(floatWinRule), '.inspector-floating-window 必须声明 box-shadow: none，严禁在 1px 细线旁生成黑色阴影');
    assert.ok(styles.includes('.btn-close-file-tab::after'), '关闭标签按钮必须包含扩大触控热区的 ::after 伪元素');
    assert.equal(
      /\.vertical-tab-item[^{]*\{[^}]*transition:\s*all|\.vertical-tab-item:hover[^{]*\{[^}]*--bg-card-hover/.test(styles),
      false,
      '.vertical-tab-item 不得保留已废弃的 --bg-card-hover 或 transition: all 规则',
    );
    assert.match(styles, /@media\s*\(max-width:\s*768px\)[\s\S]*min-width:\s*0\s*!important;/);
  });

  await tCtx.test('5. 视频 (.mp4) 在有效媒体 URL 与加载态下渲染正确视口，异常载荷回退显式错误卡片', () => {
    setLocale('zh-CN');
    const loadingVideo = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      previewFile: { path: '/out/heavy.mp4', content: '', isVideo: true, isLoading: true, byteSize: 42 * 1024 * 1024 },
    });
    assert.ok(loadingVideo.includes('data-testid="inspector-file-loading"'));
    assert.ok(loadingVideo.includes('42.0 MB') && loadingVideo.includes('btn-preview-download-file'));

    const streamVideo = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      previewFile: { path: '/out/heavy.mp4', content: 'hermes-media://local/?path=%2Fout%2Fheavy.mp4&token=t1', isVideo: true },
    });
    assert.ok(streamVideo.includes('<video ') && streamVideo.includes('data-video-player="true"'));
    assert.ok(streamVideo.includes('hermes-media://local/'));

    const readyVideo = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      previewFile: { path: '/out/demo.mp4', content: 'data:video/mp4;base64,AAAA', isVideo: true },
    });
    assert.ok(readyVideo.includes('<video '), '有效视频 DataURL 必须渲染原生 video 播放器');
    assert.ok(readyVideo.includes('data:video/mp4;base64,AAAA'));

    const httpVideo = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      previewFile: { path: 'https://cdn.example.com/clip.webm', content: 'https://cdn.example.com/clip.webm' },
    });
    assert.ok(httpVideo.includes('<video ') && httpVideo.includes('https://cdn.example.com/clip.webm'));

    const brokenVideo = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      previewFile: { path: '/out/broken.mp4', content: 'Unable to load remote binary', isVideo: true },
    });
    assert.equal(brokenVideo.includes('<video '), false, '无效 video 内容不得强行挂载损坏播放器');
    assert.ok(
      brokenVideo.includes('inspector-nonpreview-card') &&
        brokenVideo.includes('data-testid="inspector-video-error"') &&
        brokenVideo.includes('btn-preview-download-file'),
    );
  });

  await tCtx.test('6. 成果物侧边栏 (data-tab="artifacts")：计数徽标、纯文件名展示、短格式徽标、筛选与零内联边框', () => {
    setLocale('zh-CN');
    const items = buildDeliverableListItems([
      {
        id: 'd1',
        kind: 'html',
        path: '/workspace/demo-project/drafts/release-report.html',
        name: 'release-report.html',
        messageId: 'm1',
        source: 'tool_write',
      },
      {
        id: 'd2',
        kind: 'image',
        path: '/workspace/demo-project/drafts/img/release-timeline.png',
        name: 'release-timeline.png',
        messageId: 'm1',
        source: 'turn_corroborated',
      },
    ]);

    const shellArtHtml = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      activeTab: 'artifacts',
      deliverables: items,
      artifactsFilterQuery: '',
    });

    assert.ok(shellArtHtml.includes('data-tab="artifacts"'), '竖栏必须提供 data-tab="artifacts" 成果物入口');
    assert.ok(shellArtHtml.includes('data-testid="desktop-artifacts-badge"') && shellArtHtml.includes('>2<'), '竖栏成果物按钮必须渲染数量角标');
    assert.ok(shellArtHtml.includes('id="react-artifacts-host"'), '必须保留持久化 #react-artifacts-host 挂载节点');
    assert.ok(shellArtHtml.includes('data-artifacts-empty="false"') && shellArtHtml.includes('data-has-open-files="false"'));

    const artHtml = renderInspectorArtifactsPane({
      deliverables: items,
      activeFilePath: '',
      filterQuery: '',
    });

    assert.ok(artHtml.includes('data-testid="desktop-artifacts-pane"'), 'renderInspectorArtifactsPane 应渲染成果物列表分栏');
    assert.ok(artHtml.includes('<span class="inspector-artifact-name">release-report.html</span>'));
    assert.ok(artHtml.includes('<span class="inspector-artifact-name">release-timeline.png</span>'));
    assert.equal(artHtml.includes('<span class="inspector-artifact-name">/workspace/'), false, '桌面端成果物侧边栏仅展示纯文件名');
    assert.ok(artHtml.includes('title="/workspace/demo-project/drafts/img/release-timeline.png"'));
    assert.ok(artHtml.includes('<span class="inspector-artifact-ext">PNG</span>'));
    assert.ok(artHtml.includes('data-artifact-thumb-path="/workspace/demo-project/drafts/img/release-timeline.png"'));
    assert.ok(artHtml.includes('data-testid="desktop-artifacts-select-toggle"'));
    assert.ok(artHtml.includes('data-testid="desktop-artifacts-view-toggle"'));
    assert.equal(/border:\s*1px\s+solid\s+var\(--border/.test(artHtml), false, '成果物面板不得残留内联 1px 边框样式');

    const gridBatchHtml = renderInspectorArtifactsPane({
      deliverables: items,
      activeFilePath: '',
      filterQuery: '',
      categoryFilter: 'image',
      viewMode: 'grid',
      selectMode: true,
      selectedPaths: ['/workspace/demo-project/drafts/img/release-timeline.png'],
    });
    assert.ok(gridBatchHtml.includes('data-view-mode="grid"'));
    assert.ok(gridBatchHtml.includes('data-testid="desktop-artifacts-batch-bar"'));
    assert.ok(gridBatchHtml.includes('inspector-artifact-grid-card--media'));
    assert.ok(gridBatchHtml.includes('inspector-artifact-grid-scrim'));
    assert.equal(gridBatchHtml.includes('inspector-artifact-time'), false, '网格视图应为纯净缩略图，不渲染时间元数据');
    assert.ok(gridBatchHtml.includes('release-timeline.png'));
    assert.equal(gridBatchHtml.includes('release-report.html'), false, '分类筛选为图片时应隐藏文档条目');

    const docZeroSelHtml = renderInspectorArtifactsPane({
      deliverables: items,
      activeFilePath: '',
      filterQuery: '',
      categoryFilter: 'doc',
      viewMode: 'grid',
      selectMode: true,
      selectedPaths: [],
    });
    assert.ok(docZeroSelHtml.includes('inspector-artifact-grid-card--doc'));
    assert.ok(docZeroSelHtml.includes('inspector-artifact-grid-doc-name'));
    assert.ok(docZeroSelHtml.includes('release-report.html'));
    assert.ok(docZeroSelHtml.includes('disabled'));

    const videoGridHtml = renderInspectorArtifactsPane({
      deliverables: [
        {
          id: 'vid-1',
          kind: 'video',
          path: '/workspace/demo.mp4',
          name: 'demo.mp4',
          extLabel: 'MP4',
          timeLabel: '12-02 15:40',
        },
      ],
      activeFilePath: '',
      filterQuery: '',
      categoryFilter: 'all',
      viewMode: 'grid',
    });
    assert.ok(videoGridHtml.includes('inspector-artifact-grid-card--video'));
    assert.ok(videoGridHtml.includes('inspector-artifact-grid-play'));
    assert.ok(videoGridHtml.includes('inspector-artifact-grid-ext-pill'));
    assert.ok(videoGridHtml.includes('MP4'));

    const videoEmptyHtml = renderInspectorArtifactsPane({
      deliverables: items,
      activeFilePath: '',
      filterQuery: '',
      categoryFilter: 'video',
      viewMode: 'list',
      selectMode: false,
    });
    assert.ok(videoEmptyHtml.includes('data-testid="desktop-artifacts-list"'));

    const filteredHtml = renderInspectorArtifactsPane({
      deliverables: items,
      activeFilePath: '',
      filterQuery: 'timeline',
    });
    assert.ok(filteredHtml.includes('release-timeline.png') && !filteredHtml.includes('release-report.html'));

    // 成果物编辑/创建时间格式化与展示，以及 Tier 2 部分资源失败提示条
    const nowRef = new Date(2026, 11, 2, 15, 0, 0);
    const sameYearTs = new Date(2026, 11, 2, 14, 35, 0).getTime();
    const prevYearTs = new Date(2025, 0, 5, 9, 8, 0).getTime();
    const secTs = Math.floor(new Date(2026, 5, 1, 8, 5, 0).getTime() / 1000);
    assert.equal(formatDeliverableTime(sameYearTs, undefined, nowRef), '12-02 14:35');
    assert.equal(formatDeliverableTime(prevYearTs, undefined, nowRef), '2025-01-05 09:08');
    assert.equal(formatDeliverableTime(secTs, undefined, nowRef), '06-01 08:05');
    assert.equal(formatDeliverableTime(1e11, 'fallback', new Date(1973, 2, 3, 10, 0, 0)), formatDeliverableTime(1e11 * 1000, 'fallback', new Date(1973, 2, 3, 10, 0, 0)));
    assert.equal(formatDeliverableTime(1e11 + 1000, 'fallback', new Date(1973, 2, 3, 10, 0, 0)), formatDeliverableTime(1e11 + 1000, undefined, new Date(1973, 2, 3, 10, 0, 0)));
    assert.equal(formatDeliverableTime(undefined, '  14:10  ', nowRef), '14:10');
    assert.equal(formatDeliverableTime(0, '  09:00 ', nowRef), '09:00');
    assert.equal(formatDeliverableTime(-1, 'fallback', nowRef), 'fallback');
    assert.equal(formatDeliverableTime(Number.NaN, 'nan-fallback', nowRef), 'nan-fallback');
    assert.equal(formatDeliverableTime(Number.POSITIVE_INFINITY, 'inf-fallback', nowRef), 'inf-fallback');
    assert.equal(formatDeliverableTime(1e20, 'overflow-fallback', nowRef), 'overflow-fallback');
    assert.equal(formatDeliverableTime('123', 'str-fallback', nowRef), 'str-fallback');

    const timedItems = buildDeliverableListItems(
      [
        {
          id: 'd-time',
          kind: 'image',
          path: '/out/chart.png',
          name: 'chart.png',
          messageId: 'm1',
          source: 'media_tag',
          modifiedAt: sameYearTs,
        },
        {
          id: 'd-notime',
          kind: 'html',
          path: '/out/no-time.html',
          name: 'no-time.html',
          messageId: 'm2',
          source: 'media_tag',
        },
      ],
      nowRef,
    );
    assert.equal(timedItems[0].modifiedAt, sameYearTs);
    assert.equal('modifiedAt' in timedItems[1], false);
    assert.equal(timedItems[1].modifiedAt, undefined);
    const timedHtml = renderInspectorArtifactsPane({
      deliverables: timedItems,
      activeFilePath: '',
      filterQuery: '',
    });
    assert.ok(timedHtml.includes('data-testid="desktop-artifact-time">12-02 14:35</span>'));

    const partialHtml = renderInspectorFileContent(
      {
        path: '/opt/data/profiles/newmediaboy/skills/x/out/lesson02.html',
        content: '<html><body></body></html>',
        preview: { inlinedHtml: '<html><body><img src="" data-preview-blocked="true"></body></html>', failedAssetCount: 2 },
      },
      { viewMode: 'rendered', showLineNumbers: false, wordWrap: false, searchQuery: '' },
    );
    assert.ok(partialHtml.includes('data-testid="inspector-preview-partial-banner"'));
    assert.ok(partialHtml.includes(t('inspector.previewPartialAssets', { count: '2' })));
    const frameOkHtml = renderInspectorFileContent(
      {
        path: '/opt/data/lesson02.html',
        content: '<html></html>',
        preview: { frameUrl: 'hermes-preview://x/lesson02.html', failedAssetCount: 2 },
      },
      { viewMode: 'rendered', showLineNumbers: false, wordWrap: false, searchQuery: '' },
    );
    assert.equal(frameOkHtml.includes('data-testid="inspector-preview-partial-banner"'), false);
    const noFailedBannerHtml = renderInspectorFileContent(
      {
        path: '/opt/data/lesson03.html',
        content: '<html><body>ok</body></html>',
        preview: { inlinedHtml: '<html><body>ok</body></html>', failedAssetCount: 0 },
      },
      { viewMode: 'rendered', showLineNumbers: false, wordWrap: false, searchQuery: '' },
    );
    assert.equal(noFailedBannerHtml.includes('Stryker was here!'), false);

    // filterDeliverableRows & renderInspectorArtifactsPane 完整矩阵（全 category、tone、previewUrl 协议、list/grid 图标、batch bar 文案）
    const mixedRows = buildDeliverableListItems([
      { id: 'r1', kind: 'image', path: '/w/a.png', name: 'a.png', previewUrl: 'javascript:alert(1)', messageId: 'm1', source: 'media_tag' },
      { id: 'r2', kind: 'image', path: '/w/b.png', name: 'b.png', previewUrl: 'http://cdn/b.png', messageId: 'm1', source: 'media_tag' },
      { id: 'r3', kind: 'html', path: '/w/c.html', name: 'c.html', messageId: 'm1', source: 'media_tag' },
      { id: 'r4', kind: 'video', path: '/w/d.mp4', name: 'd.mp4', messageId: 'm1', source: 'media_tag' },
      { id: 'r5', kind: 'markdown', path: '/w/e.md', name: 'e.md', messageId: 'm1', source: 'media_tag' },
      { id: 'r6', kind: 'other', path: '/w/f.ts', name: 'f.ts', messageId: 'm1', source: 'media_tag' },
      { id: 'r7', kind: 'document', path: '/w/ReportAlpha.pdf', name: 'ReportAlpha.pdf', messageId: 'm1', source: 'media_tag' },
    ], nowRef);
    assert.equal(filterDeliverableRows(mixedRows, 'b.png').length, 1);
    assert.equal(filterDeliverableRows(mixedRows, '', 'all').length, 7);
    assert.equal(filterDeliverableRows(mixedRows, '', 'image').length, 2);
    assert.equal(filterDeliverableRows(mixedRows, '', 'video').length, 1);
    assert.equal(filterDeliverableRows(mixedRows, '', 'doc').length, 4);
    assert.equal(filterDeliverableRows(mixedRows, '  PDF ', 'doc').map((r) => r.id).join(','), 'r7');
    assert.equal(filterDeliverableRows(mixedRows, 'reportalpha', 'doc').map((r) => r.id).join(','), 'r7');
    assert.equal(filterDeliverableRows(mixedRows, '/w/f.ts', 'doc').map((r) => r.id).join(','), 'r6');
    assert.equal(filterDeliverableRows(mixedRows, 'b.png', 'image').map((r) => r.id).join(','), 'r2');

    const emptyPane = renderInspectorArtifactsPane({
      deliverables: [],
      activeFilePath: '',
      filterQuery: '',
    });
    assert.ok(emptyPane.includes('data-testid="desktop-artifacts-empty"'));
    assert.equal(emptyPane.includes('inspector-artifact-chips'), false);

    const listPane = renderInspectorArtifactsPane({
      deliverables: mixedRows,
      activeFilePath: 'C:\\w\\e.md'.replace('C:', ''),
      filterQuery: '',
      categoryFilter: 'all',
      viewMode: 'list',
      selectMode: false,
      selectedPaths: ['/w/a.png'],
    });
    assert.ok(listPane.includes('inspector-artifacts-list'));
    assert.ok(listPane.includes(`title="${t('inspector.artifactsViewGrid')}"`));
    assert.ok(listPane.includes('inspector-artifact-thumb--html'));
    assert.ok(listPane.includes('inspector-artifact-thumb--video'));
    assert.ok(listPane.includes('inspector-artifact-thumb--doc'));
    assert.ok(listPane.includes('inspector-artifact-thumb--code'));
    assert.ok(listPane.includes('inspector-artifact-thumb-fallback'));
    assert.ok(listPane.includes('inspector-artifact-thumb-icon'));
    assert.ok(listPane.includes('src="http://cdn/b.png"'));
    assert.equal(listPane.includes('javascript:alert(1)'), false);
    assert.ok(listPane.includes('inspector-artifact-chip active" data-artifact-category="all" aria-selected="true"'));
    assert.ok(listPane.includes('class="inspector-artifact-chip " data-artifact-category="image" aria-selected="false"'));
    assert.ok(listPane.includes(`>${t('inspector.artifactsCatAll')}</span><span class="inspector-artifact-chip-num">7</span>`));
    assert.ok(listPane.includes(`>${t('inspector.artifactsCatImage')}</span><span class="inspector-artifact-chip-num">2</span>`));
    assert.ok(listPane.includes(`>${t('inspector.artifactsCatDoc')}</span><span class="inspector-artifact-chip-num">4</span>`));
    assert.ok(listPane.includes(`>${t('inspector.artifactsCatVideo')}</span><span class="inspector-artifact-chip-num">1</span>`));

    // Only-image deliverables -> doc/video counts = 0 -> no badge span or placeholder text
    const imgOnlyPane = renderInspectorArtifactsPane({
      deliverables: mixedRows.slice(0, 1),
      activeFilePath: '',
      filterQuery: '',
    });
    assert.equal(imgOnlyPane.includes(`>${t('inspector.artifactsCatDoc')}</span><span`), false);
    assert.equal(imgOnlyPane.includes('Stryker was here!'), false);

    // Grid active row + unselected check span in selectMode
    const gridActivePane = renderInspectorArtifactsPane({
      deliverables: mixedRows,
      activeFilePath: '/w/c.html',
      filterQuery: '',
      categoryFilter: 'doc',
      viewMode: 'grid',
      selectMode: true,
      selectedPaths: ['/w/e.md'],
    });
    assert.ok(gridActivePane.includes('inspector-artifact-grid-card inspector-artifact-grid-card--doc active '));
    assert.ok(gridActivePane.includes('inspector-artifact-grid-card inspector-artifact-grid-card--doc  selected'));
    assert.ok(gridActivePane.includes('class="inspector-artifact-check "'));
    assert.ok(gridActivePane.includes(t('inspector.artifactsSelectAll')));
    assert.equal(gridActivePane.includes('Stryker was here!'), false);

    const fullSelectedGridPane = renderInspectorArtifactsPane({
      deliverables: mixedRows,
      activeFilePath: '/w/b.png',
      filterQuery: 'z-no-match',
      categoryFilter: 'doc',
      viewMode: 'grid',
      selectMode: true,
      selectedPaths: ['/w/c.html'],
    });
    assert.ok(fullSelectedGridPane.includes('inspector-artifacts-grid'));
    assert.ok(fullSelectedGridPane.includes(`title="${t('inspector.artifactsViewList')}"`));
    assert.ok(fullSelectedGridPane.includes(t('inspector.artifactsNoMatch')));
    assert.ok(fullSelectedGridPane.includes('disabled'));

    const allSelPane = renderInspectorArtifactsPane({
      deliverables: mixedRows,
      activeFilePath: '',
      filterQuery: '',
      categoryFilter: 'video',
      viewMode: 'list',
      selectMode: true,
      selectedPaths: ['/w/d.mp4'],
    });
    assert.ok(allSelPane.includes(t('inspector.artifactsClearSelect')));
    assert.ok(allSelPane.includes(t('inspector.artifactsSelectedCount', { count: '1' })));
    assert.ok(allSelPane.includes(t('inspector.artifactsBatchDownload', { count: '1' })));
    assert.ok(allSelPane.includes('inspector-artifact-check checked'));
    assert.equal(allSelPane.includes('id="btn-artifacts-batch-download" class="inspector-artifacts-batch-btn" disabled'), false);

    // Grid video/image cards: cover active, selected, and empty extLabel branches
    const videoGridPane = renderInspectorArtifactsPane({
      deliverables: [
        { kind: 'image', path: '/w/img-active.png', name: 'img-active.png', previewUrl: 'data:image/png;base64,AA==' },
        { kind: 'video', path: '/w/vid-active.mp4', name: 'vid-active.mp4', extLabel: 'MP4' },
        { kind: 'video', path: '/w/vid-no-ext', name: 'vid-no-ext', extLabel: '' },
      ],
      activeFilePath: '/w/vid-active.mp4',
      filterQuery: '',
      categoryFilter: 'all',
      viewMode: 'grid',
      selectMode: true,
      selectedPaths: ['/w/img-active.png', '/w/vid-active.mp4'],
    });
    assert.ok(videoGridPane.includes('inspector-artifact-grid-card inspector-artifact-grid-card--media  selected'));
    assert.ok(
      videoGridPane.includes(
        'inspector-artifact-grid-card inspector-artifact-grid-card--media inspector-artifact-grid-card--video active selected',
      ),
    );
    assert.ok(videoGridPane.includes('<span class="inspector-artifact-grid-ext-pill">MP4</span>'));
    assert.ok(videoGridPane.includes('data-artifact-file="/w/vid-no-ext"'));
  });

  await tCtx.test('5. 视觉审查回归：隐藏目录降淡、无打开文件隐藏工具栏、零成果物单栏收窄', () => {
    const emptyFilesPod = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      activeTab: 'preview',
      openFiles: [],
      fileTreeState: {
        status: 'ready',
        rootPath: '/repo',
        source: 'local_fs',
        nodes: [
          { name: '.git', path: '/repo/.git', isDirectory: true },
          { name: '.env.example', path: '/repo/.env.example', isDirectory: false },
        ],
      },
    });
    assert.ok(emptyFilesPod.includes('data-has-file="false"'));
    assert.equal(emptyFilesPod.includes('class="inspector-action-toolbar"'), false);
    assert.ok(emptyFilesPod.includes('is-hidden-entry'));

    const emptyArtifactsPod = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      activeTab: 'artifacts',
      deliverables: [],
      openFiles: [],
    });
    assert.ok(emptyArtifactsPod.includes('data-artifacts-empty="true"'));
    assert.ok(emptyArtifactsPod.includes('data-inspector-tree-handle="true"'));
    assert.equal(emptyArtifactsPod.includes('class="inspector-artifact-count"'), false);
    assert.equal(emptyArtifactsPod.includes('id="btn-artifacts-select-mode"'), false);
    assert.equal(emptyArtifactsPod.includes('id="inspector-artifacts-filter-input"'), false);

    // Non-empty deliverables or openFile -> data-artifacts-empty="false"; toolbar toggle active states
    const artifactsWithFilePod = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      activeTab: 'artifacts',
      deliverables: [],
      openFiles: [{ path: '/repo/a.md', content: '# Title' }],
      activeFilePath: '/repo/a.md',
      viewMode: 'raw',
      searchOpen: true,
      showLineNumbers: true,
    });
    assert.ok(artifactsWithFilePod.includes('data-artifacts-empty="false"'));
    assert.ok(artifactsWithFilePod.includes(`id="btn-file-toggle-mode" class="icon-btn " title="${t('inspector.viewRendered')}"`));
    assert.ok(artifactsWithFilePod.includes('id="btn-file-search" class="icon-btn active-tool-btn"'));
    assert.ok(artifactsWithFilePod.includes(`id="btn-file-toggle-lineno" class="icon-btn active-tool-btn" title="${t('inspector.hideLineNumbers')}"`));

    const renderedTextPod = renderInspectionPod({
      collapsed: false,
      gatewayConnected: true,
      activeTab: 'preview',
      openFiles: [{ path: '/repo/a.md', content: '# Title' }],
      activeFilePath: '/repo/a.md',
      viewMode: 'rendered',
      searchOpen: false,
      showLineNumbers: false,
    });
    assert.ok(renderedTextPod.includes(`id="btn-file-toggle-mode" class="icon-btn active-tool-btn" title="${t('inspector.viewRaw')}"`));
    assert.ok(renderedTextPod.includes('id="btn-file-search" class="icon-btn "'));
    assert.ok(renderedTextPod.includes(`id="btn-file-toggle-lineno" class="icon-btn " title="${t('inspector.showLineNumbers')}"`));
  });
});
