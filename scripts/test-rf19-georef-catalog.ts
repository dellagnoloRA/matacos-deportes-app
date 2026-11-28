import fs from "fs/promises";
import path from "path";
import type { Prisma } from "@prisma/client";
import { prisma } from "../src/lib/prisma";
import {
  GEOREF_LOCALITIES_CSV_URL,
  GEOREF_PROVINCES_CSV_URL,
  syncGeorefCatalog,
  syncGeorefCatalogFromCsv,
  type GeorefCsvFetcher,
} from "../src/server/services/georefSyncService";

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

function removeCsvDataRowsById(csvContent: string, idsToRemove: Set<string>): string {
  const lines = csvContent.trim().split(/\r?\n/);
  const headerLine = lines[0]!;
  const headers = headerLine.split(",");
  const idIndex = headers.indexOf("id");
  if (idIndex === -1) {
    throw new Error("El fixture CSV no contiene columna 'id'");
  }
  const kept = lines.filter((line, idx) => {
    if (idx === 0) return true;
    const cols = line.split(",");
    return !idsToRemove.has(cols[idIndex] ?? "");
  });
  return `${kept.join("\n")}\n`;
}

async function runRf19GeorefCatalogTests() {
  console.log("=================================================================");
  console.log("🧪 SUITE DE PRUEBAS RF-19 (PARTE 1): CATÁLOGO TERRITORIAL GEOREF");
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
  const provincesCsv = await fs.readFile(
    path.join(fixturesDir, "georef-provincias.sample.csv"),
    "utf-8"
  );
  const localitiesCsv = await fs.readFile(
    path.join(fixturesDir, "georef-localidades.sample.csv"),
    "utf-8"
  );

  // Snapshot previo de filas activas y totales para comprobar aislamiento estricto al final
  const activeProvincesBefore = await prisma.georefProvince.count({
    where: { active: true },
  });
  const activeLocalitiesBefore = await prisma.georefLocality.count({
    where: { active: true },
  });
  const totalProvincesBefore = await prisma.georefProvince.count();
  const totalLocalitiesBefore = await prisma.georefLocality.count();

  try {
    // =========================================================================
    // 1. CARGA INICIAL Y ENTIDADES CANÓNICAS DE FORMOSA (S15)
    // =========================================================================
    console.log("--- 1. Carga inicial desde fixtures CSV (Formosa 34, 34014020, Clorinda 34049010) ---");

    await runInRolledBackTx(async (tx) => {
      // Simular estado inicial sin filas activas (sin borrar registros existentes)
      await tx.georefLocality.updateMany({ data: { active: false } });
      await tx.georefProvince.updateMany({ data: { active: false } });

      const result = await syncGeorefCatalogFromCsv(provincesCsv, localitiesCsv, {
        tx,
      });

      const formosaProv = await tx.georefProvince.findUnique({
        where: { id: "34" },
      });
      const formosaCap = await tx.georefLocality.findUnique({
        where: { id: "34014020" },
      });
      const clorinda = await tx.georefLocality.findUnique({
        where: { id: "34049010" },
      });
      const caba = await tx.georefLocality.findUnique({
        where: { id: "02000010" },
      });

      assert(
        result.provincesProcessed === 10 &&
          result.localitiesProcessed === 10 &&
          result.provincesActiveAfter === 10 &&
          result.localitiesActiveAfter === 10,
        "Carga inicial importa las 10 provincias y 10 localidades del fixture",
        JSON.stringify(result)
      );

      assert(
        formosaProv !== null &&
          formosaProv.name === "Formosa" &&
          formosaProv.fullName === "Provincia de Formosa" &&
          formosaProv.isoId === "AR-P" &&
          formosaProv.active === true,
        "Existe provincia Formosa (ID 34) con nombre exacto de Georef y activa",
        JSON.stringify(formosaProv)
      );

      assert(
        formosaCap !== null &&
          formosaCap.name === "Formosa" &&
          formosaCap.provinceId === "34" &&
          formosaCap.departmentName === "Formosa" &&
          formosaCap.active === true,
        "Existe localidad Formosa capital (ID 34014020, depto Formosa, prov 34) activa",
        JSON.stringify(formosaCap)
      );

      assert(
        clorinda !== null &&
          clorinda.name === "Clorinda" &&
          clorinda.provinceId === "34" &&
          clorinda.departmentName === "Pilcomayo" &&
          clorinda.active === true,
        "Existe localidad Clorinda (ID 34049010, depto Pilcomayo, prov 34) activa",
        JSON.stringify(clorinda)
      );

      assert(
        caba !== null &&
          caba.provinceId === "02" &&
          caba.departmentId === null &&
          caba.departmentName === null &&
          caba.active === true,
        "Localidad sin departamento (CABA 02000010) guarda departmentId/departmentName como null",
        JSON.stringify(caba)
      );
    });

    // =========================================================================
    // 2. IDEMPOTENCIA: DOS CORRIDAS = MISMAS FILAS, CERO DUPLICADOS (S16, Criterio 22)
    // =========================================================================
    console.log("\n--- 2. Idempotencia (dos corridas consecutivas sin duplicar filas) ---");

    await runInRolledBackTx(async (tx) => {
      await tx.georefLocality.updateMany({ data: { active: false } });
      await tx.georefProvince.updateMany({ data: { active: false } });

      const firstDate = new Date("2026-11-28T15:00:00.000Z");
      const secondDate = new Date("2026-11-28T16:00:00.000Z");

      await syncGeorefCatalogFromCsv(provincesCsv, localitiesCsv, {
        tx,
        syncedAt: firstDate,
      });

      const provTotal1 = await tx.georefProvince.count();
      const locTotal1 = await tx.georefLocality.count();
      const provActive1 = await tx.georefProvince.count({ where: { active: true } });
      const locActive1 = await tx.georefLocality.count({ where: { active: true } });

      const res2 = await syncGeorefCatalogFromCsv(provincesCsv, localitiesCsv, {
        tx,
        syncedAt: secondDate,
      });

      const provTotal2 = await tx.georefProvince.count();
      const locTotal2 = await tx.georefLocality.count();
      const provActive2 = await tx.georefProvince.count({ where: { active: true } });
      const locActive2 = await tx.georefLocality.count({ where: { active: true } });

      const formosaAfter2 = await tx.georefProvince.findUnique({ where: { id: "34" } });

      assert(
        provTotal1 === provTotal2 &&
          locTotal1 === locTotal2 &&
          provActive1 === provActive2 &&
          locActive1 === locActive2 &&
          res2.provincesDeactivated === 0 &&
          res2.localitiesDeactivated === 0,
        "Dos corridas consecutivas mantienen exactamente las mismas filas totales y activas (0 duplicados)",
        JSON.stringify({ provTotal1, provTotal2, locTotal1, locTotal2, provActive1, provActive2, locActive1, locActive2 })
      );

      assert(
        formosaAfter2?.syncedAt.getTime() === secondDate.getTime(),
        "La segunda corrida actualiza syncedAt en los registros existentes"
      );
    });

    // =========================================================================
    // 3. BAJA LÓGICA SIN BORRADO FÍSICO Y REACTIVACIÓN (S16, Criterio 22)
    // =========================================================================
    console.log("\n--- 3. Baja lógica sin borrado físico y reactivación ---");

    await runInRolledBackTx(async (tx) => {
      await tx.georefLocality.updateMany({ data: { active: false } });
      await tx.georefProvince.updateMany({ data: { active: false } });

      await syncGeorefCatalogFromCsv(provincesCsv, localitiesCsv, { tx });
      const totalLocBeforeRemoval = await tx.georefLocality.count();

      // Omitir 1 de 10 localidades (queda 90%, dentro del umbral permitido sin --force)
      const localitiesWithoutPirane = removeCsvDataRowsById(
        localitiesCsv,
        new Set(["34056030"])
      );
      const resDeactivate = await syncGeorefCatalogFromCsv(
        provincesCsv,
        localitiesWithoutPirane,
        { tx }
      );

      const totalLocAfterRemoval = await tx.georefLocality.count();
      const piraneAfterRemoval = await tx.georefLocality.findUnique({
        where: { id: "34056030" },
      });

      assert(
        totalLocAfterRemoval === totalLocBeforeRemoval &&
          piraneAfterRemoval !== null &&
          piraneAfterRemoval.active === false &&
          piraneAfterRemoval.name === "Pirané" &&
          resDeactivate.localitiesDeactivated === 1 &&
          resDeactivate.localitiesActiveAfter === 9,
        "Localidad ausente en descarga (9/10 = 90%) se marca active=false y nunca se borra físicamente",
        JSON.stringify({ totalLocBeforeRemoval, totalLocAfterRemoval, piraneAfterRemoval, resDeactivate })
      );

      // Si vuelve a figurar en una descarga posterior, se reactiva
      await syncGeorefCatalogFromCsv(provincesCsv, localitiesCsv, { tx });
      const piraneReactivated = await tx.georefLocality.findUnique({
        where: { id: "34056030" },
      });

      assert(
        piraneReactivated !== null && piraneReactivated.active === true,
        "Localidad previamente desactivada vuelve a active=true si reaparece en la descarga"
      );
    });

    // =========================================================================
    // 4. PROTECCIÓN CONTRA DESCARGAS INCOMPLETAS (< 90%) Y --force
    // =========================================================================
    console.log("\n--- 4. Protección contra descargas incompletas (< 90%) y override --force ---");

    await runInRolledBackTx(async (tx) => {
      await tx.georefLocality.updateMany({ data: { active: false } });
      await tx.georefProvince.updateMany({ data: { active: false } });

      const baseDate = new Date("2026-11-28T14:00:00.000Z");
      await syncGeorefCatalogFromCsv(provincesCsv, localitiesCsv, {
        tx,
        syncedAt: baseDate,
      });

      // Omitir 2 de 10 localidades -> 80% (< 90%): debe abortar sin --force
      const localities80Pct = removeCsvDataRowsById(
        localitiesCsv,
        new Set(["34056030", "34056010"])
      );
      let blockedLocError = "";
      try {
        await syncGeorefCatalogFromCsv(provincesCsv, localities80Pct, {
          tx,
          syncedAt: new Date("2026-11-28T15:00:00.000Z"),
        });
      } catch (err: unknown) {
        blockedLocError = err instanceof Error ? err.message : String(err);
      }

      const activeLocAfterBlocked = await tx.georefLocality.count({
        where: { active: true },
      });
      const piraneAfterBlocked = await tx.georefLocality.findUnique({
        where: { id: "34056030" },
      });

      assert(
        blockedLocError.includes("90%") &&
          blockedLocError.includes("--force") &&
          activeLocAfterBlocked === 10 &&
          piraneAfterBlocked?.active === true &&
          piraneAfterBlocked.syncedAt.getTime() === baseDate.getTime(),
        "Descarga con < 90% de localidades activas aborta sin modificar la BD y sugiere --force",
        JSON.stringify({ blockedLocError, activeLocAfterBlocked })
      );

      // Omitir 2 de 10 provincias (y sus localidades) -> 80% provincias (< 90%): debe abortar sin --force
      const provinces80Pct = removeCsvDataRowsById(
        provincesCsv,
        new Set(["66", "50"])
      );
      let blockedProvError = "";
      try {
        await syncGeorefCatalogFromCsv(provinces80Pct, localitiesCsv, {
          tx,
          syncedAt: new Date("2026-11-28T15:00:00.000Z"),
        });
      } catch (err: unknown) {
        blockedProvError = err instanceof Error ? err.message : String(err);
      }

      const activeProvAfterBlocked = await tx.georefProvince.count({
        where: { active: true },
      });

      assert(
        blockedProvError.includes("90%") &&
          blockedProvError.includes("--force") &&
          activeProvAfterBlocked === 10,
        "Descarga con < 90% de provincias activas aborta sin modificar la BD",
        JSON.stringify({ blockedProvError, activeProvAfterBlocked })
      );

      // Con force: true se permite continuar y aplicar baja lógica
      const forcedRes = await syncGeorefCatalogFromCsv(provincesCsv, localities80Pct, {
        tx,
        force: true,
      });
      const activeLocAfterForce = await tx.georefLocality.count({
        where: { active: true },
      });
      const piraneAfterForce = await tx.georefLocality.findUnique({
        where: { id: "34056030" },
      });

      assert(
        forcedRes.forced === true &&
          activeLocAfterForce === 8 &&
          piraneAfterForce !== null &&
          piraneAfterForce.active === false,
        "Con force=true permite sincronizar < 90% y aplica baja lógica sin borrar filas",
        JSON.stringify({ forcedRes, activeLocAfterForce, piraneAfterForce })
      );
    });

    // =========================================================================
    // 5. DESCARGA FALLIDA / CSV VACÍO O INVÁLIDO ABORTA SIN MODIFICAR (S16, Criterio 23)
    // =========================================================================
    console.log("\n--- 5. Descarga fallida, CSV vacío o inconsistente aborta sin modificar ---");

    await runInRolledBackTx(async (tx) => {
      await tx.georefLocality.updateMany({ data: { active: false } });
      await tx.georefProvince.updateMany({ data: { active: false } });

      const baseDate = new Date("2026-11-28T13:00:00.000Z");
      await syncGeorefCatalogFromCsv(provincesCsv, localitiesCsv, {
        tx,
        syncedAt: baseDate,
      });

      // 5a. Fetcher que falla con HTTP 503 en localidades (offline, sin red real)
      const failingFetcher: GeorefCsvFetcher = async (url) => {
        if (url === GEOREF_PROVINCES_CSV_URL) {
          return {
            ok: true,
            status: 200,
            statusText: "OK",
            text: async () => provincesCsv,
          };
        }
        if (url === GEOREF_LOCALITIES_CSV_URL) {
          return {
            ok: false,
            status: 503,
            statusText: "Service Unavailable",
            text: async () => "Service Unavailable",
          };
        }
        throw new Error(`URL inesperada: ${url}`);
      };

      let fetchFailed = false;
      try {
        await syncGeorefCatalog({ tx, fetcher: failingFetcher });
      } catch {
        fetchFailed = true;
      }

      // 5b. CSV vacío
      let emptyFailed = false;
      try {
        await syncGeorefCatalogFromCsv("", localitiesCsv, { tx });
      } catch {
        emptyFailed = true;
      }

      // 5c. Localidad con provincia_id inexistente en el CSV de provincias
      const orphanLocalitiesCsv = `${localitiesCsv.trim()}\nLocalidad simple,-25.0,-58.0,99001,Ficticio,INDEC,99001010,99001010,Fantasma,990001,Fantasma,Fantasma,99,Provincia Inexistente\n`;
      let orphanFailed = false;
      try {
        await syncGeorefCatalogFromCsv(provincesCsv, orphanLocalitiesCsv, { tx });
      } catch {
        orphanFailed = true;
      }

      const activeProvAfterErrors = await tx.georefProvince.count({
        where: { active: true },
      });
      const activeLocAfterErrors = await tx.georefLocality.count({
        where: { active: true },
      });
      const formosaAfterErrors = await tx.georefProvince.findUnique({
        where: { id: "34" },
      });

      assert(
        fetchFailed &&
          emptyFailed &&
          orphanFailed &&
          activeProvAfterErrors === 10 &&
          activeLocAfterErrors === 10 &&
          formosaAfterErrors?.syncedAt.getTime() === baseDate.getTime(),
        "Error de descarga HTTP, CSV vacío y FK huérfana abortan sin modificar el catálogo",
        JSON.stringify({ fetchFailed, emptyFailed, orphanFailed, activeProvAfterErrors, activeLocAfterErrors })
      );
    });

    // =========================================================================
    // 6. VERIFICACIÓN DE AISLAMIENTO ESTRICTO (ROLLBACK TOTAL)
    // =========================================================================
    console.log("\n--- 6. Verificación de aislamiento total de la base de datos ---");

    const activeProvincesAfter = await prisma.georefProvince.count({
      where: { active: true },
    });
    const activeLocalitiesAfter = await prisma.georefLocality.count({
      where: { active: true },
    });
    const totalProvincesAfter = await prisma.georefProvince.count();
    const totalLocalitiesAfter = await prisma.georefLocality.count();

    assert(
      activeProvincesBefore === activeProvincesAfter &&
        activeLocalitiesBefore === activeLocalitiesAfter &&
        totalProvincesBefore === totalProvincesAfter &&
        totalLocalitiesBefore === totalLocalitiesAfter,
      "Cantidad de provincias y localidades (activas y totales) idéntica antes y después de toda la suite",
      JSON.stringify({
        before: {
          activeProvincesBefore,
          activeLocalitiesBefore,
          totalProvincesBefore,
          totalLocalitiesBefore,
        },
        after: {
          activeProvincesAfter,
          activeLocalitiesAfter,
          totalProvincesAfter,
          totalLocalitiesAfter,
        },
      })
    );

    console.log("\n=================================================================");
    console.log(`📊 RESULTADOS RF-19 (PARTE 1): ${passed} aprobadas, ${failed} fallidas.`);
    console.log("=================================================================\n");

    if (failed > 0) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error("Error fatal ejecutando suite RF-19 (Parte 1):", error);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

runRf19GeorefCatalogTests();
