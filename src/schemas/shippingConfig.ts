import { z } from "zod";

/**
 * Permiso RBAC atómico requerido para configurar métodos y zonas de envío (RF-19 S12).
 * Constante segura para cliente y servidor; coincide con `shippingSeedService.ts`.
 */
export const SHIPPING_CONFIG_PERMISSION = "ecommerce.envios_configurar" as const;

/**
 * Mensajes exactos de validación exigidos por RF-19 S20 (Q9 — Exclusión de localidades).
 */
export const S20_ERR_EXCLUSION_ONLY_ON_PROVINCE =
  'Solo se pueden excluir localidades en una entrada "Toda la provincia".' as const;
export const S20_ERR_EXCLUDED_LOCALITY_INVALID =
  "La localidad excluida no es válida." as const;
export const S20_ERR_EXCLUDED_LOCALITY_WRONG_PROVINCE =
  "La localidad excluida no pertenece a la provincia de la entrada." as const;
export const S20_ERR_LOCALITY_INCLUDED_AND_EXCLUDED =
  "La localidad no puede estar incluida y excluida a la vez en el mismo método." as const;

/**
 * Mensajes exactos de validación de destino exigidos por RF-19 S18.
 */
export const S18_ERR_PROVINCE_REQUIRED = "Seleccioná una provincia." as const;
export const S18_ERR_PROVINCE_INVALID =
  "La provincia seleccionada no es válida." as const;
export const S18_ERR_LOCALITY_REQUIRED = "Seleccioná una localidad." as const;
export const S18_ERR_LOCALITY_INVALID =
  "La localidad seleccionada no es válida." as const;
export const S18_ERR_LOCALITY_WRONG_PROVINCE =
  "La localidad seleccionada no pertenece a la provincia elegida." as const;
export const S18_ERR_POSTAL_CODE_INVALID =
  "Ingresá un código postal válido: 4 dígitos (ej. 3600) o CPA (ej. P3600ABC)." as const;

/**
 * Mensajes de validación en confirmación de checkout (RF-19 Parte 4a).
 */
export const SHIPPING_PRICE_CHANGED_ERROR =
  "El costo de envío cambió. Revisá el nuevo importe antes de confirmar." as const;
export const SHIPPING_EXPECTED_COST_REQUIRED_ERROR =
  "Debés confirmar el costo de envío cotizado antes de finalizar el pedido." as const;
export const SHIPPING_METHOD_UNAVAILABLE_ERROR =
  "El método de envío seleccionado ya no está disponible para tu destino o importe actual. Volvé a cotizar y elegí otra opción." as const;

const ARGENTINA_POSTAL_CODE_REGEX = /^(\d{4}|[A-Z]\d{4}[A-Z]{3})$/;

export type PostalCodeValidationResult =
  | { valid: true; normalized: string }
  | { valid: false; error: typeof S18_ERR_POSTAL_CODE_INVALID };

/**
 * Normaliza (sin espacios, en mayúsculas) y valida formato de CP argentino
 * (4 dígitos o CPA: letra + 4 dígitos + 3 letras). Regla 4 y S18.
 */
export function normalizeAndValidatePostalCode(
  rawPostalCode: string | null | undefined
): PostalCodeValidationResult {
  if (typeof rawPostalCode !== "string") {
    return { valid: false, error: S18_ERR_POSTAL_CODE_INVALID };
  }
  const normalized = rawPostalCode.replace(/\s+/g, "").toUpperCase();
  if (!ARGENTINA_POSTAL_CODE_REGEX.test(normalized)) {
    return { valid: false, error: S18_ERR_POSTAL_CODE_INVALID };
  }
  return { valid: true, normalized };
}

/**
 * Extrae únicamente los 4 dígitos numéricos de un CP o CPA normalizado
 * (ej. "P3600ABC" -> "3600", "3600" -> "3600") para integraciones externas como Mercado Pago.
 */
export function extractFourDigitPostalCode(
  postalCode: string | null | undefined
): string | undefined {
  if (!postalCode) return undefined;
  const digits = postalCode.replace(/\D/g, "");
  if (digits.length >= 4) {
    return digits.slice(0, 4);
  }
  return undefined;
}

export const ShippingMethodTypeSchema = z.enum(["DOMICILIO", "RETIRO"]);
export type ShippingMethodTypeValue = z.infer<typeof ShippingMethodTypeSchema>;

export const ShippingZoneModeSchema = z.enum([
  "TODO_EL_PAIS",
  "PROVINCIA_LOCALIDAD",
]);
export type ShippingZoneModeValue = z.infer<typeof ShippingZoneModeSchema>;

export const ShippingZoneEntryInputKindSchema = z.enum([
  "PROVINCIA",
  "LOCALIDAD",
]);
export type ShippingZoneEntryInputKind = z.infer<
  typeof ShippingZoneEntryInputKindSchema
>;

function isValidTrackingUrlTemplate(value: string): boolean {
  if (!value.includes("{codigo}")) {
    return false;
  }
  const sampleUrl = value.replaceAll("{codigo}", "TEST123");
  try {
    const parsed = new URL(sampleUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const OptionalTrimmedNullableString = (maxLength: number, label: string) =>
  z
    .string()
    .max(maxLength, `${label} no puede superar los ${maxLength} caracteres.`)
    .optional()
    .nullable()
    .transform((val) => {
      if (val === undefined || val === null) return null;
      const trimmed = val.trim();
      return trimmed.length > 0 ? trimmed : null;
    });

export const ShippingZoneEntryInputSchema = z
  .object({
    kind: ShippingZoneEntryInputKindSchema,
    provinceId: z
      .string()
      .trim()
      .min(1, "Seleccioná una provincia del catálogo oficial."),
    localityId: z
      .string()
      .trim()
      .optional()
      .nullable()
      .transform((val) => {
        if (val === undefined || val === null) return null;
        return val.length > 0 ? val : null;
      }),
    excludedLocalityIds: z
      .array(z.string().trim().min(1, S20_ERR_EXCLUDED_LOCALITY_INVALID))
      .optional()
      .default([]),
  })
  .superRefine((entry, ctx) => {
    if (entry.kind !== "PROVINCIA" && entry.excludedLocalityIds.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["excludedLocalityIds"],
        message: S20_ERR_EXCLUSION_ONLY_ON_PROVINCE,
      });
    }

    if (entry.kind === "LOCALIDAD" && !entry.localityId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["localityId"],
        message: "Seleccioná una localidad del catálogo oficial.",
      });
    }

    if (entry.kind === "PROVINCIA" && entry.localityId !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["localityId"],
        message:
          'Una entrada "Toda la provincia" no debe especificar una localidad incluida.',
      });
    }
  });

export type ShippingZoneEntryInput = z.input<
  typeof ShippingZoneEntryInputSchema
>;
export type ParsedShippingZoneEntryInput = z.output<
  typeof ShippingZoneEntryInputSchema
>;

const ShippingMethodFieldsShape = {
  name: z
    .string()
    .trim()
    .min(2, "El nombre del método debe tener al menos 2 caracteres.")
    .max(120, "El nombre del método no puede superar los 120 caracteres."),
  description: OptionalTrimmedNullableString(500, "La descripción"),
  displayOrder: z
    .number({ invalid_type_error: "El orden debe ser un número entero." })
    .int("El orden debe ser un número entero.")
    .min(0, "El orden no puede ser negativo.")
    .optional(),
  type: ShippingMethodTypeSchema,
  price: z
    .number({ invalid_type_error: "El precio debe ser numérico." })
    .finite("El precio debe ser un número válido.")
    .min(0, "El precio no puede ser negativo."),
  estimatedDaysMin: z
    .number({ invalid_type_error: "La demora mínima debe ser un número entero." })
    .int("La demora mínima debe ser un número entero.")
    .min(0, "La demora mínima no puede ser negativa."),
  estimatedDaysMax: z
    .number({ invalid_type_error: "La demora máxima debe ser un número entero." })
    .int("La demora máxima debe ser un número entero.")
    .min(0, "La demora máxima no puede ser negativa."),
  minOrderAmount: z
    .number({ invalid_type_error: "El monto mínimo debe ser numérico." })
    .finite("El monto mínimo debe ser un número válido.")
    .min(0, "El monto mínimo no puede ser negativo.")
    .optional()
    .nullable()
    .transform((v) => (v === undefined ? null : v)),
  maxOrderAmount: z
    .number({ invalid_type_error: "El monto máximo debe ser numérico." })
    .finite("El monto máximo debe ser un número válido.")
    .min(0, "El monto máximo no puede ser negativo.")
    .optional()
    .nullable()
    .transform((v) => (v === undefined ? null : v)),
  freeShippingFromAmount: z
    .number({
      invalid_type_error: "El monto para envío gratis debe ser numérico.",
    })
    .finite("El monto para envío gratis debe ser un número válido.")
    .gt(0, "El monto para envío gratis debe ser mayor a 0.")
    .optional()
    .nullable()
    .transform((v) => (v === undefined ? null : v)),
  trackingUrlTemplate: OptionalTrimmedNullableString(
    500,
    "La URL de seguimiento"
  ).refine(
    (val) => val === null || isValidTrackingUrlTemplate(val),
    "La URL de seguimiento debe comenzar con http:// o https:// e incluir el marcador {codigo}."
  ),
  zoneMode: ShippingZoneModeSchema,
  zoneEntries: z.array(ShippingZoneEntryInputSchema).optional().default([]),
} as const;

interface ShippingMethodRefinementTarget {
  estimatedDaysMin: number;
  estimatedDaysMax: number;
  minOrderAmount: number | null;
  maxOrderAmount: number | null;
  zoneMode: ShippingZoneModeValue;
  zoneEntries: ParsedShippingZoneEntryInput[];
}

function applyShippingMethodRefinements(
  data: ShippingMethodRefinementTarget,
  ctx: z.RefinementCtx
): void {
  if (data.estimatedDaysMin > data.estimatedDaysMax) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["estimatedDaysMax"],
      message: "La demora máxima no puede ser menor a la demora mínima.",
    });
  }

  if (
    data.minOrderAmount !== null &&
    data.maxOrderAmount !== null &&
    data.minOrderAmount > data.maxOrderAmount
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["maxOrderAmount"],
      message: "El monto mínimo no puede ser mayor al monto máximo.",
    });
  }

  if (data.zoneMode === "TODO_EL_PAIS" && data.zoneEntries.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["zoneEntries"],
      message:
        'Un método configurado como "Todo el país" no debe incluir entradas de provincia o localidad.',
    });
  }

  if (
    data.zoneMode === "PROVINCIA_LOCALIDAD" &&
    data.zoneEntries.length === 0
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["zoneEntries"],
      message:
        "Agregá al menos una provincia o localidad para este modo de zona.",
    });
  }

  if (data.zoneMode === "PROVINCIA_LOCALIDAD") {
    const seenProvinces = new Set<string>();
    const includedLocalities = new Set<string>();
    const excludedLocalities = new Set<string>();

    for (let i = 0; i < data.zoneEntries.length; i++) {
      const entry = data.zoneEntries[i]!;
      if (entry.kind === "PROVINCIA") {
        if (seenProvinces.has(entry.provinceId)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["zoneEntries", i, "provinceId"],
            message:
              'No podés repetir la misma provincia como entrada "Toda la provincia" en el mismo método.',
          });
        }
        seenProvinces.add(entry.provinceId);

        for (const excludedId of entry.excludedLocalityIds) {
          excludedLocalities.add(excludedId);
        }
      } else if (entry.localityId) {
        if (includedLocalities.has(entry.localityId)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["zoneEntries", i, "localityId"],
            message:
              "No podés repetir la misma localidad en el mismo método.",
          });
        }
        includedLocalities.add(entry.localityId);
      }
    }

    // S20 regla #4: prohibir que la misma localidad esté incluida y excluida en el mismo método
    for (const localityId of includedLocalities) {
      if (excludedLocalities.has(localityId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["zoneEntries"],
          message: S20_ERR_LOCALITY_INCLUDED_AND_EXCLUDED,
        });
        break;
      }
    }
  }
}

export const ShippingMethodInputSchema = z
  .object({
    ...ShippingMethodFieldsShape,
    active: z.boolean().optional().default(true),
  })
  .superRefine(applyShippingMethodRefinements);

export type CreateShippingMethodInput = z.input<typeof ShippingMethodInputSchema>;
export type ParsedCreateShippingMethodInput = z.output<
  typeof ShippingMethodInputSchema
>;

/**
 * En edición, `active` NO tiene default(true): si se omite, el servicio conserva
 * el estado actual del método (igual que `displayOrder`).
 */
export const UpdateShippingMethodSchema = z
  .object({
    id: z.string().uuid("El identificador del método de envío es inválido."),
    ...ShippingMethodFieldsShape,
    active: z.boolean().optional(),
  })
  .superRefine(applyShippingMethodRefinements);
export type UpdateShippingMethodInput = z.input<typeof UpdateShippingMethodSchema>;

export const ToggleShippingMethodActiveSchema = z.object({
  id: z.string().uuid("El identificador del método de envío es inválido."),
  active: z.boolean(),
});
export type ToggleShippingMethodActiveInput = z.infer<
  typeof ToggleShippingMethodActiveSchema
>;

export const DeleteShippingMethodSchema = z.object({
  id: z.string().uuid("El identificador del método de envío es inválido."),
});
export type DeleteShippingMethodInput = z.infer<typeof DeleteShippingMethodSchema>;

export const ReorderShippingMethodsSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().uuid("El identificador del método de envío es inválido."),
        displayOrder: z
          .number({ invalid_type_error: "El orden debe ser un número entero." })
          .int("El orden debe ser un número entero.")
          .min(0, "El orden no puede ser negativo."),
      })
    )
    .min(1, "Debés indicar al menos un método para reordenar."),
});
export type ReorderShippingMethodsInput = z.infer<
  typeof ReorderShippingMethodsSchema
>;

export const ListGeorefLocalitiesSchema = z.object({
  provinceId: z
    .string()
    .trim()
    .min(1, "Seleccioná una provincia para consultar sus localidades."),
});
export type ListGeorefLocalitiesInput = z.infer<typeof ListGeorefLocalitiesSchema>;

// =========================================================================
// TIPOS SERIALIZADOS PARA CLIENTE Y VISTA PREVIA DE ZONAS
// =========================================================================

export interface GeorefProvinceOption {
  id: string;
  name: string;
  fullName: string;
  isoId: string | null;
}

export interface GeorefLocalityOption {
  id: string;
  provinceId: string;
  name: string;
  category: string;
  departmentName: string | null;
}

export interface StorePickupInfo {
  storeAddress: string;
  storeCity: string;
  storePostalCode: string;
  businessHours: string;
}

export interface SerializedZoneExclusion {
  id: string;
  localityId: string;
  localityName: string;
  departmentName: string | null;
  localityActive: boolean;
}

export interface SerializedShippingZoneEntry {
  id: string;
  kind: ShippingZoneEntryInputKind;
  provinceId: string;
  provinceName: string;
  provinceActive: boolean;
  localityId: string | null;
  localityName: string | null;
  departmentName: string | null;
  localityActive: boolean | null;
  exclusions: SerializedZoneExclusion[];
}

export interface SerializedShippingMethod {
  id: string;
  systemKey: string | null;
  name: string;
  description: string | null;
  active: boolean;
  displayOrder: number;
  type: ShippingMethodTypeValue;
  requiresAddress: boolean;
  price: number;
  estimatedDaysMin: number;
  estimatedDaysMax: number;
  minOrderAmount: number | null;
  maxOrderAmount: number | null;
  freeShippingFromAmount: number | null;
  trackingUrlTemplate: string | null;
  zoneMode: ShippingZoneModeValue;
  zoneEntries: SerializedShippingZoneEntry[];
  zonePreview: string;
  ordersCount: number;
  hasInactiveZones: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * Construye el texto legible de vista previa de zona según RF-19 (sección 5 #4 y criterio 25).
 * Ejemplos:
 * - "Todo el país"
 * - "Formosa (toda la provincia)"
 * - "Formosa (toda la provincia) excepto: Formosa"
 * - "Formosa, Formosa"
 */
export function formatShippingZonePreview(
  zoneMode: ShippingZoneModeValue,
  entries: readonly SerializedShippingZoneEntry[]
): string {
  if (zoneMode === "TODO_EL_PAIS") {
    return "Todo el país";
  }

  if (entries.length === 0) {
    return "Sin zonas configuradas";
  }

  const parts = entries.map((entry) => {
    if (entry.kind === "PROVINCIA") {
      const base = `${entry.provinceName} (toda la provincia)`;
      if (entry.exclusions.length === 0) {
        return base;
      }
      const excludedNames = entry.exclusions
        .map((ex) => ex.localityName)
        .join(", ");
      return `${base} excepto: ${excludedNames}`;
    }

    const locName = entry.localityName ?? entry.localityId ?? "Localidad";
    return `${locName} (${entry.provinceName})`;
  });

  return parts.join("; ");
}

// =========================================================================
// ESQUEMAS Y CONTRATOS DE COTIZACIÓN PÚBLICA (CHECKOUT Y PDP — RF-19 S4–S10, S18–S19)
// =========================================================================

export const QuoteDestinationSchema = z.object({
  provinceId: z
    .string({
      required_error: S18_ERR_PROVINCE_REQUIRED,
      invalid_type_error: S18_ERR_PROVINCE_REQUIRED,
    })
    .trim()
    .min(1, S18_ERR_PROVINCE_REQUIRED),
  localityId: z
    .string({
      required_error: S18_ERR_LOCALITY_REQUIRED,
      invalid_type_error: S18_ERR_LOCALITY_REQUIRED,
    })
    .trim()
    .min(1, S18_ERR_LOCALITY_REQUIRED),
});

export const QuoteCartItemSchema = z.object({
  variantId: z.string().trim().min(1, "ID de variante inválido."),
  quantity: z.coerce
    .number({ invalid_type_error: "La cantidad debe ser un número entero." })
    .int("La cantidad debe ser un número entero.")
    .min(1, "La cantidad mínima por artículo es 1.")
    .max(999, "La cantidad máxima por ítem es de 999 unidades."),
});

export const QuoteCartShippingSchema = QuoteDestinationSchema.extend({
  items: z
    .array(QuoteCartItemSchema)
    .min(1, "El carrito debe contener al menos un artículo para cotizar el envío."),
});
export type QuoteCartShippingInput = z.input<typeof QuoteCartShippingSchema>;

export const QuoteProductShippingSchema = QuoteDestinationSchema.extend({
  productId: z.string().trim().min(1, "El identificador del producto es obligatorio."),
  variantId: z.string().trim().min(1).optional().nullable(),
  quantity: z.coerce
    .number({ invalid_type_error: "La cantidad debe ser un número entero." })
    .int("La cantidad debe ser un número entero.")
    .min(1, "La cantidad mínima es 1.")
    .max(999, "La cantidad máxima es 999.")
    .optional()
    .default(1),
});
export type QuoteProductShippingInput = z.input<typeof QuoteProductShippingSchema>;

export interface ValidatedShippingDestination {
  provinceId: string;
  provinceName: string;
  localityId: string;
  localityName: string;
  departmentName: string | null;
}

export interface QuotedShippingMethod {
  id: string;
  systemKey: string | null;
  name: string;
  description: string | null;
  type: ShippingMethodTypeValue;
  requiresAddress: boolean;
  basePrice: number;
  finalPrice: number;
  freeShippingApplied: boolean;
  isFree: boolean;
  freeShippingFromAmount: number | null;
  estimatedDaysMin: number;
  estimatedDaysMax: number;
  estimatedDeliveryText: string;
  displayOrder: number;
  zoneMatched: string;
}

export interface ShippingQuoteData {
  destination: ValidatedShippingDestination;
  subtotalGross: number;
  totalDiscount: number;
  subtotalAfterDiscounts: number;
  methods: QuotedShippingMethod[];
  storePickupInfo: StorePickupInfo;
}

export type ShippingQuoteErrorCode =
  | "DESTINATION_INVALID"
  | "VALIDATION_ERROR"
  | "CART_EMPTY_OR_INVALID"
  | "INTERNAL_ERROR";

export interface ShippingQuoteResult {
  success: boolean;
  data?: ShippingQuoteData;
  code?: ShippingQuoteErrorCode;
  error?: string;
  fieldErrors?: Record<string, string>;
}

/**
 * Formatea el plazo estimado de entrega legible para el comprador.
 */
export function formatEstimatedDeliveryText(
  type: ShippingMethodTypeValue,
  minDays: number,
  maxDays: number
): string {
  if (type === "RETIRO") {
    if (minDays === 0 && maxDays === 0) {
      return "Disponible en el día en horario comercial";
    }
    if (minDays === 0 && maxDays === 1) {
      return "Disponible en el día o en 24 hs hábiles";
    }
    if (minDays === maxDays) {
      return `Listo para retirar en ${minDays} ${minDays === 1 ? "día hábil" : "días hábiles"}`;
    }
    return `Listo para retirar entre ${minDays} y ${maxDays} días hábiles`;
  }

  if (minDays === 0 && maxDays === 0) {
    return "Entrega en el día";
  }
  if (minDays === 0 && maxDays === 1) {
    return "Entrega en el día o en 24 hs hábiles";
  }
  if (minDays === maxDays) {
    return `Llega en ${minDays} ${minDays === 1 ? "día hábil" : "días hábiles"}`;
  }
  return `Llega entre ${minDays} y ${maxDays} días hábiles`;
}

/**
 * Resuelve la etiqueta visible del método de envío priorizando el snapshot
 * `shippingMethodName` cuando exista, y conservando el mapeo legado para órdenes previas.
 */
export function resolveShippingDisplayLabel(params: {
  shippingMethod?: string | null;
  shippingMethodName?: string | null;
  compact?: boolean;
}): string {
  const snapshotName = params.shippingMethodName?.trim();
  if (snapshotName) {
    return snapshotName;
  }

  const legacy = (params.shippingMethod || "").trim();
  if (params.compact) {
    switch (legacy) {
      case "RETIRO_LOCAL":
        return "Retiro Salón";
      case "CADETERIA_FORMOSA":
        return "Cadetería";
      case "CORREO_ARGENTINO_SUCURSAL":
        return "Correo Sucursal";
      case "CORREO_ARGENTINO":
      case "CORREO_ARGENTINO_DOMICILIO":
        return "Correo Domicilio";
      case "ENVIO_DOMICILIO":
        return "Envío a Domicilio";
      default:
        return legacy || "Retiro Salón";
    }
  }

  switch (legacy) {
    case "RETIRO_LOCAL":
      return "Retiro en local (Saavedra 241)";
    case "CADETERIA_FORMOSA":
      return "Cadetería en Formosa Capital";
    case "CORREO_ARGENTINO":
    case "CORREO_ARGENTINO_DOMICILIO":
      return "Correo Argentino a Domicilio";
    case "CORREO_ARGENTINO_SUCURSAL":
      return "Correo Argentino (Sucursal)";
    case "ENVIO_DOMICILIO":
      return "Envío a Domicilio";
    default:
      return legacy || "Retiro en local (Saavedra 241)";
  }
}

export type AnalyticsLogisticsBucketKey =
  | "mostrador"
  | "cadeteria"
  | "retiro"
  | "nacional"
  | "domicilio";

/**
 * Clasifica una venta para la distribución logística de Analytics:
 * - Si existe `shippingMethodType` (órdenes RF-19), agrupa por tipo (`DOMICILIO` vs `RETIRO`).
 * - Si `shippingMethodType` es nulo (órdenes históricas), preserva el conteo legado exacto.
 */
export function classifyAnalyticsLogisticsBucket(sale: {
  channel: string;
  shippingMethod: string | null;
  shippingMethodType?: ShippingMethodTypeValue | null;
}): AnalyticsLogisticsBucketKey {
  if (sale.channel !== "WEB") {
    return "mostrador";
  }
  if (sale.shippingMethodType === "DOMICILIO") {
    return "domicilio";
  }
  if (sale.shippingMethodType === "RETIRO") {
    return "retiro";
  }
  if (sale.shippingMethod === "CADETERIA_FORMOSA") {
    return "cadeteria";
  }
  if (sale.shippingMethod === "CORREO_ARGENTINO") {
    return "nacional";
  }
  return "retiro";
}

// =========================================================================
// SEGUIMIENTO MANUAL, PLANTILLAS DE URL Y TRANSICIONES LOGÍSTICAS (RF-19 S11)
// =========================================================================

export type ShippingStatusValue =
  | "PENDIENTE"
  | "EN_PREPARACION"
  | "LISTO_RETIRO"
  | "EN_CAMINO"
  | "ENTREGADO"
  | "CANCELADO";

export type SaleStatusValue =
  | "PENDIENTE_PAGO"
  | "PENDIENTE_VERIFICACION"
  | "COMPLETADA"
  | "CANCELADA";

export const DEFAULT_STORE_PICKUP_INFO: StorePickupInfo = {
  storeAddress: "Saavedra 241",
  storeCity: "Formosa Capital",
  storePostalCode: "3600",
  businessHours: "Lunes a Sábado de 08:30 a 12:30 y de 16:30 a 20:30 hs",
};

/**
 * Construye la URL de seguimiento reemplazando `{codigo}` con el código
 * codificado mediante `encodeURIComponent` (RF-19 S11).
 * Si no hay código o el método no define una plantilla válida, devuelve `null`.
 */
export function buildTrackingUrl(
  trackingCode: string | null | undefined,
  trackingUrlTemplate: string | null | undefined
): string | null {
  const cleanCode = trackingCode?.trim();
  const cleanTemplate = trackingUrlTemplate?.trim();

  if (!cleanCode || !cleanTemplate || !cleanTemplate.includes("{codigo}")) {
    return null;
  }

  const candidateUrl = cleanTemplate.replaceAll(
    "{codigo}",
    encodeURIComponent(cleanCode)
  );

  try {
    const parsed = new URL(candidateUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return candidateUrl;
  } catch {
    return null;
  }
}

/**
 * Resuelve el tipo de envío efectivo (`RETIRO` vs `DOMICILIO`) priorizando el
 * snapshot RF-19 (`shippingMethodType`) y preservando compatibilidad con órdenes históricas.
 */
export function resolveOrderShippingMethodType(order: {
  shippingMethodType?: string | null;
  shippingMethod?: string | null;
}): ShippingMethodTypeValue {
  if (order.shippingMethodType === "RETIRO" || order.shippingMethodType === "DOMICILIO") {
    return order.shippingMethodType;
  }

  const legacy = (order.shippingMethod || "").trim().toUpperCase();
  if (!legacy || legacy === "RETIRO_LOCAL" || legacy === "PICKUP_STORE") {
    return "RETIRO";
  }

  return "DOMICILIO";
}

/**
 * Devuelve las transiciones válidas (excluyendo el estado actual) según el estado
 * logístico actual y el tipo de envío (RF-19 regla 11 y criterio 11b).
 * - RETIRO: PENDIENTE -> EN_PREPARACION -> LISTO_RETIRO -> ENTREGADO (o CANCELADO)
 * - DOMICILIO: PENDIENTE -> EN_PREPARACION -> EN_CAMINO -> ENTREGADO (o CANCELADO)
 */
export function getAllowedShippingStatusTransitions(
  currentStatus: ShippingStatusValue,
  methodType: ShippingMethodTypeValue
): ShippingStatusValue[] {
  if (currentStatus === "ENTREGADO" || currentStatus === "CANCELADO") {
    return [];
  }

  if (methodType === "RETIRO") {
    switch (currentStatus) {
      case "PENDIENTE":
        return ["EN_PREPARACION", "CANCELADO"];
      case "EN_PREPARACION":
        return ["LISTO_RETIRO", "CANCELADO"];
      case "LISTO_RETIRO":
        return ["ENTREGADO", "CANCELADO"];
      case "EN_CAMINO":
        return ["ENTREGADO", "CANCELADO"];
    }
  }

  switch (currentStatus) {
    case "PENDIENTE":
      return ["EN_PREPARACION", "CANCELADO"];
    case "EN_PREPARACION":
      return ["EN_CAMINO", "CANCELADO"];
    case "EN_CAMINO":
      return ["ENTREGADO", "CANCELADO"];
    case "LISTO_RETIRO":
      return ["ENTREGADO", "CANCELADO"];
  }
}

export type ShippingStatusTransitionResult =
  | { valid: true }
  | { valid: false; error: string };

/**
 * Valida una transición manual de `ShippingStatus` en servidor y UI.
 * Rechaza combinaciones incompatibles con el tipo de método, saltos, retrocesos,
 * cambios sobre órdenes terminales y avances en órdenes sin pago confirmado.
 */
export function validateShippingStatusTransition(params: {
  currentStatus: ShippingStatusValue;
  nextStatus: ShippingStatusValue;
  methodType: ShippingMethodTypeValue;
  saleStatus?: SaleStatusValue;
}): ShippingStatusTransitionResult {
  const { currentStatus, nextStatus, methodType, saleStatus } = params;

  if (methodType === "RETIRO" && nextStatus === "EN_CAMINO") {
    return {
      valid: false,
      error: 'El estado "En camino" solo aplica a métodos de envío a domicilio.',
    };
  }

  if (methodType === "DOMICILIO" && nextStatus === "LISTO_RETIRO") {
    return {
      valid: false,
      error: 'El estado "Listo para retiro" solo aplica a pedidos de retiro en local.',
    };
  }

  if (currentStatus === "CANCELADO" || saleStatus === "CANCELADA") {
    return {
      valid: false,
      error: "No se puede modificar el estado logístico de un pedido cancelado.",
    };
  }

  if (currentStatus === "ENTREGADO") {
    return {
      valid: false,
      error: "El pedido ya fue entregado y no admite cambios de estado.",
    };
  }

  if (
    saleStatus &&
    saleStatus !== "COMPLETADA" &&
    nextStatus !== "PENDIENTE" &&
    nextStatus !== "CANCELADO"
  ) {
    return {
      valid: false,
      error:
        "No se puede avanzar el estado de despacho de una orden sin haber verificado y aprobado su pago previamente.",
    };
  }

  if (nextStatus === currentStatus) {
    return { valid: true };
  }

  const allowedNext = getAllowedShippingStatusTransitions(currentStatus, methodType);
  if (!allowedNext.includes(nextStatus)) {
    return {
      valid: false,
      error: `Transición logística inválida: no se puede pasar de ${currentStatus} a ${nextStatus}.`,
    };
  }

  return { valid: true };
}

/**
 * Etiqueta legible del estado logístico usando dirección de `StoreSetting` para retiro.
 */
export function getShippingStatusLabel(
  status: ShippingStatusValue,
  storePickupInfo?: StorePickupInfo | null
): string {
  const storeAddress =
    storePickupInfo?.storeAddress || DEFAULT_STORE_PICKUP_INFO.storeAddress;
  const storeCity =
    storePickupInfo?.storeCity || DEFAULT_STORE_PICKUP_INFO.storeCity;

  switch (status) {
    case "PENDIENTE":
      return "Pendiente de preparación";
    case "EN_PREPARACION":
      return "En preparación";
    case "LISTO_RETIRO":
      return `Listo para retirar en ${storeAddress}, ${storeCity}`;
    case "EN_CAMINO":
      return "Despachado / En camino";
    case "ENTREGADO":
      return "Entregado";
    case "CANCELADO":
      return "Cancelado";
  }
}
