import { z } from 'zod';
import { PERMISSION_KEYS } from '../auth/permissions';

/*
 * Contrato de las respuestas de la API: cada ruta declara aquí lo que devuelve (decorador
 * @Responde). De estos esquemas salen el OpenAPI (openapi.json) y, de él, los tipos de la web
 * (pos-web: npm run api:tipos). En desarrollo y en las pruebas, cada respuesta se valida contra su
 * esquema: una clave de más o un tipo distinto es un error, así el contrato no se queda atrás.
 *
 * Los objetos son estrictos (z.strictObject) y cada esquema con nombre lleva .meta({ id }): ese
 * nombre es el del tipo en la web.
 */

const obj = z.strictObject;
const id = z.string();
const isoDate = z.string();

// ---- Comunes ----------------------------------------------------------------------------------

export const imageUrlsSchema = obj({
  small: z.string(),
  large: z.string(),
}).meta({
  id: 'ImageUrls',
  description:
    'Una imagen en dos tamaños: small (≈ 480 px) y large (≈ 1200 px).',
});

export const updatedSchema = obj({ updated: z.number().int() }).meta({
  id: 'Updated',
});

export const errorBodySchema = obj({
  code: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
  requestId: z.string().optional(),
}).meta({ id: 'ApiErrorBody', description: 'Cuerpo de todos los errores.' });

// ---- Sesión y tema ----------------------------------------------------------------------------

export const displayRoleSchema = z
  .enum(['SUPER_ADMIN', 'ADMIN', 'CAJERO', 'MESERO', 'COCINA'])
  .meta({ id: 'DisplayRole' });
export const themeModeSchema = z
  .enum(['light', 'dark', 'system'])
  .meta({ id: 'ThemeModeApi' });

export const themeViewSchema = obj({
  preset: z.string(),
  defaultMode: themeModeSchema,
  /** Color base propio (#rrggbb) del que la web genera botones y acentos; null = el del tema. */
  customColor: z.string().nullable(),
  version: z.number().int(),
}).meta({ id: 'ThemeView' });

export const permissionKeySchema = z
  .enum(PERMISSION_KEYS)
  .meta({ id: 'PermissionKey' });

/** Permiso → encendido o apagado (todos los permisos, siempre). */
export const permissionMapSchema = z
  .record(permissionKeySchema, z.boolean())
  .meta({ id: 'PermissionMap' });

export const permissionCatalogSchema = obj({
  permissions: z.array(
    obj({
      key: permissionKeySchema,
      group: z.enum(['dia', 'admin']),
      label: z.string(),
      hint: z.string(),
    }),
  ),
  /** Lo que trae cada rol por defecto. */
  roleDefaults: z.record(
    z.enum(['ADMIN', 'CAJERO', 'MESERO', 'COCINA']),
    z.array(permissionKeySchema),
  ),
}).meta({ id: 'PermissionCatalog' });

export const sessionViewSchema = obj({
  user: obj({
    id,
    username: z.string(),
    fullName: z.string(),
    role: displayRoleSchema,
    mustChangePassword: z.boolean(),
    /** Permisos efectivos en su restaurante (el menú y las pantallas se arman con esto). */
    permissions: permissionMapSchema,
  }),
  tenant: obj({ id, name: z.string(), active: z.boolean() }).nullable(),
  support: obj({
    tenantId: id,
    tenantName: z.string(),
    expiresAt: isoDate,
  }).nullable(),
  theme: themeViewSchema,
}).meta({ id: 'SessionView' });

export const sessionResponseSchema = obj({
  accessToken: z.string(),
  expiresIn: z.number().int(),
  session: sessionViewSchema,
}).meta({ id: 'SessionResponse' });

export const cartaThemeViewSchema = obj({
  fondo: z.enum([
    'negra',
    'clara',
    'gris',
    'vainilla',
    'oscura',
    'arena',
    'carbon',
  ]),
  /** dorado, tomate, naranja, verde, azul, coral o un color propio #rrggbb. */
  color: z.string(),
  version: z.number().int(),
  /** Código de la carta pública (/c/<código>); null si el restaurante aún no tiene. */
  publicCode: z.string().nullable(),
}).meta({ id: 'CartaThemeView' });

// ---- Personal y plataforma --------------------------------------------------------------------

export const staffMemberSchema = obj({
  id,
  username: z.string(),
  fullName: z.string(),
  role: displayRoleSchema,
  isActive: z.boolean(),
  mustChangePassword: z.boolean(),
  lastLoginAt: isoDate.nullable(),
  createdAt: isoDate,
  /** Permisos efectivos (los del rol con los cambios hechos a esta persona). */
  permissions: permissionMapSchema,
  /** Los permisos que se apartan de lo que trae su rol. */
  customized: z.array(permissionKeySchema),
}).meta({ id: 'StaffMember' });

export const createdStaffSchema = obj({
  member: staffMemberSchema,
  temporaryPassword: z.string(),
}).meta({ id: 'CreatedStaff' });

export const temporaryPasswordSchema = obj({
  temporaryPassword: z.string(),
}).meta({
  id: 'TemporaryPassword',
});

export const tenantSummarySchema = obj({
  id,
  name: z.string(),
  legalName: z.string().nullable(),
  nit: z.string().nullable(),
  isActive: z.boolean(),
  createdAt: isoDate,
  activeUsers: z.number().int(),
  admins: z.array(
    obj({
      id,
      username: z.string(),
      fullName: z.string(),
      mustChangePassword: z.boolean(),
    }),
  ),
}).meta({ id: 'TenantSummary' });

export const createdAdminSchema = obj({
  userId: id,
  username: z.string(),
  temporaryPassword: z.string(),
}).meta({ id: 'CreatedAdmin' });

export const createdTenantSchema = obj({
  tenantId: id,
  admin: createdAdminSchema,
}).meta({
  id: 'CreatedTenant',
});

export const supportSessionSchema = obj({
  tenantId: id,
  tenantName: z.string(),
  expiresAt: isoDate,
}).meta({ id: 'SupportSession' });

// ---- Carta del administrador ------------------------------------------------------------------

export const menuStationSchema = obj({
  id,
  name: z.string(),
  sort: z.number().int(),
  isActive: z.boolean(),
}).meta({ id: 'MenuStation' });

export const menuVariantSchema = obj({
  id,
  name: z.string(),
  priceCop: z.number().int(),
  sort: z.number().int(),
  isActive: z.boolean(),
}).meta({ id: 'MenuVariant' });

/** Promoción del producto: 2x1, descuento (con su %) o combo. Sin códigos de descuento. */
export const productPromoSchema = obj({
  kind: z.enum(['DOS_X_UNO', 'DESCUENTO', 'COMBO']),
  percent: z.number().int().nullable(),
})
  .nullable()
  .meta({ id: 'ProductPromo' });

export const menuProductSchema = obj({
  id,
  categoryId: id,
  name: z.string(),
  description: z.string().nullable(),
  /** Foto opcional; sin ella, la carta pública muestra un recuadro con una cámara. */
  photo: imageUrlsSchema.nullable(),
  sort: z.number().int(),
  isActive: z.boolean(),
  isSoldOut: z.boolean(),
  /** Puesto en el carrusel de la carta pública (1 a 5), o null si no está destacado. */
  featuredRank: z.number().int().nullable(),
  promo: productPromoSchema,
  variants: z.array(menuVariantSchema),
  /** Grupos de adicionales activos para este producto, en su orden. */
  modifierGroupIds: z.array(id),
}).meta({ id: 'MenuProduct' });

const categoryFields = {
  id,
  name: z.string(),
  color: z.string(),
  stationId: id.nullable(),
  sort: z.number().int(),
  isActive: z.boolean(),
};
export const menuCategorySummarySchema = obj(categoryFields).meta({
  id: 'MenuCategorySummary',
});
export const menuCategorySchema = obj({
  ...categoryFields,
  products: z.array(menuProductSchema),
}).meta({ id: 'MenuCategory' });

export const menuModifierSchema = obj({
  id,
  name: z.string(),
  priceDeltaCop: z.number().int(),
  sort: z.number().int(),
  isActive: z.boolean(),
}).meta({ id: 'MenuModifier' });

export const menuGroupSchema = obj({
  id,
  name: z.string(),
  minSelect: z.number().int(),
  maxSelect: z.number().int(),
  sort: z.number().int(),
  isActive: z.boolean(),
  modifiers: z.array(menuModifierSchema),
}).meta({ id: 'MenuGroup' });

export const menuAdminSchema = obj({
  version: z.number().int(),
  stations: z.array(menuStationSchema),
  categories: z.array(menuCategorySchema),
  modifierGroups: z.array(menuGroupSchema),
}).meta({ id: 'MenuAdmin' });

export const featuredListSchema = obj({ productIds: z.array(id) }).meta({
  id: 'FeaturedList',
});

// ---- Salón y medios de pago -------------------------------------------------------------------

export const floorTableSchema = obj({
  id,
  zoneId: id,
  label: z.string(),
  seats: z.number().int(),
  sort: z.number().int(),
  isActive: z.boolean(),
  /** Código del QR de la mesa: /c/<restaurante>?mesa=<qrToken>. */
  qrToken: z.string(),
  /** Posición en el plano del salón, en % del ancho y alto (0–100); null = sin ubicar. */
  posX: z.number().int().nullable(),
  posY: z.number().int().nullable(),
}).meta({ id: 'FloorTable' });

const zoneFields = {
  id,
  name: z.string(),
  sort: z.number().int(),
  isActive: z.boolean(),
};
export const floorZoneSummarySchema = obj(zoneFields).meta({
  id: 'FloorZoneSummary',
});
export const floorZoneSchema = obj({
  ...zoneFields,
  tables: z.array(floorTableSchema),
}).meta({
  id: 'FloorZone',
});
export const floorSchema = obj({ zones: z.array(floorZoneSchema) }).meta({
  id: 'Floor',
});

export const paymentMethodSchema = obj({
  id,
  name: z.string(),
  isCash: z.boolean(),
  /** Comisión en puntos básicos: 299 = 2,99 %. */
  feeBp: z.number().int(),
  sort: z.number().int(),
  isActive: z.boolean(),
}).meta({ id: 'PaymentMethod' });

// ---- Mesero ------------------------------------------------------------------------------------

/** `priceCop` ya trae la promoción; `regularPriceCop` es el precio sin ella (para tacharlo). */
const sellVariant = obj({
  id,
  name: z.string(),
  priceCop: z.number().int(),
  regularPriceCop: z.number().int().nullable(),
});

const sellModifierGroup = obj({
  id,
  name: z.string(),
  minSelect: z.number().int(),
  maxSelect: z.number().int(),
  modifiers: z.array(
    obj({ id, name: z.string(), priceDeltaCop: z.number().int() }),
  ),
});

export const waiterProductSchema = obj({
  id,
  name: z.string(),
  description: z.string().nullable(),
  isSoldOut: z.boolean(),
  promo: productPromoSchema,
  variants: z.array(sellVariant),
  modifierGroupIds: z.array(id),
}).meta({ id: 'WaiterProduct' });

export const waiterBootstrapSchema = obj({
  /** Cambia con cualquier cambio de carta, salón o tema. Es el ETag. */
  version: z.string(),
  tenant: obj({ name: z.string() }),
  theme: themeViewSchema,
  menu: obj({
    categories: z.array(
      obj({
        id,
        name: z.string(),
        color: z.string(),
        products: z.array(waiterProductSchema),
      }),
    ),
    modifierGroups: z.array(sellModifierGroup),
  }),
  zones: z.array(
    obj({
      id,
      name: z.string(),
      tables: z.array(
        obj({
          id,
          label: z.string(),
          seats: z.number().int(),
          posX: z.number().int().nullable(),
          posY: z.number().int().nullable(),
        }),
      ),
    }),
  ),
  /** Los más vendidos de la semana, para la primera pestaña. Se llena desde la Fase 3. */
  frequentProductIds: z.array(id),
}).meta({ id: 'WaiterBootstrap' });

// ---- Carta pública (sin sesión) ----------------------------------------------------------------

export const publicCartaProductSchema = obj({
  id,
  name: z.string(),
  description: z.string().nullable(),
  photo: imageUrlsSchema.nullable(),
  isSoldOut: z.boolean(),
  promo: productPromoSchema,
  variants: z.array(sellVariant),
  modifierGroupIds: z.array(id),
}).meta({ id: 'CartaProduct' });

export const publicCartaSchema = obj({
  /** Cambia con la carta o la apariencia. Es el ETag. */
  version: z.string(),
  restaurant: obj({
    code: z.string(),
    name: z.string(),
    logo: imageUrlsSchema.nullable(),
    /** Foto grande de la portada; sin ella, la carta usa la de un producto. */
    cover: imageUrlsSchema.nullable(),
  }),
  /** Apariencia elegida en Administración → Apariencia: fondo y color (id o #rrggbb). */
  theme: obj({
    fondo: z.enum([
      'negra',
      'clara',
      'gris',
      'vainilla',
      'oscura',
      'arena',
      'carbon',
    ]),
    color: z.string(),
  }),
  /** Destacados para el carrusel de la portada, en su orden (solo los disponibles). */
  featured: z.array(id),
  /** Lo más pedido en los últimos 30 días (hasta 6 platos disponibles, de más a menos pedido). */
  popular: z.array(id),
  categories: z.array(
    obj({
      id,
      name: z.string(),
      color: z.string(),
      products: z.array(publicCartaProductSchema),
    }).meta({ id: 'CartaCategory' }),
  ),
  modifierGroups: z.array(sellModifierGroup.meta({ id: 'CartaModifierGroup' })),
}).meta({ id: 'PublicCarta' });

/** La carta que abre la app al entrar sin sesión (null: el inicio es el inicio de sesión). */
export const cartaPrincipalSchema = obj({ code: z.string().nullable() }).meta({
  id: 'CartaPrincipal',
});

// ---- Pedidos desde la carta (QR) ------------------------------------------------------------

/** Un plato pedido desde la carta, con sus adiciones («2× Queso»). */
const qrRequestLineSchema = obj({
  productName: z.string(),
  variantName: z.string(),
  qty: z.number().int(),
  modifiers: z.array(z.string()),
  notes: z.string().nullable(),
  lineTotalCop: z.number().int(),
}).meta({ id: 'QrRequestLine' });

/** Lo que ve el cliente de su pedido: espera al mesero, aprobado (en cocina), rechazado o vencido. */
/** Código de descuento usado en un pedido de la carta: cuánto descuenta de los platos. */
export const requestDiscountSchema = obj({
  code: z.string(),
  percent: z.number().int(),
  amountCop: z.number().int(),
})
  .nullable()
  .meta({ id: 'RequestDiscount' });

export const qrRequestPublicSchema = obj({
  id,
  /** Número corto del pedido (se reinicia cada día) para tenerlo a mano. */
  ticket: z.number().int().nullable(),
  status: z.enum(['PENDIENTE', 'APROBADO', 'RECHAZADO', 'VENCIDO']),
  table: z.string().nullable(),
  totalCop: z.number().int(),
  orderNumber: z.number().int().nullable(),
  rejectReason: z.string().nullable(),
  /** `totalCop` son los platos sin el descuento del código. */
  discount: requestDiscountSchema,
  createdAt: z.string(),
  expiresAt: z.string(),
  /** El detalle de lo pedido, con las adiciones de cada plato. */
  lines: z.array(qrRequestLineSchema),
}).meta({ id: 'QrRequestPublic' });

/** Si el restaurante recibe pedidos desde la carta (QR único: la mesa la escribe el cliente). */
export const qrOrderingSchema = obj({ ordering: z.boolean() }).meta({
  id: 'QrOrdering',
});

/** Mesa de un QR o del número que escribió el cliente (la carta muestra «Mesa 4»). */
export const qrTableSchema = obj({
  label: z.string(),
  ordering: z.boolean(),
}).meta({ id: 'QrTable' });

/** Solicitudes por atender, para el mesero (las vencidas no salen). */
export const qrRequestsSchema = obj({
  requests: z.array(
    obj({
      id,
      ticket: z.number().int().nullable(),
      table: obj({ id, label: z.string() }).nullable(),
      /** Pedido abierto de la mesa: al aprobar, los platos se agregan a ese pedido. */
      openOrderNumber: z.number().int().nullable(),
      customerName: z.string().nullable(),
      totalCop: z.number().int(),
      discount: requestDiscountSchema,
      createdAt: z.string(),
      expiresAt: z.string(),
      lines: z.array(qrRequestLineSchema),
    }).meta({ id: 'QrRequest' }),
  ),
}).meta({ id: 'QrRequests' });

export const qrSettingsViewSchema = obj({
  enabled: z.boolean(),
  ttlMin: z.number().int(),
  maxPending: z.number().int(),
}).meta({ id: 'QrSettings' });

// ---- Domicilios por link (experimental) -------------------------------------------------------

const deliveryZoneSchema = obj({
  name: z.string(),
  feeCop: z.number().int(),
}).meta({ id: 'DeliveryZone' });

/** Lo que ve el cliente al abrir el link de domicilios (null en whatsapp si no está configurado). */
export const deliveryInfoSchema = obj({
  enabled: z.boolean(),
  whatsapp: z.string().nullable(),
  /** Costo del domicilio cuando no hay barrios configurados (o el barrio no está en la lista). */
  feeCop: z.number().int(),
  minOrderCop: z.number().int(),
  zones: z.array(deliveryZoneSchema),
}).meta({
  id: 'DeliveryInfo',
  description: 'Domicilios por link (experimental).',
});

/** Ajustes de Administración (lo mismo que ve el cliente). */
export const deliverySettingsViewSchema = deliveryInfoSchema;

const deliveryDataSchema = obj({
  phone: z.string(),
  address: z.string(),
  zone: z.string().nullable(),
  reference: z.string().nullable(),
  payment: z.enum(['EFECTIVO', 'TRANSFERENCIA', 'TARJETA']),
  cashForCop: z.number().int().nullable(),
}).meta({ id: 'DeliveryData' });

/** El domicilio enviado: lo que el cliente ve y lo que va en el mensaje de WhatsApp. */
export const deliveryRequestPublicSchema = obj({
  ...qrRequestPublicSchema.shape,
  customerName: z.string().nullable(),
  delivery: deliveryDataSchema,
  /** `totalCop` son los platos; aquí el domicilio y el total a pagar. */
  deliveryFeeCop: z.number().int(),
  grandTotalCop: z.number().int(),
  whatsapp: z.string().nullable(),
}).meta({ id: 'DeliveryRequestPublic' });

/** Domicilios por confirmar, para la caja. */
export const deliveryRequestsSchema = obj({
  requests: z.array(
    obj({
      id,
      ticket: z.number().int().nullable(),
      customerName: z.string().nullable(),
      delivery: deliveryDataSchema,
      totalCop: z.number().int(),
      deliveryFeeCop: z.number().int(),
      discount: requestDiscountSchema,
      grandTotalCop: z.number().int(),
      createdAt: z.string(),
      expiresAt: z.string(),
      lines: z.array(qrRequestLineSchema),
    }).meta({ id: 'DeliveryRequest' }),
  ),
}).meta({ id: 'DeliveryRequests' });

// ---- Puntos Continental ---------------------------------------------------------------------

export const loyaltySettingsViewSchema = obj({
  enabled: z.boolean(),
  copPerPoint: z.number().int(),
  pointValueCop: z.number().int(),
  expiryMonths: z.number().int(),
  minRedeemPoints: z.number().int(),
}).meta({ id: 'LoyaltySettings' });

const nextExpirySchema = obj({
  points: z.number().int(),
  at: z.string(),
}).nullable();

/** Lo que ve el cliente en su panel. */
export const customerMeSchema = obj({
  customer: obj({
    name: z.string(),
    phone: z.string(),
    address: z.string().nullable(),
  }),
  balance: z.number().int(),
  valueCop: z.number().int(),
  nextExpiry: nextExpirySchema,
  program: loyaltySettingsViewSchema,
  entries: z.array(
    obj({
      kind: z.enum(['ACUMULA', 'CANJE', 'AJUSTE']),
      points: z.number().int(),
      amountCop: z.number().int(),
      note: z.string().nullable(),
      createdAt: z.string(),
    }),
  ),
}).meta({ id: 'CustomerMe' });

export const customerSessionSchema = obj({
  /** Va en la cabecera X-Cliente de las siguientes llamadas; se guarda en el teléfono. */
  token: z.string(),
  me: customerMeSchema,
}).meta({ id: 'CustomerSession' });

export const loyaltyCodeViewSchema = obj({
  code: z.string(),
  expiresAt: z.string(),
}).meta({ id: 'LoyaltyCode' });

/** Lo que ve la caja al leer el código del cliente. */
export const loyaltyCardSchema = obj({
  customer: obj({
    id,
    name: z.string(),
    phone: z.string(),
    address: z.string().nullable(),
  }),
  balance: z.number().int(),
  valueCop: z.number().int(),
  program: loyaltySettingsViewSchema,
}).meta({ id: 'LoyaltyCard' });

export const loyaltyMovementSchema = obj({
  points: z.number().int(),
  amountCop: z.number().int(),
  balance: z.number().int(),
}).meta({ id: 'LoyaltyMovement' });

export const loyaltyCustomersSchema = obj({
  customers: z.array(
    obj({
      id,
      name: z.string(),
      phone: z.string(),
      address: z.string().nullable(),
      balance: z.number().int(),
      createdAt: z.string(),
    }),
  ),
}).meta({ id: 'LoyaltyCustomers' });

// ---- Salud -------------------------------------------------------------------------------------

// ---- Pedidos (Fase 3) ---------------------------------------------------------------------------

const orderTypeSchema = z.enum(['MESA', 'LLEVAR', 'DOMICILIO']);
const orderStatusSchema = z.enum(['OPEN', 'CLOSED', 'VOIDED']);
const lineStatusSchema = z.enum([
  'PENDIENTE',
  'PREPARANDO',
  'LISTO',
  'ENTREGADO',
  'ANULADO',
]);
const orderTableRefSchema = obj({ id, label: z.string() }).meta({
  id: 'OrderTableRef',
});

export const orderLineModifierSchema = obj({
  id,
  name: z.string(),
  /** Precio por unidad. */
  priceDeltaCop: z.number().int(),
  qty: z.number().int(),
}).meta({ id: 'OrderLineModifier' });

export const orderLineSchema = obj({
  id,
  batch: z.number().int(),
  productName: z.string(),
  variantName: z.string(),
  qty: z.number().int(),
  unitPriceCop: z.number().int(),
  modifiersCop: z.number().int(),
  lineTotalCop: z.number().int(),
  notes: z.string().nullable(),
  status: lineStatusSchema,
  modifiers: z.array(orderLineModifierSchema),
  firedAt: isoDate,
  voidReason: z.string().nullable(),
}).meta({ id: 'OrderLine' });

export const orderSchema = obj({
  id,
  number: z.number().int(),
  type: orderTypeSchema,
  status: orderStatusSchema,
  tables: z.array(orderTableRefSchema),
  waiter: obj({ id, name: z.string() }),
  customerName: z.string().nullable(),
  notes: z.string().nullable(),
  totalCop: z.number().int(),
  /** Caja: lo que se cobra = totalCop − discountCop + deliveryFeeCop; dueCop = eso − paidCop. */
  discountCop: z.number().int(),
  discountReason: z.string().nullable(),
  deliveryFeeCop: z.number().int(),
  tipCop: z.number().int(),
  paidCop: z.number().int(),
  dueCop: z.number().int(),
  delivery: obj({
    phone: z.string(),
    address: z.string(),
    reference: z.string().nullable(),
    status: z.enum(['PENDIENTE', 'EN_CAMINO', 'ENTREGADO']),
    riderName: z.string().nullable(),
    dispatchedAt: isoDate.nullable(),
    deliveredAt: isoDate.nullable(),
  }).nullable(),
  billRequestedAt: isoDate.nullable(),
  openedAt: isoDate,
  closedAt: isoDate.nullable(),
  lines: z.array(orderLineSchema),
}).meta({ id: 'Order', description: 'Un pedido con sus platos.' });

export const openOrderSchema = obj({
  id,
  number: z.number().int(),
  type: orderTypeSchema,
  tables: z.array(orderTableRefSchema),
  waiter: obj({ id, name: z.string() }),
  customerName: z.string().nullable(),
  totalCop: z.number().int(),
  /** Lo que falta por cobrar (con descuento y domicilio, menos lo pagado). */
  dueCop: z.number().int(),
  deliveryStatus: z.enum(['PENDIENTE', 'EN_CAMINO', 'ENTREGADO']).nullable(),
  billRequestedAt: isoDate.nullable(),
  openedAt: isoDate,
  /** Platos sin anular. */
  lineCount: z.number().int(),
  /** Platos listos en cocina que falta llevar a la mesa. */
  readyCount: z.number().int(),
}).meta({ id: 'OpenOrder' });

export const openOrdersSchema = obj({ orders: z.array(openOrderSchema) }).meta({
  id: 'OpenOrders',
  description:
    'Pedidos abiertos del restaurante (mesas ocupadas y para llevar).',
});

export const kitchenLineSchema = obj({
  id,
  productName: z.string(),
  variantName: z.string(),
  qty: z.number().int(),
  notes: z.string().nullable(),
  modifiers: z.array(z.string()),
  /** ANULADO: se muestra tachado unos minutos (`kdsRecallMin`) para que la cocina se entere. */
  status: z.enum(['PENDIENTE', 'PREPARANDO', 'LISTO', 'ANULADO']),
  voidReason: z.string().nullable(),
  /** Se anuló cuando ya se estaba preparando (o estaba listo). */
  voidedAfterStart: z.boolean(),
}).meta({ id: 'KitchenLine' });

export const kitchenTicketSchema = obj({
  orderId: id,
  number: z.number().int(),
  type: orderTypeSchema,
  tables: z.array(z.string()),
  customerName: z.string().nullable(),
  station: obj({ id, name: z.string() }).nullable(),
  batch: z.number().int(),
  firedAt: isoDate,
  lines: z.array(kitchenLineSchema),
}).meta({
  id: 'KitchenTicket',
  description:
    'Una comanda: los platos de un envío para una estación. Sin precios.',
});

export const kitchenBoardSchema = obj({
  tickets: z.array(kitchenTicketSchema),
  stations: z.array(obj({ id, name: z.string() })),
  /** Colores por espera (minutos) y campana, de Administración → Ajustes. */
  settings: obj({
    delayedMin: z.number().int(),
    lateMin: z.number().int(),
    bell: z.boolean(),
  }),
}).meta({ id: 'KitchenBoard' });

export const liveSchema = obj({ status: z.literal('ok') }).meta({ id: 'Live' });

/** Formato de @nestjs/terminus (GET /api/ready). */
export const readySchema = obj({
  status: z.string(),
  info: z.record(z.string(), z.unknown()).optional(),
  error: z.record(z.string(), z.unknown()).optional(),
  details: z.record(z.string(), z.unknown()),
}).meta({ id: 'Ready' });

export type ImageUrls = z.infer<typeof imageUrlsSchema>;
