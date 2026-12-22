import { test, expect } from '@playwright/test';
import {
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import { attachPageErrorGuard, connectFirstDirectGateway } from './harness/ui-helpers.mjs';

test.describe('L3 12 · Settings Providers & Built-in OAuth Subscription CRUD', () => {
  test('12A · built-in subscription OAuth lifecycle: external copy, failed retry, cancel, poll-to-approved, view models & logout', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const gw = await createEphemeralGateway({
      tag: 'PROV-OAUTH',
      extraProfiles: [{ name: 'researcher', display_name: 'Researcher' }],
      oauthProviders: [
        {
          id: 'fail-sub',
          name: 'Fail Start Subscription',
          flow: 'device_code',
          status: { logged_in: false },
        },
        {
          id: 'cancel-sub',
          name: 'Pending Cancel Subscription',
          flow: 'device_code',
          status: { logged_in: false },
        },
        {
          id: 'approve-sub',
          name: 'Approve Poll Subscription',
          flow: 'device_code',
          models: ['approve-pro', 'approve-mini'],
          status: { logged_in: false },
        },
        {
          id: 'qwen-cli',
          name: 'Qwen (via Qwen CLI)',
          flow: 'external',
          cli_command: 'hermes auth login qwen',
          status: { logged_in: false },
        },
      ],
      oauthStartErrors: { 'fail-sub': 'OAuth gateway endpoint offline' },
      oauthPollSequences: {
        'cancel-sub': ['pending', 'pending', 'pending', 'pending', 'pending'],
        'approve-sub': ['pending', 'approved'],
      },
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw);
      await page.locator('#rail-open-settings-btn').click();
      const settingsDialog = page.getByTestId('settings-dialog');
      await expect(settingsDialog).toBeVisible();
      await settingsDialog.locator('[data-settings-section="providers"]').click();

      // Open Add Provider dialog on Subscription tab
      await page.getByTestId('provider-add-btn').click();
      const addDialog = page.getByTestId('provider-add-dialog');
      await expect(addDialog).toBeVisible();
      await page.getByTestId('provider-tab-subscription').click();
      await expect(page.getByTestId('provider-sub-login-fail-sub')).toBeVisible();

      // 1. External CLI copy button
      await page.getByTestId('provider-sub-copy-qwen-cli').click();

      // 2. Start failure -> login panel shows error, sibling login buttons remain enabled, dismiss clears panel
      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(__gw\/proxy|api\/providers\/oauth\/fail-sub\/start)/, statuses: [500, 502] },
        async () => {
          await page.getByTestId('provider-sub-login-fail-sub').click();
          const loginPanel = page.getByTestId('provider-login-panel');
          await expect(loginPanel).toBeVisible();
          await expect(page.getByTestId('provider-login-status')).toContainText(/failed|失败|offline/i);
        },
      );
      await expect(page.getByTestId('provider-sub-login-cancel-sub')).toBeEnabled();
      await expect(page.getByTestId('provider-sub-login-approve-sub')).toBeEnabled();
      await page.getByTestId('provider-login-dismiss').click();
      await expect(page.getByTestId('provider-login-panel')).toHaveCount(0);

      // 3. Start pending device_code flow -> copy code + open URI + cancel flow + dismiss
      await page.getByTestId('provider-sub-login-cancel-sub').click();
      await expect(page.getByTestId('provider-login-panel')).toBeVisible();
      await expect(page.getByTestId('provider-login-code')).toContainText('FLUX-2026');
      await expect(page.getByTestId('provider-login-url')).toBeVisible();
      await page.getByTestId('provider-login-copy-code').click();
      await page.getByTestId('provider-login-cancel').click();
      await expect(page.getByTestId('provider-login-panel')).toHaveCount(0);

      // 4. Start poll pending -> approved -> provider row added & dialog reflects logged-in state
      await page.getByTestId('provider-sub-login-approve-sub').click();
      await expect(page.getByTestId('provider-login-status')).toContainText(
        /signed in|已登录|connect|已连接|success|approved/i,
        { timeout: 10_000 },
      );
      await page.getByTestId('provider-login-dismiss').click();
      // Close AddProviderDialog via Esc or Close button
      await page.getByTestId('provider-page-back').click();
      await page.getByTestId('provider-page-back').click();
      await expect(addDialog).toHaveCount(0);

      // Verify logged-in row renders in main list
      const approveRow = settingsDialog.locator('[data-provider-key="subscription:approve-sub"]');
      await expect(approveRow).toBeVisible({ timeout: 10_000 });

      // 5. View Models dialog opens and shows subscription models
      await page.getByTestId('provider-manage-approve-sub').click();
      await page.getByTestId('provider-row-models-approve-sub').click();
      await expect(settingsDialog.getByText('approve-pro').or(settingsDialog.getByText('Approve Pro')).first()).toBeVisible();
      await page.getByTestId('provider-page-back').click();
      await expect(settingsDialog.getByTestId('provider-row-logout-approve-sub')).toBeVisible();

      // 6. Logout confirm modal: cancel preserves row, confirm logs out
      await page.getByTestId('provider-row-logout-approve-sub').click();
      await page.getByTestId('provider-disconnect-default').click();
      const confirmOverlay = page.locator('#flux-confirm-modal-overlay');
      await expect(confirmOverlay).toBeVisible();
      await page.locator('#btn-confirm-modal-cancel').click();
      await expect(confirmOverlay).toHaveCount(0);
      await expect(approveRow).toBeVisible();

      await page.getByTestId('provider-disconnect-default').click();
      await expect(confirmOverlay).toBeVisible();
      await page.locator('#btn-confirm-modal-ok').click();
      await expect(confirmOverlay).toHaveCount(0);
      await expect(approveRow).toHaveCount(0, { timeout: 10_000 });

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });

  test('12B · custom endpoint CRUD: probe errors & ok, key reveal & inline attach, switch default expensive confirm & delete', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'PROV-EP',
      extraProfiles: [{ name: 'researcher', display_name: 'Researcher' }],
      customEndpoints: [
        {
          id: 'fn',
          name: 'fn',
          base_url: 'https://fn.example.com/v1',
          model: 'fn-chat',
          models: ['fn-chat', 'fn-expensive-pro'],
          api_mode: 'chat_completions',
          discover_models: true,
          has_api_key: true,
          is_current: false,
          source: 'providers',
        },
        {
          id: 'spare-ep',
          name: 'Spare Gateway',
          base_url: 'https://spare.example.com/v1',
          model: 'spare-chat',
          models: ['spare-chat', 'spare-mini'],
          api_mode: 'chat_completions',
          discover_models: true,
          has_api_key: false,
          is_current: false,
          profiles: ['default'],
          source: 'providers',
        },
      ],
      missingEnvKeys: ['SPARE_EP_API_KEY'],
      probeModels: ['corp-chat', 'corp-reasoner', 'corp-mini'],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw);
      await page.locator('#rail-open-settings-btn').click();
      const settingsDialog = page.getByTestId('settings-dialog');
      await expect(settingsDialog).toBeVisible();
      await settingsDialog.locator('[data-settings-section="providers"]').click();
      await expect(settingsDialog.locator('[data-provider-key="custom:fn"]')).toBeVisible();

      // 1. Open Add Provider -> Custom tab
      await page.getByTestId('provider-add-btn').click();
      await expect(page.getByTestId('provider-add-dialog')).toBeVisible();
      await page.getByTestId('provider-tab-custom').click();

      // Unreachable probe
      await page.locator('#provider-endpoint-name').fill('Corp AI');
      await page.locator('#provider-endpoint-url').fill('https://unreachable.corp.test/v1');
      await page.locator('#provider-endpoint-key').fill('bad-key');
      await page.getByTestId('provider-toggle-key-btn').click();
      await expect(page.locator('#provider-endpoint-key')).toHaveAttribute('type', 'text');
      await page.getByTestId('provider-toggle-key-btn').click();
      await expect(page.locator('#provider-endpoint-key')).toHaveAttribute('type', 'password');

      await page.getByTestId('provider-probe-btn').click();
      await expect(page.getByTestId('provider-add-dialog')).toContainText(/refused|unreachable|失败|不可达/i);

      // 401 auth failure probe
      await page.locator('#provider-endpoint-url').fill('https://corp.example.com/v1');
      await page.getByTestId('provider-probe-btn').click();
      await expect(page.getByTestId('provider-add-dialog')).toContainText(/401|Unauthorized|密钥|rejected/i);

      // Valid key probe -> ok + models populated
      await page.locator('#provider-endpoint-key').fill('sk-corp-valid-999');
      await page.getByTestId('provider-probe-btn').click();
      await expect(page.getByTestId('provider-add-dialog')).toContainText(/3/);

      await page.getByTestId('provider-next-model').click();
      await page.getByTestId('provider-next-bots').click();
      // Toggle Researcher on then off in FanOutMemberList (keeps default only so step 2 tests auto env reveal),
      // and exercise makeDefault switch (off by default, explicitly opt in) before saving.
      const fanoutResearcher = page
        .getByTestId('provider-add-dialog')
        .locator('[data-agent-profile="researcher"]');
      await fanoutResearcher.click();
      await expect(fanoutResearcher.getByRole('switch')).toBeChecked();
      await fanoutResearcher.click();
      await expect(fanoutResearcher.getByRole('switch')).not.toBeChecked();

      const makeDefaultSwitch = page.getByTestId('custom-endpoint-make-default-switch');
      await expect(makeDefaultSwitch).toHaveAttribute('aria-checked', 'false');
      await makeDefaultSwitch.click();
      await expect(makeDefaultSwitch).toHaveAttribute('aria-checked', 'true');

      await expect(page.getByTestId('provider-save-btn')).toBeEnabled();
      await page.getByTestId('provider-save-btn').click();
      await expect(page.getByTestId('provider-add-dialog')).toHaveCount(0, { timeout: 10_000 });

      const corpRow = settingsDialog.locator('[data-provider-key="custom:corp-ai"]');
      await expect(corpRow).toBeVisible();

      await page.getByTestId('provider-manage-corp-ai').click();
      // Delete button must be disabled while default bot uses corp-ai as active default
      await expect(page.getByTestId('provider-row-delete-corp-ai')).toBeDisabled();

      // 2. Bot Avatar Binding Grid: bind Researcher to corp-ai -> succeeds automatically via /api/env/reveal
      await corpRow.locator('[data-agent-profile="researcher"]').click();
      await expect(corpRow.locator('[data-agent-state="ready"][data-agent-profile], [data-agent-profile="researcher"]')).toBeVisible();
      await expect(corpRow.locator('[data-agent-profile="researcher"] [role="switch"]')).toBeChecked({ timeout: 10_000 });

      // 3. Edit corp-ai: clear stored key? Wait — let's test Edit modal + save name/key flow on spare-ep first,
      // and test InlineStrip on spare-ep for researcher (where SPARE_EP_API_KEY is missing in /api/env/reveal!)
      await page.getByTestId('provider-page-back').click();
      await page.getByTestId('provider-manage-spare-ep').click();
      const spareRow = settingsDialog.locator('[data-provider-key="custom:spare-ep"]');
      await expect(spareRow).toBeVisible();
      await guard.allowExpectedHttpErrors(
        { urlPattern: '/api/env/reveal', statuses: [404, 502] },
        async () => {
          await spareRow.locator('[data-agent-profile="researcher"]').click();
          await expect(page.getByTestId('provider-attach-key-input')).toBeVisible({ timeout: 10_000 });
        },
      );
      await page.getByTestId('provider-attach-cancel-btn').click();
      await expect(page.getByTestId('provider-attach-key-input')).toHaveCount(0);

      await guard.allowExpectedHttpErrors(
        { urlPattern: '/api/env/reveal', statuses: [404, 502] },
        async () => {
          await spareRow.locator('[data-agent-profile="researcher"]').click();
          await expect(page.getByTestId('provider-attach-key-input')).toBeVisible({ timeout: 10_000 });
        },
      );
      await page.getByTestId('provider-attach-key-input').fill('sk-spare-manual-key');
      await page.getByTestId('provider-attach-save-btn').click();
      await expect(page.getByTestId('provider-attach-key-input')).toHaveCount(0, { timeout: 10_000 });

      // 4. Edit spare-ep -> Clear Key -> Save
      await page.getByTestId('provider-row-edit-spare-ep').click();
      await expect(page.getByTestId('provider-add-dialog')).toBeVisible();
      await page.getByTestId('provider-clear-key-btn').click();
      await page.getByTestId('provider-next-model').click();
      await page.getByTestId('provider-save-btn').click();
      await expect(page.getByTestId('provider-add-dialog')).toHaveCount(0, { timeout: 10_000 });

      // 5. SwitchDefaultProviderDialog: click active 'default' bot avatar on corp-ai -> choose expensive model -> 2-step confirm
      await page.getByTestId('provider-page-back').click();
      await page.getByTestId('provider-manage-corp-ai').click();
      await corpRow.locator('[data-agent-profile="default"]').click();
      const switchDialog = page.getByTestId('switch-default-dialog');
      await expect(switchDialog).toBeVisible();
      await switchDialog.locator('[data-replacement-provider="fn"][data-replacement-model="fn-expensive-pro"]').click();
      // First click triggers confirm_required -> shows warning & switches CTA label
      await page.getByTestId('switch-default-confirm-btn').click();
      await expect(switchDialog).toContainText(/expensive|高价|cost|确认/i);
      // Second click sends confirm_expensive_model: true -> succeeds & closes
      await page.getByTestId('switch-default-confirm-btn').click();
      await expect(switchDialog).toHaveCount(0, { timeout: 10_000 });

      // 6. Now corp-ai is no longer active default -> delete button enabled -> delete confirm -> removed
      await expect(page.getByTestId('provider-row-delete-corp-ai')).toBeEnabled({ timeout: 10_000 });
      await page.getByTestId('provider-row-delete-corp-ai').click();
      const confirmOverlay = page.locator('#flux-confirm-modal-overlay');
      await expect(confirmOverlay).toBeVisible();
      await page.locator('#btn-confirm-modal-ok').click();
      await expect(confirmOverlay).toHaveCount(0);
      await expect(corpRow).toHaveCount(0, { timeout: 10_000 });

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });

  test('12C · protect the default Grok subscription, change the default explicitly, then sign out and verify persistence', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'PROV-GROK-LOGOUT',
      initialProvider: 'xai-oauth',
      initialModel: 'grok-4.20',
      oauthProviders: [
        { id:'backup', name:'Backup', flow:'device_code', models:['backup-chat'],status:{logged_in:true} },
        {
          id: 'xai-oauth',
          name: 'xAI Grok OAuth (SuperGrok / Premium+)',
          flow: 'device_code',
          models: ['grok-4.20', 'grok-3-mini'],
          status: { logged_in: true, account_tier: 'SuperGrok' },
        },
      ],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw);
      await page.locator('#rail-open-settings-btn').click();
      const settingsDialog = page.getByTestId('settings-dialog');
      await expect(settingsDialog).toBeVisible();
      await settingsDialog.locator('[data-settings-section="providers"]').click();

      const grokRow = settingsDialog.locator('[data-provider-key="subscription:xai-oauth"]');
      await expect(grokRow).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('provider-manage-xai-oauth').click();
      await expect(grokRow.locator('[data-agent-state="active"] [data-agent-profile="default"]')).toBeVisible();

      await page.getByTestId('provider-row-logout-xai-oauth').click();
      await expect(page.getByTestId('provider-disconnect-default')).toBeDisabled();
      await page.getByTestId('provider-page-back').click();
      await page.getByTestId('provider-page-back').click();
      await page.getByTestId('provider-manage-backup').click();
      await page.getByTestId('provider-select-default').click();
      await page.locator('[data-model-id="backup-chat"]').click();
      await page.getByTestId('provider-confirm-model').click();
      await page.getByTestId('provider-row-logout-backup').waitFor();
      await page.getByTestId('provider-page-back').click();
      await page.getByTestId('provider-manage-xai-oauth').click();
      await page.getByTestId('provider-row-logout-xai-oauth').click();
      await page.getByTestId('provider-disconnect-default').click();
      const confirmOverlay = page.locator('#flux-confirm-modal-overlay');
      await expect(confirmOverlay).toBeVisible();
      await page.locator('#btn-confirm-modal-ok').click();
      await expect(confirmOverlay).toHaveCount(0);

      // 主列表必须立即移除 xai-oauth（即便网关仍返回 authenticated=false 的 configured-current 骨架行）
      await expect(grokRow).toHaveCount(0, { timeout: 10_000 });

      // 整页重载后再进设置页，主列表依旧不得复活已退出的 xai-oauth，且在"添加提供方"里可重新登录
      await page.reload();
      await expect(page.locator('#rail-gateway-health-btn')).toBeVisible({ timeout: 20_000 });
      await page.locator('#rail-open-settings-btn').click();
      await expect(settingsDialog).toBeVisible();
      await settingsDialog.locator('[data-settings-section="providers"]').click();
      await expect(page.getByTestId('provider-add-btn')).toBeVisible({ timeout: 10_000 });
      await expect(grokRow).toHaveCount(0, { timeout: 10_000 });

      await page.getByTestId('provider-add-btn').click();
      await expect(page.getByTestId('provider-add-dialog')).toBeVisible();
      await page.getByTestId('provider-tab-subscription').click();
      await expect(page.getByTestId('provider-sub-login-xai-oauth')).toBeVisible();

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });
});
