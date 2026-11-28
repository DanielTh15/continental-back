import { Injectable, Logger } from '@nestjs/common';
import {
  AuthenticationError,
  PasswordHasher,
  type TokenPair,
  TokenService,
} from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import { eq, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import {
  type DisplayRole,
  displayRole,
  effectiveTenantId,
  type Principal,
} from '../../core/auth/principal';
import type { Database } from '../../core/db/database';
import { users } from '../../core/db/schema';
import { asUser, inPlatform, inTenant, type Tx } from '../../core/db/tx';
import { BusinessError } from '../../core/errors/business-error';
import {
  DEFAULT_THEME,
  readTheme,
  type ThemeView,
} from '../tenants/theme.repository';
import { LoginAttempts } from './login-attempts.service';
import { PrincipalRepository } from './principal.repository';

export interface SessionView {
  user: {
    id: string;
    username: string;
    fullName: string;
    role: DisplayRole;
    mustChangePassword: boolean;
  };
  tenant: { id: string; name: string; active: boolean } | null;
  support: { tenantId: string; tenantName: string; expiresAt: string } | null;
  theme: ThemeView;
}

export interface SignedIn {
  tokens: TokenPair;
  session: SessionView;
}

const INVALID = () =>
  new BusinessError(
    'CREDENCIALES_INVALIDAS',
    'Usuario o clave incorrectos.',
    401,
  );

@Injectable()
export class AuthService {
  private readonly logger = new Logger('Auth');

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly principals: PrincipalRepository,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly attempts: LoginAttempts,
    private readonly audit: AuditService,
  ) {}

  /**
   * Usuario inexistente, clave mala, persona desactivada o sin membresía: misma respuesta y mismo
   * tiempo (verify() compara contra un hash falso si no hay usuario).
   */
  async login(username: string, password: string): Promise<SignedIn> {
    const lockedMs = this.attempts.lockedFor(username);
    if (lockedMs > 0) {
      throw new BusinessError(
        'DEMASIADOS_INTENTOS',
        `Demasiados intentos fallidos. Espera ${Math.ceil(lockedMs / 60_000)} minutos o pide al administrador que te cambie la clave.`,
        429,
      );
    }
    const found = await this.principals.findLogin(username);
    const valid = await this.hasher.verify(password, found?.passwordHash);
    const principal =
      valid && found?.isActive
        ? await this.principals.load(found.userId)
        : null;
    if (!found || !principal) {
      this.attempts.recordFailure(username);
      throw INVALID();
    }
    this.attempts.recordSuccess(username);
    if (!principal.isPlatformAdmin && !principal.tenantActive) {
      throw new BusinessError(
        'RESTAURANTE_DESACTIVADO',
        'Este restaurante está desactivado. Habla con el administrador de la plataforma.',
        403,
      );
    }

    const rehash = this.hasher.needsRehash(found.passwordHash)
      ? await this.hasher.hash(password)
      : null;
    await asUser(this.db, principal.id, (tx) =>
      tx
        .update(users)
        .set({
          lastLoginAt: new Date(),
          ...(rehash ? { passwordHash: rehash } : {}),
        })
        .where(eq(users.id, principal.id)),
    );
    const tokens = await this.tokens.issue(principal.id, {
      claims: { ver: principal.tokenVersion },
      method: 'password',
    });
    return { tokens, session: await this.session(principal) };
  }

  /** Cambia el refresh token por un par nuevo (rotación); un token ya usado revoca la familia. */
  async refresh(refreshToken: string): Promise<SignedIn> {
    let principal: Principal | null = null;
    const tokens = await this.tokens.refresh(refreshToken, {
      claims: async (current, userId) => {
        principal = await this.principals.load(userId);
        if (!principal)
          throw new AuthenticationError('La sesión ya no es válida');
        return { ...current, ver: principal.tokenVersion };
      },
    });
    if (!principal) throw new AuthenticationError('La sesión ya no es válida');
    return { tokens, session: await this.session(principal) };
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    if (refreshToken) await this.tokens.revoke(refreshToken);
  }

  async session(p: Principal): Promise<SessionView> {
    const tenantId = effectiveTenantId(p);
    const theme = tenantId
      ? await inTenant(this.db, { tenantId, userId: p.id }, (tx) =>
          readTheme(tx, tenantId),
        )
      : DEFAULT_THEME;
    return {
      user: {
        id: p.id,
        username: p.username,
        fullName: p.fullName,
        role: displayRole(p),
        mustChangePassword: p.mustChangePassword,
      },
      tenant: p.tenantId
        ? { id: p.tenantId, name: p.tenantName ?? '', active: p.tenantActive }
        : null,
      support: p.support
        ? {
            tenantId: p.support.tenantId,
            tenantName: p.support.tenantName,
            expiresAt: p.support.expiresAt.toISOString(),
          }
        : null,
      theme,
    };
  }

  /** La persona cambia su propia clave: las demás sesiones se cierran y esta recibe tokens nuevos. */
  async changePassword(
    p: Principal,
    currentPassword: string,
    newPassword: string,
  ): Promise<SignedIn> {
    const found = await this.principals.findLogin(p.username);
    if (
      !found ||
      !(await this.hasher.verify(currentPassword, found.passwordHash))
    ) {
      throw new BusinessError(
        'CLAVE_ACTUAL_INCORRECTA',
        'La clave actual no es correcta.',
        422,
      );
    }
    if (newPassword === currentPassword) {
      throw new BusinessError(
        'CLAVE_REPETIDA',
        'La clave nueva debe ser distinta de la actual.',
        422,
      );
    }
    if (newPassword.toLowerCase().includes(p.username.toLowerCase())) {
      throw new BusinessError(
        'CLAVE_DEBIL',
        'La clave no puede contener tu usuario.',
        422,
      );
    }
    const passwordHash = await this.hasher.hash(newPassword);
    const write = async (tx: Tx, tenantId: string | null) => {
      await tx
        .update(users)
        .set({
          passwordHash,
          mustChangePassword: false,
          tokenVersion: sql`${users.tokenVersion} + 1`,
        })
        .where(eq(users.id, p.id));
      await this.audit.record(tx, {
        tenantId,
        action: 'CLAVE_CAMBIADA',
        entity: 'users',
        entityId: p.id,
      });
    };
    const tenantId = p.tenantId;
    if (tenantId)
      await inTenant(this.db, { tenantId, userId: p.id }, (tx) =>
        write(tx, tenantId),
      );
    else await inPlatform(this.db, p.id, (tx) => write(tx, null));

    await this.tokens.revokeAll(p.id);
    const fresh = await this.principals.load(p.id);
    if (!fresh) throw new AuthenticationError('La sesión ya no es válida');
    this.logger.log('Clave cambiada', { userId: p.id });
    const tokens = await this.tokens.issue(fresh.id, {
      claims: { ver: fresh.tokenVersion },
      method: 'password',
    });
    return { tokens, session: await this.session(fresh) };
  }
}
