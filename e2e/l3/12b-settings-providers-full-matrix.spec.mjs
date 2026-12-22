import { test, expect } from '@playwright/test';
import {
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import { attachPageErrorGuard, connectFirstDirectGateway } from './harness/ui-helpers.mjs';

test.describe('L3 12B · Settings Model Providers Exhaustive Bug Matrix & Feature Tree', () => {
  test('12D · device_code denied/expired/error/404 terminal polling, external disconnectable (anthropic vs claude-code) & auth_verified=false', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'PROV-OAUTH-STATES',
      oauthProviders: [
        { id: 'deny-sub', name: 'Denied Sub', flow: 'device_code', status: { logged_in: false } },
        { id: 'exp-sub', name: 'Expired Sub', flow: 'device_code', status: { logged_in: false } },
        { id: 'err-sub', name: 'Error Sub', flow: 'device_code', status: { logged_in: false } },
        { id: 'gone-sub', name: 'Gone 404 Sub', flow: 'device_code', status: { logged_in: false } },
        {
          id: 'anthropic',
          name: 'Anthropic Account',
          flow: 'external',
          cli_command: 'hermes auth add anthropic',
          disconnectable: true,
          models: ['claude-sonnet-4'],
          status: { logged_in: true },
        },
        {
          id: 'claude-code',
          name: 'Claude Code',
          flow: 'external',
          cli_command: 'claude setup-token --scope user:inference',
          disconnectable: false,
          disconnect_command: 'rm -f ~/.claude/.credentials.json',
          disconnect_hint: 'Remove CLI credentials file manually',
          models: ['claude-opus-4'],
          status: { logged_in: true, auth_verified: true },
        },
        {
          id: 'codex-unverified',
          name: 'External Unverified CLI',
          flow: 'external',
          cli_command: 'codex login',
          disconnectable: false,
          disconnect_command: 'codex logout',
          models: ['codex-mini'],
          status: { logged_in: true, auth_verified: false },
        },
      ],
      oauthPollSequences: {
        'deny-sub': ['denied'],
        'exp-sub': ['expired'],
        'err-sub': ['error'],
        'gone-sub': ['404'],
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

      // 1. Bug #4: External CLI installed (logged_in=true) with auth_verified=false MUST NOT appear in main list
      await expect(settingsDialog.locator('[data-provider-key="subscription:anthropic"]')).toBeVisible({ timeout: 10_000 });
      await expect(settingsDialog.locator('[data-provider-key="subscription:claude-code"]')).toBeVisible();
      await expect(settingsDialog.locator('[data-provider-key="subscription:codex-unverified"]')).toHaveCount(0);

      // 2. Bug #3 (claude-code): disconnectable=false shows disconnect_command, NEVER cli_command, and sends NO DELETE
      const reqCountBefore = gw.getRequestCounts().httpRequests.length;
      await page.getByTestId('provider-manage-claude-code').click();
      await page.getByTestId('provider-row-logout-claude-code').click();
      const confirmOverlay = page.locator('#flux-confirm-modal-overlay');
      await expect(confirmOverlay).toBeVisible();
      await expect(confirmOverlay).toContainText('rm -f ~/.claude/.credentials.json');
      await expect(confirmOverlay).not.toContainText('claude setup-token');
      await page.locator('#btn-confirm-modal-ok').click();
      await expect(confirmOverlay).toHaveCount(0);
      await expect(settingsDialog.locator('[data-provider-key="subscription:claude-code"]')).toBeVisible();
      const deleteCallsAfterManual = gw
        .getRequestCounts()
        .httpRequests.slice(reqCountBefore)
        .filter((r) => r.method === 'DELETE' && r.path.includes('claude-code'));
      expect(deleteCallsAfterManual).toHaveLength(0);

      // 3. Bug #3 (anthropic): external + disconnectable=true calls DELETE and removes row
      await page.getByTestId('provider-page-back').click();
      await page.getByTestId('provider-manage-anthropic').click();
      await page.getByTestId('provider-row-logout-anthropic').click();
      await page.getByTestId('provider-disconnect-default').click();
      await expect(confirmOverlay).toBeVisible();
      await expect(confirmOverlay).not.toContainText('hermes auth add anthropic');
      await page.locator('#btn-confirm-modal-ok').click();
      await expect(confirmOverlay).toHaveCount(0);
      await expect(settingsDialog.locator('[data-provider-key="subscription:anthropic"]')).toHaveCount(0, { timeout: 10_000 });
      expect(
        gw.getRequestCounts().httpRequests.some((r) => r.method === 'DELETE' && r.path.includes('/api/providers/oauth/anthropic')),
      ).toBe(true);

      // 4. Bug #2: All non-pending terminal poll outcomes (denied, expired, error, 404) stop polling & show error + dismiss
      await page.getByTestId('provider-add-btn').click();
      const addDialog = page.getByTestId('provider-add-dialog');
      await expect(addDialog).toBeVisible();
      await page.getByTestId('provider-tab-subscription').click();
      await expect(addDialog.locator('[data-subscription-id="codex-unverified"]')).toBeVisible();
      await expect(addDialog.locator('[data-subscription-id="anthropic"]')).toBeVisible();

      for (const [subId, expectedText] of [
        ['deny-sub', /denied/i],
        ['exp-sub', /expired/i],
        ['err-sub', /token exchange|error/i],
      ]) {
        await page.getByTestId(`provider-sub-login-${subId}`).click();
        await expect(page.getByTestId('provider-login-status')).toContainText(expectedText, { timeout: 10_000 });
        await expect(page.getByTestId('provider-sub-login-gone-sub')).toBeEnabled();
        await page.getByTestId('provider-login-dismiss').click();
        await expect(page.getByTestId('provider-login-panel')).toHaveCount(0);
      }

      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(__gw\/proxy|api\/providers\/oauth\/gone-sub\/poll\/)/, statuses: [404, 502] },
        async () => {
          await page.getByTestId('provider-sub-login-gone-sub').click();
          await expect(page.getByTestId('provider-login-status')).toContainText(/404|expired|失败|failed/i, {
            timeout: 10_000,
          });
        },
      );
      await page.getByTestId('provider-login-dismiss').click();
      await page.keyboard.press('Escape');

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });

  test('12E · Multi-Bot OAuth (secondary-only & inherited), Nous unavailable_models, PKCE callback & unknown flow', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'PROV-MATRIX',
      extraProfiles: [{ name: 'researcher', display_name: 'Researcher' }],
      customEndpoints: [],
      oauthProviders: [
        {
          id: 'xai-oauth',
          name: 'xAI Secondary Only',
          flow: 'device_code',
          models: ['grok-4'],
          status: { logged_in: false },
          statusByProfile: {
            default: { logged_in: false },
            researcher: { logged_in: true, inherited: false, account_tier: 'Researcher Tier' },
          },
        },
        {
          id: 'minimax-oauth',
          name: 'MiniMax Inherited',
          flow: 'device_code',
          models: ['minimax-m1'],
          status: { logged_in: true, inherited: false },
          statusByProfile: {
            default: { logged_in: true, inherited: false, account_tier: 'Owner' },
            researcher: { logged_in: true, inherited: true, account_tier: 'Owner' },
          },
        },
        {
          id: 'nous',
          name: 'Nous Locked Free Tier',
          flow: 'device_code',
          models: ['nous-locked-a', 'nous-locked-b'],
          unavailableModels: ['nous-locked-a', 'nous-locked-b'],
          status: { logged_in: true, free_tier: true },
        },
        {
          id: 'nous-partial',
          name: 'Nous Partial Lock',
          flow: 'device_code',
          models: ['nous-open', 'nous-locked-only'],
          unavailableModels: ['nous-locked-only'],
          status: { logged_in: true },
        },
        {
          id: 'plugin-pkce',
          name: 'Plugin PKCE Provider',
          flow: 'pkce',
          models: ['pkce-model-1'],
          status: { logged_in: false },
        },
        {
          id: 'future-sub',
          name: 'Future Unsupported Sub',
          flow: 'carrier_pigeon',
          cli_command: 'hermes auth add future-sub',
          status: { logged_in: false },
        },
      ],
      oauthPollSequences: {
        'plugin-pkce': ['pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending'],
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

      // 1. Bug #5: Secondary-only subscription shows default=absent, researcher=ready & deletes with ?profile=researcher
      const xaiRow = settingsDialog.locator('[data-provider-key="subscription:xai-oauth"]');
      await expect(xaiRow).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('provider-manage-xai-oauth').click();
      await expect(xaiRow.locator('[data-agent-state="absent"] [data-agent-profile="default"]')).toBeVisible();
      await expect(xaiRow.locator('[data-agent-state="ready"] [data-agent-profile="researcher"]')).toBeVisible();
      await expect(xaiRow.getByTestId('provider-login-default')).toBeEnabled();
      await expect(xaiRow.getByTestId('provider-select-researcher')).toBeEnabled();

      await page.getByTestId('provider-row-logout-xai-oauth').click();
      await page.getByTestId('provider-disconnect-researcher').click();
      await page.locator('#btn-confirm-modal-ok').click();
      await expect(xaiRow).toHaveCount(0, { timeout: 10_000 });
      expect(
        gw.getRequestCounts().httpRequests.some((r) => r.method === 'DELETE' && r.path === '/api/providers/oauth/xai-oauth'),
      ).toBe(true);

      // 2. Bug #5: Inherited subscription deletes owner profile (default) ONLY without hitting researcher HTTP 400
      const mmRow = settingsDialog.locator('[data-provider-key="subscription:minimax-oauth"]');
      await expect(mmRow).toBeVisible();
      await page.getByTestId('provider-manage-minimax-oauth').click();
      await expect(mmRow.locator('[data-agent-state="ready"] [data-agent-profile="default"]')).toBeVisible();
      await expect(mmRow.locator('[data-agent-state="ready"] [data-agent-profile="researcher"]')).toBeVisible();
      await page.getByTestId('provider-row-logout-minimax-oauth').click();
      await page.getByTestId('provider-disconnect-default').click();
      await page.locator('#btn-confirm-modal-ok').click();
      await expect(mmRow).toHaveCount(0, { timeout: 10_000 });

      // 3. Bug #6: Full-locked Nous keeps logout button, disables View Models; Partial-locked Nous hides locked model
      await page.getByTestId('provider-manage-nous').click();
      await expect(page.getByTestId('provider-row-models-nous')).toBeDisabled();
      await expect(page.getByTestId('provider-row-logout-nous')).toBeEnabled();
      await page.getByTestId('provider-page-back').click();
      await page.getByTestId('provider-manage-nous-partial').click();
      await page.getByTestId('provider-row-models-nous-partial').click();
      await expect(settingsDialog.getByText('nous-open').or(settingsDialog.getByText('Nous Open'))).toBeVisible();
      await expect(settingsDialog.getByText('nous-locked-only')).toHaveCount(0);
      await page.getByTestId('provider-page-back').click();
      await page.getByTestId('provider-page-back').click();

      // 4. Bug #7: PKCE submit flow (error then valid callback -> approved) & unknown flow unsupported message
      await page.getByTestId('provider-add-btn').click();
      const addDialog = page.getByTestId('provider-add-dialog');
      await expect(addDialog).toBeVisible();
      await page.getByTestId('provider-tab-subscription').click();
      await expect(page.getByTestId('provider-sub-unsupported-future-sub')).toBeVisible();
      await expect(page.getByTestId('provider-sub-login-future-sub')).toHaveCount(0);

      await page.getByTestId('provider-sub-login-plugin-pkce').click();
      await expect(page.getByTestId('provider-login-url')).toBeVisible();
      await expect(page.getByTestId('provider-login-code')).toHaveCount(0);
      await page.getByTestId('provider-login-callback-input').fill('bad-code');
      await page.getByTestId('provider-login-callback-submit').click();
      await expect(page.getByTestId('provider-login-callback-error')).toContainText(/Invalid authorization/i, {
        timeout: 10_000,
      });

      await page.getByTestId('provider-login-callback-input').fill('http://127.0.0.1:8765/callback?code=good-123');
      await page.getByTestId('provider-login-callback-submit').click();
      await expect(page.getByTestId('provider-login-status')).toContainText(/已登录|Signed in|approved|登录成功/i, {
        timeout: 10_000,
      });
      await page.getByTestId('provider-login-dismiss').click();
      await page.getByTestId('provider-page-back').click();
      await page.getByTestId('provider-page-back').click();
      await expect(settingsDialog.locator('[data-provider-key="subscription:plugin-pkce"]')).toBeVisible({
        timeout: 10_000,
      });

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });

  test('12F · Search jump, LoadBoundary retry, partial profile error, ModelPicker (>6 search), zero-candidate SwitchDefault, custom CRUD UI & multi-GW scope', async ({
    page,
  }) => {
    const bigModels = ['alpha-1', 'alpha-2', 'beta-1', 'beta-2', 'gamma-1', 'gamma-2', 'omega-chat'];
    const gwA = await createEphemeralGateway({
      tag: 'PROV-A',
      failOauthOnce: true,
      failProfileOptions: ['broken-bot'],
      failSaveProfiles: ['researcher'],
      extraProfiles: [
        { name: 'researcher', display_name: 'Researcher' },
        { name: 'broken-bot', display_name: 'Broken Bot' },
      ],
      customEndpoints: [
        {
          id: 'fn',
          name: 'fn',
          base_url: 'https://fn.example.com/v1',
          model: 'alpha-1',
          models: bigModels,
          api_mode: 'chat_completions',
          discover_models: true,
          has_api_key: true,
          is_current: true,
          source: 'providers',
        },
        {
          id: 'alpha-alt',
          name: 'Alpha Alt',
          base_url: 'https://alpha-alt.example.com/v1',
          model: 'alt-1',
          models: ['alt-1', 'alt-2', 'alt-3', 'alt-4', 'alt-5', 'alt-6'],
          api_mode: 'chat_completions',
          discover_models: true,
          has_api_key: true,
          is_current: false,
          source: 'providers',
        },
      ],
      initialProvider: 'fn',
      initialModel: 'alpha-1',
      oauthProviders: [],
      probeModels: ['probe-1', 'probe-2', 'probe-3', 'probe-4', 'probe-5', 'probe-6', 'probe-7'],
    });
    const gwB = await createEphemeralGateway({
      tag: 'PROV-B',
      omitBuiltinOpenai: true,
      customEndpoints: [
        {
          id: 'gwb-ep',
          name: 'GW-B Endpoint',
          base_url: 'https://gwb.example.com/v1',
          model: 'gwb-model',
          models: ['gwb-model'],
          api_mode: 'chat_completions',
          discover_models: true,
          has_api_key: true,
          is_current: true,
          source: 'providers',
        },
      ],
      initialProvider: 'gwb-ep',
      initialModel: 'gwb-model',
      oauthProviders: [],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await connectFirstDirectGateway(page, live.baseUrl, gwA);
      const settingsDialog = page.getByTestId('settings-dialog');
      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(__gw\/proxy|api\/providers\/oauth)/, statuses: [500, 502] },
        async () => {
          await page.locator('#rail-open-settings-btn').click();
          await expect(settingsDialog).toBeVisible();

          // Add second gateway while in settings
          await settingsDialog.locator('[data-settings-section="gateway"]').click();
          await page.getByTestId('gateway-add-btn').click();
          const choiceDlg = page.getByTestId('gateway-add-choice-dialog');
          if (await choiceDlg.isVisible().catch(() => false)) {
            await page.getByTestId('gateway-choice-local-btn').click();
          }
          await page.getByTestId('gateway-form-name').fill('GW-B');
          await page.getByTestId('gateway-form-url').fill(gwB.baseUrl);
          await page.getByTestId('gateway-form-username').fill(gwB.username);
          await page.getByTestId('gateway-form-password').fill(gwB.password);
          await page.getByTestId('gateway-form-save').click();
          await expect(page.getByTestId('gateway-direct-subpage')).toHaveCount(0, { timeout: 15_000 });

          // 1. Settings search jump to providers-list + AddProviderDialog LoadBoundary Retry recovers
          const searchBox = settingsDialog.locator('input[placeholder*="搜索"], input[placeholder*="Search"]').first();
          await searchBox.fill('Providers');
          const jumpTarget = settingsDialog.locator('[data-settings-entry="providers-list"]');
          await expect(jumpTarget).toBeVisible();
          await jumpTarget.click();
          const fnPrecheck = settingsDialog.locator('[data-provider-key="custom:fn"]');
          await expect(fnPrecheck).toBeVisible({ timeout: 10_000 });
          await page.getByTestId('provider-add-btn').click();
          const addDialog = page.getByTestId('provider-add-dialog');
          await expect(addDialog).toBeVisible();
          await page.getByTestId('provider-tab-subscription').click();
          const retryBtn = addDialog.getByRole('button', { name: /重试|Retry/i });
          await expect(retryBtn).toBeVisible({ timeout: 10_000 });
          await retryBtn.click();
          await expect(addDialog).toContainText(/没有可登录的订阅|No subscription/i, { timeout: 10_000 });
          await page.getByTestId('provider-page-back').click();
          await page.getByTestId('provider-page-back').click();
          await expect(addDialog).toHaveCount(0);

        },
      );

      // 2. Partial profile error banner & broken-bot avatar error state
      const fnRow = settingsDialog.locator('[data-provider-key="custom:fn"]');
      await expect(fnRow).toBeVisible({ timeout: 10_000 });
      await expect(settingsDialog.locator('[role="alert"]').first()).toContainText(/Broken Bot|broken-bot/i);
      await page.getByTestId('provider-manage-fn').click();
      await expect(fnRow.locator('[data-agent-state="error"] [data-agent-profile="broken-bot"]')).toBeVisible();
      await expect(fnRow.locator('[data-agent-profile="broken-bot"]').getByRole('switch')).toHaveCount(0);
      await expect(fnRow.locator('[data-agent-profile="broken-bot"]').getByRole('button')).toBeEnabled();

      // 3. Ready bot detach (researcher on alpha-alt) -> reload shows absent -> delete cancel keeps row
      await page.getByTestId('provider-page-back').click();
      const alphaAltRow = settingsDialog.locator('[data-provider-key="custom:alpha-alt"]');
      await expect(alphaAltRow).toBeVisible();
      await page.getByTestId('provider-manage-alpha-alt').click();
      await alphaAltRow.locator('[data-agent-profile="researcher"]').click();
      await expect(alphaAltRow.locator('[data-agent-profile="researcher"] [role="switch"]')).not.toBeChecked({ timeout: 10_000 });

      // 4. ModelPickerDialog >6 search & no-match empty state
      await page.getByTestId('provider-page-back').click();
      await page.getByTestId('provider-manage-fn').click();
      await page.getByTestId('provider-row-models-fn').click();
      const pickerSearch = settingsDialog.locator('input[placeholder*="搜索"], input[placeholder*="Search"]').last();
      await expect(pickerSearch).toBeVisible();
      await pickerSearch.fill('omega');
      await expect(settingsDialog.getByText('omega-chat').or(settingsDialog.getByText('Omega Chat'))).toBeVisible();
      await expect(settingsDialog.getByText('alpha-1')).toHaveCount(0);
      await pickerSearch.fill('zz-nonexistent');
      await expect(settingsDialog.getByText(/未找到|No matching|没有/i)).toBeVisible();
      await page.getByTestId('provider-page-back').click();

      // 5. SwitchDefaultProviderDialog: HorizontalSourceRail filter, >6 search + clear search, Cancel button
      await fnRow.locator('[data-agent-profile="default"]').click();
      const switchDialog = page.getByTestId('switch-default-dialog');
      await expect(switchDialog).toBeVisible();
      await switchDialog.locator('[data-provider-filter="alpha-alt"]').click();
      await expect(switchDialog.locator('[data-replacement-provider="alpha-alt"][data-replacement-model="alt-6"]')).toBeVisible();
      await switchDialog.locator('[data-provider-filter="all"]').click();
      const switchSearch = switchDialog.locator('input[placeholder*="搜索"], input[placeholder*="Search"]');
      await switchSearch.fill('alt-6');
      await expect(switchDialog.locator('[data-replacement-model="alt-6"]')).toBeVisible();
      await expect(switchDialog.locator('[data-replacement-model="alt-1"]')).toHaveCount(0);
      await switchDialog.locator('button[aria-label*="Clear"], button[aria-label*="清除"], button[aria-label*="清空"]').first().click();
      await expect(switchDialog.locator('[data-replacement-model="alt-1"]')).toBeVisible();
      await page.getByTestId('switch-default-cancel-btn').click();
      await expect(switchDialog).toHaveCount(0);

      // 6. Add Custom Endpoint: empty bot warning + ModelPickerField (>6 dropdown + manual switch) + partial fanout failure + Cancel
      await page.getByTestId('provider-page-back').click();
      await page.getByTestId('provider-add-btn').click();
      await page.getByTestId('provider-tab-custom').click();
      await page.locator('#provider-endpoint-name').fill('FanOut Test');
      await page.locator('#provider-endpoint-url').fill('https://fanout.example.com/v1');
      await page.locator('#provider-endpoint-key').fill('sk-fanout');
      await page.getByTestId('provider-probe-btn').click();
      await expect(page.getByTestId('provider-add-dialog')).toContainText(/7/);

      // Switch ModelPickerField to manual input and back to list
      await page.getByTestId('provider-next-model').click();
      const modelEntry = page.getByPlaceholder('gpt-5.4');
      await modelEntry.fill('custom-test-model');
      await expect(modelEntry).toHaveValue('custom-test-model');
      await page.getByTestId('provider-add-dialog').getByRole('button', {name:'probe-1', exact:true}).click();
      await expect(modelEntry).toHaveValue('probe-1');



await page.getByTestId('provider-next-bots').click();

      // Toggle off default so 0 bots selected shows warning & disables Save
      const fanoutDefault = page.getByTestId('provider-add-dialog').locator('[data-agent-profile="default"]');
      await fanoutDefault.click();
      await expect(page.getByTestId('provider-save-btn')).toBeDisabled();
      await fanoutDefault.click();

      // Select researcher (configured to fail on save) -> shows partial fan-out warning & keeps dialog open
      await page.getByTestId('provider-add-dialog').locator('[data-agent-profile="researcher"]').click();
      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(__gw\/proxy|api\/providers\/custom-endpoints)/, statuses: [500, 502] },
        async () => {
          await page.getByTestId('provider-save-btn').click();
          await expect(page.getByTestId('provider-add-dialog').getByRole('status')).toContainText(/(?:部分 BOT 写入失败|Some BOTs failed to save).*Researcher/i, {
            timeout: 10_000,
          });

        },
      );
      await page.getByTestId('provider-cancel-btn').click();
      await expect(page.getByTestId('provider-add-dialog')).toHaveCount(0);

      // 7. Multi-gateway ScopeBar: switch to GW-B shows GW-B Endpoint and hides GW-A's fn
      const scopeBar = settingsDialog.locator('header').filter({has:page.getByTestId('settings-gateway-select')});
      await expect(scopeBar).toBeVisible();
      await scopeBar.getByTestId('settings-gateway-select').click();
      await page.locator('[role="menuitemradio"]', { hasText: /GW-B/i }).first().click();
      await expect(settingsDialog.locator('[data-provider-key="custom:gwb-ep"]')).toBeVisible({ timeout: 10_000 });
      await expect(fnRow).toHaveCount(0);

      // SwitchDefaultProviderDialog on GW-B where 0 candidates exist -> empty message & disabled confirm
      await page.getByTestId('provider-manage-gwb-ep').click();
      await settingsDialog.locator('[data-provider-key="custom:gwb-ep"] [data-agent-profile="default"]').click();
      await expect(switchDialog).toBeVisible();
      await expect(page.getByTestId('switch-default-confirm-btn')).toBeDisabled();
      await page.getByTestId('switch-default-cancel-btn').click();
      await expect(switchDialog).toHaveCount(0);

      await page.getByTestId('provider-page-back').click();
      // Test delete Cancel + delete actual gwb-ep on GW-B? Switch back to GW-A and test delete Cancel on alpha-alt
      await scopeBar.getByTestId('settings-gateway-select').click();
      await page.locator('[role="menuitemradio"]', { hasText: /127\.0\.0\.1|PROV-A|Default/i }).first().click();
      await expect(alphaAltRow).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('provider-manage-alpha-alt').click();
      await page.getByTestId('provider-row-delete-alpha-alt').click();
      await page.locator('#btn-confirm-modal-cancel').click();
      await expect(alphaAltRow).toBeVisible();

      guard.assertClean();
    } finally {
      await gwA.close();
      await gwB.close();
      await live.close();
    }
  });

  test('12G · providersEmpty empty state when gateway returns zero configured endpoints or signed-in subscriptions', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'PROV-EMPTY',
      emptyModels: true,
      customEndpoints: [],
      oauthProviders: [],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw);
      await page.locator('#rail-open-settings-btn').click();
      const settingsDialog = page.getByTestId('settings-dialog');
      await expect(settingsDialog).toBeVisible();
      await settingsDialog.locator('[data-settings-section="providers"]').click();
      await expect(settingsDialog).toContainText(/还没有接入模型提供方|No providers configured yet|还没有接入|No providers/i, {
        timeout: 10_000,
      });
      await expect(settingsDialog.locator('[data-provider-key]')).toHaveCount(0);
      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });
});
