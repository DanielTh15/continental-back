import type { INestApplication } from '@nestjs/common';
import { PasswordHasher } from '@nestjs/authentication';
import { Test } from '@nestjs/testing';
import request from 'supertest';
// Vitest fija el entorno de pruebas (test.env: pos_test) antes de cargar los archivos.
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import {
  branches,
  diningTables,
  kitchenStations,
  memberships,
  menuCategories,
  modifierGroups,
  paymentMethods,
  modifiers,
  productModifierGroups,
  products,
  productVariants,
  type Role,
  tenants,
  tenantSettings,
  tenantThemes,
  users,
  zones,
} from '../src/core/db/schema';
import { newId } from '../src/core/ids';
import { ownerDb } from './helpers';

/** Hash barato para pruebas (el real cuesta ~0,3 s y 128 MiB). verify() lee los parámetros del hash. */
export const testHasher = new PasswordHasher({ logN: 10 });
export const PASSWORD = 'Prueba1234';

export async function createTestApp(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PasswordHasher)
    .useValue(testHasher)
    .compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app, {
    CORS_ORIGINS: ['http://localhost:4200'],
    NODE_ENV: 'test',
  });
  await app.init();
  return app;
}

const suffix = () => Math.random().toString(36).slice(2, 8);

export interface TestUser {
  id: string;
  username: string;
  password: string;
}

export interface TestTenant {
  tenantId: string;
  branchId: string;
  name: string;
  admin: TestUser;
  cajero: TestUser;
  mesero: TestUser;
  cocina: TestUser;
}

/** Restaurante nuevo con un usuario por rol (creado por el dueño, sin pasar por la API). */
export async function createTenant(label = 'Prueba'): Promise<TestTenant> {
  const { db, pool } = ownerDb();
  try {
    const tenantId = newId();
    const branchId = newId();
    const tag = suffix();
    const name = `${label} ${tag}`;
    const passwordHash = await testHasher.hash(PASSWORD);
    await db.insert(tenants).values({ id: tenantId, name });
    await db
      .insert(branches)
      .values({ id: branchId, tenantId, code: 'PRINCIPAL', name: 'Sede' });
    await db.insert(tenantSettings).values({ tenantId });
    await db.insert(tenantThemes).values({ tenantId });
    const make = async (role: Role): Promise<TestUser> => {
      const id = newId();
      const username = `${role.toLowerCase()}.${tag}`;
      await db
        .insert(users)
        .values({ id, username, fullName: `${role} ${tag}`, passwordHash });
      await db
        .insert(memberships)
        .values({ userId: id, tenantId, branchId, role });
      return { id, username, password: PASSWORD };
    };
    return {
      tenantId,
      branchId,
      name,
      admin: await make('ADMIN'),
      cajero: await make('CAJERO'),
      mesero: await make('MESERO'),
      cocina: await make('COCINA'),
    };
  } finally {
    await pool.end();
  }
}

export async function createPlatformAdmin(): Promise<TestUser> {
  const { db, pool } = ownerDb();
  try {
    const id = newId();
    const username = `super.${suffix()}`;
    await db.insert(users).values({
      id,
      username,
      fullName: 'Super Prueba',
      passwordHash: await testHasher.hash(PASSWORD),
      isPlatformAdmin: true,
    });
    return { id, username, password: PASSWORD };
  } finally {
    await pool.end();
  }
}

export interface LoggedIn {
  token: string;
  cookie: string;
  body: {
    accessToken: string;
    session: {
      user: { role: string; mustChangePassword: boolean };
      tenant: { id: string } | null;
    };
  };
}

/** Inicia sesión por la ruta real y devuelve el token y la cookie del refresh. */
export async function login(
  app: INestApplication,
  user: { username: string; password: string },
): Promise<LoggedIn> {
  const res = await request(app.getHttpServer())
    .post('/api/auth/login')
    .send({ username: user.username, password: user.password });
  if (res.status !== 200)
    throw new Error(
      `login de ${user.username}: ${res.status} ${JSON.stringify(res.body)}`,
    );
  return {
    token: res.body.accessToken,
    cookie: refreshCookie(res.headers['set-cookie']),
    body: res.body,
  };
}

export function refreshCookie(
  setCookie: string | string[] | undefined,
): string {
  const list = Array.isArray(setCookie)
    ? setCookie
    : setCookie
      ? [setCookie]
      : [];
  const c = list.find((h) => h.startsWith('pos_rt='));
  if (!c) throw new Error('No llegó la cookie del refresh');
  return c.split(';')[0]!;
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

export interface TestMenu {
  stationId: string;
  categoryId: string;
  productId: string;
  variantId: string;
  groupId: string;
  modifierId: string;
  zoneId: string;
  tableId: string;
  cashId: string;
}

/**
 * Carta mínima: 1 estación, 1 categoría, 1 producto con 1 precio y 1 grupo con 1 adicional; además
 * 1 zona con 1 mesa y el medio de pago Efectivo.
 */
export async function createMenu(t: TestTenant): Promise<TestMenu> {
  const { db, pool } = ownerDb();
  try {
    const m: TestMenu = {
      stationId: newId(),
      categoryId: newId(),
      productId: newId(),
      variantId: newId(),
      groupId: newId(),
      modifierId: newId(),
      zoneId: newId(),
      tableId: newId(),
      cashId: newId(),
    };
    const tenantId = t.tenantId;
    await db.insert(kitchenStations).values({
      id: m.stationId,
      tenantId,
      branchId: t.branchId,
      name: 'Plancha',
    });
    await db.insert(menuCategories).values({
      id: m.categoryId,
      tenantId,
      name: 'PERROS',
      color: '#ef4444',
      stationId: m.stationId,
    });
    await db.insert(products).values({
      id: m.productId,
      tenantId,
      categoryId: m.categoryId,
      name: 'SENCILLO',
    });
    await db.insert(productVariants).values({
      id: m.variantId,
      tenantId,
      productId: m.productId,
      name: 'Único',
      priceCop: 3700,
    });
    await db
      .insert(modifierGroups)
      .values({ id: m.groupId, tenantId, name: 'Adicionales' });
    await db.insert(modifiers).values({
      id: m.modifierId,
      tenantId,
      groupId: m.groupId,
      name: 'Queso',
      priceDeltaCop: 2000,
    });
    await db
      .insert(productModifierGroups)
      .values({ tenantId, productId: m.productId, groupId: m.groupId });
    await db
      .insert(zones)
      .values({ id: m.zoneId, tenantId, branchId: t.branchId, name: 'Salón' });
    await db.insert(diningTables).values({
      id: m.tableId,
      tenantId,
      branchId: t.branchId,
      zoneId: m.zoneId,
      label: 'Mesa 1',
    });
    await db
      .insert(paymentMethods)
      .values({ id: m.cashId, tenantId, name: 'Efectivo', isCash: true });
    return m;
  } finally {
    await pool.end();
  }
}
