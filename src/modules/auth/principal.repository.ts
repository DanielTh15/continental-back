import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { sql } from 'drizzle-orm';
import type { Principal } from '../../core/auth/principal';
import type { Database } from '../../core/db/database';
import type { Role } from '../../core/db/schema';
import {
  cleanOverrides,
  effectivePermissions,
} from '../../core/auth/permissions';

interface PrincipalRow extends Record<string, unknown> {
  user_id: string;
  username: string;
  full_name: string;
  is_active: boolean;
  is_platform_admin: boolean;
  token_version: number;
  must_change_password: boolean;
  tenant_id: string | null;
  branch_id: string | null;
  role: Role | null;
  permissions: unknown;
  tenant_name: string | null;
  tenant_active: boolean | null;
  support_tenant_id: string | null;
  support_tenant_name: string | null;
  support_tenant_active: boolean | null;
  support_expires_at: Date | null;
}

interface LoginRow extends Record<string, unknown> {
  user_id: string;
  password_hash: string;
  is_active: boolean;
}

/**
 * Lecturas de identidad que ocurren ANTES de tener contexto (login y cada petición). Van por las dos
 * funciones del dueño (pos.auth_login_lookup, pos.auth_principal), que devuelven solo lo necesario.
 */
@Injectable()
export class PrincipalRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  async findLogin(username: string): Promise<{
    userId: string;
    passwordHash: string;
    isActive: boolean;
  } | null> {
    const { rows } = await this.db.execute<LoginRow>(
      sql`select * from pos.auth_login_lookup(${username})`,
    );
    const r = rows[0];
    return r
      ? {
          userId: r.user_id,
          passwordHash: r.password_hash,
          isActive: r.is_active,
        }
      : null;
  }

  /** La persona con su membresía activa y su soporte vigente; null si no existe o no puede entrar. */
  async load(userId: string): Promise<Principal | null> {
    if (!/^[0-9a-f-]{36}$/i.test(userId)) return null;
    const { rows } = await this.db.execute<PrincipalRow>(
      sql`select * from pos.auth_principal(${userId}::uuid)`,
    );
    const r = rows[0];
    if (!r || !r.is_active) return null;
    // Sin ser super administrador, solo entra quien tiene una membresía activa.
    if (!r.is_platform_admin && !r.tenant_id) return null;
    return {
      id: r.user_id,
      username: r.username,
      fullName: r.full_name,
      isPlatformAdmin: r.is_platform_admin,
      tokenVersion: r.token_version,
      mustChangePassword: r.must_change_password,
      role: r.role,
      permissions: effectivePermissions(
        r.is_platform_admin ? 'ADMIN' : r.role,
        r.is_platform_admin ? {} : cleanOverrides(r.permissions),
      ),
      tenantId: r.tenant_id,
      branchId: r.branch_id,
      tenantName: r.tenant_name,
      tenantActive: r.tenant_active ?? false,
      support:
        r.support_tenant_id && r.support_expires_at
          ? {
              tenantId: r.support_tenant_id,
              tenantName: r.support_tenant_name ?? '',
              tenantActive: r.support_tenant_active ?? false,
              expiresAt: new Date(r.support_expires_at),
            }
          : null,
    };
  }
}
