/**
 * 会话与回合成果物纯领域提取与 MEDIA 标签剥离单元测试
 * (packages/core/__tests__/session/deliverables.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyDeliverableKind,
  normalizeDeliverableKey,
  stripMediaTags,
  isExcludedSystemOrPlaceholderPath,
  collectReadOnlyToolPaths,
  extractCandidateMentionPaths,
  extractMessageDeliverables,
  extractTurnDeliverables,
  extractSessionDeliverables,
  extractUnverifiedCandidatePaths,
  findInlineReferencedDeliverableKeys,
  isAutoClickableProseFilePath,
} from '../../dist/session/deliverables.js';

test('classifyDeliverableKind & normalizeDeliverableKey: MIME / 扩展名 / DataURL 与路径键归一化', () => {
  assert.equal(classifyDeliverableKind(''), 'file');
  assert.equal(classifyDeliverableKind('unknown', 'image/webp'), 'image');
  assert.equal(classifyDeliverableKind('unknown', 'video/quicktime'), 'video');
  assert.equal(classifyDeliverableKind('unknown', 'text/html'), 'html');
  assert.equal(classifyDeliverableKind('unknown', 'text/markdown'), 'markdown');
  assert.equal(classifyDeliverableKind('plain', undefined), 'file');
  assert.equal(classifyDeliverableKind('plain', 'application/octet-stream'), 'file');
  assert.equal(classifyDeliverableKind('data:image/png;base64,AAAA'), 'image');
  assert.equal(classifyDeliverableKind('data:video/mp4;base64,BBBB'), 'video');
  assert.equal(classifyDeliverableKind('/out/report.pdf   ?v=1#top'), 'document');
  assert.equal(classifyDeliverableKind('/out/trailing/'), 'file');
  assert.equal(classifyDeliverableKind('.html'), 'file');
  assert.equal(classifyDeliverableKind('.pdf'), 'file');
  assert.equal(classifyDeliverableKind('clip.webm'), 'video');
  assert.equal(classifyDeliverableKind('  CLIP.JPG  '), 'image');
  assert.equal(classifyDeliverableKind('/out/preview.htm?v=2#frag'), 'html');
  assert.equal(classifyDeliverableKind('/out/PREVIEW.HTML'), 'html');
  assert.equal(classifyDeliverableKind('/out/.gitignore'), 'file');
  assert.equal(classifyDeliverableKind('/out/README.mdx'), 'markdown');
  assert.equal(classifyDeliverableKind('/out/report.pdf'), 'document');
  assert.equal(classifyDeliverableKind('/out/config.yaml'), 'document');
  assert.equal(classifyDeliverableKind('/out/config.yml'), 'document');
  assert.equal(classifyDeliverableKind('/repo/main.ts'), 'file');

  assert.equal(normalizeDeliverableKey('./C:\\Work\\Out\\chart.png:12:4'), 'C:/Work/Out/chart.png');
  assert.equal(normalizeDeliverableKey('""\'/out/a.png\'""'), '/out/a.png');
  assert.equal(normalizeDeliverableKey('./sub/./a.ts:10:20'), 'sub/./a.ts');
  assert.equal(normalizeDeliverableKey('/out/a.ts:42'), '/out/a.ts');
  assert.equal(normalizeDeliverableKey('/out/a.ts:1:2/extra'), '/out/a.ts:1:2/extra');
  assert.equal(normalizeDeliverableKey('/out/dir///'), '/out/dir');
  assert.equal(normalizeDeliverableKey('`C:\\Work\\Out\\chart.png`'), 'C:/Work/Out/chart.png');
  assert.equal(normalizeDeliverableKey('C:\\Work\\Out\\chart.png/'), 'C:/Work/Out/chart.png');
  assert.equal(normalizeDeliverableKey('   '), '');
  assert.equal(normalizeDeliverableKey('  DATA:image/png;base64,A1  '), 'DATA:image/png;base64,A1');
  assert.equal(normalizeDeliverableKey('  BLOB:https://app/id1  '), 'BLOB:https://app/id1');
  assert.equal(normalizeDeliverableKey('  HTTP://cdn.example.com/a.png  '), 'HTTP://cdn.example.com/a.png');
  assert.equal(normalizeDeliverableKey('  HTTPS://cdn.example.com/a.png?v=1  '), 'HTTPS://cdn.example.com/a.png?v=1');
});

test('stripMediaTags: 剥离真实 MEDIA 指令、忽略畸形值与完整保留围栏代码块（含闭合后恢复）', () => {
  // 非法或空输入守卫
  assert.deepEqual(stripMediaTags(''), { cleanText: '', mediaPaths: [] });
  assert.deepEqual(stripMediaTags(null), { cleanText: '', mediaPaths: [] });
  assert.deepEqual(stripMediaTags(undefined), { cleanText: '', mediaPaths: [] });
  assert.equal(stripMediaTags(123).mediaPaths.length, 0);
  assert.deepEqual(stripMediaTags('plain body without tag'), { cleanText: 'plain body without tag', mediaPaths: [] });

  const input = [
    'MEDIA:/out/head.png',
    '先看渲染结果：',
    'MEDIA:https://cdn.example.com/chart.png',
    'MEDIA:https://cdn.example.com/render/1',
    'MEDIA:http://cdn.example.com/render/2',
    'MEDIA:data:video/mp4;base64,VVVV',
    'MEDIA:""',
    'inline   \t  MEDIA:/out/inline.png  \t ',
    '',
    '',
    'A\nMEDIA:/out/solo.png\nB',
    'no-spaceMEDIA:/out/attached.png',
    '```markdown',
    'MEDIA:/fake/example-in-backticks.png',
    '```',
    '   ```js',
    'MEDIA:/fake/indented-fence.png',
    '   ```',
    '~~~txt',
    'MEDIA:/fake/example-in-tilde.png',
    '~~~',
    '非法语法保留 MEDIA:not_a_path_without_dot_or_slash',
    'MEDIA:#sec/a.png MEDIA:mailto:a@b.com/a.pdf MEDIA:tel:100/a.png MEDIA:data:application/pdf;base64,AA== MEDIA:data:text/plain;base64,QQ== MEDIA:vbscript:run MEDIA:javascript:safe.png MEDIA:data:text/html;base64,QQ==',
    'MEDIA:report.pdf MEDIA:notes.unknown MEDIA:enddata:x',
    'MEDIA:C:\\output\\demo.mp4',
  ].join('\n');

  const stripped = stripMediaTags(input);
  assert.deepEqual(stripped.mediaPaths, [
    '/out/head.png',
    'https://cdn.example.com/chart.png',
    'https://cdn.example.com/render/1',
    'http://cdn.example.com/render/2',
    'data:video/mp4;base64,VVVV',
    '/out/inline.png',
    '/out/solo.png',
    'report.pdf',
    'C:\\output\\demo.mp4',
  ]);
  assert.equal(stripped.cleanText.includes('MEDIA:/fake/example-in-backticks.png'), true, '围栏内示例代码必须完整保留');
  assert.equal(stripped.cleanText.includes('MEDIA:/fake/indented-fence.png'), true, '缩进围栏必须完整保留');
  assert.equal(stripped.cleanText.includes('MEDIA:/fake/example-in-tilde.png'), true, '波浪围栏内示例代码必须完整保留');
  assert.equal(stripped.cleanText.includes('MEDIA:not_a_path_without_dot_or_slash'), true, '非路径字面量不得误删');
  assert.equal(stripped.cleanText.includes('MEDIA:#sec/a.png'), true, '带后缀锚点也不得剥离');
  assert.equal(stripped.cleanText.includes('MEDIA:mailto:a@b.com/a.pdf'), true);
  assert.equal(stripped.cleanText.includes('MEDIA:tel:100/a.png'), true);
  assert.equal(stripped.cleanText.includes('MEDIA:data:text/plain;base64,QQ=='), true);
  assert.equal(stripped.cleanText.includes('no-spaceMEDIA:/out/attached.png'), true);
  assert.ok(stripped.cleanText.includes('\ninline\n\nA\nB\n'));
  assert.equal(stripped.cleanText.includes('inline   '), false, '同行剥离后尾空白必须清空');
  assert.equal(stripped.cleanText.includes('\n\n\n'), false, '连续空行必须收敛为最多两个换行');
  assert.equal(stripped.cleanText.includes('chart.png'), false);
  assert.equal(stripped.cleanText.includes('demo.mp4'), false);
});

test('extractMessageDeliverables: 仅 MEDIA: 进入成果物清单，写工具/附件/Markdown 链接不进清单', () => {
  const ok2048 = `/out/${'a'.repeat(2039)}.png`;
  const longPath = `/out/${'a'.repeat(2040)}.png`;

  const items = extractMessageDeliverables({
    id: 'm-ast',
    role: 'assistant',
    content: [
      'MEDIA:/out/direct-chart.png',
      `MEDIA:${ok2048}`,
      `MEDIA:${longPath}`,
      'MEDIA:/out/bad\x1f.png',
      'MEDIA:/etc/hosts',
      'MEDIA:/path/to/demo.png',
      'MEDIA:javascript:alert(1)',
      '![ok](https://cdn.example.com/arch.png)',
      '[文档](/out/spec.pdf)',
      '/opt/data/profiles/newmediaboy/skills/creative/wechat-cover-studio/scripts/out/lesson02-combo.png',
      '```md',
      'MEDIA:/fake/in-fence.png',
      '```',
    ].join('\n'),
    toolCalls: [
      null,
      { id: 't-read', name: 'read_file', args: '{"path":"/secret/key.txt"}', output: '/secret/key.txt' },
      { id: 't-term', name: 'terminal', args: 'cat /etc/hosts', output: 'MEDIA:/out/from-term.mp4\n/not/a/deliverable.png' },
      { id: 't-write', name: 'write_file', args: JSON.stringify({ path: '/opt/data/projects/mp-langchao/covers-lesson02.json' }) },
      { id: 't-img', name: 'generate_image', imagePath: '/out/tool-img.png', args: '{}' },
    ],
    attachments: [
      { id: 'att-img', name: 'att.png', type: 'image', path: '/out/att-img.png' },
    ],
  });

  const paths = items.map((d) => d.path);
  assert.deepEqual(paths, ['/out/from-term.mp4', '/out/direct-chart.png', ok2048]);
  assert.ok(items.every((d) => d.source === 'media_tag'));
  assert.equal(paths.includes('/opt/data/projects/mp-langchao/covers-lesson02.json'), false, '写工具配置文件不得进清单');
  assert.equal(paths.includes('/out/tool-img.png'), false, '非 MEDIA: 工具生图不得进清单');
  assert.equal(paths.includes('/out/att-img.png'), false, '非 MEDIA: 附件不得进清单');
  assert.equal(paths.includes('/out/spec.pdf'), false, 'Markdown 链接不得进清单');
  assert.equal(paths.includes('/etc/hosts'), false, '系统目录 MEDIA 不得进清单');
  assert.equal(paths.includes('/path/to/demo.png'), false, '占位路径 MEDIA 不得进清单');
  assert.equal(paths.includes('/fake/in-fence.png'), false, '围栏代码块内 MEDIA 不得进清单');
  assert.equal(paths.includes(longPath), false, '超长路径不得进清单');

  // content 缺省 undefined 时安全跳过
  assert.deepEqual(extractMessageDeliverables({ id: 'm-nocontent', role: 'assistant' }), []);

  // 非 assistant 消息（user / system）绝不提取产物
  assert.deepEqual(
    extractMessageDeliverables({ id: 'u1', role: 'user', content: 'MEDIA:/out/user-upload.png' }),
    [],
  );
  const turnItems = extractTurnDeliverables([
    { id: 'u1', role: 'user', content: 'MEDIA:/out/user.png' },
    { id: 'a1', role: 'assistant', content: 'MEDIA:/out/a.png' },
    { id: 'a2', role: 'assistant', content: 'MEDIA:/out/a.png\nMEDIA:/out/b.html' },
  ]);
  assert.deepEqual(turnItems.map((d) => d.path), ['/out/a.png', '/out/b.html']);

  // extractSessionDeliverables 最新消息产出排在最前并全局去重
  const sessionItems = extractSessionDeliverables([
    { id: 'a1', role: 'assistant', content: 'MEDIA:/out/first.png\nMEDIA:/out/shared.png' },
    { id: 'a2', role: 'assistant', content: 'MEDIA:/out/latest.html\nMEDIA:/out/shared.png' },
  ]);
  const sessionOut = sessionItems.map((d) => d.path);
  assert.equal(sessionOut.length, 3);
  assert.ok(sessionOut.indexOf('/out/latest.html') < sessionOut.indexOf('/out/first.png'));
  assert.ok(sessionOut.indexOf('/out/shared.png') < sessionOut.indexOf('/out/first.png'));
});

test('extractTurnDeliverables / findInlineReferencedDeliverableKeys: MEDIA 去重与时间解析优先级', () => {
  const htmlPath = '/workspace/demo-project/drafts/release-report.html';
  const pngPath = '/workspace/demo-project/drafts/img/release-timeline.png';

  const turnMessages = [
    {
      id: 'm-1',
      role: 'assistant',
      rawTimestamp: 1700000100000,
      timestamp: '14:00',
      content: [
        `- 报告：\`${htmlPath}\``,
        `MEDIA:${htmlPath}`,
        `MEDIA:${pngPath}`,
        'MEDIA:/out/fallback-label.png',
      ].join('\n'),
    },
  ];

  const turnDeliverables = extractTurnDeliverables(turnMessages, {
    fileModifiedTimes: {
      [htmlPath]: 1700000999000,
    },
  });
  const byPath = new Map(turnDeliverables.map((d) => [d.path, d]));
  assert.equal(byPath.get(htmlPath)?.modifiedAt, 1700000999000, '物理 fileModifiedTimes 优先于消息时间戳');
  assert.equal(byPath.get(pngPath)?.modifiedAt, 1700000100000, '无物理 mtime 时回退消息 rawTimestamp');

  const strLabelItems = extractMessageDeliverables({
    id: 'm-str-ts',
    role: 'assistant',
    timestamp: '14:35',
    content: 'MEDIA:/out/str-ts.png',
  });
  assert.equal(strLabelItems[0]?.modifiedAt, undefined);
  assert.equal(strLabelItems[0]?.timestampLabel, '14:35');

  const isoItems = extractMessageDeliverables({
    id: 'm-iso-ts',
    role: 'assistant',
    timestamp: '2026-12-02T06:35:00.000Z',
    content: 'MEDIA:/out/iso-ts.png',
  });
  assert.equal(isoItems[0]?.modifiedAt, Date.parse('2026-12-02T06:35:00.000Z'));

  const numSecItems = extractMessageDeliverables({
    id: 'm-num-sec',
    role: 'assistant',
    timestamp: 1700000200,
    content: 'MEDIA:/out/num-sec.png',
  });
  assert.equal(numSecItems[0]?.modifiedAt, 1700000200000);

  const strSecItems = extractMessageDeliverables({
    id: 'm-str-sec',
    role: 'assistant',
    timestamp: '1700000300',
    content: 'MEDIA:/out/str-sec.png',
  });
  assert.equal(strSecItems[0]?.modifiedAt, 1700000300000);

  // 去重合并时升级 modifiedAt
  const mergedTime = extractTurnDeliverables([
    { id: 'm-t1', role: 'assistant', content: 'MEDIA:/out/merge.png' },
    { id: 'm-t2', role: 'assistant', rawTimestamp: 1700000400000, content: 'MEDIA:/out/merge.png' },
  ]);
  assert.equal(mergedTime[0]?.modifiedAt, 1700000400000);

  // 正文原地引用去重键识别
  const inlineKeys = findInlineReferencedDeliverableKeys(turnMessages[0].content, turnDeliverables);
  assert.equal(inlineKeys.has(normalizeDeliverableKey(htmlPath)), true);
  assert.equal(inlineKeys.has(normalizeDeliverableKey(pngPath)), false, '仅出现在 MEDIA: 的条目保留在底部卡片');
});

test('isAutoClickableProseFilePath: 媒体与成品文档绝对路径放行，源码/配置/系统/危险路径拦截', () => {
  assert.equal(
    isAutoClickableProseFilePath('/opt/data/profiles/newmediaboy/skills/creative/wechat-cover-studio/scripts/out/lesson02-combo.png'),
    true,
  );
  assert.equal(isAutoClickableProseFilePath('/opt/xxx/xx.jpg'), true);
  assert.equal(isAutoClickableProseFilePath('~/docs/report.pdf'), true);
  assert.equal(isAutoClickableProseFilePath('C:\\out\\report.html'), true);

  assert.equal(isAutoClickableProseFilePath('/opt/app/config.yaml'), false);
  assert.equal(isAutoClickableProseFilePath('/opt/app/main.py'), false);
  assert.equal(isAutoClickableProseFilePath('/opt/app/covers-lesson02.json'), false);
  assert.equal(isAutoClickableProseFilePath('/etc/hosts.png'), false);
  assert.equal(isAutoClickableProseFilePath('/path/to/demo.png'), false);
  assert.equal(isAutoClickableProseFilePath('/opt/app/.env/secret.png'), false);
  assert.equal(isAutoClickableProseFilePath('relative/chart.png'), false);
  assert.equal(isAutoClickableProseFilePath('/single.png'), false);
  assert.equal(isAutoClickableProseFilePath('javascript:alert(1)//a.png'), false);
});

test('classifyDeliverableKind & stripMediaTags: 补充大小写 MIME、文档扩展名与 CRLF/尖括号边界', () => {
  assert.equal(classifyDeliverableKind('unknown', 'IMAGE/PNG'), 'image');
  assert.equal(classifyDeliverableKind('unknown', 'VIDEO/WEBM'), 'video');
  assert.equal(classifyDeliverableKind('unknown', 'TEXT/HTML'), 'html');
  assert.equal(classifyDeliverableKind('unknown', 'TEXT/MARKDOWN'), 'markdown');

  for (const docPath of [
    '/out/data.csv',
    '/out/table.tsv',
    '/out/notes.txt',
    '/out/config.json',
    '/out/feed.xml',
    '/out/spec.docx',
    '/out/sheet.xlsx',
    '/out/slides.pptx',
    '/out/memo.rtf',
  ]) {
    assert.equal(classifyDeliverableKind(docPath), 'document', `${docPath} must be document`);
  }
  assert.equal(classifyDeliverableKind('/out/guide.markdown'), 'markdown');
  assert.equal(classifyDeliverableKind('/out/notes.md'), 'markdown');

  const crlfRes = stripMediaTags('MEDIA:/out/crlf-1.png\r\n正文段落\r\nMEDIA:</out/angled.png>\r\nMEDIA:/out/crlf-2.png');
  assert.deepEqual(crlfRes.mediaPaths, ['/out/crlf-1.png', '/out/crlf-2.png']);
  assert.equal(crlfRes.cleanText.includes('MEDIA:</out/angled.png>'), true);
  assert.equal(crlfRes.cleanText.includes('正文段落'), true);
});

test('isExcludedSystemOrPlaceholderPath: 系统目录、UNC、占位符与合法工作区路径边界', () => {
  assert.equal(isExcludedSystemOrPlaceholderPath(''), true);
  assert.equal(isExcludedSystemOrPlaceholderPath('   '), true);
  assert.equal(isExcludedSystemOrPlaceholderPath('//fileserver/share/report.png'), true);

  const systemPrefixes = [
    '/etc',
    '/proc',
    '/sys',
    '/dev',
    '/usr',
    '/bin',
    '/sbin',
    '/lib',
    '/lib64',
    '/boot',
    '/var/log',
    '/path/to',
    '/your',
    'c:/windows',
    'c:/program files',
    'c:/program files (x86)',
  ];
  for (const prefix of systemPrefixes) {
    assert.equal(isExcludedSystemOrPlaceholderPath(prefix), true, `exact ${prefix}`);
    assert.equal(isExcludedSystemOrPlaceholderPath(`${prefix}/entry.txt`), true, `subpath ${prefix}/entry.txt`);
  }

  assert.equal(isExcludedSystemOrPlaceholderPath('C:\\Windows\\System32\\cmd.exe'), true);
  assert.equal(isExcludedSystemOrPlaceholderPath('C:\\Program Files (x86)\\App\\run.exe'), true);
  assert.equal(isExcludedSystemOrPlaceholderPath('/workspace/path/to/demo.png'), true);

  for (const allowed of [
    '/workspace/report.md',
    '/etc-custom/a.md',
    '/bin2/run.sh',
    '/var/logs/a.txt',
    'C:/work/chart.png',
    '/my/your-notes.md',
  ]) {
    assert.equal(isExcludedSystemOrPlaceholderPath(allowed), false, `allowed ${allowed}`);
  }
});

test('collectReadOnlyToolPaths: 只读工具参数/输出、Shell 命令解析与写命令隔离', () => {
  const nonAssistantOnly = collectReadOnlyToolPaths([
    null,
    { id: 'u1', role: 'user', toolCalls: [{ name: 'read_file', args: '{"path":"/user/skip.ts"}' }] },
    { id: 's1', role: 'system', toolCalls: [{ name: 'read_file', args: '{"path":"/sys/skip.ts"}' }] },
  ]);
  assert.equal(nonAssistantOnly.size, 0);

  const collected = collectReadOnlyToolPaths([
    {
      id: 'a-ro',
      role: 'assistant',
      toolCalls: [
        null,
        {
          name: 'read_file',
          rawArgs: { path: '/ro/raw-path.ts', file_path: '/ro/raw-file-path.md', files: ['/ro/raw-arr.json'] },
        },
        { name: 'view', args: JSON.stringify({ filePath: '/ro/json-args.tsx' }) },
        {
          name: 'grep',
          args: 'grep needle /ro/plain-arg.ts',
          output: JSON.stringify({ resolved_path: '/ro/out-resolved.py', output_path: '/ro/out-path.yaml' }),
        },
        { name: 'read_file', args: 123 },
        { name: 'terminal', rawArgs: { command: 'cat /ro/sh-command.ts' } },
        { name: 'bash', rawArgs: { cmd: 'head /ro/sh-cmd.md' } },
        { name: 'sh', rawArgs: { script: 'tail /ro/sh-script.json' } },
        { name: 'powershell', rawArgs: { code: 'less /ro/sh-code.py' } },
        { name: 'zsh', rawArgs: ['arr'], args: 'stat /ro/sh-fallback-args.ts' },
        { name: 'pwsh', rawArgs: 'wc /ro/sh-raw-str.md' },
        { name: 'cmd', rawArgs: 42 },
        { name: 'run_command', args: '   ' },
        {
          name: 'execute_code',
          args: JSON.stringify({
            command: 'cat /ro/c1.ts && head /ro/c2.md || tail /ro/c3.json; grep pat /ro/c4.txt | wc /ro/c5.py\nstat /ro/c6.yaml',
          }),
        },
        // 写类暗示或混合未知命令不可记为只读
        { name: 'terminal', args: JSON.stringify({ command: 'cat /wr/in.txt > /wr/redir.txt' }) },
        { name: 'terminal', args: JSON.stringify({ command: 'echo ok >>/wr/append.txt' }) },
        { name: 'terminal', args: JSON.stringify({ command: 'tee /wr/tee.txt' }) },
        { name: 'terminal', args: JSON.stringify({ command: 'cp /wr/cp1.txt /wr/cp2.txt' }) },
        { name: 'terminal', args: JSON.stringify({ command: 'mv /wr/mv1.txt /wr/mv2.txt' }) },
        { name: 'terminal', args: JSON.stringify({ command: 'rm /wr/rm.txt' }) },
        { name: 'terminal', args: JSON.stringify({ command: 'touch /wr/touch.txt' }) },
        { name: 'terminal', args: JSON.stringify({ command: 'mkdir /wr/dir/sub.txt' }) },
        { name: 'terminal', args: JSON.stringify({ command: 'python3 /wr/script.py' }) },
        { name: 'terminal', args: JSON.stringify({ command: 'node /wr/run.mjs' }) },
        { name: 'terminal', args: JSON.stringify({ command: 'sed -i s/a/b/ /wr/sed.txt' }) },
        { name: 'terminal', args: JSON.stringify({ command: 'curl -o /wr/dl.zip https://cdn.example.com/a.zip' }) },
        { name: 'terminal', args: JSON.stringify({ command: 'wget /wr/wg.zip' }) },
        { name: 'terminal', args: JSON.stringify({ command: 'cat /wr/mix1.ts && custom_gen /wr/mix2.ts' }) },
        { name: 'write_file', args: JSON.stringify({ path: '/wr/write-tool.ts' }) },
      ],
    },
  ]);

  for (const expected of [
    '/ro/raw-path.ts',
    '/ro/raw-file-path.md',
    '/ro/raw-arr.json',
    '/ro/json-args.tsx',
    '/ro/plain-arg.ts',
    '/ro/out-resolved.py',
    '/ro/out-path.yaml',
    '/ro/sh-command.ts',
    '/ro/sh-cmd.md',
    '/ro/sh-script.json',
    '/ro/sh-code.py',
    '/ro/sh-fallback-args.ts',
    '/ro/sh-raw-str.md',
    '/ro/c1.ts',
    '/ro/c2.md',
    '/ro/c3.json',
    '/ro/c4.txt',
    '/ro/c5.py',
    '/ro/c6.yaml',
  ]) {
    assert.equal(collected.has(expected), true, `expected read-only key ${expected}`);
  }

  for (const excluded of [
    '/wr/in.txt',
    '/wr/redir.txt',
    '/wr/append.txt',
    '/wr/tee.txt',
    '/wr/cp1.txt',
    '/wr/cp2.txt',
    '/wr/mv1.txt',
    '/wr/mv2.txt',
    '/wr/rm.txt',
    '/wr/touch.txt',
    '/wr/dir/sub.txt',
    '/wr/script.py',
    '/wr/run.mjs',
    '/wr/sed.txt',
    '/wr/dl.zip',
    '/wr/wg.zip',
    '/wr/mix1.ts',
    '/wr/mix2.ts',
    '/wr/write-tool.ts',
  ]) {
    assert.equal(collected.has(excluded), false, `must not collect write/non-ro key ${excluded}`);
  }
});

test('extractCandidateMentionPaths: MEDIA/Markdown/URL 剥离、空格隔离、反引号与裸路径边界', () => {
  assert.deepEqual(
    extractCandidateMentionPaths([
      null,
      { id: 'u1', role: 'user', content: '/user/only.md' },
      { id: 's1', role: 'system', content: '/sys/only.md' },
      { id: 'a-empty', role: 'assistant', content: '' },
      {
        id: 'a-fence',
        role: 'assistant',
        content: '```md\n/fake/in-backtick-fence.md\n```\n~~~txt\n/fake/in-tilde-fence.md\n~~~',
      },
    ]),
    [],
  );

  assert.deepEqual(
    extractCandidateMentionPaths([
      {
        id: 'a-media-adj',
        role: 'assistant',
        content: [
          'MEDIA:/out/m1.png',
          'see MEDIA:/out/m2.png /out/after-media.png',
          'foo[doc](/out/ml.pdf)/out/after-link.md',
          'foo![img](/out/mi.png)/out/after-img.md',
          'foo`/out/in-bt.ts`/out/after-bt.md',
        ].join('\n'),
      },
    ]),
    ['/out/in-bt.ts', '/out/after-media.png', '/out/after-link.md', '/out/after-img.md', '/out/after-bt.md'],
  );

  assert.deepEqual(
    extractCandidateMentionPaths([
      {
        id: 'a-schemes',
        role: 'assistant',
        content: [
          'http://cdn.example.com/a.png https://cdn.example.com/b.png',
          'HTTP:sub/http-colon.md HTTPS:sub/https-colon.md ftp:sub/ftp.md blob:sub/blob.md',
          'mailto:sub/mail.md tel:sub/tel.md javascript:sub/js.md vbscript:sub/vb.md',
          'DATA:sub/data-upper.png data:image/png;base64,AAAA',
          '`https://cdn.example.com/in-bt.png` `http://cdn.example.com/in-bt.png` `ftp://x/a.md`',
          '`mailto:sub/bt-mail.md` `tel:sub/bt-tel.md` `javascript:alert.js` `vbscript:sub/x.vbs`',
          '`blob:https://app/b1` `data:image/png;base64,AAA` `#anchor/sub.md` `/out/dir/` `plain.md` `/etc/hosts` `/out/bad.unknownext`',
          '/out/valid-after-schemes.md',
        ].join(' '),
      },
    ]),
    ['/out/valid-after-schemes.md'],
  );

  const candidates = extractCandidateMentionPaths([
    {
      id: 'a-delims',
      role: 'assistant',
      content: [
        '/out/bol.md',
        '`/out/bt.ts:12:4` `C:\\win\\report.pdf?v=1#top` `./rel/chart.png` `src/app.tsx`',
        '(/out/paren.md) [/out/brack.md] {/out/brace.md} "/out/dq.md" \'/out/sq.md\'',
        '说明：/out/zhcolon.md。图1、/out/dunhao.png；',
        '/out/c1.md,/out/c2.md D:\\out\\win.png ../up/file.py',
        '`C:\\out\\dup.png:10` and C:/out/dup.png',
      ].join('\n'),
    },
  ]);

  assert.deepEqual(candidates, [
    '/out/bt.ts',
    'C:\\win\\report.pdf?v=1#top',
    './rel/chart.png',
    'src/app.tsx',
    'C:\\out\\dup.png',
    '/out/bol.md',
    '/out/paren.md',
    '/out/brack.md',
    '/out/brace.md',
    '/out/dq.md',
    '/out/sq.md',
    '/out/zhcolon.md',
    '/out/dunhao.png',
    '/out/c1.md',
    '/out/c2.md',
    'D:\\out\\win.png',
    '../up/file.py',
  ]);
});

test('extractMessageDeliverables: 透传并合并 gatewayId（含去重升级与缺失回填）', () => {
  const withGw = extractMessageDeliverables({
    id: 'm-gw-1',
    gatewayId: 'gw-alpha',
    role: 'assistant',
    content: 'MEDIA:/out/gw.png',
    toolCalls: [{ id: 'tc-w', name: 'write_file', args: JSON.stringify({ path: '/out/gw-doc.html' }) }],
    attachments: [{ id: 'att-w', name: 'snap.png', path: '/out/gw-att.png' }],
  });
  assert.ok(withGw.every((it) => it.gatewayId === 'gw-alpha'));

  const mergedSession = extractSessionDeliverables([
    {
      id: 'm-no-gw',
      role: 'assistant',
      content: 'MEDIA:/out/shared.html',
    },
    {
      id: 'm-with-gw',
      gatewayId: 'gw-beta',
      role: 'assistant',
      content: 'MEDIA:/out/shared.html',
    },
  ]);
  const shared = mergedSession.find((d) => d.path === '/out/shared.html');
  assert.equal(shared?.gatewayId, 'gw-beta');
});

test('deliverables: 覆盖 pushDeliverable 合并升级、时间戳边界、isAutoClickableProseFilePath 与消息边界', () => {
  // 1. pushDeliverable 时间戳不降级、仅更大值升级、timestampLabel 保留先入值
  const mergedNoDowngrade = extractTurnDeliverables([
    { id: 'm1', role: 'assistant', rawTimestamp: 1700000500000, content: 'MEDIA:/out/ts.png' },
    { id: 'm2', role: 'assistant', rawTimestamp: 1700000400000, content: 'MEDIA:/out/ts.png' },
    { id: 'm3', role: 'assistant', rawTimestamp: 0, content: 'MEDIA:/out/ts.png' },
  ]);
  assert.equal(mergedNoDowngrade[0]?.modifiedAt, 1700000500000);

  const mergedLabelPreserve = extractTurnDeliverables([
    { id: 'l1', role: 'assistant', timestamp: '10:00', content: 'MEDIA:/out/lbl.png' },
    { id: 'l2', role: 'assistant', timestamp: '10:05', content: 'MEDIA:/out/lbl.png' },
  ]);
  assert.equal(mergedLabelPreserve[0]?.timestampLabel, '10:00');

  const mergedLabelBackfill = extractTurnDeliverables([
    { id: 'lb1', role: 'assistant', content: 'MEDIA:/out/lbl-fb.png' },
    { id: 'lb2', role: 'assistant', timestamp: '11:20', content: 'MEDIA:/out/lbl-fb.png' },
  ]);
  assert.equal(mergedLabelBackfill[0]?.timestampLabel, '11:20');

  const mergedLabelUpgrade = extractSessionDeliverables([
    { id: 's1', role: 'assistant', rawTimestamp: 1700000200000, content: 'MEDIA:/out/sess.png' },
    { id: 's2', role: 'assistant', rawTimestamp: 1700000600000, content: 'MEDIA:/out/sess.png' },
    { id: 's3', role: 'assistant', timestamp: '12:30', content: 'MEDIA:/out/sess-lbl.png' },
  ]);
  assert.equal(mergedLabelUpgrade.find((d) => d.path === '/out/sess.png')?.modifiedAt, 1700000600000);
  assert.equal(mergedLabelUpgrade.find((d) => d.path === '/out/sess-lbl.png')?.timestampLabel, '12:30');

  // 2. normalizeEpochMs 1e11 边界、非正时间戳、空白 timestamp、fileModifiedTimes 归一化键回退
  const boundary1e11 = extractMessageDeliverables({
    id: 'b1',
    role: 'assistant',
    rawTimestamp: 1e11,
    content: 'MEDIA:/out/b1.png',
  });
  assert.equal(boundary1e11[0]?.modifiedAt, 1e14);
  assert.equal(boundary1e11[0]?.name, 'b1.png');

  const boundary1e11Plus = extractMessageDeliverables({
    id: 'b2',
    role: 'assistant',
    rawTimestamp: 1e11 + 1,
    content: 'MEDIA:/out/b2.png',
  });
  assert.equal(boundary1e11Plus[0]?.modifiedAt, 1e11 + 1);

  const invalidTs = extractMessageDeliverables({
    id: 'inv1',
    role: 'assistant',
    rawTimestamp: 0,
    timestamp: '   ',
    content: 'MEDIA:/out/inv1.png',
  });
  assert.equal(invalidTs[0]?.modifiedAt, undefined);
  assert.equal(invalidTs[0]?.timestampLabel, undefined);

  const epochNegIso = extractMessageDeliverables({
    id: 'inv2',
    role: 'assistant',
    timestamp: '1969-12-31T00:00:00.000Z',
    content: 'MEDIA:/out/inv2.png',
  });
  assert.equal(epochNegIso[0]?.modifiedAt, undefined);
  assert.equal(epochNegIso[0]?.timestampLabel, '1969-12-31T00:00:00.000Z');

  const zeroNumTs = extractMessageDeliverables({
    id: 'zero-num-ts',
    role: 'assistant',
    timestamp: 0,
    content: 'MEDIA:/out/zero-num.png',
  });
  assert.equal('modifiedAt' in zeroNumTs[0], false);

  const epochZeroIso = extractMessageDeliverables({
    id: 'epoch-zero-iso',
    role: 'assistant',
    timestamp: '1970-01-01T00:00:00.000Z',
    content: 'MEDIA:/out/epoch-zero.png',
  });
  assert.equal(epochZeroIso[0]?.modifiedAt, undefined);
  assert.equal(epochZeroIso[0]?.timestampLabel, '1970-01-01T00:00:00.000Z');

  const paddedTs = extractMessageDeliverables({
    id: 'pad',
    role: 'assistant',
    timestamp: ' 1700000333 ',
    content: 'MEDIA:/out/pad.png',
  });
  assert.equal(paddedTs[0]?.modifiedAt, 1700000333000);

  const labelPaddedTs = extractMessageDeliverables({
    id: 'pad-label',
    role: 'assistant',
    timestamp: ' 14:35 ',
    content: 'MEDIA:/out/pad-label.png',
  });
  assert.equal(labelPaddedTs[0]?.timestampLabel, '14:35');

  const rawFallbackTs = extractMessageDeliverables({
    id: 'raw-fb',
    role: 'assistant',
    rawTimestamp: 0,
    timestamp: 1700000444,
    content: 'MEDIA:/out/raw-fb.png',
  });
  assert.equal(rawFallbackTs[0]?.modifiedAt, 1700000444000);

  // 非白名单 shell 工具名不得把输出路径视为已执行命令实证
  const unverifiedNonShell = extractUnverifiedCandidatePaths([
    {
      id: 'm-shell-edge',
      role: 'assistant',
      content: '/opt/out/from-non-shell.pdf',
      toolCalls: [
        { id: 't-pre', name: 'my_terminal', args: 'cp a /opt/out/from-non-shell.pdf', output: 'ok' },
        { id: 't-suf', name: 'terminal_v2', args: 'cp a /opt/out/from-non-shell.pdf', output: 'ok' },
      ],
    },
  ]);
  assert.deepEqual(unverifiedNonShell, ['/opt/out/from-non-shell.pdf']);

  assert.equal(isAutoClickableProseFilePath('/sub/chart.png'), true);
  for (const okPath of [
    '/out/a.jpeg',
    '/out/b.htm',
    '/out/c.md',
    '/out/d.mdx',
    '/out/e.doc',
    '/out/f.xls',
    '/out/g.ppt',
  ]) {
    assert.equal(isAutoClickableProseFilePath(okPath), true, `${okPath} must be clickable`);
  }

  const keyFallback = extractMessageDeliverables(
    { id: 'kf', role: 'assistant', content: 'MEDIA:./out/key-fb.png' },
    { fileModifiedTimes: { 'out/key-fb.png': 1700000777000 } },
  );
  assert.equal(keyFallback[0]?.modifiedAt, 1700000777000);

  // 3. toolCalls 非 MEDIA 与 plain content 跳过
  const noMedia = extractMessageDeliverables({
    id: 'nm',
    role: 'assistant',
    content: 'just plain response',
    toolCalls: [
      { id: 't1', name: 'run_command', output: 'done without media' },
      { id: 't2', name: 'read_file', output: 12345 },
    ],
  });
  assert.deepEqual(noMedia, []);

  // 4. isAutoClickableProseFilePath 协议/斜杠/.env/后缀全覆盖
  for (const blocked of [
    '',
    '/opt/out/dir/',
    'https://cdn.example.com/a.png',
    'http://cdn.example.com/a.png',
    'mailto:user@example.com/a.pdf',
    'tel:10086/a.png',
    'vbscript:msgbox/a.png',
    'data:image/png;base64,AAAA',
    'blob:https://app/id.png',
    '#anchor/a.png',
    'docs/rel.png',
    './docs/rel.png',
    '/opt/app/.env.production/a.png',
    '/opt/app/chart.png.bak',
    '/opt/app/not_ext',
  ]) {
    assert.equal(isAutoClickableProseFilePath(blocked), false, `${blocked} must be blocked`);
  }
  assert.equal(isAutoClickableProseFilePath('/opt/app/.env.example/report.pdf'), true);
  assert.equal(isAutoClickableProseFilePath('/opt/app/UPPER.PNG'), true);
});

