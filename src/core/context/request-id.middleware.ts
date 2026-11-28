import { randomUUID } from 'node:crypto';
import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

const VALID = /^[A-Za-z0-9._-]{8,64}$/;

/** Cada petición lleva un id (el del cliente si es válido) que vuelve en `X-Request-Id` y en los errores. */
@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(
    req: Request & { requestId?: string },
    res: Response,
    next: NextFunction,
  ) {
    const incoming = req.header('x-request-id');
    req.requestId = incoming && VALID.test(incoming) ? incoming : randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    next();
  }
}
