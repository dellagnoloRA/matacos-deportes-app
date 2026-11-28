import { prisma } from "../src/lib/prisma";
import {
  GEOREF_LOCALITIES_CSV_URL,
  GEOREF_PROVINCES_CSV_URL,
  syncGeorefCatalog,
} from "../src/server/services/georefSyncService";

function printHelp(): void {
  console.log(`
Sincronización del Catálogo Territorial Oficial (Georef 2.1) — Matacos Deportes

Uso:
  pnpm georef:sync [--force] [--help]

Opciones:
  --force   Omite la protección contra descargas incompletas (< 90% de las
            provincias o localidades activas actualmente en la base de datos).
            Usar únicamente cuando una reducción drástica del catálogo sea
            intencional.
  --help, -h
            Muestra esta ayuda y finaliza sin modificar la base de datos.

Fuentes oficiales (Georef 2.1):
  - Provincias:  ${GEOREF_PROVINCES_CSV_URL}
  - Localidades: ${GEOREF_LOCALITIES_CSV_URL}

Comportamiento:
  - Operación idempotente en una única transacción atómica.
  - Los registros que ya no figuren en la descarga se marcan con active = false
    (baja lógica); nunca se eliminan físicamente.
  - Si la descarga falla, viene vacía o contiene menos del 90% de las filas
    activas actuales (sin --force), el proceso aborta sin modificar nada.
`);
}

function formatBuenosAiresDate(date: Date): string {
  return new Intl.DateTimeFormat("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    dateStyle: "short",
    timeStyle: "medium",
  }).format(date);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (args.includes("--help") || args.includes("-h")) {
    printHelp();
    return;
  }

  const allowedFlags = new Set(["--force"]);
  const unknownFlags = args.filter((arg) => !allowedFlags.has(arg));
  if (unknownFlags.length > 0) {
    console.error(`Opciones desconocidas: ${unknownFlags.join(", ")}`);
    printHelp();
    process.exitCode = 1;
    return;
  }

  const force = args.includes("--force");

  console.log("=================================================================");
  console.log("🌎 SINCRONIZACIÓN CATÁLOGO TERRITORIAL OFICIAL (GEOREF 2.1)");
  console.log("=================================================================");
  if (force) {
    console.log("⚠️  Modo --force habilitado: se omite el umbral de seguridad del 90%.");
  }

  try {
    const result = await syncGeorefCatalog({ force });

    console.log("✅ Sincronización completada exitosamente.");
    console.log(`   - Fecha (AR):               ${formatBuenosAiresDate(result.syncedAt)}`);
    console.log(`   - Duración total:           ${result.durationMs} ms`);
    console.log(`   - Provincias procesadas:    ${result.provincesProcessed}`);
    console.log(`   - Localidades procesadas:   ${result.localitiesProcessed}`);
    console.log(`   - Provincias activas:       ${result.provincesActiveAfter}`);
    console.log(`   - Localidades activas:      ${result.localitiesActiveAfter}`);
    console.log(`   - Provincias desactivadas:  ${result.provincesDeactivated}`);
    console.log(`   - Localidades desactivadas: ${result.localitiesDeactivated}`);
    console.log("=================================================================\n");
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`❌ Error en sincronización Georef: ${message}`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main();
