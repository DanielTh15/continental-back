import { Injectable, Optional } from '@nestjs/common';
import {
  AuthenticationStorage,
  type RefreshTokenRecord,
  type RefreshTokenStore,
} from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Database } from '../../core/db/database';
import { refreshTokens, revokedRefreshFamilies } from '../../core/db/schema';

/**
 * Refresh tokens en PostgreSQL (esquema pos_auth). Cumple el contrato de @nestjs/authentication
 * (probado con authenticationStoreContract): marcar como usado es UNA escritura condicional, y la
 * revocación de una familia cubre también los tokens que se guarden después.
 */
@Injectable()
export class DrizzleRefreshTokenStore implements RefreshTokenStore {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    @Optional() storage?: AuthenticationStorage,
  ) {
    storage?.registerSource({ refreshTokens: this });
  }

  async getRefreshToken(id: string): Promise<RefreshTokenRecord | undefined> {
    const [r] = await this.db
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.id, id));
    if (!r) return undefined;
    return {
      id: r.id,
      familyId: r.familyId,
      userId: r.userId,
      createdAt: r.createdAt,
      expiresAt: r.expiresAt,
      familyExpiresAt: r.familyExpiresAt,
      ...(r.usedAt ? { usedAt: r.usedAt } : {}),
      ...(r.claims ? { claims: r.claims as Record<string, unknown> } : {}),
    };
  }

  async saveRefreshToken(record: RefreshTokenRecord): Promise<void> {
    await this.db.insert(refreshTokens).values({
      id: record.id,
      familyId: record.familyId,
      userId: record.userId,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      familyExpiresAt: record.familyExpiresAt,
      usedAt: record.usedAt ?? null,
      claims: record.claims ?? null,
    });
  }

  async markRefreshTokenUsed(id: string, at: Date): Promise<boolean> {
    const rows = await this.db
      .update(refreshTokens)
      .set({ usedAt: at })
      .where(and(eq(refreshTokens.id, id), isNull(refreshTokens.usedAt)))
      .returning({ id: refreshTokens.id });
    return rows.length === 1;
  }

  async revokeRefreshTokenFamily(familyId: string): Promise<void> {
    await this.db
      .insert(revokedRefreshFamilies)
      .values({ familyId })
      .onConflictDoNothing();
  }

  async isRefreshTokenFamilyRevoked(familyId: string): Promise<boolean> {
    const rows = await this.db
      .select({ familyId: revokedRefreshFamilies.familyId })
      .from(revokedRefreshFamilies)
      .where(eq(revokedRefreshFamilies.familyId, familyId));
    return rows.length > 0;
  }

  async revokeUserRefreshTokens(userId: string): Promise<void> {
    await this.db.execute(sql`
      insert into pos_auth.revoked_refresh_families (family_id)
      select distinct family_id from pos_auth.refresh_tokens where user_id = ${userId}
      on conflict do nothing`);
  }
}
