import type { HermesGatewayClient, PromptSubmitResult } from '@hermes-flux/core';
import { describeRpcError, isExtraInputsError } from './sessionCreatePayload.js';

export async function callSessionResumeForProbe(
  client: HermesGatewayClient,
  storedSessionId: string,
  profile: string,
): Promise<Record<string, unknown>> {
  try {
    return await client.call<Record<string, unknown>>('session.resume', {
      session_id: storedSessionId,
      profile,
      omit_messages: true,
    });
  } catch (firstErr: unknown) {
    if (!isExtraInputsError(firstErr)) throw firstErr;
    try {
      return await client.call<Record<string, unknown>>('session.resume', {
        session_id: storedSessionId,
        profile,
      });
    } catch (secondErr: unknown) {
      if (!isExtraInputsError(secondErr)) throw secondErr;
      return await client.call<Record<string, unknown>>('session.resume', {
        session_id: storedSessionId,
      });
    }
  }
}

export async function executePromptSubmitWithRecovery(input: {
  readonly client: HermesGatewayClient;
  readonly liveId: string;
  readonly storedSessionId: string;
  readonly text: string;
  readonly submittedProfile: string;
  readonly submittedProfileName: string;
  readonly resumeForProbe: (
    client: HermesGatewayClient,
    sessionId: string,
    profileName: string,
  ) => Promise<Record<string, unknown> | null>;
  readonly onResumedLiveId?: (resumedLiveId: string) => void;
}): Promise<PromptSubmitResult> {
  const submit = async (sessionId: string): Promise<PromptSubmitResult> => {
    if (input.submittedProfile) {
      try {
        return await input.client.call<PromptSubmitResult>('prompt.submit', {
          session_id: sessionId,
          text: input.text,
          profile: input.submittedProfile,
        });
      } catch (firstErr: unknown) {
        if (!isExtraInputsError(firstErr)) throw firstErr;
      }
    }
    return await input.client.call<PromptSubmitResult>('prompt.submit', {
      session_id: sessionId,
      text: input.text,
    });
  };
  try {
    return await submit(input.liveId);
  } catch (submitErr: unknown) {
    const errMsg = describeRpcError(submitErr).toLowerCase();
    const errData = (submitErr as { data?: { field?: unknown; detail?: unknown } } | null)?.data;
    const needsResume =
      errData?.field === 'subscription' ||
      errMsg.includes('resume required') ||
      errMsg.includes('permission_denied');
    if (!needsResume || (!input.storedSessionId && !input.liveId)) {
      throw submitErr;
    }
    const resumeRes = await input.resumeForProbe(
      input.client,
      input.storedSessionId || input.liveId,
      input.submittedProfileName,
    );
    const resumedLiveId =
      typeof resumeRes?.session_id === 'string' && resumeRes.session_id.trim()
        ? resumeRes.session_id.trim()
        : input.liveId;
    if (input.storedSessionId && resumedLiveId !== input.liveId) {
      input.onResumedLiveId?.(resumedLiveId);
    }
    return await submit(resumedLiveId);
  }
}
