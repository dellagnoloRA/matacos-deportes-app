/**
 * Suite de pruebas RF-19 (Parte 4a — Grupo C: Creación del Pedido y Totales MP/Transferencia)
 * Cubre S4, S5, S6, S7, S8, S18, S19 y criterios 3, 5b, 8, 9, 11, 17, 18, 19, 21, 24,
 * además de:
 * - expectedShippingCost obligatorio en el camino RF-19
 * - rechazo ante precio esperado != recalculado sin crear Sale ni reservar stock
 * - método desactivado entre cotización y confirmación sin crear Sale ni reservar stock
 * - snapshot inmutable cuando el admin edita precio/nombre después
 * - campos legados compatibles (systemKey, RETIRO_LOCAL, ENVIO_DOMICILIO, CP null en RETIRO)
 * - total de Mercado Pago = productos con descuento + envío, y payer.address.zip_code con solo 4 dígitos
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
import {
  FORMOSA_CAPITAL_LOCALITY_ID,
  FORMOSA_PROVINCE_ID,
  SHIPPING_SYSTEM_KEYS,
} from "../src/server/services/shippingSeedService";
import {
  S18_ERR_LOCALITY_WRONG_PROVINCE,
  S18_ERR_POSTAL_CODE_INVALID,
  S18_ERR_PROVINCE_REQUIRED,
  SHIPPING_EXPECTED_COST_REQUIRED_ERROR,
  SHIPPING_PRICE_CHANGED_ERROR,
} from "../src/schemas/shippingConfig";
import { createGuestOrderService } from "../src/server/services/checkoutOrderService";
import {
  buildMercadoPagoPayerAddress,
  buildMercadoPagoPreferencePricing,
} from "../src/server/services/mercadopagoPayload";
import type { GuestCheckoutInput } from "../src/schemas/ecommerce";
import {
  classifyAnalyticsLogisticsBucket,
  resolveShippingDisplayLabel,
} from "../src/schemas/shippingConfig";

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
const RESISTENCIA_LOCALITY_ID = "22140060";

async function setupCheckoutFixtureInTx(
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

  const ts = Date.now();
  const category = await tx.category.create({
    data: { name: `ChkCat_${ts}`, slug: `chk-cat-${ts}` },
  });
  const brand = await tx.brand.create({
    data: { name: `ChkBrand_${ts}`, slug: `chk-brand-${ts}` },
  });
  const discipline = await tx.discipline.create({
    data: { name: `ChkDisc_${ts}`, slug: `chk-disc-${ts}` },
  });

  async function createItem(params: {
    suffix: string;
    price: number;
    discountActive?: boolean;
    discountPercentage?: number | null;
    stockStore?: number;
  }) {
    const product = await tx.product.create({
      data: {
        name: `Prod Chk ${params.suffix}`,
        slug: `prod-chk-${params.suffix}-${ts}`,
        price: params.price,
        discountActive: params.discountActive ?? false,
        discountPercentage: params.discountPercentage ?? null,
        categoryId: category.id,
        brandId: brand.id,
        disciplineId: discipline.id,
        active: true,
        status: "PUBLISHED",
      },
    });
    const variant = await tx.productVariant.create({
      data: {
        productId: product.id,
        size: "42",
        color: "Negro",
        sku: `SKU-CHK-${params.suffix}-${ts}`,
        stockStore: params.stockStore ?? 15,
        stockWarehouse: 5,
        stockReserved: 0,
        price: null,
      },
    });
    return { product, variant };
  }

  // Método personalizado "Moto Formosa" (sin systemKey)
  const motoFormosa = await tx.shippingMethod.create({
    data: {
      name: "Moto Formosa",
      description: "Envío rápido en Formosa Capital",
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

  // Método "Envío interior de Formosa": toda la provincia 34 excepto localidad 34014020
  const interiorFormosa = await tx.shippingMethod.create({
    data: {
      name: "Envío interior de Formosa",
      active: true,
      displayOrder: 2,
      type: ShippingMethodType.DOMICILIO,
      price: 6000,
      estimatedDaysMin: 2,
      estimatedDaysMax: 4,
      zoneMode: ShippingZoneMode.PROVINCIA_LOCALIDAD,
    },
  });
  const provEntry = await tx.shippingZoneEntry.create({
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
      parentEntryId: provEntry.id,
    },
  });

  // Método sembrado con systemKey "RETIRO_LOCAL" (o crear si no existe en tx)
  const retiroLocal =
    (await tx.shippingMethod.findUnique({
      where: { systemKey: SHIPPING_SYSTEM_KEYS.RETIRO_LOCAL },
    })) ??
    (await tx.shippingMethod.create({
      data: {
        systemKey: SHIPPING_SYSTEM_KEYS.RETIRO_LOCAL,
        name: "Retiro en local",
        active: true,
        displayOrder: 0,
        type: ShippingMethodType.RETIRO,
        price: 0,
        estimatedDaysMin: 0,
        estimatedDaysMax: 1,
        zoneMode: ShippingZoneMode.TODO_EL_PAIS,
      },
    }));

  // Asegurar que retiroLocal esté activo dentro de la tx
  await tx.shippingMethod.update({
    where: { id: retiroLocal.id },
    data: { active: true },
  });

  return { createItem, motoFormosa, interiorFormosa, retiroLocal };
}

function baseBuyer() {
  return {
    customerName: "Eugenia González",
    customerDni: "39123456",
    customerEmail: "eugenia.test@matacosdeportes.com",
    customerPhone: "3704556677",
    acceptedTerms: true as const,
    acceptedPrivacy: true as const,
  };
}

async function runTests() {
  console.log("================================================================================");
  console.log("🧪 SUITE RF-19 (PARTE 4a — GRUPO C): CREACIÓN DEL PEDIDO, SNAPSHOT Y TOTALES MP");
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

  const [salesBefore, itemsBefore] = await Promise.all([
    prisma.sale.count(),
    prisma.saleItem.count(),
  ]);

  await runInRolledBackTx(async (tx) => {
    const fx = await setupCheckoutFixtureInTx(tx, provincesCsv, localitiesCsv);
    const item30k = await fx.createItem({ suffix: "30k", price: 30000 });
    const item50kPromo = await fx.createItem({
      suffix: "50k-promo",
      price: 50000,
      discountActive: true,
      discountPercentage: 20, // $ 40.000 efectivo ($ 10.000 desc)
    });
    const item35k = await fx.createItem({ suffix: "35k", price: 35000 });

    // ------------------------------------------------------------------------
    // 0. Rechazo estricto del camino legado (sin shippingMethodId + provincia + localidad)
    // ------------------------------------------------------------------------
    console.log("--- 0. Rechazo del camino legado (sin shippingMethodId + destino Georef) ---");
    const countBeforeLegacy = await tx.sale.count();
    for (const legacyVal of [
      "RETIRO_LOCAL",
      "CADETERIA_FORMOSA",
      "CORREO_ARGENTINO_DOMICILIO",
      "CORREO_ARGENTINO_SUCURSAL",
    ] as const) {
      const resLegacy = await createGuestOrderService(
        {
          ...baseBuyer(),
          shippingMethod: legacyVal,
          shippingAddress: "Av. 25 de Mayo 450",
          shippingCity: "Formosa",
          shippingPostalCode: "3600",
          shippingBranchCode: legacyVal === "CORREO_ARGENTINO_SUCURSAL" ? "01001" : null,
          shippingCost: legacyVal === "RETIRO_LOCAL" ? 0 : 2500,
          items: [{ variantId: item30k.variant.id, quantity: 1 }],
        } as unknown as GuestCheckoutInput,
        { tx }
      );
      assert(
        !resLegacy.success && Boolean(resLegacy.error),
        `Payload legado (${legacyVal} sin shippingMethodId/destino) rechazado con mensaje claro`,
        resLegacy.success ? "Aceptado indebidamente" : `Error: ${resLegacy.error}`
      );
    }
    const variantAfterLegacy = await tx.productVariant.findUniqueOrThrow({
      where: { id: item30k.variant.id },
    });
    assert(
      (await tx.sale.count()) === countBeforeLegacy &&
        variantAfterLegacy.stockReserved === 0,
      "Rechazo de payloads legados no crea pedidos ni reserva stock"
    );

    // ------------------------------------------------------------------------
    // 0b. Etiquetas de visualización (shippingMethodName) y agrupación Analytics (shippingMethodType)
    // ------------------------------------------------------------------------
    console.log("\n--- 0b. shippingMethodName en visualización y shippingMethodType en Analytics ---");
    assert(
      resolveShippingDisplayLabel({
        shippingMethod: "ENVIO_DOMICILIO",
        shippingMethodName: "Expreso Interior Formosa",
      }) === "Expreso Interior Formosa",
      "Usa shippingMethodName cuando existe"
    );
    assert(
      resolveShippingDisplayLabel({
        shippingMethod: "CORREO_ARGENTINO_DOMICILIO",
        shippingMethodName: null,
      }) === "Correo Argentino a Domicilio",
      "Sin shippingMethodName conserva el mapeo legado"
    );
    assert(
      classifyAnalyticsLogisticsBucket({
        channel: "WEB",
        shippingMethod: "ENVIO_DOMICILIO",
        shippingMethodType: "DOMICILIO",
      }) === "domicilio",
      "Analytics agrupa método DOMICILIO configurable fuera de retiro"
    );
    assert(
      classifyAnalyticsLogisticsBucket({
        channel: "WEB",
        shippingMethod: "RETIRO_LOCAL",
        shippingMethodType: "RETIRO",
      }) === "retiro",
      "Analytics agrupa método RETIRO configurable en retiro"
    );
    assert(
      classifyAnalyticsLogisticsBucket({
        channel: "WEB",
        shippingMethod: "CADETERIA_FORMOSA",
        shippingMethodType: null,
      }) === "cadeteria" &&
        classifyAnalyticsLogisticsBucket({
          channel: "WEB",
          shippingMethod: "CORREO_ARGENTINO",
          shippingMethodType: null,
        }) === "nacional" &&
        classifyAnalyticsLogisticsBucket({
          channel: "WEB",
          shippingMethod: "RETIRO_LOCAL",
          shippingMethodType: null,
        }) === "retiro",
      "Analytics conserva intacta la clasificación de pedidos legados sin shippingMethodType"
    );

    // ------------------------------------------------------------------------
    // 1. expectedShippingCost obligatorio en camino RF-19
    // ------------------------------------------------------------------------
    console.log("\n--- 1. expectedShippingCost obligatorio y detección de cambio de precio ---");
    const countBeforeMissing = await tx.sale.count();
    const resMissingExpected = await createGuestOrderService(
      {
        ...baseBuyer(),
        shippingMethodId: fx.motoFormosa.id,
        shippingProvinceId: FORMOSA_PROVINCE_ID,
        shippingLocalityId: FORMOSA_CAPITAL_LOCALITY_ID,
        shippingAddress: "Av. 25 de Mayo 450",
        shippingPostalCode: "3600",
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    const variantAfterMissing = await tx.productVariant.findUniqueOrThrow({
      where: { id: item30k.variant.id },
    });
    assert(
      !resMissingExpected.success &&
        resMissingExpected.code === "EXPECTED_SHIPPING_COST_REQUIRED" &&
        resMissingExpected.error === SHIPPING_EXPECTED_COST_REQUIRED_ERROR,
      "Rechaza pedido RF-19 si falta expectedShippingCost",
      `Obtenido: code=${resMissingExpected.code}, error=${resMissingExpected.error}`
    );
    assert(
      (await tx.sale.count()) === countBeforeMissing &&
        variantAfterMissing.stockReserved === 0,
      "Falta de expectedShippingCost no crea pedido ni reserva stock"
    );

    // 2. Precio esperado distinto del real (cliente envía 0 cuando el real es $ 2.500)
    const resWrongPrice = await createGuestOrderService(
      {
        ...baseBuyer(),
        shippingMethodId: fx.motoFormosa.id,
        shippingProvinceId: FORMOSA_PROVINCE_ID,
        shippingLocalityId: FORMOSA_CAPITAL_LOCALITY_ID,
        shippingAddress: "Av. 25 de Mayo 450",
        shippingPostalCode: "3600",
        expectedShippingCost: 0,
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    const variantAfterWrongPrice = await tx.productVariant.findUniqueOrThrow({
      where: { id: item30k.variant.id },
    });
    assert(
      !resWrongPrice.success &&
        resWrongPrice.code === "SHIPPING_PRICE_CHANGED" &&
        resWrongPrice.error === SHIPPING_PRICE_CHANGED_ERROR &&
        resWrongPrice.recalculatedShippingCost === 2500,
      "Precio esperado distinto del real (0 vs 2500) rechaza con mensaje exacto",
      `Obtenido: code=${resWrongPrice.code}, error=${resWrongPrice.error}, recalc=${resWrongPrice.recalculatedShippingCost}`
    );
    assert(
      (await tx.sale.count()) === countBeforeMissing &&
        variantAfterWrongPrice.stockReserved === 0,
      "Rechazo por cambio de precio no crea pedido ni reserva stock"
    );

    // ------------------------------------------------------------------------
    // 2. Validación de destino S18 y CP en createGuestOrder
    // ------------------------------------------------------------------------
    console.log("\n--- 2. Validación S18, CP no decisivo y formato inválido ---");

    // Provincia vacía
    const resNoProv = await createGuestOrderService(
      {
        ...baseBuyer(),
        shippingMethodId: fx.motoFormosa.id,
        shippingProvinceId: "",
        shippingLocalityId: FORMOSA_CAPITAL_LOCALITY_ID,
        shippingAddress: "Av. 25 de Mayo 450",
        shippingPostalCode: "3600",
        expectedShippingCost: 2500,
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    assert(
      !resNoProv.success && resNoProv.error === S18_ERR_PROVINCE_REQUIRED,
      "createGuestOrder rechaza provincia vacía con mensaje S18 exacto"
    );

    // Localidad de otra provincia (Criterio 19)
    const resWrongProv = await createGuestOrderService(
      {
        ...baseBuyer(),
        shippingMethodId: fx.motoFormosa.id,
        shippingProvinceId: FORMOSA_PROVINCE_ID,
        shippingLocalityId: RESISTENCIA_LOCALITY_ID,
        shippingAddress: "Av. 25 de Mayo 450",
        shippingPostalCode: "3600",
        expectedShippingCost: 2500,
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    assert(
      !resWrongProv.success && resWrongProv.error === S18_ERR_LOCALITY_WRONG_PROVINCE,
      "Criterio 19: localidad de otra provincia rechazada sin crear orden"
    );

    // CP con formato inválido "36A" en DOMICILIO (Criterio 24)
    const resBadCp = await createGuestOrderService(
      {
        ...baseBuyer(),
        shippingMethodId: fx.motoFormosa.id,
        shippingProvinceId: FORMOSA_PROVINCE_ID,
        shippingLocalityId: FORMOSA_CAPITAL_LOCALITY_ID,
        shippingAddress: "Av. 25 de Mayo 450",
        shippingPostalCode: "36A",
        expectedShippingCost: 2500,
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    assert(
      !resBadCp.success && resBadCp.error === S18_ERR_POSTAL_CODE_INVALID,
      "Criterio 24: CP '36A' rechazado en DOMICILIO con mensaje S18 exacto",
      `Obtenido: ${resBadCp.error}`
    );

    // CP 3600 con localidad Clorinda NO habilita Moto Formosa (Criterio 21)
    const resCpDoesNotEnable = await createGuestOrderService(
      {
        ...baseBuyer(),
        shippingMethodId: fx.motoFormosa.id,
        shippingProvinceId: FORMOSA_PROVINCE_ID,
        shippingLocalityId: CLORINDA_LOCALITY_ID,
        shippingAddress: "Av. San Martín 120",
        shippingPostalCode: "3600",
        expectedShippingCost: 2500,
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    assert(
      !resCpDoesNotEnable.success &&
        resCpDoesNotEnable.code === "SHIPPING_METHOD_UNAVAILABLE",
      "Criterio 21: CP 3600 con localidad Clorinda NO habilita Moto Formosa"
    );
    assert(
      (await tx.sale.count()) === countBeforeMissing &&
        (await tx.productVariant.findUniqueOrThrow({ where: { id: item30k.variant.id } }))
          .stockReserved === 0,
      "Todos los rechazos anteriores dejaron 0 órdenes nuevas y stockReserved = 0"
    );

    // ------------------------------------------------------------------------
    // 3. CP normalizado (p3600abc -> P3600ABC), CP no excluyente (3610) y Snapshot inmutable (S8)
    // ------------------------------------------------------------------------
    console.log("\n--- 3. CP normalizado, Snapshot inmutable (S8) y edición posterior del admin ---");
    const resOrderOk = await createGuestOrderService(
      {
        ...baseBuyer(),
        shippingMethodId: fx.motoFormosa.id,
        shippingProvinceId: FORMOSA_PROVINCE_ID,
        shippingLocalityId: FORMOSA_CAPITAL_LOCALITY_ID,
        shippingAddress: "Av. 25 de Mayo 450",
        shippingPostalCode: "p3600abc",
        expectedShippingCost: 2500,
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    assert(
      resOrderOk.success && Boolean(resOrderOk.data?.saleId),
      "Orden creada con Moto Formosa y CPA 'p3600abc'",
      resOrderOk.error
    );
    if (resOrderOk.success && resOrderOk.data?.saleId) {
      const createdSaleId = resOrderOk.data.saleId;

      // El admin cambia precio ($ 2.500 -> $ 3.000) y nombre después de creada la orden (Criterios 9 y 17)
      await tx.shippingMethod.update({
        where: { id: fx.motoFormosa.id },
        data: { name: "Moto Formosa Renombrada", price: 3000 },
      });

      const persistedSale = await tx.sale.findUniqueOrThrow({
        where: { id: createdSaleId },
      });
      assert(
        persistedSale.shippingMethodId === fx.motoFormosa.id &&
          persistedSale.shippingMethodName === "Moto Formosa" &&
          persistedSale.shippingMethodType === ShippingMethodType.DOMICILIO &&
          Number(persistedSale.shippingCost) === 2500 &&
          persistedSale.shippingFreeApplied === false &&
          persistedSale.shippingProvinceId === FORMOSA_PROVINCE_ID &&
          persistedSale.shippingProvinceName === "Formosa" &&
          persistedSale.shippingLocalityId === FORMOSA_CAPITAL_LOCALITY_ID &&
          persistedSale.shippingLocalityName === "Formosa" &&
          persistedSale.shippingPostalCode === "P3600ABC" &&
          persistedSale.shippingCity === "Formosa" &&
          persistedSale.shippingMethod === "ENVIO_DOMICILIO" &&
          Number(persistedSale.total) === 32500,
        "S8 / Criterios 3, 9, 17: snapshot inmutable completo, CPA normalizado P3600ABC y campo legado ENVIO_DOMICILIO",
        JSON.stringify({
          name: persistedSale.shippingMethodName,
          cost: Number(persistedSale.shippingCost),
          cp: persistedSale.shippingPostalCode,
          legacy: persistedSale.shippingMethod,
          total: Number(persistedSale.total),
        })
      );

      await tx.shippingMethod.update({
        where: { id: fx.motoFormosa.id },
        data: { name: "Moto Formosa", price: 2500 },
      });
    }

    // Criterio 21: localidad Formosa + CP 3610 (no excluye) -> crea orden OK
    const resCp3610 = await createGuestOrderService(
      {
        ...baseBuyer(),
        shippingMethodId: fx.motoFormosa.id,
        shippingProvinceId: FORMOSA_PROVINCE_ID,
        shippingLocalityId: FORMOSA_CAPITAL_LOCALITY_ID,
        shippingAddress: "Saavedra 500",
        shippingPostalCode: "3610",
        expectedShippingCost: 2500,
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    assert(
      resCp3610.success && resCp3610.data?.shipping.postalCode === "3610",
      "Criterio 21: localidad Formosa con CP 3610 sigue aceptando Moto Formosa"
    );

    // ------------------------------------------------------------------------
    // 4. RETIRO sin dirección ni CP (Criterios 11 y 21) + Clorinda (Criterio 18)
    // ------------------------------------------------------------------------
    console.log("\n--- 4. RETIRO sin dirección ni CP y Clorinda snapshot (Criterios 11 y 18) ---");
    const resRetiro = await createGuestOrderService(
      {
        ...baseBuyer(),
        shippingMethodId: fx.retiroLocal.id,
        shippingProvinceId: FORMOSA_PROVINCE_ID,
        shippingLocalityId: CLORINDA_LOCALITY_ID,
        expectedShippingCost: 0,
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    assert(resRetiro.success && Boolean(resRetiro.data?.saleId), "RETIRO aceptado sin dirección ni CP", resRetiro.error);
    if (resRetiro.success && resRetiro.data?.saleId) {
      const retiroSale = await tx.sale.findUniqueOrThrow({
        where: { id: resRetiro.data.saleId },
      });
      assert(
        retiroSale.shippingMethod === "RETIRO_LOCAL" &&
          retiroSale.shippingMethodType === ShippingMethodType.RETIRO &&
          retiroSale.shippingPostalCode === null &&
          retiroSale.shippingProvinceId === FORMOSA_PROVINCE_ID &&
          retiroSale.shippingProvinceName === "Formosa" &&
          retiroSale.shippingLocalityId === CLORINDA_LOCALITY_ID &&
          retiroSale.shippingLocalityName === "Clorinda" &&
          Boolean(retiroSale.shippingAddress?.includes("Saavedra 241")),
        "Criterios 11 y 18: RETIRO guarda CP=null, dirección de StoreSetting y destino Clorinda (34049010)"
      );
    }

    // ------------------------------------------------------------------------
    // 5. Método desactivado entre cotización y confirmación -> rechazo claro
    // ------------------------------------------------------------------------
    console.log("\n--- 5. Método desactivado entre cotización y confirmación ---");
    await tx.shippingMethod.update({
      where: { id: fx.interiorFormosa.id },
      data: { active: false },
    });
    const salesBeforeDeact = await tx.sale.count();
    const reservedBeforeDeact = (
      await tx.productVariant.findUniqueOrThrow({ where: { id: item30k.variant.id } })
    ).stockReserved;

    const resDeactivated = await createGuestOrderService(
      {
        ...baseBuyer(),
        shippingMethodId: fx.interiorFormosa.id,
        shippingProvinceId: FORMOSA_PROVINCE_ID,
        shippingLocalityId: CLORINDA_LOCALITY_ID,
        shippingAddress: "Av. San Martín 120",
        shippingPostalCode: "3610",
        expectedShippingCost: 6000,
        items: [{ variantId: item30k.variant.id, quantity: 1 }],
      },
      { tx }
    );
    const reservedAfterDeact = (
      await tx.productVariant.findUniqueOrThrow({ where: { id: item30k.variant.id } })
    ).stockReserved;

    assert(
      !resDeactivated.success &&
        resDeactivated.code === "SHIPPING_METHOD_UNAVAILABLE",
      "Método desactivado entre cotización y confirmación es rechazado claramente",
      `Obtenido: code=${resDeactivated.code}, error=${resDeactivated.error}`
    );
    assert(
      (await tx.sale.count()) === salesBeforeDeact &&
        reservedAfterDeact === reservedBeforeDeact,
      "Rechazo por método desactivado no crea pedido ni reserva stock"
    );

    // ------------------------------------------------------------------------
    // 6. Total de Mercado Pago = productos con descuento + envío + zip_code solo 4 dígitos
    // ------------------------------------------------------------------------
    console.log("\n--- 6. Total Mercado Pago (productos con descuento + envío) y zip_code 4 dígitos ---");
    // Criterio 5b en orden real: $ 85.000 - $ 10.000 = $ 75.000 (< $ 80.000) -> envío $ 2.500 -> total $ 77.500
    const resOrderDiscounted = await createGuestOrderService(
      {
        ...baseBuyer(),
        shippingMethodId: fx.motoFormosa.id,
        shippingProvinceId: FORMOSA_PROVINCE_ID,
        shippingLocalityId: FORMOSA_CAPITAL_LOCALITY_ID,
        shippingAddress: "Av. Gutnisky 1500",
        shippingPostalCode: "P3600ABC",
        expectedShippingCost: 2500,
        items: [
          { variantId: item50kPromo.variant.id, quantity: 1 },
          { variantId: item35k.variant.id, quantity: 1 },
        ],
      },
      { tx }
    );
    assert(
      resOrderDiscounted.success && Boolean(resOrderDiscounted.data?.saleId),
      "Orden con descuento ($ 85.000 - $ 10.000 = $ 75.000) + envío $ 2.500 creada",
      resOrderDiscounted.error
    );

    if (resOrderDiscounted.success && resOrderDiscounted.data?.saleId) {
      const discountedSale = await tx.sale.findUniqueOrThrow({
        where: { id: resOrderDiscounted.data.saleId },
        include: {
          items: {
            include: {
              variant: {
                include: { product: { select: { name: true } } },
              },
            },
          },
        },
      });

      const mpPricingPaid = buildMercadoPagoPreferencePricing(discountedSale);
      const mpAddressPaid = buildMercadoPagoPayerAddress(discountedSale);

      assert(
        Number(discountedSale.subtotalGross) === 85000 &&
          Number(discountedSale.discount) === 10000 &&
          Number(discountedSale.shippingCost) === 2500 &&
          discountedSale.shippingFreeApplied === false &&
          Number(discountedSale.total) === 77500,
        "Sale guarda $ 85.000 bruto - $ 10.000 desc + $ 2.500 envío = $ 77.500 total"
      );
      assert(
        mpPricingPaid.itemsSubtotal === 75000 &&
          mpPricingPaid.shipments?.cost === 2500 &&
          mpPricingPaid.totalMercadoPago === 77500,
        "Total Mercado Pago = productos con descuento ($ 75.000) + envío ($ 2.500) = $ 77.500",
        JSON.stringify(mpPricingPaid)
      );
      assert(
        mpAddressPaid?.street_name === "Av. Gutnisky 1500" &&
          mpAddressPaid?.zip_code === "3600",
        "Mercado Pago payer.address.zip_code envía solo los 4 dígitos del CPA ('P3600ABC' -> '3600')",
        JSON.stringify(mpAddressPaid)
      );
    }

    // Misma compra SIN descuento ($ 85.000 >= $ 80.000) -> envío gratis ($ 0) -> MP total $ 85.000, shipments undefined
    await tx.product.update({
      where: { id: item50kPromo.product.id },
      data: { discountActive: false },
    });
    const resOrderFreeShip = await createGuestOrderService(
      {
        ...baseBuyer(),
        shippingMethodId: fx.motoFormosa.id,
        shippingProvinceId: FORMOSA_PROVINCE_ID,
        shippingLocalityId: FORMOSA_CAPITAL_LOCALITY_ID,
        shippingAddress: "Av. Gutnisky 1500",
        shippingPostalCode: "3600",
        expectedShippingCost: 0,
        items: [
          { variantId: item50kPromo.variant.id, quantity: 1 },
          { variantId: item35k.variant.id, quantity: 1 },
        ],
      },
      { tx }
    );
    assert(
      resOrderFreeShip.success && Boolean(resOrderFreeShip.data?.saleId),
      "Orden sin descuento ($ 85.000 >= $ 80.000) con envío gratis creada",
      resOrderFreeShip.error
    );

    if (resOrderFreeShip.success && resOrderFreeShip.data?.saleId) {
      const freeShipSale = await tx.sale.findUniqueOrThrow({
        where: { id: resOrderFreeShip.data.saleId },
        include: {
          items: {
            include: {
              variant: {
                include: { product: { select: { name: true } } },
              },
            },
          },
        },
      });
      const mpPricingFree = buildMercadoPagoPreferencePricing(freeShipSale);
      assert(
        freeShipSale.shippingFreeApplied === true &&
          Number(freeShipSale.shippingCost) === 0 &&
          Number(freeShipSale.total) === 85000 &&
          mpPricingFree.shipments === undefined &&
          mpPricingFree.totalMercadoPago === 85000,
        "Envío gratis: Sale.shippingFreeApplied=true, total=$ 85.000 y MP shipments=undefined"
      );
    }
  });

  const [salesAfter, itemsAfter] = await Promise.all([
    prisma.sale.count(),
    prisma.saleItem.count(),
  ]);
  assert(
    salesBefore === salesAfter && itemsBefore === itemsAfter,
    "Aislamiento por rollback verificado (0 órdenes/ítems residuales en PostgreSQL)"
  );

  console.log(`\n📊 RESULTADO GRUPO C (CHECKOUT/PEDIDO): ${passed} pasadas | ${failed} fallidas`);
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
