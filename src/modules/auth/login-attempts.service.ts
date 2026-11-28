import { Injectable } from '@nestjs/common';

export const MAX_FAILED_LOGINS = 5;
export const LOGIN_LOCK_MS = 15 * 60_000;

interface Entry {
  failures: number;
  windowStart: number;
  lockedUntil: number;
}

/**
 * Límite de intentos fallidos por USUARIO escrito (exista o no): 5 fallos en 15 minutos bloquean
 * ese usuario 15 minutos. Igual para usuarios que existen y que no, así no se revela cuáles existen.
 * Vive en memoria (una sola instancia de la API); el límite por IP lo pone el throttler.
 */
@Injectable()
export class LoginAttempts {
  private readonly entries = new Map<string, Entry>();
  private now: () => number = () => Date.now();

  /** Solo para pruebas. */
  setClock(now: () => number) {
    this.now = now;
  }

  private key(username: string) {
    return username.trim().toLowerCase();
  }

  /** Milisegundos que faltan si el usuario está bloqueado; 0 si puede intentar. */
  lockedFor(username: string): number {
    const e = this.entries.get(this.key(username));
    if (!e) return 0;
    return Math.max(0, e.lockedUntil - this.now());
  }

  recordFailure(username: string): void {
    const k = this.key(username);
    const now = this.now();
    let e = this.entries.get(k);
    if (!e || now - e.windowStart > LOGIN_LOCK_MS)
      e = { failures: 0, windowStart: now, lockedUntil: 0 };
    e.failures += 1;
    if (e.failures >= MAX_FAILED_LOGINS) {
      e.lockedUntil = now + LOGIN_LOCK_MS;
      e.failures = 0;
      e.windowStart = now;
    }
    this.entries.set(k, e);
    this.prune(now);
  }

  recordSuccess(username: string): void {
    this.entries.delete(this.key(username));
  }

  private prune(now: number) {
    if (this.entries.size < 10_000) return;
    for (const [k, e] of this.entries) {
      if (e.lockedUntil < now && now - e.windowStart > LOGIN_LOCK_MS)
        this.entries.delete(k);
    }
  }
}
