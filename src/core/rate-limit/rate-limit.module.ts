import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';

/**
 * Límite general de peticiones (por persona si hay sesión, si no por IP). Va después de la
 * autenticación para contar por persona. El login tiene su propio límite más estricto (@Throttle).
 * Los contadores viven en memoria: suficiente para una sola instancia de la API.
 */
@Module({
  imports: [
    ThrottlerModule.forRoot({
      throttlers: [{ ttl: 60_000, limit: 600 }],
      getTracker: (req: { user?: { id?: string } | null; ip?: string }) =>
        req.user?.id ? `user:${req.user.id}` : `ip:${req.ip ?? 'desconocida'}`,
    }),
  ],
  providers: [
    ThrottlerGuard,
    { provide: APP_GUARD, useExisting: ThrottlerGuard },
  ],
})
export class RateLimitModule {}
