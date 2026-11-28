import { ConsoleLogger, type ConsoleLoggerOptions } from '@nestjs/common';
import { redactValue } from './redact';

/**
 * Logger de la API: el de Nest (JSON en producción) con reglas de ocultamiento más amplias
 * (ver redact.ts). Nest pasa por `redact()` tanto los parámetros como el texto del mensaje.
 */
export class PosLogger extends ConsoleLogger {
  constructor(options: Omit<ConsoleLoggerOptions, 'redact'> = {}) {
    // `redact` debe estar definido para que Nest llame a redact(); la regla real es la de abajo.
    super({ ...options, redact: ['password'] });
  }

  protected override redact(value: unknown): unknown {
    return redactValue(value);
  }
}

export function createPosLogger(production: boolean): PosLogger {
  return new PosLogger({
    json: production,
    colors: !production,
    logLevels: production
      ? ['log', 'warn', 'error', 'fatal']
      : ['log', 'warn', 'error', 'fatal', 'debug'],
  });
}
