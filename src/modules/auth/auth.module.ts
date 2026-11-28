import { Module } from '@nestjs/common';
import { AccessPolicy } from '../../core/auth/access.policy';
import { AuditModule } from '../../core/audit/audit.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAuth } from './jwt-auth.provider';
import { LoginAttempts } from './login-attempts.service';
import { PrincipalRepository } from './principal.repository';
import { DrizzleRefreshTokenStore } from './refresh-token.store';

/**
 * Proveedor de sesión (JWT), refresh tokens en la base, login y perfil. Se importa después de
 * AuthenticationModule.
 */
@Module({
  imports: [AuditModule],
  controllers: [AuthController],
  providers: [
    PrincipalRepository,
    DrizzleRefreshTokenStore,
    JwtAuth,
    LoginAttempts,
    AuthService,
    AccessPolicy,
  ],
  exports: [
    AuthService,
    AccessPolicy,
    PrincipalRepository,
    DrizzleRefreshTokenStore,
    LoginAttempts,
  ],
})
export class AuthModule {}
