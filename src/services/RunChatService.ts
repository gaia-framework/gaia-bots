import { setTimeout as delay } from 'node:timers/promises';
import { injectable, inject } from 'inversify';
import TYPES from '../di/types.js';
import { LoggerService } from './interfaces/LoggerService.js';
import { AuthService, type BotUserSession } from './AuthService.js';
import { ConversationService, ExternalConversationReference } from './ConversationService.js';
import { GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import {
  RunStreamHandlers,
  RunResultResponse,
  RunDto,
  StreamRunEventsResult,
  MessageContentInput,
} from '@gaia-framework/core-sdk';
import { BACKEND_REQUEST_TIMEOUT_MS } from './BackendRequestTimeouts.js';
import { normalizeBotOutput } from '../common/mediator/BotOutput.js';

export interface RunChatStreamResponse {
  runId: string;
  conversationId: string;
  text: string;
  reasoningText: string;
  outcome: 'completed' | 'cancelled' | 'approval_required' | 'interrupted';
  result: RunResultResponse | null;
}

export interface RunChatPollingResponse {
  runId: string;
  conversationId: string;
  content: { type: string; text?: string; url?: string }[];
  finalStatus: string;
  result: RunResultResponse | null;
  cancellationNotice?: string;
}

export type RunStreamHandlersWithLifecycle = RunStreamHandlers & {
  onRunCreated?: (runId: string, conversationId: string) => void | Promise<void>;
};

export class RunChatFailure extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly retryable: boolean,
    public readonly runId?: string,
  ) {
    super(message);
    this.name = 'RunChatFailure';
  }
}

export interface RunChatImageInput {
  type: 'url' | 'base64';
  data: string;
  mimeType?: string;
}

export const botRunFailureMessage = (error: unknown): string => {
  if (error instanceof RunChatFailure) {
    return error.retryable ? `${error.message} Please try again.` : error.message;
  }

  return 'GAIA could not complete that request. Please try again later.';
};

export const runChatFailureFromPayload = (value: unknown, runId?: string): RunChatFailure => {
  const payload = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

  const code = typeof payload.code === 'string' ? payload.code : 'ai_execution_failed';
  const message = typeof payload.message === 'string' ? payload.message : 'GAIA could not complete that request.';
  const retryable = typeof payload.retryable === 'boolean' && payload.retryable;

  return new RunChatFailure(
    typeof payload.errorCode === 'string' ? payload.errorCode : code,
    typeof payload.errorMessage === 'string' ? payload.errorMessage : message,
    typeof payload.errorRetryable === 'boolean' ? payload.errorRetryable : retryable,
    runId,
  );
};

@injectable()
export class RunChatService {
  constructor(
    @inject(TYPES.AuthService) private readonly tokenService: AuthService,
    @inject(TYPES.ConversationService) private readonly conversationService: ConversationService,
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.GaiaFrameworkClient) private readonly gaiaFrameworkClient: GaiaFrameworkClient,
  ) {}

  async sendMessageWithRun(
    session: BotUserSession,
    conversationReference: ExternalConversationReference,
    message: string,
    images?: RunChatImageInput[],
    providerStreamingEnabled?: boolean,
  ): Promise<{ type: string; text?: string; url?: string }[]> {
    const response = await this.sendMessageWithRunDetailed(
      session,
      conversationReference,
      message,
      images,
      providerStreamingEnabled,
    );

    return response.finalStatus === 'cancelled'
      ? [
          { type: 'text', text: response.cancellationNotice ?? 'Generation stopped.' },
          ...response.content,
        ]
      : response.content;
  }

  async sendMessageWithRunDetailed(
    session: BotUserSession,
    conversationReference: ExternalConversationReference,
    message: string,
    images?: RunChatImageInput[],
    providerStreamingEnabled?: boolean,
    handlers?: RunStreamHandlersWithLifecycle,
  ): Promise<RunChatPollingResponse> {
    try {
      const conversationId = await this.conversationService.findOrCreateConversation(
        session,
        conversationReference,
      );

      const run = await this.createRun(
        session,
        conversationId,
        message,
        images,
        providerStreamingEnabled,
      );

      this.loggerService.info(
        `Started polling run ${run.runId} for conversation ${conversationId}`,
      );

      await handlers?.onRunCreated?.(run.runId, conversationId);

      const finalRun = await this.pollRun(session, run.runId);

      if (finalRun.statusDetail === 'waiting_for_approval') {
        return {
          runId: run.runId,
          conversationId,
          content: [{ type: 'text', text: this.approvalNotice(run.runId) }],
          finalStatus: 'approval_required',
          result: null,
        };
      }

      if (finalRun.status === 'cancelled') {
        let result: RunResultResponse | null = null;

        try {
          result = await this.readRunResult(session, run.runId);
        } catch {
          this.loggerService.debug('Cancelled Run result could not be loaded');
        }

        const content = normalizeBotOutput(result?.message).filter(
          (item) => item.type !== 'text' || item.text.trim().length > 0,
        );
        let cancellationNotice = 'Generation stopped.';

        if (!result) {
          cancellationNotice =
            'Generation stopped. The saved response could not be loaded. Check the conversation in GAIA before trying again.';
        } else if (content.length) {
          cancellationNotice = 'Generation stopped — partial response.';
        }

        return {
          runId: run.runId,
          conversationId,
          content,
          finalStatus: finalRun.status,
          result,
          cancellationNotice,
        };
      }

      if (finalRun.status !== 'completed') {
        this.loggerService.info(
          `Run ${run.runId} ended without completion. Final status=${finalRun.status}`,
        );

        throw runChatFailureFromPayload(finalRun, run.runId);
      }

      const result = await this.readCompletedResult(session, run.runId);

      return {
        runId: run.runId,
        conversationId,
        content: normalizeBotOutput(result.message),
        finalStatus: finalRun.status,
        result,
      };
    } catch (error: unknown) {
      this.loggerService.error(
        `Failed to send run message: ${error instanceof RunChatFailure ? error.code : 'unknown'}`,
      );

      throw error;
    }
  }

  async sendMessageWithRunStream(
    session: BotUserSession,
    conversationReference: ExternalConversationReference,
    message: string,
    handlers?: RunStreamHandlersWithLifecycle,
    images?: RunChatImageInput[],
    providerStreamingEnabled?: boolean,
  ): Promise<RunChatStreamResponse> {
    try {
      const conversationId = await this.conversationService.findOrCreateConversation(
        session,
        conversationReference,
      );

      const run = await this.createRun(
        session,
        conversationId,
        message,
        images,
        providerStreamingEnabled,
      );

      this.loggerService.info(`Started SSE run ${run.runId} for conversation ${conversationId}`);

      await handlers?.onRunCreated?.(run.runId, conversationId);

      let partialText = '';
      let stream: StreamRunEventsResult;

      try {
        stream = await this.tokenService.withAccessToken(session, (token) =>
          this.gaiaFrameworkClient.runs.streamRunEvents(
            run.runId,
            {
              ...handlers,
              onMessageDelta: async (delta, data, sequence) => {
                partialText += delta;
                await handlers?.onMessageDelta?.(delta, data, sequence);
              },
            },
            { token, signal: AbortSignal.timeout(600_000) },
          ),
        );
      } catch {
        stream = { assistantText: partialText, reasoningText: '' };
      }

      const terminal = this.streamOutcome(stream, run.runId);
      const outcome = terminal ?? this.recoveredOutcome(
        await this.readRunAfterInterruption(session, run.runId),
        run.runId,
      );

      let result: RunResultResponse | null = null;

      if (outcome === 'completed') {
        result = await this.readCompletedResult(session, run.runId);
      }

      const canonicalText = normalizeBotOutput(result?.message)
        .filter(item => item.type === 'text')
        .map(item => item.text)
        .join('\n');

      let text =
        canonicalText ||
        stream.assistantText ||
        (outcome === 'cancelled' ? '' : 'No assistant message returned.');

      if (outcome === 'approval_required') {
        text = this.approvalNotice(run.runId);
      } else if (outcome === 'interrupted') {
        text = this.interruptionNotice(run.runId, stream.assistantText);
      }

      return {
        runId: run.runId,
        conversationId,
        text,
        outcome,
        reasoningText: stream.reasoningText,
        result,
      };
    } catch (error: unknown) {
      this.loggerService.error(
        `Failed to stream run message: ${error instanceof RunChatFailure ? error.code : 'unknown'}`,
      );

      throw error;
    }
  }

  private streamOutcome(stream: StreamRunEventsResult, runId: string): RunChatStreamResponse['outcome'] | undefined {
    if (stream.terminalEvent === 'run.failed' || stream.terminalEvent === 'error') {
      throw runChatFailureFromPayload(stream.terminalPayload, runId);
    }

    if (stream.approvalRequired) return 'approval_required';
    if (stream.terminalEvent === 'run.completed') return 'completed';
    if (stream.terminalEvent === 'run.cancelled') return 'cancelled';
    return undefined;
  }

  private recoveredOutcome(state: RunDto | null | undefined, runId: string): RunChatStreamResponse['outcome'] {
    if (state?.status === 'failed') throw runChatFailureFromPayload(state, runId);
    if (state?.status === 'completed' || state?.status === 'cancelled') return state.status;
    return state?.statusDetail === 'waiting_for_approval' ? 'approval_required' : 'interrupted';
  }

  private async createRun(
    session: BotUserSession,
    conversationId: string,
    message: string,
    images?: RunChatImageInput[],
    providerStreamingEnabled?: boolean,
  ) {
    return this.tokenService.withAccessToken(session, async (token) => {
      const signal = AbortSignal.timeout(BACKEND_REQUEST_TIMEOUT_MS);

      try {
        return await this.gaiaFrameworkClient.runs.createRun(
          {
            conversationId,
            content: this.buildContent(message, images),
            ...(typeof providerStreamingEnabled === 'boolean' ? { providerStreamingEnabled } : {}),
          },
          { token, signal },
        );
      } catch (error) {
        if (!signal.aborted) throw error;

        throw new RunChatFailure(
          'run_submission_uncertain',
          'GAIA did not confirm Run creation before the request timed out. The Run may still be running. Check the conversation in GAIA before retrying.',
          false,
        );
      }
    });
  }

  private approvalNotice(runId: string): string {
    return `Run ${runId} is waiting for approval. Open the conversation in GAIA to review it.`;
  }

  private interruptionNotice(runId: string, partialText = ''): string {
    const notice = `The response stream was interrupted. Run ${runId} may still be running. Check the conversation in GAIA before retrying.`;

    return partialText.trim() ? `${notice}\n\nPartial output:\n${partialText}` : notice;
  }

  private pollingNotice(runId: string): string {
    return `Could not confirm the outcome of Run ${runId}. Check the conversation in GAIA before retrying.`;
  }

  private async readCompletedResult(
    session: BotUserSession,
    runId: string,
  ): Promise<RunResultResponse> {
    try {
      return await this.readRunResult(session, runId);
    } catch {
      throw new RunChatFailure(
        'run_result_unavailable',
        `Run ${runId} completed, but its final response could not be loaded. Open the conversation in GAIA to read it.`,
        false,
        runId,
      );
    }
  }

  private readRunResult(session: BotUserSession, runId: string): Promise<RunResultResponse> {
    return this.tokenService.withAccessToken(session, (token) =>
      this.gaiaFrameworkClient.runs.getRunResult(runId, {
        token,
        signal: AbortSignal.timeout(10_000),
      }),
    );
  }

  private async readRunAfterInterruption(
    session: BotUserSession,
    runId: string,
  ): Promise<RunDto | null> {
    try {
      return await this.tokenService.withAccessToken(session, (token) =>
        this.gaiaFrameworkClient.runs.getRun(runId, { token, signal: AbortSignal.timeout(10_000) }),
      );
    } catch {
      return null;
    }
  }

  private async pollRun(session: BotUserSession, runId: string): Promise<RunDto> {
    const signal = AbortSignal.timeout(600_000);

    while (!signal.aborted) {
      let run: RunDto;

      try {
        run = await this.tokenService.withAccessToken(session, (token) =>
          this.gaiaFrameworkClient.runs.getRun(runId, { token, signal }),
        );
      } catch {
        throw new RunChatFailure('run_status_unavailable', this.pollingNotice(runId), false, runId);
      }

      if (
        ['completed', 'failed', 'cancelled'].includes(run.status) ||
        run.statusDetail === 'waiting_for_approval'
      ) {
        return run;
      }

      await delay(2000, undefined, { signal }).catch(() => undefined);
    }

    throw new RunChatFailure('run_poll_timeout', this.pollingNotice(runId), false, runId);
  }

  private buildContent(message: string, images?: RunChatImageInput[]): MessageContentInput[] {
    return [
      {
        type: 'text',
        text: message,
      },
      ...(images || []).map((image) => ({
        type: 'image' as const,
        url: runChatImageUrl(image),
      })),
    ];
  }

}

export function runChatImageUrl(image: RunChatImageInput): string {
  if (image.type === 'url') return image.data;
  const mimeType = image.mimeType?.trim().toLowerCase();
  if (!mimeType?.startsWith('image/')) {
    throw new Error('Base64 bot images require an image MIME type');
  }
  return `data:${mimeType};base64,${image.data}`;
}
