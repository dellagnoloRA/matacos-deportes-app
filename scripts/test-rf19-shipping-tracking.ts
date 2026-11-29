/**
 * Suite de pruebas RF-19 (Parte 5 — S11): Seguimiento manual, enlace con plantilla y transiciones logísticas
 * Cubre:
 * - Construcción de URL de seguimiento con y sin `trackingUrlTemplate`
 * - Codificación de códigos con caracteres especiales (`encodeURIComponent`)
 * - Uso del `trackingUrlTemplate` vigente del método referenciado por `shippingMethodId`
 * - Flujo de retiro en local (`PENDIENTE` -> `EN_PREPARACION` -> `LISTO_RETIRO` -> `ENTREGADO`)
 *   mostrando dirección y horarios tomados de `StoreSetting`
 * - Transiciones válidas e inválidas (`LISTO_RETIRO` solo `RETIRO`, `EN_CAMINO` solo `DOMICILIO`,
 *   sin saltos ni retrocesos ni cambios desde estados finales o pagos sin confirmar) con rechazo sin cambios en BD
 * - Email de despacho con link (cuando hay plantilla), solo código (sin plantilla) y datos del local (en retiro)
 *
 * Todas las escrituras en BD corren dentro de transacciones descartadas por rollback.
 */
import {
  ShippingMethodType,
  ShippingZoneMode,
  type Prisma,
} from "@prisma/client";
import { prisma } from "../src/lib/prisma";
import {
  buildTrackingUrl,
  getAllowedShippingStatusTransitions,
  resolveOrderShippingMethodType,
  validateShippingStatusTransition,
} from "../src/schemas/shippingConfig";
import { buildOrderShippingUpdateEmailHtml } from "../src/lib/emailService";
import {
  getWebOrderDetailAction,
  updateWebOrderShippingStatusAction,
} from "../src/server/actions/ecommerce/webOrdersActions";
import { getWebOrderById } from "../src/server/actions/ecommerce/checkoutActions";
import { trackPublicWebOrderAction } from "../src/server/actions/ecommerce/customerActions";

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

async function runTests() {
  console.log(
    "================================================================================"
  );
  console.log(
    "🧪 SUITE RF-19 (PARTE 5 — S11): SEGUIMIENTO MANUAL, ENLACE Y TRANSICIONES"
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

  // --------------------------------------------------------------------------
  // 1. Pruebas unitarias de buildTrackingUrl (con/sin plantilla y caracteres especiales)
  // --------------------------------------------------------------------------
  console.log("--- 1. Construcción de enlaces de seguimiento (buildTrackingUrl) ---");

  const simpleUrl = buildTrackingUrl(
    "AB123456789AR",
    "https://seguimiento.ejemplo.com/{codigo}"
  );
  assert(
    simpleUrl === "https://seguimiento.ejemplo.com/AB123456789AR",
    "Criterio 12: reemplaza {codigo} con código simple",
    `Obtenido: ${String(simpleUrl)}`
  );

  const trimmedUrl = buildTrackingUrl(
    "  AB123456789AR  ",
    "https://seguimiento.ejemplo.com/track?id={codigo}"
  );
  assert(
    trimmedUrl === "https://seguimiento.ejemplo.com/track?id=AB123456789AR",
    "Recorta espacios extremos del código antes de armar la URL",
    `Obtenido: ${String(trimmedUrl)}`
  );

  const specialCode = "AR 123/456+789?foo=bar&baz=1#top";
  const specialUrl = buildTrackingUrl(
    specialCode,
    "https://seguimiento.ejemplo.com/envio/{codigo}"
  );
  const expectedSpecialUrl = `https://seguimiento.ejemplo.com/envio/${encodeURIComponent(specialCode)}`;
  assert(
    specialUrl === expectedSpecialUrl,
    "Codifica caracteres especiales del código con encodeURIComponent",
    `Esperado: ${expectedSpecialUrl} | Obtenido: ${String(specialUrl)}`
  );

  assert(
    buildTrackingUrl("AB123456789AR", null) === null &&
      buildTrackingUrl("AB123456789AR", "") === null &&
      buildTrackingUrl("AB123456789AR", "   ") === null,
    "Sin trackingUrlTemplate devuelve null (solo se muestra el código)"
  );

  assert(
    buildTrackingUrl(null, "https://seguimiento.ejemplo.com/{codigo}") === null &&
      buildTrackingUrl("   ", "https://seguimiento.ejemplo.com/{codigo}") === null,
    "Sin código de seguimiento devuelve null aunque exista plantilla"
  );

  assert(
    buildTrackingUrl("ABC123", "https://seguimiento.ejemplo.com/sin-placeholder") ===
      null &&
      buildTrackingUrl("ABC123", "javascript:alert('{codigo}')") === null,
    "Rechaza plantillas sin {codigo} o con protocolo no HTTP/HTTPS"
  );

  // --------------------------------------------------------------------------
  // 2. Pruebas unitarias de transiciones logísticas (RETIRO vs DOMICILIO)
  // --------------------------------------------------------------------------
  console.log("\n--- 2. Transiciones válidas e inválidas de ShippingStatus ---");

  assert(
    resolveOrderShippingMethodType({
      shippingMethodType: "RETIRO",
      shippingMethod: "ENVIO_DOMICILIO",
    }) === "RETIRO" &&
      resolveOrderShippingMethodType({
        shippingMethodType: null,
        shippingMethod: "RETIRO_LOCAL",
      }) === "RETIRO" &&
      resolveOrderShippingMethodType({
        shippingMethodType: null,
        shippingMethod: "CADETERIA_FORMOSA",
      }) === "DOMICILIO",
    "resolveOrderShippingMethodType prioriza snapshot y respeta legados"
  );

  // Flujo completo RETIRO: PENDIENTE -> EN_PREPARACION -> LISTO_RETIRO -> ENTREGADO
  assert(
    validateShippingStatusTransition({
      currentStatus: "PENDIENTE",
      nextStatus: "EN_PREPARACION",
      methodType: "RETIRO",
      saleStatus: "COMPLETADA",
    }).valid &&
      validateShippingStatusTransition({
        currentStatus: "EN_PREPARACION",
        nextStatus: "LISTO_RETIRO",
        methodType: "RETIRO",
        saleStatus: "COMPLETADA",
      }).valid &&
      validateShippingStatusTransition({
        currentStatus: "LISTO_RETIRO",
        nextStatus: "ENTREGADO",
        methodType: "RETIRO",
        saleStatus: "COMPLETADA",
      }).valid,
    "Criterio 11b: flujo RETIRO PENDIENTE -> EN_PREPARACION -> LISTO_RETIRO -> ENTREGADO es válido"
  );

  // Flujo completo DOMICILIO: PENDIENTE -> EN_PREPARACION -> EN_CAMINO -> ENTREGADO
  assert(
    validateShippingStatusTransition({
      currentStatus: "PENDIENTE",
      nextStatus: "EN_PREPARACION",
      methodType: "DOMICILIO",
      saleStatus: "COMPLETADA",
    }).valid &&
      validateShippingStatusTransition({
        currentStatus: "EN_PREPARACION",
        nextStatus: "EN_CAMINO",
        methodType: "DOMICILIO",
        saleStatus: "COMPLETADA",
      }).valid &&
      validateShippingStatusTransition({
        currentStatus: "EN_CAMINO",
        nextStatus: "ENTREGADO",
        methodType: "DOMICILIO",
        saleStatus: "COMPLETADA",
      }).valid,
    "Flujo DOMICILIO PENDIENTE -> EN_PREPARACION -> EN_CAMINO -> ENTREGADO es válido"
  );

  // Prohibiciones cruzadas entre tipos
  const retiroEnCamino = validateShippingStatusTransition({
    currentStatus: "EN_PREPARACION",
    nextStatus: "EN_CAMINO",
    methodType: "RETIRO",
    saleStatus: "COMPLETADA",
  });
  assert(
    !retiroEnCamino.valid,
    "Rechaza EN_CAMINO para método RETIRO"
  );

  const domicilioListoRetiro = validateShippingStatusTransition({
    currentStatus: "EN_PREPARACION",
    nextStatus: "LISTO_RETIRO",
    methodType: "DOMICILIO",
    saleStatus: "COMPLETADA",
  });
  assert(
    !domicilioListoRetiro.valid,
    "Rechaza LISTO_RETIRO para método DOMICILIO"
  );

  // Saltos, retrocesos y estados terminales
  assert(
    !validateShippingStatusTransition({
      currentStatus: "PENDIENTE",
      nextStatus: "LISTO_RETIRO",
      methodType: "RETIRO",
      saleStatus: "COMPLETADA",
    }).valid &&
      !validateShippingStatusTransition({
        currentStatus: "PENDIENTE",
        nextStatus: "ENTREGADO",
        methodType: "DOMICILIO",
        saleStatus: "COMPLETADA",
      }).valid &&
      !validateShippingStatusTransition({
        currentStatus: "LISTO_RETIRO",
        nextStatus: "EN_PREPARACION",
        methodType: "RETIRO",
        saleStatus: "COMPLETADA",
      }).valid &&
      !validateShippingStatusTransition({
        currentStatus: "ENTREGADO",
        nextStatus: "EN_CAMINO",
        methodType: "DOMICILIO",
        saleStatus: "COMPLETADA",
      }).valid &&
      !validateShippingStatusTransition({
        currentStatus: "CANCELADO",
        nextStatus: "EN_PREPARACION",
        methodType: "DOMICILIO",
        saleStatus: "CANCELADA",
      }).valid,
    "Rechaza saltos de etapa, retrocesos y transiciones desde estados finales"
  );

  // Orden sin pago aprobado no puede avanzar logística
  assert(
    !validateShippingStatusTransition({
      currentStatus: "PENDIENTE",
      nextStatus: "EN_PREPARACION",
      methodType: "DOMICILIO",
      saleStatus: "PENDIENTE_PAGO",
    }).valid &&
      validateShippingStatusTransition({
        currentStatus: "PENDIENTE",
        nextStatus: "CANCELADO",
        methodType: "DOMICILIO",
        saleStatus: "PENDIENTE_PAGO",
      }).valid,
    "Orden sin pago confirmado rechaza avance logístico pero permite CANCELADO"
  );

  const retiroAllowedFromPrep = getAllowedShippingStatusTransitions(
    "EN_PREPARACION",
    "RETIRO"
  );
  assert(
    retiroAllowedFromPrep.includes("LISTO_RETIRO") &&
      retiroAllowedFromPrep.includes("CANCELADO") &&
      !retiroAllowedFromPrep.includes("EN_CAMINO"),
    "getAllowedShippingStatusTransitions(EN_PREPARACION, RETIRO) excluye EN_CAMINO"
  );

  const domicilioAllowedFromPrep = getAllowedShippingStatusTransitions(
    "EN_PREPARACION",
    "DOMICILIO"
  );
  assert(
    domicilioAllowedFromPrep.includes("EN_CAMINO") &&
      domicilioAllowedFromPrep.includes("CANCELADO") &&
      !domicilioAllowedFromPrep.includes("LISTO_RETIRO"),
    "getAllowedShippingStatusTransitions(EN_PREPARACION, DOMICILIO) excluye LISTO_RETIRO"
  );

  // --------------------------------------------------------------------------
  // 3. Pruebas de contenido del email de despacho
  // --------------------------------------------------------------------------
  console.log("\n--- 3. Email de actualización logística (plantilla, sin plantilla y retiro) ---");

  const customStoreInfo = {
    storeName: "Matacos Deportes",
    storeAddress: "Av. 25 de Mayo 999",
    storeCity: "Formosa Capital",
    storePostalCode: "3600",
    businessHours: "Lunes a Viernes de 09:00 a 18:00 hs",
    contactEmail: "ventas@matacosdeportes.com",
  };

  const emailWithTemplate = buildOrderShippingUpdateEmailHtml(
    {
      to: "cliente@ejemplo.com",
      customerName: "Ana",
      orderCode: "WEB-2026-0101",
      shippingStatus: "EN_CAMINO",
      shippingMethod: "ENVIO_DOMICILIO",
      shippingMethodName: "Andreani Estándar",
      shippingMethodType: "DOMICILIO",
      shippingTrackingCode: "AR 123/456+AR",
      shippingTrackingUrl: buildTrackingUrl(
        "AR 123/456+AR",
        "https://seguimiento.ejemplo.com/{codigo}"
      ),
    },
    customStoreInfo
  );

  assert(
    emailWithTemplate.html.includes(
      "https://seguimiento.ejemplo.com/AR%20123%2F456%2BAR"
    ) &&
      emailWithTemplate.html.includes("AR 123/456+AR") &&
      !emailWithTemplate.html.includes("correoargentino.com.ar"),
    "Email con plantilla incluye enlace codificado y código, sin URL hardcodeada de Correo Argentino"
  );

  const emailWithoutTemplate = buildOrderShippingUpdateEmailHtml(
    {
      to: "cliente@ejemplo.com",
      customerName: "Ana",
      orderCode: "WEB-2026-0102",
      shippingStatus: "EN_CAMINO",
      shippingMethod: "ENVIO_DOMICILIO",
      shippingMethodName: "Moto Formosa",
      shippingMethodType: "DOMICILIO",
      shippingTrackingCode: "MOTO-777",
      shippingTrackingUrl: null,
    },
    customStoreInfo
  );

  assert(
    emailWithoutTemplate.html.includes("MOTO-777") &&
      !emailWithoutTemplate.html.includes("Seguir envío") &&
      !emailWithoutTemplate.html.includes("correoargentino.com.ar"),
    "Email sin plantilla muestra el código pero NO genera enlace de rastreo"
  );

  const emailPickupReady = buildOrderShippingUpdateEmailHtml(
    {
      to: "cliente@ejemplo.com",
      customerName: "Ana",
      orderCode: "WEB-2026-0103",
      shippingStatus: "LISTO_RETIRO",
      shippingMethod: "RETIRO_LOCAL",
      shippingMethodName: "Retiro en local",
      shippingMethodType: "RETIRO",
      shippingTrackingCode: null,
      shippingTrackingUrl: null,
    },
    customStoreInfo
  );

  assert(
    emailPickupReady.html.includes("Av. 25 de Mayo 999") &&
      emailPickupReady.html.includes("Lunes a Viernes de 09:00 a 18:00 hs"),
    "Email LISTO_RETIRO muestra dirección y horario del local tomados de StoreSetting"
  );

  // --------------------------------------------------------------------------
  // 4. Pruebas de integración en transacción con rollback
  // --------------------------------------------------------------------------
  console.log("\n--- 4. Integración transaccional (BD descartada al finalizar) ---");

  await runInRolledBackTx(async (tx) => {
    const ts = Date.now();

    // Configurar StoreSetting dentro de la transacción para validar lectura dinámica
    await tx.storeSetting.upsert({
      where: { id: "default" },
      create: {
        id: "default",
        storeAddress: "Av. 25 de Mayo 999",
        storeCity: "Formosa Capital",
        storePostalCode: "3600",
        businessHours: "Lunes a Viernes de 09:00 a 18:00 hs",
      },
      update: {
        storeAddress: "Av. 25 de Mayo 999",
        storeCity: "Formosa Capital",
        storePostalCode: "3600",
        businessHours: "Lunes a Viernes de 09:00 a 18:00 hs",
      },
    });

    const category = await tx.category.create({
      data: { name: `TrkCat_${ts}`, slug: `trk-cat-${ts}` },
    });
    const brand = await tx.brand.create({
      data: { name: `TrkBrand_${ts}`, slug: `trk-brand-${ts}` },
    });
    const discipline = await tx.discipline.create({
      data: { name: `TrkDisc_${ts}`, slug: `trk-disc-${ts}` },
    });
    const product = await tx.product.create({
      data: {
        name: `Zapatilla Tracking ${ts}`,
        slug: `zapatilla-tracking-${ts}`,
        price: 45000,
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
        size: "41",
        color: "Negro",
        sku: `SKU-TRK-${ts}`,
        stockStore: 10,
        stockWarehouse: 5,
        stockReserved: 0,
      },
    });

    const methodWithTemplate = await tx.shippingMethod.create({
      data: {
        name: `Expreso Plantilla ${ts}`,
        active: true,
        displayOrder: 10,
        type: ShippingMethodType.DOMICILIO,
        price: 5000,
        estimatedDaysMin: 2,
        estimatedDaysMax: 5,
        trackingUrlTemplate: "https://seguimiento.ejemplo.com/envio/{codigo}",
        zoneMode: ShippingZoneMode.TODO_EL_PAIS,
      },
    });

    const methodWithoutTemplate = await tx.shippingMethod.create({
      data: {
        name: `Moto Sin Plantilla ${ts}`,
        active: true,
        displayOrder: 11,
        type: ShippingMethodType.DOMICILIO,
        price: 2500,
        estimatedDaysMin: 0,
        estimatedDaysMax: 1,
        trackingUrlTemplate: null,
        zoneMode: ShippingZoneMode.TODO_EL_PAIS,
      },
    });

    const methodRetiro = await tx.shippingMethod.create({
      data: {
        name: `Retiro Test ${ts}`,
        active: true,
        displayOrder: 12,
        type: ShippingMethodType.RETIRO,
        price: 0,
        estimatedDaysMin: 0,
        estimatedDaysMax: 1,
        trackingUrlTemplate: null,
        zoneMode: ShippingZoneMode.TODO_EL_PAIS,
      },
    });

    const makeOrder = async (params: {
      code: string;
      status?: "COMPLETADA" | "PENDIENTE_PAGO";
      shippingStatus?: "PENDIENTE" | "EN_PREPARACION";
      method: { id: string; name: string; type: ShippingMethodType };
    }) => {
      return tx.sale.create({
        data: {
          invoiceNumber: params.code,
          channel: "WEB",
          status: params.status ?? "COMPLETADA",
          shippingStatus: params.shippingStatus ?? "PENDIENTE",
          shippingMethod:
            params.method.type === "RETIRO" ? "RETIRO_LOCAL" : "ENVIO_DOMICILIO",
          shippingMethodId: params.method.id,
          shippingMethodName: params.method.name,
          shippingMethodType: params.method.type,
          shippingCost: params.method.type === "RETIRO" ? 0 : 5000,
          shippingAddress:
            params.method.type === "RETIRO" ? null : "Av. 9 de Julio 500",
          shippingCity: "Formosa",
          shippingPostalCode: params.method.type === "RETIRO" ? null : "3600",
          customerName: "Cliente Seguimiento",
          customerEmail: "seguimiento.test@matacos.com.ar",
          customerDni: "38111222",
          customerPhone: "3704112233",
          subtotalGross: 45000,
          discount: 0,
          total: params.method.type === "RETIRO" ? 45000 : 50000,
          items: {
            create: [
              {
                variantId: variant.id,
                quantity: 1,
                originalPrice: 45000,
                discount: 0,
                unitPrice: 45000,
                price: 45000,
                subtotal: 45000,
              },
            ],
          },
        },
      });
    };

    // 4.1 Orden DOMICILIO con plantilla: flujo completo + código con caracteres especiales + lectura dinámica de plantilla
    const orderTemplate = await makeOrder({
      code: `WEB-TRK1-${ts}`,
      method: methodWithTemplate,
    });

    const step1 = await updateWebOrderShippingStatusAction(
      {
        orderId: orderTemplate.id,
        shippingStatus: "EN_PREPARACION",
        notifyCustomer: false,
      },
      { tx }
    );
    assert(
      step1.success && step1.data?.shippingStatus === "EN_PREPARACION",
      "Orden DOMICILIO avanza PENDIENTE -> EN_PREPARACION"
    );

    // Intento inválido: DOMICILIO -> LISTO_RETIRO debe rechazarse SIN cambios en BD
    const invalidDomToRetiro = await updateWebOrderShippingStatusAction(
      {
        orderId: orderTemplate.id,
        shippingStatus: "LISTO_RETIRO",
        shippingTrackingCode: "NO-DEBE-GUARDARSE",
        notes: "NO-DEBE-GUARDARSE",
        notifyCustomer: false,
      },
      { tx }
    );
    const afterInvalidDom = await tx.sale.findUnique({
      where: { id: orderTemplate.id },
      select: { shippingStatus: true, shippingTrackingCode: true, notes: true },
    });
    assert(
      !invalidDomToRetiro.success &&
        afterInvalidDom?.shippingStatus === "EN_PREPARACION" &&
        afterInvalidDom?.shippingTrackingCode === null &&
        afterInvalidDom?.notes === null,
      "Rechaza LISTO_RETIRO en orden DOMICILIO sin modificar estado, código ni notas en BD"
    );

    // Despacho a EN_CAMINO con código con caracteres especiales
    const trackingWithSpecialChars = "AB 123/456+AR";
    const step2 = await updateWebOrderShippingStatusAction(
      {
        orderId: orderTemplate.id,
        shippingStatus: "EN_CAMINO",
        shippingTrackingCode: trackingWithSpecialChars,
        notifyCustomer: true,
      },
      { tx }
    );
    const expectedUrlV1 = `https://seguimiento.ejemplo.com/envio/${encodeURIComponent(trackingWithSpecialChars)}`;
    assert(
      step2.success &&
        step2.data?.shippingStatus === "EN_CAMINO" &&
        step2.data?.shippingTrackingCode === trackingWithSpecialChars &&
        step2.data?.shippingTrackingUrl === expectedUrlV1 &&
        step2.emailDispatched === true,
      "Orden DOMICILIO con plantilla pasa a EN_CAMINO, arma link codificado y envía email",
      `Obtenido URL: ${String(step2.data?.shippingTrackingUrl)}`
    );

    // Verificar en vista de pedido (/pedido/[id]), seguimiento público (/seguimiento) y detalle admin
    const [adminDetailV1, orderViewV1, publicTrackV1] = await Promise.all([
      getWebOrderDetailAction(orderTemplate.id, { tx }),
      getWebOrderById(orderTemplate.id, { tx }),
      trackPublicWebOrderAction(
        { orderCode: `WEB-TRK1-${ts}`, verification: "38111222" },
        { tx }
      ),
    ]);

    assert(
      adminDetailV1.success &&
        adminDetailV1.data?.shippingTrackingUrl === expectedUrlV1 &&
        orderViewV1.success &&
        orderViewV1.data?.shippingTrackingUrl === expectedUrlV1 &&
        publicTrackV1.success &&
        publicTrackV1.data?.shippingTrackingUrl === expectedUrlV1,
      "Admin, vista de pedido y seguimiento público muestran el mismo enlace codificado"
    );

    // Actualizar trackingUrlTemplate del método vigente -> debe reflejarse inmediatamente en lecturas
    await tx.shippingMethod.update({
      where: { id: methodWithTemplate.id },
      data: {
        trackingUrlTemplate: "https://nuevo.tracking.ar/buscar?guia={codigo}",
      },
    });
    const expectedUrlV2 = `https://nuevo.tracking.ar/buscar?guia=${encodeURIComponent(trackingWithSpecialChars)}`;
    const [orderViewV2, publicTrackV2] = await Promise.all([
      getWebOrderById(orderTemplate.id, { tx }),
      trackPublicWebOrderAction(
        { orderCode: `WEB-TRK1-${ts}`, verification: "seguimiento.test@matacos.com.ar" },
        { tx }
      ),
    ]);
    assert(
      orderViewV2.data?.shippingTrackingUrl === expectedUrlV2 &&
        publicTrackV2.data?.shippingTrackingUrl === expectedUrlV2,
      "Usa el trackingUrlTemplate vigente del método referenciado por shippingMethodId"
    );

    // Avanzar a ENTREGADO sin reenviar shippingTrackingCode -> NO debe borrar el código existente
    const step3 = await updateWebOrderShippingStatusAction(
      {
        orderId: orderTemplate.id,
        shippingStatus: "ENTREGADO",
        notifyCustomer: false,
      },
      { tx }
    );
    assert(
      step3.success &&
        step3.data?.shippingStatus === "ENTREGADO" &&
        step3.data?.shippingTrackingCode === trackingWithSpecialChars,
      "Pasar de EN_CAMINO a ENTREGADO conserva el shippingTrackingCode existente"
    );

    // Intento inválido desde ENTREGADO -> rechazo sin cambios
    const invalidFromDelivered = await updateWebOrderShippingStatusAction(
      {
        orderId: orderTemplate.id,
        shippingStatus: "EN_CAMINO",
        notifyCustomer: false,
      },
      { tx }
    );
    const afterInvalidDelivered = await tx.sale.findUnique({
      where: { id: orderTemplate.id },
      select: { shippingStatus: true },
    });
    assert(
      !invalidFromDelivered.success &&
        afterInvalidDelivered?.shippingStatus === "ENTREGADO",
      "Rechaza transición desde estado terminal ENTREGADO sin alterar la BD"
    );

    // 4.2 Orden DOMICILIO SIN plantilla
    const orderNoTemplate = await makeOrder({
      code: `WEB-TRK2-${ts}`,
      shippingStatus: "EN_PREPARACION",
      method: methodWithoutTemplate,
    });
    const dispatchNoTpl = await updateWebOrderShippingStatusAction(
      {
        orderId: orderNoTemplate.id,
        shippingStatus: "EN_CAMINO",
        shippingTrackingCode: "CADETE-909",
        notifyCustomer: false,
      },
      { tx }
    );
    const publicNoTpl = await trackPublicWebOrderAction(
      { orderCode: `WEB-TRK2-${ts}`, verification: "38111222" },
      { tx }
    );
    assert(
      dispatchNoTpl.success &&
        dispatchNoTpl.data?.shippingTrackingCode === "CADETE-909" &&
        dispatchNoTpl.data?.shippingTrackingUrl === null &&
        dispatchNoTpl.data?.correoArgentinoTrackingUrl === null &&
        publicNoTpl.success &&
        publicNoTpl.data?.shippingTrackingCode === "CADETE-909" &&
        publicNoTpl.data?.shippingTrackingUrl === null,
      "Método sin trackingUrlTemplate guarda y muestra código con shippingTrackingUrl = null"
    );

    // 4.3 Orden RETIRO: flujo PENDIENTE -> EN_PREPARACION -> LISTO_RETIRO -> ENTREGADO + StoreSetting
    const orderRetiro = await makeOrder({
      code: `WEB-RET-${ts}`,
      method: methodRetiro,
    });

    // Intento de salto PENDIENTE -> LISTO_RETIRO rechazado sin cambios
    const skipStepRetiro = await updateWebOrderShippingStatusAction(
      {
        orderId: orderRetiro.id,
        shippingStatus: "LISTO_RETIRO",
        notifyCustomer: false,
      },
      { tx }
    );
    const afterSkip = await tx.sale.findUnique({
      where: { id: orderRetiro.id },
      select: { shippingStatus: true },
    });
    assert(
      !skipStepRetiro.success && afterSkip?.shippingStatus === "PENDIENTE",
      "Rechaza salto PENDIENTE -> LISTO_RETIRO en RETIRO sin cambios en BD"
    );

    const r1 = await updateWebOrderShippingStatusAction(
      {
        orderId: orderRetiro.id,
        shippingStatus: "EN_PREPARACION",
        notifyCustomer: false,
      },
      { tx }
    );

    // Intento inválido RETIRO -> EN_CAMINO rechazado sin cambios
    const invalidRetToCamino = await updateWebOrderShippingStatusAction(
      {
        orderId: orderRetiro.id,
        shippingStatus: "EN_CAMINO",
        shippingTrackingCode: "INVALIDO",
        notifyCustomer: false,
      },
      { tx }
    );
    const afterInvalidRet = await tx.sale.findUnique({
      where: { id: orderRetiro.id },
      select: { shippingStatus: true, shippingTrackingCode: true },
    });
    assert(
      !invalidRetToCamino.success &&
        afterInvalidRet?.shippingStatus === "EN_PREPARACION" &&
        afterInvalidRet?.shippingTrackingCode === null,
      "Rechaza EN_CAMINO en orden RETIRO sin modificar estado ni código en BD"
    );

    const r2 = await updateWebOrderShippingStatusAction(
      {
        orderId: orderRetiro.id,
        shippingStatus: "LISTO_RETIRO",
        notifyCustomer: true,
      },
      { tx }
    );
    const r3 = await updateWebOrderShippingStatusAction(
      {
        orderId: orderRetiro.id,
        shippingStatus: "ENTREGADO",
        notifyCustomer: false,
      },
      { tx }
    );

    const [retOrderView, retPublicTrack] = await Promise.all([
      getWebOrderById(orderRetiro.id, { tx }),
      trackPublicWebOrderAction(
        { orderCode: `WEB-RET-${ts}`, verification: "38111222" },
        { tx }
      ),
    ]);

    assert(
      r1.success &&
        r2.success &&
        r2.data?.shippingStatus === "LISTO_RETIRO" &&
        r2.data?.storePickupInfo?.storeAddress === "Av. 25 de Mayo 999" &&
        r2.data?.storePickupInfo?.businessHours ===
          "Lunes a Viernes de 09:00 a 18:00 hs" &&
        r3.success &&
        r3.data?.shippingStatus === "ENTREGADO" &&
        retOrderView.data?.storePickupInfo?.storeAddress === "Av. 25 de Mayo 999" &&
        retOrderView.data?.storePickupInfo?.businessHours ===
          "Lunes a Viernes de 09:00 a 18:00 hs" &&
        retPublicTrack.data?.storePickupInfo?.storeAddress === "Av. 25 de Mayo 999" &&
        retPublicTrack.data?.storePickupInfo?.businessHours ===
          "Lunes a Viernes de 09:00 a 18:00 hs",
      "Flujo RETIRO completo y dirección/horario tomados de StoreSetting en admin, pedido y seguimiento"
    );

    // 4.4 Orden PENDIENTE_PAGO no puede avanzar a EN_PREPARACION
    const unpaidOrder = await makeOrder({
      code: `WEB-UNPAID-${ts}`,
      status: "PENDIENTE_PAGO",
      shippingStatus: "PENDIENTE",
      method: methodRetiro,
    });
    const unpaidAdvance = await updateWebOrderShippingStatusAction(
      {
        orderId: unpaidOrder.id,
        shippingStatus: "EN_PREPARACION",
        notifyCustomer: false,
      },
      { tx }
    );
    const unpaidAfter = await tx.sale.findUnique({
      where: { id: unpaidOrder.id },
      select: { shippingStatus: true },
    });
    assert(
      !unpaidAdvance.success && unpaidAfter?.shippingStatus === "PENDIENTE",
      "Rechaza avanzar logística de orden PENDIENTE_PAGO sin cambios en BD"
    );
  });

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
    console.error("Error fatal en suite RF-19 Parte 5:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
