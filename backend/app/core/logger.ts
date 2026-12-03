export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export class StructuredLogger {
  private readonly silent: boolean;

  constructor(options: { silent?: boolean } = {}) {
    this.silent = options.silent ?? process.env.NODE_ENV === 'test';
  }

  log(level: LogLevel, event: string, meta: Record<string, unknown> = {}): void {
    if (this.silent && level !== 'error') {
      return;
    }
    const entry = {
      timestamp: new Date().toISOString(),
      level,
      event,
      ...meta
    };
    const line = JSON.stringify(entry);
    if (level === 'error') {
      console.error(line);
    } else {
      console.log(line);
    }
  }

  info(event: string, meta?: Record<string, unknown>): void {
    this.log('info', event, meta);
  }

  warn(event: string, meta?: Record<string, unknown>): void {
    this.log('warn', event, meta);
  }

  error(event: string, meta?: Record<string, unknown>): void {
    this.log('error', event, meta);
  }
}
