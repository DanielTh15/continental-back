import { Injectable } from '@nestjs/common';
import {
  AuthenticationRegistry,
  JwtBearerProvider,
  type JwtClaims,
} from '@nestjs/authentication';
import type { Principal } from '../../core/auth/principal';
import { PrincipalRepository } from './principal.repository';

/**
 * Bearer JWT de acceso (15 min). En cada petición carga a la persona de la base: si se desactivó,
 * cambió de clave (token_version) o perdió su membresía, el token deja de valer al instante.
 */
@Injectable()
export class JwtAuth extends JwtBearerProvider<Principal> {
  constructor(
    private readonly principals: PrincipalRepository,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerProvider(this, { order: 1 });
  }

  protected async validate(claims: JwtClaims): Promise<Principal | null> {
    if (!claims.sub) return null;
    const principal = await this.principals.load(claims.sub);
    if (!principal) return null;
    if (claims['ver'] !== principal.tokenVersion) return null;
    return principal;
  }
}
