import { inject, injectable } from 'inversify';
import type {
  PendingRunApproval,
  RunDto,
  RunRecoveryResponse,
  RunStreamHandlers,
} from '@gaia-framework/core-sdk';
import { GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import TYPES from '../di/types.js';
import { config } from '../config/config.js';
import { AuthService, type BotExternalProvider, type BotUserSession } from './AuthService.js';
import { UserService } from './UserService.js';
import { ConversationService, type ExternalConversationReference } from './ConversationService.js';
import { ModelService } from './ModelService.js';
import {
  RunChatService,
  botRunFailureMessage,
  type RunChatStreamResponse,
  type RunStreamHandlersWithLifecycle,
} from './RunChatService.js';
import type { LoggerService } from './interfaces/LoggerService.js';
import { BACKEND_REQUEST_TIMEOUT_MS } from './BackendRequestTimeouts.js';
import {
  BotControlError,
  BotControlRegistry,
  type BotControlAction,
} from '../common/interactive/BotControlRegistry.js';
import { BotProgress } from '../common/interactive/BotProgress.js';
import { conversationUrl } from '../common/interactive/BotLinks.js';
import type {
  BotButton,
  BotChatOptions,
  BotInteractionContext,
  BotResponder,
  BotView,
} from '../common/interactive/BotResponder.js';
import { normalizeBotOutput, type BotOutput } from '../common/mediator/BotOutput.js';
import { botHelpText } from '../common/commands/BotHelp.js';

interface TrackedRun {
  runId: string;
  conversationId: string;
  context: BotInteractionContext;
  progress: BotProgress;
  buttons: BotButton[];
  delivery: 'pending' | 'sending' | 'sent' | 'uncertain';
  watching: boolean;
  cancellationFollowUp: boolean;
  outcome?: string;
  partial: BotOutput[];
  partialWebSources?: unknown;
  partialSequence: number;
}

@injectable()
export class BotInteractionService {
  private readonly controls = new BotControlRegistry();
  private readonly runs = new Map<string, TrackedRun>();
  private readonly tracking = new Map<string, Promise<TrackedRun>>();
  private readonly monitors = new Map<string, Promise<void>>();
  private readonly shutdown = new AbortController();

  constructor(
    @inject(TYPES.AuthService) private readonly auth: AuthService,
    @inject(TYPES.UserService) private readonly users: UserService,
    @inject(TYPES.ConversationService) private readonly conversations: ConversationService,
    @inject(TYPES.ModelService) private readonly models: ModelService,
    @inject(TYPES.RunChatService) private readonly chatService: RunChatService,
    @inject(TYPES.GaiaFrameworkClient) private readonly client: GaiaFrameworkClient,
    @inject(TYPES.LoggerService) private readonly logger: LoggerService,
  ) {}

  context(
    session: BotUserSession,
    reference: ExternalConversationReference,
    responder: BotResponder,
  ): BotInteractionContext {
    return {
      session,
      reference,
      responder,
      chat: (prompt, options) => this.chat(session, reference, responder, prompt, options),
    };
  }

  async command(context: BotInteractionContext, name: string, argument = ''): Promise<void> {
    try {
      const view = await this.commandView(context, name, argument);

      await context.responder.replyPrivate(view);
    } catch (error) {
      await context.responder.replyPrivate(this.errorView(error));
    }
  }

  async action(
    id: string,
    provider: BotExternalProvider,
    providerUserId: string,
    responder: BotResponder,
  ): Promise<void> {
    let claimed = false;

    try {
      const lookup = await this.users.lookupExternalUser(provider, providerUserId);

      if (!lookup.linked)
        throw new BotControlError('Link your platform account to GAIA before using this control.');

      const record = this.controls.claim(
        id,
        lookup.session,
        responder.scopeId,
        responder.isPrivate,
      );
      const context = this.context(lookup.session, record.reference, responder);

      claimed = true;

      const view = await this.actionView(context, record.action);
      const repeatable = ['status', 'approval'].includes(record.action.type);

      this.controls.release(id, !repeatable);
      claimed = false;

      await responder.replyPrivate(view);
    } catch (error) {
      if (claimed) this.controls.release(id, false);

      await responder.replyPrivate(this.errorView(error));
    }
  }

  stop(): void {
    this.shutdown.abort();
  }

  private async chat(
    session: BotUserSession,
    reference: ExternalConversationReference,
    responder: BotResponder,
    prompt: string,
    options: BotChatOptions = {},
  ): Promise<void> {
    let tracked: TrackedRun | undefined;
    const context = this.context(session, reference, responder);

    try {
      const handlers: RunStreamHandlersWithLifecycle = {
        onRunCreated: async (runId, conversationId) => {
          tracked = await this.track(context, runId, conversationId);
          tracked.watching = true;
        },
        onToolCall: () => {
          if (tracked)
            tracked.progress.update({ text: 'GAIA is running a tool…', buttons: tracked.buttons });
        },
        onMessageDelta: (delta, _data, sequence) => {
          if (tracked) this.retainDelta(tracked, delta, sequence);
        },
      };

      if (options.polling) {
        const result = await this.chatService.sendMessageWithRunDetailed(
          session,
          reference,
          prompt,
          options.images,
          options.providerStreamingEnabled,
          handlers,
        );

        if (tracked) {
          await this.finish(
            tracked,
            session,
            result.finalStatus,
            result.content,
            result.cancellationNotice,
          );
        }
      } else {
        const result = await this.chatService.sendMessageWithRunStream(
          session,
          reference,
          prompt,
          handlers,
          options.images,
          options.providerStreamingEnabled,
        );

        if (tracked) await this.finishStream(tracked, session, result);
      }
    } catch (error) {
      this.logger.error('[BotControls] Chat could not complete');

      if (tracked) {
        await tracked.progress.finish({
          text: 'GAIA could not deliver the complete response. Check the conversation in GAIA before trying again.',
          buttons: this.failureButtons(tracked),
        });
      } else {
        await responder.replyPrivate(this.errorView(error));
      }
    } finally {
      if (tracked) this.watcherSettled(tracked, session);
    }
  }

  private async finishStream(tracked: TrackedRun, session: BotUserSession, result: RunChatStreamResponse): Promise<void> {
    if (result.outcome === 'interrupted') {
      await this.resume(tracked, session);
    } else if (result.outcome === 'cancelled') {
      await this.finishCancelledRun(tracked, session, result.text ? [{ type: 'text', text: result.text }] : []);
    } else {
      await this.finish(tracked, session, result.outcome, normalizeBotOutput(result.result?.message));
    }
  }

  private async track(
    context: BotInteractionContext,
    runId: string,
    conversationId: string,
  ): Promise<TrackedRun> {
    const existing = this.runs.get(runId);

    if (existing) return existing;

    const pending = this.tracking.get(runId);

    if (pending) return pending;

    const creation = this.createTracking(context, runId, conversationId);

    this.tracking.set(runId, creation);

    try {
      return await creation;
    } finally {
      this.tracking.delete(runId);
    }
  }

  private async createTracking(
    context: BotInteractionContext,
    runId: string,
    conversationId: string,
  ): Promise<TrackedRun> {
    const buttons = this.runButtons(context, runId, conversationId);
    const message = await context.responder
      .post({ text: 'GAIA is working…', buttons })
      .catch(() => {
        this.logger.debug('[BotControls] Initial status unavailable; retaining the existing Run');

        return { update: async () => {} };
      });
    const tracked: TrackedRun = {
      runId,
      conversationId,
      context,
      buttons,
      progress: new BotProgress(message, () =>
        this.logger.debug('[BotControls] Status edit unavailable'),
      ),
      delivery: 'pending',
      watching: false,
      cancellationFollowUp: false,
      partial: [],
      partialSequence: 0,
    };

    while (this.runs.size >= 500) {
      const idle = [...this.runs].find(([, run]) => !run.watching);

      if (!idle) break;

      this.runs.delete(idle[0]);
    }

    this.runs.set(runId, tracked);

    return tracked;
  }

  private async finish(
    tracked: TrackedRun,
    session: BotUserSession,
    outcome: string,
    content?: unknown,
    cancellationNotice = 'Generation stopped.',
  ): Promise<void> {
    tracked.outcome = outcome;

    const context = { ...tracked.context, session };
    const finalButtons = this.runButtons(context, tracked.runId, tracked.conversationId, false);

    if (outcome === 'completed') {
      await this.deliver(tracked, content);
      await tracked.progress.finish({ text: 'GAIA finished.', buttons: finalButtons });
    } else if (outcome === 'approval_required') {
      const button = this.button(context, 'Review approval privately', {
        type: 'approval',
        runId: tracked.runId,
      });

      await tracked.progress.finish({
        text: 'GAIA is waiting for your approval.',
        buttons: [button, ...finalButtons],
      });

      if (context.responder.isPrivate) {
        await context.responder.replyPrivate(await this.approvalView(context, tracked.runId));
      }
    } else {
      if (outcome === 'cancelled' && normalizeBotOutput(content).length) {
        await this.deliver(tracked, content);
      }

      const failureText = outcome === 'failed'
        ? 'GAIA could not complete this request. Check the conversation in GAIA.'
        : 'GAIA lost the connection before the response finished. Check the conversation in GAIA before trying again.';
      const text = outcome === 'cancelled' ? cancellationNotice : failureText;

      await tracked.progress.finish({
        text,
        buttons: outcome === 'interrupted' ? tracked.buttons : finalButtons,
      });
    }
  }

  private async deliver(tracked: TrackedRun, content: unknown): Promise<void> {
    if (tracked.delivery !== 'pending') return;

    tracked.delivery = 'sending';

    try {
      await tracked.context.responder.deliver(
        normalizeBotOutput(content).length
          ? content
          : [{ type: 'text', text: 'No assistant message returned.' }],
      );
      tracked.delivery = 'sent';
    } catch (error) {
      tracked.delivery = 'uncertain';

      throw error;
    }
  }

  private async commandView(
    context: BotInteractionContext,
    name: string,
    argument: string,
  ): Promise<BotView> {
    if (name === 'help') {
      return { text: botHelpText(context.session.provider) };
    }

    if (name === 'models' || (name === 'model' && !argument)) return this.modelView(context);

    const conversationId = await this.conversations.findOrCreateConversation(
      context.session,
      context.reference,
    );

    if (name === 'open') {
      const buttons = this.openButtons(conversationId);

      return {
        text: buttons.length
          ? 'Open this conversation in GAIA.'
          : 'The bot administrator must configure GAIA_WEB_BASE_URL to enable conversation links.',
        buttons,
      };
    }

    if (name === 'model') return this.selectModel(context, argument);

    if (name === 'clear') {
      return {
        text: 'Clear the GAIA context for your conversation in this channel or thread? This does not delete platform messages.',
        buttons: [
          this.button(context, 'Clear context', { type: 'clear', conversationId }, true),
          ...this.openButtons(conversationId),
        ],
      };
    }

    const run = await this.resolveRun(context, conversationId, argument);

    return this.runAction(context, name === 'cancel' ? 'stop' : name, run);
  }

  private async actionView(
    context: BotInteractionContext,
    action: BotControlAction,
  ): Promise<BotView> {
    if (action.type === 'clear') return this.clear(context, action.conversationId);

    const run = await this.ownedRun(context, action.runId);

    if (action.type === 'approve' || action.type === 'reject') {
      return this.decide(context, run, action.approvalRequestId, action.type);
    }

    return this.runAction(context, action.type, run);
  }

  private async runAction(
    context: BotInteractionContext,
    action: string,
    run: RunDto,
  ): Promise<BotView> {
    if (action === 'stop') {
      if (!['queued', 'running'].includes(run.status)) return this.statusView(context, run);

      try {
        await this.request(context.session, (options) =>
          this.client.runs.cancelRun(run.id, options),
        );
      } catch {
        this.logger.debug('[BotControls] Stop response unavailable; retaining Run controls');

        return {
          text: 'GAIA has not confirmed the Stop request yet. Check the conversation in GAIA before trying again.',
          buttons: [
            this.button(context, 'Status', { type: 'status', runId: run.id }),
            ...this.openButtons(run.conversationId),
          ],
        };
      } finally {
        const tracked = this.runs.get(run.id);

        if (tracked?.delivery === 'pending') {
          tracked.cancellationFollowUp = true;

          if (!tracked.watching) this.watcherSettled(tracked, context.session);
        }
      }

      return {
        text: 'Stop requested. GAIA will retain any completed output.',
        buttons: this.openButtons(run.conversationId),
      };
    }

    if (action === 'approval') return this.approvalView(context, run.id);

    return this.statusView(context, run);
  }

  private statusView(context: BotInteractionContext, run: RunDto): BotView {
    return {
      text: `Run ${run.id}: ${run.statusDetail === 'waiting_for_approval' ? 'waiting for approval' : run.status}.`,
      buttons: this.runButtons(
        context,
        run.id,
        run.conversationId,
        ['queued', 'running'].includes(run.status),
      ),
    };
  }

  private async approvalView(context: BotInteractionContext, runId: string): Promise<BotView> {
    const snapshot = await this.request(context.session, (options) =>
      this.client.runs.getRunRecovery(runId, options),
    );
    const approval = snapshot.pendingApproval;

    if (approval?.status !== 'pending') {
      return {
        text: 'This approval is no longer pending. Check the conversation in GAIA.',
        buttons: this.openButtons(snapshot.conversationId),
      };
    }

    const details = this.approvalDetails(approval);
    const buttons = this.openButtons(snapshot.conversationId);

    const canApprove = this.canApproveInChat(approval);

    if (canApprove) {
      buttons.unshift(
        this.button(context, 'Approve', {
          type: 'approve',
          runId,
          approvalRequestId: approval.approvalRequestId,
        }),
      );
    }

    buttons.push(
      this.button(
        context,
        'Reject',
        { type: 'reject', runId, approvalRequestId: approval.approvalRequestId },
        true,
      ),
    );

    return {
      text: canApprove
        ? details
        : 'This action needs more detail than fits safely in a chat approval. Open GAIA to review the complete request, or reject it here.',
      buttons,
    };
  }

  private approvalDetails(approval: PendingRunApproval): string {
    return [
      'GAIA requests approval',
      approval.summary,
      ...approval.gatedToolCalls.map((call) =>
        [
          call.toolName,
          call.summary,
          call.displayArguments ? JSON.stringify(call.displayArguments.value, null, 2) : '',
          call.displayArguments?.redactions.length ? 'Sensitive fields are hidden by GAIA.' : '',
        ]
          .filter(Boolean)
          .join('\n'),
      ),
    ].join('\n\n');
  }

  private canApproveInChat(approval: PendingRunApproval): boolean {
    return (
      approval.gatedToolCalls.length > 0 &&
      approval.gatedToolCalls.every(
        (call) => call.displayArguments && !call.displayArguments.collapsed.length,
      ) &&
      this.approvalDetails(approval).length <= 1700
    );
  }

  private async decide(
    context: BotInteractionContext,
    run: RunDto,
    approvalId: string,
    decision: 'approve' | 'reject',
  ): Promise<BotView> {
    const snapshot = await this.request(context.session, (options) =>
      this.client.runs.getRunRecovery(run.id, options),
    );

    if (
      snapshot.pendingApproval?.approvalRequestId !== approvalId ||
      snapshot.pendingApproval.status !== 'pending'
    ) {
      throw new BotControlError(
        'This approval changed or has already been handled. Check the conversation in GAIA.',
      );
    }

    if (decision === 'approve' && !this.canApproveInChat(snapshot.pendingApproval)) {
      throw new BotControlError('Open GAIA to review the complete approval details.');
    }

    await this.request(context.session, (options) =>
      decision === 'approve'
        ? this.client.runs.approveRunApproval(run.id, approvalId, options)
        : this.client.runs.rejectRunApproval(run.id, approvalId, options),
    );

    const tracked = await this.track(context, run.id, run.conversationId);

    this.monitor(tracked, context.session);

    return {
      text:
        decision === 'approve'
          ? 'Approved. GAIA is continuing…'
          : 'Rejected. GAIA will continue without the rejected action.',
      buttons: this.openButtons(run.conversationId),
    };
  }

  private monitor(tracked: TrackedRun, session: BotUserSession): void {
    if (this.monitors.has(tracked.runId) || this.shutdown.signal.aborted) return;

    const promise = this.resume(tracked, session)
      .catch(() =>
        tracked.progress.finish({
          text: 'GAIA could not confirm whether the response finished. Check the conversation in GAIA before trying again.',
          buttons: this.failureButtons(tracked),
        }),
      )
      .finally(() => {
        this.monitors.delete(tracked.runId);
        this.watcherSettled(tracked, session);
      });

    this.monitors.set(tracked.runId, promise);
    tracked.watching = true;
    tracked.progress.reopen({
      text: 'GAIA is continuing…',
      buttons: tracked.buttons,
    });
  }

  private async resume(tracked: TrackedRun, session: BotUserSession): Promise<void> {
    const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(600_000)]);
    const handlers: RunStreamHandlers = {
      onMessageDelta: (delta, _data, sequence) => {
        this.retainDelta(tracked, delta, sequence);
      },
      onToolCall: () =>
        tracked.progress.update({ text: 'GAIA is running a tool…', buttons: tracked.buttons }),
    };

    const initial = await this.request(session, (options) =>
      this.client.runs.getRunRecovery(tracked.runId, options),
    );

    this.retainRecovery(tracked, initial);

    if (
      ['queued', 'running'].includes(initial.status) &&
      initial.pendingApproval?.status !== 'pending'
    ) {
      try {
        await this.auth.withAccessToken(session, (token) =>
          this.client.runs.streamRunEvents(tracked.runId, handlers, {
            token,
            signal,
            after: initial.latestSequence,
          }),
        );
      } catch {
        this.logger.debug('[BotControls] Reconnected stream unavailable; checking saved state');
      }
    }

    const snapshot: RunRecoveryResponse = await this.request(session, (options) =>
      this.client.runs.getRunRecovery(tracked.runId, options),
    );

    this.retainRecovery(tracked, snapshot);

    if (snapshot.status === 'completed') {
      const result = await this.request(session, (options) =>
        this.client.runs.getRunResult(tracked.runId, options),
      );

      await this.finish(tracked, session, 'completed', normalizeBotOutput(result.message));
    } else if (snapshot.status === 'cancelled') {
      await this.finishCancelledRun(tracked, session, tracked.partial);
    } else {
      const fallback = snapshot.status === 'failed' ? 'failed' : 'interrupted';
      const outcome = snapshot.statusDetail === 'waiting_for_approval' ? 'approval_required' : fallback;

      await this.finish(tracked, session, outcome);
    }
  }

  private watcherSettled(tracked: TrackedRun, session: BotUserSession): void {
    if (this.monitors.has(tracked.runId)) return;

    tracked.watching = false;

    if (!tracked.cancellationFollowUp) return;

    tracked.cancellationFollowUp = false;

    if (tracked.delivery === 'pending' && !this.isTerminal(tracked)) {
      this.monitor(tracked, session);
    }
  }

  private isTerminal(tracked: TrackedRun): boolean {
    return ['completed', 'cancelled', 'failed'].includes(tracked.outcome ?? '');
  }

  private failureButtons(tracked: TrackedRun): BotButton[] {
    return tracked.delivery === 'pending' && !this.isTerminal(tracked)
      ? tracked.buttons
      : this.openButtons(tracked.conversationId);
  }

  private retainDelta(tracked: TrackedRun, delta: string, sequence?: number): void {
    if (sequence !== undefined && sequence <= tracked.partialSequence) return;

    const last = tracked.partial.at(-1);

    if (last?.type === 'text') last.text += delta;
    else tracked.partial.push({ type: 'text', text: delta });

    if (sequence !== undefined) tracked.partialSequence = sequence;
  }

  private retainRecovery(tracked: TrackedRun, snapshot: RunRecoveryResponse): void {
    if (['completed', 'cancelled', 'failed'].includes(snapshot.status)) {
      tracked.outcome = snapshot.status;
    }

    const message = snapshot.partialMessage as { contentItems?: unknown; webSources?: unknown } | undefined;
    const content = normalizeBotOutput(message?.contentItems);

    if (snapshot.latestSequence >= tracked.partialSequence) {
      if (content.length) tracked.partial = content;
      if (message?.webSources !== undefined) tracked.partialWebSources = message.webSources;
      if (content.length || message?.webSources !== undefined) tracked.partialSequence = snapshot.latestSequence;
    }
  }

  private async finishCancelledRun(
    tracked: TrackedRun,
    session: BotUserSession,
    partial: unknown,
  ): Promise<void> {
    let content = normalizeBotOutput({ content: partial, webSources: tracked.partialWebSources });
    let resultUnavailable = false;

    try {
      const result = await this.request(session, (options) =>
        this.client.runs.getRunResult(tracked.runId, options),
      );

      const saved = normalizeBotOutput(result.message?.content);

      if (saved.some((item) => item.type !== 'text' || item.text.trim().length > 0)) {
        content = normalizeBotOutput(result.message);
      } else {
        const message = result.message as { webSources?: unknown } | undefined;

        if (message?.webSources !== undefined) {
          content = normalizeBotOutput({ content: partial, webSources: message.webSources });
        }
      }
    } catch {
      resultUnavailable = true;
      this.logger.debug(
        '[BotControls] Cancelled Run result unavailable; retaining recovered output',
      );
    }

    const output = normalizeBotOutput(content).filter(
      (item) => item.type !== 'text' || item.text.trim().length > 0,
    );
    const fallback = resultUnavailable
      ? 'Generation stopped. The saved response could not be loaded. Check the conversation in GAIA before trying again.'
      : 'Generation stopped.';
    const notice = output.length ? 'Generation stopped — partial response.' : fallback;

    await this.finish(tracked, session, 'cancelled', output, notice);
  }

  private async modelView(context: BotInteractionContext): Promise<BotView> {
    const [response, conversations] = await Promise.all([
      this.models.getModels(context.session, 'llm'),
      this.conversations.findConversationBySource(context.session, context.reference),
    ]);
    const models = response.models;
    const prefix = context.session.provider === 'telegram' ? '/' : '!';
    const conversation = conversations[0];
    const selection = conversation
      ? `Current model: ${conversation.model}`
      : `New conversation model: ${config.defaultConversationModel}`;

    return {
      text: [
        selection,
        '',
        ...(models.length
          ? [
              `Available models (${models.length})`,
              `Select one with ${prefix}model <id>.`,
              ...models.map((model) => model.id),
            ]
          : ['No chat models are available to your account.']),
      ].join('\n'),
    };
  }

  private async selectModel(context: BotInteractionContext, model: string): Promise<BotView> {
    const available = await this.models.getModels(context.session, 'llm');

    if (!available.models.some((candidate) => candidate.id === model))
      throw new BotControlError(
        'That model is not available to your account. Use models to choose one.',
      );

    const conversationId = await this.conversations.findOrCreateConversation(
      context.session,
      context.reference,
    );

    await this.conversations.updateConversationModel(context.session, conversationId, model);

    return {
      text: `Conversation model changed to ${model}.`,
      buttons: this.openButtons(conversationId),
    };
  }

  private async clear(context: BotInteractionContext, conversationId: string): Promise<BotView> {
    const conversations = await this.conversations.findConversationBySource(
      context.session,
      context.reference,
    );

    if (!conversations.some((conversation) => conversation.id === conversationId))
      throw new BotControlError('This conversation changed. Request current controls.');

    const runs = await this.request(context.session, (options) =>
      this.client.runs.listRuns(conversationId, { ...options, limit: 50 }),
    );

    if (runs.some((run) => run.status === 'running' || run.status === 'queued'))
      throw new BotControlError(
        'Stop the active request before clearing its conversation context.',
      );

    await this.conversations.clearConversationContext(context.session, conversationId);

    return { text: 'Conversation context cleared.', buttons: this.openButtons(conversationId) };
  }

  private async resolveRun(
    context: BotInteractionContext,
    conversationId: string,
    runId: string,
  ): Promise<RunDto> {
    if (runId) return this.ownedRun(context, runId);

    const runs = await this.request(context.session, (options) =>
      this.client.runs.listRuns(conversationId, { ...options, limit: 1 }),
    );

    if (!runs[0]) throw new BotControlError('There are no Runs in your conversation here yet.');

    return runs[0];
  }

  private async ownedRun(context: BotInteractionContext, runId: string): Promise<RunDto> {
    const run = await this.request(context.session, (options) =>
      this.client.runs.getRun(runId, options),
    );
    const conversations = await this.conversations.findConversationBySource(
      context.session,
      context.reference,
    );

    if (!conversations.some((conversation) => conversation.id === run.conversationId)) {
      throw new BotControlError('This Run belongs to a different conversation.');
    }

    return run;
  }

  private runButtons(
    context: BotInteractionContext,
    runId: string,
    conversationId: string,
    active = true,
  ): BotButton[] {
    return [
      ...(active ? [this.button(context, 'Stop', { type: 'stop', runId }, true)] : []),
      ...this.openButtons(conversationId),
    ];
  }

  private button(
    context: BotInteractionContext,
    label: string,
    action: BotControlAction,
    danger = false,
  ): BotButton {
    return {
      label,
      actionId: this.controls.issue(
        context.session,
        context.responder.scopeId,
        context.reference,
        action,
      ),
      danger,
    };
  }

  private openButtons(conversationId: string): BotButton[] {
    const url = conversationUrl(config.gaiaWebBaseUrl, conversationId);

    return url ? [{ label: 'Open in GAIA', url }] : [];
  }

  private errorView(error: unknown): BotView {
    if (error instanceof BotControlError) return { text: error.message };

    this.logger.debug('[BotControls] Action could not complete');

    return { text: botRunFailureMessage(error) };
  }

  private request<T>(
    session: BotUserSession,
    request: (options: { token: string; signal: AbortSignal }) => Promise<T>,
  ): Promise<T> {
    return this.auth.withAccessToken(session, (token) =>
      request({
        token,
        signal: AbortSignal.any([
          this.shutdown.signal,
          AbortSignal.timeout(BACKEND_REQUEST_TIMEOUT_MS),
        ]),
      }),
    );
  }
}
