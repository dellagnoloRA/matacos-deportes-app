/**
 * Suite de pruebas RF-19 (Parte 4a/4b — Cotización y Validación de Destino)
 * Cubre S4, S5, S6, S7, S10, S18, S19 y criterios de aceptación 1, 2, 3, 4, 5, 5b,
 * 6, 7, 11, 15, 17, 19, 20, 21, 24, 25, 28 + paridad exacta de precios promocionales
 * + validación S18 ante campos ausentes/no-string + casos de error de cotizaciones públicas.
 *
 * Todas las escrituras en BD corren dentro de transacciones descartadas por rollback.
 */
import fs from "fs/promises";
import path from "path";
import {
  ShippingMethodType,
  ShippingZoneEntryKind,
  ShippingZoneMode,
  type Prisma,
} from "@prisma/client";
import { prisma } from "../src/lib/prisma";
import { syncGeorefCatalogFromCsv } from "../src/server/services/georefSyncService";
import { resolveEffectiveProductPromo } from "../src/server/services/landingService";
import {
  FORMOSA_CAPITAL_LOCALITY_ID,
  FORMOSA_PROVINCE_ID,
} from "../src/server/services/shippingSeedService";
import {
  QuoteDestinationSchema,
  S18_ERR_LOCALITY_INVALID,
  S18_ERR_LOCALITY_REQUIRED,
  S18_ERR_LOCALITY_WRONG_PROVINCE,
  S18_ERR_POSTAL_CODE_INVALID,
  S18_ERR_PROVINCE_INVALID,
  S18_ERR_PROVINCE_REQUIRED,
  normalizeAndValidatePostalCode,
  type QuoteCartShippingInput,
  type QuoteProductShippingInput,
} from "../src/schemas/shippingConfig";
import {
  listPublicGeorefLocalitiesService,
  listPublicGeorefProvincesService,
  quoteCartShippingService,
  quoteProductShippingService,
  resolveEffectiveVariantPricing,
} from "../src/server/services/shippingConfigService";

class RollbackSentinelError extends Error {
  constructor() {
    super("__TEST_ROLLBACK_SENTINEL__");
    this.name = "RollbackSentinelError";
  }
}

async function runInRolledBackTx(
  fn: (tx: Prisma.TransactionClient) => Promise<void>
): Promise<void> {
  try {
    await prisma.$transaction(
      async (tx) => {
        await fn(tx);
        throw new RollbackSentinelError();
      },
      { maxWait: 10_000, timeout: 60_000 }
    );
  } catch (error: unknown) {
    if (error instanceof RollbackSentinelError) {
      return;
    }
    throw error;
  }
}

const CLORINDA_LOCALITY_ID = "34049010";
const CHACO_PROVINCE_ID = "22";
const RESISTENCIA_LOCALITY_ID = "22140060";
const CORDOBA_PROVINCE_ID = "14";
const CORDOBA_LOCALITY_ID = "14014010";

async function setupQuoteFixtureInTx(
  tx: Prisma.TransactionClient,
  provincesCsv: string,
  localitiesCsv: string
) {
  await tx.georefLocality.updateMany({ data: { active: false } });
  await tx.georefProvince.updateMany({ data: { active: false } });
  await syncGeorefCatalogFromCsv(provincesCsv, localitiesCsv, {
    tx,
    force: true,
  });

  await tx.shippingMethod.updateMany({ data: { active: false } });

  const ts = Date.now();
  const category = await tx.category.create({
    data: { name: `QuoteCat_${ts}`, slug: `quote-cat-${ts}` },
  });
  const brand = await tx.brand.create({
    data: { name: `QuoteBrand_${ts}`, slug: `quote-brand-${ts}` },
  });
  const discipline = await tx.discipline.create({
    data: { name: `QuoteDisc_${ts}`, slug: `quote-disc-${ts}` },
  });

  async function createItem(params: {
    suffix: string;
    price: number;
    variantPrice?: number | null;
    discountActive?: boolean;
    discountPercentage?: number | null;
    active?: boolean;
  }) {
    const product = await tx.product.create({
      data: {
        name: `Prod Quote ${params.suffix}`,
        slug: `prod-quote-${params.suffix}-${ts}`,
        price: params.price,
        discountActive: params.discountActive ?? false,
        discountPercentage: params.discountPercentage ?? null,
        categoryId: category.id,
        brandId: brand.id,
        disciplineId: discipline.id,
        active: params.active ?? true,
        status: "PUBLISHED",
      },
    });
    const variant = await tx.productVariant.create({
      data: {
        productId: product.id,
        size: "L",
        color: "Negro",
        sku: `SKU-Q-${params.suffix}-${ts}`,
        stockStore: 20,
        stockWarehouse: 10,
        stockReserved: 0,
        price: params.variantPrice ?? null,
      },
    });
    return { product, variant };
  }

  const motoFormosa = await tx.shippingMethod.create({
    data: {
      name: "Moto Formosa",
      description: "Envío urbano en moto dentro de Formosa Capital",
      active: true,
      displayOrder: 1,
      type: ShippingMethodType.DOMICILIO,
      price: 2500,
      estimatedDaysMin: 0,
      estimatedDaysMax: 1,
      minOrderAmount: 10000,
      maxOrderAmount: 200000,
      freeShippingFromAmount: 80000,
      zoneMode: ShippingZoneMode.PROVINCIA_LOCALIDAD,
      zoneEntries: {
        create: [
          {
            kind: ShippingZoneEntryKind.LOCALIDAD,
            provinceId: FORMOSA_PROVINCE_ID,
            localityId: FORMOSA_CAPITAL_LOCALITY_ID,
          },
        ],
      },
    },
  });

  const interiorFormosa = await tx.shippingMethod.create({
    data: {
      name: "Envío interior de Formosa",
      description: "Despacho a localidades del interior de Formosa",
      active: true,
      displayOrder: 2,
      type: ShippingMethodType.DOMICILIO,
      price: 6000,
      estimatedDaysMin: 2,
      estimatedDaysMax: 4,
      zoneMode: ShippingZoneMode.PROVINCIA_LOCALIDAD,
    },
  });
  const formosaProvEntry = await tx.shippingZoneEntry.create({
    data: {
      shippingMethodId: interiorFormosa.id,
      kind: ShippingZoneEntryKind.PROVINCIA,
      provinceId: FORMOSA_PROVINCE_ID,
    },
  });
  await tx.shippingZoneEntry.create({
    data: {
      shippingMethodId: interiorFormosa.id,
      kind: ShippingZoneEntryKind.EXCLUSION_LOCALIDAD,
      provinceId: FORMOSA_PROVINCE_ID,
      localityId: FORMOSA_CAPITAL_LOCALITY_ID,
      parentEntryId: formosaProvEntry.id,
    },
  });

  const retiroLocal = await tx.shippingMethod.create({
    data: {
      name: "Retiro en local (test)",
      description: "Retirá en Saavedra 241",
      active: true,
      displayOrder: 0,
      type: ShippingMethodType.RETIRO,
      price: 0,
      estimatedDaysMin: 0,
      estimatedDaysMax: 1,
      zoneMode: ShippingZoneMode.TODO_EL_PAIS,
    },
  });

  const metodoInactivo = await tx.shippingMethod.create({
    data: {
      name: "Envío Inactivo",
      active: false,
      displayOrder: 3,
      type: ShippingMethodType.DOMICILIO,
      price: 1000,
      estimatedDaysMin: 1,
      estimatedDaysMax: 2,
      zoneMode: ShippingZoneMode.TODO_EL_PAIS,
    },
  });

  return {
    createItem,
    motoFormosa,
    interiorFormosa,
    retiroLocal,
    metodoInactivo,
  };
}

async function runTests() {
  console.log("================================================================================");
  console.log("🧪 SUITE RF-19 (PARTE 4a/4b): COTIZACIÓN Y VALIDACIÓN DE DESTINO");
  console.log("================================================================================\n");

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, label: string, detail?: string) {
    if (condition) {
      console.log(`✅ [PASS] ${label}`);
      passed++;
    } else {
      console.error(`❌ [FAIL] ${label}`);
      if (detail) {
        console.error(`   Detalle: ${detail}`);
      }
      failed++;
    }
  }

  const fixturesDir = path.join(process.cwd(), "scripts", "fixtures");
  const provincesCsv = await fs.readFile(
    path.join(fixturesDir, "georef-provincias.sample.csv"),
    "utf-8"
  );
  const localitiesCsv = await fs.readFile(
    path.join(fixturesDir, "georef-localidades.sample.csv"),
    "utf-8"
  );

  // --------------------------------------------------------------------------
  // 0. Paridad exacta de precios promocionales en TODAS las variantes activas de BD
  // --------------------------------------------------------------------------
  console.log("--- 0. Paridad exacta de resolveEffectiveVariantPricing vs fórmula actual ---");
  const activePromoVariants = await prisma.productVariant.findMany({
    where: {
      product: { discountActive: true },
    },
    select: {
      id: true,
      sku: true,
      price: true,
      product: {
        select: {
          price: true,
          discountActive: true,
          discountPercentage: true,
          discountPrice: true,
          discountStartDate: true,
          discountEndDate: true,
        },
      },
    },
  });

  const nowParity = new Date();
  let parityMismatches = 0;
  for (const v of activePromoVariants) {
    const oldPromo = resolveEffectiveProductPromo(v.product, nowParity);
    const oldListPrice = v.price !== null ? Number(v.price) : Number(v.product.price);
    let oldFinal = oldListPrice;
    let oldDiscount = 0;
    if (oldPromo.isPromoActive && oldPromo.discountPercentage) {
      oldDiscount =
        Math.round(((oldListPrice * oldPromo.discountPercentage) / 100) * 100) / 100;
      oldFinal = Math.max(0, Math.round((oldListPrice - oldDiscount) * 100) / 100);
    }

    const resolved = resolveEffectiveVariantPricing(v, nowParity);
    if (
      resolved.listPrice !== oldListPrice ||
      resolved.unitDiscount !== oldDiscount ||
      resolved.finalUnitPrice !== oldFinal
    ) {
      parityMismatches++;
      console.error(
        `   Mismatch SKU ${v.sku}: viejo=(${oldListPrice}, ${oldDiscount}, ${oldFinal}) vs nuevo=(${resolved.listPrice}, ${resolved.unitDiscount}, ${resolved.finalUnitPrice})`
      );
    }
  }
  assert(
    parityMismatches === 0,
    `Paridad exacta en las ${activePromoVariants.length} variantes con promoción activa de la BD`,
    `Diferencias encontradas: ${parityMismatches}`
  );

  // --------------------------------------------------------------------------
  // 0b. QuoteDestinationSchema: campos ausentes y no-string devuelven mensaje S18 exacto
  // --------------------------------------------------------------------------
  console.log("\n--- 0b. QuoteDestinationSchema ante campo ausente o no-string (S18) ---");
  const missingProvParse = QuoteDestinationSchema.safeParse({
    localityId: FORMOSA_CAPITAL_LOCALITY_ID,
  });
  assert(
    !missingProvParse.success &&
      missingProvParse.error.issues[0]?.message === S18_ERR_PROVINCE_REQUIRED,
    "QuoteDestinationSchema: provinceId ausente devuelve S18 exacto (no 'Required')",
    missingProvParse.success ? "Aceptado" : missingProvParse.error.issues[0]?.message
  );

  const numProvParse = QuoteDestinationSchema.safeParse({
    provinceId: 34,
    localityId: FORMOSA_CAPITAL_LOCALITY_ID,
  });
  assert(
    !numProvParse.success &&
      numProvParse.error.issues[0]?.message === S18_ERR_PROVINCE_REQUIRED,
    "QuoteDestinationSchema: provinceId numérico (34) devuelve S18 exacto",
    numProvParse.success ? "Aceptado" : numProvParse.error.issues[0]?.message
  );

  const missingLocParse = QuoteDestinationSchema.safeParse({
    provinceId: FORMOSA_PROVINCE_ID,
  });
  assert(
    !missingLocParse.success &&
      missingLocParse.error.issues[0]?.message === S18_ERR_LOCALITY_REQUIRED,
    "QuoteDestinationSchema: localityId ausente devuelve S18 exacto (no 'Required')",
    missingLocParse.success ? "Aceptado" : missingLocParse.error.issues[0]?.message
  );

  const numLocParse = QuoteDestinationSchema.safeParse({
    provinceId: FORMOSA_PROVINCE_ID,
    localityId: 34014020,
  });
  assert(
    !numLocParse.success &&
      numLocParse.error.issues[0]?.message === S18_ERR_LOCALITY_REQUIRED,
    "QuoteDestinationSchema: localityId numérico (34014020) devuelve S18 exacto",
    numLocParse.success ? "Aceptado" : numLocParse.error.issues[0]?.message
  );

  // --------------------------------------------------------------------------
  // 1. Validación y normalización de Código Postal (S18 / Regla 4 / Criterio 3)
  // --------------------------------------------------------------------------
  console.log("\n--- 1. Validación y normalización de Código Postal (S18) ---");
  const cp4 = normalizeAndValidatePostalCode(" 3600 ");
  assert(cp4.valid && cp4.normalized === "3600", "CP numérico de 4 dígitos ' 3600 ' -> '3600'");

  const cpCpa = normalizeAndValidatePostalCode(" p 3600 abc ");
  assert(cpCpa.valid && cpCpa.normalized === "P3600ABC", "CPA ' p 3600 abc ' -> 'P3600ABC'");

  const cp9999 = normalizeAndValidatePostalCode("9999");
  assert(cp9999.valid && cp9999.normalized === "9999", "CP válido por formato '9999' aceptado");

  const cpInvalid1 = normalizeAndValidatePostalCode("36A");
  assert(
    !cpInvalid1.valid && cpInvalid1.error === S18_ERR_POSTAL_CODE_INVALID,
    "CP '36A' rechazado con mensaje exacto de S18",
    cpInvalid1.valid ? "Aceptado" : cpInvalid1.error
  );

  const cpInvalidEmpty = normalizeAndValidatePostalCode("   ");
  assert(
    !cpInvalidEmpty.valid && cpInvalidEmpty.error === S18_ERR_POSTAL_CODE_INVALID,
    "CP vacío rechazado con mensaje exacto de S18"
  );

  const cpInvalid5Digits = normalizeAndValidatePostalCode("36000");
  assert(
    !cpInvalid5Digits.valid && cpInvalid5Digits.error === S18_ERR_POSTAL_CODE_INVALID,
    "CP de 5 dígitos '36000' rechazado con mensaje exacto de S18"
  );

  // --------------------------------------------------------------------------
  // 2. Validación de destino S18 + Catálogo público Georef + Zonas + Exclusiones + Montos
  // --------------------------------------------------------------------------
  await runInRolledBackTx(async (tx) => {
    const fx = await setupQuoteFixtureInTx(tx, provincesCsv, localitiesCsv);

    console.log("\n--- 2. Catálogo público Georef y validación S18 ---");
    const provList = await listPublicGeorefProvincesService({ tx });
    assert(
      provList.success && (provList.data?.length ?? 0) >= 10,
      `listPublicGeorefProvincesService lista provincias activas (${provList.data?.length ?? 0})`
    );
    const locList = await listPublicGeorefLocalitiesService(
      { provinceId: FORMOSA_PROVINCE_ID },
      { tx }
    );
    assert(
      locList.success &&
        Boolean(locList.data?.some((l) => l.id === FORMOSA_CAPITAL_LOCALITY_ID)) &&
        Boolean(locList.data?.some((l) => l.id === CLORINDA_LOCALITY_ID)),
      "listPublicGeorefLocalitiesService devuelve localidades activas de Formosa (Formosa y Clorinda)"
    );

    const item30k = await fx.createItem({ suffix: "30k", price: 30000 });

    const rNoProv = await quoteCartShippingService(
      {
        provinceId: "",
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    assert(
      !rNoProv.success && rNoProv.error === S18_ERR_PROVINCE_REQUIRED,
      "S18: provincia no informada devuelve mensaje exacto",
      `Obtenido: ${rNoProv.error}`
    );

    // Campo ausente y numérico a través del servicio de cotización
    const rMissingProvSvc = await quoteCartShippingService(
      {
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      } as unknown as QuoteCartShippingInput,
      { tx }
    );
    assert(
      !rMissingProvSvc.success && rMissingProvSvc.error === S18_ERR_PROVINCE_REQUIRED,
      "S18 servicio: provinceId ausente devuelve mensaje exacto",
      `Obtenido: ${rMissingProvSvc.error}`
    );

    const rNumLocSvc = await quoteProductShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: 34014020,
        productId: item30k.product.id,
      } as unknown as QuoteProductShippingInput,
      { tx }
    );
    assert(
      !rNumLocSvc.success && rNumLocSvc.error === S18_ERR_LOCALITY_REQUIRED,
      "S18 servicio PDP: localityId numérico devuelve mensaje exacto",
      `Obtenido: ${rNumLocSvc.error}`
    );

    const rBadProv = await quoteCartShippingService(
      {
        provinceId: "99",
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    assert(
      !rBadProv.success && rBadProv.error === S18_ERR_PROVINCE_INVALID,
      "S18: provincia inexistente devuelve mensaje exacto",
      `Obtenido: ${rBadProv.error}`
    );

    const rNoLoc = await quoteCartShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: "",
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    assert(
      !rNoLoc.success && rNoLoc.error === S18_ERR_LOCALITY_REQUIRED,
      "S18: localidad no informada devuelve mensaje exacto",
      `Obtenido: ${rNoLoc.error}`
    );

    const rBadLoc = await quoteCartShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: "99999999",
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    assert(
      !rBadLoc.success && rBadLoc.error === S18_ERR_LOCALITY_INVALID,
      "S18: localidad inexistente devuelve mensaje exacto",
      `Obtenido: ${rBadLoc.error}`
    );

    const rWrongProv = await quoteCartShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: RESISTENCIA_LOCALITY_ID,
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    assert(
      !rWrongProv.success && rWrongProv.error === S18_ERR_LOCALITY_WRONG_PROVINCE,
      "S18 / Criterio 19: localidad de otra provincia devuelve mensaje exacto",
      `Obtenido: ${rWrongProv.error}`
    );

    await tx.georefProvince.update({
      where: { id: CORDOBA_PROVINCE_ID },
      data: { active: false },
    });
    const rInactiveProv = await quoteCartShippingService(
      {
        provinceId: CORDOBA_PROVINCE_ID,
        localityId: CORDOBA_LOCALITY_ID,
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    assert(
      !rInactiveProv.success && rInactiveProv.error === S18_ERR_PROVINCE_INVALID,
      "S18: provincia inactiva devuelve mensaje exacto"
    );

    // ------------------------------------------------------------------------
    // 2b. Casos de error de cotizaciones públicas + consolidación de variantId repetido
    // ------------------------------------------------------------------------
    console.log("\n--- 2b. Errores de cotización pública y consolidación de ítems ---");
    const rEmptyItems = await quoteCartShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        items: [],
      },
      { tx }
    );
    assert(
      !rEmptyItems.success && rEmptyItems.code === "VALIDATION_ERROR",
      "Cotización carrito rechaza ítems vacíos"
    );

    const rQtyZero = await quoteCartShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        items: [{ variantId: item30k.variant.id, quantity: 0 }],
      },
      { tx }
    );
    assert(
      !rQtyZero.success && rQtyZero.code === "VALIDATION_ERROR",
      "Cotización carrito rechaza cantidad 0"
    );

    const rQty1000 = await quoteCartShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        items: [{ variantId: item30k.variant.id, quantity: 1000 }],
      },
      { tx }
    );
    assert(
      !rQty1000.success && rQty1000.code === "VALIDATION_ERROR",
      "Cotización carrito rechaza cantidad 1000 (> 999)"
    );

    const rPdpQtyZero = await quoteProductShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        productId: item30k.product.id,
        quantity: 0,
      },
      { tx }
    );
    assert(
      !rPdpQtyZero.success && rPdpQtyZero.code === "VALIDATION_ERROR",
      "Cotización PDP rechaza cantidad 0"
    );

    const rPdpQty1000 = await quoteProductShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        productId: item30k.product.id,
        quantity: 1000,
      },
      { tx }
    );
    assert(
      !rPdpQty1000.success && rPdpQty1000.code === "VALIDATION_ERROR",
      "Cotización PDP rechaza cantidad 1000 (> 999)"
    );

    const rUnknownVariant = await quoteCartShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        items: [{ variantId: "00000000-0000-0000-0000-000000000000", quantity: 1 }],
      },
      { tx }
    );
    assert(
      !rUnknownVariant.success && rUnknownVariant.code === "CART_EMPTY_OR_INVALID",
      "Cotización carrito rechaza variantId desconocido"
    );

    const itemInactive = await fx.createItem({
      suffix: "inactive",
      price: 45000,
      active: false,
    });
    const rInactiveCart = await quoteCartShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        items: [{ variantId: itemInactive.variant.id, quantity: 1 }],
      },
      { tx }
    );
    assert(
      !rInactiveCart.success && rInactiveCart.code === "CART_EMPTY_OR_INVALID",
      "Cotización carrito rechaza producto inactivo"
    );

    const rInactivePdp = await quoteProductShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        productId: itemInactive.product.id,
      },
      { tx }
    );
    assert(
      !rInactivePdp.success && rInactivePdp.code === "CART_EMPTY_OR_INVALID",
      "Cotización PDP rechaza producto inactivo"
    );

    const itemOther = await fx.createItem({ suffix: "other-prod", price: 40000 });
    const rMismatchPdp = await quoteProductShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        productId: item30k.product.id,
        variantId: itemOther.variant.id,
      },
      { tx }
    );
    assert(
      !rMismatchPdp.success && rMismatchPdp.code === "CART_EMPTY_OR_INVALID",
      "Cotización PDP rechaza productId y variantId que no coinciden"
    );

    // variantId repetido: 2 renglones de $ 40.000 = $ 80.000 -> envío gratis
    const qDuplicateVariant = await quoteCartShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        items: [
          { variantId: itemOther.variant.id, quantity: 1 },
          { variantId: itemOther.variant.id, quantity: 1 },
        ],
      },
      { tx }
    );
    if (!qDuplicateVariant.success || !qDuplicateVariant.data) {
      assert(false, "Cotización con variantId repetido responde éxito", qDuplicateVariant.error);
    } else {
      const motoDup = qDuplicateVariant.data.methods.find((m) => m.id === fx.motoFormosa.id);
      assert(
        qDuplicateVariant.data.subtotalAfterDiscounts === 80000 &&
          motoDup?.finalPrice === 0 &&
          motoDup?.freeShippingApplied === true,
        "Cotización consolida variantId repetido (2 x $ 40.000 = $ 80.000 -> envío gratis)"
      );
    }

    // ------------------------------------------------------------------------
    // 3. Zonas Formosa Capital vs Clorinda y Exclusión de localidad
    // ------------------------------------------------------------------------
    console.log("\n--- 3. Zonas Formosa Capital vs Clorinda y Exclusión de localidad ---");
    const qFormosa = await quoteCartShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    if (!qFormosa.success || !qFormosa.data) {
      assert(false, "Cotización para Formosa capital exitosa", qFormosa.error);
    } else {
      assert(true, "Cotización para Formosa capital exitosa");
      const formosaNames = qFormosa.data.methods.map((m) => m.name);
      assert(
        formosaNames.includes("Retiro en local (test)") &&
          formosaNames.includes("Moto Formosa") &&
          !formosaNames.includes("Envío interior de Formosa") &&
          !formosaNames.includes("Envío Inactivo"),
        "Formosa capital ofrece Retiro + Moto Formosa, excluye Interior de Formosa y métodos inactivos",
        `Obtenidos: ${formosaNames.join(", ")}`
      );
      assert(
        qFormosa.data.methods[0]?.id === fx.retiroLocal.id &&
          qFormosa.data.methods[1]?.id === fx.motoFormosa.id,
        "Métodos ordenados por displayOrder ascendente"
      );
      const motoOpt = qFormosa.data.methods.find((m) => m.id === fx.motoFormosa.id);
      assert(
        Boolean(motoOpt) &&
          motoOpt?.finalPrice === 2500 &&
          motoOpt?.freeShippingApplied === false &&
          motoOpt?.requiresAddress === true,
        "Moto Formosa ($ 30.000): finalPrice = 2500, freeShippingApplied = false, requiresAddress = true"
      );
      const retiroOpt = qFormosa.data.methods.find((m) => m.id === fx.retiroLocal.id);
      assert(
        Boolean(retiroOpt) &&
          retiroOpt?.finalPrice === 0 &&
          retiroOpt?.requiresAddress === false &&
          Boolean(qFormosa.data.storePickupInfo.storeAddress) &&
          Boolean(qFormosa.data.storePickupInfo.businessHours),
        "Retiro en local: finalPrice = 0, requiresAddress = false y expone StoreSetting (S4)"
      );
    }

    const qClorinda = await quoteCartShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: CLORINDA_LOCALITY_ID,
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    if (!qClorinda.success || !qClorinda.data) {
      assert(false, "Cotización para Clorinda exitosa", qClorinda.error);
    } else {
      const clorindaNames = qClorinda.data.methods.map((m) => m.name);
      assert(
        clorindaNames.includes("Retiro en local (test)") &&
          clorindaNames.includes("Envío interior de Formosa") &&
          !clorindaNames.includes("Moto Formosa"),
        "Clorinda ofrece Retiro + Envío interior de Formosa ($ 6.000) y NO ofrece Moto Formosa",
        `Obtenidos: ${clorindaNames.join(", ")}`
      );
      const interiorOpt = qClorinda.data.methods.find(
        (m) => m.id === fx.interiorFormosa.id
      );
      assert(
        interiorOpt?.finalPrice === 6000,
        "Envío interior de Formosa cobra $ 6.000,00 en Clorinda"
      );
    }

    const qChaco = await quoteCartShippingService(
      {
        provinceId: CHACO_PROVINCE_ID,
        localityId: RESISTENCIA_LOCALITY_ID,
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    if (!qChaco.success || !qChaco.data) {
      assert(false, "Cotización para Resistencia (Chaco) exitosa", qChaco.error);
    } else {
      assert(
        qChaco.data.methods.length === 1 &&
          qChaco.data.methods[0]?.id === fx.retiroLocal.id,
        "Resistencia (Chaco) no coincide con zonas de Formosa (solo Retiro TODO_EL_PAIS)"
      );
    }

    await tx.shippingMethod.update({
      where: { id: fx.retiroLocal.id },
      data: { active: false },
    });
    const qChacoEmpty = await quoteCartShippingService(
      {
        provinceId: CHACO_PROVINCE_ID,
        localityId: RESISTENCIA_LOCALITY_ID,
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    assert(
      qChacoEmpty.success && Boolean(qChacoEmpty.data) && qChacoEmpty.data?.methods.length === 0,
      "Criterio 15: destino sin métodos aplicables devuelve lista vacía sin error"
    );
    await tx.shippingMethod.update({
      where: { id: fx.retiroLocal.id },
      data: { active: true },
    });

    // ------------------------------------------------------------------------
    // 4. Envío gratis + descuentos (Criterios 5 y 5b)
    // ------------------------------------------------------------------------
    console.log("\n--- 4. Envío gratis y subtotal DESPUÉS de descuentos (Criterios 5 y 5b) ---");
    const item50kPromo = await fx.createItem({
      suffix: "50k-promo",
      price: 50000,
      discountActive: true,
      discountPercentage: 20,
    });
    const item35k = await fx.createItem({ suffix: "35k", price: 35000 });

    const q75kAfterDisc = await quoteCartShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        items: [
          { variantId: item50kPromo.variant.id, quantity: 1 },
          { variantId: item35k.variant.id, quantity: 1 },
        ],
      },
      { tx }
    );
    if (!q75kAfterDisc.success || !q75kAfterDisc.data) {
      assert(false, "Criterio 5b cotización con descuento", q75kAfterDisc.error);
    } else {
      const moto75k = q75kAfterDisc.data.methods.find((m) => m.id === fx.motoFormosa.id);
      assert(
        q75kAfterDisc.data.subtotalGross === 85000 &&
          q75kAfterDisc.data.totalDiscount === 10000 &&
          q75kAfterDisc.data.subtotalAfterDiscounts === 75000,
        "Criterio 5b: servidor calcula $ 85.000 - $ 10.000 = $ 75.000"
      );
      assert(
        moto75k?.finalPrice === 2500 && moto75k?.freeShippingApplied === false,
        "Criterio 5b: $ 75.000 tras descuento NO alcanza $ 80.000 -> cobra $ 2.500 y freeShippingApplied = false"
      );
    }

    await tx.product.update({
      where: { id: item50kPromo.product.id },
      data: { discountActive: false },
    });
    const q85kNoDisc = await quoteCartShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        items: [
          { variantId: item50kPromo.variant.id, quantity: 1 },
          { variantId: item35k.variant.id, quantity: 1 },
        ],
      },
      { tx }
    );
    if (!q85kNoDisc.success || !q85kNoDisc.data) {
      assert(false, "Criterio 5b cotización sin descuento", q85kNoDisc.error);
    } else {
      const moto85k = q85kNoDisc.data.methods.find((m) => m.id === fx.motoFormosa.id);
      assert(
        q85kNoDisc.data.subtotalAfterDiscounts === 85000 &&
          moto85k?.finalPrice === 0 &&
          moto85k?.freeShippingApplied === true,
        "Criterio 5b: sin descuento ($ 85.000 >= $ 80.000) -> envío gratis ($ 0) y freeShippingApplied = true"
      );
    }

    const item79999 = await fx.createItem({ suffix: "79999", price: 79999.99 });
    const item80000 = await fx.createItem({ suffix: "80000", price: 80000 });

    const q79999 = await quoteCartShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        items: [{ variantId: item79999.variant.id, quantity: 1 }],
      },
      { tx }
    );
    if (!q79999.success || !q79999.data) {
      assert(false, "Criterio 5 borde inferior $ 79.999,99", q79999.error);
    } else {
      const moto79999 = q79999.data.methods.find((m) => m.id === fx.motoFormosa.id);
      assert(
        moto79999?.finalPrice === 2500 && moto79999?.freeShippingApplied === false,
        "Criterio 5 borde inferior: $ 79.999,99 cobra $ 2.500"
      );
    }

    const q80000 = await quoteCartShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        items: [{ variantId: item80000.variant.id, quantity: 1 }],
      },
      { tx }
    );
    if (!q80000.success || !q80000.data) {
      assert(false, "Criterio 5 borde exacto $ 80.000,00", q80000.error);
    } else {
      const moto80000 = q80000.data.methods.find((m) => m.id === fx.motoFormosa.id);
      assert(
        moto80000?.finalPrice === 0 && moto80000?.freeShippingApplied === true,
        "Criterio 5 borde exacto: $ 80.000,00 aplica envío gratis (freeShippingApplied = true)"
      );
    }

    // ------------------------------------------------------------------------
    // 5. Monto mínimo y máximo — bordes exactos (Criterios 4 y 6)
    // ------------------------------------------------------------------------
    console.log("\n--- 5. Monto mínimo y máximo en bordes exactos (Criterios 4 y 6) ---");
    const item9999 = await fx.createItem({ suffix: "9999", price: 9999 });
    const item10000 = await fx.createItem({ suffix: "10000", price: 10000 });
    const item200000 = await fx.createItem({ suffix: "200000", price: 200000 });
    const item200001 = await fx.createItem({ suffix: "200001", price: 200001 });

    const q9999 = await quoteCartShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        items: [{ variantId: item9999.variant.id, quantity: 1 }],
      },
      { tx }
    );
    assert(
      q9999.success &&
        Boolean(q9999.data) &&
        !q9999.data?.methods.some((m) => m.id === fx.motoFormosa.id),
      "Criterio 4: $ 9.999,00 < minOrderAmount ($ 10.000) -> Moto Formosa NO se ofrece"
    );

    const q10000 = await quoteCartShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        items: [{ variantId: item10000.variant.id, quantity: 1 }],
      },
      { tx }
    );
    assert(
      q10000.success &&
        Boolean(q10000.data?.methods.some((m) => m.id === fx.motoFormosa.id)),
      "Criterio 4 borde exacto: $ 10.000,00 == minOrderAmount -> Moto Formosa SÍ se ofrece"
    );

    const q200000 = await quoteCartShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        items: [{ variantId: item200000.variant.id, quantity: 1 }],
      },
      { tx }
    );
    assert(
      q200000.success &&
        Boolean(q200000.data?.methods.some((m) => m.id === fx.motoFormosa.id)),
      "Criterio 6 borde exacto: $ 200.000,00 == maxOrderAmount -> Moto Formosa SÍ se ofrece"
    );

    const q200001 = await quoteCartShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        items: [{ variantId: item200001.variant.id, quantity: 1 }],
      },
      { tx }
    );
    assert(
      q200001.success &&
        Boolean(q200001.data) &&
        !q200001.data?.methods.some((m) => m.id === fx.motoFormosa.id),
      "Criterio 6: $ 200.001,00 > maxOrderAmount ($ 200.000) -> Moto Formosa NO se ofrece"
    );

    // ------------------------------------------------------------------------
    // 6. Calculadora de ficha de producto (S10)
    // ------------------------------------------------------------------------
    console.log("\n--- 6. Calculadora de ficha de producto (S10) ---");
    const prodPdp = await fx.createItem({
      suffix: "pdp-100k",
      price: 100000,
      discountActive: true,
      discountPercentage: 25,
    });
    const qPdp = await quoteProductShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        productId: prodPdp.product.id,
        quantity: 1,
      },
      { tx }
    );
    if (!qPdp.success || !qPdp.data) {
      assert(false, "S10 PDP cotización cantidad 1", qPdp.error);
    } else {
      const motoPdp = qPdp.data.methods.find((m) => m.id === fx.motoFormosa.id);
      assert(
        qPdp.data.subtotalAfterDiscounts === 75000 &&
          motoPdp?.finalPrice === 2500 &&
          motoPdp?.freeShippingApplied === false,
        "S10 PDP: calcula precio promocional desde BD ($ 100.000 - 25% = $ 75.000 -> cobra $ 2.500)"
      );
    }

    const qPdpQty2 = await quoteProductShippingService(
      {
        provinceId: FORMOSA_PROVINCE_ID,
        localityId: FORMOSA_CAPITAL_LOCALITY_ID,
        productId: prodPdp.product.id,
        variantId: prodPdp.variant.id,
        quantity: 2,
      },
      { tx }
    );
    if (!qPdpQty2.success || !qPdpQty2.data) {
      assert(false, "S10 PDP cotización cantidad 2", qPdpQty2.error);
    } else {
      const motoPdp2 = qPdpQty2.data.methods.find((m) => m.id === fx.motoFormosa.id);
      assert(
        qPdpQty2.data.subtotalAfterDiscounts === 150000 &&
          motoPdp2?.finalPrice === 0 &&
          motoPdp2?.freeShippingApplied === true,
        "S10 PDP (cantidad 2): $ 150.000 >= $ 80.000 -> envío gratis"
      );
    }
  });

  console.log(`\n📊 RESULTADO GRUPO B (COTIZACIÓN): ${passed} pasadas | ${failed} fallidas`);
  if (failed > 0) {
    process.exit(1);
  }
}

runTests()
  .catch((err) => {
    console.error("Error fatal:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
