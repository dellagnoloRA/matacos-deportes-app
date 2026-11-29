/**
 * Script de auditoría SOLO LECTURA (sin modificar datos):
 * Lista las ventas WEB en estado CANCELADA desde el 2026-11-18 que pasaron
 * por PENDIENTE_VERIFICACION (o fueron canceladas sin pago aprobado pero con
 * indicios de inflación de stockStore o reserva retenida en stockReserved).
 *
 * Uso: pnpm tsx scripts/audit-web-cancellations-stock.ts
 */
import { prisma } from "../src/lib/prisma";

const AUDIT_SINCE_ISO = "2026-11-18T00:00:00.000-03:00";

async function main() {
  const sinceDate = new Date(AUDIT_SINCE_ISO);

  console.log("================================================================================");
  console.log("🔍 AUDITORÍA SOLO LECTURA — CANCELACIONES WEB Y STOCK DESDE 2026-11-18");
  console.log("================================================================================\n");
  console.log(`Ventana consultada: createdAt >= ${sinceDate.toISOString()} (America/Argentina/Buenos_Aires 2026-11-18 00:00)\n`);

  const cancelledWebSales = await prisma.sale.findMany({
    where: {
      channel: "WEB",
      status: "CANCELADA",
      createdAt: { gte: sinceDate },
    },
    include: {
      items: {
        include: {
          variant: {
            select: {
              id: true,
              sku: true,
              size: true,
              color: true,
              stockStore: true,
              stockWarehouse: true,
              stockReserved: true,
              product: { select: { name: true } },
            },
          },
        },
      },
      payments: {
        select: {
          id: true,
          method: true,
          amount: true,
          referenceCode: true,
          transferProofUrl: true,
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  // También consultar ventas WEB aún en PENDIENTE_VERIFICACION desde 2026-11-18
  // para visibilizar reservas que pudieran haber quedado abiertas ante rechazos de MP.
  const pendingVerificationSales = await prisma.sale.findMany({
    where: {
      channel: "WEB",
      status: "PENDIENTE_VERIFICACION",
      createdAt: { gte: sinceDate },
    },
    include: {
      items: {
        include: {
          variant: {
            select: {
              id: true,
              sku: true,
              stockStore: true,
              stockWarehouse: true,
              stockReserved: true,
              product: { select: { name: true } },
            },
          },
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  console.log(`Total ventas WEB CANCELADA desde 2026-11-18: ${cancelledWebSales.length}`);
  console.log(`Total ventas WEB todavía en PENDIENTE_VERIFICACION desde 2026-11-18: ${pendingVerificationSales.length}\n`);

  if (cancelledWebSales.length === 0) {
    console.log("✅ No se encontraron ventas WEB en estado CANCELADA desde el 2026-11-18.\n");
  } else {
    let totalSuspectedInflatedUnits = 0;
    let totalSuspectedStuckReservedUnits = 0;
    let suspectedSalesCount = 0;

    for (const sale of cancelledWebSales) {
      const orderCode = sale.invoiceNumber || sale.ticketCode || sale.id;
      const shortId = sale.id.slice(0, 8);

      // Buscar movimientos de inventario vinculados a esta orden
      const relatedMovements = await prisma.inventoryMovement.findMany({
        where: {
          OR: [
            { reason: { contains: orderCode } },
            { reason: { contains: shortId } },
          ],
        },
        select: {
          id: true,
          variantId: true,
          type: true,
          quantity: true,
          location: true,
          reason: true,
          createdAt: true,
        },
        orderBy: { createdAt: "asc" },
      });

      const hadPhysicalDeduction = relatedMovements.some(
        (m) => m.type === "VENTA_WEB" || m.type === "VENTA_WEB_RESCATADA"
      );
      const cancellationRestockMovements = relatedMovements.filter(
        (m) => m.type === "ANULACION_VENTA"
      );
      const hadAutoExpiration = relatedMovements.some(
        (m) => m.type === "RESERVA_EXPIRADA"
      );

      // Heurística de paso por PENDIENTE_VERIFICACION:
      // - Todas las órdenes creadas por createGuestOrder desde el cambio RF-17 nacen en PENDIENTE_VERIFICACION
      // - O tienen comprobante de transferencia / conciliación / cancelación manual sin VENTA_WEB previa
      const passedThroughPendingVerification =
        Boolean(sale.transferProofUploadedAt) ||
        Boolean(sale.reconciledAt) ||
        (sale.notes?.includes("[CANCELACIÓN]") && !hadPhysicalDeduction) ||
        (!hadPhysicalDeduction && !hadAutoExpiration);

      const totalQty = sale.items.reduce((acc, it) => acc + it.quantity, 0);
      const inflatedByCancelAction =
        !hadPhysicalDeduction && cancellationRestockMovements.length > 0;

      if (passedThroughPendingVerification) {
        suspectedSalesCount++;
        if (inflatedByCancelAction) {
          totalSuspectedInflatedUnits += cancellationRestockMovements.reduce(
            (acc, m) => acc + m.quantity,
            0
          );
          totalSuspectedStuckReservedUnits += totalQty;
        }
      }

      console.log(`--------------------------------------------------------------------------------`);
      console.log(`Orden: ${orderCode} (ID: ${sale.id})`);
      console.log(`  Fecha creación: ${sale.createdAt.toISOString()} | Actualizada: ${sale.updatedAt.toISOString()}`);
      console.log(`  Cliente: ${sale.customerName ?? "-"} | Total: $ ${Number(sale.total).toFixed(2)}`);
      console.log(`  Pasó por PENDIENTE_VERIFICACION (estimado): ${passedThroughPendingVerification ? "SÍ" : "NO"}`);
      console.log(`  Tuvo movimiento VENTA_WEB previo: ${hadPhysicalDeduction ? "SÍ" : "NO"}`);
      console.log(`  Tuvo movimiento ANULACION_VENTA: ${cancellationRestockMovements.length > 0 ? `SÍ (${cancellationRestockMovements.length})` : "NO"}`);
      console.log(`  Riesgo detectado: ${
        inflatedByCancelAction
          ? "⚠️ POSIBLE STOCK INFLADO EN stockStore + RESERVA RETENIDA EN stockReserved (cancelada desde PENDIENTE_VERIFICACION vía cancelWebOrderAction)"
          : "Sin indicio de restitución duplicada en stockStore"
      }`);
      if (sale.notes) {
        console.log(`  Notas: ${sale.notes}`);
      }
      console.log(`  Ítems (${sale.items.length}, total ${totalQty} u.):`);
      for (const item of sale.items) {
        console.log(
          `    - ${item.quantity}x ${item.variant.product.name} [${item.variant.sku}] (${item.variant.size}/${item.variant.color}) ` +
            `| Stock actual -> Salón: ${item.variant.stockStore}, Depósito: ${item.variant.stockWarehouse}, Reservado: ${item.variant.stockReserved}`
        );
      }
      if (relatedMovements.length > 0) {
        console.log(`  Movimientos de inventario asociados:`);
        for (const m of relatedMovements) {
          console.log(
            `    • [${m.type}] qty=${m.quantity} loc=${m.location ?? "-"} (${m.createdAt.toISOString()}) — ${m.reason ?? ""}`
          );
        }
      }
    }

    console.log(`\n================================================================================`);
    console.log(`📊 RESUMEN AUDITORÍA CANCELACIONES WEB (desde 2026-11-18)`);
    console.log(`  • Ventas WEB CANCELADA analizadas: ${cancelledWebSales.length}`);
    console.log(`  • Ventas que pasaron por PENDIENTE_VERIFICACION (estimado): ${suspectedSalesCount}`);
    console.log(`  • Unidades potencialmente infladas en stockStore: ${totalSuspectedInflatedUnits}`);
    console.log(`  • Unidades potencialmente retenidas en stockReserved: ${totalSuspectedStuckReservedUnits}`);
    console.log(`================================================================================\n`);
  }

  if (pendingVerificationSales.length > 0) {
    console.log(`ℹ️  Ventas WEB actualmente en PENDIENTE_VERIFICACION desde 2026-11-18 (${pendingVerificationSales.length}):`);
    for (const sale of pendingVerificationSales) {
      const orderCode = sale.invoiceNumber || sale.ticketCode || sale.id;
      const totalQty = sale.items.reduce((acc, it) => acc + it.quantity, 0);
      console.log(
        `  - ${orderCode} (${sale.createdAt.toISOString()}) | ${totalQty} u. | Cliente: ${sale.customerName ?? "-"}`
      );
      for (const item of sale.items) {
        console.log(
          `      • ${item.quantity}x ${item.variant.product.name} [${item.variant.sku}] (Salón: ${item.variant.stockStore}, Depósito: ${item.variant.stockWarehouse}, Reservado: ${item.variant.stockReserved})`
        );
      }
    }
    console.log("");
  }

  console.log("✅ Auditoría finalizada (modo solo lectura; no se modificó ningún dato).");
}

main()
  .catch((err) => {
    console.error("Error fatal en auditoría:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
