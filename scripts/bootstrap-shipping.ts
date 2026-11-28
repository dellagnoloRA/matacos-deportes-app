import { prisma } from "../src/lib/prisma";
import { DEFAULT_BOOTSTRAP_FETCH_TIMEOUT_MS } from "../src/server/services/georefSyncService";
import { bootstrapGeorefAndShipping } from "../src/server/services/shippingSeedService";

function printHelp(): void {
  console.log(`
Inicialización de Catálogo Territorial (Georef 2.1) y Métodos de Envío — Matacos Deportes

Uso:
  node dist/bootstrap/scripts/bootstrap-shipping.js [--help]
  pnpm bootstrap:shipping [--help]

Variables de entorno:
  GEOREF_BOOTSTRAP_TIMEOUT_MS   Tiempo límite en ms para la descarga inicial de Georef 2.1
                                (por defecto: ${DEFAULT_BOOTSTRAP_FETCH_TIMEOUT_MS} ms).

Comportamiento:
  - Si el catálogo Georef está vacío: intenta descargar desde Georef 2.1 con tiempo
    límite corto; si no hay internet o falla, carga la copia oficial guardada en
    prisma/data/georef/ y deja una [ADVERTENCIA] en el log.
  - Si el catálogo Georef ya tiene datos: no realiza ninguna llamada externa.
  - Luego siembra los métodos de envío por defecto por systemKey (solo crea si faltan).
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

  if (args.length > 0) {
    console.error(`Opciones desconocidas: ${args.join(", ")}`);
    printHelp();
    process.exitCode = 1;
    return;
  }

  const startedAt = Date.now();
  try {
    const { georef, shipping } = await bootstrapGeorefAndShipping({
      logger: {
        info: (msg) => console.log(`==> [Matacos POS] ${msg}`),
        warn: (msg) => console.warn(`==> [Matacos POS] ${msg}`),
      },
    });

    if (georef.source === "skipped") {
      console.log(
        `==> [Matacos POS] Catálogo Georef ya poblado (${georef.existingProvincesCount} provincias, ${georef.existingLocalitiesCount} localidades). Sin llamadas externas.`
      );
    } else if (georef.source === "remote") {
      console.log(
        `==> [Matacos POS] Catálogo Georef 2.1 descargado e importado (${georef.result.provincesActiveAfter} provincias, ${georef.result.localitiesActiveAfter} localidades, ${georef.result.durationMs} ms, ${formatBuenosAiresDate(georef.result.syncedAt)}).`
      );
    } else {
      console.log(
        `==> [Matacos POS] Catálogo Georef cargado desde copia oficial local (${georef.result.provincesActiveAfter} provincias, ${georef.result.localitiesActiveAfter} localidades, copia: ${georef.snapshotDownloadedAt ?? "sin fecha"}, ${georef.result.durationMs} ms).`
      );
    }

    console.log(
      `==> [Matacos POS] Métodos de envío verificados: creados=${shipping.createdCount} (${shipping.createdSystemKeys.join(", ") || "ninguno"}), omitidos=${shipping.skippedCount} (${shipping.skippedSystemKeys.join(", ") || "ninguno"}). Tiempo total: ${Date.now() - startedAt} ms.`
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `==> [Matacos POS] [ERROR] Falló la inicialización de Georef/envíos: ${message}`
    );
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main();
