import { Injectable } from '@nestjs/common';
import { AuthenticationContext, PasswordHasher } from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq, gt, ilike, isNull, or, sql } from 'drizzle-orm';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { z } from 'zod';
import type {
  customerMeSchema,
  loyaltyCardSchema,
  loyaltyCodeViewSchema,
  loyaltyCustomersSchema,
  loyaltyMovementSchema,
  loyaltySettingsViewSchema,
} from '../../core/api/contract';
import { tenantScopeOf } from '../../core/auth/principal';
import type { Database } from '../../core/db/database';
import {
  customers,
  customerSessions,
  loyaltyCodes,
  loyaltyEntries,
  loyaltySettings,
} from '../../core/db/schema';
import { inTenant, pgConstraint, pgErrorCode, type Tx } from '../../core/db/tx';
import { BusinessError } from '../../core/errors/business-error';
import { newId } from '../../core/ids';
import { PublicMenuService } from '../public-menu/public-menu';
import { pointsBalance } from './loyalty.balance';
import type {
  EarnInput,
  LoginInput,
  LoyaltySettingsInput,
  RedeemInput,
  RegisterInput,
} from './loyalty.schemas';

export type LoyaltySettingsView = z.infer<typeof loyaltySettingsViewSchema>;
export type CustomerMe = z.infer<typeof customerMeSchema>;
export type LoyaltyCard = z.infer<typeof loyaltyCardSchema>;
export type LoyaltyCodeView = z.infer<typeof loyaltyCodeViewSchema>;
export type LoyaltyMovement = z.infer<typeof loyaltyMovementSchema>;
export type LoyaltyCustomers = z.infer<typeof loyaltyCustomersSchema>;

const DEFAULTS: LoyaltySettingsView = {
  enabled: false,
  copPerPoint: 1000,
  pointValueCop: 10,
  expiryMonths: 12,
  minRedeemPoints: 100,
};
/** Minutos que dura el código que muestra el cliente. */
export const CODE_TTL_MIN = 10;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

const off = () =>
  new BusinessError(
    'PUNTOS_APAGADOS',
    'Este restaurante aún no tiene Puntos Continental.',
    403,
  );
const noSession = () =>
  new BusinessError(
    'SIN_SESION_CLIENTE',
    'Tu sesión de Puntos Continental terminó. Entra otra vez con tu celular y tu PIN.',
    401,
  );
const badCode = () =>
  new BusinessError(
    'CODIGO_INVALIDO',
    'Ese código no es válido o ya venció. Pídele al cliente que abra su código otra vez.',
    404,
  );

/**
 * Puntos Continental: el cliente se registra en la carta y acumula por sus compras; la caja lee su
 * código (QR o 8 letras) para sumar puntos o canjearlos como descuento.
 */
@Injectable()
export class LoyaltyService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly auth: AuthenticationContext,
    private readonly hasher: PasswordHasher,
    private readonly carta: PublicMenuService,
  ) {}

  // ---- Cliente (carta, sin sesión del personal) -------------------------------------------------

  async program(code: string): Promise<LoyaltySettingsView> {
    const tenantId = await this.carta.tenantOf(code);
    return inTenant(this.db, { tenantId }, (tx) => this.settings(tx, tenantId));
  }

  async register(
    code: string,
    body: RegisterInput,
  ): Promise<{ token: string; me: CustomerMe }> {
    const tenantId = await this.carta.tenantOf(code);
    const pinHash = await this.hasher.hash(body.pin);
    try {
      return await inTenant(this.db, { tenantId }, async (tx) => {
        const s = await this.settings(tx, tenantId);
        if (!s.enabled) throw off();
        const customerId = newId();
        await tx.insert(customers).values({
          id: customerId,
          tenantId,
          name: body.name,
          phone: body.phone,
          address: body.address ?? null,
          pinHash,
        });
        return this.openSession(tx, tenantId, customerId, s);
      });
    } catch (e) {
      if (
        pgErrorCode(e) === '23505' &&
        pgConstraint(e) === 'customers_phone_uq'
      )
        throw new BusinessError(
          'CELULAR_REGISTRADO',
          'Ese celular ya está registrado. Entra con tu PIN.',
          409,
        );
      throw e;
    }
  }

  async login(
    code: string,
    body: LoginInput,
  ): Promise<{ token: string; me: CustomerMe }> {
    const tenantId = await this.carta.tenantOf(code);
    return inTenant(this.db, { tenantId }, async (tx) => {
      const s = await this.settings(tx, tenantId);
      if (!s.enabled) throw off();
      const [c] = await tx
        .select({ id: customers.id, pinHash: customers.pinHash })
        .from(customers)
        .where(
          and(eq(customers.phone, body.phone), eq(customers.isActive, true)),
        );
      // Siempre se verifica (aunque no exista) para no revelar qué celulares están registrados.
      const ok = await this.hasher.verify(body.pin, c?.pinHash);
      if (!c || !ok)
        throw new BusinessError(
          'DATOS_INVALIDOS',
          'Celular o PIN incorrectos.',
          401,
        );
      return this.openSession(tx, tenantId, c.id, s);
    });
  }

  async me(code: string, token: string | undefined): Promise<CustomerMe> {
    return this.asCustomer(code, token, (tx, tenantId, customerId, s) =>
      this.view(tx, customerId, s),
    );
  }

  /** Código para mostrar en la caja: vence en minutos y sirve para un canje. */
  async newCode(
    code: string,
    token: string | undefined,
  ): Promise<LoyaltyCodeView> {
    return this.asCustomer(code, token, async (tx, tenantId, customerId) => {
      for (let attempt = 0; attempt < 5; attempt++) {
        const value = Array.from(
          { length: 8 },
          () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
        ).join('');
        const [row] = await tx
          .insert(loyaltyCodes)
          .values({
            tenantId,
            code: value,
            customerId,
            expiresAt: sql`now() + make_interval(mins => ${CODE_TTL_MIN})`,
          })
          .onConflictDoNothing()
          .returning({
            code: loyaltyCodes.code,
            expiresAt: loyaltyCodes.expiresAt,
          });
        if (row)
          return { code: row.code, expiresAt: row.expiresAt.toISOString() };
      }
      throw new Error('No se pudo generar un código único');
    });
  }

  async logout(
    code: string,
    token: string | undefined,
  ): Promise<{ updated: number }> {
    if (!token) return { updated: 0 };
    const tenantId = await this.carta.tenantOf(code);
    return inTenant(this.db, { tenantId }, async (tx) => {
      const r = await tx
        .update(customerSessions)
        .set({ revokedAt: sql`now()` })
        .where(
          and(
            eq(customerSessions.tokenHash, sha256(token)),
            isNull(customerSessions.revokedAt),
          ),
        )
        .returning({ id: customerSessions.customerId });
      return { updated: r.length };
    });
  }

  // ---- Caja ---------------------------------------------------------------------------------------

  async card(code: string): Promise<LoyaltyCard> {
    return this.run(async (tx, _u, tenantId) => {
      const s = await this.settings(tx, tenantId);
      const c = await this.byCode(tx, code);
      const { balance } = await this.balanceOf(tx, c.id);
      return {
        customer: {
          id: c.id,
          name: c.name,
          phone: c.phone,
          address: c.address,
        },
        balance,
        valueCop: balance * s.pointValueCop,
        program: s,
      };
    });
  }

  async earn(body: EarnInput): Promise<LoyaltyMovement> {
    return this.run(async (tx, userId, tenantId) => {
      const s = await this.settings(tx, tenantId);
      if (!s.enabled) throw off();
      const c = await this.byCode(tx, body.code);
      const points = Math.floor(body.amountCop / s.copPerPoint);
      if (points < 1)
        throw new BusinessError(
          'COMPRA_PEQUENA',
          `Se gana 1 punto por cada ${s.copPerPoint.toLocaleString('es-CO')} pesos: esta compra no alcanza.`,
          422,
        );
      await tx.insert(loyaltyEntries).values({
        tenantId,
        customerId: c.id,
        kind: 'ACUMULA',
        points,
        amountCop: body.amountCop,
        expiresAt: s.expiryMonths
          ? sql`now() + make_interval(months => ${s.expiryMonths})`
          : null,
        note: body.note ?? null,
        byUserId: userId,
      });
      const { balance } = await this.balanceOf(tx, c.id);
      return { points, amountCop: body.amountCop, balance };
    });
  }

  /** Canjear: el código se gasta (no sirve para otro canje) y los puntos se restan. */
  async redeem(body: RedeemInput): Promise<LoyaltyMovement> {
    return this.run(async (tx, userId, tenantId) => {
      const s = await this.settings(tx, tenantId);
      if (!s.enabled) throw off();
      const [used] = await tx
        .update(loyaltyCodes)
        .set({ usedAt: sql`now()` })
        .where(
          and(
            eq(loyaltyCodes.code, body.code),
            isNull(loyaltyCodes.usedAt),
            gt(loyaltyCodes.expiresAt, sql`now()`),
          ),
        )
        .returning({ customerId: loyaltyCodes.customerId });
      if (!used) throw badCode();
      // En fila por cliente: dos canjes a la vez no gastan los mismos puntos.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${used.customerId}, 7))`,
      );
      const { balance } = await this.balanceOf(tx, used.customerId);
      if (body.points < s.minRedeemPoints)
        throw new BusinessError(
          'CANJE_MINIMO',
          `Se canjean mínimo ${s.minRedeemPoints} puntos.`,
          422,
        );
      if (body.points > balance)
        throw new BusinessError(
          'PUNTOS_INSUFICIENTES',
          `El cliente tiene ${balance} puntos; no alcanza para canjear ${body.points}.`,
          422,
          { balance },
        );
      const amountCop = body.points * s.pointValueCop;
      await tx.insert(loyaltyEntries).values({
        tenantId,
        customerId: used.customerId,
        kind: 'CANJE',
        points: -body.points,
        amountCop,
        byUserId: userId,
      });
      return {
        points: -body.points,
        amountCop,
        balance: balance - body.points,
      };
    });
  }

  async customersList(q: string | undefined): Promise<LoyaltyCustomers> {
    return this.run(async (tx) => {
      const term = q?.trim();
      const rows = await tx
        .select({
          id: customers.id,
          name: customers.name,
          phone: customers.phone,
          address: customers.address,
          createdAt: customers.createdAt,
        })
        .from(customers)
        .where(
          term
            ? or(
                ilike(customers.name, `%${term}%`),
                ilike(customers.phone, `%${term}%`),
              )
            : undefined,
        )
        .orderBy(desc(customers.createdAt))
        .limit(200);
      const out = [];
      for (const r of rows) {
        const { balance } = await this.balanceOf(tx, r.id);
        out.push({ ...r, createdAt: r.createdAt.toISOString(), balance });
      }
      return { customers: out };
    });
  }

  // ---- Administración -----------------------------------------------------------------------------

  getSettings(): Promise<LoyaltySettingsView> {
    return this.run((tx, _u, tenantId) => this.settings(tx, tenantId));
  }

  saveSettings(body: LoyaltySettingsInput): Promise<LoyaltySettingsView> {
    return this.run(async (tx, _u, tenantId) => {
      await tx
        .insert(loyaltySettings)
        .values({ tenantId, ...body })
        .onConflictDoUpdate({ target: loyaltySettings.tenantId, set: body });
      return this.settings(tx, tenantId);
    });
  }

  // ---- Interno ------------------------------------------------------------------------------------

  private run<T>(
    fn: (tx: Tx, userId: string, tenantId: string) => Promise<T>,
  ): Promise<T> {
    const user = this.auth.requireUser();
    const scope = tenantScopeOf(user);
    return inTenant(this.db, scope, (tx) => fn(tx, user.id, scope.tenantId));
  }

  private async asCustomer<T>(
    code: string,
    token: string | undefined,
    fn: (
      tx: Tx,
      tenantId: string,
      customerId: string,
      s: LoyaltySettingsView,
    ) => Promise<T>,
  ): Promise<T> {
    if (!token || token.length < 20 || token.length > 100) throw noSession();
    const tenantId = await this.carta.tenantOf(code);
    return inTenant(this.db, { tenantId }, async (tx) => {
      const s = await this.settings(tx, tenantId);
      if (!s.enabled) throw off();
      const [row] = await tx
        .update(customerSessions)
        .set({ lastSeenAt: sql`now()` })
        .where(
          and(
            eq(customerSessions.tokenHash, sha256(token)),
            isNull(customerSessions.revokedAt),
          ),
        )
        .returning({ customerId: customerSessions.customerId });
      if (!row) throw noSession();
      return fn(tx, tenantId, row.customerId, s);
    });
  }

  private async openSession(
    tx: Tx,
    tenantId: string,
    customerId: string,
    s: LoyaltySettingsView,
  ) {
    const token = randomBytes(32).toString('base64url');
    await tx
      .insert(customerSessions)
      .values({ tenantId, customerId, tokenHash: sha256(token) });
    return { token, me: await this.view(tx, customerId, s) };
  }

  private async view(
    tx: Tx,
    customerId: string,
    s: LoyaltySettingsView,
  ): Promise<CustomerMe> {
    const [c] = await tx
      .select({
        name: customers.name,
        phone: customers.phone,
        address: customers.address,
      })
      .from(customers)
      .where(eq(customers.id, customerId));
    if (!c) throw noSession();
    const { balance, nextExpiry } = await this.balanceOf(tx, customerId);
    const recent = await tx
      .select({
        kind: loyaltyEntries.kind,
        points: loyaltyEntries.points,
        amountCop: loyaltyEntries.amountCop,
        note: loyaltyEntries.note,
        createdAt: loyaltyEntries.createdAt,
      })
      .from(loyaltyEntries)
      .where(eq(loyaltyEntries.customerId, customerId))
      .orderBy(desc(loyaltyEntries.createdAt))
      .limit(30);
    return {
      customer: c,
      balance,
      valueCop: balance * s.pointValueCop,
      nextExpiry: nextExpiry
        ? { points: nextExpiry.points, at: nextExpiry.at.toISOString() }
        : null,
      program: s,
      entries: recent.map((e) => ({
        kind: e.kind as CustomerMe['entries'][number]['kind'],
        points: e.points,
        amountCop: e.amountCop,
        note: e.note,
        createdAt: e.createdAt.toISOString(),
      })),
    };
  }

  private async balanceOf(tx: Tx, customerId: string) {
    const rows = await tx
      .select({
        points: loyaltyEntries.points,
        createdAt: loyaltyEntries.createdAt,
        expiresAt: loyaltyEntries.expiresAt,
      })
      .from(loyaltyEntries)
      .where(eq(loyaltyEntries.customerId, customerId));
    return pointsBalance(rows, new Date());
  }

  private async byCode(tx: Tx, code: string) {
    const [c] = await tx
      .select({
        id: customers.id,
        name: customers.name,
        phone: customers.phone,
        address: customers.address,
      })
      .from(loyaltyCodes)
      .innerJoin(customers, eq(customers.id, loyaltyCodes.customerId))
      .where(
        and(
          eq(loyaltyCodes.code, code),
          isNull(loyaltyCodes.usedAt),
          gt(loyaltyCodes.expiresAt, sql`now()`),
        ),
      );
    if (!c) throw badCode();
    return c;
  }

  private async settings(
    tx: Tx,
    tenantId: string,
  ): Promise<LoyaltySettingsView> {
    const [s] = await tx
      .select({
        enabled: loyaltySettings.enabled,
        copPerPoint: loyaltySettings.copPerPoint,
        pointValueCop: loyaltySettings.pointValueCop,
        expiryMonths: loyaltySettings.expiryMonths,
        minRedeemPoints: loyaltySettings.minRedeemPoints,
      })
      .from(loyaltySettings)
      .where(eq(loyaltySettings.tenantId, tenantId));
    return s ?? DEFAULTS;
  }
}
