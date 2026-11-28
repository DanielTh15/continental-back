import { Injectable } from '@nestjs/common';
import { AuthenticationContext } from '@nestjs/authentication';
import { displayRole } from '../auth/principal';
import { auditEvents } from '../db/schema';
import type { Tx } from '../db/tx';

export interface AuditInput {
  /** Restaurante al que pertenece el evento; null = evento de plataforma. */
  tenantId: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
}

/** Auditoría con significado, escrita en la MISMA transacción que el cambio (o se registran los dos o ninguno). */
@Injectable()
export class AuditService {
  constructor(private readonly auth: AuthenticationContext) {}

  async record(tx: Tx, e: AuditInput): Promise<void> {
    const actor = this.auth.user;
    await tx.insert(auditEvents).values({
      tenantId: e.tenantId,
      actorId: actor?.id ?? null,
      actorRole: actor ? displayRole(actor) : null,
      action: e.action,
      entity: e.entity,
      entityId: e.entityId ?? null,
      before: (e.before ?? null) as object | null,
      after: (e.after ?? null) as object | null,
      reason: e.reason ?? null,
    });
  }
}
