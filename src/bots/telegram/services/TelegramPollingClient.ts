import { EventEmitter } from 'node:events';
import {
  Api,
  type Message,
  type CallbackQuery,
  type Update,
  type TransportOptions,
} from 'node-telegram-bot-api';
import type { LoggerService } from '../../../services/interfaces/LoggerService.js';
import { classifyTelegramPollingError, TELEGRAM_POLL_INTERVAL_MS, TelegramPollingStatus } from './TelegramPollingStatus.js';

interface TelegramEvents {
  message: [Message];
  callback_query: [CallbackQuery];
  polling_error: [unknown];
}

interface PollingStartup {
  promise: Promise<void>;
  resolve(): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export class TelegramPollingClient extends EventEmitter<TelegramEvents> {
  private static readonly STARTUP_TIMEOUT_MS = 90_000;

  private apiClient?: Api;
  private readonly fileRoot: string;
  private requestController?: AbortController;
  private readonly pollingStatus: TelegramPollingStatus;
  private startup?: PollingStartup;
  private request?: Promise<Update[]>;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retryDelayMs = TELEGRAM_POLL_INTERVAL_MS;
  private running = false;
  private generation = 0;
  private offset = 0;

  constructor(
    private readonly token: string,
    logger: LoggerService,
    private readonly options: Pick<TransportOptions, 'apiRoot' | 'fetch'> = {},
  ) {
    super();

    const root = options.apiRoot ?? 'https://api.telegram.org';
    let end = root.length;

    while (end > 0 && root[end - 1] === '/') end--;
    this.fileRoot = `${root.slice(0, end)}/file/bot${token}/`;

    this.pollingStatus = new TelegramPollingStatus(logger, delay => {
      this.retryDelayMs = delay;
    });
  }

  get api(): Api {
    // The shared mediator can resolve this client before Telegram configuration is validated.
    // Delivery retries belong to GAIA's acknowledgement protocol, never the provider transport.
    this.apiClient ??= new Api(this.token, {
      ...this.options,
      timeoutMs: 30_000,
      maxRetries: 0,
    });

    return this.apiClient;
  }

  startPolling(options: { restart?: boolean } = {}): Promise<void> {
    if (this.running) {
      return options.restart === false ? this.startup?.promise ?? Promise.resolve()
        : this.stopPolling({ cancel: true }).then(() => this.startPolling({ restart: false }));
    }

    this.running = true;
    this.generation++;

    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((onReady, onFailure) => {
      resolve = onReady;
      reject = onFailure;
    });
    const timer = setTimeout(() => {
      this.failStartup(new Error('Telegram initial polling timed out'));
    }, TelegramPollingClient.STARTUP_TIMEOUT_MS);

    this.startup = { promise, resolve, reject, timer };
    void this.poll(this.generation);

    return promise;
  }

  async stopPolling(options: { cancel?: boolean } = {}): Promise<void> {
    this.finishStartup(new Error('Telegram polling stopped before startup completed'));
    this.running = false;
    this.generation++;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;

    const request = this.request;
    const controller = this.requestController;

    this.request = undefined;
    this.requestController = undefined;

    if (options.cancel) controller?.abort();

    await request?.catch(() => undefined);
  }

  isPolling(): boolean {
    return this.running;
  }

  processUpdate(update: Update): void {
    if ('message' in update) this.emit('message', update.message);
    if ('callback_query' in update) this.emit('callback_query', update.callback_query);
  }

  async getFileLink(fileId: string): Promise<string> {
    const file = await this.api.getFile({ file_id: fileId });

    if (!file.file_path) throw new Error('Telegram file has no download path');

    return `${this.fileRoot}${file.file_path}`;
  }

  private finishStartup(error?: Error): void {
    const startup = this.startup;

    if (!startup) return;

    this.startup = undefined;
    clearTimeout(startup.timer);

    if (error) startup.reject(error);
    else startup.resolve();
  }

  private failStartup(error: Error): void {
    this.finishStartup(error);
    void this.stopPolling({ cancel: true }).catch(() => undefined);
  }

  private async poll(generation: number): Promise<void> {
    let request: Promise<Update[]> | undefined;

    try {
      const controller = new AbortController();

      this.requestController = controller;
      request = this.api.getUpdates({ offset: this.offset, timeout: 10 }, controller.signal);
      this.request = request;

      const updates = await request;

      if (!this.running || generation !== this.generation) return;

      this.pollingStatus.succeeded();
      this.finishStartup();

      for (const update of updates) {
        this.offset = update.update_id + 1;
        this.processUpdate(update);
      }
    } catch (error: unknown) {
      if (!this.running || generation !== this.generation) return;

      this.pollingStatus.failed(error);

      const failure = classifyTelegramPollingError(error);

      if (this.startup && (failure.status === 401 || failure.status === 403)) {
        this.failStartup(new Error('Telegram initial polling rejected'));
      }

      if (this.listenerCount('polling_error') > 0) {
        this.emit('polling_error', error);
      }
    } finally {
      if (this.request === request) {
        this.request = undefined;
        this.requestController = undefined;
      }

      if (this.running && generation === this.generation) {
        this.retryTimer = setTimeout(() => {
          this.retryTimer = undefined;
          void this.poll(generation);
        }, this.retryDelayMs);
      }
    }
  }
}
