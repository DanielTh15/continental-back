import {
  type CallHandler,
  Controller,
  type ExecutionContext,
  Global,
  Injectable,
  type MessageEvent,
  Module,
  type NestInterceptor,
  SetMetadata,
  Sse,
} from '@nestjs/common';
import { APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import { AuthenticationContext } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { ApiOkResponse, ApiProduces } from '@nestjs/swagger';
import {
  filter,
  interval,
  map,
  merge,
  type Observable,
  Subject,
  tap,
} from 'rxjs';
import { AccessPolicy } from '../../core/auth/access.policy';
import { effectiveTenantId } from '../../core/auth/principal';

/**
 * Qué cambió. Las pantallas no reciben datos por aquí: solo el aviso, y piden lo suyo a la API
 * (así el permiso de cada lectura se revisa igual que siempre y la cocina nunca ve precios).
 *  - pedidos: pedidos abiertos, platos, mesas (mesero, caja y cocina).
 *  - qr: solicitudes desde la carta (mesero).
 *  - caja: turno, pagos y domicilios (caja y administración).
 *  - ajustes: configuración del restaurante (colores de la cocina, etc.).
 *  - reservas: reservas desde la carta (mesero, caja y administración).
 */
export type Topic = 'pedidos' | 'qr' | 'caja' | 'ajustes' | 'reservas';

interface Change {
  tenantId: string;
  topic: Topic;
}

/** Cada cuánto se manda un latido (los proxies cortan las conexiones calladas). */
export const HEARTBEAT_MS = 25_000;

/**
 * Avisos en tiempo real dentro del proceso. Con una sola instancia de la API basta; con varias,
 * se cambia el Subject por LISTEN/NOTIFY de Postgres sin tocar a quien publica ni a quien escucha.
 */
@Injectable()
export class Realtime {
  private readonly changes = new Subject<Change>();

  /** Llamar DESPUÉS de confirmar la transacción: quien escucha vuelve a leer y debe ver el cambio. */
  emit(tenantId: string, ...topics: Topic[]) {
    for (const topic of new Set(topics)) this.changes.next({ tenantId, topic });
  }

  stream(tenantId: string): Observable<Topic> {
    return this.changes.pipe(
      filter((c) => c.tenantId === tenantId),
      map((c) => c.topic),
    );
  }
}

/** GET /api/events: flujo de avisos (Server-Sent Events) del restaurante de quien inició sesión. */
@Controller('events')
@Can(AccessPolicy, 'tenantMember')
export class RealtimeController {
  constructor(
    private readonly rt: Realtime,
    private readonly auth: AuthenticationContext,
  ) {}

  @Sse()
  @ApiProduces('text/event-stream')
  @ApiOkResponse({
    content: {
      'text/event-stream': {
        schema: {
          type: 'string',
          example: 'event: pedidos\ndata: pedidos\n\n',
        },
      },
    },
    description:
      'Avisos «pedidos», «qr», «caja» o «ajustes» (sin datos) y un latido «ping» cada 25 s.',
  })
  events(): Observable<MessageEvent> {
    const tenantId = effectiveTenantId(this.auth.requireUser())!;
    return merge(
      this.rt.stream(tenantId).pipe(map((t) => ({ type: t, data: t }))),
      interval(HEARTBEAT_MS).pipe(map(() => ({ type: 'ping', data: '' }))),
    );
  }
}

const AVISA = 'pos:avisa';

/** La ruta, si responde bien, avisa a las pantallas del restaurante de quien la llamó. */
export const Avisa = (...topics: Topic[]) => SetMetadata(AVISA, topics);

@Injectable()
export class AvisaInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly rt: Realtime,
    private readonly auth: AuthenticationContext,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const topics = this.reflector.getAllAndOverride<Topic[] | undefined>(
      AVISA,
      [ctx.getHandler(), ctx.getClass()],
    );
    if (!topics?.length) return next.handle();
    return next.handle().pipe(
      tap(() => {
        const user = this.auth.user;
        const tenantId = user ? effectiveTenantId(user) : null;
        if (tenantId) this.rt.emit(tenantId, ...topics);
      }),
    );
  }
}

@Global()
@Module({
  controllers: [RealtimeController],
  providers: [
    Realtime,
    { provide: APP_INTERCEPTOR, useClass: AvisaInterceptor },
  ],
  exports: [Realtime],
})
export class RealtimeModule {}
