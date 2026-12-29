import WebSocket from "ws";
import { inject, injectable } from "inversify";
import { config } from "../config/config.js";
import TYPES from "../di/types.js";
import { LoggerService } from "./interfaces/LoggerService.js";

export type BotDeliveryPlatform = "discord_bot" | "slack_bot" | "telegram_bot";
export type BotDeliveryFailureOutcome = "not_sent" | "unknown";

export interface BotDeliveryPayload {
  readonly version: 1;
  readonly deliveryId: string;
  readonly conversationId: string;
  readonly sourceConversationId: string;
  readonly text: string;
}

export type BotDeliveryHandler = (payload: BotDeliveryPayload) => Promise<void>;

interface BotDeliveryInvocation {
  readonly id: string;
  readonly action: "scheduled_delivery.deliver";
  readonly payload: BotDeliveryPayload;
}

type BotDeliveryOutcome =
  | { readonly ok: true; readonly result: { readonly outcome: "delivered" } }
  | {
      readonly ok: false;
      readonly error: {
        readonly code: string;
        readonly retryable: boolean;
        readonly outcome: BotDeliveryFailureOutcome;
      };
    };

type BotDeliveryResponse = BotDeliveryOutcome & { readonly id: string };

interface DeliveryConnection {
  handler: BotDeliveryHandler;
  socket: WebSocket | null;
  reconnectTimer?: NodeJS.Timeout;
  heartbeatTimer?: NodeJS.Timeout;
  reconnectAttempt: number;
  stopped: boolean;
  pongReceived: boolean;
}

export class BotDeliveryFailure extends Error {
  constructor(
    readonly code: string,
    readonly retryable: boolean,
    readonly outcome: BotDeliveryFailureOutcome,
  ) {
    super(code);
    this.name = "BotDeliveryFailure";
  }
}

@injectable()
export class BotDeliveryClient {
  // The bounded fields need up to 54 KiB with JSON \uXXXX escaping.
  private static readonly MAX_FRAME_BYTES = 65_536;
  private static readonly MAX_COMPLETED_RESPONSES = 1_000;
  private static readonly COMPLETED_RESPONSE_TTL_MS = 10 * 60_000;
  private readonly connections = new Map<BotDeliveryPlatform, DeliveryConnection>();
  private readonly inFlight = new Map<string, Promise<BotDeliveryOutcome>>();
  private readonly completed = new Map<string, { outcome: BotDeliveryOutcome; expiresAt: number }>();

  constructor(@inject(TYPES.LoggerService) private readonly logger: LoggerService) {}

  connect(platform: BotDeliveryPlatform, handler: BotDeliveryHandler): void {
    const existing = this.connections.get(platform);
    if (existing) {
      existing.handler = handler;
      if (!existing.stopped) return;
    }
    const connection: DeliveryConnection = {
      handler,
      socket: null,
      reconnectAttempt: 0,
      stopped: false,
      pongReceived: true,
    };
    this.connections.set(platform, connection);
    this.open(platform, connection);
  }

  disconnect(platform: BotDeliveryPlatform): void {
    const connection = this.connections.get(platform);
    if (!connection) return;
    connection.stopped = true;
    if (connection.reconnectTimer) clearTimeout(connection.reconnectTimer);
    if (connection.heartbeatTimer) clearInterval(connection.heartbeatTimer);
    connection.socket?.close(1000, "client_shutdown");
    // Aborting a CONNECTING socket emits an asynchronous error before close.
    // Keep its error/close listeners until closure; stopped prevents reconnects.
    connection.socket = null;
    this.connections.delete(platform);
  }

  disconnectAll(): void {
    for (const platform of [...this.connections.keys()]) this.disconnect(platform);
  }

  private open(platform: BotDeliveryPlatform, connection: DeliveryConnection): void {
    if (connection.stopped || connection.socket) return;
    const socket = new WebSocket(this.createUrl(platform), {
      headers: { Authorization: `Bearer ${config.gaiaFrameworkApiKey}` },
      maxPayload: BotDeliveryClient.MAX_FRAME_BYTES,
    });
    connection.socket = socket;

    socket.on("open", () => {
      connection.reconnectAttempt = 0;
      connection.pongReceived = true;
      this.startHeartbeat(platform, connection);
      this.logger.info("[BotDelivery] Receiver connected", { platform });
    });
    socket.on("pong", () => {
      connection.pongReceived = true;
    });
    socket.on("message", data => {
      if (connection.stopped) return;
      void this.handleFrame(platform, connection, data);
    });
    socket.on("error", () => {
      this.logger.warn("[BotDelivery] Receiver connection error", { platform });
    });
    socket.on("close", code => {
      this.clearSocket(connection, socket);
      if (connection.stopped) return;
      if (code === 1008) {
        connection.stopped = true;
        this.logger.warn("[BotDelivery] Receiver authorization rejected", { platform });
        return;
      }
      this.logger.warn("[BotDelivery] Receiver disconnected", {
        platform,
        category: "transport",
      });
      this.scheduleReconnect(platform, connection);
    });
  }

  private async handleFrame(
    platform: BotDeliveryPlatform,
    connection: DeliveryConnection,
    data: WebSocket.RawData,
  ): Promise<void> {
    if (this.frameSize(data) > BotDeliveryClient.MAX_FRAME_BYTES) {
      connection.socket?.close(1009, "frame_too_large");
      return;
    }
    const invocation = this.parseInvocation(data.toString());
    if (!invocation) {
      this.logger.warn("[BotDelivery] Ignored invalid delivery frame", { platform });
      return;
    }
    this.logger.info("[BotDelivery] Delivery invocation received", { platform });

    const cacheKey = `${platform}:${invocation.payload.deliveryId}`;
    this.removeExpiredResponses();
    const cached = this.completed.get(cacheKey)?.outcome;
    if (cached) {
      this.sendResponse(connection, invocation.id, cached);
      return;
    }

    let outcomePromise = this.inFlight.get(cacheKey);
    if (!outcomePromise) {
      outcomePromise = this.execute(invocation.payload, connection.handler);
      this.inFlight.set(cacheKey, outcomePromise);
    }
    const outcome = await outcomePromise.finally(() => {
      if (this.inFlight.get(cacheKey) === outcomePromise) this.inFlight.delete(cacheKey);
    });
    this.logger.info("[BotDelivery] Delivery invocation completed", {
      platform,
      outcome: outcome.ok ? outcome.result.outcome : outcome.error.outcome,
    });
    if (this.shouldCacheOutcome(outcome)) {
      this.completed.set(cacheKey, {
        outcome,
        expiresAt: Date.now() + BotDeliveryClient.COMPLETED_RESPONSE_TTL_MS,
      });
      this.trimCompletedResponses();
    }
    this.sendResponse(connection, invocation.id, outcome);
  }

  private shouldCacheOutcome(outcome: BotDeliveryOutcome): boolean {
    return outcome.ok || outcome.error.outcome === "unknown" || !outcome.error.retryable;
  }

  private async execute(
    payload: BotDeliveryPayload,
    handler: BotDeliveryHandler,
  ): Promise<BotDeliveryOutcome> {
    try {
      await handler(payload);
      return { ok: true, result: { outcome: "delivered" } };
    } catch (error) {
      const failure = error instanceof BotDeliveryFailure
        ? error
        : new BotDeliveryFailure("platform_delivery_unknown", false, "unknown");
      return {
        ok: false,
        error: {
          code: failure.code,
          retryable: failure.retryable,
          outcome: failure.outcome,
        },
      };
    }
  }

  private parseInvocation(serialized: string): BotDeliveryInvocation | null {
    try {
      const value = JSON.parse(serialized) as Record<string, unknown>;
      const payload = value.payload as Record<string, unknown> | undefined;
      if (typeof value.id !== "string" || value.id.length === 0 || value.id.length > 160
        || value.action !== "scheduled_delivery.deliver"
        || payload?.version !== 1
        || typeof payload.deliveryId !== "string" || payload.deliveryId.length === 0 || payload.deliveryId.length > 160
        || typeof payload.conversationId !== "string" || payload.conversationId.length > 160
        || typeof payload.sourceConversationId !== "string" || payload.sourceConversationId.length > 512
        || typeof payload.text !== "string" || payload.text.length === 0 || payload.text.length > 8_000) {
        return null;
      }
      return {
        id: value.id,
        action: "scheduled_delivery.deliver",
        payload: {
          version: 1,
          deliveryId: payload.deliveryId,
          conversationId: payload.conversationId,
          sourceConversationId: payload.sourceConversationId,
          text: payload.text,
        },
      };
    } catch {
      return null;
    }
  }

  private sendResponse(
    connection: DeliveryConnection,
    invocationId: string,
    outcome: BotDeliveryOutcome,
  ): void {
    if (connection.socket?.readyState === WebSocket.OPEN) {
      const response: BotDeliveryResponse = { id: invocationId, ...outcome };
      connection.socket.send(JSON.stringify(response));
      return;
    }
    this.logger.warn("[BotDelivery] Delivery response could not be sent", {
      category: "transport",
    });
  }

  private startHeartbeat(platform: BotDeliveryPlatform, connection: DeliveryConnection): void {
    if (connection.heartbeatTimer) clearInterval(connection.heartbeatTimer);
    connection.heartbeatTimer = setInterval(() => {
      const socket = connection.socket;
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      if (!connection.pongReceived) {
        socket.terminate();
        return;
      }
      connection.pongReceived = false;
      socket.ping();
    }, 20_000);
    connection.heartbeatTimer.unref();
    this.logger.debug("[BotDelivery] Receiver heartbeat started", { platform });
  }

  private scheduleReconnect(platform: BotDeliveryPlatform, connection: DeliveryConnection): void {
    if (connection.stopped || connection.reconnectTimer) return;
    connection.reconnectAttempt += 1;
    const exponential = Math.min(30_000, 1_000 * 2 ** Math.min(connection.reconnectAttempt, 5));
    const delay = Math.round(exponential * (0.75 + Math.random() * 0.5));
    connection.reconnectTimer = setTimeout(() => {
      connection.reconnectTimer = undefined;
      this.open(platform, connection);
    }, delay);
    connection.reconnectTimer.unref();
  }

  private clearSocket(connection: DeliveryConnection, socket: WebSocket): void {
    if (connection.heartbeatTimer) clearInterval(connection.heartbeatTimer);
    connection.heartbeatTimer = undefined;
    if (connection.socket === socket) connection.socket = null;
  }

  private createUrl(platform: BotDeliveryPlatform): string {
    const apiUrl = config.gaiaFrameworkApiBaseUrl || "http://localhost:3001";
    const webSocketUrl = apiUrl.replace(/^http:/, "ws:").replace(/^https:/, "wss:").replace(/\/$/, "");
    return `${webSocketUrl}/bot?platform=${platform}`;
  }

  private frameSize(data: WebSocket.RawData): number {
    if (typeof data === "string") return Buffer.byteLength(data);
    if (Array.isArray(data)) return data.reduce((total, part) => total + part.length, 0);
    return data.byteLength;
  }

  private removeExpiredResponses(): void {
    const now = Date.now();
    for (const [key, value] of this.completed) {
      if (value.expiresAt <= now) this.completed.delete(key);
    }
  }

  private trimCompletedResponses(): void {
    while (this.completed.size > BotDeliveryClient.MAX_COMPLETED_RESPONSES) {
      const oldest = this.completed.keys().next().value as string | undefined;
      if (!oldest) return;
      this.completed.delete(oldest);
    }
  }
}

function platformStatus(record: Record<string, unknown>, response: Record<string, unknown>): number | undefined {
  if (typeof record.errorCode === "number") return record.errorCode;
  if (typeof record.status === "number") return record.status;
  if (typeof record.statusCode === "number") return record.statusCode;
  return typeof response.statusCode === "number" ? response.statusCode : undefined;
}

export function classifyPlatformDeliveryFailure(error: unknown): BotDeliveryFailure {
  const record = error && typeof error === "object" ? error as Record<string, unknown> : {};
  const response = record.response && typeof record.response === "object"
    ? record.response as Record<string, unknown> : {};
  const status = platformStatus(record, response);
  const code = typeof record.code === "string" ? record.code : "";
  if (status === 404 || status === 403 || code === "10003" || code === "50013") {
    return new BotDeliveryFailure("platform_target_unavailable", false, "not_sent");
  }
  if (status === 429 || code === "rate_limited") {
    return new BotDeliveryFailure("platform_rate_limited", true, "not_sent");
  }
  return new BotDeliveryFailure("platform_delivery_unknown", false, "unknown");
}
