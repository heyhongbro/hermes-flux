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
    if (process.env.HERMES_LIVE_RPC_REQUIRED === '1') {
      throw new Error(
        'Live Gateway RPC required (HERMES_LIVE_RPC_REQUIRED=1) but neither E2E_REAL_GATEWAY_URL nor HERMES_GATEWAY_PYTHON+HERMES_GATEWAY_REPO is configured'
      );
    }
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
    //     Unconditional execution: all 7 Group Room methods must succeed against live gateway.
    const dynamicRoomId = `room_${Date.now()}`;
    const createdRoom = await groupStore.createRoom(
      '多专家联调研讨群',
      [
        { profile: 'default', handle: 'assistant', display_name: 'Assistant' },
        { profile: secondBotProfile, handle: 'arch', display_name: 'Architect' },
      ],
      bridge,
      dynamicRoomId
    );
    assert.ok(createdRoom.room || createdRoom.room_id, 'groups.create must return room');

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
  });

  // =========================================================================
  // Cluster 4: Session Management & Handoff (3 methods — runs before Rollback/Subagent
  //            so subsequent clusters test against a real live session ID)
  // [session.list, session.create, session.branch_whole]
  // =========================================================================
  let liveSessionId = '';
  await t.test('4. Session Core & Handoff Suite against Live Gateway', async () => {
    // 4.1 session.list
    const sessionListRes = await bridge.request('session.list', {});
    assert.ok(sessionListRes && Array.isArray(sessionListRes.sessions), 'session.list must return sessions array');

    // 4.2 session.create (strict — must return a real session ID without fake timeout pass)
    const parentRes = await bridge.request('session.create', {
      title: 'Live Verification Session',
    });
    liveSessionId = String(parentRes?.session_id || parentRes?.id || '').trim();
    assert.ok(liveSessionId, 'session.create must return a valid live session id');

    // 4.3 session.branch_whole (isolated guard for only session.branch_whole)
    const handoffService = new HandoffService();
    try {
      const handoffRes = await handoffService.handoffSession(
        liveSessionId,
        'default',
        bridge,
        'Live Handoff Branch'
      );
      assert.ok(handoffRes.newSessionId);
    } catch (err) {
      if (err.code === 4008) {
        assert.match(String(err.message || ''), /nothing to branch/i, 'Nothing to branch guard verified');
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

  // =========================================================================
  // Cluster 5: Code Time Machine (Rollback) (3 methods against liveSessionId)
  // [rollback.list, rollback.diff, rollback.restore]
  // =========================================================================
  await t.test('5. Code Time Machine (Rollback) Suite against Live Gateway', async () => {
    const rollbackService = new RollbackService();
    assert.ok(liveSessionId, 'liveSessionId must be established before Rollback checks');

    // 5.1 rollback.list (positive live session + explicit 4001 non-existent session guard)
    const versions = await rollbackService.listVersions(liveSessionId, bridge);
    assert.ok(Array.isArray(versions), 'rollback.list on liveSessionId must return array');

    await assert.rejects(
      () => rollbackService.listVersions('non-existent-session-id', bridge),
      (err) => err?.code === 4001,
      'rollback.list on unknown session must enforce code 4001'
    );

    // 5.2 rollback.diff against liveSessionId (must exist and pass schema validation: no -32601 / 4000)
    try {
      const diffRes = await rollbackService.getDiff(liveSessionId, 'non-existent-hash', bridge);
      assert.ok(diffRes && typeof diffRes === 'object', 'rollback.diff must return result object');
    } catch (err) {
      assert.equal(typeof err?.code, 'number', `Expected structured domain RPC error, got: ${err?.message}`);
      assert.notEqual(err.code, -32601, 'rollback.diff method must be implemented');
      assert.notEqual(err.code, 4000, `rollback.diff failed schema validation: ${err.message}`);
    }

    // 5.3 rollback.restore against liveSessionId (must exist and pass schema validation: no -32601 / 4000)
    try {
      const restored = await rollbackService.restoreVersion(liveSessionId, 'non-existent-hash', bridge);
      assert.equal(typeof restored, 'boolean', 'rollback.restore must return boolean');
    } catch (err) {
      assert.equal(typeof err?.code, 'number', `Expected structured domain RPC error, got: ${err?.message}`);
      assert.notEqual(err.code, -32601, 'rollback.restore method must be implemented');
      assert.notEqual(err.code, 4000, `rollback.restore failed schema validation: ${err.message}`);
    }
  });

  // =========================================================================
  // Cluster 6: Subagent Delegation Runtime (4 methods against live bridge — zero mocks)
  // [subagent.list, subagent.steer, subagent.interrupt, subagent.tail]
  // =========================================================================
  await t.test('6. Subagent Delegation Runtime Suite against Live Gateway', async () => {
    const subStore = new SubagentStore(100);
    assert.ok(liveSessionId, 'liveSessionId must be established before Subagent checks');

    // 6.1 subagent.list directly against live gateway bridge + SubagentStore sync verification
    const rawSubagents = await bridge.request('subagent.list', { session_id: liveSessionId });
    assert.ok(
      rawSubagents && Array.isArray(rawSubagents.subagents),
      'live subagent.list must return { subagents: [] }'
    );
    await subStore.syncSessionSubagents(liveSessionId, bridge);
    assert.equal(
      subStore.getListSyncError(liveSessionId),
      undefined,
      'SubagentStore syncSessionSubagents against live bridge must not record sync errors'
    );
    assert.ok(Array.isArray(subStore.getTasksBySession(liveSessionId)));

    // 6.2 subagent.tail directly on live bridge (bypassing store try/catch error swallow)
    try {
      const tailRes = await bridge.request('subagent.tail', {
        session_id: liveSessionId,
        subagent_id: 'non-existent-sub',
      });
      assert.ok(tailRes && typeof tailRes === 'object');
      assert.ok(
        tailRes.available === false || typeof tailRes.text === 'string',
        'subagent.tail response must satisfy contract'
      );
    } catch (err) {
      assert.equal(typeof err?.code, 'number', `Expected structured domain RPC error, got: ${err?.message}`);
      assert.notEqual(err.code, -32601, 'subagent.tail method must be implemented');
      assert.notEqual(err.code, 4000, `subagent.tail failed schema validation: ${err.message}`);
    }

    // 6.3 subagent.steer directly on live bridge
    try {
      const steerRes = await bridge.request('subagent.steer', {
        session_id: liveSessionId,
        subagent_id: 'non-existent-sub',
        text: 'live steer contract probe',
      });
      assert.ok(steerRes && typeof steerRes === 'object', 'subagent.steer must return object');
    } catch (err) {
      assert.equal(typeof err?.code, 'number', `Expected structured domain RPC error, got: ${err?.message}`);
      assert.notEqual(err.code, -32601, 'subagent.steer method must be implemented');
      assert.notEqual(err.code, 4000, `subagent.steer failed schema validation: ${err.message}`);
    }

    // 6.4 subagent.interrupt directly on live bridge
    try {
      const interruptRes = await bridge.request('subagent.interrupt', {
        session_id: liveSessionId,
        subagent_id: 'non-existent-sub',
      });
      assert.ok(interruptRes && typeof interruptRes === 'object', 'subagent.interrupt must return object');
      assert.equal(interruptRes.found, false, 'non-existent subagent must report found=false');
    } catch (err) {
      assert.equal(typeof err?.code, 'number', `Expected structured domain RPC error, got: ${err?.message}`);
      assert.notEqual(err.code, -32601, 'subagent.interrupt method must be implemented');
      assert.notEqual(err.code, 4000, `subagent.interrupt failed schema validation: ${err.message}`);
    }
  });
});
