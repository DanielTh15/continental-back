import { HttpException, HttpStatus } from '@nestjs/common';
import { AuthenticationError } from '@nestjs/authentication';
import { AuthorizationError } from '@nestjs/authorization';
import { pgErrorCode } from '../db/tx';
import { ContractError } from '../api/responde';
import { BusinessError, type ErrorBody } from './business-error';

export interface MappedError {
  status: number;
  body: ErrorBody;
  /** true cuando es un fallo nuestro (500): se registra con su traza. */
  unexpected: boolean;
}

const HTTP_CODES: Record<number, { code: string; message: string }> = {
  400: {
    code: 'SOLICITUD_INVALIDA',
    message: 'La solicitud tiene datos inválidos.',
  },
  401: {
    code: 'NO_AUTENTICADO',
    message: 'Tu sesión no es válida. Inicia sesión de nuevo.',
  },
  403: {
    code: 'SIN_PERMISO',
    message: 'Tu rol no puede hacer esta operación.',
  },
  404: { code: 'NO_ENCONTRADO', message: 'No encontramos lo que buscas.' },
  405: {
    code: 'METODO_NO_PERMITIDO',
    message: 'Esta operación no está permitida aquí.',
  },
  409: {
    code: 'CONFLICTO',
    message:
      'La operación choca con el estado actual. Recarga e intenta de nuevo.',
  },
  413: {
    code: 'DEMASIADO_GRANDE',
    message: 'La solicitud es demasiado grande.',
  },
  422: { code: 'NO_PROCESABLE', message: 'No se pudo procesar la solicitud.' },
  429: {
    code: 'DEMASIADOS_INTENTOS',
    message: 'Demasiados intentos. Espera un momento.',
  },
};

/** Errores de Postgres que vienen de una regla de la base: se explican sin mostrar detalles internos. */
const PG_CODES: Record<
  string,
  { status: number; code: string; message: string }
> = {
  '23505': {
    status: 409,
    code: 'YA_EXISTE',
    message: 'Ya existe un registro con esos datos.',
  },
  '23503': {
    status: 422,
    code: 'REFERENCIA_INVALIDA',
    message: 'Uno de los datos hace referencia a algo que no existe.',
  },
  '23514': {
    status: 422,
    code: 'DATO_FUERA_DE_REGLA',
    message: 'Uno de los datos no cumple las reglas.',
  },
  '23502': {
    status: 422,
    code: 'DATO_FALTANTE',
    message: 'Falta un dato obligatorio.',
  },
  '22P02': {
    status: 400,
    code: 'SOLICITUD_INVALIDA',
    message: 'Uno de los datos tiene un formato inválido.',
  },
  '40001': {
    status: 409,
    code: 'REINTENTAR',
    message: 'Otra persona hizo un cambio al mismo tiempo. Intenta de nuevo.',
  },
  '40P01': {
    status: 409,
    code: 'REINTENTAR',
    message: 'Otra persona hizo un cambio al mismo tiempo. Intenta de nuevo.',
  },
  '42501': {
    status: 403,
    code: 'SIN_PERMISO',
    message: 'Tu rol no puede hacer esta operación.',
  },
};

const INTERNAL: MappedError['body'] = {
  code: 'ERROR_INTERNO',
  message:
    'Algo salió mal de nuestro lado. Intenta de nuevo; si sigue pasando, avisa al administrador.',
};

export function mapError(error: unknown): MappedError {
  // Solo fuera de producción (el interceptor no corre allá): dice qué no coincide con el contrato.
  if (error instanceof ContractError) {
    return {
      status: 500,
      body: { code: error.code, message: error.message },
      unexpected: true,
    };
  }
  if (error instanceof BusinessError) {
    return {
      status: error.status,
      body: {
        code: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      },
      unexpected: false,
    };
  }

  // Errores de los paquetes de sesión y permisos que no son HttpException: nunca un 500.
  if (error instanceof AuthenticationError) {
    return { status: 401, body: { ...HTTP_CODES[401]! }, unexpected: false };
  }
  if (error instanceof AuthorizationError) {
    const status = error.status === 401 ? 401 : 403;
    return { status, body: { ...HTTP_CODES[status]! }, unexpected: false };
  }

  if (error instanceof HttpException) {
    const status = error.getStatus();
    const known = HTTP_CODES[status];
    const response = error.getResponse();
    // Los mensajes de validación (400) se conservan como detalle; el resto usa el texto en español.
    const details =
      status === HttpStatus.BAD_REQUEST &&
      typeof response === 'object' &&
      response &&
      'message' in response
        ? (response as { message: unknown }).message
        : undefined;
    return {
      status,
      body: {
        code: known?.code ?? (status >= 500 ? INTERNAL.code : 'ERROR'),
        message:
          known?.message ?? (status >= 500 ? INTERNAL.message : error.message),
        ...(details !== undefined ? { details } : {}),
      },
      unexpected: status >= 500,
    };
  }

  const pg = pgErrorCode(error);
  const known = pg ? PG_CODES[pg] : undefined;
  if (known) {
    return {
      status: known.status,
      body: { code: known.code, message: known.message },
      unexpected: false,
    };
  }

  return { status: 500, body: { ...INTERNAL }, unexpected: true };
}
