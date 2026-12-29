import { injectable } from 'inversify';
import * as winston from 'winston';
import 'winston-daily-rotate-file';
import { LoggerService } from './interfaces/LoggerService.js';

@injectable()
export class WinstonLoggerService implements LoggerService {
  private readonly logger: winston.Logger;

  constructor() {
    this.logger = this.createWinstonLogger();
  }

  private createWinstonLogger(): winston.Logger {
    const logFormat = winston.format.printf(({ level, message, timestamp, ...meta }) => {
      const metaString = typeof meta === 'string' ? meta : Object.keys(meta).length ? this.safeStringify(meta) : '';
      return `[${timestamp}] [${level}] [Bot]: ${message} ${metaString}`;
    });

    return winston.createLogger({
      level: 'info',
      format: winston.format.combine(
        winston.format.timestamp(),
        logFormat
      ),
      transports: [
        new winston.transports.Console({
          level: 'debug',
          format: winston.format.combine(
            winston.format.colorize(),
            winston.format.timestamp(),
            logFormat
          ),
        }),
        new winston.transports.DailyRotateFile({
          filename: 'logs/error-%DATE%.log',
          datePattern: 'YYYY-MM-DD',
          maxSize: '20m',
          maxFiles: '14d',
          level: 'error',
        }),
        new winston.transports.DailyRotateFile({
          filename: 'logs/combined-%DATE%.log',
          datePattern: 'YYYY-MM-DD',
          maxSize: '20m',
          maxFiles: '14d',
        }),
      ],
    });
  }

  public info(message: string, ...meta: unknown[]) {
    this.logger.info(message, this.normalizeMeta(meta));
  }

  public warn(message: string, ...meta: unknown[]) {
    this.logger.warn(message, this.normalizeMeta(meta));
  }

  public error(message: string, ...meta: unknown[]) {
    this.logger.error(message, this.normalizeMeta(meta));
  }

  public debug(message: string, ...meta: unknown[]) {
    this.logger.debug(message, this.normalizeMeta(meta));
  }

  private normalizeMeta(meta: unknown[]): Record<string, unknown> {
    if (meta.length === 0) {
      return {};
    }

    if (meta.length === 1 && meta[0] && typeof meta[0] === 'object' && !(meta[0] instanceof Error)) {
      return meta[0] as Record<string, unknown>;
    }

    return { details: meta.map((item) => item instanceof Error ? this.normalizeError(item) : item) };
  }

  private normalizeError(error: Error): Record<string, string | undefined> {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
    };
  }

  private safeStringify(value: unknown): string {
    const seen = new WeakSet<object>();
    return JSON.stringify(value, (_key, item) => {
      if (item && typeof item === 'object') {
        if (seen.has(item)) {
          return '[Circular]';
        }
        seen.add(item);
      }
      return item;
    });
  }
}
