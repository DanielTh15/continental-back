import { Injectable } from '@nestjs/common';
import { AuthenticationContext, PasswordHasher } from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { temporaryPassword } from '../../core/auth/passwords';
import type { Database } from '../../core/db/database';
import {
  branches,
  memberships,
  supportSessions,
  tenants,
  tenantSettings,
  tenantThemes,
  users,
} from '../../core/db/schema';
import { inPlatform, pgErrorCode, type Tx } from '../../core/db/tx';
import { BusinessError } from '../../core/errors/business-error';
import { newId } from '../../core/ids';
import type {
  CreateTenant,
  EnterSupport,
  NewAdmin,
  SetTenantActive,
} from './platform.schemas';
import {
  createdAdminSchema,
  tenantSummarySchema,
} from '../../core/api/contract';
import type { z } from 'zod';
import type { SetPermissions } from '../users/staff.schemas';
import { permissionView, type StaffMember } from '../users/staff.service';
import { cleanOverrides, overridesFor } from '../../core/auth/permissions';

export const SUPPORT_MINUTES = 60;

/** Contrato: src/core/api/contract.ts. */
export type TenantSummary = z.infer<typeof tenantSummarySchema>;

/** Contrato: src/core/api/contract.ts. */
export type CreatedAdmin = z.infer<typeof createdAdminSchema>;

/** Todo lo de aquí corre en contexto de plataforma y SOLO detrás de @Can(AccessPolicy, 'platform'). */
@Injectable()
export class PlatformService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly auth: AuthenticationContext,
    private readonly hasher: PasswordHasher,
    private readonly audit: AuditService,
  ) {}

  private actorId() {
    return this.auth.requireUser().id;
  }

  async listTenants(): Promise<TenantSummary[]> {
    return inPlatform(this.db, this.actorId(), async (tx) => {
      const rows = await tx.select().from(tenants).orderBy(tenants.name);
      const staff = await tx
        .select({
          tenantId: memberships.tenantId,
          role: memberships.role,
          isActive: memberships.isActive,
          id: users.id,
          username: users.username,
          fullName: users.fullName,
          mustChangePassword: users.mustChangePassword,
        })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId));
      return rows.map((t) => {
        const mine = staff.filter((s) => s.tenantId === t.id && s.isActive);
        return {
          id: t.id,
          name: t.name,
          legalName: t.legalName,
          nit: t.nit,
          isActive: t.isActive,
          createdAt: t.createdAt.toISOString(),
          activeUsers: mine.length,
          admins: mine
            .filter((s) => s.role === 'ADMIN')
            .map((s) => ({
              id: s.id,
              username: s.username,
              fullName: s.fullName,
              mustChangePassword: s.mustChangePassword,
            })),
        };
      });
    });
  }

  /** Restaurante nuevo con su sede, configuración, tema y su primer administrador. */
  async createTenant(
    input: CreateTenant,
  ): Promise<{ tenantId: string; admin: CreatedAdmin }> {
    const tenantId = newId();
    const branchId = newId();
    const password = temporaryPassword();
    const passwordHash = await this.hasher.hash(password);
    const admin = await inPlatform(this.db, this.actorId(), async (tx) => {
      await tx.insert(tenants).values({
        id: tenantId,
        name: input.name,
        legalName: input.legalName ?? null,
        nit: input.nit ?? null,
      });
      await tx.insert(branches).values({
        id: branchId,
        tenantId,
        code: 'PRINCIPAL',
        name: 'Sede principal',
      });
      await tx.insert(tenantSettings).values({ tenantId });
      await tx.insert(tenantThemes).values({ tenantId });
      await this.audit.record(tx, {
        tenantId,
        action: 'RESTAURANTE_CREADO',
        entity: 'tenants',
        entityId: tenantId,
        after: {
          name: input.name,
          legalName: input.legalName ?? null,
          nit: input.nit ?? null,
        },
      });
      return this.insertAdmin(
        tx,
        tenantId,
        branchId,
        input.admin,
        passwordHash,
      );
    });
    return { tenantId, admin: { ...admin, temporaryPassword: password } };
  }

  async addAdmin(tenantId: string, input: NewAdmin): Promise<CreatedAdmin> {
    const password = temporaryPassword();
    const passwordHash = await this.hasher.hash(password);
    const created = await inPlatform(this.db, this.actorId(), async (tx) => {
      const [branch] = await tx
        .select({ id: branches.id })
        .from(branches)
        .where(
          and(eq(branches.tenantId, tenantId), eq(branches.isActive, true)),
        )
        .orderBy(branches.createdAt)
        .limit(1);
      if (!branch)
        throw new BusinessError(
          'NO_ENCONTRADO',
          'No encontramos ese restaurante.',
          404,
        );
      return this.insertAdmin(tx, tenantId, branch.id, input, passwordHash);
    });
    return { ...created, temporaryPassword: password };
  }

  private async insertAdmin(
    tx: Tx,
    tenantId: string,
    branchId: string,
    input: NewAdmin,
    passwordHash: string,
  ) {
    const userId = newId();
    try {
      await tx.insert(users).values({
        id: userId,
        username: input.username,
        fullName: input.fullName,
        passwordHash,
        mustChangePassword: true,
      });
    } catch (error) {
      if (pgErrorCode(error) === '23505')
        throw new BusinessError(
          'USUARIO_YA_EXISTE',
          `El usuario "${input.username}" ya existe. Elige otro.`,
          409,
        );
      throw error;
    }
    await tx
      .insert(memberships)
      .values({ userId, tenantId, branchId, role: 'ADMIN' });
    await this.audit.record(tx, {
      tenantId,
      action: 'ADMINISTRADOR_CREADO',
      entity: 'users',
      entityId: userId,
      after: {
        username: input.username,
        fullName: input.fullName,
        role: 'ADMIN',
      },
    });
    return { userId, username: input.username };
  }

  private members(tx: Tx, tenantId: string) {
    return tx
      .select({
        id: users.id,
        username: users.username,
        fullName: users.fullName,
        role: memberships.role,
        isActive: memberships.isActive,
        permissions: memberships.permissions,
        mustChangePassword: users.mustChangePassword,
        lastLoginAt: users.lastLoginAt,
        createdAt: users.createdAt,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.tenantId, tenantId))
      .$dynamic();
  }

  private memberView(
    r: Awaited<ReturnType<PlatformService['members']>>[number],
  ): StaffMember {
    return {
      id: r.id,
      username: r.username,
      fullName: r.fullName,
      role: r.role,
      isActive: r.isActive,
      mustChangePassword: r.mustChangePassword,
      lastLoginAt: r.lastLoginAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      ...permissionView(r.role, r.permissions),
    };
  }

  /** Todas las personas de un restaurante (administradores incluidos), con sus permisos. */
  async listMembers(tenantId: string): Promise<StaffMember[]> {
    return inPlatform(this.db, this.actorId(), async (tx) => {
      const rows = await this.members(tx, tenantId).orderBy(
        asc(users.fullName),
      );
      return rows.map((r) => this.memberView(r));
    });
  }

  /** El super administrador enciende o apaga permisos a cualquiera del restaurante, también a los administradores. */
  async setMemberPermissions(
    tenantId: string,
    userId: string,
    input: SetPermissions,
  ): Promise<StaffMember> {
    return inPlatform(this.db, this.actorId(), async (tx) => {
      const [before] = await this.members(tx, tenantId)
        .where(and(eq(memberships.tenantId, tenantId), eq(users.id, userId)))
        .for('update');
      if (!before)
        throw new BusinessError(
          'NO_ENCONTRADO',
          'No encontramos a esa persona en ese restaurante.',
          404,
        );
      const next = input.reset
        ? {}
        : overridesFor(
            before.role,
            input.permissions,
            cleanOverrides(before.permissions),
          );
      await tx
        .update(memberships)
        .set({ permissions: next })
        .where(
          and(
            eq(memberships.userId, userId),
            eq(memberships.tenantId, tenantId),
          ),
        );
      await this.audit.record(tx, {
        tenantId,
        action: 'PERMISOS_CAMBIADOS',
        entity: 'users',
        entityId: userId,
        before: { permissions: cleanOverrides(before.permissions) },
        after: { permissions: next },
      });
      const [after] = await this.members(tx, tenantId).where(
        and(eq(memberships.tenantId, tenantId), eq(users.id, userId)),
      );
      return this.memberView(after!);
    });
  }

  /** Desactivar no borra nada: su personal queda fuera al instante (se revisa en cada petición). */
  async setTenantActive(
    tenantId: string,
    input: SetTenantActive,
  ): Promise<void> {
    await inPlatform(this.db, this.actorId(), async (tx) => {
      const [before] = await tx
        .select({ isActive: tenants.isActive })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .for('update');
      if (!before)
        throw new BusinessError(
          'NO_ENCONTRADO',
          'No encontramos ese restaurante.',
          404,
        );
      if (before.isActive === input.isActive) return;
      await tx
        .update(tenants)
        .set({ isActive: input.isActive })
        .where(eq(tenants.id, tenantId));
      await this.audit.record(tx, {
        tenantId,
        action: input.isActive
          ? 'RESTAURANTE_ACTIVADO'
          : 'RESTAURANTE_DESACTIVADO',
        entity: 'tenants',
        entityId: tenantId,
        before,
        after: { isActive: input.isActive },
        reason: input.reason,
      });
    });
  }

  /** Modo soporte: 60 minutos, solo lectura, con motivo y en la auditoría del restaurante. */
  async enterSupport(
    input: EnterSupport,
  ): Promise<{ tenantId: string; tenantName: string; expiresAt: string }> {
    const userId = this.actorId();
    return inPlatform(this.db, userId, async (tx) => {
      const [tenant] = await tx
        .select({
          id: tenants.id,
          name: tenants.name,
          isActive: tenants.isActive,
        })
        .from(tenants)
        .where(eq(tenants.id, input.tenantId));
      if (!tenant)
        throw new BusinessError(
          'NO_ENCONTRADO',
          'No encontramos ese restaurante.',
          404,
        );
      if (!tenant.isActive)
        throw new BusinessError(
          'RESTAURANTE_DESACTIVADO',
          'Ese restaurante está desactivado: actívalo antes de revisarlo.',
          409,
        );
      const now = new Date();
      await tx
        .update(supportSessions)
        .set({ endedAt: now })
        .where(
          and(
            eq(supportSessions.userId, userId),
            isNull(supportSessions.endedAt),
          ),
        );
      const expiresAt = new Date(now.getTime() + SUPPORT_MINUTES * 60_000);
      await tx.insert(supportSessions).values({
        userId,
        tenantId: tenant.id,
        reason: input.reason,
        startedAt: now,
        expiresAt,
      });
      await this.audit.record(tx, {
        tenantId: tenant.id,
        action: 'SOPORTE_ENTRO',
        entity: 'support_sessions',
        entityId: tenant.id,
        after: { expiresAt: expiresAt.toISOString(), minutes: SUPPORT_MINUTES },
        reason: input.reason,
      });
      return {
        tenantId: tenant.id,
        tenantName: tenant.name,
        expiresAt: expiresAt.toISOString(),
      };
    });
  }

  async leaveSupport(): Promise<void> {
    const userId = this.actorId();
    await inPlatform(this.db, userId, async (tx) => {
      const open = await tx
        .update(supportSessions)
        .set({ endedAt: new Date() })
        .where(
          and(
            eq(supportSessions.userId, userId),
            isNull(supportSessions.endedAt),
            gt(supportSessions.expiresAt, sql`now()`),
          ),
        )
        .returning({ tenantId: supportSessions.tenantId });
      for (const s of open) {
        await this.audit.record(tx, {
          tenantId: s.tenantId,
          action: 'SOPORTE_SALIO',
          entity: 'support_sessions',
          entityId: s.tenantId,
        });
      }
    });
  }
}
