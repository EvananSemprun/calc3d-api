import { z } from 'zod';
import { OBLIGATION_SOURCES } from '../calc/obligations';
import { GROWTH_LEVELS, type GrowthLevel } from '../calc/goal';
import { isCalendarDay } from '../calc/stock';
import { TIPOS_DE_DESCUENTO, precioNetoConDescuento } from '../calc/purchase-invoice';
import { ROLES, type Accion, type Rol } from '../permisos';

/**
 * Si un componente del CATÁLOGO se usa por pieza o una sola vez por pedido.
 * Vive acá y ya no en el motor: desde que los insumos del cálculo son siempre
 * por pieza, este dato solo describe la ficha guardada del componente.
 */
const CatalogScopeSchema = z.enum(['PER_PIECE', 'PER_ORDER']);

/**
 * Contratos de API compartidos entre el backend (validación de DTOs) y el
 * frontend (formularios con React Hook Form + Zod). Mensajes en español.
 */

/**
 * UN DÍA DE NEGOCIO: `AAAA-MM-DD` **que exista en el calendario**.
 *
 * ⚠️ El regex solo valida la FORMA, y eso no alcanza: `'2026-02-30'` la pasa y
 * `new Date()` lo **corre al 2 de marzo** sin avisar. Entra por TODAS las
 * puertas de dinero escritas por el cliente —ventas, gastos, abonos de pedido,
 * cuotas de préstamo, facturas de compra, sus abonos, sus recepciones y los
 * movimientos y conciliaciones de caja—, así que el asiento queda fechado en
 * otro mes: el saldo "hasta el 28 de febrero" no lo cuenta y después aparece
 * como un faltante sin causa visible. `'2026-13-01'` es peor todavía en el
 * recorte del motor, que compara TEXTO: deja entrar todo 2026 y el "saldo
 * hasta esa fecha" vuelve a ser el saldo entero (ver `CashBalanceQuerySchema`).
 *
 * ⚠️ El chequeo del calendario va ACÁ, en la constante, no en cada uso: una
 * puerta cerrada con su gemela abierta al lado no cierra nada. Todo lo que use
 * `FECHA` lo hereda, y un `date: FECHA` nuevo nace cerrado.
 *
 * ⚠️ **Y ya no quedan campos de fecha afuera.** Las ocho puertas de dinero se
 * cerraron con shared 0.41.0 y las tres familias que no mueven plata —campaña,
 * préstamo y fecha de entrega de un encargo— con 0.42.0. Lo que vigila que no
 * se abra una gemela nueva es el inventario de
 * `fecha-calendario.spec.ts`, que recorre TODOS los schemas de entrada
 * exportados por este archivo y falla si un campo `*Date`/`*At`/`date` acepta
 * el 30 de febrero.
 *
 * ⚠️ **Y vive ARRIBA DE TODO a propósito.** Es un `const`, así que un schema
 * declarado antes que ella reventaría al cargar el módulo ("Cannot access
 * 'FECHA' before initialization"): el único orden que funciona es este.
 * Hasta el 2026-10-10 estaba declarada en la mitad del archivo, con la sección
 * de Caja, y por eso las ocho puertas de arriba **no podían usarla** — fue la
 * razón mecánica de que siguieran siendo `z.string().min(1)`.
 *
 * ⚠️ **Es `AAAA-MM-DD` a secas, sin hora, y eso está medido**: el panel manda
 * siempre un día pelado (`<Input type="date">`, `todayKey()` o
 * `.slice(0, 10)`), y los importadores del Excel escriben por Prisma sin pasar
 * por estos schemas. Nadie manda un ISO con hora. Si algún día un cliente
 * nuevo lo necesitara, se amplía ACÁ y en un solo lugar.
 */
export const FECHA = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha va como AAAA-MM-DD')
  .refine(isCalendarDay, 'Ese día no existe en el calendario');

/**
 * La misma fecha, para los campos donde **"sin fecha" es un valor legítimo**:
 * el `endDate` de un gasto de período, el `expectedAt` de una factura, la
 * fecha de una recepción (sin ella, el servidor usa hoy) y —desde el
 * 2026-10-10, shared 0.42.0— las tres familias que no mueven plata del
 * ledger: el `endDate` de una campaña, el `deliveryDate` de un encargo y el
 * `startDate`/`nextDueDate`/`closedAt` de un préstamo.
 *
 * ⚠️ Acepta `''` además de `null` y ausente porque **ya los aceptaba**: un
 * `<input type="date">` vacío manda `''` y los servicios lo tratan desde
 * siempre como "no hay fecha" (`dto.endDate ? new Date(dto.endDate) : null`).
 * Exigirles una fecha no cerraría ningún agujero: rompería al panel. Lo que se
 * cierra es el día inventado, que es lo que se guardaba corrido.
 */
export const FECHA_OPCIONAL = z
  .string()
  .regex(/^(\d{4}-\d{2}-\d{2})?$/, 'La fecha va como AAAA-MM-DD')
  .refine((v) => v === '' || isCalendarDay(v), 'Ese día no existe en el calendario')
  .optional()
  .nullable();

/**
 * EL RANGO DE FECHAS DE UNA LISTA: `?from&to`, los dos opcionales.
 *
 * Lo usan los cuatro filtros de lectura (`GET /sales`, `/expenses`,
 * `/orders/payments`, `/filament/purchases`), que hasta el 2026-10-10 eran
 * `@Query('from') from?: string` **sin DTO ni pipe**.
 *
 * ⚠️ No persisten nada, y por eso se habían dejado afuera. Pero mienten de la
 * peor manera, y en las DOS direcciones: los servicios hacen
 * `new Date(from)` y `new Date(\`${to}T23:59:59.999Z\`)`, así que
 * `from=2026-02-30` arranca el **2 de marzo** y la lista sale recortada **sin
 * avisar** —ves menos ventas de las que hay y no te enteras—, mientras
 * `to=2026-02-31` termina el **3 de marzo** y te muestra días que no pediste.
 * Un `?from&to` no escribe, pero es con lo que el dueño mira su plata.
 *
 * ⚠️ **Va con `FECHA_OPCIONAL`, no con `FECHA`, y está medido**: los cuatro
 * constructores de params del panel filtran por verdad
 * (`if (range.from) p.from = range.from`), así que con el preset "Todo" el
 * parámetro **no viaja**; y `''`/`null` tienen que seguir cayendo en "sin
 * límite", que es lo que los servicios ya hacen (`if (!from && !to) return {}`).
 * Exigir fecha no cerraría nada: rompería la pantalla.
 *
 * ⚠️ **El que mordía de verdad era el 31**: el Dashboard armaba el rango del
 * mes a mano como `${mes}-01` .. `${mes}-31`, así que en febrero la tarjeta del
 * equilibrio contaba hasta TRES días del mes siguiente. Se arregló en el panel
 * (el último día real del mes) en el mismo despliegue que esto.
 *
 * ⚠️ **No valida que `from <= to`.** Un rango al revés devuelve una lista
 * vacía, que es raro pero no miente: los dos extremos son días reales y el
 * resultado es exactamente lo que se pidió.
 */
export const RangoQuerySchema = z.object({
  from: FECHA_OPCIONAL,
  to: FECHA_OPCIONAL,
});
export type RangoQueryDto = z.infer<typeof RangoQuerySchema>;

/**
 * EL SEGUNDO SÍ cuando el movimiento cae dentro de una conciliación de caja
 * (2026-11-12, fase B tarea 8).
 *
 * ⚠️ Es un candado BLANDO, como `confirmoFueraDePlazo`: con esto en `true` el
 * movimiento se guarda igual. No impide nada —cargar un gasto olvidado de la
 * semana pasada es lo normal— sino que no pase en silencio: sin él, el servidor
 * devuelve 400 con un mensaje que dice qué conciliación queda desactualizada y
 * cómo seguir. La regla de CUÁNDO pide confirmación vive en
 * `conciliacionesQueSeInvalidan` (calc/conciliacion-aviso.ts), no en un
 * servicio: el panel tiene que poder mostrar la advertencia sin adivinarla.
 *
 * Solo lo llevan los DTOs que mueven el saldo de caja (los que producen
 * asientos en `cashEntries`). Una factura de compra NO: la caja la mueven sus
 * abonos.
 */
export const CONFIRMO_CONCILIACION = z.boolean().optional();

/**
 * Lo mismo para los DELETE, que no llevan cuerpo: viaja en la URL
 * (`?confirmoConciliacion=true`). Query string = texto, de ahí el `enum`.
 */
export const ConfirmoConciliacionQuerySchema = z.object({
  confirmoConciliacion: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});
export type ConfirmoConciliacionQueryDto = z.infer<typeof ConfirmoConciliacionQuerySchema>;

export const LoginSchema = z.object({
  email: z.string().email('Correo inválido'),
  password: z.string().min(1, 'La contraseña es obligatoria'),
});
export type LoginDto = z.infer<typeof LoginSchema>;

// ----- Sesión: refresh y recuperación de contraseña -----

export const RefreshSchema = z.object({
  refreshToken: z.string().min(1, 'Falta el refresh token'),
});
export type RefreshDto = z.infer<typeof RefreshSchema>;

export const ForgotPasswordSchema = z.object({
  email: z.string().email('Correo inválido'),
});
export type ForgotPasswordDto = z.infer<typeof ForgotPasswordSchema>;

export const ResetPasswordSchema = z.object({
  token: z.string().min(1, 'Falta el token'),
  password: z.string().min(8, 'La contraseña debe tener al menos 8 caracteres'),
});
export type ResetPasswordDto = z.infer<typeof ResetPasswordSchema>;

/** Respuesta de login/refresh: par de tokens + datos del usuario. */
export interface AuthTokensResponse {
  accessToken: string;
  refreshToken: string;
  user: {
    id: string;
    email: string;
    organizationId: string;
    role: Rol;
  };
}

export const RoleSchema = z.enum(ROLES);
export type RoleDto = z.infer<typeof RoleSchema>;

/** Editar mi propio perfil. La contraseña es opcional (solo si se cambia). */
export const UpdateMeSchema = z.object({
  name: z.string().min(1, 'El nombre es obligatorio').optional(),
  email: z.string().email('Correo inválido').optional(),
  password: z.string().min(8, 'La contraseña debe tener al menos 8 caracteres').optional(),
});
export type UpdateMeDto = z.infer<typeof UpdateMeSchema>;

/**
 * Crear un usuario (lo hace el Dueño, que le pasa el correo y la contraseña).
 * ⚠️ El rol NO tiene default: se elige siempre.
 */
export const UserCreateSchema = z.object({
  name: z.string().trim().min(1, 'El nombre es obligatorio').max(80),
  email: z.string().email('Correo inválido'),
  password: z.string().min(8, 'La contraseña debe tener al menos 8 caracteres'),
  role: RoleSchema,
});
export type UserCreateDto = z.infer<typeof UserCreateSchema>;

export const UserRoleUpdateSchema = z.object({ role: RoleSchema });
export type UserRoleUpdateDto = z.infer<typeof UserRoleUpdateSchema>;

/** Contraseña nueva que el Dueño le pone a alguien que la olvidó. */
export const UserPasswordSchema = z.object({
  password: z.string().min(8, 'La contraseña debe tener al menos 8 caracteres'),
});
export type UserPasswordDto = z.infer<typeof UserPasswordSchema>;

export interface UserView {
  id: string;
  name: string;
  email: string;
  role: Rol;
  status: 'ACTIVE' | 'DISABLED';
  lastSeenAt: string | null;
  createdAt: string;
  /** La fila de quien mira: no se puede desactivar ni cambiar el rol. */
  esTuCuenta: boolean;
}

/** Token de API de solo lectura (Configuración → Accesos). */
export const ApiTokenCrearSchema = z.object({
  name: z.string().trim().min(1, 'Ponle un nombre al token').max(60),
});
export type ApiTokenCrearDto = z.infer<typeof ApiTokenCrearSchema>;

export interface ApiTokenView {
  id: string;
  name: string;
  /** Los primeros caracteres, para reconocerlo en la lista. */
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}
/** Lo que responde crearlo: la ÚNICA vez que el token viaja completo. */
export interface ApiTokenCreated extends ApiTokenView {
  token: string;
}

/** Filtros del registro de actividad. */
export const ActividadQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  userId: z.string().min(1).optional(),
  role: RoleSchema.optional(),
  from: FECHA_OPCIONAL,
  to: FECHA_OPCIONAL,
});
export type ActividadQueryDto = z.infer<typeof ActividadQuerySchema>;

export interface ActividadView {
  id: string;
  createdAt: string;
  userId: string | null;
  /** Nombre y rol de ESE momento: no cambian si después cambia la cuenta. */
  actorName: string;
  actorRole: Rol;
  action: Accion;
  entityType: string | null;
  entityId: string | null;
}
export interface ActividadPage {
  items: ActividadView[];
  nextCursor: string | null;
}

/** Un costo fijo mensual del negocio (alquiler, internet, luz base…). */
export const FixedCostSchema = z.object({
  concept: z.string().min(1, 'El concepto es obligatorio'),
  monthlyAmount: z.number().min(0, 'El monto no puede ser negativo'),
});
export type FixedCost = z.infer<typeof FixedCostSchema>;

export const SettingsUpdateSchema = z
  .object({
  currency: z.string().min(1).optional(),
  locale: z.string().min(1).optional(),
  secondaryCurrency: z
    .string()
    .length(3, 'Código de moneda de 3 letras (ISO 4217)')
    .transform((s) => s.toUpperCase())
    .nullable()
    .optional(),
  /** Tasa con nombre usada por defecto en la vista ambiental (null = solo USD). */
  defaultRateLabel: z.string().nullable().optional(),
  /** Tasa con nombre de referencia para proteger el margen al cobrar en Bs
   *  (null = usar el default de la app, Binance/USDT). */
  protectionRateLabel: z.string().nullable().optional(),
  kwhPrice: z.number().min(0).optional(),
  defaultWastePct: z.number().min(0).optional(),
  /** Margen objetivo por defecto (markup sobre el costo, fracción: 1.0 = 100 %). */
  defaultMarkup: z.number().min(0).optional(),
  /** Piso de margen real bajo el cual la calculadora avisa (fracción). */
  minMarginPct: z.number().min(0).optional(),
  roundingMode: z.enum(['NONE', 'NEAREST', 'UP', 'DOWN']).optional(),
  roundingIncrement: z.number().positive().optional(),
  taxPercent: z.number().min(0).nullable().optional(),
  fixedCosts: z.array(FixedCostSchema).optional(),
  /** Margen de contribución para el punto de equilibrio (fracción, 0.4 = 40 %). */
  breakEvenMarginPct: z.number().min(0).max(1).optional(),
  /** Nivel 3 del equilibrio: lo que se aparta cada mes para reponer equipos. */
  equipmentReserve: z.number().min(0).optional(),
  /** Nombre del negocio: vive en `Organization.name` (es el emisor de los
   *  documentos), pero se edita desde Ajustes → Negocio como un campo más. */
  businessName: z.string().min(1, 'El nombre del negocio es obligatorio').max(80).optional(),
  businessRif: z.string().optional().nullable(),
  businessPhone: z.string().optional().nullable(),
  businessAddress: z.string().optional().nullable(),
  businessSigner: z.string().optional().nullable(),
  /** Piso de margen (markup, fracción) bajo el cual un producto dispara alerta. */
  productAlertMinMarginPct: z.number().min(0).optional(),
  /**
   * Fase 2 del conteo rápido: qué fracción de un rollo se estima para un rollo
   * abierto que nadie pesó (0.5 = medio rollo). Se CONGELA en gramos al cerrar
   * el mes: cambiarla solo mueve cierres futuros. El peso, si está, manda.
   */
  filamentoEstimadoEnUso: z.number().min(0).max(1).optional(),
  filamentoEstimadoPorAcabarse: z.number().min(0).max(1).optional(),
  /** Cada cuánto conviene conciliar. Es un RECORDATORIO: no bloquea nada. */
  reconciliationFrequency: z.enum(['NONE', 'WEEKLY', 'BIWEEKLY', 'MONTHLY']).optional(),
  /** 1 = lunes … 7 = domingo. Solo aplica con WEEKLY/BIWEEKLY. */
  reconciliationWeekday: z.number().int().min(1).max(7).nullable().optional(),
  /** Contra qué deuda se aplica primero un pago a la contraparte. */
  debtApplicationOrder: z.enum(['OLDEST_FIRST', 'NEWEST_FIRST']).optional(),
  /** Flash Sale: título de la oferta mostrado en la home (null = sin título). */
  saleTitle: z.string().max(80).nullable().optional(),
  /** Inicio de la ventana de oferta (ISO datetime; null = sin ventana). */
  saleStartsAt: z.string().datetime({ offset: true }).nullable().optional(),
  /** Fin de la ventana de oferta (ISO datetime; null = sin ventana). */
  saleEndsAt: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (
      val.saleStartsAt != null &&
      val.saleEndsAt != null &&
      new Date(val.saleEndsAt) <= new Date(val.saleStartsAt)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['saleEndsAt'],
        message: 'La oferta debe terminar después de empezar',
      });
    }
  });
export type SettingsUpdateDto = z.infer<typeof SettingsUpdateSchema>;

/** Tipos de imagen aceptados para el logo: pdfkit solo dibuja PNG y JPEG, y
 *  dejar fuera al SVG evita servir markup ejecutable en la vista previa. */
export const LOGO_MIME_TYPES = ['image/png', 'image/jpeg'] as const;
export type LogoMimeType = (typeof LOGO_MIME_TYPES)[number];

/** Tope del archivo original en bytes (1 MB). El data URL en base64 pesa ~4/3. */
export const LOGO_MAX_BYTES = 1024 * 1024;

/** Subida del logo del negocio como data URL (lo que devuelve FileReader).
 *  El backend ADEMÁS verifica los bytes mágicos: el mime declarado no basta. */
export const LogoUploadSchema = z.object({
  dataUrl: z
    .string()
    .regex(
      /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/,
      'El logo debe ser un PNG o JPEG',
    )
    .max(Math.ceil((LOGO_MAX_BYTES * 4) / 3) + 64, 'El logo no puede pesar más de 1 MB'),
});
export type LogoUploadDto = z.infer<typeof LogoUploadSchema>;

// ----- Tasas de cambio (moneda dual) -----

export const ExchangeRateSourceSchema = z.enum(['AUTO', 'MANUAL']);
export type ExchangeRateSource = z.infer<typeof ExchangeRateSourceSchema>;

/** Alta/edición de una tasa con NOMBRE: la etiqueta es su identidad; la moneda es
 *  el destino de formateo; la tasa = unidades de esa moneda por 1 USD (base). */
export const ExchangeRateSetSchema = z.object({
  label: z.string().min(1, 'El nombre de la tasa es obligatorio').max(40),
  currencyCode: z
    .string()
    .length(3, 'Código de moneda de 3 letras (ISO 4217)')
    .transform((s) => s.toUpperCase()),
  rate: z.number().positive('La tasa debe ser mayor que 0'),
});
export type ExchangeRateSetDto = z.infer<typeof ExchangeRateSetSchema>;

/** Snapshot congelado en un documento: { <moneda>: { rate, source, at, label? } }.
 *  Se guarda SOLO la tasa elegida. `label` es opcional (snapshots viejos no lo traen). */
export const ExchangeRateSnapshotSchema = z.record(
  z.object({
    rate: z.number().positive(),
    source: ExchangeRateSourceSchema,
    at: z.string(),
    label: z.string().optional(),
  }),
);
export type ExchangeRateSnapshot = z.infer<typeof ExchangeRateSnapshotSchema>;

/** Tasa con nombre vigente (respuesta de GET /exchange-rates). */
export const ExchangeRateViewSchema = z.object({
  label: z.string(),
  currencyCode: z.string(),
  rate: z.number(),
  source: ExchangeRateSourceSchema,
  updatedAt: z.string(),
});
export type ExchangeRateView = z.infer<typeof ExchangeRateViewSchema>;

export const ExchangeRatesResponseSchema = z.object({
  rates: z.array(ExchangeRateViewSchema),
  /** Presente si la actualización automática falló (se sirve la última tasa conocida). */
  refreshError: z.string().optional(),
});
export type ExchangeRatesResponse = z.infer<typeof ExchangeRatesResponseSchema>;

// ----- Opciones de catálogo (listas administradas: marca/tipo/color) -----

/** Tipo de lista de opciones. Cada campo con combobox creatable usa un kind. */
export const CatalogOptionKindSchema = z.enum([
  'MATERIAL_BRAND',
  'MATERIAL_TYPE',
  'MATERIAL_COLOR',
]);
export type CatalogOptionKind = z.infer<typeof CatalogOptionKindSchema>;

export const CatalogOptionCreateSchema = z.object({
  kind: CatalogOptionKindSchema,
  value: z.string().trim().min(1, 'El valor es obligatorio').max(60),
});
export type CatalogOptionCreateDto = z.infer<typeof CatalogOptionCreateSchema>;

/** Renombrar una opción existente (edición de la lista). */
export const CatalogOptionUpdateSchema = z.object({
  value: z.string().trim().min(1, 'El valor es obligatorio').max(60),
});
export type CatalogOptionUpdateDto = z.infer<typeof CatalogOptionUpdateSchema>;

export interface CatalogOptionView {
  /**
   * `null` = el valor está EN USO en alguna ficha pero no es una fila de la
   * lista administrada (típico de lo que entró por el importador del Excel).
   * Se ofrece igual —si no, el desplegable escondería los tipos que ya usas y
   * los volverías a tipear, creando variantes— pero no se puede borrar: no hay
   * fila que borrar, y el valor lo sigue usando una ficha.
   */
  id: string | null;
  kind: CatalogOptionKind;
  value: string;
}

// ----- Publicidad / ROI (Fase 1) -----

export const CampaignPlatformSchema = z.enum([
  'INSTAGRAM',
  'FACEBOOK',
  'TIKTOK',
  'GOOGLE',
  'WHATSAPP',
  'OTHER',
]);
export type CampaignPlatform = z.infer<typeof CampaignPlatformSchema>;

export const CampaignObjectiveSchema = z.enum([
  'SALES',
  'MESSAGES',
  'VISITS',
  'FOLLOWERS',
  'AWARENESS',
]);
export type CampaignObjective = z.infer<typeof CampaignObjectiveSchema>;

export const CampaignStatusSchema = z.enum(['ACTIVE', 'PAUSED', 'FINISHED']);
export type CampaignStatusDto = z.infer<typeof CampaignStatusSchema>;

/** Canal de origen para atribuir un documento a publicidad (null = sin atribuir). */
export const AttributionChannelSchema = z.enum([
  'ORGANIC',
  'INSTAGRAM_ADS',
  'FACEBOOK_ADS',
  'TIKTOK_ADS',
  'GOOGLE_ADS',
  'WHATSAPP',
  'REFERRAL',
  'OTHER',
]);
export type AttributionChannel = z.infer<typeof AttributionChannelSchema>;

export const CampaignCreateSchema = z.object({
  name: z.string().min(1, 'El nombre es obligatorio').max(120),
  platform: CampaignPlatformSchema.default('OTHER'),
  objective: CampaignObjectiveSchema.optional().nullable(),
  status: CampaignStatusSchema.default('ACTIVE'),
  /**
   * ⚠️ Van con `FECHA`/`FECHA_OPCIONAL` como las puertas de dinero (cerradas el
   * 2026-10-10). No mueven plata del ledger, pero el día se corre igual: la
   * ventana de la campaña decide qué ventas le cuentan en `period`, así que un
   * inicio escrito el 30 de febrero mide el rendimiento sobre marzo.
   * **Medido**: el panel manda `startDate: form.startDate` (`<Input
   * type="date">`, por defecto `todayKey()`) y `endDate: form.endDate || null`
   * — día pelado o `null`.
   */
  startDate: FECHA,
  endDate: FECHA_OPCIONAL,
  budget: z.number().min(0).optional().nullable(),
  /**
   * Lo que REALMENTE se pagó por la campaña (USD). A diferencia de `budget`
   * (estimado), esto SÍ cuenta como invertido: el servidor sincroniza UN gasto de
   * Publicidad enlazado con este monto (lo crea, lo actualiza o lo borra), así que
   * aparece en "Invertido", en Gastos y en la Caja. El gastado real sigue
   * DERIVÁNDOSE de los Expense (categoría ADVERTISING + campaignId), nunca se
   * almacena en la campaña. `0`/`null` = sin pago (borra el gasto gestionado).
   */
  paidUsd: z.number().min(0).optional().nullable(),
  notes: z.string().optional().nullable(),
  /** Lo que reporta la plataforma; con esto sale el costo por conversación. */
  reach: z.number().int().min(0).optional().nullable(),
  conversations: z.number().int().min(0).optional().nullable(),
  profileVisits: z.number().int().min(0).optional().nullable(),
  /** Seguidores ganados con la campaña (columna "Seguidores" de Publicidad). */
  followers: z.number().int().min(0).optional().nullable(),
  /**
   * Venta atribuida DECLARADA (columna "Venta atribuida ($)" de la hoja
   * Publicidad): lo vendido que se le rastrea a la campaña pero que no quedó
   * registrado pedido por pedido. Mide rendimiento publicitario; **no es
   * facturación** y nunca entra al ingreso del negocio (ver `campaignRevenue`).
   */
  attributedSales: z.number().min(0).optional().nullable(),
});
export type CampaignCreateDto = z.infer<typeof CampaignCreateSchema>;

export const CampaignUpdateSchema = CampaignCreateSchema.partial();
export type CampaignUpdateDto = z.infer<typeof CampaignUpdateSchema>;

/** Atribución opcional para cotización/pedido/venta. */
export const AttributionSchema = z.object({
  originChannel: AttributionChannelSchema.optional().nullable(),
  campaignId: z.string().optional().nullable(),
});

// ----- Catálogos -----

export const MaterialSchema = z.object({
  name: z.string().min(1, 'El nombre es obligatorio'),
  type: z.string().optional().nullable(),
  brand: z.string().optional().nullable(),
  rollPrice: z.number().min(0),
  rollGrams: z.number().int().positive('Los gramos del rollo deben ser mayores a 0'),
  color: z.string().optional().nullable(),
});
export type MaterialDto = z.infer<typeof MaterialSchema>;

export const PrinterSchema = z.object({
  name: z.string().min(1, 'El nombre es obligatorio'),
  price: z.number().min(0),
  lifetimeHours: z.number().int().positive('La vida útil debe ser mayor a 0'),
  powerKw: z.number().min(0).default(0),
  maintPerHour: z.number().min(0).default(0),
});
export type PrinterDto = z.infer<typeof PrinterSchema>;

export const ComponentSchema = z.object({
  name: z.string().min(1, 'El nombre es obligatorio'),
  packagePrice: z.number().min(0),
  unitsPerPackage: z.number().int().positive('Las unidades por paquete deben ser mayores a 0'),
  scope: CatalogScopeSchema.default('PER_PIECE'),
});
export type ComponentDto = z.infer<typeof ComponentSchema>;

/** Tipo de contacto en el directorio/CRM (Fase 5). */
export const ContactTypeSchema = z.enum(['CLIENT', 'SUPPLIER', 'ALLY', 'COMPETITOR']);
export type ContactTypeDto = z.infer<typeof ContactTypeSchema>;

export const ClientSchema = z.object({
  name: z.string().min(1, 'El nombre es obligatorio'),
  contact: z.string().optional().nullable(),
  type: ContactTypeSchema.default('CLIENT'),
  phone: z.string().optional().nullable(),
  rif: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  municipality: z.string().optional().nullable(),
  city: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
  // Coordenadas del mapa (rango válido lat [-90,90], lng [-180,180]).
  lat: z.number().min(-90).max(90).optional().nullable(),
  lng: z.number().min(-180).max(180).optional().nullable(),
});
export type ClientDto = z.infer<typeof ClientSchema>;

/** Edición parcial de contacto (p. ej. solo fijar coordenadas desde el mapa). */
export const ClientUpdateSchema = ClientSchema.partial();
export type ClientUpdateDto = z.infer<typeof ClientUpdateSchema>;

// ----- Pedidos (encargos) -----

export const OrderStatusSchema = z.enum([
  'QUOTED',
  'CONFIRMED',
  'IN_PRODUCTION',
  'READY',
  'DELIVERED',
  'CANCELLED',
]);
export type OrderStatusDto = z.infer<typeof OrderStatusSchema>;

export const OrderLineSchema = z.object({
  description: z.string().min(1, 'La descripción es obligatoria'),
  quantity: z.number().positive('La cantidad debe ser mayor que 0'),
  unit: z.string().optional().nullable(),
  unitPrice: z.number().min(0, 'El precio no puede ser negativo'),
  /** Producto de la tienda del que nació la línea (opcional: las viejas no lo tienen). */
  productId: z.string().nullable().optional(),
  /** Opciones elegidas en la ficha, como pares grupo/valor. */
  options: z
    .array(z.object({ grupo: z.string().min(1), valor: z.string().min(1) }))
    .optional(),
  customNote: z.string().max(500, 'La nota admite hasta 500 caracteres').nullable().optional(),
  /** Los campos de personalización, cada uno con su nombre tal como estaba al cargarlo. */
  customFields: z
    .array(z.object({ campo: z.string().min(1).max(40), valor: z.string().min(1).max(500) }))
    // El doble del tope de campos: un encargo conserva datos de campos que la ficha ya no pide.
    .max(24)
    .optional(),
  /** SUGERIDO = precio de la regla de tramos; ESPECIAL = precio puesto a mano. */
  priceMode: z.enum(['SUGERIDO', 'ESPECIAL']).optional(),
  /** Costo unitario en USD al momento de armar la línea (null = sin costeo). */
  unitCost: z.number().min(0).max(100000).nullable().optional(),
});
export type OrderLineDto = z.infer<typeof OrderLineSchema>;

export const OrderCreateSchema = z.object({
  clientId: z.string().min(1, 'El cliente es obligatorio'),
  /**
   * ⚠️ `FECHA_OPCIONAL` y no `FECHA`: un encargo sin fecha de entrega es
   * normal (el panel manda `deliveryDate || null` y tiene una vista propia
   * para los que no la tienen). Lo que se cierra es el día inventado, y acá
   * duele más que en otras partes: **esta fecha SALE IMPRESA en la nota de
   * entrega** (`documents/delivery-note.service.ts`), así que un 30 de febrero
   * corrido al 2 de marzo se lo muestras al cliente.
   */
  deliveryDate: FECHA_OPCIONAL,
  status: OrderStatusSchema.default('QUOTED'),
  notes: z.string().optional().nullable(),
  lines: z.array(OrderLineSchema).default([]),
  /** Moneda de presentación elegida (etiqueta de la tasa; null = solo USD). */
  currencyLabel: z.string().optional().nullable(),
  /** Atribución de publicidad (null = sin atribuir). */
  originChannel: AttributionChannelSchema.optional().nullable(),
  campaignId: z.string().optional().nullable(),
  /** Qué máquina lo imprimió (para atribuir los fallos, no las horas). */
  printerId: z.string().optional().nullable(),
  /** Piezas reimpresas por fallo. 0 es un dato; null es "sin medir". */
  reprints: z.number().int().min(0).optional().nullable(),
});
export type OrderCreateDto = z.infer<typeof OrderCreateSchema>;

export const OrderUpdateSchema = OrderCreateSchema.partial();
export type OrderUpdateDto = z.infer<typeof OrderUpdateSchema>;

/**
 * UN ABONO A UN ENCARGO, cobrado en USD o en otra moneda (2026-11-07).
 *
 * ⚠️ **EL MONTO EN USD NO SE ACEPTA DEL CLIENTE cuando se cobró en otra
 * moneda**: el panel manda lo que el dueño escribió —los bolívares y la tasa—
 * y el SERVIDOR deriva el USD con `usdDesdeMoneda`. Es la misma regla que
 * sostiene `costAtPublish` en la tienda y el monto de una recepción: un
 * número de plata que viaja en el cuerpo es un número que cualquiera elige.
 *
 * Son DOS formas y el refine las mantiene separadas:
 * - **En USD**: `amount`, y ninguno de los tres campos de moneda.
 * - **En otra moneda**: `currencyLabel` + `rate` + `amountForeign`, y
 *   `amount` PROHIBIDO. Prohibirlo (en vez de ignorarlo) es lo que convierte
 *   un intento de mandarlo en un 400 visible y no en un dato descartado en
 *   silencio.
 */
const PaymentFields = z.object({
  date: FECHA,
  confirmoConciliacion: CONFIRMO_CONCILIACION,
  /** USD. Solo cuando se cobró en dólares. */
  amount: z.number().positive('El abono debe ser mayor que 0').optional(),
  note: z.string().optional().nullable(),
  /** Nombre de la tasa con la que se cobró, p. ej. "BCV Euro". */
  currencyLabel: z.string().min(1).max(60).optional(),
  /** Unidades de esa moneda por 1 USD. La ESCRIBE el dueño: puede no ser la vigente. */
  rate: z.number().positive('La tasa tiene que ser mayor que 0').optional(),
  /** Lo que pagó el cliente EN ESA MONEDA, tal cual se escribió. */
  amountForeign: z.number().positive('El abono debe ser mayor que 0').optional(),
});

export const PaymentCreateSchema = PaymentFields.superRefine((v, ctx) => {
  const enMoneda = v.currencyLabel != null || v.rate != null || v.amountForeign != null;
  if (!enMoneda) {
    if (v.amount == null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['amount'],
        message: 'El abono debe ser mayor que 0',
      });
    }
    return;
  }
  for (const campo of ['currencyLabel', 'rate', 'amountForeign'] as const) {
    if (v[campo] == null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [campo],
        message: 'Para cobrar en otra moneda hacen falta la moneda, la tasa y el monto',
      });
    }
  }
  if (v.amount != null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['amount'],
      message: 'El monto en USD lo calcula el servidor con la tasa: no lo mandes',
    });
  }
});
export type PaymentCreateDto = z.infer<typeof PaymentCreateSchema>;

// ----- Productos (piezas costeadas reutilizables, Fase 4) -----




// ----- Finanzas: ventas, gastos, compras de filamento -----

/**
 * COUNTER = mostrador. ENCARGO = el historial semanal de encargos del Excel (sin
 * detalle): se LEE y se edita, pero ya no se crea (ver `SaleKindNuevaSchema`).
 */
export const SaleKindSchema = z.enum(['COUNTER', 'ENCARGO']);
export type SaleKindDto = z.infer<typeof SaleKindSchema>;

/**
 * Encargo = pedido (decisión del dueño, 2026-09-14, shared 0.16.0). Un encargo se
 * registra SOLO como pedido, con cliente, abonos y saldo. Una venta ENCARGO nueva
 * sumaría el mismo dinero dos veces a los ingresos (ventas + abonos), así que al
 * crear o editar una venta el tipo solo puede ser mostrador.
 * Regresión: `sale.spec.ts` (shared) y `sales.controller.spec.ts` (api).
 */
const SaleKindNuevaSchema = SaleKindSchema.refine((k) => k === 'COUNTER', {
  message: 'Los encargos se registran en Encargos, con su cliente y sus abonos, no como venta.',
});

export const SaleCreateSchema = z.object({
  date: FECHA,
  confirmoConciliacion: CONFIRMO_CONCILIACION,
  amount: z.number().min(0, 'El monto no puede ser negativo'),
  kind: SaleKindNuevaSchema.default('COUNTER'),
  clientId: z.string().optional().nullable(),
  quoteId: z.string().optional().nullable(),
  note: z.string().optional().nullable(),
  /** Atribución de publicidad (null = sin atribuir). */
  originChannel: AttributionChannelSchema.optional().nullable(),
  campaignId: z.string().optional().nullable(),
});
export type SaleCreateDto = z.infer<typeof SaleCreateSchema>;

export const SaleUpdateSchema = SaleCreateSchema.partial();
export type SaleUpdateDto = z.infer<typeof SaleUpdateSchema>;


export const ExpenseCategorySchema = z.enum([
  'EQUIPMENT',
  'CONSUMABLE',
  'MAINTENANCE',
  'SHIPPING',
  'OTHER',
  'ADVERTISING',
  'DESIGN',
]);
export type ExpenseCategoryDto = z.infer<typeof ExpenseCategorySchema>;

export const ExpenseCreateSchema = z.object({
  date: FECHA,
  confirmoConciliacion: CONFIRMO_CONCILIACION,
  category: ExpenseCategorySchema.default('OTHER'),
  description: z.string().min(1, 'La descripción es obligatoria'),
  amount: z.number().min(0, 'El monto no puede ser negativo'),
  isInvestment: z.boolean().default(false),
  quantity: z.number().int().positive().optional().nullable(),
  endDate: FECHA_OPCIONAL,
  /**
   * A quién le compraste: un contacto del directorio con tipo "Proveedor".
   *
   * ⚠️ Hasta 2026-10-09 era una tabla aparte con su propia página. Ahora es un
   * contacto, así que el id se valida contra la organización: sin eso, el id
   * de otro negocio dejaría el nombre de SU contacto a la vista en Compras de
   * filamento y en el reporte de Excel.
   */
  providerId: z.string().optional().nullable(),
  /** Un proveedor que todavía no existe: se crea como contacto al guardar. */
  providerName: z.string().trim().min(1).optional().nullable(),
  // Enlace opcional al catálogo (solo uno debería venir).
  materialId: z.string().optional().nullable(),
  printerId: z.string().optional().nullable(),
  componentId: z.string().optional().nullable(),
  // Publicidad: enlazar el gasto a una campaña (categoría ADVERTISING).
  campaignId: z.string().optional().nullable(),
  // Bs congelado: si el gasto se pagó en otra moneda, se guarda la tasa y el
  // código con los que se registró (el `amount` SIEMPRE queda en USD base).
  rate: z.number().positive().optional().nullable(),
  currencyCode: z.string().length(3).optional().nullable(),
  /** QUIÉN lo pagó. `null` = la caja del negocio, y entonces no se le debe a nadie. */
  counterpartyId: z.string().min(1).optional().nullable(),
  /**
   * RECARGA (sin carrete) o rollo CON CARRETE. Solo tiene sentido comprando
   * filamento; en un gasto de otra cosa se ignora.
   *
   * ⚠️ **Los TRES valores significan cosas distintas y `null` NO es "con
   * carrete"**: `null` es *no se registró*. Es la lección del 2026-10-19, donde
   * `paidBy` nació con `DEFAULT 'BUSINESS'` y 71 gastos quedaron diciendo que
   * los pagó el negocio sin que nadie lo decidiera. Un default no es un dato.
   *
   * ⚠️ **Va en la COMPRA y no en la ficha**, y está medido: la ficha
   * `PLA Basic Bambu Lab Blanco` tiene dos compras, una normal y una recarga.
   * En la ficha, el campo tendría que mentir sobre una de las dos.
   */
  isRefill: z.boolean().optional().nullable(),
});
export type ExpenseCreateDto = z.infer<typeof ExpenseCreateSchema>;

export const ExpenseUpdateSchema = ExpenseCreateSchema.partial();
export type ExpenseUpdateDto = z.infer<typeof ExpenseUpdateSchema>;

/** Registrar un gasto que crea/actualiza su definición de catálogo en una sola
 *  operación atómica (server-side $transaction). `data` se re-valida en el
 *  servidor con el schema del `kind`. */
export const ExpenseLinkKindSchema = z.enum(['material', 'printer', 'component']);
export type ExpenseLinkKind = z.infer<typeof ExpenseLinkKindSchema>;

export const ExpenseWithDefinitionSchema = z.object({
  confirmoConciliacion: CONFIRMO_CONCILIACION,
  expense: z.object({
    date: FECHA,
    amount: z.number().min(0, 'El monto no puede ser negativo'),
    category: ExpenseCategorySchema,
    description: z.string().min(1, 'La descripción es obligatoria'),
    isInvestment: z.boolean().default(false),
    quantity: z.number().int().positive().nullable().optional(),
    providerId: z.string().nullable().optional(),
    providerName: z.string().trim().min(1).optional().nullable(),
    counterpartyId: z.string().min(1).optional().nullable(),
    /** Recarga o con carrete. Ver `ExpenseCreateSchema.isRefill`. */
    isRefill: z.boolean().optional().nullable(),
  }),
  link: z.object({
    kind: ExpenseLinkKindSchema,
    mode: z.enum(['new', 'existing']),
    id: z.string().nullable().optional(),
    data: z.record(z.unknown()).nullable().optional(),
    referenceField: z.string().nullable().optional(),
    referenceValue: z.number().nullable().optional(),
  }),
});
export type ExpenseWithDefinitionDto = z.infer<typeof ExpenseWithDefinitionSchema>;

// ---------- Deuda (préstamos) ----------

export const PaymentFrequencySchema = z.enum(['WEEKLY', 'BIWEEKLY', 'MONTHLY']);

export const LoanCreateSchema = z.object({
  name: z.string().min(1, 'Ponle un nombre al préstamo'),
  principal: z.number().positive('El capital tiene que ser mayor que cero'),
  /**
   * La cuota OBJETIVO, en la frecuencia de abajo. Es lo que el dueño se propone
   * pagar y lo que el punto de equilibrio le va a exigir cubrir; no es una
   * promesa al acreedor ni un promedio observado.
   */
  monthlyPayment: z.number().min(0).default(0),
  paymentFrequency: PaymentFrequencySchema.default('MONTHLY'),
  /** QUIÉN prestó la plata. `name` es el concepto de la deuda, no el acreedor. */
  counterpartyId: z.string().min(1).optional().nullable(),
  /** Qué se financió, en palabras del dueño. */
  concept: z.string().optional().nullable(),
  /**
   * ⚠️ Las tres van con `FECHA_OPCIONAL`: siguen siendo opcionales —el panel
   * manda `nextDueDate || null` y `closedAt: todayKey()` al cerrar— pero el día
   * tiene que existir. `nextDueDate` es el caso que más duele: corrido al mes
   * siguiente es un **compromiso mal fechado**, y la pantalla Deuda lo muestra
   * tal cual como el próximo vencimiento.
   */
  startDate: FECHA_OPCIONAL,
  /**
   * Solo si el dueño la sabe. **No se calcula a partir de la frecuencia**: sin
   * calendario pactado, una fecha inventada se lee como un compromiso.
   */
  nextDueDate: FECHA_OPCIONAL,
  /** Fecha en que se terminó de pagar; null = abierto. */
  closedAt: FECHA_OPCIONAL,
  notes: z.string().optional().nullable(),
  /** El equipo que se compró con el préstamo, si fue para uno. */
  printerId: z.string().optional().nullable(),
});
export type LoanCreateDto = z.infer<typeof LoanCreateSchema>;

export const LoanUpdateSchema = LoanCreateSchema.partial();
export type LoanUpdateDto = z.infer<typeof LoanUpdateSchema>;

export const LoanPaymentCreateSchema = z.object({
  date: FECHA,
  confirmoConciliacion: CONFIRMO_CONCILIACION,
  amount: z.number().positive('El pago tiene que ser mayor que cero'),
  /** Referencia bancaria o lo que sirva para reconciliar después. */
  reference: z.string().optional().nullable(),
  /** QUIÉN aportó la plata. `null` = la caja del negocio. */
  counterpartyId: z.string().min(1).optional().nullable(),
  /** De qué cuenta salió, si se sabe. */
  accountId: z.string().min(1).optional().nullable(),
  /**
   * ⚠️ Si lo pagó una persona de su bolsillo, **¿el negocio se lo debe?**
   *
   * No se asume. Hasta hoy el default de la base era `true` y todo pago del
   * propietario generaba obligación sin que nadie lo decidiera; el pedido es
   * explícito en que esto se indica. Solo significa algo cuando hay
   * `counterpartyId`: si pagó la caja, no hay a quién deberle.
   */
  generatesDebt: z.boolean().default(true),
});
export type LoanPaymentCreateDto = z.infer<typeof LoanPaymentCreateSchema>;

/** Anular NO borra: el pago queda en el historial y el saldo se recalcula. */
export const LoanPaymentVoidSchema = z.object({
  reason: z.string().trim().min(1, 'Di por qué se anula').max(200),
  confirmoConciliacion: CONFIRMO_CONCILIACION,
});
export type LoanPaymentVoidDto = z.infer<typeof LoanPaymentVoidSchema>;

// ---------- Caja ----------

// `FECHA` y `FECHA_OPCIONAL` se declaran ARRIBA DE TODO (ver su comentario):
// son `const`, y los schemas de ventas, gastos, abonos y compras —declarados
// antes que esta sección— también las usan.

/** Plata PURA entre el bolsillo de la contraparte y la caja (no es un gasto). */
export const OwnerMovementCreateSchema = z.object({
  date: FECHA,
  confirmoConciliacion: CONFIRMO_CONCILIACION,
  kind: z.enum(['CONTRIBUTION', 'WITHDRAWAL']),
  amount: z.number().positive('El monto tiene que ser mayor que cero'),
  concept: z.string().trim().min(1, 'Falta el concepto'),
  /** A quién. Si no viene, la contraparte por defecto de la organización. */
  counterpartyId: z.string().min(1).optional(),
  /** Un aporte con `false` es CAPITAL: sube la caja y no genera deuda. */
  refundable: z.boolean().default(true),
  note: z.string().optional().nullable(),
});
export type OwnerMovementCreateDto = z.infer<typeof OwnerMovementCreateSchema>;

/**
 * CONCILIACIÓN. Solo entra lo CONTADO; todo lo derivado (`expectedUsd`,
 * `differenceUsd`, `totalUsd`, `status`) lo pone el servidor. Si viajara en el
 * cuerpo, cualquiera declararía su caja cuadrada.
 */
export const CashReconciliationUpsertSchema = z
  .object({
    accountId: z.string().min(1, 'Falta la cuenta'),
    date: FECHA,
    totalAmount: z.number().min(0, 'El total no puede ser negativo'),
    personalAmount: z.number().min(0, 'Lo personal no puede ser negativo').default(0),
    currency: z.string().length(3).default('USD'),
    rate: z.number().positive().optional().nullable(),
    note: z.string().optional().nullable(),
  })
  .refine((v) => v.currency === 'USD' || (v.rate ?? 0) > 0, {
    message: 'Una cuenta que no es USD necesita la tasa del día',
    path: ['rate'],
  });
export type CashReconciliationUpsertDto = z.infer<typeof CashReconciliationUpsertSchema>;

/**
 * El origen de una obligación, cerrado en tiempo de ejecución.
 *
 * ⚠️ Se construye desde `OBLIGATION_SOURCES` (el motor) a propósito: si fuera
 * un `z.enum([...])` escrito a mano, agregar un origen al motor dejaría este
 * enum viejo y la deuda nueva sería inelegible con un 400 que nadie entiende.
 */
export const ObligationSourceSchema = z.enum(OBLIGATION_SOURCES);
export type ObligationSourceDto = z.infer<typeof ObligationSourceSchema>;

/**
 * LA DEUDA DESTINO del faltante: contra cuál de las obligaciones de la
 * contraparte se aplica, en vez de repartirlo por el orden configurado.
 *
 * ⚠️ Van los DOS campos. `sourceId` solo alcanzaría hoy porque los cuid de
 * tablas distintas no chocan, pero eso es un detalle del generador de ids, no
 * una garantía del contrato: con el origen explícito, un id de gasto no puede
 * hacerse pasar por una cuota.
 *
 * ⚠️ Acá NO se valida que la deuda exista ni que sea de esta organización.
 * Eso se cierra en el servidor contra la lista DERIVADA de obligaciones (ver
 * `applyPayment`); un chequeo por id contra la base sería un camino paralelo y
 * reabriría el IDOR que esa derivación evita.
 */
const DEUDA_DESTINO = {
  targetSource: ObligationSourceSchema.optional().nullable(),
  targetSourceId: z.string().trim().min(1).optional().nullable(),
};

/** O vienen los dos o no viene ninguno: con uno solo no se identifica nada. */
const destinoCompleto = (v: { targetSource?: unknown; targetSourceId?: unknown }) =>
  (v.targetSource == null) === (v.targetSourceId == null);

const DESTINO_INCOMPLETO =
  'La deuda destino necesita su origen y su id: con uno solo no se identifica';

/** Al confirmar: el dueño puede explicar el descuadre en vez de atribuirlo. */
export const CashReconciliationConfirmSchema = z
  .object({
    explanation: z.string().trim().min(1).optional().nullable(),
    /** `false` salta el ajuste automático aunque la cuenta lo tenga activado. */
    attributeShortfall: z.boolean().default(true),
    ...DEUDA_DESTINO,
  })
  .refine(destinoCompleto, {
    message: DESTINO_INCOMPLETO,
    path: ['targetSourceId'],
  })
  // Elegir una deuda y a la vez pedir que no se atribuya es contradictorio, y
  // la contradicción se resolvería en silencio a favor de no hacer nada.
  .refine((v) => v.targetSource == null || v.attributeShortfall, {
    message: 'Para elegir una deuda destino hay que atribuir el faltante',
    path: ['targetSource'],
  });
export type CashReconciliationConfirmDto = z.infer<typeof CashReconciliationConfirmSchema>;

/**
 * La query de `GET /cash/reconciliations/:id/plan`: el mismo destino, suelto,
 * para previsualizar el reparto sin escribir nada. Sin destino previsualiza el
 * reparto por el orden configurado, que es lo que haría `confirm()` hoy.
 */
export const CashShortfallPlanQuerySchema = z
  .object({ ...DEUDA_DESTINO })
  .refine(destinoCompleto, {
    message: DESTINO_INCOMPLETO,
    path: ['targetSourceId'],
  });
export type CashShortfallPlanQueryDto = z.infer<typeof CashShortfallPlanQuerySchema>;

/**
 * La query de `GET /cash/balance`: el saldo del negocio HASTA ese día.
 *
 * ⚠️ La fecha es OBLIGATORIA. Faltarla no puede caer en "toda la historia":
 * ese número parece bueno, así que miente en silencio en vez de avisar.
 *
 * Que el día EXISTA lo garantiza `FECHA` desde el 2026-10-10 (antes el refine
 * vivía acá suelto, y sus gemelas de escritura quedaban abiertas). El motivo
 * sigue valiendo: `2026-13-01` pasa cualquier regex de AAAA-MM-DD y, como el
 * recorte del motor compara TEXTO (`fecha <= hasta`), deja entrar todo 2026 —
 * el saldo "hasta esa fecha" vuelve a ser el saldo entero.
 */
export const CashBalanceQuerySchema = z.object({
  at: FECHA,
});
export type CashBalanceQueryDto = z.infer<typeof CashBalanceQuerySchema>;

/** Una contraparte: el dueño, un socio o un prestamista externo. */
export const CounterpartyUpsertSchema = z.object({
  name: z.string().trim().min(1, 'Falta el nombre').max(80),
  kind: z.enum(['OWNER', 'PARTNER', 'EXTERNAL_LENDER']),
  active: z.boolean().default(true),
  notes: z.string().trim().max(500).optional().nullable(),
});
export type CounterpartyUpsertDto = z.infer<typeof CounterpartyUpsertSchema>;

/** Dónde vive la plata. */
export const CashAccountUpsertSchema = z
  .object({
    name: z.string().trim().min(1, 'Falta el nombre').max(80),
    kind: z.enum(['EXCHANGE', 'BANK', 'CASH', 'WALLET', 'OTHER']),
    currency: z
      .string()
      .length(3, 'Código de moneda de 3 letras (ISO 4217)')
      .transform((s) => s.toUpperCase()),
    /** La cuenta mezcla plata del negocio con la personal de alguien. */
    shared: z.boolean().default(false),
    sharedWithId: z.string().min(1).optional().nullable(),
    /** Al confirmar, un faltante se registra como salida hacia `sharedWith`. */
    autoAttributeShortfall: z.boolean().default(false),
    active: z.boolean().default(true),
  })
  .refine((v) => !v.shared || !!v.sharedWithId, {
    message: 'Di con quién se comparte la cuenta',
    path: ['sharedWithId'],
  })
  .refine((v) => !v.autoAttributeShortfall || v.shared, {
    message: 'La atribución automática solo aplica a una cuenta compartida',
    path: ['autoAttributeShortfall'],
  });
export type CashAccountUpsertDto = z.infer<typeof CashAccountUpsertSchema>;

/**
 * Las líneas de "De dónde sale el saldo", como parámetro de ruta de
 * `GET /cash/breakdown/:category`.
 *
 * ⚠️ Tiene que coincidir EXACTAMENTE con `CashCategory` de `calc/cash.ts`. Son
 * dos declaraciones del mismo conjunto porque una es tipo (se borra al
 * compilar) y la otra es validación en tiempo de ejecución, que es lo único
 * que frena una categoría inventada. El test `cash-category.spec.ts` las ancla
 * contra `CASH_SIGN`: agregar una línea a la caja y olvidarse de este enum
 * rompe ese test en vez de devolver un desplegable vacío.
 */
export const CashCategorySchema = z.enum([
  'collected',
  'expenses',
  'filament',
  'equipment',
  'consumables',
  'supplierAdvances',
  'contributionsRefundable',
  'contributionsCapital',
  'debtRepayments',
  'ownerDraws',
  'loanPayments',
]);
export type CashCategoryDto = z.infer<typeof CashCategorySchema>;

// ---------- Metas mensuales ----------

export const GoalUpsertSchema = z.object({
  /** El mes, como `AAAA-MM`. */
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'El mes va como AAAA-MM (ej. 2026-09)'),
  salesTarget: z.number().min(0).default(0),
  ordersTarget: z.number().int().min(0).default(0),
  newClientsTarget: z.number().int().min(0).default(0),
  notes: z.string().optional().nullable(),
});
export type GoalUpsertDto = z.infer<typeof GoalUpsertSchema>;

/**
 * Qué se le pide a `GET /goals/suggestion`.
 *
 * ⚠️ El enum de crecimiento se **deriva de `GROWTH_LEVELS`**, no se escribe
 * aparte: dos listas del mismo conjunto terminan divergiendo, y el porcentaje
 * que se muestra dejaría de ser el que se aplica.
 */
export const GrowthLevelSchema = z.enum(
  Object.keys(GROWTH_LEVELS) as [GrowthLevel, ...GrowthLevel[]],
);

export const GoalSuggestionQuerySchema = z.object({
  /** El mes que se está cargando, como `AAAA-MM`. */
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'El mes va como AAAA-MM (ej. 2026-09)'),
  growth: GrowthLevelSchema.optional(),
});
export type GoalSuggestionQueryDto = z.infer<typeof GoalSuggestionQuerySchema>;

// ---------- Lectura mensual del contador de una impresora ----------

export const PrinterReadingUpsertSchema = z.object({
  printerId: z.string().min(1),
  /** El mes, como `AAAA-MM`. */
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'El mes va como AAAA-MM (ej. 2026-09)'),
  /** Horas ACUMULADAS que muestra la máquina, no las del mes. */
  hours: z.number().min(0),
  note: z.string().optional().nullable(),
});
export type PrinterReadingUpsertDto = z.infer<typeof PrinterReadingUpsertSchema>;

// ----- Facturas de compra (filamento e impresoras) -----

/** Qué ficha nace cuando la línea pide algo que todavía no está en el catálogo. */
/**
 * QUÉ nace al recibir una línea que pide algo que todavía no tienes.
 *
 * ⚠️ `COMPONENT` entró el 2026-10-20 con una factura real que traía una placa
 * de impresión. Sin él, las únicas salidas eran dejar la línea fuera —y la
 * deuda con el proveedor quedaba $40 corta— o cargarla como filamento, que
 * mete un "rollo" de $40 en el precio por tipo de la calculadora.
 */
export const NuevoTipoSchema = z.enum(['MATERIAL', 'PRINTER', 'COMPONENT']);
export type NuevoTipo = z.infer<typeof NuevoTipoSchema>;

/**
 * EL TOPE DE UN MONTO EN USD DE UNA COMPRA: lo que entra en `Decimal(12,4)`,
 * la columna de los precios de línea, del envío y del monto del gasto.
 *
 * ⚠️ **No es una regla de negocio, es el tamaño de la columna.** Sin esto, un
 * número que no entra llegaba hasta Postgres, que rechazaba la escritura, y el
 * cliente recibía un 500 sin decir qué campo estaba mal. Con el tope es un 400
 * que lo dice.
 */
export const MONTO_MAXIMO_DE_COMPRA = 99_999_999.9999;
/** Lo mismo para lo pagado en OTRA moneda: `Decimal(14,4)` (hay monedas de muchos ceros). */
export const MONTO_MAXIMO_EN_MONEDA = 9_999_999_999.9999;
export const MENSAJE_MONTO_DEMASIADO_GRANDE = 'El monto es demasiado grande: no entra en la base. Revisa los ceros';

/**
 * Una línea: qué se pidió, cuánto y a cuánto.
 *
 * ⚠️ **`materialId`, `printerId` y `nombreNuevo` son EXCLUYENTES.** Dos a la
 * vez haría una línea que es dos cosas; ninguna, una línea que no es nada y
 * que al recibirla no sabría qué meter al inventario. El `refine` lo frena acá
 * y no en el servicio, para que el 400 llegue antes de tocar la base.
 *
 * ⚠️ **Y "algo nuevo" tiene que decir QUÉ es** (`nuevoTipo`). Una impresora
 * nueva es, por definición, la que no está en el catálogo: encargar una te
 * creaba un ROLLO con su nombre, porque la recepción solo sabía crear
 * filamento. Las dos mitades de la regla son necesarias: exigirlo con
 * `nombreNuevo` y **prohibirlo sin él**, o una línea del catálogo podría
 * declarar un tipo que contradice a su propia ficha.
 */
export const PurchaseInvoiceLineSchema = z
  .object({
    materialId: z.string().min(1).optional().nullable(),
    printerId: z.string().min(1).optional().nullable(),
    /**
     * Un insumo que YA existe. Sin esto, volver a comprar la misma placa
     * obligaba a cargarla como "nueva" otra vez y nacía una ficha duplicada:
     * la misma asimetría que el filamento y la impresora no tienen.
     */
    componentId: z.string().min(1).optional().nullable(),
    /** Para una ficha que todavía no existe: nace al recibir la compra. */
    nombreNuevo: z.string().trim().min(1).optional().nullable(),
    /** Qué nace al recibir: obligatorio con `nombreNuevo`, prohibido sin él. */
    nuevoTipo: NuevoTipoSchema.optional().nullable(),
    /**
     * MARCA, TIPO Y COLOR de la ficha de filamento que va a nacer.
     *
     * ⚠️ **`nuevoTipoFilamento` NO es `nuevoTipo`**: aquel dice qué CLASE de
     * ficha nace (filamento / impresora / insumo), este es el tipo del material
     * ("PLA Basic", "PETG"). Se parecen y significan cosas distintas.
     *
     * ⚠️ **El tipo es OBLIGATORIO para un filamento nuevo** (ver el `refine` de
     * abajo). Dejarlo opcional lo habría dejado vacío por omisión, y una ficha
     * sin tipo queda FUERA del precio de cotización —`preciosPorTipo` hace
     * `if (!type) continue`—: la calculadora cotizaría sin contar lo que te
     * costó ese rollo, sin avisar. La marca y el color sí son opcionales:
     * molestan menos vacíos y no rompen ninguna cuenta.
     */
    nuevaMarca: z.string().trim().min(1).optional().nullable(),
    nuevoTipoFilamento: z.string().trim().min(1).optional().nullable(),
    nuevoColor: z.string().trim().min(1).optional().nullable(),
    quantity: z.number().int().positive('Pide al menos uno'),
    /**
     * El precio NETO por unidad, cuando no hay descuento.
     *
     * ⚠️ **Con `listPrice` este campo se IGNORA**: el neto lo calcula el
     * servidor (`precioDeLineaDeCompra`). Es opcional solo por eso; sin precio
     * de lista sigue siendo obligatorio (ver el `refine` de abajo).
     */
    unitPrice: z.number().min(0, 'El precio no puede ser negativo').max(MONTO_MAXIMO_DE_COMPRA, MENSAJE_MONTO_DEMASIADO_GRANDE).optional(),
    /**
     * DESCUENTO POR LÍNEA (fase 3, 2026-11-28): el precio de LISTA por unidad y
     * el descuento, en dólares (`AMOUNT`) o en porcentaje (`PERCENT`, en puntos:
     * 20 = 20 %). Lo que cuesta y lo que entra al inventario es el NETO.
     */
    listPrice: z
      .number()
      .min(0, 'El precio de lista no puede ser negativo')
      .max(MONTO_MAXIMO_DE_COMPRA, MENSAJE_MONTO_DEMASIADO_GRANDE)
      .optional()
      .nullable(),
    discountType: z.enum(TIPOS_DE_DESCUENTO).optional().nullable(),
    discountValue: z
      .number()
      .min(0, 'El descuento no puede ser negativo')
      .max(MONTO_MAXIMO_DE_COMPRA, MENSAJE_MONTO_DEMASIADO_GRANDE)
      .optional()
      .nullable(),
    /**
     * RECARGA (sin carrete) o rollo CON CARRETE, dicho por el proveedor.
     *
     * ⚠️ **Va en la LÍNEA porque es donde la factura lo dice** ("PLA Basic
     * Magenta · refill", "PLA Silk+ Candy Red · con spool") y porque el gasto
     * recién existe al recibir. Sin esto, un rollo que entra por factura no se
     * podía marcar NUNCA: el gasto nacido de una factura no se corrige ni desde
     * Gastos ni desde Compras de filamento. `receive()` lo copia al gasto.
     *
     * ⚠️ `null` = no se registró, NO "con carrete". Ver `ExpenseCreateSchema`.
     */
    isRefill: z.boolean().optional().nullable(),
  })
  .refine(
    (l) => [l.materialId, l.printerId, l.componentId, l.nombreNuevo].filter(Boolean).length === 1,
    'Cada línea es un filamento, una impresora, un insumo o algo nuevo con su nombre: una sola cosa',
  )
  .refine(
    (l) => !!l.nombreNuevo === !!l.nuevoTipo,
    'Si pides algo que todavía no tienes, di si es filamento, impresora o insumo: la ficha nace al recibirlo',
  )
  /**
   * ⚠️ **Un filamento nuevo SIN tipo no entra.** Es la guarda que impide que la
   * ficha nazca muda: sin tipo queda fuera de `preciosPorTipo` y la calculadora
   * cotiza sin contar lo que costó ese rollo — un desfase que no se ve. Cuando
   * cargas la factura ya sabes qué pediste, así que no es una molestia: es el
   * único momento en que el dato está a mano.
   *
   * Solo para `MATERIAL`: una impresora o un insumo no tienen tipo de filamento.
   */
  .refine(
    (l) => !(l.nombreNuevo && l.nuevoTipo === 'MATERIAL') || !!l.nuevoTipoFilamento,
    'Di de qué tipo es el filamento nuevo (PLA Basic, PETG…): sin eso la calculadora no puede usarlo para cotizar',
  )
  /**
   * La otra mitad: marca, tipo y color describen una FICHA QUE NACE. En una
   * línea del catálogo contradecirían a la ficha que ya existe, y nadie sabría
   * cuál manda.
   */
  .refine(
    (l) => !!l.nombreNuevo || (!l.nuevaMarca && !l.nuevoTipoFilamento && !l.nuevoColor),
    'La marca, el tipo y el color describen la ficha que nace: en una línea del catálogo no van',
  )
  /**
   * EL PRECIO Y SU DESCUENTO. Cada regla con su mensaje, porque cada una dice
   * qué corregir:
   * - hace falta un precio (el de siempre o el de lista);
   * - tipo y valor del descuento van juntos, y solo con precio de lista;
   * - un porcentaje no pasa de 100;
   * - ⚠️ el NETO no puede ser negativo: un descuento en $ mayor que el precio
   *   es un error de dedo, y dejarlo pasar restaría del total de la factura.
   */
  .superRefine((l, ctx) => {
    const problema = (path: string, message: string) =>
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });

    if (l.listPrice == null && l.unitPrice == null) {
      problema('unitPrice', 'Falta el precio por unidad');
      return;
    }
    const conTipo = l.discountType != null;
    const conValor = l.discountValue != null;
    if (conTipo !== conValor) {
      problema(
        conTipo ? 'discountValue' : 'discountType',
        'El descuento lleva las dos cosas: si es en $ o en %, y cuánto',
      );
      return;
    }
    if (!conTipo) return;
    if (l.listPrice == null) {
      problema('listPrice', 'Para descontar hace falta el precio de lista: el descuento se aplica sobre él');
      return;
    }
    if (l.discountValue! < 0) return; // ya lo dice el `min(0)` del campo
    if (l.discountType === 'PERCENT' && l.discountValue! > 100) {
      problema('discountValue', 'Un descuento no puede ser de más de 100 %');
      return;
    }
    if (precioNetoConDescuento(l.listPrice, l.discountType!, l.discountValue!) < 0) {
      problema('discountValue', 'El descuento es mayor que el precio de lista: la línea quedaría en negativo');
    }
  });
export type PurchaseInvoiceLineDto = z.infer<typeof PurchaseInvoiceLineSchema>;

export const PurchaseInvoiceUpsertSchema = z.object({
  date: FECHA,
  supplierId: z.string().min(1).optional().nullable(),
  /** Cuándo se espera que llegue. Es una expectativa, no un compromiso. */
  expectedAt: FECHA_OPCIONAL,
  /**
   * El número que le puso EL PROVEEDOR a su factura o recibo ("A-001").
   *
   * ⚠️ **No es la identidad de la compra**: esa es `code`, el código propio,
   * y **no viaja en este DTO a propósito** — lo asigna el servidor. Si el
   * cliente pudiera mandarlo, podría pisar el correlativo de otra compra.
   */
  reference: z.string().trim().optional().nullable(),
  notes: z.string().trim().optional().nullable(),
  lines: z.array(PurchaseInvoiceLineSchema).min(1, 'Una factura sin líneas no compra nada'),
});
export type PurchaseInvoiceUpsertDto = z.infer<typeof PurchaseInvoiceUpsertSchema>;

/** El par foráneo del envío va COMPLETO: una moneda sin monto (o al revés) no se puede convertir. */
const parDeMonedaDelEnvio = (
  v: { extraChargesCurrencyLabel?: string | null; extraChargesForeign?: number | null },
  ctx: z.RefinementCtx,
) => {
  const conMoneda = v.extraChargesCurrencyLabel != null;
  if (conMoneda !== (v.extraChargesForeign != null)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [conMoneda ? 'extraChargesForeign' : 'extraChargesCurrencyLabel'],
      message: 'Para el envío en otra moneda hacen falta la moneda y lo pagado en ella',
    });
  }
};

/**
 * ENVÍO / OTROS CARGOS DE LA FACTURA (fase 3, tarea 6, 2026-11-28): en USD, o
 * en otra moneda con el NOMBRE de su tasa, igual que un abono.
 *
 * ⚠️ **La tasa NO viaja** (el schema la descarta) **y el USD que llegue con el
 * par foráneo se DESCARTA**: los resuelve el servidor con la tasa vigente de
 * ese nombre (`usdDesdeMoneda`). Si viajaran, quien tenga el token elegiría
 * cuánto vale el envío y, con él, el costo de todo lo que entra.
 *
 * Sin ningún campo (o con `extraCharges` en 0) = la factura no tiene envío.
 * El servidor lo reparte entre las líneas por su valor neto al RECIBIR, así
 * que **solo se puede fijar mientras no se recibió nada** (409 si no).
 */
export const PurchaseInvoiceExtraChargesSchema = z
  .object({
    extraCharges: z
      .number()
      .min(0, 'El envío no puede ser negativo')
      .max(MONTO_MAXIMO_DE_COMPRA, MENSAJE_MONTO_DEMASIADO_GRANDE)
      .optional()
      .nullable(),
    extraChargesCurrencyLabel: z.string().trim().min(1).optional().nullable(),
    extraChargesForeign: z
      .number()
      .positive('Lo pagado de envío en esa moneda tiene que ser mayor que cero')
      .max(MONTO_MAXIMO_EN_MONEDA, MENSAJE_MONTO_DEMASIADO_GRANDE)
      .optional()
      .nullable(),
  })
  .superRefine(parDeMonedaDelEnvio);
export type PurchaseInvoiceExtraChargesDto = z.infer<typeof PurchaseInvoiceExtraChargesSchema>;

/**
 * CARGAR una factura: lo de siempre MÁS su envío.
 *
 * ⚠️ **Corregir (`PurchaseInvoiceUpsertSchema`) NO lleva el envío**: lo
 * descarta. El envío se cambia por su propia puerta
 * (`PUT /purchase-invoices/:id/extra-charges`), que es la única que aplica la
 * regla «nada recibido todavía». Con dos puertas para el mismo dato habría que
 * cuidar la regla en las dos.
 */
export const PurchaseInvoiceCreateSchema = PurchaseInvoiceUpsertSchema.merge(
  PurchaseInvoiceExtraChargesSchema.innerType(),
).superRefine(parDeMonedaDelEnvio);
export type PurchaseInvoiceCreateDto = z.infer<typeof PurchaseInvoiceCreateSchema>;

/**
 * Un abono. **Esto es lo que mueve la caja** — salvo uno: ver
 * `tomadoDeFacturaId`.
 */
export const PurchaseInvoicePaymentSchema = z
  .object({
    date: FECHA,
    confirmoConciliacion: CONFIRMO_CONCILIACION,
    /**
     * En USD. ⚠️ **Opcional solo porque un abono en otra moneda NO lo trae**: el
     * servidor lo calcula con la tasa vigente y descarta el que llegue. Sin el
     * par foráneo sigue siendo obligatorio (ver el `superRefine`).
     */
    amount: z.number().positive('El abono tiene que ser mayor que cero').optional(),
    /**
     * PAGADO EN OTRA MONEDA: el NOMBRE de la tasa (su identidad; no la moneda,
     * porque puede haber dos tasas de la misma) y lo que se pagó en ella.
     * ⚠️ **La TASA no viaja**: la busca el servidor. Si viajara, quien tenga el
     * token elegiría cuánto vale lo que pagó.
     */
    currencyLabel: z.string().trim().min(1).optional().nullable(),
    amountForeign: z
      .number()
      .positive('Lo pagado en esa moneda tiene que ser mayor que cero')
      .optional()
      .nullable(),
    /** QUIÉN puso la plata. `null` = la caja del negocio. */
    counterpartyId: z.string().min(1).optional().nullable(),
    accountId: z.string().min(1).optional().nullable(),
    /** Si lo puso una contraparte: ¿se le devuelve o fue aporte? Solo se lee con contraparte. */
    refundable: z.boolean().optional(),
    note: z.string().trim().optional().nullable(),
    /**
     * TOMADO DEL SALDO A FAVOR: de qué factura del MISMO proveedor sale.
     *
     * ⚠️ Pagaste $100 de una factura de $85: esos $15 son plata tuya que el
     * proveedor te debe, y así se usan en el próximo pedido. **Este abono NO
     * mueve la caja**: la plata ya salió al pagar de más.
     *
     * El servidor valida que haya saldo, que sea de ESE proveedor y que no sea
     * la misma factura (`evaluarUsoDeSaldo`): acá no se puede, porque hace falta
     * el resto de las facturas.
     */
    tomadoDeFacturaId: z.string().min(1).optional().nullable(),
  })
  .refine(
    // ⚠️ Un abono tomado del saldo no sale de ningún bolsillo ni de ninguna
    // cuenta. Con contraparte, la Caja lo contaría como aporte y le quedaría
    // debiendo plata que nunca puso; con cuenta, diría que salió de un banco del
    // que no salió nada.
    (p) => !p.tomadoDeFacturaId || (!p.counterpartyId && !p.accountId),
    'Un abono tomado del saldo a favor no lo paga nadie ni sale de ninguna cuenta: esa plata ya salió cuando pagaste de más',
  )
  .refine(
    // ⚠️ El saldo a favor es un saldo DERIVADO en USD: no hubo un pago en otra
    // moneda que congelar, así que una tasa acá sería inventada. Mismo criterio
    // que la prohibición de arriba.
    (p) => !p.tomadoDeFacturaId || (p.currencyLabel == null && p.amountForeign == null),
    'Un abono tomado del saldo a favor no se paga en otra moneda: es un saldo en USD y no hubo pago que convertir',
  )
  .superRefine((p, ctx) => {
    const tieneMoneda = p.currencyLabel != null;
    const tieneMonto = p.amountForeign != null;
    // El par va COMPLETO: una moneda sin monto (o al revés) no se puede convertir.
    if (tieneMoneda !== tieneMonto) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [tieneMoneda ? 'amountForeign' : 'currencyLabel'],
        message: 'Para pagar en otra moneda hacen falta la moneda y lo pagado en ella',
      });
      return;
    }
    // En USD el monto es obligatorio; en otra moneda lo calcula el servidor.
    if (!tieneMoneda && p.amount == null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['amount'],
        message: 'El abono tiene que ser mayor que cero',
      });
    }
  });
export type PurchaseInvoicePaymentDto = z.infer<typeof PurchaseInvoicePaymentSchema>;

/** Anular pide motivo: un abono anulado sin explicación es un agujero. */
export const PurchaseVoidSchema = z.object({
  reason: z.string().trim().min(1, 'Di por qué se anula'),
  /**
   * EL SEGUNDO SÍ, pasados los 3 días desde que se cargó (2026-11-07).
   *
   * ⚠️ Es un candado BLANDO: con esto en `true` la anulación se hace igual. No
   * existe para impedirla —el error que se descubre al cuarto día es un caso
   * real— sino para que no sea un click más. Sin él, el servidor devuelve 400
   * y dice cuántos días pasaron.
   */
  confirmoFueraDePlazo: z.boolean().optional(),
  /** Anular un abono (o una factura con abonos) saca plata de la caja: ver `CONFIRMO_CONCILIACION`. */
  confirmoConciliacion: CONFIRMO_CONCILIACION,
});
export type PurchaseVoidDto = z.infer<typeof PurchaseVoidSchema>;

/**
 * Recibir parte de una línea: cuántos llegaron y **a cuánto**.
 *
 * ⚠️ El MONTO sigue sin viajar: sale de `cantidad × precio unitario`. Si lo
 * mandara el cliente, dos recepciones de la misma línea podrían sumar algo
 * distinto del total de la factura y nadie se enteraría.
 *
 * ⚠️ Lo que SÍ viaja ahora es el **precio** (`unitPrice`, opcional). Antes, si
 * el proveedor te cobraba otra cosa, había que corregir la línea **antes** de
 * recibir — y con algo ya recibido no se podía por ninguna puerta. Ahora la
 * línea guarda lo que PEDISTE y cada recepción lo que COSTÓ.
 */
export const PurchaseReceiveSchema = z.object({
  quantity: z.number().int().positive('¿Cuántos llegaron?'),
  /**
   * EL PRECIO QUE DE VERDAD TE COBRARON, por unidad, en ESTA entrega.
   *
   * ⚠️ **Opcional**: sin él se usa el de la línea, que es el caso normal
   * (llegó a lo pactado). Exigirlo obligaría a retipear el mismo número en
   * cada recepción, que es como se cuela un error de dedo en una cifra que
   * cambia el total de la factura.
   *
   * Cero se acepta —un rollo regalado es un dato verdadero—; negativo no: una
   * factura no es el lugar para una devolución.
   */
  unitPrice: z
    .number()
    .min(0, 'El precio no puede ser negativo')
    .max(MONTO_MAXIMO_DE_COMPRA, MENSAJE_MONTO_DEMASIADO_GRANDE)
    .optional()
    .nullable(),
  /** Cuándo llegó. Por defecto, hoy. */
  date: FECHA_OPCIONAL,
  /** Para una ficha que nace en esta recepción. */
  rollGrams: z.number().int().positive().optional().nullable(),
});
export type PurchaseReceiveDto = z.infer<typeof PurchaseReceiveSchema>;
