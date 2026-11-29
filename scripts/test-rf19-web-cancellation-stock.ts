/**
 * Suite de pruebas (Grupo 0 — RF-19 pre-refactor):
 * Verifica la restitución de stock al cancelar órdenes WEB en PENDIENTE_VERIFICACION,
 * PENDIENTE_PAGO y COMPLETADA (tanto por cancelWebOrderAction como por rechazo en Mercado Pago).
 *
 * Todas las escrituras en BD corren dentro de transacciones descartadas por rollback.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../src/lib/prisma";
import { Payment } from "../src/lib/mercadopago";
import { cancelWebOrderAction } from "../src/server/actions/ecommerce/webOrdersActions";
import { processMercadoPagoPayment } from "../src/server/actions/ecommerce/mercadopagoActions";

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

async function createTestVariantInTx(
  tx: Prisma.TransactionClient,
  suffix: string,
  stock: { stockStore: number; stockWarehouse: number; stockReserved: number }
) {
  const category = await tx.category.create({
    data: { name: `TestCatCancel_${suffix}`, slug: `test-cat-cancel-${suffix}` },
  });
  const brand = await tx.brand.create({
    data: { name: `TestBrandCancel_${suffix}`, slug: `test-brand-cancel-${suffix}` },
  });
  const discipline = await tx.discipline.create({
    data: { name: `TestDiscCancel_${suffix}`, slug: `test-disc-cancel-${suffix}` },
  });
  const product = await tx.product.create({
    data: {
      name: `Zapatilla Test Cancelación ${suffix}`,
      slug: `zapatilla-test-cancel-${suffix}`,
      price: 50000,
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
      sku: `SKU-CANCEL-${suffix}`,
      stockStore: stock.stockStore,
      stockWarehouse: stock.stockWarehouse,
      stockReserved: stock.stockReserved,
      price: 50000,
    },
  });
  return { product, variant };
}

async function runTests() {
  console.log("================================================================================");
  console.log("🧪 SUITE GRUPO 0: CANCELACIÓN WEB DESDE PENDIENTE_VERIFICACION Y STOCK");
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

  const [salesBefore, movementsBefore] = await Promise.all([
    prisma.sale.count(),
    prisma.inventoryMovement.count(),
  ]);

  const ts = Date.now();

  // 1. Cancelar venta WEB en PENDIENTE_VERIFICACION vía cancelWebOrderAction
  await runInRolledBackTx(async (tx) => {
    const { variant } = await createTestVariantInTx(tx, `pv-${ts}`, {
      stockStore: 10,
      stockWarehouse: 5,
      stockReserved: 2,
    });

    const sale = await tx.sale.create({
      data: {
        invoiceNumber: `WEB-TEST-PV-${ts}`,
        ticketCode: `WEB-TEST-PV-${ts}`,
        channel: "WEB",
        status: "PENDIENTE_VERIFICACION",
        shippingStatus: "PENDIENTE",
        customerName: "Cliente PV Test",
        customerEmail: "pv.test@matacosdeportes.com",
        shippingMethod: "RETIRO_LOCAL",
        shippingCost: 0,
        subtotalGross: 100000,
        discount: 0,
        total: 100000,
        items: {
          create: [
            {
              variantId: variant.id,
              quantity: 2,
              originalPrice: 50000,
              discount: 0,
              unitPrice: 50000,
              price: 50000,
              subtotal: 100000,
            },
          ],
        },
      },
    });

    const cancelRes = await cancelWebOrderAction(
      {
        orderId: sale.id,
        reason: "Cancelación de prueba desde PENDIENTE_VERIFICACION",
        operatorName: "Tester Grupo 0",
      },
      { tx }
    );

    const updatedSale = await tx.sale.findUniqueOrThrow({ where: { id: sale.id } });
    const updatedVariant = await tx.productVariant.findUniqueOrThrow({
      where: { id: variant.id },
    });
    const movements = await tx.inventoryMovement.findMany({
      where: { variantId: variant.id },
    });

    assert(cancelRes.success, "cancelWebOrderAction responde éxito en PENDIENTE_VERIFICACION");
    assert(updatedSale.status === "CANCELADA", "Venta en PENDIENTE_VERIFICACION pasa a CANCELADA");
    assert(updatedSale.shippingStatus === "CANCELADO", "shippingStatus pasa a CANCELADO");
    assert(
      updatedVariant.stockReserved === 0,
      "Cancelar PENDIENTE_VERIFICACION libera stockReserved (2 -> 0)",
      `Obtenido: ${updatedVariant.stockReserved}`
    );
    assert(
      updatedVariant.stockStore === 10,
      "Cancelar PENDIENTE_VERIFICACION deja stockStore intacto (10)",
      `Obtenido: ${updatedVariant.stockStore}`
    );
    assert(
      updatedVariant.stockWarehouse === 5,
      "Cancelar PENDIENTE_VERIFICACION deja stockWarehouse intacto (5)",
      `Obtenido: ${updatedVariant.stockWarehouse}`
    );
    assert(
      movements.length === 0,
      "Cancelar PENDIENTE_VERIFICACION no crea movimiento ANULACION_VENTA de reingreso físico",
      `Movimientos creados: ${movements.map((m) => m.type).join(", ")}`
    );
  });

  // 2. Pago rechazado de Mercado Pago sobre venta WEB en PENDIENTE_VERIFICACION
  await runInRolledBackTx(async (tx) => {
    const { variant } = await createTestVariantInTx(tx, `mp-${ts}`, {
      stockStore: 8,
      stockWarehouse: 4,
      stockReserved: 3,
    });

    const sale = await tx.sale.create({
      data: {
        invoiceNumber: `WEB-TEST-MP-${ts}`,
        ticketCode: `WEB-TEST-MP-${ts}`,
        channel: "WEB",
        status: "PENDIENTE_VERIFICACION",
        shippingStatus: "PENDIENTE",
        customerName: "Cliente MP Rechazo Test",
        customerEmail: "mp.reject@matacosdeportes.com",
        shippingMethod: "RETIRO_LOCAL",
        shippingCost: 0,
        subtotalGross: 50000,
        discount: 0,
        total: 50000,
        items: {
          create: [
            {
              variantId: variant.id,
              quantity: 1,
              originalPrice: 50000,
              discount: 0,
              unitPrice: 50000,
              price: 50000,
              subtotal: 50000,
            },
          ],
        },
      },
    });

    const originalGet = Payment.prototype.get;
    const mockRejectedId = `TEST_G0_REJECT_${ts}`;
    Payment.prototype.get = async function () {
      return {
        id: mockRejectedId,
        status: "rejected",
        external_reference: sale.id,
        transaction_amount: 50000,
      } as unknown as Awaited<ReturnType<typeof originalGet>>;
    };

    try {
      const mpRes = await processMercadoPagoPayment(mockRejectedId, {
        shouldRevalidate: false,
        tx,
      });

      const updatedSale = await tx.sale.findUniqueOrThrow({ where: { id: sale.id } });
      const updatedVariant = await tx.productVariant.findUniqueOrThrow({
        where: { id: variant.id },
      });
      const movements = await tx.inventoryMovement.findMany({
        where: { variantId: variant.id },
      });

      assert(mpRes.success && mpRes.status === "rejected", "processMercadoPagoPayment procesa pago rejected");
      assert(
        updatedSale.status === "CANCELADA",
        "Pago MP rechazado sobre PENDIENTE_VERIFICACION cancela la venta",
        `Estado actual: ${updatedSale.status}`
      );
      assert(
        updatedVariant.stockReserved === 2,
        "Pago MP rechazado sobre PENDIENTE_VERIFICACION libera stockReserved (3 -> 2)",
        `Obtenido: ${updatedVariant.stockReserved}`
      );
      assert(
        updatedVariant.stockStore === 8 && updatedVariant.stockWarehouse === 4,
        "Pago MP rechazado mantiene stockStore (8) y stockWarehouse (4) intactos",
        `Store: ${updatedVariant.stockStore}, Warehouse: ${updatedVariant.stockWarehouse}`
      );
      assert(
        movements.length === 0,
        "Pago MP rechazado no crea movimientos físicos espurios"
      );
    } finally {
      Payment.prototype.get = originalGet;
    }
  });

  // 3. Cancelar venta COMPLETADA sigue restituyendo stock físico y registrando ANULACION_VENTA
  await runInRolledBackTx(async (tx) => {
    const { variant } = await createTestVariantInTx(tx, `comp-${ts}`, {
      stockStore: 6,
      stockWarehouse: 4,
      stockReserved: 1,
    });

    const sale = await tx.sale.create({
      data: {
        invoiceNumber: `WEB-TEST-COMP-${ts}`,
        ticketCode: `WEB-TEST-COMP-${ts}`,
        channel: "WEB",
        status: "COMPLETADA",
        shippingStatus: "EN_PREPARACION",
        customerName: "Cliente Completada Test",
        customerEmail: "comp.test@matacosdeportes.com",
        shippingMethod: "RETIRO_LOCAL",
        shippingCost: 0,
        subtotalGross: 100000,
        discount: 0,
        total: 100000,
        items: {
          create: [
            {
              variantId: variant.id,
              quantity: 2,
              originalPrice: 50000,
              discount: 0,
              unitPrice: 50000,
              price: 50000,
              subtotal: 100000,
            },
          ],
        },
      },
    });

    const cancelRes = await cancelWebOrderAction(
      {
        orderId: sale.id,
        reason: "Anulación de venta completada",
        operatorName: "Tester Grupo 0",
      },
      { tx }
    );

    const updatedSale = await tx.sale.findUniqueOrThrow({ where: { id: sale.id } });
    const updatedVariant = await tx.productVariant.findUniqueOrThrow({
      where: { id: variant.id },
    });
    const movements = await tx.inventoryMovement.findMany({
      where: { variantId: variant.id, type: "ANULACION_VENTA" },
    });

    assert(cancelRes.success, "cancelWebOrderAction responde éxito en COMPLETADA");
    assert(updatedSale.status === "CANCELADA", "Venta COMPLETADA pasa a CANCELADA");
    assert(
      updatedVariant.stockStore === 8,
      "Cancelar COMPLETADA restituye stockStore (+2 -> 8)",
      `Obtenido: ${updatedVariant.stockStore}`
    );
    assert(
      updatedVariant.stockReserved === 1,
      "Cancelar COMPLETADA no altera stockReserved de otras reservas (1)",
      `Obtenido: ${updatedVariant.stockReserved}`
    );
    assert(
      movements.length === 1 && movements[0]?.quantity === 2,
      "Cancelar COMPLETADA registra InventoryMovement tipo ANULACION_VENTA por +2 u."
    );
  });

  // 4. Cancelar venta en PENDIENTE_PAGO mantiene su comportamiento actual
  await runInRolledBackTx(async (tx) => {
    const { variant } = await createTestVariantInTx(tx, `pp-${ts}`, {
      stockStore: 10,
      stockWarehouse: 5,
      stockReserved: 2,
    });

    const sale = await tx.sale.create({
      data: {
        invoiceNumber: `WEB-TEST-PP-${ts}`,
        ticketCode: `WEB-TEST-PP-${ts}`,
        channel: "WEB",
        status: "PENDIENTE_PAGO",
        shippingStatus: "PENDIENTE",
        customerName: "Cliente PP Test",
        customerEmail: "pp.test@matacosdeportes.com",
        shippingMethod: "RETIRO_LOCAL",
        shippingCost: 0,
        subtotalGross: 50000,
        discount: 0,
        total: 50000,
        items: {
          create: [
            {
              variantId: variant.id,
              quantity: 1,
              originalPrice: 50000,
              discount: 0,
              unitPrice: 50000,
              price: 50000,
              subtotal: 50000,
            },
          ],
        },
      },
    });

    const cancelRes = await cancelWebOrderAction(
      {
        orderId: sale.id,
        reason: "Cancelación desde PENDIENTE_PAGO",
        operatorName: "Tester Grupo 0",
      },
      { tx }
    );

    const updatedVariant = await tx.productVariant.findUniqueOrThrow({
      where: { id: variant.id },
    });
    const movements = await tx.inventoryMovement.findMany({
      where: { variantId: variant.id },
    });

    assert(cancelRes.success, "cancelWebOrderAction responde éxito en PENDIENTE_PAGO");
    assert(
      updatedVariant.stockReserved === 1 && updatedVariant.stockStore === 10,
      "Cancelar PENDIENTE_PAGO libera stockReserved (2 -> 1) y deja stockStore en 10"
    );
    assert(movements.length === 0, "Cancelar PENDIENTE_PAGO no crea ANULACION_VENTA");
  });

  // 5. Atomicidad de stockReserved: piso en 0 si reserva < cantidad y decremento relativo
  for (const via of ["cancel", "mp"] as const) {
    for (const mode of ["low", "concurrent"] as const) {
      await runInRolledBackTx(async (tx) => {
        const tag = `${via}-${mode}-${ts}`;
        const stock = { stockStore: 7, stockWarehouse: 3, stockReserved: mode === "low" ? 1 : 3 };
        const { variant } = await createTestVariantInTx(tx, tag, stock);
        const item = { variantId: variant.id, quantity: 3, originalPrice: 50000, discount: 0, unitPrice: 50000, price: 50000, subtotal: 150000 };
        const sale = await tx.sale.create({
          data: {
            invoiceNumber: `WEB-TEST-AT-${tag}`, ticketCode: `WEB-TEST-AT-${tag}`, channel: "WEB",
            status: "PENDIENTE_PAGO", shippingStatus: "PENDIENTE", customerName: "Cliente Atomicidad",
            customerEmail: "at.test@matacosdeportes.com", shippingMethod: "RETIRO_LOCAL", shippingCost: 0,
            subtotalGross: 150000, discount: 0, total: 150000, items: { create: [item] },
          },
        });
        if (mode === "concurrent") {
          // Otra reserva concurrente (+4) confirmada antes de la cancelación
          await tx.productVariant.update({ where: { id: variant.id }, data: { stockReserved: { increment: 4 } } });
        }
        const originalGet = Payment.prototype.get;
        const originalWarn = console.warn;
        console.warn = () => undefined;
        let ok = false;
        try {
          Payment.prototype.get = async function () {
            return { id: `T_${tag}`, status: "rejected", external_reference: sale.id, transaction_amount: 150000 } as unknown as Awaited<ReturnType<typeof originalGet>>;
          };
          const res = via === "cancel"
            ? await cancelWebOrderAction({ orderId: sale.id, reason: "Test atomicidad", operatorName: "Tester" }, { tx })
            : await processMercadoPagoPayment(`T_${tag}`, { shouldRevalidate: false, tx });
          ok = res.success;
        } finally {
          Payment.prototype.get = originalGet;
          console.warn = originalWarn;
        }
        const v = await tx.productVariant.findUniqueOrThrow({ where: { id: variant.id } });
        const expected = mode === "low" ? 0 : 4;
        assert(ok && v.stockStore === 7 && v.stockWarehouse === 3, `[${via}/${mode}] sin excepción y stock físico intacto`);
        assert(v.stockReserved === expected, `[${via}/${mode}] stockReserved final = ${expected}`, `Obtenido: ${v.stockReserved}`);
      });
    }
  }

  const [salesAfter, movementsAfter] = await Promise.all([
    prisma.sale.count(),
    prisma.inventoryMovement.count(),
  ]);
  assert(
    salesBefore === salesAfter && movementsBefore === movementsAfter,
    "Aislamiento por rollback verificado (0 residuos en PostgreSQL)"
  );

  console.log(`\n📊 RESULTADO GRUPO 0: ${passed} pasadas | ${failed} fallidas`);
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
