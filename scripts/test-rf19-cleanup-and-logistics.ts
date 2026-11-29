/**
 * Suite de pruebas RF-19 (Parte 6 — S13, S14 y RF-25): Retiro de integración Correo Argentino,
 * preservación de pedidos históricos, rótulo adaptado y anulación con restitución atómica de stock.
 *
 * Reemplaza a `scripts/test-rf19-rf25-shipping-logistics.ts`.
 * Todas las escrituras en BD corren dentro de transacciones descartadas por rollback.
 */
import fs from "fs";
import path from "path";
import {
  ShippingMethodType,
  ShippingZoneMode,
  type Prisma,
} from "@prisma/client";
import { prisma } from "../src/lib/prisma";
import {
  CancelWebOrderSchema,
  WebOrdersFilterSchema,
} from "../src/schemas/webOrders";
import { StoreSettingSchema } from "../src/schemas/settings";
import { resolveShippingDisplayLabel } from "../src/schemas/shippingConfig";
import {
  cancelWebOrderAction,
  getWebOrderDetailAction,
  getWebOrdersAction,
} from "../src/server/actions/ecommerce/webOrdersActions";
import { getWebOrderById } from "../src/server/actions/ecommerce/checkoutActions";
import { trackPublicWebOrderAction } from "../src/server/actions/ecommerce/customerActions";
import { getStoreSettings } from "../src/server/actions/storeSettingsActions";
import { buildShippingLabelHtml } from "../src/server/services/shippingLabelService";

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

function collectFilesRecursive(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

async function runTests() {
  console.log(
    "================================================================================"
  );
  console.log(
    "🧪 SUITE RF-19 (PARTE 6 — S14 / RF-25): RETIRO INTEGRACIÓN, LEGADOS Y RÓTULOS"
  );
  console.log(
    "================================================================================\n"
  );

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

  const repoRoot = path.resolve(__dirname, "..");

  // --------------------------------------------------------------------------
  // 1. Verificación de ausencia de archivos e identificadores de la integración retirada
  // --------------------------------------------------------------------------
  console.log("--- 1. Verificación de retiro de integración Correo Argentino y cadeteriaCost en UI ---");

  const deletedFiles = [
    "src/server/services/correoArgentinoService.ts",
    "src/server/actions/ecommerce/shippingActions.ts",
    "src/components/ecommerce/checkout/CheckoutView.tsx",
    "src/schemas/shipping.ts",
  ];
  for (const relPath of deletedFiles) {
    assert(
      !fs.existsSync(path.join(repoRoot, relPath)),
      `Archivo legado eliminado: ${relPath}`
    );
  }

  const pkgJson = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "package.json"), "utf-8")
  ) as { scripts?: Record<string, string> };
  const missingScriptFiles: string[] = [];
  for (const [name, cmd] of Object.entries(pkgJson.scripts ?? {})) {
    for (const match of cmd.matchAll(/tsx\s+(scripts\/[^\s&|;]+\.ts)/g)) {
      if (!fs.existsSync(path.join(repoRoot, match[1]))) {
        missingScriptFiles.push(`${name} -> ${match[1]}`);
      }
    }
  }
  assert(
    missingScriptFiles.length === 0,
    "Todo `tsx scripts/*.ts` referenciado en package.json existe en disco",
    missingScriptFiles.length > 0
      ? `Faltantes:\n   - ${missingScriptFiles.join("\n   - ")}`
      : undefined
  );

  const forbiddenIdentifiers = [
    "correoArgentinoService",
    "CorreoArgentinoService",
    "CorreoArgentinoAgency",
    "calculateShippingCostAction",
    "getAgenciesAction",
    "applyShippingToOrderAction",
    "updateCadeteriaCostAction",
    "generateShippingLabelAction",
    "setOrderTrackingInfoAction",
    "calculateVirtualPackage",
    "CORREO_ARGENTINO_TRACKING_URL",
    "correoArgentinoTrackingUrl",
    "CORREO_ARGENTINO_BASE_FEE",
    "correoArgentinoBaseFee",
    "LegacyShippingMethodAlias",
    "ShippingCalculationSchema",
    "ApplyShippingToOrderSchema",
    "SetOrderTrackingInfoSchema",
    "ShippingMethodEnum",
    "apitest.correoargentino.com.ar",
    "api.correoargentino.com.ar",
    "micorreo",
  ];

  const srcFiles = collectFilesRecursive(path.join(repoRoot, "src"));
  const hits: string[] = [];

  for (const file of srcFiles) {
    const content = fs.readFileSync(file, "utf-8");
    const lowerContent = content.toLowerCase();
    for (const token of forbiddenIdentifiers) {
      const found =
        token === "micorreo"
          ? lowerContent.includes(token)
          : content.includes(token);
      if (found) {
        hits.push(`${path.relative(repoRoot, file)} -> ${token}`);
      }
    }
  }

  assert(
    hits.length === 0,
    "src/ no contiene ningún identificador prohibido de la integración retirada",
    hits.length > 0 ? `Hallazgos:\n   - ${hits.join("\n   - ")}` : undefined
  );

  // Verificar que cadeteriaCost ya no aparece en Configuración ni en su schema/action,
  // pero sigue leyéndose en shippingSeedService.ts (decisión obligatoria #1)
  const settingsFilesWithoutCadeteria = [
    "src/components/dashboard/StoreSettingsView.tsx",
    "src/schemas/settings.ts",
    "src/server/actions/storeSettingsActions.ts",
  ];
  const cadeteriaUiHits: string[] = [];
  for (const relPath of settingsFilesWithoutCadeteria) {
    const content = fs.readFileSync(path.join(repoRoot, relPath), "utf-8");
    if (content.includes("cadeteriaCost")) {
      cadeteriaUiHits.push(relPath);
    }
  }
  assert(
    cadeteriaUiHits.length === 0 &&
      !("cadeteriaCost" in StoreSettingSchema.shape),
    "StoreSettingsView, StoreSettingSchema y storeSettingsActions ya no exponen cadeteriaCost",
    cadeteriaUiHits.length > 0 ? `Encontrado en: ${cadeteriaUiHits.join(", ")}` : undefined
  );

  const seedServiceContent = fs.readFileSync(
    path.join(repoRoot, "src/server/services/shippingSeedService.ts"),
    "utf-8"
  );
  assert(
    seedServiceContent.includes("cadeteriaCost"),
    "shippingSeedService.ts conserva lectura inicial de StoreSetting.cadeteriaCost para producción"
  );

  const storeSettingsRes = await getStoreSettings();
  assert(
    storeSettingsRes.success &&
      !("cadeteriaCost" in (storeSettingsRes.data as unknown as Record<string, unknown>)),
    "getStoreSettings() no devuelve cadeteriaCost en su contrato público"
  );

  // Verificar enlace de ayuda CPA preservado en checkout
  const selectorContent = fs.readFileSync(
    path.join(repoRoot, "src/components/ecommerce/checkout/ShippingMethodSelector.tsx"),
    "utf-8"
  );
  assert(
    selectorContent.includes("https://www.correoargentino.com.ar/formularios/cpa"),
    "ShippingMethodSelector conserva enlace de consulta de CPA de Correo Argentino"
  );

  // --------------------------------------------------------------------------
  // 2. Esquemas de webOrders (CancelWebOrderSchema trasladado y filtros RF-19)
  // --------------------------------------------------------------------------
  console.log("\n--- 2. Esquemas Zod de órdenes web ---");

  const validCancel = CancelWebOrderSchema.safeParse({
    orderId: "a0000000-0000-0000-0000-000000000001",
    reason: "Cancelación solicitada por el cliente",
  });
  assert(
    validCancel.success,
    "CancelWebOrderSchema (en src/schemas/webOrders.ts) valida UUID y motivo"
  );

  const filterRetiro = WebOrdersFilterSchema.safeParse({
    shippingMethod: "RETIRO",
  });
  const filterDomicilio = WebOrdersFilterSchema.safeParse({
    shippingMethod: "DOMICILIO",
  });
  assert(
    filterRetiro.success && filterDomicilio.success,
    "WebOrdersFilterSchema acepta filtros RETIRO y DOMICILIO"
  );

  // --------------------------------------------------------------------------
  // 3. Rótulo de envío adaptado (buildShippingLabelHtml) — RF-19 y legado + XSS escape
  // --------------------------------------------------------------------------
  console.log("\n--- 3. Rótulo imprimible adaptado (RF-19, histórico y escape HTML) ---");

  const rf19LabelHtml = buildShippingLabelHtml({
    orderCode: "WEB-2026-0999",
    shippingMethod: "ENVIO_DOMICILIO",
    shippingMethodName: "Envío interior de Formosa",
    shippingMethodType: "DOMICILIO",
    shippingTrackingCode: null,
    shippingAddress: "Av. San Martín <script>alert(1)</script> 450",
    shippingCity: "Clorinda",
    shippingLocalityName: "Clorinda",
    shippingProvinceName: "Formosa",
    shippingPostalCode: "3610",
    shippingBranchCode: null,
    shippingBranchName: null,
    customerName: "María & Juan <Test>",
    customerDni: "39123456",
    customerPhone: "3704123456",
    items: [
      {
        quantity: 2,
        productName: "Zapatilla Running Pro",
        size: "41",
        color: "Azul",
        sku: "ZAP-41-AZ",
      },
    ],
    storePickupInfo: {
      storeAddress: "Saavedra 241",
      storeCity: "Formosa Capital",
      storePostalCode: "3600",
      businessHours: "Lunes a Sábado de 08:30 a 12:30 y de 16:30 a 20:30 hs",
    },
    senderMeta: {
      storeName: "Matacos Deportes",
      cuit: "27-18036080-3",
      phone: "+54 9 370 428-7158",
    },
  });

  assert(
    rf19LabelHtml.includes("Envío interior de Formosa") &&
      !rf19LabelHtml.includes("CORREO ARGENTINO") &&
      rf19LabelHtml.includes("Clorinda") &&
      rf19LabelHtml.includes("Formosa") &&
      rf19LabelHtml.includes("Sin código de seguimiento asignado") &&
      !rf19LabelHtml.includes("TN3600") &&
      !rf19LabelHtml.includes("<script>alert(1)</script>") &&
      rf19LabelHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;") &&
      rf19LabelHtml.includes("María &amp; Juan &lt;Test&gt;"),
    "Rótulo RF-19 muestra método real, localidad/provincia Georef, sin código TN falso y escapa HTML"
  );

  const legacyBranchLabelHtml = buildShippingLabelHtml({
    orderCode: "WEB-2025-0042",
    shippingMethod: "CORREO_ARGENTINO_SUCURSAL",
    shippingMethodName: null,
    shippingMethodType: null,
    shippingTrackingCode: "TN888888888AR",
    shippingAddress: "Sucursal Central",
    shippingCity: "Formosa",
    shippingLocalityName: null,
    shippingProvinceName: null,
    shippingPostalCode: "3600",
    shippingBranchCode: "01001",
    shippingBranchName: "Correo Argentino - Av. 9 de Julio 920",
    customerName: "Carlos Legado",
    customerDni: "30111222",
    customerPhone: "3704999888",
    items: [
      {
        quantity: 1,
        productName: "Short Deportivo",
        size: "L",
        color: "Negro",
        sku: "SHR-L-NG",
      },
    ],
    storePickupInfo: {
      storeAddress: "Saavedra 241",
      storeCity: "Formosa Capital",
      storePostalCode: "3600",
      businessHours: "Lunes a Sábado de 08:30 a 12:30 y de 16:30 a 20:30 hs",
    },
    senderMeta: {
      storeName: "Matacos Deportes",
      cuit: "27-18036080-3",
      phone: "+54 9 370 428-7158",
    },
  });

  assert(
    legacyBranchLabelHtml.includes("Correo Argentino (Sucursal)") &&
      legacyBranchLabelHtml.includes("Correo Argentino - Av. 9 de Julio 920") &&
      legacyBranchLabelHtml.includes("01001") &&
      legacyBranchLabelHtml.includes("TN888888888AR"),
    "Rótulo de pedido histórico conserva nombre original, sucursal y guía real"
  );

  // --------------------------------------------------------------------------
  // 4. Pedidos históricos + Anulación con restitución atómica (transacción con rollback)
  // --------------------------------------------------------------------------
  console.log(
    "\n--- 4. Pedidos históricos Correo Argentino y anulación con stock atómico (rollback) ---"
  );

  await runInRolledBackTx(async (tx) => {
    const ts = Date.now();
    const category = await tx.category.create({
      data: { name: `ClnCat_${ts}`, slug: `cln-cat-${ts}` },
    });
    const brand = await tx.brand.create({
      data: { name: `ClnBrand_${ts}`, slug: `cln-brand-${ts}` },
    });
    const discipline = await tx.discipline.create({
      data: { name: `ClnDisc_${ts}`, slug: `cln-disc-${ts}` },
    });
    const product = await tx.product.create({
      data: {
        name: `Producto Legado ${ts}`,
        slug: `producto-legado-${ts}`,
        price: 30000,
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
        size: "M",
        color: "Negro",
        sku: `SKU-CLN-${ts}`,
        stockStore: 10,
        stockWarehouse: 4,
        stockReserved: 2,
      },
    });

    // 4.1 Pedido histórico CORREO_ARGENTINO_DOMICILIO (Criterio 16)
    const legacyDomSale = await tx.sale.create({
      data: {
        invoiceNumber: `WEB-LEG-DOM-${ts}`,
        channel: "WEB",
        status: "COMPLETADA",
        shippingStatus: "EN_CAMINO",
        shippingMethod: "CORREO_ARGENTINO_DOMICILIO",
        shippingMethodId: null,
        shippingMethodName: null,
        shippingMethodType: null,
        shippingCost: 7500,
        shippingAddress: "Av. Rivadavia 1234",
        shippingCity: "Resistencia",
        shippingPostalCode: "3500",
        shippingTrackingCode: "TN999999999AR",
        customerName: "Lucía Histórica",
        customerEmail: "lucia.legacy@matacos.com.ar",
        customerDni: "35111222",
        customerPhone: "3624112233",
        subtotalGross: 30000,
        discount: 0,
        total: 37500,
        items: {
          create: [
            {
              variantId: variant.id,
              quantity: 1,
              originalPrice: 30000,
              discount: 0,
              unitPrice: 30000,
              price: 30000,
              subtotal: 30000,
            },
          ],
        },
      },
    });

    // 4.2 Pedido histórico CORREO_ARGENTINO_SUCURSAL
    const legacyBranchSale = await tx.sale.create({
      data: {
        invoiceNumber: `WEB-LEG-SUC-${ts}`,
        channel: "WEB",
        status: "COMPLETADA",
        shippingStatus: "EN_CAMINO",
        shippingMethod: "CORREO_ARGENTINO_SUCURSAL",
        shippingMethodId: null,
        shippingMethodName: null,
        shippingMethodType: null,
        shippingCost: 5500,
        shippingAddress: "Av. 9 de Julio 920",
        shippingCity: "Formosa",
        shippingPostalCode: "3600",
        shippingBranchCode: "01001",
        shippingBranchName: "Correo Argentino - Av. 9 de Julio 920",
        shippingTrackingCode: "TN888888888AR",
        customerName: "Pedro Sucursal",
        customerEmail: "pedro.legacy@matacos.com.ar",
        customerDni: "36111222",
        customerPhone: "3704112233",
        subtotalGross: 30000,
        discount: 0,
        total: 35500,
        items: {
          create: [
            {
              variantId: variant.id,
              quantity: 1,
              originalPrice: 30000,
              discount: 0,
              unitPrice: 30000,
              price: 30000,
              subtotal: 30000,
            },
          ],
        },
      },
    });

    const [adminDom, viewDom, trackDom, adminBranch] = await Promise.all([
      getWebOrderDetailAction(legacyDomSale.id, { tx }),
      getWebOrderById(legacyDomSale.id, { tx }),
      trackPublicWebOrderAction(
        { orderCode: `WEB-LEG-DOM-${ts}`, verification: "35111222" },
        { tx }
      ),
      getWebOrderDetailAction(legacyBranchSale.id, { tx }),
    ]);

    assert(
      resolveShippingDisplayLabel({
        shippingMethod: legacyDomSale.shippingMethod,
        shippingMethodName: legacyDomSale.shippingMethodName,
      }) === "Correo Argentino a Domicilio" &&
        resolveShippingDisplayLabel({
          shippingMethod: legacyBranchSale.shippingMethod,
          shippingMethodName: legacyBranchSale.shippingMethodName,
        }) === "Correo Argentino (Sucursal)",
      "Etiquetas históricas muestran nombres originales de Correo Argentino"
    );

    assert(
      adminDom.success &&
        adminDom.data?.shippingCost === 7500 &&
        adminDom.data?.shippingTrackingCode === "TN999999999AR" &&
        adminDom.data?.shippingTrackingUrl === null &&
        viewDom.success &&
        viewDom.data?.shippingCost === 7500 &&
        viewDom.data?.shippingTrackingCode === "TN999999999AR" &&
        viewDom.data?.shippingTrackingUrl === null &&
        trackDom.success &&
        trackDom.data?.shippingCost === 7500 &&
        trackDom.data?.shippingTrackingCode === "TN999999999AR" &&
        trackDom.data?.shippingTrackingUrl === null,
      "Criterio 16: pedido histórico CORREO_ARGENTINO_DOMICILIO legible en admin, pedido y seguimiento con código plano y sin link de integración"
    );

    assert(
      adminBranch.success &&
        adminBranch.data?.shippingBranchCode === "01001" &&
        adminBranch.data?.shippingBranchName ===
          "Correo Argentino - Av. 9 de Julio 920" &&
        adminBranch.data?.shippingTrackingCode === "TN888888888AR" &&
        adminBranch.data?.shippingTrackingUrl === null,
      "Pedido histórico CORREO_ARGENTINO_SUCURSAL conserva sucursal y código en texto plano"
    );

    // 4.3 Cancelación de pedido PENDIENTE_PAGO -> libera stockReserved sin tocar stockStore
    const pendingSale = await tx.sale.create({
      data: {
        invoiceNumber: `WEB-PEND-${ts}`,
        channel: "WEB",
        status: "PENDIENTE_PAGO",
        shippingStatus: "PENDIENTE",
        shippingMethod: "RETIRO_LOCAL",
        shippingMethodType: ShippingMethodType.RETIRO,
        shippingCost: 0,
        customerName: "Cancel Pendiente",
        subtotalGross: 60000,
        discount: 0,
        total: 60000,
        items: {
          create: [
            {
              variantId: variant.id,
              quantity: 2,
              originalPrice: 30000,
              discount: 0,
              unitPrice: 30000,
              price: 30000,
              subtotal: 60000,
            },
          ],
        },
      },
    });

    const cancelPendingRes = await cancelWebOrderAction(
      {
        orderId: pendingSale.id,
        reason: "Anulación prueba PENDIENTE_PAGO",
        operatorName: "Operador Test",
      },
      { tx }
    );
    const variantAfterPendingCancel = await tx.productVariant.findUnique({
      where: { id: variant.id },
      select: { stockStore: true, stockReserved: true },
    });
    assert(
      cancelPendingRes.success &&
        cancelPendingRes.data?.status === "CANCELADA" &&
        cancelPendingRes.data?.shippingStatus === "CANCELADO" &&
        variantAfterPendingCancel?.stockReserved === 0 &&
        variantAfterPendingCancel?.stockStore === 10,
      "RF-25: anular orden PENDIENTE_PAGO libera stockReserved (-2) sin tocar stockStore"
    );

    // 4.4 Cancelación de pedido COMPLETADA -> reintegra stockStore y crea InventoryMovement ANULACION_VENTA
    const methodRetiro = await tx.shippingMethod.create({
      data: {
        name: `Retiro RF25 ${ts}`,
        active: true,
        displayOrder: 50,
        type: ShippingMethodType.RETIRO,
        price: 0,
        estimatedDaysMin: 0,
        estimatedDaysMax: 1,
        zoneMode: ShippingZoneMode.TODO_EL_PAIS,
      },
    });

    const completedSale = await tx.sale.create({
      data: {
        invoiceNumber: `WEB-COMP-${ts}`,
        channel: "WEB",
        status: "COMPLETADA",
        shippingStatus: "EN_PREPARACION",
        shippingMethod: "RETIRO_LOCAL",
        shippingMethodId: methodRetiro.id,
        shippingMethodName: methodRetiro.name,
        shippingMethodType: ShippingMethodType.RETIRO,
        shippingCost: 0,
        customerName: "Cancel Completada",
        subtotalGross: 60000,
        discount: 0,
        total: 60000,
        items: {
          create: [
            {
              variantId: variant.id,
              quantity: 2,
              originalPrice: 30000,
              discount: 0,
              unitPrice: 30000,
              price: 30000,
              subtotal: 60000,
            },
          ],
        },
      },
    });

    const cancelCompletedRes = await cancelWebOrderAction(
      {
        orderId: completedSale.id,
        reason: "Anulación prueba COMPLETADA con restitución física",
        operatorName: "Operador Test",
      },
      { tx }
    );
    const [variantAfterCompletedCancel, cancelMovement] = await Promise.all([
      tx.productVariant.findUnique({
        where: { id: variant.id },
        select: { stockStore: true },
      }),
      tx.inventoryMovement.findFirst({
        where: {
          variantId: variant.id,
          type: "ANULACION_VENTA",
        },
      }),
    ]);

    assert(
      cancelCompletedRes.success &&
        variantAfterCompletedCancel?.stockStore === 12 &&
        cancelMovement !== null &&
        cancelMovement.quantity === 2,
      "RF-25: anular orden COMPLETADA reintegra stockStore (+2) y asienta InventoryMovement ANULACION_VENTA"
    );
  });

  // 4.5 Consulta paginada getWebOrdersAction con filtros RF-19
  const [retiroList, domicilioList] = await Promise.all([
    getWebOrdersAction({ page: 1, limit: 10, shippingMethod: "RETIRO" }),
    getWebOrdersAction({ page: 1, limit: 10, shippingMethod: "DOMICILIO" }),
  ]);
  assert(
    retiroList.success &&
      domicilioList.success &&
      typeof retiroList.counts.total === "number",
    "getWebOrdersAction responde correctamente con filtros RETIRO y DOMICILIO"
  );

  console.log(
    "\n================================================================================"
  );
  console.log(`📊 RESULTADOS: ${passed} superadas | ${failed} fallidas`);
  console.log(
    "================================================================================\n"
  );

  if (failed > 0) {
    process.exit(1);
  }
}

runTests()
  .catch((err) => {
    console.error("Error fatal en suite RF-19 Parte 6:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
