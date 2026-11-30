import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { CurrentUser, Public } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Throttle } from '@nestjs/throttler';
import type { CookieOptions, Request, Response } from 'express';
import {
  AllowInactiveTenant,
  AllowPendingPassword,
  AllowWriteInSupport,
} from '../../core/auth/access.decorators';
import type { Principal } from '../../core/auth/principal';
import {
  type ChangePasswordBody,
  changePasswordSchema,
  type LoginBody,
  loginSchema,
} from './auth.schemas';
import { AuthService, type SessionView, type SignedIn } from './auth.service';
import { Responde } from '../../core/api/responde';
import {
  sessionResponseSchema,
  sessionViewSchema,
} from '../../core/api/contract';
import type { z } from 'zod';

/** El refresh token viaja solo en esta cookie httpOnly: el JavaScript de la página nunca lo ve. */
export const REFRESH_COOKIE = 'pos_rt';
const REFRESH_PATH = '/api/auth';
const REFRESH_MAX_AGE_MS = 14 * 3_600_000;

/** Intentos de login por IP cada 15 minutos (además del límite por usuario). */
const loginIpLimit = () => Number(process.env.LOGIN_IP_LIMIT ?? 30);

function cookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    path: REFRESH_PATH,
    maxAge: REFRESH_MAX_AGE_MS,
  };
}

/** Contrato: src/core/api/contract.ts. */
export type SessionResponse = z.infer<typeof sessionResponseSchema>;

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  private respond(res: Response, signedIn: SignedIn): SessionResponse {
    res.cookie(REFRESH_COOKIE, signedIn.tokens.refreshToken, cookieOptions());
    return {
      accessToken: signedIn.tokens.accessToken,
      expiresIn: signedIn.tokens.expiresIn,
      session: signedIn.session,
    };
  }

  /** Iniciar sesión con usuario y clave. Límite por IP (aquí) y por usuario (LoginAttempts). */
  @Public()
  @Post('login')
  @Responde(sessionResponseSchema)
  @HttpCode(200)
  @Throttle({ default: { limit: loginIpLimit, ttl: 15 * 60_000 } })
  async login(
    @Body({ schema: loginSchema }) body: LoginBody,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.respond(
      res,
      await this.auth.login(body.username, body.password),
    );
  }

  /**
   * Renovar la sesión con la cookie (cada uso entrega una cookie nueva).
   * Sin cookie no hay sesión que renovar: 204 sin cuerpo (no es un error; así una visita nueva no
   * deja errores en la consola del navegador). Una cookie inválida, vencida o reutilizada: 401.
   */
  @Public()
  @Post('refresh')
  @Responde(sessionResponseSchema)
  @HttpCode(200)
  @Throttle({ default: { limit: 120, ttl: 15 * 60_000 } })
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SessionResponse | undefined> {
    const token = (req.cookies as Record<string, string> | undefined)?.[
      REFRESH_COOKIE
    ];
    if (!token) {
      res.status(204);
      return undefined;
    }
    try {
      return this.respond(res, await this.auth.refresh(token));
    } catch (error) {
      res.clearCookie(REFRESH_COOKIE, { path: REFRESH_PATH });
      throw error;
    }
  }

  @Public()
  @Post('logout')
  @Responde(null, { status: 204 })
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(
      (req.cookies as Record<string, string> | undefined)?.[REFRESH_COOKIE],
    );
    res.clearCookie(REFRESH_COOKIE, { path: REFRESH_PATH });
  }

  /** Quién soy, mi restaurante, mi modo soporte y el tema. */
  @Get('me')
  @Responde(sessionViewSchema)
  @Can.Anyone()
  @AllowPendingPassword()
  @AllowInactiveTenant()
  me(@CurrentUser() user: Principal): Promise<SessionView> {
    return this.auth.session(user);
  }

  @Post('change-password')
  @Responde(sessionResponseSchema)
  @HttpCode(200)
  @Can.Anyone()
  @AllowPendingPassword()
  @AllowWriteInSupport()
  async changePassword(
    @CurrentUser() user: Principal,
    @Body({ schema: changePasswordSchema }) body: ChangePasswordBody,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.respond(
      res,
      await this.auth.changePassword(
        user,
        body.currentPassword,
        body.newPassword,
      ),
    );
  }
}
