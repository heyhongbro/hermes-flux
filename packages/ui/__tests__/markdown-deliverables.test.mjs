import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdownCore } from '../dist/lib/markdown.js';

test('markdown: 空串、裸路径自动包装、结尾标点剥离、围栏与保护区跳过以及缓存', () => {
  assert.equal(renderMarkdownCore(''), '');
  assert.equal(renderMarkdownCore('MEDIA:/only/media/line.png'), '');

  // deliverableFiles wrapping (even non-auto-clickable relative .txt) + start-of-string + Windows path + invalid drive
  const relDelivHtml = renderMarkdownCore('Check scripts/build.txt done', { deliverableFiles: ['scripts/build.txt'] });
  assert.ok(relDelivHtml.includes('data-preview-file="scripts/build.txt"'), 'deliverableFiles 中的相对文本文件应被裸路径包装');
  const invalidDriveHtml = renderMarkdownCore('Not drive 1:/bad.png but C:\\proj\\win.png...', { deliverableFiles: [] });
  assert.equal(invalidDriveHtml.includes('data-preview-file="1:/bad.png"'), false, '数字盘符不得被匹配为 Windows 路径');
  assert.ok(invalidDriveHtml.includes('C:\\proj\\win.png') && invalidDriveHtml.includes('data-preview-file="C:\\proj\\win.png"'));
  assert.ok(invalidDriveHtml.includes('...'));

  const startHtml = renderMarkdownCore('Z:/proj/start.png...', { deliverableFiles: [] });
  assert.ok(startHtml.includes('data-preview-file="Z:/proj/start.png"'), '行首与 Windows 盘符路径必须包装');
  assert.ok(startHtml.includes('...'), '多位末尾标点 ... 必须留在 <code> 外');
  assert.equal(/data-preview-file="[^"]*\."/.test(startHtml), false);

  const htmlPunct = renderMarkdownCore('Check /out/report.md!! And ~/out/shot.png...', {
    deliverableFiles: ['/out/report.md'],
  });
  assert.ok(htmlPunct.includes('data-preview-file="/out/report.md"'), '已知交付路径必须可点击');
  assert.equal(/data-preview-file="[^"]*!"/.test(htmlPunct), false, '结尾标点 ! 不得被吞入路径');
  assert.ok(htmlPunct.includes('!!'), '多位结尾标点 !! 必须完整保留在正文中');
  assert.ok(htmlPunct.includes('data-preview-file="~/out/shot.png"'), '自动可点击波浪号图径应可点');
  assert.equal(/data-preview-file="[^"]*\.png\."/.test(htmlPunct), false, '结尾标点 . 不得被吞入路径');
  assert.ok(htmlPunct.includes('...'), '多位结尾标点 ... 必须保留在正文中');

  // 非自动可点击路径：无 knownFiles 不包裹，有 knownFiles 匹配时包裹
  const nonAuto = 'Check src/app.ts please.';
  const plainNoKnown = renderMarkdownCore(nonAuto, { knownFiles: [] });
  assert.equal(plainNoKnown.includes('data-preview-file'), false);
  const linkedKnown = renderMarkdownCore(nonAuto, { knownFiles: ['src/app.ts'] });
  assert.ok(linkedKnown.includes('data-preview-file="src/app.ts"'));

  // 受保护片段与围栏代码块：行首缩进围栏有效、行中 ``` 不开启围栏、`` 多反引号与链接/协议URL 均不受污染
  const protectedMd = [
    'Use `/out/single.png` and ```/out/triple.png``` and ``a`b/out/multi.png``',
    'Links [lbl](/out/in-link.png) and ![alt](/out/in-img.png)',
    'Angle <http://a.com/x.png> </out/ang.png> and url http://h.com/x.png and ftp://h.com/y.png and javascript:void(0)',
    'Inline ``` fence token on line then /out/after-inline.png',
    '  ```',
    '/out/indented-fence.png',
    '  ```',
    '~~~',
    '/out/tilde.png',
    '~~~',
    'After fence /out/outside.png',
  ].join('\n');
  const protectedHtml = renderMarkdownCore(protectedMd, { knownFiles: ['/out/indented-fence.png', '/out/tilde.png'] });
  assert.equal(protectedHtml.includes('data-preview-file="/out/indented-fence.png"'), false);
  assert.equal(protectedHtml.includes('data-preview-file="/out/tilde.png"'), false);
  assert.equal(protectedHtml.includes('<code>/out/triple.png'), false, '多反引号 inline codespan 不得被裸路径包装拆分');
  assert.equal(protectedHtml.includes('<code>`'), false);
  assert.equal(protectedHtml.includes('[lbl]('), false, 'Markdown 链接不得被裸路径包装破坏成文本');
  assert.equal(protectedHtml.includes('![alt]('), false, 'Markdown 图片不得被裸路径包装破坏成文本');
  assert.equal(protectedHtml.includes('<code>/out/ang.png'), false);
  assert.equal(protectedHtml.includes('href="http://h.com/<code>'), false);
  assert.equal(protectedHtml.includes('href="ftp://h.com/<code>'), false);
  assert.ok(protectedHtml.includes('data-preview-file="/out/after-inline.png"'));
  assert.ok(protectedHtml.includes('data-preview-file="/out/outside.png"'));

  // 各类协议 URL 与 行首/行尾边界 protected span 绝不能生成 <code>
  for (const protoLine of [
    'http://h.com/x.png',
    'https://h.com/y.png',
    'mailto:user/a.png',
    'tel:+1/2.png',
    'blob:https://x/a.png',
    'data:text/plain,/z.png',
    'ftp://h.com/z.png',
    '`edge.png`',
  ]) {
    const out = renderMarkdownCore(protoLine, {});
    if (protoLine !== '`edge.png`') {
      assert.equal(out.includes('<code>'), false, `${protoLine} 不得破坏协议链接出 <code>`);
    } else {
      assert.equal(out.includes('undefined'), false);
    }
  }

  // Cache hit when called with deliverableFiles / resolvedAssetUrls
  const first = renderMarkdownCore('See /out/c.png', { deliverableFiles: ['/out/c.png'], resolvedAssetUrls: { '/out/c.png': 'data:image/png;base64,AA==' } });
  const second = renderMarkdownCore('See /out/c.png', { deliverableFiles: ['/out/c.png'], resolvedAssetUrls: { '/out/c.png': 'data:image/png;base64,AA==' } });
  assert.equal(first, second);
});
