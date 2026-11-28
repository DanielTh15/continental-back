/**
 * Error de una regla del negocio: código estable (el front decide con él) y mensaje en español
 * sencillo que dice qué pasó y qué hacer. Ej.: new BusinessError('CAJA_CERRADA',
 * 'La caja está cerrada. Pídele a la cajera que la abra.').
 */
export class BusinessError extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** 409 = choca con el estado actual; 422 = la petición es válida pero la regla la rechaza. */
    readonly status: 409 | 422 | 404 | 403 = 409,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'BusinessError';
  }
}

export interface ErrorBody {
  code: string;
  message: string;
  details?: unknown;
  requestId?: string;
}
