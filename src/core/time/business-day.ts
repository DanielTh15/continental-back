/**
 * Fechas del negocio. La base guarda instantes (timestamptz, UTC por dentro); el "día de negocio"
 * se calcula siempre con la zona horaria del restaurante (America/Bogota por defecto), nunca con la
 * del servidor. Usa Temporal (nativo en Node 26).
 *
 * Nota: la unidad contable de la caja es el TURNO, no el día calendario; esto es para informes por día.
 */

export const DEFAULT_TIMEZONE = 'America/Bogota';

export function assertTimeZone(timeZone: string): void {
  try {
    Temporal.Now.zonedDateTimeISO(timeZone);
  } catch {
    throw new RangeError(`Zona horaria inválida: ${timeZone}`);
  }
}

/** Día de negocio (AAAA-MM-DD) de un instante en la zona del restaurante. */
export function businessDate(
  instant: Date,
  timeZone = DEFAULT_TIMEZONE,
): string {
  return Temporal.Instant.fromEpochMilliseconds(instant.getTime())
    .toZonedDateTimeISO(timeZone)
    .toPlainDate()
    .toString();
}

/** Rango [desde, hasta) en UTC que cubre un día de negocio completo, para filtrar en SQL. */
export function businessDayRange(
  date: string,
  timeZone = DEFAULT_TIMEZONE,
): { from: Date; to: Date } {
  const day = Temporal.PlainDate.from(date, { overflow: 'reject' });
  const start = day.toZonedDateTime({ timeZone });
  const end = day.add({ days: 1 }).toZonedDateTime({ timeZone });
  return {
    from: new Date(start.epochMilliseconds),
    to: new Date(end.epochMilliseconds),
  };
}
