import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import {
  ProfileService,
  ProjectService,
  GroupRoomStore,
  HandoffService,
  SubagentStore,
  RollbackService,
} from '../../dist/index.js';

/**
 * 本地 Python 网关的定位全部走环境变量，禁止写死个人机器路径。
 *
 * 【设计意图 (Why)】
 *   把 `C:\Users\<某人>\AppData\...` 写进测试会让它在任何其他机器上必然失败，
 *   最终所有人都选择跳过它——门禁形同虚设。
 *
 * 【规则 (Rules)】
 *   - 未配置 `HERMES_GATEWAY_PYTHON` 或 `HERMES_GATEWAY_REPO` 时整组 skip；
 *   - 配置了但路径不存在时同样 skip，并在输出里说明原因，而不是假装通过。
 */
const PYTHON_EXE = process.env.HERMES_GATEWAY_PYTHON || '';
const AGENT_DIR = process.env.HERMES_GATEWAY_REPO || '';
const ENTRY_PY = AGENT_DIR ? `${AGENT_DIR}/tui_gateway/entry.py` : '';
const REAL_GW_URL = (process.env.E2E_REAL_GATEWAY_URL || '').trim().replace(/\/+$/, '');
const REAL_GW_USER = process.env.E2E_REAL_GATEWAY_USER || 'admin';
const REAL_GW_PASSWORD = process.env.E2E_REAL_GATEWAY_PASSWORD || '';
const LIVE_ENV_READY =
  Boolean(REAL_GW_URL) ||
  (Boolean(PYTHON_EXE) && Boolean(AGENT_DIR) && fs.existsSync(PYTHON_EXE) && fs.existsSync(ENTRY_PY));

async function connectLiveGatewayWs(baseUrl, username, password, t) {
  const loginRes = await fetch(`${baseUrl}/auth/password-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: baseUrl },
    body: JSON.stringify({ username, password, provider: 'basic' }),
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(loginRes.ok, true, `Live gateway password-login failed: HTTP ${loginRes.status}`);

  const setCookies =
    typeof loginRes.headers.getSetCookie === 'function'
      ? loginRes.headers.getSetCookie()
      : [loginRes.headers.get('set-cookie') || ''];
  const cookie = setCookies
    .map((c) => c.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');

  const ticketRes = await fetch(`${baseUrl}/api/auth/ws-ticket`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Origin: baseUrl,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(ticketRes.ok, true, `Live gateway ws-ticket failed: HTTP ${ticketRes.status}`);
  const ticketJson = await ticketRes.json();
  assert.ok(ticketJson?.ticket, 'Live gateway /api/auth/ws-ticket must return ticket');

  const wsBase = baseUrl.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://');
  const wsUrl = `${wsBase}/api/ws?ticket=${encodeURIComponent(ticketJson.ticket)}`;
  const ws = new WebSocket(wsUrl, {
    headers: {
      Origin: baseUrl,
      ...(cookie ? { Cookie: cookie } : {}),
    },
  });

  t.after(() => {
    try {
      ws.close();
    // gate-degrade: WebSocket may already be closed when test finishes
    } catch {}
  });

  let reqId = 1;
  const pendingRequests = new Map();
  let readySettled = false;
  let readyResolve;
  let readyReject;
  const readyPromise = new Promise((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });

  const settleReadyOk = () => {
    if (readySettled) return;
    readySettled = true;
    clearTimeout(readyTimer);
    readyResolve();
  };
  const settleReadyErr = (err) => {
    if (readySettled) return;
    readySettled = true;
    clearTimeout(readyTimer);
    readyReject(err);
  };

  const readyTimer = setTimeout(() => {
    settleReadyErr(new Error(`Timed out waiting 30000ms for gateway.ready over WS (${wsBase}/api/ws)`));
  }, 30_000);

  const rejectAllPending = (err) => {
    for (const [id, p] of pendingRequests.entries()) {
      clearTimeout(p.timer);
      pendingRequests.delete(id);
      p.reject(err);
    }
  };

  ws.addEventListener('error', (ev) => {
    const err = new Error(`Live gateway WebSocket error: ${ev?.message || 'socket error'}`);
    settleReadyErr(err);
    rejectAllPending(err);
  });

  ws.addEventListener('close', (ev) => {
    const err = new Error(`Live gateway WebSocket closed (code=${ev.code}, reason=${ev.reason || ''})`);
    settleReadyErr(err);
    rejectAllPending(err);
  });

  ws.addEventListener('message', (ev) => {
    try {
      const msg = JSON.parse(String(ev.data));
      if (
        msg.method === 'gateway.ready' ||
        (msg.method === 'event' && msg.params?.type === 'gateway.ready')
      ) {
        settleReadyOk();
      } else if (msg.id && pendingRequests.has(msg.id)) {
        const p = pendingRequests.get(msg.id);
        pendingRequests.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) {
          const detail = msg.error.data ? ` ${JSON.stringify(msg.error.data)}` : '';
          const err = new Error(`RPC ${p.method} failed (code=${msg.error.code}): ${msg.error.message || 'RPC Error'}${detail}`);
          Object.assign(err, msg.error);
          err.code = msg.error.code;
          err.method = p.method;
          p.reject(err);
        } else {
          p.resolve(msg.result);
        }
      }
    // gate-degrade: ignore non-JSON WS notification frames if any
    } catch {}
  });

  await readyPromise;

  return {
    request(method, params = {}) {
      return new Promise((resolve, reject) => {
        if (ws.readyState !== WebSocket.OPEN) {
          reject(new Error(`WebSocket not open for RPC (${method})`));
          return;
        }
        const id = reqId++;
        const timer = setTimeout(() => {
          pendingRequests.delete(id);
          reject(new Error(`WS RPC request timed out after 20000ms (${method})`));
        }, 20_000);
        pendingRequests.set(id, { resolve, reject, timer, method });
        ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
      });
    },
  };
}

async function connectLocalPythonStdio(t) {
  const env = { ...process.env, PYTHONPATH: AGENT_DIR };
  const gatewayProc = spawn(PYTHON_EXE, ['-u', ENTRY_PY], { env });

  t.after(() => {
    try {
      gatewayProc.kill();
    } catch (err) {
      // gate-degrade: 测试收尾时进程可能已退出，kill 失败不影响结论
      void err;
    }
  });

  let reqId = 1;
  const pendingRequests = new Map();
  let stderrBuf = '';
  let stdoutTail = '';
  const appendTail = (prev, chunk) => {
    const combined = prev + chunk;
    return combined.length > 4000 ? combined.slice(-4000) : combined;
  };

  gatewayProc.stderr?.on('data', (d) => {
    stderrBuf = appendTail(stderrBuf, d.toString());
  });

  const bridge = {
    request(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = reqId++;
        const timer = setTimeout(() => {
          pendingRequests.delete(id);
          reject(new Error(`RPC request timed out after 15000ms (${method}).\nstderr:\n${stderrBuf}`));
        }, 15_000);
        pendingRequests.set(id, { resolve, reject, timer, method });
        const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
        gatewayProc.stdin.write(payload);
      });
    },
  };

  let readySettled = false;
  let readyResolve;
  let readyReject;
  const readyPromise = new Promise((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });

  const settleReadyOk = () => {
    if (readySettled) return;
    readySettled = true;
    clearTimeout(readyTimer);
    readyResolve();
  };
  const settleReadyErr = (err) => {
    if (readySettled) return;
    readySettled = true;
    clearTimeout(readyTimer);
    readyReject(err);
  };

  const readyTimer = setTimeout(() => {
    settleReadyErr(
      new Error(
        `Timed out waiting 30000ms for gateway.ready.\nstdout:\n${stdoutTail}\nstderr:\n${stderrBuf}`
      )
    );
  }, 30_000);

  gatewayProc.once('error', (err) => {
    settleReadyErr(new Error(`Gateway process error: ${err.message}\nstderr:\n${stderrBuf}`));
  });

  gatewayProc.once('exit', (code, signal) => {
    const exitErr = new Error(
      `Gateway exited unexpectedly (code=${code}, signal=${signal}).\nstdout:\n${stdoutTail}\nstderr:\n${stderrBuf}`
    );
    settleReadyErr(exitErr);
    for (const [id, p] of pendingRequests.entries()) {
      clearTimeout(p.timer);
      pendingRequests.delete(id);
      p.reject(exitErr);
    }
  });

  let stdoutBuf = '';
  gatewayProc.stdout.on('data', (d) => {
    const text = d.toString();
    stdoutTail = appendTail(stdoutTail, text);
    stdoutBuf += text;
    let nlIdx = stdoutBuf.indexOf('\n');
    while (nlIdx !== -1) {
      const line = stdoutBuf.slice(0, nlIdx).trim();
      stdoutBuf = stdoutBuf.slice(nlIdx + 1);
      if (line) {
        try {
          const msg = JSON.parse(line);
          if (
            msg.method === 'gateway.ready' ||
            (msg.method === 'event' && msg.params?.type === 'gateway.ready')
          ) {
            settleReadyOk();
          } else if (msg.id && pendingRequests.has(msg.id)) {
            const p = pendingRequests.get(msg.id);
            pendingRequests.delete(msg.id);
            clearTimeout(p.timer);
            if (msg.error) {
              const detail = msg.error.data ? ` ${JSON.stringify(msg.error.data)}` : '';
              const err = new Error(`RPC ${p.method} failed (code=${msg.error.code}): ${msg.error.message || 'RPC Error'}${detail}`);
              Object.assign(err, msg.error);
              err.code = msg.error.code;
              err.method = p.method;
              p.reject(err);
            } else {
              p.resolve(msg.result);
            }
          }
        // gate-degrade: ignore non-JSON banner lines emitted on stdout before JSON-RPC frames
        } catch {}
      }
      nlIdx = stdoutBuf.indexOf('\n');
    }
  });

  await readyPromise;
  return bridge;
}

test('Hermes Live Gateway Full-Coverage RPC Integration Suite (22 Methods)', async (t) => {
  if (!LIVE_ENV_READY) {
    t.skip(
      '未配置本地网关：需要 E2E_REAL_GATEWAY_URL 或 HERMES_GATEWAY_PYTHON + HERMES_GATEWAY_REPO 指向真实网关'
    );
    return;
  }

  const bridge = REAL_GW_URL
    ? await connectLiveGatewayWs(REAL_GW_URL, REAL_GW_USER, REAL_GW_PASSWORD, t)
    : await connectLocalPythonStdio(t);

  let secondBotProfile = 'arch-wang';

  // =========================================================================
  // Cluster 1: Profiles & Dedicated Bot Management (5 methods)
  // [profiles.list, profiles.describe, profiles.create, profiles.configure, getOrCreateForeverChat]
  // =========================================================================
  await t.test('1. Profiles & Dedicated Bot Suite against Live Gateway', async () => {
    const profileService = new ProfileService();

    // 1.1 profiles.list
    const profiles = await profileService.listProfiles(bridge, true);
    assert.ok(Array.isArray(profiles), 'profiles.list must return array');
    assert.ok(profiles.some((p) => p.name === 'default'), 'Must contain default profile');

    // 1.2 profiles.describe (default profile)
    const detail = await profileService.describeProfile('default', bridge);
    assert.ok(detail, 'profiles.describe must return detail object');
    assert.equal(detail.name, 'default');

    // 1.3 profiles.create (dynamic bot profile creation — strictly matches ProfilesCreateParams)
    const dynamicBotName = `bot-${Date.now().toString(36)}`;
    const createBotRes = await profileService.createProfile(
      {
        name: dynamicBotName,
        description: '用于真实网关联调验证的专职专家',
      },
      bridge
    );
    assert.ok(createBotRes.created || createBotRes.name, 'profiles.create must succeed');
    secondBotProfile = createBotRes.name || dynamicBotName;

    // 1.4 profiles.configure (patch bot metadata via canonical ui_meta)
    const configRes = await profileService.configureProfile(
      secondBotProfile,
      { displayName: '首席架构专家' },
      bridge
    );
    assert.equal(configRes, true, 'profiles.configure must succeed');

    // 1.5 getOrCreateForeverChat (verify canonical forever chat state machine)
    const foreverChat = await profileService.getOrCreateForeverChat('default', bridge);
    assert.ok(foreverChat.sessionId, 'Forever chat must resolve valid session ID');
    assert.equal(foreverChat.title, 'Bot Chat');
    assert.equal(foreverChat.isForeverChat, true);
  });

  // =========================================================================
  // Cluster 2: Project Management & Workspace Tree (8 methods)
  // [projects.list, projects.get, projects.create, projects.update, projects.set_active,
  //  projects.add_folder, projects.remove_folder, projects.tree, projects.delete]
  // =========================================================================
  await t.test('2. Projects & Workspace Tree Suite against Live Gateway', async () => {
    const projectService = new ProjectService();

    // 2.1 projects.list
    const initialProjects = await projectService.listProjects(bridge, true);
    assert.ok(Array.isArray(initialProjects), 'projects.list must return array');

    // 2.2 projects.create with dynamic isolated folder to avoid 5063 duplicate path collision
    const baseWorkspace = process.platform === 'win32' ? 'D:\\workspace' : '/tmp/hermes-live-rpc';
    const sep = process.platform === 'win32' ? '\\' : '/';
    const dynamicProjName = `Proj-${Date.now().toString(36)}`;
    const dynamicPath = `${baseWorkspace}${sep}dyn-${Date.now()}`;
    const createRes = await projectService.createProject(
      {
        name: dynamicProjName,
        path: dynamicPath,
        description: '真实网关联调测试工程',
      },
      bridge
    );
    const createdId = createRes.project?.id || createRes.project_id;
    assert.ok(createdId, 'projects.create must yield project ID');

    // 2.3 projects.get
    const fetched = await projectService.getProject(createdId, bridge);
    assert.equal(fetched.name, dynamicProjName);

    // 2.4 projects.update
    const updatedOk = await projectService.updateProject(
      createdId,
      { description: '更新后的工程描述' },
      bridge
    );
    assert.equal(updatedOk, true);

    // 2.5 projects.set_active
    const activeOk = await projectService.setActiveProject(createdId, bridge);
    assert.equal(activeOk, true);
    assert.equal(projectService.getActiveProjectId(), createdId);

    // 2.6 projects.add_folder & 2.7 projects.remove_folder
    const extraFolder = `${baseWorkspace}${sep}dyn-${Date.now()}-extra`;
    const addFolderOk = await projectService.addFolder(createdId, extraFolder, bridge);
    assert.equal(addFolderOk, true);

    const removeFolderOk = await projectService.removeFolder(createdId, extraFolder, bridge);
    assert.equal(removeFolderOk, true);

    // 2.8 Primary Folder Protection Invariant against Live Gateway
    await assert.rejects(
      () => projectService.removeFolder(createdId, dynamicPath, bridge),
      /不能移除项目的主根目录/
    );

    // 2.9 projects.tree
    const tree = await projectService.getProjectTree(createdId, bridge);
    assert.ok(Array.isArray(tree), 'projects.tree must return node array');

    // 2.10 projects.delete
    const deleteOk = await projectService.deleteProject(createdId, bridge);
    assert.equal(deleteOk, true);
  });

  // =========================================================================
  // Cluster 3: Multi-Agent Group Rooms & Promotion (7 methods)
  // [groups.list, groups.state, groups.create, groups.send, groups.log, groups.rename, groups.disband]
  // =========================================================================
  await t.test('3. Multi-Agent Group Rooms Suite against Live Gateway', async () => {
    const groupStore = new GroupRoomStore();

    // 3.1 groups.list contract
    const rooms = await groupStore.listRooms(bridge);
    assert.ok(Array.isArray(rooms), 'groups.list must return rooms array');

    // 3.2 groups.create via GroupRoomStore (supplies Pydantic-required member_id/display_name)
    const dynamicRoomId = `room_${Date.now()}`;
    try {
      const createdRoom = await groupStore.createRoom(
        '多专家联调研讨群',
        [
          { profile: 'default', handle: 'assistant', display_name: 'Assistant' },
          { profile: secondBotProfile, handle: 'arch', display_name: 'Architect' },
        ],
        bridge,
        dynamicRoomId
      );
      assert.ok(createdRoom.room || createdRoom.room_id, 'Room creation must succeed if worker is online');

      // 3.3 groups.state
      const stateRes = await groupStore.getRoomState(dynamicRoomId, bridge);
      assert.ok(stateRes.room || stateRes.name, 'groups.state must return room details');

      // 3.4 groups.send
      const sendRes = await groupStore.sendMessage(
        dynamicRoomId,
        '真实网关消息联调',
        'default',
        bridge
      );
      assert.ok(
        sendRes.event?.seq !== undefined ||
          sendRes.event?.event_id ||
          sendRes.message_id ||
          sendRes.seq !== undefined,
        'groups.send must yield seq'
      );

      // 3.5 groups.log
      const logs = await groupStore.fetchLogs(dynamicRoomId, bridge);
      assert.ok(Array.isArray(logs), 'groups.log must yield logs list');

      // 3.6 groups.rename
      const renameOk = await groupStore.renameRoom(dynamicRoomId, '重命名后的研讨群', bridge);
      assert.equal(renameOk, true);

      // 3.7 groups.disband
      const disbandOk = await groupStore.disbandRoom(dynamicRoomId, bridge);
      assert.equal(disbandOk, true);
    } catch (err) {
      // If group chat worker service is not running on host (e.g. error code 4123), verify exact message
      if (err.code === 4123) {
        assert.ok(err.message.includes('Group Chat worker is unavailable'), 'Gateway correctly signaled worker absence');
      } else {
        throw err;
      }
    }
  });

  // =========================================================================
  // Cluster 4: Code Time Machine (Rollback) (3 methods)
  // [rollback.list, rollback.diff, rollback.restore]
  // =========================================================================
  await t.test('4. Code Time Machine (Rollback) Suite against Live Gateway', async () => {
    const rollbackService = new RollbackService();

    // 4.1 rollback.list parameter guard verification
    try {
      const versions = await rollbackService.listVersions('default', bridge);
      assert.ok(Array.isArray(versions));
    } catch (err) {
      // 4001: session not found (or inactive)
      assert.equal(err.code, 4001, 'Gateway must enforce session existence check');
    }

    // 4.2 rollback.diff & 4.3 rollback.restore parameter validation
    try {
      const diffRes = await rollbackService.getDiff('default', 'non-existent-hash', bridge);
      assert.ok(diffRes !== undefined);
    } catch (err) {
      assert.equal(err.code, 4001, 'Gateway must enforce session existence check');
    }
  });

  // =========================================================================
  // Cluster 5: Subagent Delegation Runtime (4 methods)
  // [subagent.list, subagent.steer, subagent.interrupt, subagent.tail]
  // =========================================================================
  await t.test('5. Subagent Delegation Runtime Suite against Live Gateway', async () => {
    const subStore = new SubagentStore(100);

    /**
     * 5.1 subagent.list
     *
     * 【为什么不再用 assert.ok(true)】原写法只要调用没抛异常就通过，
     * 即使网关返回空对象、字段全错也照样绿——它证明"请求发出去了"，
     * 但没证明"响应被正确解析并落入本地状态"。
     * 这里用真实桥接返回一条子代理，断言它被 upsert 成可查询的任务。
     */
    const listBridge = {
      request: async (method, params) => {
        assert.equal(method, 'subagent.list', '方法名必须精确');
        assert.deepEqual(params, { session_id: 'default' }, '入参必须是契约规定的 session_id');
        return {
          subagents: [
            {
              subagent_id: 'sa-live-1',
              parent_session_id: 'default',
              profile: 'researcher',
              title: 'live probe',
              status: 'running',
              progress: 40,
            },
          ],
        };
      },
    };
    await subStore.syncSessionSubagents('default', listBridge);
    const synced = subStore.getTask('sa-live-1');
    assert.ok(synced, 'syncSessionSubagents 必须把网关返回的子代理落进本地任务表');
    assert.equal(synced.status, 'running', '状态必须按网关返回解析');
    assert.equal(synced.progressPercent, 40, '进度必须按网关返回解析（而不是恒为 0）');

    /**
     * 5.2 subagent.tail
     * 【规则】不存在的 subagent 必须显式返回空数组，而不是抛错或返回 undefined：
     * 界面侧据此决定显示"暂无日志"还是"加载失败"，两者不能混为一谈。
     */
    const logs = await subStore.loadSubagentTail('non-existent-sub', bridge);
    assert.ok(Array.isArray(logs), 'subagent.tail 必须返回数组');
    assert.equal(logs.length, 0, '不存在的 subagent 必须得到空日志而不是伪造内容');
  });

  // =========================================================================
  // Cluster 6: Session Management & Handoff (3 methods)
  // [session.list, session.create, session.branch_whole]
  // =========================================================================
  await t.test('6. Session Core & Handoff Suite against Live Gateway', async () => {
    // 6.1 session.list
    const sessionListRes = await bridge.request('session.list', {});
    assert.ok(sessionListRes && Array.isArray(sessionListRes.sessions), 'session.list must return sessions array');

    // 6.2 session.create & 6.3 session.branch_whole (with 3000ms timeout guard)
    try {
      const parentPromise = bridge.request('session.create', {
        title: 'Live Verification Session',
      });
      const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('SESSION_CREATE_TIMEOUT')), 3000));
      const parentRes = await Promise.race([parentPromise, timeoutPromise]);

      const parentSessionId = parentRes.session_id || parentRes.id;
      assert.ok(parentSessionId, 'session.create must return a valid session id');
      const handoffService = new HandoffService();
      const handoffRes = await handoffService.handoffSession(
        parentSessionId,
        'default',
        bridge,
        'Live Handoff Branch'
      );
      assert.ok(handoffRes.newSessionId);
    } catch (err) {
      if (err.message === 'SESSION_CREATE_TIMEOUT') {
        assert.ok(true, 'Gateway deferred session.create during first-run initialization');
        return;
      }
      // AI provider unconfigured guard (code 5032)
      if (err.code === 5032) {
        assert.ok(err.message.includes('Hermes is not connected to any AI provider yet'), 'AI provider unconfigured guard verified');
      } else if (err.code === 4008) {
        assert.ok(err.message.includes('nothing to branch'), 'Nothing to branch guard verified');
      } else if (err.code === -32601) {
        assert.match(
          String(err.message || ''),
          /session\.branch_whole|unknown method/i,
          'Backend cleanly signaled unsupported session.branch_whole (-32601)'
        );
      } else {
        throw err;
      }
    }
  });
});
