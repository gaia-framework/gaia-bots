import type { LoggerService } from '../../../services/interfaces/LoggerService.js';

export const TELEGRAM_POLL_INTERVAL_MS = 300;
const WARNING_INTERVAL_MS = 60_000;

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function pollingFailureReason(status: number | undefined, code: string): string {
  if (status === 409) return 'polling_conflict';
  if (status === 429) return 'rate_limited';
  if (status === 401) return 'invalid_bot_token';
  if (status === 403) return 'forbidden';
  if (status !== undefined && status >= 500) return 'telegram_unavailable';
  if (['EFATAL', 'EFETCH', 'ETIMEOUT'].includes(code)) return 'transport_failure';
  return code === 'EPARSE' ? 'invalid_response' : 'telegram_request_failed';
}

export function classifyTelegramPollingError(error: unknown) {
  const failure = record(error);
  const response = record(failure.response);
  const body = record(response.body);
  const candidateStatus = failure.errorCode ?? body.error_code ?? response.statusCode;
  const status = typeof candidateStatus === 'number' && Number.isInteger(candidateStatus)
    && candidateStatus >= 100 && candidateStatus <= 599 ? candidateStatus : undefined;
  const code = typeof failure.code === 'string' && ['ETELEGRAM', 'EFETCH', 'ETIMEOUT', 'EFATAL', 'EPARSE'].includes(failure.code)
    ? failure.code : 'unknown';
  const reason = pollingFailureReason(status, code);
  const retryAfter = record(failure.parameters ?? body.parameters).retry_after;
  const retryAfterMs = status === 429 && typeof retryAfter === 'number'
    && Number.isFinite(retryAfter) && retryAfter > 0
    ? Math.min(2_147_483_647, Math.ceil(retryAfter * 1000)) : 0;

  return { code, status, reason, retryAfterMs };
}

export class TelegramPollingStatus {
  private failures = 0;
  private suppressedFailures = 0;
  private outageStartedAt = 0;
  private lastWarningAt = 0;
  private lastFailureKey = '';

  constructor(
    private readonly logger: LoggerService,
    private readonly setRetryDelay: (milliseconds: number) => void,
    private readonly now: () => number = Date.now,
  ) { }

  failed(error: unknown): void {
    const failure = classifyTelegramPollingError(error);
    const now = this.now();

    this.failures++;

    if (this.failures === 1) this.outageStartedAt = now;

    const exponential = Math.min(60_000, 1000 * 2 ** Math.min(this.failures - 1, 6));
    const minimum = ['polling_conflict', 'invalid_bot_token', 'forbidden'].includes(failure.reason) ? 30_000 : 0;
    const retryDelayMs = Math.max(exponential, minimum, failure.retryAfterMs);
    const key = `${failure.code}:${failure.status ?? ''}:${failure.reason}`;

    this.setRetryDelay(retryDelayMs);

    if (this.failures === 1 || key !== this.lastFailureKey || now - this.lastWarningAt >= WARNING_INTERVAL_MS) {
      this.logger.warn('[TelegramBot] Polling failed; retry delayed', {
        code: failure.code,
        status: failure.status,
        reason: failure.reason,
        retryDelayMs,
        failures: this.failures,
        suppressedFailures: this.suppressedFailures,
      });
      this.lastWarningAt = now;
      this.suppressedFailures = 0;
    } else {
      this.suppressedFailures++;
    }

    this.lastFailureKey = key;
  }

  succeeded(): void {
    if (this.failures === 0) return;

    this.logger.info('[TelegramBot] Polling recovered', {
      failures: this.failures,
      suppressedFailures: this.suppressedFailures,
      outageMs: Math.max(0, this.now() - this.outageStartedAt),
    });
    this.failures = 0;
    this.suppressedFailures = 0;
    this.lastFailureKey = '';
    this.setRetryDelay(TELEGRAM_POLL_INTERVAL_MS);
  }
}
