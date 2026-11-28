import { prisma } from "../src/lib/prisma";
import { formatCurrency } from "../src/lib/utils";
import { seedDefaultShippingMethods } from "../src/server/services/shippingSeedService";

async function main(): Promise<void> {
  console.log("=================================================================");
  console.log("📦 SEED DE MÉTODOS DE ENVÍO CONFIGURABLES (RF-19)");
  console.log("=================================================================");

  try {
    const result = await seedDefaultShippingMethods();

    console.log("✅ Seed de envíos finalizado exitosamente.");
    console.log(`   - Métodos creados:   ${result.createdCount} (${result.createdSystemKeys.join(", ") || "ninguno"})`);
    console.log(`   - Métodos omitidos:  ${result.skippedCount} (${result.skippedSystemKeys.join(", ") || "ninguno"})`);
    console.log(`   - Precio cadetería:  ${formatCurrency(result.cadeteriaPriceUsed)}`);
    console.log("=================================================================\n");
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`❌ Error al sembrar métodos de envío: ${message}`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main();
