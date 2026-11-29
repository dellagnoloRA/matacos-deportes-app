import {
  Prisma,
  ShippingMethodType,
  ShippingZoneEntryKind,
  ShippingZoneMode,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import {
  DeleteShippingMethodSchema,
  ListGeorefLocalitiesSchema,
  QuoteCartShippingSchema,
  QuoteProductShippingSchema,
  ReorderShippingMethodsSchema,
  S18_ERR_LOCALITY_INVALID,
  S18_ERR_LOCALITY_REQUIRED,
  S18_ERR_LOCALITY_WRONG_PROVINCE,
  S18_ERR_PROVINCE_INVALID,
  S18_ERR_PROVINCE_REQUIRED,
  S20_ERR_EXCLUDED_LOCALITY_INVALID,
  S20_ERR_EXCLUDED_LOCALITY_WRONG_PROVINCE,
  S20_ERR_EXCLUSION_ONLY_ON_PROVINCE,
  S20_ERR_LOCALITY_INCLUDED_AND_EXCLUDED,
  SHIPPING_EXPECTED_COST_REQUIRED_ERROR,
  SHIPPING_METHOD_UNAVAILABLE_ERROR,
  SHIPPING_PRICE_CHANGED_ERROR,
  ShippingMethodInputSchema,
  ToggleShippingMethodActiveSchema,
  UpdateShippingMethodSchema,
  formatEstimatedDeliveryText,
  formatShippingZonePreview,
  normalizeAndValidatePostalCode,
  type CreateShippingMethodInput,
  type DeleteShippingMethodInput,
  type GeorefLocalityOption,
  type GeorefProvinceOption,
  type ListGeorefLocalitiesInput,
  type ParsedShippingZoneEntryInput,
  type QuoteCartShippingInput,
  type QuoteProductShippingInput,
  type QuotedShippingMethod,
  type ReorderShippingMethodsInput,
  type SerializedShippingMethod,
  type SerializedShippingZoneEntry,
  type ShippingQuoteResult,
  type StorePickupInfo,
  type ToggleShippingMethodActiveInput,
  type UpdateShippingMethodInput,
  type ValidatedShippingDestination,
} from "@/schemas/shippingConfig";
import { resolveEffectiveProductPromo } from "@/server/services/landingService";
import { SHIPPING_CONFIG_PERMISSION } from "@/server/services/shippingSeedService";
import {
  USER_WITH_PERMISSIONS_INCLUDE,
  resolveUserEffectivePermissions,
} from "@/server/services/staffAuthService";

const ActorUserIdSchema = z.string().trim().min(1);

const DEFAULT_STORE_PICKUP_INFO: StorePickupInfo = {
  storeAddress: "Saavedra 241",
  storeCity: "Formosa Capital",
  storePostalCode: "3600",
  businessHours: "Lunes a Sábado de 08:30 a 12:30 y de 16:30 a 20:30 hs",
};

const SHIPPING_METHOD_WITH_ZONES_INCLUDE = {
  zoneEntries: {
    include: {
      province: {
        select: { id: true, name: true, active: true },
      },
      locality: {
        select: { id: true, name: true, departmentName: true, active: true },
      },
      exclusions: {
        include: {
          locality: {
            select: { id: true, name: true, departmentName: true, active: true },
          },
        },
        orderBy: { createdAt: "asc" as const },
      },
    },
    orderBy: { createdAt: "asc" as const },
  },
  _count: {
    select: { sales: true },
  },
} as const satisfies Prisma.ShippingMethodInclude;

type ShippingMethodWithZonesRow = Prisma.ShippingMethodGetPayload<{
  include: typeof SHIPPING_METHOD_WITH_ZONES_INCLUDE;
}>;

export interface ShippingConfigServiceOptions {
  tx?: Prisma.TransactionClient;
}

export interface ShippingConfigAccessResult {
  authorized: boolean;
  error?: string;
}

export interface ShippingMethodsListResult {
  success: boolean;
  data?: {
    methods: SerializedShippingMethod[];
    storePickupInfo: StorePickupInfo;
  };
  error?: string;
}

export interface ShippingMethodSingleResult {
  success: boolean;
  data?: SerializedShippingMethod;
  error?: string;
  fieldErrors?: Record<string, string>;
}

export interface ShippingMethodDeleteResult {
  success: boolean;
  deletedId?: string;
  hasAssociatedOrders?: boolean;
  isSystemMethod?: boolean;
  ordersCount?: number;
  error?: string;
}

export interface GeorefProvincesListResult {
  success: boolean;
  data?: GeorefProvinceOption[];
  error?: string;
}

export interface GeorefLocalitiesListResult {
  success: boolean;
  data?: GeorefLocalityOption[];
  error?: string;
}

class ShippingDomainValidationError extends Error {
  readonly fieldErrors?: Record<string, string>;

  constructor(message: string, fieldErrors?: Record<string, string>) {
    super(message);
    this.name = "ShippingDomainValidationError";
    this.fieldErrors = fieldErrors;
  }
}

function getDbClient(
  options?: ShippingConfigServiceOptions
): Prisma.TransactionClient | typeof prisma {
  return options?.tx ?? prisma;
}

async function runInTx<T>(
  options: ShippingConfigServiceOptions | undefined,
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  if (options?.tx) {
    return fn(options.tx);
  }
  return prisma.$transaction((tx) => fn(tx), {
    maxWait: 10_000,
    timeout: 30_000,
  });
}

function extractZodFieldErrors(error: z.ZodError): {
  firstMessage: string;
  fieldErrors: Record<string, string>;
} {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.join(".") : "_form";
    if (!fieldErrors[key]) {
      fieldErrors[key] = issue.message;
    }
  }
  const firstMessage =
    error.issues[0]?.message ?? "Los datos enviados no son válidos.";
  return { firstMessage, fieldErrors };
}

/**
 * Verifica estrictamente en el servidor que el usuario exista, esté activo y posea
 * el permiso `ecommerce.envios_configurar` (directo o heredado de su perfil padre).
 */
export async function verifyShippingConfigAccess(
  actorUserId: unknown,
  options?: ShippingConfigServiceOptions
): Promise<ShippingConfigAccessResult> {
  const parsedId = ActorUserIdSchema.safeParse(actorUserId);
  if (!parsedId.success) {
    return {
      authorized: false,
      error: "Acceso denegado: debés iniciar sesión con una cuenta de personal.",
    };
  }

  const db = getDbClient(options);
  const user = await db.user.findUnique({
    where: { id: parsedId.data },
    include: USER_WITH_PERMISSIONS_INCLUDE,
  });

  if (!user || !user.active) {
    return {
      authorized: false,
      error: "Acceso denegado: usuario inexistente o cuenta inactiva.",
    };
  }

  const effectivePermissions = resolveUserEffectivePermissions(user);
  if (!effectivePermissions.includes(SHIPPING_CONFIG_PERMISSION)) {
    return {
      authorized: false,
      error: `Acceso denegado: se requiere el permiso '${SHIPPING_CONFIG_PERMISSION}' para configurar envíos.`,
    };
  }

  return { authorized: true };
}

function serializeShippingMethod(
  row: ShippingMethodWithZonesRow
): SerializedShippingMethod {
  // Solo proyectar entradas raíz (PROVINCIA y LOCALIDAD); las EXCLUSION_LOCALIDAD cuelgan de su padre
  const rootEntries: SerializedShippingZoneEntry[] = row.zoneEntries
    .filter((entry) => entry.kind !== ShippingZoneEntryKind.EXCLUSION_LOCALIDAD)
    .map((entry) => {
      const exclusions =
        entry.kind === ShippingZoneEntryKind.PROVINCIA
          ? entry.exclusions
              .filter((ex) => ex.localityId !== null && ex.locality !== null)
              .map((ex) => ({
                id: ex.id,
                localityId: ex.localityId!,
                localityName: ex.locality!.name,
                departmentName: ex.locality!.departmentName,
                localityActive: ex.locality!.active,
              }))
          : [];

      return {
        id: entry.id,
        kind:
          entry.kind === ShippingZoneEntryKind.PROVINCIA
            ? "PROVINCIA"
            : "LOCALIDAD",
        provinceId: entry.provinceId,
        provinceName: entry.province.name,
        provinceActive: entry.province.active,
        localityId: entry.localityId,
        localityName: entry.locality?.name ?? null,
        departmentName: entry.locality?.departmentName ?? null,
        localityActive: entry.locality ? entry.locality.active : null,
        exclusions,
      };
    });

  const hasInactiveZones = rootEntries.some(
    (entry) =>
      !entry.provinceActive ||
      entry.localityActive === false ||
      entry.exclusions.some((ex) => !ex.localityActive)
  );

  return {
    id: row.id,
    systemKey: row.systemKey,
    name: row.name,
    description: row.description,
    active: row.active,
    displayOrder: row.displayOrder,
    type: row.type,
    requiresAddress: row.type === ShippingMethodType.DOMICILIO,
    price: Number(row.price),
    estimatedDaysMin: row.estimatedDaysMin,
    estimatedDaysMax: row.estimatedDaysMax,
    minOrderAmount:
      row.minOrderAmount !== null ? Number(row.minOrderAmount) : null,
    maxOrderAmount:
      row.maxOrderAmount !== null ? Number(row.maxOrderAmount) : null,
    freeShippingFromAmount:
      row.freeShippingFromAmount !== null
        ? Number(row.freeShippingFromAmount)
        : null,
    trackingUrlTemplate: row.trackingUrlTemplate,
    zoneMode: row.zoneMode,
    zoneEntries: rootEntries,
    zonePreview: formatShippingZonePreview(row.zoneMode, rootEntries),
    ordersCount: row._count.sales,
    hasInactiveZones,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function readStorePickupInfo(
  db: Prisma.TransactionClient | typeof prisma
): Promise<StorePickupInfo> {
  const setting = await db.storeSetting.findUnique({
    where: { id: "default" },
    select: {
      storeAddress: true,
      storeCity: true,
      storePostalCode: true,
      businessHours: true,
    },
  });

  if (!setting) {
    return DEFAULT_STORE_PICKUP_INFO;
  }

  return {
    storeAddress: setting.storeAddress,
    storeCity: setting.storeCity,
    storePostalCode: setting.storePostalCode,
    businessHours: setting.businessHours,
  };
}

/**
 * Valida las entradas de zona contra el catálogo local de Georef (S17 y S20)
 * dentro de la transacción activa antes de realizar cualquier escritura.
 */
async function validateZoneEntriesAgainstCatalogTx(
  tx: Prisma.TransactionClient,
  zoneMode: ShippingZoneMode,
  zoneEntries: readonly ParsedShippingZoneEntryInput[]
): Promise<ParsedShippingZoneEntryInput[]> {
  if (zoneMode === ShippingZoneMode.TODO_EL_PAIS) {
    return [];
  }

  const provinceIds = new Set<string>();
  const localityIds = new Set<string>();
  const includedLocalityIds = new Set<string>();
  const excludedLocalityIdsGlobal = new Set<string>();

  const normalizedEntries: ParsedShippingZoneEntryInput[] = [];

  for (const entry of zoneEntries) {
    if (entry.kind !== "PROVINCIA" && entry.excludedLocalityIds.length > 0) {
      throw new ShippingDomainValidationError(
        S20_ERR_EXCLUSION_ONLY_ON_PROVINCE,
        { zoneEntries: S20_ERR_EXCLUSION_ONLY_ON_PROVINCE }
      );
    }

    provinceIds.add(entry.provinceId);

    if (entry.kind === "LOCALIDAD") {
      if (!entry.localityId) {
        throw new ShippingDomainValidationError(
          "Seleccioná una localidad del catálogo oficial.",
          { zoneEntries: "Seleccioná una localidad del catálogo oficial." }
        );
      }
      localityIds.add(entry.localityId);
      includedLocalityIds.add(entry.localityId);
      normalizedEntries.push({
        kind: "LOCALIDAD",
        provinceId: entry.provinceId,
        localityId: entry.localityId,
        excludedLocalityIds: [],
      });
    } else {
      // Deduplicar exclusiones repetidas dentro de una misma entrada PROVINCIA
      const uniqueExcludedIds = Array.from(new Set(entry.excludedLocalityIds));
      for (const excludedId of uniqueExcludedIds) {
        localityIds.add(excludedId);
        excludedLocalityIdsGlobal.add(excludedId);
      }
      normalizedEntries.push({
        kind: "PROVINCIA",
        provinceId: entry.provinceId,
        localityId: null,
        excludedLocalityIds: uniqueExcludedIds,
      });
    }
  }

  // Doble control S20 #4: misma localidad incluida y excluida en el mismo método
  for (const includedId of includedLocalityIds) {
    if (excludedLocalityIdsGlobal.has(includedId)) {
      throw new ShippingDomainValidationError(
        S20_ERR_LOCALITY_INCLUDED_AND_EXCLUDED,
        { zoneEntries: S20_ERR_LOCALITY_INCLUDED_AND_EXCLUDED }
      );
    }
  }

  const [provinces, localities] = await Promise.all([
    tx.georefProvince.findMany({
      where: { id: { in: Array.from(provinceIds) } },
      select: { id: true, name: true, active: true },
    }),
    localityIds.size > 0
      ? tx.georefLocality.findMany({
          where: { id: { in: Array.from(localityIds) } },
          select: { id: true, provinceId: true, name: true, active: true },
        })
      : Promise.resolve([]),
  ]);

  const provinceById = new Map(provinces.map((p) => [p.id, p]));
  const localityById = new Map(localities.map((l) => [l.id, l]));

  for (let i = 0; i < normalizedEntries.length; i++) {
    const entry = normalizedEntries[i]!;
    const province = provinceById.get(entry.provinceId);

    if (!province || !province.active) {
      const msg = "La provincia seleccionada no es válida o está inactiva.";
      throw new ShippingDomainValidationError(msg, {
        [`zoneEntries.${i}.provinceId`]: msg,
      });
    }

    if (entry.kind === "LOCALIDAD") {
      const locality = localityById.get(entry.localityId!);
      if (!locality || !locality.active) {
        const msg = "La localidad seleccionada no es válida o está inactiva.";
        throw new ShippingDomainValidationError(msg, {
          [`zoneEntries.${i}.localityId`]: msg,
        });
      }
      if (locality.provinceId !== entry.provinceId) {
        const msg =
          "La localidad seleccionada no pertenece a la provincia elegida.";
        throw new ShippingDomainValidationError(msg, {
          [`zoneEntries.${i}.localityId`]: msg,
        });
      }
    } else {
      for (const excludedId of entry.excludedLocalityIds) {
        const excludedLoc = localityById.get(excludedId);
        if (!excludedLoc || !excludedLoc.active) {
          throw new ShippingDomainValidationError(
            S20_ERR_EXCLUDED_LOCALITY_INVALID,
            {
              [`zoneEntries.${i}.excludedLocalityIds`]:
                S20_ERR_EXCLUDED_LOCALITY_INVALID,
            }
          );
        }
        if (excludedLoc.provinceId !== entry.provinceId) {
          throw new ShippingDomainValidationError(
            S20_ERR_EXCLUDED_LOCALITY_WRONG_PROVINCE,
            {
              [`zoneEntries.${i}.excludedLocalityIds`]:
                S20_ERR_EXCLUDED_LOCALITY_WRONG_PROVINCE,
            }
          );
        }
      }
    }
  }

  return normalizedEntries;
}

async function writeZoneEntriesTx(
  tx: Prisma.TransactionClient,
  shippingMethodId: string,
  entries: readonly ParsedShippingZoneEntryInput[]
): Promise<void> {
  for (const entry of entries) {
    if (entry.kind === "PROVINCIA") {
      const parentEntry = await tx.shippingZoneEntry.create({
        data: {
          shippingMethodId,
          kind: ShippingZoneEntryKind.PROVINCIA,
          provinceId: entry.provinceId,
          localityId: null,
          parentEntryId: null,
        },
        select: { id: true },
      });

      if (entry.excludedLocalityIds.length > 0) {
        await tx.shippingZoneEntry.createMany({
          data: entry.excludedLocalityIds.map((localityId) => ({
            shippingMethodId,
            kind: ShippingZoneEntryKind.EXCLUSION_LOCALIDAD,
            provinceId: entry.provinceId,
            localityId,
            parentEntryId: parentEntry.id,
          })),
        });
      }
    } else {
      await tx.shippingZoneEntry.create({
        data: {
          shippingMethodId,
          kind: ShippingZoneEntryKind.LOCALIDAD,
          provinceId: entry.provinceId,
          localityId: entry.localityId,
          parentEntryId: null,
        },
      });
    }
  }
}

export async function listShippingMethodsAdminService(
  actorUserId: unknown,
  options?: ShippingConfigServiceOptions
): Promise<ShippingMethodsListResult> {
  try {
    const access = await verifyShippingConfigAccess(actorUserId, options);
    if (!access.authorized) {
      return { success: false, error: access.error };
    }

    const db = getDbClient(options);
    const [rows, storePickupInfo] = await Promise.all([
      db.shippingMethod.findMany({
        include: SHIPPING_METHOD_WITH_ZONES_INCLUDE,
        orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
      }),
      readStorePickupInfo(db),
    ]);

    return {
      success: true,
      data: {
        methods: rows.map(serializeShippingMethod),
        storePickupInfo,
      },
    };
  } catch (error: unknown) {
    console.error("[ShippingConfigService] Error al listar métodos:", error);
    return {
      success: false,
      error: "Ocurrió un error inesperado al cargar los métodos de envío.",
    };
  }
}

export async function listGeorefProvincesAdminService(
  actorUserId: unknown,
  options?: ShippingConfigServiceOptions
): Promise<GeorefProvincesListResult> {
  try {
    const access = await verifyShippingConfigAccess(actorUserId, options);
    if (!access.authorized) {
      return { success: false, error: access.error };
    }

    const db = getDbClient(options);
    const provinces = await db.georefProvince.findMany({
      where: { active: true },
      select: {
        id: true,
        name: true,
        fullName: true,
        isoId: true,
      },
      orderBy: { name: "asc" },
    });

    return { success: true, data: provinces };
  } catch (error: unknown) {
    console.error("[ShippingConfigService] Error al listar provincias:", error);
    return {
      success: false,
      error: "Ocurrió un error inesperado al consultar las provincias del catálogo.",
    };
  }
}

export async function listGeorefLocalitiesAdminService(
  actorUserId: unknown,
  input: ListGeorefLocalitiesInput,
  options?: ShippingConfigServiceOptions
): Promise<GeorefLocalitiesListResult> {
  try {
    const access = await verifyShippingConfigAccess(actorUserId, options);
    if (!access.authorized) {
      return { success: false, error: access.error };
    }

    const parsed = ListGeorefLocalitiesSchema.safeParse(input);
    if (!parsed.success) {
      const { firstMessage } = extractZodFieldErrors(parsed.error);
      return { success: false, error: firstMessage };
    }

    const db = getDbClient(options);
    const localities = await db.georefLocality.findMany({
      where: {
        provinceId: parsed.data.provinceId,
        active: true,
      },
      select: {
        id: true,
        provinceId: true,
        name: true,
        category: true,
        departmentName: true,
      },
      orderBy: [{ name: "asc" }, { departmentName: "asc" }],
    });

    return { success: true, data: localities };
  } catch (error: unknown) {
    console.error("[ShippingConfigService] Error al listar localidades:", error);
    return {
      success: false,
      error: "Ocurrió un error inesperado al consultar las localidades del catálogo.",
    };
  }
}

export async function createShippingMethodService(
  actorUserId: unknown,
  input: CreateShippingMethodInput,
  options?: ShippingConfigServiceOptions
): Promise<ShippingMethodSingleResult> {
  try {
    const access = await verifyShippingConfigAccess(actorUserId, options);
    if (!access.authorized) {
      return { success: false, error: access.error };
    }

    const parsed = ShippingMethodInputSchema.safeParse(input);
    if (!parsed.success) {
      const { firstMessage, fieldErrors } = extractZodFieldErrors(parsed.error);
      return { success: false, error: firstMessage, fieldErrors };
    }

    const data = parsed.data;

    const created = await runInTx(options, async (tx) => {
      const validatedEntries = await validateZoneEntriesAgainstCatalogTx(
        tx,
        data.zoneMode,
        data.zoneEntries
      );

      let displayOrder = data.displayOrder;
      if (displayOrder === undefined) {
        const agg = await tx.shippingMethod.aggregate({
          _max: { displayOrder: true },
        });
        displayOrder = (agg._max.displayOrder ?? -1) + 1;
      }

      const method = await tx.shippingMethod.create({
        data: {
          name: data.name,
          description: data.description,
          active: data.active,
          displayOrder,
          type: data.type,
          price: new Prisma.Decimal(data.price),
          estimatedDaysMin: data.estimatedDaysMin,
          estimatedDaysMax: data.estimatedDaysMax,
          minOrderAmount:
            data.minOrderAmount !== null
              ? new Prisma.Decimal(data.minOrderAmount)
              : null,
          maxOrderAmount:
            data.maxOrderAmount !== null
              ? new Prisma.Decimal(data.maxOrderAmount)
              : null,
          freeShippingFromAmount:
            data.freeShippingFromAmount !== null
              ? new Prisma.Decimal(data.freeShippingFromAmount)
              : null,
          trackingUrlTemplate: data.trackingUrlTemplate,
          zoneMode: data.zoneMode,
        },
        select: { id: true },
      });

      if (validatedEntries.length > 0) {
        await writeZoneEntriesTx(tx, method.id, validatedEntries);
      }

      const full = await tx.shippingMethod.findUniqueOrThrow({
        where: { id: method.id },
        include: SHIPPING_METHOD_WITH_ZONES_INCLUDE,
      });

      return serializeShippingMethod(full);
    });

    return { success: true, data: created };
  } catch (error: unknown) {
    if (error instanceof ShippingDomainValidationError) {
      return {
        success: false,
        error: error.message,
        fieldErrors: error.fieldErrors,
      };
    }
    console.error("[ShippingConfigService] Error al crear método:", error);
    return {
      success: false,
      error: "Ocurrió un error inesperado al crear el método de envío.",
    };
  }
}

export async function updateShippingMethodService(
  actorUserId: unknown,
  input: UpdateShippingMethodInput,
  options?: ShippingConfigServiceOptions
): Promise<ShippingMethodSingleResult> {
  try {
    const access = await verifyShippingConfigAccess(actorUserId, options);
    if (!access.authorized) {
      return { success: false, error: access.error };
    }

    const parsed = UpdateShippingMethodSchema.safeParse(input);
    if (!parsed.success) {
      const { firstMessage, fieldErrors } = extractZodFieldErrors(parsed.error);
      return { success: false, error: firstMessage, fieldErrors };
    }

    const data = parsed.data;

    const updated = await runInTx(options, async (tx) => {
      const existing = await tx.shippingMethod.findUnique({
        where: { id: data.id },
        select: { id: true, active: true, displayOrder: true },
      });

      if (!existing) {
        throw new ShippingDomainValidationError(
          "El método de envío indicado no existe."
        );
      }

      const validatedEntries = await validateZoneEntriesAgainstCatalogTx(
        tx,
        data.zoneMode,
        data.zoneEntries
      );

      await tx.shippingMethod.update({
        where: { id: data.id },
        data: {
          name: data.name,
          description: data.description,
          active: data.active ?? existing.active,
          displayOrder: data.displayOrder ?? existing.displayOrder,
          type: data.type,
          price: new Prisma.Decimal(data.price),
          estimatedDaysMin: data.estimatedDaysMin,
          estimatedDaysMax: data.estimatedDaysMax,
          minOrderAmount:
            data.minOrderAmount !== null
              ? new Prisma.Decimal(data.minOrderAmount)
              : null,
          maxOrderAmount:
            data.maxOrderAmount !== null
              ? new Prisma.Decimal(data.maxOrderAmount)
              : null,
          freeShippingFromAmount:
            data.freeShippingFromAmount !== null
              ? new Prisma.Decimal(data.freeShippingFromAmount)
              : null,
          trackingUrlTemplate: data.trackingUrlTemplate,
          zoneMode: data.zoneMode,
        },
      });

      // Reemplazo atómico de las entradas de zona (en cascada borra exclusiones hijas)
      await tx.shippingZoneEntry.deleteMany({
        where: { shippingMethodId: data.id },
      });

      if (validatedEntries.length > 0) {
        await writeZoneEntriesTx(tx, data.id, validatedEntries);
      }

      const full = await tx.shippingMethod.findUniqueOrThrow({
        where: { id: data.id },
        include: SHIPPING_METHOD_WITH_ZONES_INCLUDE,
      });

      return serializeShippingMethod(full);
    });

    return { success: true, data: updated };
  } catch (error: unknown) {
    if (error instanceof ShippingDomainValidationError) {
      return {
        success: false,
        error: error.message,
        fieldErrors: error.fieldErrors,
      };
    }
    console.error("[ShippingConfigService] Error al actualizar método:", error);
    return {
      success: false,
      error: "Ocurrió un error inesperado al actualizar el método de envío.",
    };
  }
}

export async function toggleShippingMethodActiveService(
  actorUserId: unknown,
  input: ToggleShippingMethodActiveInput,
  options?: ShippingConfigServiceOptions
): Promise<ShippingMethodSingleResult> {
  try {
    const access = await verifyShippingConfigAccess(actorUserId, options);
    if (!access.authorized) {
      return { success: false, error: access.error };
    }

    const parsed = ToggleShippingMethodActiveSchema.safeParse(input);
    if (!parsed.success) {
      const { firstMessage, fieldErrors } = extractZodFieldErrors(parsed.error);
      return { success: false, error: firstMessage, fieldErrors };
    }

    const updated = await runInTx(options, async (tx) => {
      const existing = await tx.shippingMethod.findUnique({
        where: { id: parsed.data.id },
        select: { id: true },
      });

      if (!existing) {
        throw new ShippingDomainValidationError(
          "El método de envío indicado no existe."
        );
      }

      const row = await tx.shippingMethod.update({
        where: { id: parsed.data.id },
        data: { active: parsed.data.active },
        include: SHIPPING_METHOD_WITH_ZONES_INCLUDE,
      });

      return serializeShippingMethod(row);
    });

    return { success: true, data: updated };
  } catch (error: unknown) {
    if (error instanceof ShippingDomainValidationError) {
      return { success: false, error: error.message };
    }
    console.error(
      "[ShippingConfigService] Error al cambiar estado del método:",
      error
    );
    return {
      success: false,
      error: "Ocurrió un error inesperado al cambiar el estado del método de envío.",
    };
  }
}

export async function deleteShippingMethodService(
  actorUserId: unknown,
  input: DeleteShippingMethodInput,
  options?: ShippingConfigServiceOptions
): Promise<ShippingMethodDeleteResult> {
  try {
    const access = await verifyShippingConfigAccess(actorUserId, options);
    if (!access.authorized) {
      return { success: false, error: access.error };
    }

    const parsed = DeleteShippingMethodSchema.safeParse(input);
    if (!parsed.success) {
      const { firstMessage } = extractZodFieldErrors(parsed.error);
      return { success: false, error: firstMessage };
    }

    return await runInTx(options, async (tx) => {
      const existing = await tx.shippingMethod.findUnique({
        where: { id: parsed.data.id },
        select: {
          id: true,
          name: true,
          systemKey: true,
          _count: { select: { sales: true } },
        },
      });

      if (!existing) {
        return {
          success: false,
          error: "El método de envío indicado no existe.",
        };
      }

      if (existing.systemKey !== null) {
        return {
          success: false,
          isSystemMethod: true,
          ordersCount: existing._count.sales,
          error:
            "Este es un método de envío base del sistema y no puede eliminarse físicamente. Podés desactivarlo para ocultarlo del checkout.",
        };
      }

      if (existing._count.sales > 0) {
        return {
          success: false,
          hasAssociatedOrders: true,
          ordersCount: existing._count.sales,
          error:
            "Este método tiene pedidos asociados y no puede eliminarse físicamente. Podés desactivarlo para que deje de ofrecerse en el checkout.",
        };
      }

      await tx.shippingMethod.delete({
        where: { id: existing.id },
      });

      return {
        success: true,
        deletedId: existing.id,
      };
    });
  } catch (error: unknown) {
    console.error("[ShippingConfigService] Error al eliminar método:", error);
    return {
      success: false,
      error: "Ocurrió un error inesperado al eliminar el método de envío.",
    };
  }
}

export async function reorderShippingMethodsService(
  actorUserId: unknown,
  input: ReorderShippingMethodsInput,
  options?: ShippingConfigServiceOptions
): Promise<ShippingMethodsListResult> {
  try {
    const access = await verifyShippingConfigAccess(actorUserId, options);
    if (!access.authorized) {
      return { success: false, error: access.error };
    }

    const parsed = ReorderShippingMethodsSchema.safeParse(input);
    if (!parsed.success) {
      const { firstMessage } = extractZodFieldErrors(parsed.error);
      return { success: false, error: firstMessage };
    }

    const result = await runInTx(options, async (tx) => {
      const requestedIds = parsed.data.items.map((i) => i.id);
      const uniqueIds = new Set(requestedIds);
      if (uniqueIds.size !== requestedIds.length) {
        throw new ShippingDomainValidationError(
          "La lista de reordenamiento contiene métodos duplicados."
        );
      }

      const existingRows = await tx.shippingMethod.findMany({
        where: { id: { in: requestedIds } },
        select: { id: true },
      });

      if (existingRows.length !== requestedIds.length) {
        throw new ShippingDomainValidationError(
          "Uno o más métodos de envío indicados para reordenar no existen."
        );
      }

      for (const item of parsed.data.items) {
        await tx.shippingMethod.update({
          where: { id: item.id },
          data: { displayOrder: item.displayOrder },
        });
      }

      const [rows, storePickupInfo] = await Promise.all([
        tx.shippingMethod.findMany({
          include: SHIPPING_METHOD_WITH_ZONES_INCLUDE,
          orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
        }),
        readStorePickupInfo(tx),
      ]);

      return {
        methods: rows.map(serializeShippingMethod),
        storePickupInfo,
      };
    });

    return { success: true, data: result };
  } catch (error: unknown) {
    if (error instanceof ShippingDomainValidationError) {
      return { success: false, error: error.message };
    }
    console.error("[ShippingConfigService] Error al reordenar métodos:", error);
    return {
      success: false,
      error: "Ocurrió un error inesperado al reordenar los métodos de envío.",
    };
  }
}

// =========================================================================
// COTIZACIÓN PÚBLICA, VALIDACIÓN DE DESTINO (S18/S19) Y CHECKOUT (PARTE 4a)
// =========================================================================

export interface VariantPricingInput {
  price: Prisma.Decimal | number | string | null;
  product: {
    price: Prisma.Decimal | number | string;
    discountActive: boolean;
    discountPercentage: Prisma.Decimal | number | string | null;
    discountPrice: Prisma.Decimal | number | string | null;
    discountStartDate: Date | null;
    discountEndDate: Date | null;
  };
}

export interface EffectiveVariantPricing {
  listPrice: number;
  unitDiscount: number;
  finalUnitPrice: number;
  isPromoActive: boolean;
  discountPercentage: number | null;
}

/**
 * Reproduce EXACTAMENTE el cálculo de precios promocionales vigente de checkoutActions.ts
 * para garantizar 100% de paridad en subtotal bruto, descuento y precio unitario efectivo.
 */
export function resolveEffectiveVariantPricing(
  variant: VariantPricingInput,
  now: Date = new Date()
): EffectiveVariantPricing {
  const promo = resolveEffectiveProductPromo(variant.product, now);
  const listPrice =
    variant.price !== null ? Number(variant.price) : Number(variant.product.price);

  let finalUnitPrice = listPrice;
  let unitDiscount = 0;

  if (promo.isPromoActive && promo.discountPercentage) {
    unitDiscount =
      Math.round(((listPrice * promo.discountPercentage) / 100) * 100) / 100;
    finalUnitPrice = Math.max(
      0,
      Math.round((listPrice - unitDiscount) * 100) / 100
    );
  }

  return {
    listPrice,
    unitDiscount,
    finalUnitPrice,
    isPromoActive: promo.isPromoActive,
    discountPercentage: promo.discountPercentage,
  };
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Consulta pública (solo lectura) de provincias activas del catálogo oficial Georef.
 */
export async function listPublicGeorefProvincesService(
  options?: ShippingConfigServiceOptions
): Promise<GeorefProvincesListResult> {
  try {
    const db = getDbClient(options);
    const provinces = await db.georefProvince.findMany({
      where: { active: true },
      select: {
        id: true,
        name: true,
        fullName: true,
        isoId: true,
      },
      orderBy: { name: "asc" },
    });
    return { success: true, data: provinces };
  } catch (error: unknown) {
    console.error("[ShippingConfigService] Error al listar provincias públicas:", error);
    return {
      success: false,
      error: "No pudimos cargar las provincias disponibles. Intentá nuevamente.",
    };
  }
}

/**
 * Consulta pública (solo lectura) de localidades activas de una provincia del catálogo Georef.
 */
export async function listPublicGeorefLocalitiesService(
  input: ListGeorefLocalitiesInput,
  options?: ShippingConfigServiceOptions
): Promise<GeorefLocalitiesListResult> {
  try {
    const parsed = ListGeorefLocalitiesSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: S18_ERR_PROVINCE_REQUIRED };
    }

    const db = getDbClient(options);
    const localities = await db.georefLocality.findMany({
      where: {
        provinceId: parsed.data.provinceId,
        active: true,
      },
      select: {
        id: true,
        provinceId: true,
        name: true,
        category: true,
        departmentName: true,
      },
      orderBy: [{ name: "asc" }, { departmentName: "asc" }],
    });
    return { success: true, data: localities };
  } catch (error: unknown) {
    console.error("[ShippingConfigService] Error al listar localidades públicas:", error);
    return {
      success: false,
      error: "No pudimos cargar las localidades de la provincia seleccionada.",
    };
  }
}

export type ValidateDestinationResult =
  | { valid: true; destination: ValidatedShippingDestination }
  | { valid: false; error: string; fieldErrors: Record<string, string> };

/**
 * Valida provincia y localidad contra el catálogo local oficial de Georef
 * aplicando exactamente los mensajes de RF-19 S18.
 */
export async function validateShippingDestinationTx(
  db: Prisma.TransactionClient | typeof prisma,
  input: { provinceId?: string | null; localityId?: string | null }
): Promise<ValidateDestinationResult> {
  const provinceId = typeof input.provinceId === "string" ? input.provinceId.trim() : "";
  const localityId = typeof input.localityId === "string" ? input.localityId.trim() : "";

  if (!provinceId) {
    return {
      valid: false,
      error: S18_ERR_PROVINCE_REQUIRED,
      fieldErrors: { provinceId: S18_ERR_PROVINCE_REQUIRED },
    };
  }

  if (!localityId) {
    return {
      valid: false,
      error: S18_ERR_LOCALITY_REQUIRED,
      fieldErrors: { localityId: S18_ERR_LOCALITY_REQUIRED },
    };
  }

  const [province, locality] = await Promise.all([
    db.georefProvince.findUnique({
      where: { id: provinceId },
      select: { id: true, name: true, active: true },
    }),
    db.georefLocality.findUnique({
      where: { id: localityId },
      select: {
        id: true,
        provinceId: true,
        name: true,
        departmentName: true,
        active: true,
      },
    }),
  ]);

  if (!province || !province.active) {
    return {
      valid: false,
      error: S18_ERR_PROVINCE_INVALID,
      fieldErrors: { provinceId: S18_ERR_PROVINCE_INVALID },
    };
  }

  if (!locality || !locality.active) {
    return {
      valid: false,
      error: S18_ERR_LOCALITY_INVALID,
      fieldErrors: { localityId: S18_ERR_LOCALITY_INVALID },
    };
  }

  if (locality.provinceId !== province.id) {
    return {
      valid: false,
      error: S18_ERR_LOCALITY_WRONG_PROVINCE,
      fieldErrors: { localityId: S18_ERR_LOCALITY_WRONG_PROVINCE },
    };
  }

  return {
    valid: true,
    destination: {
      provinceId: province.id,
      provinceName: province.name,
      localityId: locality.id,
      localityName: locality.name,
      departmentName: locality.departmentName,
    },
  };
}

/**
 * Evalúa si un método activo coincide con el destino (S19/S20) y cumple
 * los límites de monto (S5) y envío gratis (S6) sobre el subtotal DESPUÉS de descuentos y SIN envío.
 */
export function evaluateShippingMethodForDestination(
  method: ShippingMethodWithZonesRow,
  destination: ValidatedShippingDestination,
  subtotalAfterDiscounts: number
): QuotedShippingMethod | null {
  if (!method.active) {
    return null;
  }

  // 1. Coincidencia de zona únicamente por IDs oficiales del catálogo (S19 y S20)
  let zoneMatched: string | null = null;
  if (method.zoneMode === ShippingZoneMode.TODO_EL_PAIS) {
    zoneMatched = "Todo el país";
  } else {
    const rootEntries = method.zoneEntries.filter(
      (entry) => entry.kind !== ShippingZoneEntryKind.EXCLUSION_LOCALIDAD
    );

    // (a) Inclusión explícita por ID de localidad
    const directLocalityMatch = rootEntries.find(
      (entry) =>
        entry.kind === ShippingZoneEntryKind.LOCALIDAD &&
        entry.localityId === destination.localityId
    );

    if (directLocalityMatch) {
      zoneMatched = `${destination.localityName} (${destination.provinceName})`;
    } else {
      // (b) Entrada "Toda la provincia" sin exclusión de la localidad elegida
      const provinceMatch = rootEntries.find((entry) => {
        if (
          entry.kind !== ShippingZoneEntryKind.PROVINCIA ||
          entry.provinceId !== destination.provinceId
        ) {
          return false;
        }
        const isExcluded = entry.exclusions.some(
          (ex) => ex.localityId === destination.localityId
        );
        return !isExcluded;
      });

      if (provinceMatch) {
        const base = `${provinceMatch.province.name} (toda la provincia)`;
        const excludedNames = provinceMatch.exclusions
          .map((ex) => ex.locality?.name)
          .filter((name): name is string => Boolean(name));
        zoneMatched =
          excludedNames.length > 0
            ? `${base} excepto: ${excludedNames.join(", ")}`
            : base;
      }
    }
  }

  if (zoneMatched === null) {
    return null;
  }

  // 2. Reglas de disponibilidad por monto (S5 — extremos inclusivos)
  const normalizedSubtotal = roundMoney(subtotalAfterDiscounts);
  const minAmount =
    method.minOrderAmount !== null ? Number(method.minOrderAmount) : null;
  const maxAmount =
    method.maxOrderAmount !== null ? Number(method.maxOrderAmount) : null;

  if (minAmount !== null && normalizedSubtotal < minAmount) {
    return null;
  }
  if (maxAmount !== null && normalizedSubtotal > maxAmount) {
    return null;
  }

  // 3. Precio final y envío gratis desde un monto (S6)
  const basePrice = roundMoney(Number(method.price));
  const freeFrom =
    method.freeShippingFromAmount !== null
      ? Number(method.freeShippingFromAmount)
      : null;

  const freeShippingApplied =
    freeFrom !== null && normalizedSubtotal >= freeFrom;
  const finalPrice = freeShippingApplied ? 0 : basePrice;

  return {
    id: method.id,
    systemKey: method.systemKey,
    name: method.name,
    description: method.description,
    type: method.type,
    requiresAddress: method.type === ShippingMethodType.DOMICILIO,
    basePrice,
    finalPrice,
    freeShippingApplied,
    isFree: finalPrice === 0,
    freeShippingFromAmount: freeFrom,
    estimatedDaysMin: method.estimatedDaysMin,
    estimatedDaysMax: method.estimatedDaysMax,
    estimatedDeliveryText: formatEstimatedDeliveryText(
      method.type,
      method.estimatedDaysMin,
      method.estimatedDaysMax
    ),
    displayOrder: method.displayOrder,
    zoneMatched,
  };
}

/**
 * Cotiza los métodos de envío activos disponibles para un destino validado y un subtotal
 * ya calculado en el servidor (después de descuentos y sin envío).
 */
export async function quoteShippingForDestinationTx(
  db: Prisma.TransactionClient | typeof prisma,
  params: {
    provinceId: string;
    localityId: string;
    subtotalGross: number;
    totalDiscount: number;
    subtotalAfterDiscounts: number;
  }
): Promise<ShippingQuoteResult> {
  const destCheck = await validateShippingDestinationTx(db, {
    provinceId: params.provinceId,
    localityId: params.localityId,
  });

  if (!destCheck.valid) {
    return {
      success: false,
      code: "DESTINATION_INVALID",
      error: destCheck.error,
      fieldErrors: destCheck.fieldErrors,
    };
  }

  const [activeMethods, storePickupInfo] = await Promise.all([
    db.shippingMethod.findMany({
      where: { active: true },
      include: SHIPPING_METHOD_WITH_ZONES_INCLUDE,
      orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
    }),
    readStorePickupInfo(db),
  ]);

  const quotedMethods: QuotedShippingMethod[] = [];
  for (const method of activeMethods) {
    const evaluated = evaluateShippingMethodForDestination(
      method,
      destCheck.destination,
      params.subtotalAfterDiscounts
    );
    if (evaluated) {
      quotedMethods.push(evaluated);
    }
  }

  return {
    success: true,
    data: {
      destination: destCheck.destination,
      subtotalGross: roundMoney(params.subtotalGross),
      totalDiscount: roundMoney(params.totalDiscount),
      subtotalAfterDiscounts: roundMoney(params.subtotalAfterDiscounts),
      methods: quotedMethods,
      storePickupInfo,
    },
  };
}

/**
 * Cotización de carrito en servidor (checkout):
 * Recibe solo provincia, localidad e ítems (`variantId`, `quantity`).
 * Calcula el subtotal después de descuentos exclusivamente desde la BD.
 */
export async function quoteCartShippingService(
  input: QuoteCartShippingInput,
  options?: ShippingConfigServiceOptions
): Promise<ShippingQuoteResult> {
  try {
    const parsed = QuoteCartShippingSchema.safeParse(input);
    if (!parsed.success) {
      const { firstMessage, fieldErrors } = extractZodFieldErrors(parsed.error);
      const isDestError =
        Boolean(fieldErrors.provinceId) || Boolean(fieldErrors.localityId);
      return {
        success: false,
        code: isDestError ? "DESTINATION_INVALID" : "VALIDATION_ERROR",
        error: firstMessage,
        fieldErrors,
      };
    }

    const db = getDbClient(options);

    // Consolidar cantidades por variantId
    const qtyByVariant = new Map<string, number>();
    for (const item of parsed.data.items) {
      qtyByVariant.set(
        item.variantId,
        (qtyByVariant.get(item.variantId) ?? 0) + item.quantity
      );
    }
    const variantIds = Array.from(qtyByVariant.keys());

    const variants = await db.productVariant.findMany({
      where: { id: { in: variantIds } },
      select: {
        id: true,
        price: true,
        product: {
          select: {
            id: true,
            name: true,
            price: true,
            active: true,
            discountActive: true,
            discountPercentage: true,
            discountPrice: true,
            discountStartDate: true,
            discountEndDate: true,
          },
        },
      },
    });

    const variantMap = new Map(variants.map((v) => [v.id, v]));
    const now = new Date();
    let subtotalGross = 0;
    let totalDiscount = 0;
    let subtotalAfterDiscounts = 0;

    for (const [variantId, quantity] of qtyByVariant.entries()) {
      const variant = variantMap.get(variantId);
      if (!variant || !variant.product.active) {
        return {
          success: false,
          code: "CART_EMPTY_OR_INVALID",
          error:
            "Uno o más artículos del carrito ya no se encuentran disponibles.",
        };
      }
      const pricing = resolveEffectiveVariantPricing(variant, now);
      subtotalGross += pricing.listPrice * quantity;
      totalDiscount += pricing.unitDiscount * quantity;
      subtotalAfterDiscounts += pricing.finalUnitPrice * quantity;
    }

    return await quoteShippingForDestinationTx(db, {
      provinceId: parsed.data.provinceId,
      localityId: parsed.data.localityId,
      subtotalGross,
      totalDiscount,
      subtotalAfterDiscounts,
    });
  } catch (error: unknown) {
    console.error("[ShippingConfigService] Error en quoteCartShippingService:", error);
    return {
      success: false,
      code: "INTERNAL_ERROR",
      error: "No pudimos cotizar los envíos para tu destino. Intentá nuevamente.",
    };
  }
}

/**
 * Cotización de ficha de producto (S10):
 * Recibe solo provincia, localidad, `productId` (y opcionalmente `variantId` y `quantity`).
 * Calcula el precio efectivo tras promociones RF-27 exclusivamente desde la BD.
 */
export async function quoteProductShippingService(
  input: QuoteProductShippingInput,
  options?: ShippingConfigServiceOptions
): Promise<ShippingQuoteResult> {
  try {
    const parsed = QuoteProductShippingSchema.safeParse(input);
    if (!parsed.success) {
      const { firstMessage, fieldErrors } = extractZodFieldErrors(parsed.error);
      const isDestError =
        Boolean(fieldErrors.provinceId) || Boolean(fieldErrors.localityId);
      return {
        success: false,
        code: isDestError ? "DESTINATION_INVALID" : "VALIDATION_ERROR",
        error: firstMessage,
        fieldErrors,
      };
    }

    const db = getDbClient(options);
    const now = new Date();
    let pricing: EffectiveVariantPricing;

    if (parsed.data.variantId) {
      const variant = await db.productVariant.findUnique({
        where: { id: parsed.data.variantId },
        select: {
          id: true,
          productId: true,
          price: true,
          product: {
            select: {
              id: true,
              price: true,
              active: true,
              discountActive: true,
              discountPercentage: true,
              discountPrice: true,
              discountStartDate: true,
              discountEndDate: true,
            },
          },
        },
      });
      if (
        !variant ||
        variant.productId !== parsed.data.productId ||
        !variant.product.active
      ) {
        return {
          success: false,
          code: "CART_EMPTY_OR_INVALID",
          error: "El producto seleccionado no está disponible para cotizar envío.",
        };
      }
      pricing = resolveEffectiveVariantPricing(variant, now);
    } else {
      const product = await db.product.findUnique({
        where: { id: parsed.data.productId },
        select: {
          id: true,
          price: true,
          active: true,
          discountActive: true,
          discountPercentage: true,
          discountPrice: true,
          discountStartDate: true,
          discountEndDate: true,
        },
      });
      if (!product || !product.active) {
        return {
          success: false,
          code: "CART_EMPTY_OR_INVALID",
          error: "El producto seleccionado no está disponible para cotizar envío.",
        };
      }
      pricing = resolveEffectiveVariantPricing({ price: null, product }, now);
    }

    const qty = parsed.data.quantity;
    return await quoteShippingForDestinationTx(db, {
      provinceId: parsed.data.provinceId,
      localityId: parsed.data.localityId,
      subtotalGross: pricing.listPrice * qty,
      totalDiscount: pricing.unitDiscount * qty,
      subtotalAfterDiscounts: pricing.finalUnitPrice * qty,
    });
  } catch (error: unknown) {
    console.error("[ShippingConfigService] Error en quoteProductShippingService:", error);
    return {
      success: false,
      code: "INTERNAL_ERROR",
      error: "No pudimos cotizar el envío para este producto. Intentá nuevamente.",
    };
  }
}

export interface ResolvedCheckoutShippingSnapshot {
  // Snapshot RF-19 (S8)
  shippingMethodId: string;
  shippingMethodName: string;
  shippingMethodType: ShippingMethodType;
  shippingCost: number;
  shippingFreeApplied: boolean;
  shippingZoneMatched: string;
  shippingProvinceId: string;
  shippingProvinceName: string;
  shippingLocalityId: string;
  shippingLocalityName: string;
  // Campos legados compatibles (hasta slice 6)
  legacyShippingMethod: string;
  effectiveAddress: string;
  effectiveCity: string;
  effectivePostalCode: string | null;
}

export type CheckoutShippingErrorCode =
  | "DESTINATION_INVALID"
  | "POSTAL_CODE_INVALID"
  | "ADDRESS_REQUIRED"
  | "EXPECTED_SHIPPING_COST_REQUIRED"
  | "SHIPPING_METHOD_UNAVAILABLE"
  | "SHIPPING_PRICE_CHANGED";

export type ResolveCheckoutShippingResult =
  | { success: true; snapshot: ResolvedCheckoutShippingSnapshot }
  | {
      success: false;
      code: CheckoutShippingErrorCode;
      error: string;
      recalculatedShippingCost?: number;
      freeShippingApplied?: boolean;
    };

/**
 * Recalcula y valida el envío seleccionado DENTRO de la misma transacción que crea la orden.
 * - Valida destino oficial contra Georef (S18).
 * - Verifica que el método exista, esté activo y aplique al destino y subtotal tras descuentos (S5/S6/S19/S20).
 * - Exige `expectedShippingCost` y rechaza si difiere del costo recalculado en servidor.
 * - Exige dirección y formato de CP válido únicamente para métodos `DOMICILIO` (S2/S18/S19).
 * - Construye el snapshot S8 inmutable + valores compatibles en campos legados.
 */
export async function resolveAndValidateCheckoutShippingTx(
  tx: Prisma.TransactionClient,
  params: {
    shippingMethodId?: string | null;
    provinceId?: string | null;
    localityId?: string | null;
    shippingAddress?: string | null;
    shippingPostalCode?: string | null;
    expectedShippingCost?: number | null;
    subtotalAfterDiscounts: number;
  }
): Promise<ResolveCheckoutShippingResult> {
  // 1. Validar destino oficial (S18)
  const destCheck = await validateShippingDestinationTx(tx, {
    provinceId: params.provinceId,
    localityId: params.localityId,
  });
  if (!destCheck.valid) {
    return {
      success: false,
      code: "DESTINATION_INVALID",
      error: destCheck.error,
    };
  }

  // 2. Validar existencia, vigencia y elegibilidad del método
  const methodId =
    typeof params.shippingMethodId === "string" ? params.shippingMethodId.trim() : "";
  if (!methodId) {
    return {
      success: false,
      code: "SHIPPING_METHOD_UNAVAILABLE",
      error: SHIPPING_METHOD_UNAVAILABLE_ERROR,
    };
  }

  const [methodRow, storePickupInfo] = await Promise.all([
    tx.shippingMethod.findUnique({
      where: { id: methodId },
      include: SHIPPING_METHOD_WITH_ZONES_INCLUDE,
    }),
    readStorePickupInfo(tx),
  ]);

  if (!methodRow || !methodRow.active) {
    return {
      success: false,
      code: "SHIPPING_METHOD_UNAVAILABLE",
      error: SHIPPING_METHOD_UNAVAILABLE_ERROR,
    };
  }

  const evaluated = evaluateShippingMethodForDestination(
    methodRow,
    destCheck.destination,
    params.subtotalAfterDiscounts
  );

  if (!evaluated) {
    return {
      success: false,
      code: "SHIPPING_METHOD_UNAVAILABLE",
      error: SHIPPING_METHOD_UNAVAILABLE_ERROR,
    };
  }

  // 3. Exigir expectedShippingCost y verificar que coincida exactamente con el recalculado en servidor
  if (
    params.expectedShippingCost === undefined ||
    params.expectedShippingCost === null ||
    Number.isNaN(params.expectedShippingCost)
  ) {
    return {
      success: false,
      code: "EXPECTED_SHIPPING_COST_REQUIRED",
      error: SHIPPING_EXPECTED_COST_REQUIRED_ERROR,
      recalculatedShippingCost: evaluated.finalPrice,
      freeShippingApplied: evaluated.freeShippingApplied,
    };
  }

  if (Math.abs(evaluated.finalPrice - params.expectedShippingCost) > 0.01) {
    return {
      success: false,
      code: "SHIPPING_PRICE_CHANGED",
      error: SHIPPING_PRICE_CHANGED_ERROR,
      recalculatedShippingCost: evaluated.finalPrice,
      freeShippingApplied: evaluated.freeShippingApplied,
    };
  }

  // 4. Validar dirección y CP solo para DOMICILIO (S2, S18, S19)
  let effectiveAddress: string;
  let effectiveCity: string;
  let effectivePostalCode: string | null;

  if (methodRow.type === ShippingMethodType.DOMICILIO) {
    const trimmedAddress = (params.shippingAddress ?? "").trim();
    if (trimmedAddress.length < 5) {
      return {
        success: false,
        code: "ADDRESS_REQUIRED",
        error:
          "La dirección de entrega (calle y número) es obligatoria para envíos a domicilio.",
      };
    }

    const cpCheck = normalizeAndValidatePostalCode(params.shippingPostalCode);
    if (!cpCheck.valid) {
      return {
        success: false,
        code: "POSTAL_CODE_INVALID",
        error: cpCheck.error,
      };
    }

    effectiveAddress = trimmedAddress;
    effectiveCity = destCheck.destination.localityName;
    effectivePostalCode = cpCheck.normalized;
  } else {
    // RETIRO: no exige dirección ni CP; usa dirección del local desde StoreSetting (S4)
    effectiveAddress = `Retiro en Salón — ${storePickupInfo.storeAddress}, ${storePickupInfo.storeCity}`;
    effectiveCity = storePickupInfo.storeCity;
    effectivePostalCode = null;
  }

  // 5. Campo legado compatible hasta el slice 6
  const legacyShippingMethod =
    methodRow.systemKey ??
    (methodRow.type === ShippingMethodType.RETIRO
      ? "RETIRO_LOCAL"
      : "ENVIO_DOMICILIO");

  return {
    success: true,
    snapshot: {
      shippingMethodId: methodRow.id,
      shippingMethodName: methodRow.name,
      shippingMethodType: methodRow.type,
      shippingCost: evaluated.finalPrice,
      shippingFreeApplied: evaluated.freeShippingApplied,
      shippingZoneMatched: evaluated.zoneMatched,
      shippingProvinceId: destCheck.destination.provinceId,
      shippingProvinceName: destCheck.destination.provinceName,
      shippingLocalityId: destCheck.destination.localityId,
      shippingLocalityName: destCheck.destination.localityName,
      legacyShippingMethod,
      effectiveAddress,
      effectiveCity,
      effectivePostalCode,
    },
  };
}
