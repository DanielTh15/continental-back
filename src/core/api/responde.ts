import {
  applyDecorators,
  type CallHandler,
  type ExecutionContext,
  Injectable,
  Logger,
  type NestInterceptor,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiResponse } from '@nestjs/swagger';
import { map, type Observable } from 'rxjs';
import type { z } from 'zod';

export const RESPONSE_SCHEMA = 'pos:response-schema';

/** Una respuesta que no coincide con su contrato: es un fallo nuestro (500) que dice qué falló. */
export class ContractError extends Error {
  readonly code = 'RESPUESTA_FUERA_DE_CONTRATO';
}

/**
 * Declara lo que devuelve una ruta: queda en el OpenAPI (y de ahí en los tipos de la web) y, fuera
 * de producción, cada respuesta se valida contra él (ResponseContractInterceptor).
 *
 *   @Responde(menuAdminSchema)                     200
 *   @Responde(createdTenantSchema, { status: 201 })
 *   @Responde(null, { status: 204 })               sin cuerpo
 */
export function Responde(
  schema: z.ZodType | null,
  options: { status?: number; description?: string } = {},
) {
  const status = options.status ?? 200;
  const description =
    options.description ?? (schema ? 'Correcto' : 'Sin contenido');
  return applyDecorators(
    SetMetadata(RESPONSE_SCHEMA, schema ?? 'empty'),
    schema
      ? ApiResponse({ status, description, standardSchema: schema })
      : ApiResponse({ status, description }),
  );
}

/** Una ruta que devuelve un archivo (no JSON): se documenta su tipo y no se valida. */
export function RespondeArchivo(
  contentType: string,
  description = 'El archivo',
) {
  return applyDecorators(
    SetMetadata(RESPONSE_SCHEMA, 'empty'),
    ApiResponse({
      status: 200,
      description,
      content: {
        [contentType]: { schema: { type: 'string', format: 'binary' } },
      },
    }),
  );
}

/**
 * Valida cada respuesta contra el esquema que declaró su ruta (fuera de producción). Una ruta sin
 * @Responde, o una respuesta que no coincide, es un error 500 que dice qué no coincide: así el
 * contrato (y los tipos de la web) nunca se quedan atrás. Las respuestas vacías (204, 304) no se
 * validan.
 */
@Injectable()
export class ResponseContractInterceptor implements NestInterceptor {
  private readonly logger = new Logger('Contrato');

  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const declared = this.reflector.get<z.ZodType | 'empty' | undefined>(
      RESPONSE_SCHEMA,
      context.getHandler(),
    );
    const route = `${context.getClass().name}.${context.getHandler().name}`;
    return next.handle().pipe(
      map((body: unknown) => {
        if (body === undefined || declared === 'empty') return body;
        if (!declared)
          throw this.broken(
            route,
            'la ruta no declara su respuesta (@Responde)',
          );
        const result = declared.safeParse(body);
        if (!result.success) {
          const issues = result.error.issues
            .slice(0, 5)
            .map((i) => `${i.path.join('.') || '(raíz)'}: ${i.message}`)
            .join('; ');
          throw this.broken(route, issues);
        }
        return body;
      }),
    );
  }

  private broken(route: string, detail: string) {
    this.logger.error(`${route}: ${detail}`);
    return new ContractError(
      `La respuesta de ${route} no coincide con su contrato: ${detail}`,
    );
  }
}
