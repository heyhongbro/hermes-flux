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

function extractLastUserText(messages) {
  if (!Array.isArray(messages)) return '';
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg || msg.role !== 'user') continue;
    const content = msg.content;
    if (typeof content === 'string') return content.trim();
    if (Array.isArray(content)) {
      const text = content
        .filter((part) => part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text)
        .join(' ')
        .trim();
      if (text) return text;
    }
  }
  return '';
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

      const prompt = extractLastUserText(body.messages);
      const excerpt = prompt.replace(/\s+/g, ' ').slice(0, 80);
      const replyText = `REAL_GW_E2E_OK: ${excerpt || 'pong'}`;
      const requestedModel = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : modelId;
      const isStream = body.stream !== false;

      stats.chatCompletionsCount += 1;
      stats.lastPrompt = excerpt;
      stats.requests.push({
        method: req.method,
        path: pathname,
        model: requestedModel,
        stream: isStream,
        prompt: excerpt,
        ts: Date.now(),
      });
      if (verbose) {
        console.log(`[mock-openai] POST ${pathname} model=${requestedModel} stream=${isStream} prompt=${JSON.stringify(excerpt)}`);
      }

      const completionId = `chatcmpl-l3-${stats.chatCompletionsCount}`;
      const created = Math.floor(Date.now() / 1000);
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
        await sleep(isSlow ? 350 : 12);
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
