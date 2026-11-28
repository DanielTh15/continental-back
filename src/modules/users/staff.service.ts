import { Injectable } from '@nestjs/common';
import {
  AuthenticationContext,
  PasswordHasher,
  TokenService,
} from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { temporaryPassword } from '../../core/auth/passwords';
import { tenantScopeOf } from '../../core/auth/principal';
import type { Database } from '../../core/db/database';
import { memberships, type Role, users } from '../../core/db/schema';
import { inTenant, pgErrorCode, type Tx } from '../../core/db/tx';
import { BusinessError } from '../../core/errors/business-error';
import { newId } from '../../core/ids';
import type { CreateStaff, UpdateStaff } from './staff.schemas';

export interface StaffMember {
  id: string;
  username: string;
  fullName: string;
  role: Role;
  isActive: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

/** Personal del restaurante del contexto. RLS hace que una persona de otro restaurante simplemente no exista. */
@Injectable()
export class StaffService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly auth: AuthenticationContext,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
  ) {}

  private scope() {
    return tenantScopeOf(this.auth.requireUser());
  }

  private select(tx: Tx) {
    return tx
      .select({
        id: users.id,
        username: users.username,
        fullName: users.fullName,
        role: memberships.role,
        isActive: memberships.isActive,
        mustChangePassword: users.mustChangePassword,
        lastLoginAt: users.lastLoginAt,
        createdAt: users.createdAt,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId));
  }

  private view(r: {
    id: string;
    username: string;
    fullName: string;
    role: Role;
    isActive: boolean;
    mustChangePassword: boolean;
    lastLoginAt: Date | null;
    createdAt: Date;
  }): StaffMember {
    return {
      ...r,
      lastLoginAt: r.lastLoginAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
    };
  }

  async list(): Promise<StaffMember[]> {
    const scope = this.scope();
    return inTenant(this.db, scope, async (tx) => {
      const rows = await this.select(tx)
        .where(eq(memberships.tenantId, scope.tenantId))
        .orderBy(asc(users.fullName));
      return rows.map((r) => this.view(r));
    });
  }

  async create(
    input: CreateStaff,
  ): Promise<{ member: StaffMember; temporaryPassword: string }> {
    const scope = this.scope();
    const principal = this.auth.requireUser();
    const password = temporaryPassword();
    const passwordHash = await this.hasher.hash(password);
    const member = await inTenant(this.db, scope, async (tx) => {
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
      await tx.insert(memberships).values({
        userId,
        tenantId: scope.tenantId,
        branchId: principal.branchId!,
        role: input.role,
      });
      await this.audit.record(tx, {
        tenantId: scope.tenantId,
        action: 'USUARIO_CREADO',
        entity: 'users',
        entityId: userId,
        after: {
          username: input.username,
          fullName: input.fullName,
          role: input.role,
        },
      });
      const [row] = await this.select(tx).where(eq(users.id, userId));
      return this.view(row!);
    });
    return { member, temporaryPassword: password };
  }

  /** Carga a la persona del restaurante para cambiarla; aplica las reglas comunes. */
  private async target(tx: Tx, tenantId: string, id: string) {
    const [row] = await this.select(tx)
      .where(and(eq(memberships.tenantId, tenantId), eq(users.id, id)))
      .for('update');
    if (!row)
      throw new BusinessError(
        'NO_ENCONTRADO',
        'No encontramos a esa persona en tu restaurante.',
        404,
      );
    if (row.id === this.auth.requireUser().id) {
      throw new BusinessError(
        'NO_A_SI_MISMO',
        'No puedes cambiar tu propio rol ni desactivarte. Pídeselo a otro administrador.',
        422,
      );
    }
    if (row.role === 'ADMIN') {
      throw new BusinessError(
        'SOLO_PLATAFORMA',
        'A los administradores los gestiona el administrador de la plataforma.',
        403,
      );
    }
    return row;
  }

  async update(id: string, input: UpdateStaff): Promise<StaffMember> {
    const scope = this.scope();
    const member = await inTenant(this.db, scope, async (tx) => {
      const before = await this.target(tx, scope.tenantId, id);
      const revoke =
        (input.role !== undefined && input.role !== before.role) ||
        (input.isActive !== undefined && input.isActive !== before.isActive);
      if (input.fullName !== undefined || revoke) {
        await tx
          .update(users)
          .set({
            ...(input.fullName !== undefined
              ? { fullName: input.fullName }
              : {}),
            ...(revoke ? { tokenVersion: sql`${users.tokenVersion} + 1` } : {}),
          })
          .where(eq(users.id, id));
      }
      if (input.role !== undefined || input.isActive !== undefined) {
        await tx
          .update(memberships)
          .set({
            ...(input.role !== undefined ? { role: input.role } : {}),
            ...(input.isActive !== undefined
              ? { isActive: input.isActive }
              : {}),
          })
          .where(
            and(
              eq(memberships.userId, id),
              eq(memberships.tenantId, scope.tenantId),
            ),
          );
      }
      const [after] = await this.select(tx).where(eq(users.id, id));
      const action =
        input.isActive === false && before.isActive
          ? 'USUARIO_DESACTIVADO'
          : input.isActive === true && !before.isActive
            ? 'USUARIO_REACTIVADO'
            : input.role !== undefined && input.role !== before.role
              ? 'ROL_CAMBIADO'
              : 'USUARIO_EDITADO';
      await this.audit.record(tx, {
        tenantId: scope.tenantId,
        action,
        entity: 'users',
        entityId: id,
        before: {
          fullName: before.fullName,
          role: before.role,
          isActive: before.isActive,
        },
        after: {
          fullName: after!.fullName,
          role: after!.role,
          isActive: after!.isActive,
        },
      });
      return { member: this.view(after!), revoke };
    });
    if (member.revoke) await this.tokens.revokeAll(id);
    return member.member;
  }

  /** Clave temporal nueva: la persona la cambia al entrar y sus sesiones abiertas se cierran. */
  async resetPassword(id: string): Promise<{ temporaryPassword: string }> {
    const scope = this.scope();
    const password = temporaryPassword();
    const passwordHash = await this.hasher.hash(password);
    await inTenant(this.db, scope, async (tx) => {
      await this.target(tx, scope.tenantId, id);
      await tx
        .update(users)
        .set({
          passwordHash,
          mustChangePassword: true,
          tokenVersion: sql`${users.tokenVersion} + 1`,
        })
        .where(eq(users.id, id));
      await this.audit.record(tx, {
        tenantId: scope.tenantId,
        action: 'CLAVE_RESTABLECIDA',
        entity: 'users',
        entityId: id,
      });
    });
    await this.tokens.revokeAll(id);
    return { temporaryPassword: password };
  }
}
