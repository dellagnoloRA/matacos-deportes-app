import crypto from "crypto";
import { execFileSync, execSync } from "child_process";
import fs from "fs/promises";
import os from "os";
import path from "path";
import type { Prisma } from "@prisma/client";
import { prisma } from "../src/lib/prisma";
import {
  DEFAULT_BOOTSTRAP_FETCH_TIMEOUT_MS,
  DEFAULT_GEOREF_SNAPSHOT_DIR,
  GEOREF_LOCALITIES_CSV_URL,
  GEOREF_PROVINCES_CSV_URL,
  parseGeorefLocalitiesCsv,
  parseGeorefProvincesCsv,
  readGeorefSnapshotMetadata,
  syncGeorefCatalogFromCsv,
  syncGeorefCatalogFromLocalFiles,
  type GeorefCsvFetcher,
} from "../src/server/services/georefSyncService";
import {
  FORMOSA_CAPITAL_LOCALITY_ID,
  FORMOSA_PROVINCE_ID,
  SHIPPING_SYSTEM_KEYS,
  bootstrapGeorefAndShipping,
} from "../src/server/services/shippingSeedService";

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

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function removeCsvDataRowsById(csvContent: string, idsToRemove: Set<string>): string {
  const lines = csvContent.trim().split(/\r?\n/);
  const headerLine = lines[0]!;
  const headers = headerLine.split(",");
  const idIndex = headers.indexOf("id");
  if (idIndex === -1) {
    throw new Error("El CSV de prueba no contiene columna 'id'");
  }
  const kept = lines.filter((line, idx) => {
    if (idx === 0) return true;
    const cols = line.split(",");
    return !idsToRemove.has(cols[idIndex] ?? "");
  });
  return `${kept.join("\n")}\n`;
}

async function collectJsFilesRecursively(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectJsFilesRecursively(fullPath)));
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      files.push(fullPath);
    }
  }
  return files;
}

async function emptyGeorefAndShippingInTx(tx: Prisma.TransactionClient): Promise<void> {
  // Desacoplar temporalmente cualquier referencia en esta tx (que siempre hace rollback)
  await tx.sale.updateMany({
    data: {
      shippingMethodId: null,
      shippingProvinceId: null,
      shippingLocalityId: null,
    },
  });
  await tx.shippingZoneEntry.deleteMany({});
  await tx.shippingMethod.deleteMany({});
  await tx.georefLocality.deleteMany({});
  await tx.georefProvince.deleteMany({});
}

async function runRf19ShippingBootstrapTests() {
  console.log("=================================================================");
  console.log("🧪 SUITE DE PRUEBAS RF-19 (PARTE 2b): ARRANQUE, RESPALDO CSV Y SEED");
  console.log("=================================================================\n");

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, testName: string, detail?: string) {
    if (condition) {
      console.log(`✅ [PASS] ${testName}`);
      passed++;
    } else {
      console.error(`❌ [FAIL] ${testName}`);
      if (detail) {
        console.error(`   Detalle: ${detail}`);
      }
      failed++;
    }
  }

  const fixturesDir = path.join(process.cwd(), "scripts", "fixtures");
  const fixtureProvincesCsv = await fs.readFile(
    path.join(fixturesDir, "georef-provincias.sample.csv"),
    "utf-8"
  );
  const fixtureLocalitiesCsv = await fs.readFile(
    path.join(fixturesDir, "georef-localidades.sample.csv"),
    "utf-8"
  );

  // Snapshot previo de BD para verificar aislamiento absoluto al finalizar
  const [
    salesBefore,
    methodsBefore,
    zoneEntriesBefore,
    provincesBefore,
    localitiesBefore,
  ] = await Promise.all([
    prisma.sale.count(),
    prisma.shippingMethod.count(),
    prisma.shippingZoneEntry.count(),
    prisma.georefProvince.count(),
    prisma.georefLocality.count(),
  ]);

  const tempDirsToCleanup: string[] = [];

  try {
    // =========================================================================
    // 1. COPIA OFICIAL DE CSV GEOREF 2.1 EN EL REPO + METADATA Y SHA-256
    // =========================================================================
    console.log("--- 1. Copia local oficial de Georef 2.1, fecha documentada y SHA-256 ---");

    const snapshotDir = DEFAULT_GEOREF_SNAPSHOT_DIR;
    const provPath = path.join(snapshotDir, "provincias.csv");
    const locPath = path.join(snapshotDir, "localidades.csv");
    const metaPath = path.join(snapshotDir, "metadata.json");

    const [provRawBuf, locRawBuf, metadata] = await Promise.all([
      fs.readFile(provPath),
      fs.readFile(locPath),
      readGeorefSnapshotMetadata(snapshotDir),
    ]);

    const provActualSha = sha256Buffer(provRawBuf);
    const locActualSha = sha256Buffer(locRawBuf);

    assert(
      metadata !== null &&
        typeof metadata.downloadedAt === "string" &&
        !Number.isNaN(Date.parse(metadata.downloadedAt)) &&
        metadata.provincesUrl === GEOREF_PROVINCES_CSV_URL &&
        metadata.localitiesUrl === GEOREF_LOCALITIES_CSV_URL &&
        metadata.provincesSha256 === provActualSha &&
        metadata.localitiesSha256 === locActualSha,
      "metadata.json existe, documenta fecha de descarga válida y sus SHA-256 coinciden con los bytes crudos de los CSV",
      JSON.stringify({ metadata, provActualSha, locActualSha, metaPath })
    );

    const parsedProvinces = parseGeorefProvincesCsv(provRawBuf.toString("utf-8"));
    const parsedProvinceIds = new Set(parsedProvinces.map((p) => p.id));
    const parsedLocalities = parseGeorefLocalitiesCsv(
      locRawBuf.toString("utf-8"),
      parsedProvinceIds
    );

    const hasFormosaProv = parsedProvinces.some(
      (p) => p.id === FORMOSA_PROVINCE_ID && p.name === "Formosa"
    );
    const hasFormosaCap = parsedLocalities.some(
      (l) =>
        l.id === FORMOSA_CAPITAL_LOCALITY_ID &&
        l.provinceId === FORMOSA_PROVINCE_ID &&
        l.name === "Formosa"
    );
    const hasClorinda = parsedLocalities.some(
      (l) =>
        l.id === "34049010" &&
        l.provinceId === FORMOSA_PROVINCE_ID &&
        l.name === "Clorinda"
    );

    assert(
      parsedProvinces.length === 24 &&
        parsedLocalities.length >= 3000 &&
        metadata?.provincesCount === parsedProvinces.length &&
        metadata?.localitiesCount === parsedLocalities.length &&
        hasFormosaProv &&
        hasFormosaCap &&
        hasClorinda,
      "CSV oficiales guardados parsean correctamente (24 provincias, >=3000 localidades, Formosa 34, 34014020 y Clorinda 34049010)",
      JSON.stringify({
        provinces: parsedProvinces.length,
        localities: parsedLocalities.length,
        hasFormosaProv,
        hasFormosaCap,
        hasClorinda,
      })
    );

    // =========================================================================
    // 2. CARGA DESDE COPIA LOCAL RESPETA 90%, ABORTO ATÓMICO Y BAJA LÓGICA
    // =========================================================================
    console.log("\n--- 2. syncGeorefCatalogFromLocalFiles: 90%, aborto atómico y baja lógica ---");

    const tmpFixtureSnapshot = await fs.mkdtemp(
      path.join(os.tmpdir(), "matacos-georef-fixture-")
    );
    tempDirsToCleanup.push(tmpFixtureSnapshot);
    await fs.writeFile(
      path.join(tmpFixtureSnapshot, "provincias.csv"),
      fixtureProvincesCsv,
      "utf-8"
    );
    await fs.writeFile(
      path.join(tmpFixtureSnapshot, "localidades.csv"),
      fixtureLocalitiesCsv,
      "utf-8"
    );
    await fs.writeFile(
      path.join(tmpFixtureSnapshot, "metadata.json"),
      JSON.stringify({
        source: "Fixture de prueba Georef 2.1",
        downloadedAt: "2026-11-28T20:00:00-03:00",
        provincesUrl: GEOREF_PROVINCES_CSV_URL,
        localitiesUrl: GEOREF_LOCALITIES_CSV_URL,
        provincesCount: 10,
        localitiesCount: 10,
      }),
      "utf-8"
    );

    // Directorio temporal con < 90% de localidades (elimina 2 de 10 = 80%)
    const tmpBelow90Dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "matacos-georef-below90-")
    );
    tempDirsToCleanup.push(tmpBelow90Dir);
    await fs.writeFile(
      path.join(tmpBelow90Dir, "provincias.csv"),
      fixtureProvincesCsv,
      "utf-8"
    );
    await fs.writeFile(
      path.join(tmpBelow90Dir, "localidades.csv"),
      removeCsvDataRowsById(fixtureLocalitiesCsv, new Set(["34056030", "34049010"])),
      "utf-8"
    );

    // Directorio temporal con 90% exacto (elimina 1 de 10 = 90%, baja lógica permitida)
    const tmpSoftDeleteDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "matacos-georef-softdel-")
    );
    tempDirsToCleanup.push(tmpSoftDeleteDir);
    await fs.writeFile(
      path.join(tmpSoftDeleteDir, "provincias.csv"),
      fixtureProvincesCsv,
      "utf-8"
    );
    await fs.writeFile(
      path.join(tmpSoftDeleteDir, "localidades.csv"),
      removeCsvDataRowsById(fixtureLocalitiesCsv, new Set(["34056030"])),
      "utf-8"
    );

    // Directorio temporal con CSV corrupto
    const tmpCorruptDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "matacos-georef-corrupt-")
    );
    tempDirsToCleanup.push(tmpCorruptDir);
    await fs.writeFile(
      path.join(tmpCorruptDir, "provincias.csv"),
      fixtureProvincesCsv,
      "utf-8"
    );
    await fs.writeFile(
      path.join(tmpCorruptDir, "localidades.csv"),
      'id,nombre,categoria\n"unclosed',
      "utf-8"
    );

    await runInRolledBackTx(async (tx) => {
      await emptyGeorefAndShippingInTx(tx);

      // 2a. Carga inicial desde copia local
      const firstLocal = await syncGeorefCatalogFromLocalFiles({
        tx,
        snapshotDir: tmpFixtureSnapshot,
      });

      assert(
        firstLocal.provincesActiveAfter === 10 &&
          firstLocal.localitiesActiveAfter === 10 &&
          firstLocal.provincesDeactivated === 0 &&
          firstLocal.localitiesDeactivated === 0,
        "syncGeorefCatalogFromLocalFiles puebla el catálogo vacío correctamente",
        JSON.stringify(firstLocal)
      );

      // 2b. Protección del 90%: copia local con 80% aborta atómicamente sin cambiar nada
      let guard90Error = "";
      try {
        await syncGeorefCatalogFromLocalFiles({
          tx,
          snapshotDir: tmpBelow90Dir,
        });
      } catch (err: unknown) {
        guard90Error = err instanceof Error ? err.message : String(err);
      }
      const activeLocsAfterGuard = await tx.georefLocality.count({
        where: { active: true },
      });

      assert(
        guard90Error.includes("90%") && activeLocsAfterGuard === 10,
        "syncGeorefCatalogFromLocalFiles respeta la protección del 90% y aborta sin modificar el catálogo",
        JSON.stringify({ guard90Error, activeLocsAfterGuard })
      );

      // 2c. CSV corrupto aborta atómicamente sin modificar nada
      let corruptError = "";
      try {
        await syncGeorefCatalogFromLocalFiles({
          tx,
          snapshotDir: tmpCorruptDir,
        });
      } catch (err: unknown) {
        corruptError = err instanceof Error ? err.message : String(err);
      }
      const activeLocsAfterCorrupt = await tx.georefLocality.count({
        where: { active: true },
      });

      assert(
        corruptError.length > 0 && activeLocsAfterCorrupt === 10,
        "syncGeorefCatalogFromLocalFiles aborta atómicamente ante CSV inválido sin alterar datos",
        JSON.stringify({ corruptError, activeLocsAfterCorrupt })
      );

      // 2d. Baja lógica (9/10 = 90%): desactiva sin borrar físicamente
      const softDelRes = await syncGeorefCatalogFromLocalFiles({
        tx,
        snapshotDir: tmpSoftDeleteDir,
      });
      const piraneAfter = await tx.georefLocality.findUnique({
        where: { id: "34056030" },
      });

      assert(
        softDelRes.localitiesDeactivated === 1 &&
          softDelRes.localitiesActiveAfter === 9 &&
          piraneAfter !== null &&
          piraneAfter.active === false,
        "syncGeorefCatalogFromLocalFiles aplica baja lógica (active=false) sin borrado físico",
        JSON.stringify({ softDelRes, piraneAfter })
      );
    });

    // =========================================================================
    // 3. ORQUESTACIÓN DE ARRANQUE: ONLINE, OFFLINE, TIMEOUT Y YA POBLADO
    // =========================================================================
    console.log("\n--- 3. bootstrapGeorefAndShipping: online, offline, timeout y skip ---");

    assert(
      DEFAULT_BOOTSTRAP_FETCH_TIMEOUT_MS === 8_000,
      "Tiempo límite de arranque por defecto para Georef es 8000 ms",
      `Valor actual: ${DEFAULT_BOOTSTRAP_FETCH_TIMEOUT_MS}`
    );

    // 3a. Base vacía + Georef online disponible -> descarga remota, sin [ADVERTENCIA], siembra 2 métodos
    await runInRolledBackTx(async (tx) => {
      await emptyGeorefAndShippingInTx(tx);
      const warnings: string[] = [];
      let fetcherCalls = 0;

      const okFetcher: GeorefCsvFetcher = async (url) => {
        fetcherCalls++;
        const text = url.includes("provincias")
          ? fixtureProvincesCsv
          : fixtureLocalitiesCsv;
        return {
          ok: true,
          status: 200,
          statusText: "OK",
          text: async () => text,
        };
      };

      const res = await bootstrapGeorefAndShipping({
        tx,
        fetcher: okFetcher,
        snapshotDir: tmpFixtureSnapshot,
        logger: {
          info: () => {},
          warn: (msg) => warnings.push(msg),
        },
      });

      assert(
        res.georef.source === "remote" &&
          fetcherCalls === 2 &&
          warnings.length === 0 &&
          res.shipping.createdCount === 2 &&
          res.shipping.skippedCount === 0,
        "Base vacía + Georef disponible: descarga remota, sin [ADVERTENCIA], y siembra ambos métodos",
        JSON.stringify({ res, fetcherCalls, warnings })
      );
    });

    // 3b. Base vacía + sin internet -> fallback a copia local + [ADVERTENCIA] + siembra 2 métodos
    await runInRolledBackTx(async (tx) => {
      await emptyGeorefAndShippingInTx(tx);
      const warnings: string[] = [];
      let fetcherCalls = 0;

      const offlineFetcher: GeorefCsvFetcher = async () => {
        fetcherCalls++;
        throw new Error("ENOTFOUND apis.datos.gob.ar");
      };

      const res = await bootstrapGeorefAndShipping({
        tx,
        fetcher: offlineFetcher,
        snapshotDir: tmpFixtureSnapshot,
        logger: {
          info: () => {},
          warn: (msg) => warnings.push(msg),
        },
      });

      const hasWarningTag = warnings.some(
        (w) =>
          w.includes("[ADVERTENCIA]") &&
          w.includes("2026-11-28T20:00:00-03:00")
      );

      assert(
        res.georef.source === "local_snapshot" &&
          fetcherCalls >= 1 &&
          hasWarningTag &&
          res.shipping.createdCount === 2 &&
          res.shipping.skippedCount === 0,
        "Base vacía + sin internet: carga copia local, deja [ADVERTENCIA] con fecha del respaldo y siembra ambos métodos",
        JSON.stringify({ res, fetcherCalls, warnings })
      );
    });

    // 3c. Base vacía + timeout corto excedido -> fallback a copia local + [ADVERTENCIA]
    await runInRolledBackTx(async (tx) => {
      await emptyGeorefAndShippingInTx(tx);
      const warnings: string[] = [];

      const slowFetcher: GeorefCsvFetcher = async (_url, init) => {
        return new Promise((_resolve, reject) => {
          const keepAliveTimer = setTimeout(() => {
            reject(new Error("El mock lento no fue cancelado por timeout"));
          }, 10_000);

          const onAbort = () => {
            clearTimeout(keepAliveTimer);
            const err = new Error("The operation was aborted due to timeout");
            err.name = "TimeoutError";
            reject(err);
          };
          if (init?.signal?.aborted) {
            onAbort();
            return;
          }
          init?.signal?.addEventListener("abort", onAbort, { once: true });
        });
      };

      const started = Date.now();
      const res = await bootstrapGeorefAndShipping({
        tx,
        fetcher: slowFetcher,
        fetchTimeoutMs: 120,
        snapshotDir: tmpFixtureSnapshot,
        logger: {
          info: () => {},
          warn: (msg) => warnings.push(msg),
        },
      });
      const elapsedMs = Date.now() - started;

      assert(
        res.georef.source === "local_snapshot" &&
          elapsedMs < 3000 &&
          warnings.some((w) => w.includes("[ADVERTENCIA]")) &&
          res.shipping.createdCount === 2,
        "Base vacía + Georef lento: respeta el timeout corto, hace fallback local con [ADVERTENCIA] y siembra métodos",
        JSON.stringify({ res, elapsedMs, warnings })
      );
    });

    // 3d. Catálogo YA poblado -> NO hace ninguna llamada externa; solo crea método faltante si falta
    await runInRolledBackTx(async (tx) => {
      await emptyGeorefAndShippingInTx(tx);
      await syncGeorefCatalogFromCsv(fixtureProvincesCsv, fixtureLocalitiesCsv, {
        tx,
      });

      const warnings: string[] = [];
      let fetcherCalls = 0;
      const forbiddenFetcher: GeorefCsvFetcher = async () => {
        fetcherCalls++;
        throw new Error("NO debería haberse llamado a Georef cuando ya hay datos");
      };

      // Primera corrida: catálogo ya tiene datos, métodos aún no existen -> 0 llamadas a Georef, crea 2 métodos
      const firstRun = await bootstrapGeorefAndShipping({
        tx,
        fetcher: forbiddenFetcher,
        snapshotDir: tmpFixtureSnapshot,
        logger: {
          info: () => {},
          warn: (msg) => warnings.push(msg),
        },
      });

      // Segunda corrida: catálogo y métodos ya existen -> 0 llamadas a Georef, omite los 2 métodos
      const secondRun = await bootstrapGeorefAndShipping({
        tx,
        fetcher: forbiddenFetcher,
        snapshotDir: tmpFixtureSnapshot,
        logger: {
          info: () => {},
          warn: (msg) => warnings.push(msg),
        },
      });

      // Borrar solo uno (RETIRO_LOCAL) y volver a correr -> crea solo el faltante
      await tx.shippingMethod.delete({
        where: { systemKey: SHIPPING_SYSTEM_KEYS.RETIRO_LOCAL },
      });
      const thirdRun = await bootstrapGeorefAndShipping({
        tx,
        fetcher: forbiddenFetcher,
        snapshotDir: tmpFixtureSnapshot,
        logger: {
          info: () => {},
          warn: (msg) => warnings.push(msg),
        },
      });

      assert(
        fetcherCalls === 0 &&
          warnings.length === 0 &&
          firstRun.georef.source === "skipped" &&
          firstRun.shipping.createdCount === 2 &&
          secondRun.georef.source === "skipped" &&
          secondRun.shipping.createdCount === 0 &&
          secondRun.shipping.skippedCount === 2 &&
          thirdRun.georef.source === "skipped" &&
          thirdRun.shipping.createdCount === 1 &&
          thirdRun.shipping.createdSystemKeys[0] === SHIPPING_SYSTEM_KEYS.RETIRO_LOCAL &&
          thirdRun.shipping.skippedCount === 1,
        "Con catálogo ya poblado: 0 llamadas externas, sin [ADVERTENCIA], y siembra solo los métodos faltantes por systemKey",
        JSON.stringify({ fetcherCalls, warnings, firstRun, secondRun, thirdRun })
      );
    });

    // =========================================================================
    // 4. COMPILACIÓN CON tsconfig.bootstrap.json, SIN ALIAS @/ Y EJECUCIÓN CON NODE
    // =========================================================================
    console.log("\n--- 4. Build dist/bootstrap (sin @/), ejecución con node y entrypoint ---");

    execSync("pnpm bootstrap:build", {
      cwd: process.cwd(),
      stdio: "pipe",
      encoding: "utf-8",
    });

    const distBootstrapDir = path.join(process.cwd(), "dist", "bootstrap");
    const compiledEntryPath = path.join(
      distBootstrapDir,
      "scripts",
      "bootstrap-shipping.js"
    );

    const jsFiles = await collectJsFilesRecursively(distBootstrapDir);
    const filesWithAlias: string[] = [];
    for (const file of jsFiles) {
      const content = await fs.readFile(file, "utf-8");
      if (
        /require\(\s*["']@\//.test(content) ||
        /from\s+["']@\//.test(content)
      ) {
        filesWithAlias.push(path.relative(process.cwd(), file));
      }
    }

    assert(
      jsFiles.length >= 4 && filesWithAlias.length === 0,
      "dist/bootstrap/ contiene JS compilado sin ningún require(\"@/...\") ni import con alias",
      JSON.stringify({ jsFilesCount: jsFiles.length, filesWithAlias })
    );

    // Ejecutar el JS compilado directamente con `node` fuera de Next (--help)
    const helpOutput = execFileSync(process.execPath, [compiledEntryPath, "--help"], {
      cwd: process.cwd(),
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    });

    assert(
      helpOutput.includes("GEOREF_BOOTSTRAP_TIMEOUT_MS") &&
        helpOutput.includes("bootstrap-shipping"),
      "El JS compilado se ejecuta directamente con `node` fuera de Next (--help exit 0)",
      helpOutput.trim()
    );

    // Verificar que docker-entrypoint.sh corre bootstrap después de migrate deploy y no bloquea server.js
    const entrypointContent = await fs.readFile(
      path.join(process.cwd(), "docker-entrypoint.sh"),
      "utf-8"
    );
    const migratePos = entrypointContent.indexOf("prisma migrate deploy");
    const bootstrapPos = entrypointContent.indexOf(
      "dist/bootstrap/scripts/bootstrap-shipping.js"
    );
    const serverPos = entrypointContent.indexOf("exec node server.js");
    const hasNonBlockingGuard =
      entrypointContent.includes("if ! node ./dist/bootstrap/scripts/bootstrap-shipping.js") ||
      entrypointContent.includes("bootstrap-shipping.js ||");

    assert(
      migratePos !== -1 &&
        bootstrapPos > migratePos &&
        serverPos > bootstrapPos &&
        hasNonBlockingGuard,
      "docker-entrypoint.sh ejecuta bootstrap tras migrate deploy y nunca bloquea `exec node server.js`",
      JSON.stringify({ migratePos, bootstrapPos, serverPos, hasNonBlockingGuard })
    );

    // =========================================================================
    // 5. VERIFICACIÓN DE AISLAMIENTO ESTRICTO (ROLLBACK TOTAL)
    // =========================================================================
    console.log("\n--- 5. Verificación de aislamiento total de la base de datos ---");

    const [
      salesAfter,
      methodsAfter,
      zoneEntriesAfter,
      provincesAfter,
      localitiesAfter,
    ] = await Promise.all([
      prisma.sale.count(),
      prisma.shippingMethod.count(),
      prisma.shippingZoneEntry.count(),
      prisma.georefProvince.count(),
      prisma.georefLocality.count(),
    ]);

    assert(
      salesBefore === salesAfter &&
        methodsBefore === methodsAfter &&
        zoneEntriesBefore === zoneEntriesAfter &&
        provincesBefore === provincesAfter &&
        localitiesBefore === localitiesAfter,
      "Conteos de BD idénticos antes y después de toda la suite (rollback limpio)",
      JSON.stringify({
        before: {
          salesBefore,
          methodsBefore,
          zoneEntriesBefore,
          provincesBefore,
          localitiesBefore,
        },
        after: {
          salesAfter,
          methodsAfter,
          zoneEntriesAfter,
          provincesAfter,
          localitiesAfter,
        },
      })
    );

    console.log("\n=================================================================");
    console.log(`📊 RESULTADOS RF-19 (PARTE 2b): ${passed} aprobadas, ${failed} fallidas.`);
    console.log("=================================================================\n");

    if (failed > 0) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error("Error fatal ejecutando suite RF-19 (Parte 2b):", error);
    process.exitCode = 1;
  } finally {
    for (const dir of tempDirsToCleanup) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
    await prisma.$disconnect();
  }
}

runRf19ShippingBootstrapTests();
