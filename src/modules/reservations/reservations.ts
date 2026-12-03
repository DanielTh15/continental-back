import {
  Body,
  Controller,
  Get,
  HttpCode,
  Injectable,
  Module,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { AuthenticationContext, Public } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { InjectDrizzle } from '@nestjs/drizzle';
import { Throttle } from '@nestjs/throttler';
import { and, asc, eq, gt, gte, inArray, lt, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { Responde } from '../../core/api/responde';
import { AccessPolicy } from '../../core/auth/access.policy';
import { tenantScopeOf } from '../../core/auth/principal';
import type { Database } from '../../core/db/database';
import {
  diningTables,
  zones,
  LIVE_RESERVATION_STATUSES,
  reservations,
  tenantSettings,
} from '../../core/db/schema';
import { inTenant, type Tx } from '../../core/db/tx';
import { BusinessError } from '../../core/errors/business-error';
import { newId } from '../../core/ids';
import { uuidParam } from '../platform/platform.schemas';
import {
  PublicMenuModule,
  PublicMenuService,
} from '../public-menu/public-menu';
import { Avisa, Realtime } from '../realtime/realtime';
import {
  fechaSchema,
  horaSchema,
  personasSchema,
  type ReservationInput,
  reservationInputSchema,
  reservationListSchema,
  reservationPublicSchema,
  type ReservationSettings,
  reservationSettingsSchema,
  reservationSettingsViewSchema,
  reservationSlotsSchema,
  reservationTablesSchema,
} from './reservations.schemas';

type Slots = z.infer<typeof reservationSlotsSchema>;
type Tables = z.infer<typeof reservationTablesSchema>;
type ReservationPublic = z.infer<typeof reservationPublicSchema>;
type ReservationList = z.infer<typeof reservationListSchema>;

/** Colombia no cambia de hora: siempre UTC-5. */
const BOGOTA = '-05:00';
const MAX_LIVE_PER_PHONE = 3;

/** «2026-12-24» + «19:30» → el instante en hora de Colombia. */
export function bogotaInstant(date: string, time: string): Date {
  return new Date(`${date}T${time}:00${BOGOTA}`);
}

/** Fecha y hora de Colombia de un instante: { date: '2026-12-24', time: '19:30' }. */
export function bogotaParts(d: Date): { date: string; time: string } {
  const local = new Date(d.getTime() - 5 * 3_600_000).toISOString();
  return { date: local.slice(0, 10), time: local.slice(11, 16) };
}

/** Las horas para elegir en un día: de la primera a la última, cada `slotMin` minutos. */
export function slotTimes(
  open: string,
  close: string,
  slotMin: number,
): string[] {
  const toMin = (v: string) =>
    Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));
  const out: string[] = [];
  for (let m = toMin(open); m <= toMin(close); m += slotMin)
    out.push(
      `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`,
    );
  return out;
}

const DAY_NAMES = [
  'domingos',
  'lunes',
  'martes',
  'miércoles',
  'jueves',
  'viernes',
  'sábados',
];

const notFound = () =>
  new BusinessError('NO_ENCONTRADO', 'No encontramos esa reserva.', 404);

@Injectable()
export class ReservationsService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly auth: AuthenticationContext,
    private readonly carta: PublicMenuService,
    private readonly rt: Realtime,
  ) {}

  // ---- Cliente (público) ----------------------------------------------------------------------

  async info(code: string): Promise<ReservationSettings> {
    const tenantId = await this.carta.tenantOf(code);
    return inTenant(this.db, { tenantId }, (tx) => this.settings(tx, tenantId));
  }

  /** Las horas de un día con cuántas mesas quedan libres para ese número de personas. */
  async slots(code: string, date: string, people: number): Promise<Slots> {
    const tenantId = await this.carta.tenantOf(code);
    return inTenant(this.db, { tenantId }, async (tx) => {
      const s = await this.settings(tx, tenantId);
      const closed = this.closedReason(s, date, people);
      if (closed) return { date, closedReason: closed, slots: [] };
      const earliest = Date.now() + s.minAdvanceMin * 60_000;
      const times = slotTimes(s.openTime, s.closeTime, s.slotMin).filter(
        (t) => bogotaInstant(date, t).getTime() >= earliest,
      );
      if (!times.length)
        return {
          date,
          closedReason: `Ya no hay horas para ese día. Reserva con al menos ${this.advanceText(s)} de anticipación.`,
          slots: [],
        };
      const tables = await this.fitting(tx, people);
      const busy = await this.busy(
        tx,
        s,
        tables.map((t) => t.id),
        bogotaInstant(date, times[0]!),
        new Date(
          bogotaInstant(date, times.at(-1)!).getTime() + s.durationMin * 60_000,
        ),
      );
      return {
        date,
        closedReason: null,
        slots: times.map((time) => {
          const start = bogotaInstant(date, time).getTime();
          const end = start + s.durationMin * 60_000;
          const free = tables.filter(
            (t) =>
              !busy.some(
                (b) =>
                  b.tableId === t.id &&
                  b.startsAt.getTime() < end &&
                  b.endsAt.getTime() > start,
              ),
          );
          return { time, tables: free.length };
        }),
      };
    });
  }

  /** Las mesas libres a esa hora para ese número de personas (de la más pequeña a la más grande). */
  async tables(
    code: string,
    date: string,
    time: string,
    people: number,
  ): Promise<Tables> {
    const tenantId = await this.carta.tenantOf(code);
    return inTenant(this.db, { tenantId }, async (tx) => {
      const s = await this.settings(tx, tenantId);
      this.checkWhen(s, date, time, people);
      return { tables: await this.freeTables(tx, s, date, time, people) };
    });
  }

  async create(
    code: string,
    body: ReservationInput,
  ): Promise<ReservationPublic> {
    const tenantId = await this.carta.tenantOf(code);
    const view = await inTenant(this.db, { tenantId }, async (tx) => {
      const s = await this.settings(tx, tenantId);
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${tenantId}, 43))`,
      );
      const [seen] = await tx
        .select({ id: reservations.id })
        .from(reservations)
        .where(eq(reservations.clientKey, body.key));
      if (seen) return this.view(tx, s, seen.id);
      this.checkWhen(s, body.date, body.time, body.people);

      const [{ mine }] = (await tx
        .select({ mine: sql<number>`count(*)`.mapWith(Number) })
        .from(reservations)
        .where(
          and(
            eq(reservations.phone, body.phone),
            inArray(reservations.status, [...LIVE_RESERVATION_STATUSES]),
            gt(reservations.startsAt, sql`now()`),
          ),
        )) as [{ mine: number }];
      if (mine >= MAX_LIVE_PER_PHONE)
        throw new BusinessError(
          'DEMASIADAS_RESERVAS',
          'Ya tienes varias reservas pendientes con este celular. Escríbenos si necesitas otra.',
          429,
        );

      const free = await this.freeTables(
        tx,
        s,
        body.date,
        body.time,
        body.people,
      );
      const table = body.tableId
        ? free.find((t) => t.id === body.tableId)
        : free[0];
      if (!table)
        throw new BusinessError(
          'SIN_MESA',
          body.tableId
            ? 'Esa mesa ya no está libre a esa hora. Elige otra mesa u otra hora.'
            : 'No quedan mesas libres a esa hora. Prueba otra hora.',
          409,
        );
      const [{ next }] = (await tx
        .select({
          next: sql<number>`coalesce(max(${reservations.number}), 0) + 1`.mapWith(
            Number,
          ),
        })
        .from(reservations)) as [{ next: number }];
      const startsAt = bogotaInstant(body.date, body.time);
      const id = newId();
      await tx.insert(reservations).values({
        id,
        tenantId,
        tableId: table.id,
        number: next,
        customerName: body.customerName,
        phone: body.phone,
        partySize: body.people,
        startsAt,
        endsAt: new Date(startsAt.getTime() + s.durationMin * 60_000),
        notes: body.notes ?? null,
        clientKey: body.key,
      });
      return this.view(tx, s, id);
    });
    this.rt.emit(tenantId, 'reservas');
    return view;
  }

  async status(code: string, id: string): Promise<ReservationPublic> {
    const tenantId = await this.carta.tenantOf(code);
    return inTenant(this.db, { tenantId }, async (tx) =>
      this.view(tx, await this.settings(tx, tenantId), id),
    );
  }

  // ---- Personal -------------------------------------------------------------------------------

  /** Las reservas de un día (hora de Colombia), en orden de hora. */
  list(date: string): Promise<ReservationList> {
    return this.run(async (tx, _u, tenantId) => {
      const s = await this.settings(tx, tenantId);
      const from = bogotaInstant(date, '00:00');
      const to = new Date(from.getTime() + 86_400_000);
      const rows = await this.rows(tx)
        .where(
          and(gte(reservations.startsAt, from), lt(reservations.startsAt, to)),
        )
        .orderBy(asc(reservations.startsAt), asc(reservations.number));
      return {
        reservations: rows.map((r) => ({
          ...this.toView(s, r),
          tableId: r.tableId,
          phone: r.phone,
          notes: r.notes,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    });
  }

  /** Confirmar, llegó, cancelar o no vino. */
  act(
    id: string,
    action: 'CONFIRMADA' | 'LLEGO' | 'CANCELADA' | 'NO_VINO',
  ): Promise<ReservationPublic> {
    return this.run(async (tx, userId, tenantId) => {
      const s = await this.settings(tx, tenantId);
      const current = await this.view(tx, s, id);
      const allowed: Record<typeof action, ReservationPublic['status'][]> = {
        CONFIRMADA: ['PENDIENTE'],
        LLEGO: ['PENDIENTE', 'CONFIRMADA'],
        CANCELADA: ['PENDIENTE', 'CONFIRMADA'],
        NO_VINO: ['PENDIENTE', 'CONFIRMADA', 'LIBERADA'],
      };
      if (!allowed[action].includes(current.status))
        throw new BusinessError(
          'RESERVA_CERRADA',
          current.status === 'LIBERADA'
            ? 'La reserva se liberó porque el cliente no llegó a tiempo. Si llegó, dale otra mesa libre.'
            : 'Esa reserva ya fue atendida.',
          409,
        );
      await tx
        .update(reservations)
        .set({ status: action, decidedBy: userId, decidedAt: sql`now()` })
        .where(eq(reservations.id, id));
      return this.view(tx, s, id);
    });
  }

  getSettings(): Promise<ReservationSettings> {
    return this.run((tx, _u, tenantId) => this.settings(tx, tenantId));
  }

  saveSettings(body: ReservationSettings): Promise<ReservationSettings> {
    return this.run(async (tx, _u, tenantId) => {
      await tx
        .update(tenantSettings)
        .set({
          reservationsEnabled: body.enabled,
          reservationMinAdvanceMin: body.minAdvanceMin,
          reservationDurationMin: body.durationMin,
          reservationMaxDays: body.maxDays,
          reservationOpenTime: body.openTime,
          reservationCloseTime: body.closeTime,
          reservationDays: [...new Set(body.days)].sort().join(''),
          reservationSlotMin: body.slotMin,
          reservationMaxParty: body.maxParty,
          reservationArriveBeforeMin: body.arriveBeforeMin,
        })
        .where(eq(tenantSettings.tenantId, tenantId));
      return this.settings(tx, tenantId);
    });
  }

  // ---- Interno ----------------------------------------------------------------------------------

  private run<T>(
    fn: (tx: Tx, userId: string, tenantId: string) => Promise<T>,
  ): Promise<T> {
    const user = this.auth.requireUser();
    const scope = tenantScopeOf(user);
    return inTenant(this.db, scope, (tx) => fn(tx, user.id, scope.tenantId));
  }

  private async settings(
    tx: Tx,
    tenantId: string,
  ): Promise<ReservationSettings> {
    const [s] = await tx
      .select({
        enabled: tenantSettings.reservationsEnabled,
        minAdvanceMin: tenantSettings.reservationMinAdvanceMin,
        durationMin: tenantSettings.reservationDurationMin,
        maxDays: tenantSettings.reservationMaxDays,
        openTime: tenantSettings.reservationOpenTime,
        closeTime: tenantSettings.reservationCloseTime,
        days: tenantSettings.reservationDays,
        slotMin: tenantSettings.reservationSlotMin,
        maxParty: tenantSettings.reservationMaxParty,
        arriveBeforeMin: tenantSettings.reservationArriveBeforeMin,
      })
      .from(tenantSettings)
      .where(eq(tenantSettings.tenantId, tenantId));
    if (!s)
      throw new BusinessError(
        'SIN_AJUSTES',
        'El restaurante no tiene ajustes. Pide ayuda al soporte.',
        409,
      );
    return s;
  }

  private advanceText(s: ReservationSettings) {
    const m = s.minAdvanceMin;
    if (m % 1440 === 0 && m) return m === 1440 ? '1 día' : `${m / 1440} días`;
    if (m % 60 === 0 && m) return m === 60 ? '1 hora' : `${m / 60} horas`;
    return `${m} minutos`;
  }

  /** Por qué ese día no se puede reservar (o null si se puede). */
  private closedReason(
    s: ReservationSettings,
    date: string,
    people: number,
  ): string | null {
    if (!s.enabled)
      return 'Este restaurante no está recibiendo reservas por aquí. Escríbenos por WhatsApp.';
    if (people > s.maxParty)
      return `Para más de ${s.maxParty} personas escríbenos por WhatsApp y lo organizamos.`;
    const day = bogotaInstant(date, '12:00');
    if (Number.isNaN(day.getTime())) return 'Esa fecha no existe.';
    const today = bogotaParts(new Date()).date;
    if (date < today) return 'Esa fecha ya pasó.';
    const last = bogotaParts(
      new Date(Date.now() + s.maxDays * 86_400_000),
    ).date;
    if (date > last)
      return `Se reserva con máximo ${s.maxDays} días de anticipación.`;
    const weekday = day.getUTCDay();
    if (!s.days.includes(String(weekday)))
      return `Los ${DAY_NAMES[weekday]} no recibimos reservas. Elige otro día.`;
    return null;
  }

  private checkWhen(
    s: ReservationSettings,
    date: string,
    time: string,
    people: number,
  ) {
    const closed = this.closedReason(s, date, people);
    if (closed)
      throw new BusinessError(
        s.enabled ? 'FECHA_NO_DISPONIBLE' : 'RESERVAS_APAGADAS',
        closed,
        s.enabled ? 422 : 403,
      );
    if (!slotTimes(s.openTime, s.closeTime, s.slotMin).includes(time))
      throw new BusinessError(
        'HORA_NO_DISPONIBLE',
        `Elige una hora entre ${s.openTime} y ${s.closeTime}.`,
        422,
      );
    if (
      bogotaInstant(date, time).getTime() <
      Date.now() + s.minAdvanceMin * 60_000
    )
      throw new BusinessError(
        'MUY_PRONTO',
        `Las reservas se hacen con al menos ${this.advanceText(s)} de anticipación.`,
        422,
      );
  }

  /** Mesas activas donde caben esas personas, de la más pequeña a la más grande. */
  private fitting(tx: Tx, people: number) {
    return tx
      .select({
        id: diningTables.id,
        label: diningTables.label,
        seats: diningTables.seats,
        zone: zones.name,
      })
      .from(diningTables)
      .innerJoin(zones, eq(zones.id, diningTables.zoneId))
      .where(
        and(eq(diningTables.isActive, true), gte(diningTables.seats, people)),
      )
      .orderBy(
        asc(diningTables.seats),
        asc(zones.sort),
        asc(diningTables.sort),
        asc(diningTables.label),
      );
  }

  /**
   * Reservas que ocupan alguna de esas mesas en el rango: pendientes o confirmadas que no se han
   * liberado (el cliente aún está a tiempo de llegar).
   */
  private busy(
    tx: Tx,
    s: ReservationSettings,
    tableIds: string[],
    from: Date,
    to: Date,
  ) {
    if (!tableIds.length) return Promise.resolve([]);
    return tx
      .select({
        tableId: reservations.tableId,
        startsAt: reservations.startsAt,
        endsAt: reservations.endsAt,
      })
      .from(reservations)
      .where(
        and(
          inArray(reservations.tableId, tableIds),
          inArray(reservations.status, [...LIVE_RESERVATION_STATUSES]),
          lt(reservations.startsAt, to),
          gt(reservations.endsAt, from),
          sql`now() < ${reservations.startsAt} - make_interval(mins => ${s.arriveBeforeMin})`,
        ),
      );
  }

  private async freeTables(
    tx: Tx,
    s: ReservationSettings,
    date: string,
    time: string,
    people: number,
  ) {
    const start = bogotaInstant(date, time);
    const end = new Date(start.getTime() + s.durationMin * 60_000);
    const tables = await this.fitting(tx, people);
    const busy = await this.busy(
      tx,
      s,
      tables.map((t) => t.id),
      start,
      end,
    );
    const taken = new Set(busy.map((b) => b.tableId));
    return tables.filter((t) => !taken.has(t.id));
  }

  private rows(tx: Tx) {
    return tx
      .select({
        id: reservations.id,
        number: reservations.number,
        status: reservations.status,
        customerName: reservations.customerName,
        phone: reservations.phone,
        partySize: reservations.partySize,
        tableId: reservations.tableId,
        table: diningTables.label,
        startsAt: reservations.startsAt,
        endsAt: reservations.endsAt,
        notes: reservations.notes,
        createdAt: reservations.createdAt,
      })
      .from(reservations)
      .innerJoin(diningTables, eq(diningTables.id, reservations.tableId))
      .$dynamic();
  }

  private toView(
    s: ReservationSettings,
    r: Awaited<ReturnType<ReservationsService['rows']>>[number],
  ): ReservationPublic {
    const arriveBy = new Date(
      r.startsAt.getTime() - s.arriveBeforeMin * 60_000,
    );
    const live = (LIVE_RESERVATION_STATUSES as readonly string[]).includes(
      r.status,
    );
    const { date, time } = bogotaParts(r.startsAt);
    return {
      id: r.id,
      number: r.number,
      status:
        live && Date.now() >= arriveBy.getTime()
          ? 'LIBERADA'
          : (r.status as ReservationPublic['status']),
      customerName: r.customerName,
      people: r.partySize,
      table: r.table,
      date,
      time,
      startsAt: r.startsAt.toISOString(),
      endsAt: r.endsAt.toISOString(),
      arriveBy: arriveBy.toISOString(),
    };
  }

  private async view(
    tx: Tx,
    s: ReservationSettings,
    id: string,
  ): Promise<ReservationPublic> {
    const [r] = await this.rows(tx).where(eq(reservations.id, id));
    if (!r) throw notFound();
    return this.toView(s, r);
  }
}

/** Reservas desde la carta (sin sesión). */
@Public()
@Controller('public/carta/:code/reservas')
export class ReservationsPublicController {
  constructor(private readonly svc: ReservationsService) {}

  @Get()
  @Responde(reservationSettingsViewSchema)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  info(@Param('code') code: string) {
    return this.svc.info(code);
  }

  @Get('horarios')
  @Responde(reservationSlotsSchema)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  slots(
    @Param('code') code: string,
    @Query('fecha', { schema: fechaSchema }) fecha: string,
    @Query('personas', { schema: personasSchema }) personas: number,
  ) {
    return this.svc.slots(code, fecha, personas);
  }

  @Get('mesas')
  @Responde(reservationTablesSchema)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  tables(
    @Param('code') code: string,
    @Query('fecha', { schema: fechaSchema }) fecha: string,
    @Query('hora', { schema: horaSchema }) hora: string,
    @Query('personas', { schema: personasSchema }) personas: number,
  ) {
    return this.svc.tables(code, fecha, hora, personas);
  }

  @Post()
  @Responde(reservationPublicSchema, { status: 201 })
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  create(
    @Param('code') code: string,
    @Body({ schema: reservationInputSchema }) body: ReservationInput,
  ) {
    return this.svc.create(code, body);
  }

  @Get(':id')
  @Responde(reservationPublicSchema)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  status(
    @Param('code') code: string,
    @Param('id', { schema: uuidParam }) id: string,
  ) {
    return this.svc.status(code, id);
  }
}

/** Administración → Reservas. */
@Controller('reservations/settings')
@Can(AccessPolicy, 'settings')
export class ReservationSettingsController {
  constructor(private readonly svc: ReservationsService) {}

  @Get()
  @Responde(reservationSettingsViewSchema)
  get() {
    return this.svc.getSettings();
  }

  @Put()
  @Avisa('ajustes')
  @Responde(reservationSettingsViewSchema)
  save(@Body({ schema: reservationSettingsSchema }) body: ReservationSettings) {
    return this.svc.saveSettings(body);
  }
}

/** El personal (mesero, caja o administrador) ve y atiende las reservas. */
@Controller('reservations')
@Can(AccessPolicy, 'reservations')
export class ReservationsController {
  constructor(private readonly svc: ReservationsService) {}

  @Get()
  @Responde(reservationListSchema)
  list(@Query('fecha', { schema: fechaSchema.optional() }) fecha?: string) {
    return this.svc.list(fecha ?? bogotaParts(new Date()).date);
  }

  @Post(':id/confirm')
  @HttpCode(200)
  @Avisa('reservas')
  @Responde(reservationPublicSchema)
  confirm(@Param('id', { schema: uuidParam }) id: string) {
    return this.svc.act(id, 'CONFIRMADA');
  }

  @Post(':id/arrived')
  @HttpCode(200)
  @Avisa('reservas')
  @Responde(reservationPublicSchema)
  arrived(@Param('id', { schema: uuidParam }) id: string) {
    return this.svc.act(id, 'LLEGO');
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Avisa('reservas')
  @Responde(reservationPublicSchema)
  cancel(@Param('id', { schema: uuidParam }) id: string) {
    return this.svc.act(id, 'CANCELADA');
  }

  @Post(':id/no-show')
  @HttpCode(200)
  @Avisa('reservas')
  @Responde(reservationPublicSchema)
  noShow(@Param('id', { schema: uuidParam }) id: string) {
    return this.svc.act(id, 'NO_VINO');
  }
}

@Module({
  imports: [PublicMenuModule],
  controllers: [
    ReservationsPublicController,
    ReservationSettingsController,
    ReservationsController,
  ],
  providers: [ReservationsService],
})
export class ReservationsModule {}
