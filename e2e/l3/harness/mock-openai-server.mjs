import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function extractMessageText(content) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .filter((part) => part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join(' ')
      .trim();
  }
  return '';
}

function findLastUserMessage(messages) {
  if (!Array.isArray(messages)) return { index: -1, text: '' };
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg || msg.role !== 'user') continue;
    const text = extractMessageText(msg.content);
    if (text) return { index: i, text };
  }
  return { index: -1, text: '' };
}

function collectAllMessagesText(messages) {
  if (!Array.isArray(messages)) return '';
  return messages
    .map((m) => (m ? extractMessageText(m.content) : ''))
    .filter(Boolean)
    .join('\n');
}

function hasTerminalTool(tools) {
  if (!Array.isArray(tools)) return false;
  return tools.some((tool) => {
    if (!tool || typeof tool !== 'object') return false;
    if (tool.type === 'function' && tool.function?.name === 'terminal') return true;
    return tool.name === 'terminal';
  });
}

function splitIntoChunks(text, chunkSize = 14) {
  const parts = [];
  for (let i = 0; i < text.length; i += chunkSize) {
    parts.push(text.slice(i, i + chunkSize));
  }
  return parts.length > 0 ? parts : [''];
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function startMockOpenAiServer(options = {}) {
  const host = options.host ?? '127.0.0.1';
  const port = Number(options.port ?? process.env.MOCK_OPENAI_PORT ?? 18080);
  const modelId = options.modelId ?? process.env.MOCK_OPENAI_MODEL ?? 'l3-mock-model';
  const verbose = options.verbose ?? true;

  const stats = {
    modelsCount: 0,
    chatCompletionsCount: 0,
    lastPrompt: '',
    lastFullPrompt: '',
    lastAllMessagesText: '',
    recentPrompts: [],
    requests: [],
  };

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${host}:${port}`);
    const pathname = reqUrl.pathname;

    if (req.method === 'GET' && pathname === '/health') {
      sendJson(res, 200, { ok: true, modelId });
      return;
    }

    if (req.method === 'GET' && pathname === '/stats') {
      sendJson(res, 200, stats);
      return;
    }

    if (req.method === 'GET' && (pathname === '/v1/models' || pathname === '/models')) {
      stats.modelsCount += 1;
      stats.requests.push({ method: req.method, path: pathname, ts: Date.now() });
      sendJson(res, 200, {
        object: 'list',
        data: [
          {
            id: modelId,
            object: 'model',
            created: 1700000000,
            owned_by: 'l3-mock',
            context_length: 128000,
          },
        ],
      });
      return;
    }

    if (req.method === 'POST' && (pathname === '/v1/chat/completions' || pathname === '/chat/completions')) {
      let body = {};
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, { error: { message: `Invalid JSON: ${err?.message || err}` } });
        return;
      }

      const messages = Array.isArray(body.messages) ? body.messages : [];
      const { index: lastUserIdx, text: prompt } = findLastUserMessage(messages);
      const allText = collectAllMessagesText(messages);
      const excerpt = prompt.replace(/\s+/g, ' ').slice(0, 80);
      const requestedModel = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : modelId;
      const isStream = body.stream === true;

      stats.chatCompletionsCount += 1;
      stats.lastPrompt = excerpt;
      stats.lastFullPrompt = prompt.slice(0, 128_000);
      stats.lastAllMessagesText = allText.slice(0, 256_000);
      stats.recentPrompts.push({
        prompt: prompt.slice(0, 128_000),
        allText: allText.slice(0, 256_000),
        hasTools: Array.isArray(body.tools) && body.tools.length > 0,
        ts: Date.now(),
      });
      if (stats.recentPrompts.length > 40) stats.recentPrompts.shift();
      stats.requests.push({
        method: req.method,
        path: pathname,
        model: requestedModel,
        stream: isStream,
        prompt: excerpt,
        ts: Date.now(),
      });
      if (verbose) {
        console.log(`[mock-openai] POST ${pathname} model=${requestedModel} stream=${isStream} tools=${Array.isArray(body.tools) ? body.tools.length : 0} prompt=${JSON.stringify(excerpt)}`);
      }

      const completionId = `chatcmpl-l3-${stats.chatCompletionsCount}`;
      const created = Math.floor(Date.now() / 1000);

      // Deterministic dangerous-command tool call trigger for real Hermes Gateway approval E2E
      const approvalMatch = prompt.match(/\[TRIGGER_APPROVAL_(DENY|ONCE|OFF):([A-Za-z0-9_-]+)\]/);
      const postUserMessages = lastUserIdx >= 0 ? messages.slice(lastUserIdx + 1) : [];
      const toolMessagesAfterUser = postUserMessages.filter((m) => m && m.role === 'tool');

      if (approvalMatch && hasTerminalTool(body.tools) && toolMessagesAfterUser.length === 0) {
        const nonce = approvalMatch[2];
        const dangerousCmd = `rm -rf /tmp/hermes-e2e-approval-sentinel && echo APPROVAL_RAN_${nonce}`;
        const toolCallId = `call_apr_${nonce}_${stats.chatCompletionsCount}`;
        const argsJson = JSON.stringify({ command: dangerousCmd });

        if (!isStream) {
          sendJson(res, 200, {
            id: completionId,
            object: 'chat.completion',
            created,
            model: requestedModel,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: toolCallId,
                      type: 'function',
                      function: { name: 'terminal', arguments: argsJson },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
            usage: { prompt_tokens: 24, completion_tokens: 18, total_tokens: 42 },
          });
          return;
        }

        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
        });
        const writeEvent = (obj) => {
          if (!res.destroyed) res.write(`data: ${JSON.stringify(obj)}\n\n`);
        };
        writeEvent({
          id: completionId,
          object: 'chat.completion.chunk',
          created,
          model: requestedModel,
          choices: [
            {
              index: 0,
              delta: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    index: 0,
                    id: toolCallId,
                    type: 'function',
                    function: { name: 'terminal', arguments: '' },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        });
        writeEvent({
          id: completionId,
          object: 'chat.completion.chunk',
          created,
          model: requestedModel,
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [{ index: 0, function: { arguments: argsJson } }],
              },
              finish_reason: null,
            },
          ],
        });
        const finalChunk = {
          id: completionId,
          object: 'chat.completion.chunk',
          created,
          model: requestedModel,
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
        };
        if (body.stream_options?.include_usage) {
          finalChunk.usage = { prompt_tokens: 24, completion_tokens: 18, total_tokens: 42 };
        }
        writeEvent(finalChunk);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      let replyText = `REAL_GW_E2E_OK: ${excerpt || 'pong'}`;
      if (approvalMatch && toolMessagesAfterUser.length > 0) {
        const nonce = approvalMatch[2];
        const toolOut = toolMessagesAfterUser.map((m) => extractMessageText(m.content)).join('\n');
        if (toolOut.includes(`APPROVAL_RAN_${nonce}`)) {
          replyText = `REAL_GW_APPROVAL_RESULT: EXECUTED_${nonce}`;
        } else if (/denied|rejected|cancel|not approved|declined|blocked|disallowed/i.test(toolOut)) {
          replyText = `REAL_GW_APPROVAL_RESULT: DENIED_${nonce}`;
        } else {
          replyText = `REAL_GW_APPROVAL_RESULT: OTHER_${nonce} (${toolOut.replace(/\s+/g, ' ').slice(0, 120)})`;
        }
      }

      const usage = {
        prompt_tokens: Math.max(8, excerpt.length),
        completion_tokens: Math.max(6, replyText.length),
        total_tokens: Math.max(14, excerpt.length + replyText.length),
      };

      if (!isStream) {
        sendJson(res, 200, {
          id: completionId,
          object: 'chat.completion',
          created,
          model: requestedModel,
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: replyText,
              },
              finish_reason: 'stop',
            },
          ],
          usage,
        });
        return;
      }

      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      });

      const writeEvent = (obj) => {
        if (!res.destroyed) {
          res.write(`data: ${JSON.stringify(obj)}\n\n`);
        }
      };

      writeEvent({
        id: completionId,
        object: 'chat.completion.chunk',
        created,
        model: requestedModel,
        choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }],
      });

      const isSlow = prompt.includes('[SLOW]');
      const chunks = isSlow
        ? Array.from({ length: 15 }, (_, idx) => `REAL_GW_SLOW_CHUNK_${idx + 1} `)
        : splitIntoChunks(replyText, 16);

      for (const piece of chunks) {
        if (res.destroyed) break;
        await sleep(isSlow ? 900 : 12);
        writeEvent({
          id: completionId,
          object: 'chat.completion.chunk',
          created,
          model: requestedModel,
          choices: [{ index: 0, delta: { content: piece }, finish_reason: null }],
        });
      }

      if (!res.destroyed) {
        const finalChunk = {
          id: completionId,
          object: 'chat.completion.chunk',
          created,
          model: requestedModel,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        };
        if (body.stream_options?.include_usage) {
          finalChunk.usage = usage;
        }
        writeEvent(finalChunk);
        res.write('data: [DONE]\n\n');
        res.end();
      }
      return;
    }

    if (verbose) {
      console.log(`[mock-openai] ${req.method} ${pathname} -> 404`);
    }
    sendJson(res, 404, { error: { message: `Not found: ${req.method} ${pathname}`, type: 'invalid_request_error' } });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });

  const addr = server.address();
  const baseUrl = `http://${host}:${addr.port}`;
  if (verbose) {
    console.log(`[mock-openai] Listening on ${baseUrl} (model=${modelId})`);
  }

  return {
    baseUrl,
    port: addr.port,
    getStats: () => stats,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const srv = await startMockOpenAiServer();
  const shutdown = async () => {
    await srv.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
