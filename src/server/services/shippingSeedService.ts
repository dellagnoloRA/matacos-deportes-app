import {
  Prisma,
  ShippingMethodType,
  ShippingZoneEntryKind,
  ShippingZoneMode,
} from "@prisma/client";
import { prisma } from "../../lib/prisma";
import {
  bootstrapGeorefCatalog,
  type BootstrapGeorefCatalogOptions,
  type BootstrapGeorefCatalogResult,
} from "./georefSyncService";

export const FORMOSA_PROVINCE_ID = "34";
export const FORMOSA_CAPITAL_LOCALITY_ID = "34014020";
export const DEFAULT_CADETERIA_PRICE = 2500;
export const SHIPPING_CONFIG_PERMISSION = "ecommerce.envios_configurar";

export const SHIPPING_SYSTEM_KEYS = {
  RETIRO_LOCAL: "RETIRO_LOCAL",
  CADETERIA_FORMOSA: "CADETERIA_FORMOSA",
} as const;

export type ShippingSystemKey =
  (typeof SHIPPING_SYSTEM_KEYS)[keyof typeof SHIPPING_SYSTEM_KEYS];

export interface SeedShippingMethodsOptions {
  tx?: Prisma.TransactionClient;
}

export interface SeedShippingMethodsResult {
  createdCount: number;
  skippedCount: number;
  createdSystemKeys: ShippingSystemKey[];
  skippedSystemKeys: ShippingSystemKey[];
  cadeteriaPriceUsed: number;
}

async function seedDefaultShippingMethodsInTx(
  tx: Prisma.TransactionClient
): Promise<SeedShippingMethodsResult> {
  const formosaLocality = await tx.georefLocality.findUnique({
    where: { id: FORMOSA_CAPITAL_LOCALITY_ID },
    select: { id: true, provinceId: true, name: true, active: true },
  });

  if (!formosaLocality) {
    throw new Error(
      `No se encontró la localidad oficial Formosa (ID ${FORMOSA_CAPITAL_LOCALITY_ID}) en el catálogo Georef. Ejecutá 'pnpm georef:sync' antes de sembrar los métodos de envío.`
    );
  }

  if (!formosaLocality.active) {
    throw new Error(
      `La localidad oficial Formosa (ID ${FORMOSA_CAPITAL_LOCALITY_ID}) está inactiva en el catálogo Georef. Ejecutá 'pnpm georef:sync' antes de sembrar los métodos de envío.`
    );
  }

  const storeSetting = await tx.storeSetting.findUnique({
    where: { id: "default" },
    select: { cadeteriaCost: true },
  });

  const cadeteriaPriceDecimal =
    storeSetting?.cadeteriaCost !== null &&
    storeSetting?.cadeteriaCost !== undefined
      ? storeSetting.cadeteriaCost
      : new Prisma.Decimal(DEFAULT_CADETERIA_PRICE);
  const cadeteriaPriceUsed = Number(cadeteriaPriceDecimal);

  const createdSystemKeys: ShippingSystemKey[] = [];
  const skippedSystemKeys: ShippingSystemKey[] = [];

  // 1. Retiro en local (solo crea si no existe; nunca actualiza, renombra ni reactiva)
  const existingRetiro = await tx.shippingMethod.findUnique({
    where: { systemKey: SHIPPING_SYSTEM_KEYS.RETIRO_LOCAL },
    select: { id: true },
  });

  if (!existingRetiro) {
    await tx.shippingMethod.create({
      data: {
        systemKey: SHIPPING_SYSTEM_KEYS.RETIRO_LOCAL,
        name: "Retiro en local",
        description:
          "Retirá tu compra sin cargo en nuestro local de Saavedra 241, Formosa Capital.",
        active: true,
        displayOrder: 0,
        type: ShippingMethodType.RETIRO,
        price: new Prisma.Decimal(0),
        estimatedDaysMin: 0,
        estimatedDaysMax: 1,
        zoneMode: ShippingZoneMode.TODO_EL_PAIS,
      },
    });
    createdSystemKeys.push(SHIPPING_SYSTEM_KEYS.RETIRO_LOCAL);
  } else {
    skippedSystemKeys.push(SHIPPING_SYSTEM_KEYS.RETIRO_LOCAL);
  }

  // 2. Cadetería Formosa Capital (solo crea si no existe; nunca actualiza, renombra ni reactiva)
  const existingCadeteria = await tx.shippingMethod.findUnique({
    where: { systemKey: SHIPPING_SYSTEM_KEYS.CADETERIA_FORMOSA },
    select: { id: true },
  });

  if (!existingCadeteria) {
    await tx.shippingMethod.create({
      data: {
        systemKey: SHIPPING_SYSTEM_KEYS.CADETERIA_FORMOSA,
        name: "Cadetería Formosa Capital",
        description:
          "Entrega a domicilio dentro de Formosa Capital mediante cadetería local.",
        active: true,
        displayOrder: 1,
        type: ShippingMethodType.DOMICILIO,
        price: cadeteriaPriceDecimal,
        estimatedDaysMin: 0,
        estimatedDaysMax: 1,
        zoneMode: ShippingZoneMode.PROVINCIA_LOCALIDAD,
        zoneEntries: {
          create: [
            {
              kind: ShippingZoneEntryKind.LOCALIDAD,
              provinceId: formosaLocality.provinceId,
              localityId: formosaLocality.id,
            },
          ],
        },
      },
    });
    createdSystemKeys.push(SHIPPING_SYSTEM_KEYS.CADETERIA_FORMOSA);
  } else {
    skippedSystemKeys.push(SHIPPING_SYSTEM_KEYS.CADETERIA_FORMOSA);
  }

  return {
    createdCount: createdSystemKeys.length,
    skippedCount: skippedSystemKeys.length,
    createdSystemKeys,
    skippedSystemKeys,
    cadeteriaPriceUsed,
  };
}

/**
 * Siembra de forma idempotente los métodos de envío iniciales ("Retiro en local" y
 * "Cadetería Formosa Capital"). Busca por `systemKey` y solo crea si no existe:
 * nunca sobrescribe, renombra ni reactiva un método ya existente.
 *
 * Requiere que el catálogo Georef tenga cargada la localidad 34014020 (Formosa).
 */
export async function seedDefaultShippingMethods(
  options: SeedShippingMethodsOptions = {}
): Promise<SeedShippingMethodsResult> {
  if (options.tx) {
    return seedDefaultShippingMethodsInTx(options.tx);
  }

  return prisma.$transaction((tx) => seedDefaultShippingMethodsInTx(tx), {
    maxWait: 10_000,
    timeout: 30_000,
  });
}

export type BootstrapGeorefAndShippingOptions = BootstrapGeorefCatalogOptions;

export interface BootstrapGeorefAndShippingResult {
  georef: BootstrapGeorefCatalogResult;
  shipping: SeedShippingMethodsResult;
}

/**
 * Orquestación de arranque productivo (RF-19 Parte 2b):
 * 1) Asegura que el catálogo Georef tenga datos (sin llamadas externas si ya está poblado;
 *    si está vacío intenta Georef 2.1 con timeout corto y cae a la copia oficial local).
 * 2) Siembra de forma idempotente los métodos de envío por systemKey.
 */
export async function bootstrapGeorefAndShipping(
  options: BootstrapGeorefAndShippingOptions = {}
): Promise<BootstrapGeorefAndShippingResult> {
  const georef = await bootstrapGeorefCatalog(options);
  const shipping = await seedDefaultShippingMethods({ tx: options.tx });
  return { georef, shipping };
}
