import crypto from 'node:crypto';

function defaultOauthCatalog() {
  return [
    {
      id: 'xai-oauth',
      name: 'xAI Grok OAuth (SuperGrok / Premium+)',
      flow: 'device_code',
      status: { logged_in: true, account_tier: 'SuperGrok' },
      models: ['grok-3', 'grok-3-mini'],
    },
    {
      id: 'qwen-cli',
      name: 'Qwen (via Qwen CLI)',
      flow: 'external',
      cli_command: 'hermes auth login qwen',
      status: { logged_in: false },
      models: ['qwen-max'],
    },
    {
      id: 'anthropic-oauth',
      name: 'Anthropic OAuth: Required Extra Usage Credits to Use Subscription',
      flow: 'external',
      cli_command: 'claude setup-token --scope user:inference',
      status: { logged_in: false },
      models: ['claude-sonnet-4'],
    },
  ];
}

function defaultEndpointCatalog() {
  return [
    {
      id: 'fn',
      name: 'fn',
      base_url: 'https://fn.example.com/v1',
      model: 'fn-chat',
      models: ['fn-chat', 'fn-reasoner', 'fn-fast', 'fn-code', 'fn-vision', 'fn-lite', 'fn-pro', 'fn-mini', 'fn-max', 'fn-embed'],
      api_mode: 'chat_completions',
      discover_models: true,
      has_api_key: true,
      api_key_preview: '${FN_API_KEY}',
      is_current: false,
      source: 'providers',
    },
  ];
}

function normalizeId(raw, fallback = 'item') {
  return (
    String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || fallback
  );
}

function envKeyForEndpoint(id) {
  return `${normalizeId(id, 'endpoint').toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`;
}

export function createGatewayCrudController(ctx) {
  const {
    opts,
    gatewayTag,
    sendJson,
    readJsonReqBody,
    counts,
    extraProfiles,
    profileDetails,
    customProjects,
    cronJobs,
    activeSessions,
    archivedSessions,
    messagesBySession,
    getActiveModel,
    setActiveModel,
    getActiveProvider,
    setActiveProvider,
    getEmptyModels,
    getCompleteSlashHook,
    getSlashExecHook,
    getApprovalRespondHook,
    clearPendingApprovalById,
    groupPendingActions,
  } = ctx;

  // Stateful Providers & Env Secrets
  const initialEndpoints = (Array.isArray(opts.customEndpoints) ? opts.customEndpoints : defaultEndpointCatalog()).map(
    (ep) => ({ ...ep }),
  );
  const endpointsByProfile = new Map();
  const profileOrder = ['default', ...extraProfiles.map((p) => String(p.name || '')).filter(Boolean)];
  for (const prof of profileOrder) {
    const list = initialEndpoints
      .filter((ep) => !Array.isArray(ep.profiles) || ep.profiles.includes(prof))
      .map((ep) => {
        const { profiles: _ignored, ...rest } = ep;
        return { ...rest };
      });
    endpointsByProfile.set(prof, list);
  }
  const envSecrets = new Map();
  for (const ep of initialEndpoints) {
    const varName = envKeyForEndpoint(ep.id);
    if (ep.has_api_key && !ep.api_key_preview) {
      ep.api_key_preview = `\${${varName}}`;
    }
    if (ep.has_api_key) {
      const secretVal = opts.envSecrets?.[varName] || `sk-${ep.id}-seed`;
      for (const prof of profileOrder) {
        if (!Array.isArray(ep.profiles) || ep.profiles.includes(prof)) {
          envSecrets.set(`${prof}::${varName}`, secretVal);
        }
      }
    }
  }
  if (opts.envSecrets && typeof opts.envSecrets === 'object') {
    for (const [k, v] of Object.entries(opts.envSecrets)) {
      envSecrets.set(`default::${k}`, String(v));
    }
  }

  const oauthProviders = (Array.isArray(opts.oauthProviders) ? opts.oauthProviders : defaultOauthCatalog()).map(
    (p) => {
      const baseStatus = { ...(p.status || { logged_in: false }) };
      const statusByProfile = new Map();
      if (p.statusByProfile && typeof p.statusByProfile === 'object') {
        for (const [profName, st] of Object.entries(p.statusByProfile)) {
          statusByProfile.set(profName, { ...st });
        }
      }
      return {
        ...p,
        status: baseStatus,
        statusByProfile,
      };
    },
  );
  function getOauthStatus(prov, profile) {
    const prof = String(profile || 'default');
    if (prov.statusByProfile.has(prof)) return prov.statusByProfile.get(prof);
    return prov.status;
  }
  function isOauthLoggedInForProfile(prov, profile) {
    const st = getOauthStatus(prov, profile);
    return Boolean(st?.logged_in && st?.auth_verified !== false);
  }
  let oauthFailRemaining = opts.failOauthOnce ? profileOrder.length : 0;
  const oauthSessions = new Map();
  const profileModelMap = new Map();
  if (opts.profileModels && typeof opts.profileModels === 'object') {
    for (const [profName, entry] of Object.entries(opts.profileModels)) {
      if (entry && typeof entry === 'object') {
        profileModelMap.set(profName, {
          provider: String(entry.provider || getActiveProvider()),
          model: String(entry.model || getActiveModel()),
        });
      }
    }
  }

  // Stateful Learning / Constellation Graph (per profile)
  const learningNodesByProfile = new Map();
  function ensureLearningNodes(profile) {
    const key = String(profile || 'default');
    if (!learningNodesByProfile.has(key)) {
      const seedNodes = Array.isArray(opts.learningNodes)
        ? opts.learningNodes.map((n) => ({ ...n }))
        : [
            {
              id: 'skill:deploy-check',
              kind: 'skill',
              label: 'Deploy Check',
              content: `# Deploy Check (${key})\nVerify health endpoint before promote.`,
              full_label: 'Verify health endpoint before promote.',
            },
            {
              id: 'memory:release-window',
              kind: 'memory',
              label: 'Release Window',
              content: `Prefer off-peak release window for ${gatewayTag} (${key}).`,
              full_label: 'Prefer off-peak release window.',
            },
          ];
      learningNodesByProfile.set(key, seedNodes);
    }
    return learningNodesByProfile.get(key);
  }

  // Stateful Skills Hub, MCP Catalog & Groups
  const hubSkills = [
    {
      name: 'git-changelog',
      description: 'Generate structured release changelogs from git commits.',
      source: 'official',
      trust: 'trusted',
      identifier: 'official/git-changelog',
      installed: false,
      skill_md: '# git-changelog\nGenerates release notes from commit log.',
      tags: ['git', 'docs'],
    },
    {
      name: 'api-contract-diff',
      description: 'Compare OpenAPI schemas before and after changes.',
      source: 'community',
      trust: 'reviewed',
      identifier: 'community/api-contract-diff',
      installed: false,
      skill_md: '# api-contract-diff\nDiff OpenAPI schemas.',
      tags: ['api', 'testing'],
    },
  ];

  const mcpCatalog = [
    {
      name: 'github',
      description: 'GitHub repositories, issues, and pull requests.',
      installed: false,
      enabled: false,
      requires: [],
      transport: 'stdio',
    },
    {
      name: 'postgres',
      description: 'Read-only PostgreSQL schema and query inspection.',
      installed: false,
      enabled: false,
      requires: ['POSTGRES_URL'],
      transport: 'stdio',
    },
  ];

  const groupRooms = Array.isArray(opts.groups) ? opts.groups.map((g) => ({ ...g })) : [];
  const groupLogs = new Map();
  let groupSeq = 1;

  // Stateful Cron Runs (supports async running + cancel)
  const cronRuns = new Map();
  const interactionResponses = [];

  function getEndpointsForProfile(profile) {
    const prof = String(profile || 'default');
    const list = endpointsByProfile.get(prof) || [];
    const pm = profileModelMap.get(prof);
    const activeProv = pm?.provider ?? getActiveProvider();
    return list.map((ep) => ({
      ...ep,
      is_current: ep.id === activeProv || Boolean(ep.is_current && prof === 'default' && activeProv === ep.id),
    }));
  }

  function buildModelPayload(profile) {
    if (getEmptyModels()) {
      return { providers: [], model: '', provider: '' };
    }
    const prof = String(profile || 'default');
    const pm = profileModelMap.get(prof);
    const currentProv = pm?.provider || getActiveProvider();
    const currentModel = pm?.model || getActiveModel();
    const profEndpoints = getEndpointsForProfile(prof);
    const providers = [
      ...(opts.omitBuiltinOpenai
        ? []
        : [
            {
              slug: 'openai',
              name: 'OpenAI',
              authenticated: true,
              configured: true,
              is_current: currentProv === 'openai',
              models: ['gpt-4o-mini', 'gpt-4.1', ...(currentModel.includes('expensive') ? [currentModel] : [])],
            },
          ]),
      ...oauthProviders
        .filter((o) => isOauthLoggedInForProfile(o, prof))
        .map((o) => ({
          slug: o.id,
          name: o.name,
          authenticated: true,
          configured: true,
          is_current: currentProv === o.id,
          models: o.models || [`${o.id}-model`],
          ...(Array.isArray(o.unavailableModels) ? { unavailable_models: o.unavailableModels } : {}),
          ...(o.freeTierPending ? { free_tier_pending: true } : {}),
        })),
      // 真实上游 hermes_cli/inventory.py (`_append_unconfigured_rows(..., current_only=True)`) 行为：
      // 当前默认 provider 退出认证后，model.options?explicit_only=true 仍保留一条 authenticated=false 的骨架行。
      ...oauthProviders
        .filter((o) => !isOauthLoggedInForProfile(o, prof) && currentProv === o.id)
        .map((o) => ({
          slug: o.id,
          name: o.name,
          authenticated: false,
          configured: false,
          is_current: true,
          is_user_defined: false,
          source: 'configured-current',
          models: [currentModel || (o.models && o.models[0]) || `${o.id}-model`],
          warning: 'Configured provider is not authenticated; run `hermes model` to reactivate.',
        })),
      ...profEndpoints.map((ep) => ({
        slug: ep.id,
        name: ep.name,
        authenticated: Boolean(ep.has_api_key || !opts.requireApiKey),
        configured: true,
        is_current: currentProv === ep.id,
        models: Array.isArray(ep.models) && ep.models.length > 0 ? ep.models : [ep.model || `${ep.id}-chat`],
      })),
    ];
    return { providers, model: currentModel, provider: currentProv };
  }

  async function handleHttp(req, res, urlObj, p) {
    // --- Providers: Custom Endpoints ---
    if (req.method === 'GET' && p === '/api/providers/custom-endpoints') {
      const prof = urlObj.searchParams.get('profile') || 'default';
      return sendJson(res, 200, { endpoints: getEndpointsForProfile(prof) });
    }

    if (req.method === 'POST' && p === '/api/providers/custom-endpoints') {
      const prof = urlObj.searchParams.get('profile') || 'default';
      if (Array.isArray(opts.failSaveProfiles) && opts.failSaveProfiles.includes(prof)) {
        return sendJson(res, 500, { detail: `Simulated save failure on profile ${prof}` });
      }
      const body = await readJsonReqBody(req);
      const list = endpointsByProfile.get(prof) || [];
      if (!endpointsByProfile.has(prof)) endpointsByProfile.set(prof, list);
      const id = normalizeId(body.id || body.name, `custom-${list.length + 1}`);
      const varName = envKeyForEndpoint(id);
      const existingIdx = list.findIndex((e) => e.id === id);
      const prev = existingIdx >= 0 ? list[existingIdx] : null;
      const modelName = String(body.model || prev?.model || 'custom-model').trim();
      const models =
        Array.isArray(body.models) && body.models.length > 0
          ? body.models
          : prev?.models?.length
            ? prev.models
            : [modelName];
      const clearKey = Boolean(body.clear_api_key);
      const newKey = typeof body.api_key === 'string' && body.api_key.trim() ? body.api_key.trim() : '';
      if (clearKey) {
        envSecrets.delete(`${prof}::${varName}`);
      } else if (newKey) {
        envSecrets.set(`${prof}::${varName}`, newKey);
      }
      const hasApiKey = clearKey ? false : Boolean(newKey || prev?.has_api_key);
      const saved = {
        id,
        name: String(body.name || prev?.name || id),
        base_url: String(body.base_url || prev?.base_url || 'https://api.example.com/v1'),
        model: modelName,
        models,
        api_mode: String(body.api_mode || prev?.api_mode || 'chat_completions'),
        discover_models: body.discover_models !== undefined ? Boolean(body.discover_models) : true,
        has_api_key: hasApiKey,
        ...(hasApiKey ? { api_key_preview: `\${${varName}}` } : {}),
        is_current: Boolean(body.make_default) || (prev?.is_current ?? false),
        source: 'providers',
      };
      if (existingIdx >= 0) {
        list[existingIdx] = saved;
      } else {
        list.push(saved);
      }
      if (body.make_default) {
        for (const ep of list) ep.is_current = ep.id === id;
        profileModelMap.set(prof, { provider: id, model: modelName });
        if (prof === 'default') {
          setActiveProvider(id);
          setActiveModel(modelName);
        }
      }
      return sendJson(res, 200, { ok: true, id, endpoints: getEndpointsForProfile(prof) });
    }

    if (req.method === 'POST' && p === '/api/providers/custom-endpoints/validate') {
      const body = await readJsonReqBody(req);
      const baseUrl = String(body.base_url || '').trim();
      const apiKey = String(body.api_key || '').trim();
      if (baseUrl.includes('unreachable')) {
        return sendJson(res, 200, {
          ok: false,
          reachable: false,
          message: 'Connection refused: unreachable test host',
        });
      }
      if (apiKey === 'bad-key' || baseUrl.includes('auth-fail')) {
        return sendJson(res, 200, {
          ok: false,
          reachable: true,
          message: '401 Unauthorized: API key rejected',
        });
      }
      const discovered = Array.isArray(opts.probeModels)
        ? opts.probeModels
        : [String(body.model || 'probed-chat'), 'probed-reasoner', 'probed-mini'];
      return sendJson(res, 200, {
        ok: true,
        reachable: true,
        resolved_base_url: baseUrl || 'https://api.example.com/v1',
        models: discovered,
      });
    }

    const activateMatch = /^\/api\/providers\/custom-endpoints\/([^/]+)\/activate$/.exec(p);
    if (req.method === 'POST' && activateMatch) {
      const id = decodeURIComponent(activateMatch[1]);
      const prof = urlObj.searchParams.get('profile') || 'default';
      const list = endpointsByProfile.get(prof) || [];
      const ep = list.find((e) => e.id === id);
      if (!ep) return sendJson(res, 404, { error: `Endpoint not found: ${id}` });
      for (const item of list) item.is_current = item.id === id;
      profileModelMap.set(prof, { provider: id, model: ep.model });
      if (prof === 'default') {
        setActiveProvider(id);
        setActiveModel(ep.model);
      }
      return sendJson(res, 200, { ok: true, provider: id, model: ep.model });
    }

    const epMatch = /^\/api\/providers\/custom-endpoints\/([^/]+)$/.exec(p);
    if (req.method === 'DELETE' && epMatch) {
      const id = decodeURIComponent(epMatch[1]);
      const prof = urlObj.searchParams.get('profile') || 'default';
      const activeProv = profileModelMap.get(prof)?.provider ?? getActiveProvider();
      if (activeProv === id && urlObj.searchParams.get('force') !== '1') {
        return sendJson(res, 409, { error: 'Cannot delete the currently active default provider' });
      }
      const list = endpointsByProfile.get(prof) || [];
      endpointsByProfile.set(prof, list.filter((e) => e.id !== id));
      envSecrets.delete(`${prof}::${envKeyForEndpoint(id)}`);
      return sendJson(res, 200, { ok: true, deleted: id, endpoints: getEndpointsForProfile(prof) });
    }

    // --- Providers: Main Model Set & Env Reveal ---
    if (req.method === 'POST' && p === '/api/model/set') {
      const prof = urlObj.searchParams.get('profile') || 'default';
      const body = await readJsonReqBody(req);
      const provider = String(body.provider || getActiveProvider());
      const model = String(body.model || '').trim();
      if (!model) {
        return sendJson(res, 400, { error: 'model is required' });
      }
      if (model.includes('expensive') && !body.confirm_expensive_model) {
        return sendJson(res, 200, {
          ok: false,
          confirm_required: true,
          confirm_message: `Switching to expensive model "${model}" incurs higher API cost. Confirm?`,
          provider,
          model,
        });
      }
      for (const ep of endpointsByProfile.get(prof) || []) ep.is_current = ep.id === provider;
      profileModelMap.set(prof, { provider, model });
      if (prof === 'default') {
        setActiveProvider(provider);
        setActiveModel(model);
      }
      const targetDetail = profileDetails[prof] || {};
      profileDetails[prof] = { ...targetDetail, model, provider };
      return sendJson(res, 200, { ok: true, provider, model });
    }

    if (req.method === 'POST' && p === '/api/env/reveal') {
      const body = await readJsonReqBody(req);
      const prof = String(body.profile || 'default');
      const key = String(body.key || '').trim();
      if (opts.envRevealMissing || (Array.isArray(opts.missingEnvKeys) && opts.missingEnvKeys.includes(key))) {
        return sendJson(res, 404, { error: `Secret ${key} not found` });
      }
      const val = envSecrets.get(`${prof}::${key}`);
      if (!val) {
        return sendJson(res, 404, { error: `Secret ${key} not found for ${prof}` });
      }
      return sendJson(res, 200, { value: val });
    }

    // --- Providers: Built-in OAuth Subscription Login ---
    if (req.method === 'GET' && p === '/api/providers/oauth') {
      const prof = urlObj.searchParams.get('profile') || 'default';
      if (oauthFailRemaining > 0) {
        oauthFailRemaining -= 1;
        return sendJson(res, 500, { detail: 'Temporary OAuth catalog outage' });
      }
      return sendJson(res, 200, {
        providers: oauthProviders.map((prov) => ({
          id: prov.id,
          name: prov.name,
          flow: prov.flow,
          ...(prov.cli_command ? { cli_command: prov.cli_command } : {}),
          ...(prov.docs_url ? { docs_url: prov.docs_url } : {}),
          ...(typeof prov.disconnectable === 'boolean' ? { disconnectable: prov.disconnectable } : {}),
          ...(prov.disconnect_hint ? { disconnect_hint: prov.disconnect_hint } : {}),
          ...(prov.disconnect_command ? { disconnect_command: prov.disconnect_command } : {}),
          ...(prov.models ? { models: prov.models } : {}),
          status: {
            ...getOauthStatus(prov, prof),
            ...(prov.statusByProfile.size === 0 && prof !== 'default' && prov.status?.logged_in
              ? { inherited: true }
              : {}),
          },
        })),
      });
    }

    const oauthStartMatch = /^\/api\/providers\/oauth\/([^/]+)\/start$/.exec(p);
    if (req.method === 'POST' && oauthStartMatch) {
      const id = decodeURIComponent(oauthStartMatch[1]);
      const prof = urlObj.searchParams.get('profile') || 'default';
      if (opts.oauthStartErrors?.[id] || id.includes('fail-start')) {
        return sendJson(res, 500, {
          error: opts.oauthStartErrors?.[id] || `Failed to start OAuth for ${id}`,
        });
      }
      const prov = oauthProviders.find((o) => o.id === id);
      const sessionId = `oauth_${id}_${crypto.randomBytes(4).toString('hex')}`;
      const seq = Array.isArray(opts.oauthPollSequences?.[id])
        ? [...opts.oauthPollSequences[id]]
        : ['pending', 'approved'];
      oauthSessions.set(sessionId, { id, profile: prof, pollIdx: 0, seq, cancelled: false });
      const verificationUrl = `https://auth.example.com/device?p=${encodeURIComponent(id)}`;
      if (prov?.flow === 'pkce') {
        return sendJson(res, 200, {
          session_id: sessionId,
          flow: 'pkce',
          auth_url: `https://auth.example.com/pkce/authorize?provider=${encodeURIComponent(id)}&session=${sessionId}`,
          expires_in: 300,
          poll_interval: 0.2,
        });
      }
      return sendJson(res, 200, {
        session_id: sessionId,
        flow: 'device_code',
        verification_url: verificationUrl,
        verification_uri: verificationUrl,
        user_code: 'FLUX-2026',
        expires_in: 300,
        poll_interval: 0.2,
      });
    }

    const oauthPollMatch = /^\/api\/providers\/oauth\/([^/]+)\/poll\/([^/]+)$/.exec(p);
    if (req.method === 'GET' && oauthPollMatch) {
      const id = decodeURIComponent(oauthPollMatch[1]);
      const sessionId = decodeURIComponent(oauthPollMatch[2]);
      const sess = oauthSessions.get(sessionId);
      if (!sess) return sendJson(res, 404, { error: 'OAuth session expired' });
      if (sess.cancelled) return sendJson(res, 200, { status: 'cancelled' });
      const idx = Math.min(sess.pollIdx, sess.seq.length - 1);
      const status = sess.seq[idx];
      sess.pollIdx += 1;
      if (status === '404') {
        oauthSessions.delete(sessionId);
        return sendJson(res, 404, { detail: 'OAuth session expired on gateway' });
      }
      if (status === 'approved') {
        const prov = oauthProviders.find((o) => o.id === id);
        if (prov) {
          const nextSt = { logged_in: true, account_tier: prov.status?.account_tier || 'Pro', inherited: false };
          if (prov.statusByProfile.size > 0 || sess.profile !== 'default') {
            prov.statusByProfile.set(sess.profile, nextSt);
          } else {
            prov.status = nextSt;
          }
        }
        return sendJson(res, 200, { status: 'approved', message: 'Connected successfully' });
      }
      if (status === 'failed' || status === 'denied' || status === 'expired' || status === 'error') {
        const detailMap = {
          denied: 'Authorization denied by user',
          expired: 'Device code expired before completion',
          error: 'Upstream token exchange error',
          failed: 'Authorization denied by provider',
        };
        return sendJson(res, 200, {
          status,
          error: detailMap[status],
          error_message: detailMap[status],
        });
      }
      return sendJson(res, 200, { status: 'pending', message: 'Waiting for browser authorization' });
    }

    const oauthSubmitMatch = /^\/api\/providers\/oauth\/([^/]+)\/submit$/.exec(p);
    if (req.method === 'POST' && oauthSubmitMatch) {
      const id = decodeURIComponent(oauthSubmitMatch[1]);
      const body = await readJsonReqBody(req);
      const sessionId = String(body.session_id || '');
      const code = String(body.code || '').trim();
      const sess = oauthSessions.get(sessionId);
      if (!sess || sess.id !== id) {
        return sendJson(res, 404, { detail: 'Session not found or expired' });
      }
      if (!code || code === 'bad-code') {
        return sendJson(res, 200, {
          ok: false,
          status: 'error',
          error_message: 'Invalid authorization code or callback URL',
        });
      }
      const prov = oauthProviders.find((o) => o.id === id);
      if (prov) {
        const nextSt = { logged_in: true, account_tier: 'PKCE Pro', inherited: false };
        if (prov.statusByProfile.size > 0 || sess.profile !== 'default') {
          prov.statusByProfile.set(sess.profile, nextSt);
        } else {
          prov.status = nextSt;
        }
      }
      return sendJson(res, 200, { ok: true, status: 'approved', message: 'PKCE authorized' });
    }

    const oauthSessMatch = /^\/api\/providers\/oauth\/sessions\/([^/]+)$/.exec(p);
    if (req.method === 'DELETE' && oauthSessMatch) {
      const sessionId = decodeURIComponent(oauthSessMatch[1]);
      const sess = oauthSessions.get(sessionId);
      if (sess) sess.cancelled = true;
      return sendJson(res, 200, { ok: true, status: 'cancelled' });
    }

    const oauthDeleteMatch = /^\/api\/providers\/oauth\/([^/]+)$/.exec(p);
    if (req.method === 'DELETE' && oauthDeleteMatch) {
      const id = decodeURIComponent(oauthDeleteMatch[1]);
      const prof = urlObj.searchParams.get('profile') || 'default';
      const prov = oauthProviders.find((o) => o.id === id);
      if (!prov) return sendJson(res, 404, { detail: `Unknown OAuth provider ${id}` });
      if (prov.disconnectable === false) {
        return sendJson(res, 400, { detail: prov.disconnect_hint || 'Cannot disconnect automatically' });
      }
      const st = getOauthStatus(prov, prof);
      if (!st?.logged_in) {
        return sendJson(res, 409, { detail: `No stored credentials were removed for ${id} on ${prof}` });
      }
      if (st?.inherited) {
        return sendJson(res, 400, { detail: 'Signed in through the default profile; disconnect it there.' });
      }
      if (prov.statusByProfile.size > 0) {
        prov.statusByProfile.set(prof, { logged_in: false });
        if (prof === 'default') {
          for (const [otherProf, otherSt] of prov.statusByProfile.entries()) {
            if (otherSt?.inherited) prov.statusByProfile.set(otherProf, { logged_in: false });
          }
        }
      } else {
        prov.status = { logged_in: false };
      }
      return sendJson(res, 200, { ok: true, logged_out: true });
    }

    // --- Learning / Constellation REST ---
    if (req.method === 'GET' && p === '/api/learning/graph') {
      const prof = urlObj.searchParams.get('profile') || 'default';
      const nodes = ensureLearningNodes(prof);
      return sendJson(res, 200, { profile: prof, nodes, edges: [] });
    }

    if (p === '/api/learning/node') {
      const prof = urlObj.searchParams.get('profile') || 'default';
      const nodes = ensureLearningNodes(prof);
      if (req.method === 'GET') {
        const id = urlObj.searchParams.get('id') || '';
        const node = nodes.find((n) => n.id === id);
        if (!node) return sendJson(res, 404, { error: `Learning node not found: ${id}` });
        return sendJson(res, 200, { ok: true, node });
      }
      if (req.method === 'PUT') {
        const body = await readJsonReqBody(req);
        const id = String(body.id || urlObj.searchParams.get('id') || '');
        const node = nodes.find((n) => n.id === id);
        if (!node) return sendJson(res, 404, { error: `Learning node not found: ${id}` });
        const content = String(body.content || '');
        node.content = content;
        node.full_label = content;
        const skillName = id.startsWith('skill:') ? id.slice(6) : id;
        const hubItem = hubSkills.find((s) => s.name === skillName);
        if (hubItem) hubItem.skill_md = content;
        return sendJson(res, 200, { ok: true, node });
      }
      if (req.method === 'DELETE') {
        const body = await readJsonReqBody(req);
        const id = String(body.id || urlObj.searchParams.get('id') || '');
        const idx = nodes.findIndex((n) => n.id === id);
        if (idx >= 0) nodes.splice(idx, 1);
        return sendJson(res, 200, { ok: true });
      }
    }

    // --- Cron HTTP Run Fallback ---
    const cronRunMatch = /^\/api\/cron\/jobs\/([^/]+)\/(?:trigger|run)$/.exec(p);
    if (req.method === 'POST' && cronRunMatch) {
      const id = decodeURIComponent(cronRunMatch[1]);
      const admId = `adm_${Date.now()}_${id}`;
      return sendJson(res, 200, {
        ok: true,
        status: opts.cronRunMode === 'async' ? 'running' : 'completed',
        session_id: activeSessions[0]?.id || `${gatewayTag}-sess-1`,
        admission_id: admId,
      });
    }

    return false;
  }

  function handleRpc(method, params, replyOk, replyError = (code, message) => replyOk({ error: { code, message } })) {
    switch (method) {
      case 'projects.create': {
        const id = normalizeId(params.slug || params.name, `proj-${customProjects.length + 1}`);
        const primaryPath = String(params.primary_path || params.path || `/workspace/${id}`);
        const created = {
          id,
          projectId: id,
          name: String(params.name || id),
          slug: String(params.slug || id),
          description: String(params.description || ''),
          path: primaryPath,
          primary_path: primaryPath,
          folders: Array.isArray(params.folders)
            ? params.folders
            : [{ path: primaryPath }],
          archived: false,
          ...(params.board_slug ? { board_slug: String(params.board_slug), boardSlug: String(params.board_slug) } : {}),
        };
        customProjects.push(created);
        replyOk({ project: created, success: true });
        return true;
      }
      case 'projects.update': {
        const targetId = String(params.id || '');
        const proj = customProjects.find((p) => p.id === targetId);
        if (proj) {
          if (typeof params.name === 'string') proj.name = params.name;
          if (typeof params.description === 'string') proj.description = params.description;
          if (typeof params.board_slug === 'string') {
            proj.board_slug = params.board_slug;
            proj.boardSlug = params.board_slug;
          }
        }
        replyOk({ project: proj || { id: targetId, name: String(params.name || targetId) }, success: true });
        return true;
      }
      case 'projects.delete': {
        const targetId = String(params.id || '');
        const idx = customProjects.findIndex((p) => p.id === targetId);
        if (idx >= 0) customProjects.splice(idx, 1);
        replyOk({
          projects: customProjects.map((p) => ({
            ...p,
            projectId: p.id,
            primary_path: p.primary_path || p.path,
          })),
          active_id: customProjects[0]?.id ?? null,
          success: true,
        });
        return true;
      }
      case 'profiles.create': {
        const name = normalizeId(params.name || params.profile, `bot-${extraProfiles.length + 1}`);
        const created = {
          name,
          display_name: String(params.display_name || params.name || name),
          description: String(params.description || ''),
          model: String(params.model || getActiveModel()),
        };
        if (!extraProfiles.some((p) => p.name === name)) {
          extraProfiles.push(created);
        }
        profileDetails[name] = {
          ...(profileDetails[name] || {}),
          description: created.description,
          soul: String(params.soul || `# ${name}\nCustom bot instructions.`),
          model: created.model,
          provider: String(params.provider || getActiveProvider()),
        };
        replyOk({ ok: true, profile: created });
        return true;
      }
      case 'profiles.configure': {
        const name = String(params.name || params.profile || 'default');
        const extra = extraProfiles.find((p) => p.name === name);
        const detail = profileDetails[name] || (profileDetails[name] = {});
        const applied = {};
        if (typeof params.description === 'string') {
          detail.description = params.description;
          if (extra) extra.description = params.description;
          applied.description = true;
        }
        if (typeof params.soul === 'string') {
          detail.soul = params.soul;
          applied.soul = true;
        }
        if (typeof params.model === 'string') {
          detail.model = params.model;
          if (extra) extra.model = params.model;
          if (name === 'default') setActiveModel(params.model);
          applied.model = true;
        }
        if (typeof params.provider === 'string') {
          detail.provider = params.provider;
          if (name === 'default') setActiveProvider(params.provider);
          applied.provider = true;
        }
        if (Array.isArray(params.enabled_toolsets)) {
          const enabledSet = new Set(params.enabled_toolsets.map(String));
          const existingTools = detail.toolsets || [
            { name: 'terminal', label: 'Terminal', enabled: true, tool_count: 2 },
            { name: 'browser', label: 'Browser', enabled: false, tool_count: 3 },
          ];
          detail.toolsets = existingTools.map((t) => ({ ...t, enabled: enabledSet.has(t.name) }));
          applied.toolsets = true;
        }
        if (Array.isArray(params.disabled_skills)) {
          const disabledSet = new Set(params.disabled_skills.map(String));
          const existingSkills = detail.skills || [{ name: `${gatewayTag.toLowerCase()}-skill`, enabled: true }];
          detail.skills = existingSkills.map((s) => ({ ...s, enabled: !disabledSet.has(s.name) }));
          applied.skills = true;
        }
        if (Array.isArray(params.enabled_mcp_servers)) applied.mcp_servers = true;
        if (params.ui_meta && typeof params.ui_meta === 'object') applied.ui_meta = true;
        replyOk({ ok: true, applied });
        return true;
      }
      case 'profiles.set_asset': {
        const name = String(params.name || 'default');
        const extra = extraProfiles.find((p) => p.name === name);
        if (extra && params.data) extra.avatarBase64 = String(params.data);
        if (extra && params.clear) extra.avatarBase64 = '';
        replyOk({ ok: true });
        return true;
      }
      case 'skills.manage': {
        const prof = String(params.profile || 'default');
        const detail = profileDetails[prof] || (profileDetails[prof] = {});
        if (!Array.isArray(detail.skills)) {
          detail.skills = [{ name: `${gatewayTag.toLowerCase()}-skill`, enabled: true }];
        }
        const action = String(params.action || 'list');
        if (action === 'list') {
          replyOk({ skills: { builtin: detail.skills.map((s) => s.name) } });
          return true;
        }
        if (action === 'browse' || action === 'search') {
          const q = String(params.query || '').trim().toLowerCase();
          const installedSet = new Set(detail.skills.map((s) => s.name));
          const items = hubSkills
            .filter((s) => !q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
            .map((s) => ({ ...s, installed: installedSet.has(s.name) }));
          replyOk({ items, page: 1, total_pages: 1, total: items.length });
          return true;
        }
        if (action === 'install') {
          const name = String(params.query || '').trim();
          if (name && !detail.skills.some((s) => s.name === name)) {
            detail.skills.push({ name, enabled: true });
          }
          const hubItem = hubSkills.find((s) => s.name === name);
          if (hubItem) hubItem.installed = true;
          replyOk({ installed: true });
          return true;
        }
        if (action === 'inspect') {
          const name = String(params.query || '').trim();
          const hubItem = hubSkills.find((s) => s.name === name);
          replyOk({
            info: {
              name,
              description: hubItem?.description || `Inspect details for ${name}`,
              skill_md: hubItem?.skill_md || `# ${name}\nBuilt-in skill documentation.`,
              tags: hubItem?.tags || ['builtin'],
            },
          });
          return true;
        }
        replyOk({ ok: true });
        return true;
      }
      case 'skills.reload':
        replyOk({ ok: true });
        return true;
      case 'commands.catalog': {
        const skillKey = `${gatewayTag.toLowerCase()}-skill`;
        replyOk({
          pairs: [
            ['/btw', 'Ask a side question'],
            ['/compress', 'Compress conversation context'],
            ['/diff', 'Show git changes'],
            ['/goal', 'Set a standing goal'],
            ['/plan', 'Write implementation plan'],
            ['/usage', 'Show token usage'],
            ['/handoff', 'Hand off session to platform'],
            ['/mouse', 'Toggle TUI mouse mode'],
            ['/compact', 'Alias for compress'],
          ],
          canon: {
            compact: 'compress',
            's ': 'steer',
          },
          commands: {
            btw: { desktop: null },
            compress: { desktop: null },
            diff: { desktop: null },
            goal: { desktop: null },
            plan: { desktop: null },
            usage: { desktop: null },
            handoff: { desktop: null },
            mouse: { desktop: 'terminal' },
            compact: { desktop: null },
          },
          skills: {
            [skillKey]: {},
            'catalog-only-skill': {},
          },
          skill_count: 2,
        });
        return true;
      }
      case 'slash.exec': {
        const hook = getSlashExecHook?.();
        if (hook) {
          Promise.resolve(hook(params, replyOk, replyError)).catch((err) =>
            replyError(-32000, String(err?.message || err)),
          );
          return true;
        }
        const cmd = String(params.command || '').trim();
        const skillPrefix = `/${gatewayTag.toLowerCase()}-skill`;
        if (cmd === skillPrefix || cmd.startsWith(`${skillPrefix} `) || cmd === '/catalog-only-skill' || cmd.startsWith('/catalog-only-skill ')) {
          replyError(4018, `skill command: use command.dispatch for ${cmd.split(/\s+/)[0]}`);
          return true;
        }
        replyOk({ type: 'exec', output: `Executed ${cmd}` });
        return true;
      }
      case 'command.dispatch': {
        const name = String(params.name || '').trim();
        const arg = params.arg ? String(params.arg).trim() : '';
        replyOk({
          type: 'skill',
          message: arg ? `Skill /${name} executed with: ${arg}` : `Skill /${name} executed (no-arg)`,
          display: `Skill /${name}`,
        });
        return true;
      }
      case 'mcp.catalog':
        replyOk({ servers: mcpCatalog });
        return true;
      case 'mcp.servers.add': {
        const prof = String(params.profile || 'default');
        const detail = profileDetails[prof] || (profileDetails[prof] = {});
        if (!Array.isArray(detail.mcpServers)) {
          detail.mcpServers = [{ name: `${gatewayTag.toLowerCase()}-mcp`, enabled: true, transport: 'stdio', tool_count: 1 }];
        }
        const name = String(params.name || params.preset || 'custom-mcp');
        if (!detail.mcpServers.some((s) => s.name === name)) {
          detail.mcpServers.push({ name, enabled: true, transport: 'stdio', tool_count: 2 });
        }
        const cat = mcpCatalog.find((c) => c.name === name);
        if (cat) {
          cat.installed = true;
          cat.enabled = true;
        }
        replyOk({ ok: true, name, server: { name, transport: 'stdio', enabled: true } });
        return true;
      }
      case 'mcp.servers.remove': {
        const prof = String(params.profile || 'default');
        const detail = profileDetails[prof];
        const name = String(params.name || '');
        if (detail?.mcpServers) {
          detail.mcpServers = detail.mcpServers.filter((s) => s.name !== name);
        }
        const cat = mcpCatalog.find((c) => c.name === name);
        if (cat) {
          cat.installed = false;
          cat.enabled = false;
        }
        replyOk({ ok: true, removed: true });
        return true;
      }
      case 'mcp.servers.test':
        replyOk({
          ok: true,
          tools: [{ name: `${String(params.name || 'mcp')}_ping`, description: 'Health check tool' }],
          prompts: 0,
          resources: 0,
          oauth_needed: false,
        });
        return true;
      case 'session.title': {
        const sid = String(params.session_id || '');
        const sess = activeSessions.find((s) => s.id === sid) || archivedSessions.find((s) => s.id === sid);
        if (sess && typeof params.title === 'string') sess.title = params.title;
        replyOk({ title: String(params.title || sess?.title || '') });
        return true;
      }
      case 'session.archive': {
        const sid = String(params.session_id || '');
        const archived = Boolean(params.archived);
        if (archived) {
          const idx = activeSessions.findIndex((s) => s.id === sid);
          if (idx >= 0) {
            const [item] = activeSessions.splice(idx, 1);
            item.archived = true;
            archivedSessions.unshift(item);
          }
        } else {
          const idx = archivedSessions.findIndex((s) => s.id === sid);
          if (idx >= 0) {
            const [item] = archivedSessions.splice(idx, 1);
            item.archived = false;
            activeSessions.unshift(item);
          }
        }
        replyOk({ archived });
        return true;
      }
      case 'session.close':
        replyOk({ closed: true });
        return true;
      case 'session.delete': {
        const sid = String(params.session_id || '');
        const aIdx = activeSessions.findIndex((s) => s.id === sid);
        if (aIdx >= 0) activeSessions.splice(aIdx, 1);
        const arIdx = archivedSessions.findIndex((s) => s.id === sid);
        if (arIdx >= 0) archivedSessions.splice(arIdx, 1);
        messagesBySession.delete(sid);
        replyOk({ deleted: true });
        return true;
      }
      case 'session.set_hidden':
        replyOk({ hidden: Boolean(params.hidden) });
        return true;
      case 'session.branch': {
        const srcId = String(params.session_id || activeSessions[0]?.id || '');
        const srcMsgs = messagesBySession.get(srcId) || [];
        const keepCount = Math.max(0, srcMsgs.length - Number(params.count || 0));
        const branchedMsgs = srcMsgs.slice(0, keepCount).map((m) => ({ ...m }));
        const newId = `${gatewayTag}-branch-${activeSessions.length + 1}`;
        const srcSess = activeSessions.find((s) => s.id === srcId);
        const branchTitle = `${srcSess?.title || 'Chat'} (Branch)`;
        const branchSess = {
          id: newId,
          title: branchTitle,
          botName: srcSess?.botName || String(params.profile || 'default'),
          profile: srcSess?.profile || String(params.profile || 'default'),
          timestamp: Math.floor(Date.now() / 1000),
          last_active: new Date().toISOString(),
          preview: branchedMsgs[branchedMsgs.length - 1]?.content || '',
          archived: false,
        };
        activeSessions.unshift(branchSess);
        messagesBySession.set(newId, branchedMsgs);
        replyOk({
          session_id: newId,
          stored_session_id: newId,
          title: branchTitle,
          message_count: branchedMsgs.length,
          messages: branchedMsgs,
        });
        return true;
      }
      case 'groups.list':
        replyOk({
          rooms: groupRooms.filter((r) => !r.is_disbanded),
          next_offset: 0,
        });
        return true;
      case 'groups.create': {
        const roomId = String(params.room_id || `room-${groupRooms.length + 1}`);
        const room = {
          room_id: roomId,
          name: String(params.name || roomId),
          members: Array.isArray(params.members) ? params.members : [],
          created_at: Date.now(),
          updated_at: Date.now(),
          is_disbanded: false,
        };
        groupRooms.unshift(room);
        groupLogs.set(roomId, []);
        replyOk({ room });
        return true;
      }
      case 'groups.rename': {
        const roomId = String(params.room_id || '');
        const room = groupRooms.find((r) => r.room_id === roomId);
        if (room && typeof params.name === 'string') {
          room.name = params.name;
          room.updated_at = Date.now();
        }
        replyOk({ room: room || { room_id: roomId, name: String(params.name || roomId), members: [] } });
        return true;
      }
      case 'groups.send': {
        const roomId = String(params.room_id || '');
        const seq = groupSeq++;
        const ev = {
          event_id: String(params.event_id || `ev_${seq}`),
          seq,
          kind: 'user.message',
          created_at: Date.now(),
          actor: { kind: 'user', id: 'user', display_name: 'You' },
          payload: params.payload || { text: '' },
        };
        if (!groupLogs.has(roomId)) groupLogs.set(roomId, []);
        groupLogs.get(roomId).push(ev);
        const room = groupRooms.find((r) => r.room_id === roomId);
        if (room) room.updated_at = Date.now();
        replyOk({ event: ev, client_event_id: ev.event_id, accepted: true, driver_started: true });
        return true;
      }
      case 'groups.log': {
        const roomId = String(params.room_id || '');
        const sinceSeq = Number(params.since_seq || 0);
        const events = (groupLogs.get(roomId) || []).filter((e) => e.seq > sinceSeq);
        const latestSeq = events.length > 0 ? events[events.length - 1].seq : sinceSeq;
        replyOk({ events, cursor: latestSeq, latest_seq: latestSeq, has_more: false });
        return true;
      }
      case 'groups.state': {
        const roomId = String(params.room_id || '');
        const room = groupRooms.find((r) => r.room_id === roomId) || null;
        const pending = groupPendingActions?.get(roomId) || [];
        replyOk({ room, driver_status: { pending_actions: pending } });
        return true;
      }
      case 'groups.approve':
      case 'groups.retry':
      case 'groups.discard': {
        const roomId = String(params.room_id || '');
        const taskId = String(params.task_id || '');
        const list = groupPendingActions?.get(roomId) || [];
        if (groupPendingActions) {
          groupPendingActions.set(
            roomId,
            list.filter((a) => String(a.task_id || '') !== taskId),
          );
        }
        interactionResponses.push({ method, params });
        counts.interactionResponses = interactionResponses;
        replyOk({ ok: true, resolved: true, status: 'settled' });
        return true;
      }
      case 'groups.disband': {
        const roomId = String(params.room_id || '');
        const room = groupRooms.find((r) => r.room_id === roomId);
        if (room) room.is_disbanded = true;
        replyOk({ tombstone: { room_id: roomId, disbanded_at: Date.now() } });
        return true;
      }
      case 'cron.submit': {
        const admId = `adm_${Date.now()}_${cronRuns.size + 1}`;
        const sid = activeSessions[0]?.id || `${gatewayTag}-sess-1`;
        const isAsync = opts.cronRunMode === 'async';
        const status = isAsync ? 'running' : 'completed';
        cronRuns.set(admId, { status, polls: 0 });
        replyOk({
          ok: true,
          status,
          session_id: sid,
          admission_id: admId,
        });
        return true;
      }
      case 'cron.status': {
        const admId = String(params.admission_id || '');
        const rec = cronRuns.get(admId);
        if (!rec) {
          replyOk({ status: 'completed' });
          return true;
        }
        rec.polls += 1;
        if (rec.status === 'running' && typeof opts.cronAutoCompletePolls === 'number' && rec.polls >= opts.cronAutoCompletePolls) {
          rec.status = 'completed';
        }
        replyOk({ status: rec.status });
        return true;
      }
      case 'cron.cancel': {
        const admId = String(params.admission_id || '');
        const rec = cronRuns.get(admId);
        if (rec) rec.status = 'cancelled';
        replyOk({ ok: true, status: 'cancelled' });
        return true;
      }
      case 'complete.slash': {
        const hook = getCompleteSlashHook?.();
        if (hook) {
          Promise.resolve(hook(params, replyOk, replyError)).catch((err) =>
            replyError(-32000, String(err?.message || err)),
          );
          return true;
        }
        const q = String(params.text || '').toLowerCase();
        const items = [
          { kind: 'command', text: '/btw', meta: 'Send quick side question' },
          { kind: 'command', text: '/compress', meta: 'Compress conversation context' },
          { kind: 'command', text: '/diff', meta: 'Show git changes' },
          { kind: 'command', text: '/goal', meta: 'Set a standing goal' },
          { kind: 'command', text: '/plan', meta: 'Write implementation plan' },
          { kind: 'command', text: '/usage', meta: 'Show token usage' },
          { kind: 'command', text: '/handoff', meta: 'Hand off session' },
          { kind: 'command', text: '/mouse', meta: 'TUI mouse tracking' },
          { kind: 'command', text: '/cron', meta: 'Manage scheduled automations' },
          { kind: 'skill', text: `/${gatewayTag.toLowerCase()}-skill`, meta: 'Gateway builtin skill' },
        ].filter((item) => !q || item.text.toLowerCase().startsWith(q));
        replyOk({ items, replace_from: 0 });
        return true;
      }
      case 'prompt.btw': {
        replyOk({ task_id: `btw_${Date.now()}`, answer: `Side answer [${gatewayTag}]: ${String(params.text || '')}` });
        return true;
      }
      case 'approval.respond': {
        const hook = getApprovalRespondHook?.();
        if (hook) {
          const handled = hook(params, replyOk, replyError);
          if (handled) return true;
        }
        clearPendingApprovalById?.(params.prompt_id || params.request_id || '');
        interactionResponses.push({ method, params });
        counts.interactionResponses = interactionResponses;
        replyOk({
          resolved: true,
          status: 'settled',
          settled: true,
          prompt_id: params.prompt_id || params.request_id || '',
        });
        return true;
      }
      case 'clarify.respond':
      case 'connection.respond': {
        interactionResponses.push({ method, params });
        counts.interactionResponses = interactionResponses;
        replyOk({
          resolved: true,
          status: 'settled',
          settled: true,
          prompt_id: params.prompt_id || params.request_id || '',
        });
        return true;
      }
      default:
        return false;
    }
  }

  return {
    handleHttp,
    handleRpc,
    buildModelPayload,
    getState: () => ({
      endpointsByProfile: Object.fromEntries(endpointsByProfile.entries()),
      oauthProviders,
      envSecrets: Object.fromEntries(envSecrets.entries()),
      learningNodes: Object.fromEntries(learningNodesByProfile.entries()),
      mcpCatalog,
      hubSkills,
      groupRooms,
      interactionResponses,
    }),
  };
}
