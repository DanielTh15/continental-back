import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AccessGuard } from './access.guard';

/**
 * Reglas transversales de acceso (restaurante desactivado, clave temporal, modo soporte).
 * Se importa DESPUÉS de AuthenticationModule y AuthorizationModule: los guards globales corren en el
 * orden en que se registran sus módulos, y este necesita a la persona ya autenticada.
 */
@Module({ providers: [{ provide: APP_GUARD, useClass: AccessGuard }] })
export class AccessModule {}
