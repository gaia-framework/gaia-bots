import { randomBytes } from 'node:crypto';
import type { BotUserSession } from '../../services/AuthService.js';
import type { ExternalConversationReference } from '../../services/ConversationService.js';

export type BotControlAction =
  | { type: 'stop' | 'status' | 'approval'; runId: string }
  | { type: 'approve' | 'reject'; runId: string; approvalRequestId: string }
  | { type: 'clear'; conversationId: string };

interface ControlRecord {
  provider: BotUserSession['provider'];
  providerUserId: string;
  userId: string;
  scopeId: string;
  reference: ExternalConversationReference;
  action: BotControlAction;
  expiresAt: number;
  busy: boolean;
  consumed: boolean;
}

export class BotControlError extends Error {}

export class BotControlRegistry {
  private readonly records = new Map<string, ControlRecord>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly lifetimeMs = 6 * 60 * 60 * 1000,
    private readonly maximumEntries = 2000,
  ) {}

  issue(
    session: BotUserSession,
    scopeId: string,
    reference: ExternalConversationReference,
    action: BotControlAction,
  ): string {
    this.prune();

    while (this.records.size >= this.maximumEntries) {
      this.records.delete(this.records.keys().next().value!);
    }

    const id = `gaia:${randomBytes(12).toString('base64url')}`;

    this.records.set(id, {
      provider: session.provider,
      providerUserId: session.providerUserId,
      userId: session.userId,
      scopeId,
      reference,
      action,
      expiresAt: this.now() + this.lifetimeMs,
      busy: false,
      consumed: false,
    });

    return id;
  }

  claim(id: string, session: BotUserSession, scopeId: string, privateReply = false): ControlRecord {
    this.prune();

    const record = this.records.get(id);

    if (!record)
      throw new BotControlError(
        'This control expired. Use status for current controls, or run the command again.',
      );

    if (
      record.provider !== session.provider ||
      record.providerUserId !== session.providerUserId ||
      record.userId !== session.userId ||
      (record.scopeId !== scopeId && !privateReply)
    ) {
      throw new BotControlError('This control belongs to another user or conversation.');
    }

    if (record.busy || record.consumed) {
      throw new BotControlError(
        'This action is already being handled or has completed. Request current controls.',
      );
    }

    record.busy = true;

    return record;
  }

  release(id: string, consumed: boolean): void {
    const record = this.records.get(id);

    if (record) {
      record.busy = false;
      record.consumed ||= consumed;
    }
  }

  private prune(): void {
    for (const [id, record] of this.records) {
      if (record.expiresAt <= this.now()) this.records.delete(id);
    }
  }
}
