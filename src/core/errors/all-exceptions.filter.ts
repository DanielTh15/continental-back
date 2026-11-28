import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { mapError } from './error-mapping';

/** Un solo formato de error para toda la API: { code, message, details?, requestId }. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<Request & { requestId?: string }>();
    const res = http.getResponse<Response>();
    const { status, body, unexpected } = mapError(exception);
    const requestId = req.requestId;

    if (unexpected) {
      this.logger.error('Error inesperado', {
        requestId,
        method: req.method,
        path: req.path,
        error:
          exception instanceof Error
            ? {
                name: exception.name,
                message: exception.message,
                stack: exception.stack,
              }
            : exception,
      });
    }
    if (res.headersSent) return;
    res.status(status).json({ ...body, requestId });
  }
}
