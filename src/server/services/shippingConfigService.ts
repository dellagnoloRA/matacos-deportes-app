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
  ReorderShippingMethodsSchema,
  S20_ERR_EXCLUDED_LOCALITY_INVALID,
  S20_ERR_EXCLUDED_LOCALITY_WRONG_PROVINCE,
  S20_ERR_EXCLUSION_ONLY_ON_PROVINCE,
  S20_ERR_LOCALITY_INCLUDED_AND_EXCLUDED,
  ShippingMethodInputSchema,
  ToggleShippingMethodActiveSchema,
  UpdateShippingMethodSchema,
  formatShippingZonePreview,
  type CreateShippingMethodInput,
  type DeleteShippingMethodInput,
  type GeorefLocalityOption,
  type GeorefProvinceOption,
  type ListGeorefLocalitiesInput,
  type ParsedShippingZoneEntryInput,
  type ReorderShippingMethodsInput,
  type SerializedShippingMethod,
  type SerializedShippingZoneEntry,
  type StorePickupInfo,
  type ToggleShippingMethodActiveInput,
  type UpdateShippingMethodInput,
} from "@/schemas/shippingConfig";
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

async function readStorePickupInfo(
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
