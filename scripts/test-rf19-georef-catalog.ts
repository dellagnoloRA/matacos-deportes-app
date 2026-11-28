import fs from "fs/promises";
import path from "path";
import type { Prisma } from "@prisma/client";
import { prisma } from "../src/lib/prisma";
import {
  DEFAULT_FETCH_TIMEOUT_MS,
  GEOREF_LOCALITIES_CSV_URL,
  GEOREF_PROVINCES_CSV_URL,
  parseCsvTable,
  parseGeorefLocalitiesCsv,
  parseGeorefProvincesCsv,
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
    // 6. TIEMPO LÍMITE DE DESCARGA (AbortSignal.timeout)
    // =========================================================================
    console.log("\n--- 6. Tiempo límite de descarga (AbortSignal.timeout configurable) ---");

    assert(
      DEFAULT_FETCH_TIMEOUT_MS === 30_000,
      "El tiempo límite por defecto es de 30 segundos (30_000 ms)",
      `Valor recibido: ${String(DEFAULT_FETCH_TIMEOUT_MS)}`
    );

    await runInRolledBackTx(async (tx) => {
      await tx.georefLocality.updateMany({ data: { active: false } });
      await tx.georefProvince.updateMany({ data: { active: false } });

      const baseDate = new Date("2026-11-28T12:00:00.000Z");
      await syncGeorefCatalogFromCsv(provincesCsv, localitiesCsv, {
        tx,
        syncedAt: baseDate,
      });

      let receivedAbortSignal = false;
      let abortTriggered = false;
      const hangingFetcher: GeorefCsvFetcher = async (url, init) => {
        if (url === GEOREF_PROVINCES_CSV_URL) {
          return {
            ok: true,
            status: 200,
            statusText: "OK",
            text: async () => provincesCsv,
          };
        }

        const signal = init?.signal;
        if (!signal) {
          throw new Error("No se recibió AbortSignal en el fetcher");
        }
        receivedAbortSignal = signal instanceof AbortSignal;

        return new Promise((_resolve, reject) => {
          // Simula un socket HTTP abierto (handle ref'd) porque AbortSignal.timeout
          // usa un timer interno unref'd en Node.js.
          const simulatedOpenSocket = setTimeout(() => {}, 10_000);
          const onAbort = () => {
            clearTimeout(simulatedOpenSocket);
            abortTriggered = true;
            reject(signal.reason ?? new Error("Aborted"));
          };
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener("abort", onAbort, { once: true });
        });
      };

      let timeoutError = "";
      try {
        await syncGeorefCatalog({
          tx,
          fetcher: hangingFetcher,
          fetchTimeoutMs: 50,
          syncedAt: new Date("2026-11-28T17:00:00.000Z"),
        });
      } catch (err: unknown) {
        timeoutError = err instanceof Error ? err.message : String(err);
      }

      const activeProvAfterTimeout = await tx.georefProvince.count({
        where: { active: true },
      });
      const activeLocAfterTimeout = await tx.georefLocality.count({
        where: { active: true },
      });
      const formosaAfterTimeout = await tx.georefProvince.findUnique({
        where: { id: "34" },
      });

      assert(
        receivedAbortSignal &&
          abortTriggered &&
          timeoutError.includes("tiempo límite excedido") &&
          timeoutError.includes("Catálogo sin modificaciones") &&
          activeProvAfterTimeout === 10 &&
          activeLocAfterTimeout === 10 &&
          formosaAfterTimeout?.syncedAt.getTime() === baseDate.getTime(),
        "Una descarga colgada se aborta por timeout con error específico + 'Catálogo sin modificaciones' y sin alterar el catálogo",
        JSON.stringify({
          receivedAbortSignal,
          abortTriggered,
          timeoutError,
          activeProvAfterTimeout,
          activeLocAfterTimeout,
        })
      );
    });

    // =========================================================================
    // 7. LECTOR CSV: BOM UTF-8, CRLF, COMILLAS, ESCAPES Y ARCHIVOS INVÁLIDOS
    // =========================================================================
    console.log("\n--- 7. Lector CSV (BOM, CRLF, comillas/comas, comilla sin cerrar, encabezados faltantes) ---");

    const edgeCasesPath = path.join(fixturesDir, "georef-provincias-edge-cases.csv");
    const edgeCasesBuffer = await fs.readFile(edgeCasesPath);
    const edgeCasesCsv = edgeCasesBuffer.toString("utf-8");

    const hasBomBytes =
      edgeCasesBuffer.length >= 3 &&
      edgeCasesBuffer[0] === 0xef &&
      edgeCasesBuffer[1] === 0xbb &&
      edgeCasesBuffer[2] === 0xbf;
    const hasCrlf = edgeCasesCsv.includes("\r\n");

    const parsedEdgeTable = parseCsvTable(edgeCasesCsv);
    const parsedEdgeProvinces = parseGeorefProvincesCsv(edgeCasesCsv);
    const tdfRow = parsedEdgeProvinces.find((p) => p.id === "94");
    const formosaEdgeRow = parsedEdgeProvinces.find((p) => p.id === "34");

    assert(
      hasBomBytes &&
        hasCrlf &&
        parsedEdgeTable.headers[0] === "categoria" &&
        parsedEdgeProvinces.length === 2,
      "Fixture con BOM UTF-8 y CRLF se lee correctamente eliminando BOM del primer encabezado",
      JSON.stringify({
        hasBomBytes,
        hasCrlf,
        firstHeader: parsedEdgeTable.headers[0],
        count: parsedEdgeProvinces.length,
      })
    );

    assert(
      tdfRow !== undefined &&
        tdfRow.name === "Tierra del Fuego, Antártida e Islas del Atlántico Sur" &&
        tdfRow.fullName ===
          "Provincia de Tierra del Fuego, Antártida e Islas del Atlántico Sur",
      "Campos entre comillas con comas internas se parsean intactos",
      JSON.stringify(tdfRow)
    );

    assert(
      formosaEdgeRow !== undefined &&
        formosaEdgeRow.name === 'Formosa "Capital", Norte' &&
        formosaEdgeRow.fullName === 'Provincia de "Formosa"',
      'Comillas dobles escapadas ("") y comas internas se decodifican correctamente',
      JSON.stringify(formosaEdgeRow)
    );

    const unclosedQuoteCsv = await fs.readFile(
      path.join(fixturesDir, "georef-csv-unclosed-quote.csv"),
      "utf-8"
    );
    const missingProvHeaderCsv = await fs.readFile(
      path.join(fixturesDir, "georef-provincias-missing-header.csv"),
      "utf-8"
    );
    const missingLocHeaderCsv = await fs.readFile(
      path.join(fixturesDir, "georef-localidades-missing-header.csv"),
      "utf-8"
    );

    await runInRolledBackTx(async (tx) => {
      await tx.georefLocality.updateMany({ data: { active: false } });
      await tx.georefProvince.updateMany({ data: { active: false } });

      const baseDate = new Date("2026-11-28T11:30:00.000Z");
      await syncGeorefCatalogFromCsv(provincesCsv, localitiesCsv, {
        tx,
        syncedAt: baseDate,
      });

      let unclosedError = "";
      try {
        await syncGeorefCatalogFromCsv(unclosedQuoteCsv, localitiesCsv, {
          tx,
          syncedAt: new Date("2026-11-28T18:00:00.000Z"),
        });
      } catch (err: unknown) {
        unclosedError = err instanceof Error ? err.message : String(err);
      }

      let missingProvHeaderError = "";
      try {
        await syncGeorefCatalogFromCsv(missingProvHeaderCsv, localitiesCsv, {
          tx,
          syncedAt: new Date("2026-11-28T18:00:00.000Z"),
        });
      } catch (err: unknown) {
        missingProvHeaderError = err instanceof Error ? err.message : String(err);
      }

      let missingLocHeaderError = "";
      try {
        await syncGeorefCatalogFromCsv(provincesCsv, missingLocHeaderCsv, {
          tx,
          syncedAt: new Date("2026-11-28T18:00:00.000Z"),
        });
      } catch (err: unknown) {
        missingLocHeaderError = err instanceof Error ? err.message : String(err);
      }

      let directMissingLocHeaderError = "";
      try {
        parseGeorefLocalitiesCsv(missingLocHeaderCsv, new Set(["34"]));
      } catch (err: unknown) {
        directMissingLocHeaderError =
          err instanceof Error ? err.message : String(err);
      }

      const formosaAfterInvalidCsv = await tx.georefProvince.findUnique({
        where: { id: "34" },
      });

      assert(
        unclosedError.includes("comilla doble sin cerrar") &&
          unclosedError.includes("Catálogo sin modificaciones") &&
          formosaAfterInvalidCsv?.syncedAt.getTime() === baseDate.getTime(),
        "CSV con comilla sin cerrar aborta con mensaje específico + 'Catálogo sin modificaciones'",
        JSON.stringify({ unclosedError })
      );

      assert(
        missingProvHeaderError.includes("provincias") &&
          missingProvHeaderError.includes("columnas obligatorias") &&
          missingProvHeaderError.includes("nombre_completo") &&
          missingProvHeaderError.includes("Catálogo sin modificaciones") &&
          formosaAfterInvalidCsv?.syncedAt.getTime() === baseDate.getTime(),
        "CSV de provincias sin encabezado obligatorio aborta con mensaje específico + 'Catálogo sin modificaciones'",
        JSON.stringify({ missingProvHeaderError })
      );

      assert(
        missingLocHeaderError.includes("localidades") &&
          missingLocHeaderError.includes("columnas obligatorias") &&
          missingLocHeaderError.includes("provincia_id") &&
          missingLocHeaderError.includes("Catálogo sin modificaciones") &&
          directMissingLocHeaderError === missingLocHeaderError &&
          formosaAfterInvalidCsv?.syncedAt.getTime() === baseDate.getTime(),
        "CSV de localidades sin encabezado obligatorio aborta con mensaje específico + 'Catálogo sin modificaciones'",
        JSON.stringify({ missingLocHeaderError, directMissingLocHeaderError })
      );
    });

    // =========================================================================
    // 8. LOTES MÚLTIPLES (batchSize CHICO: 3 SOBRE 10 FILAS = 4 LOTES)
    // =========================================================================
    console.log("\n--- 8. Lotes múltiples (batchSize = 3 sobre 10 filas) ---");

    await runInRolledBackTx(async (tx) => {
      await tx.georefLocality.updateMany({ data: { active: false } });
      await tx.georefProvince.updateMany({ data: { active: false } });

      const batchDate1 = new Date("2026-11-28T10:00:00.000Z");
      const batchDate2 = new Date("2026-11-28T10:30:00.000Z");

      const firstBatchResult = await syncGeorefCatalogFromCsv(
        provincesCsv,
        localitiesCsv,
        { tx, batchSize: 3, syncedAt: batchDate1 }
      );

      const provCount1 = await tx.georefProvince.count({ where: { active: true } });
      const locCount1 = await tx.georefLocality.count({ where: { active: true } });
      const santaFe = await tx.georefProvince.findUnique({ where: { id: "82" } });
      const rosario = await tx.georefLocality.findUnique({
        where: { id: "82084270" },
      });

      assert(
        firstBatchResult.provincesProcessed === 10 &&
          firstBatchResult.localitiesProcessed === 10 &&
          firstBatchResult.provincesActiveAfter === 10 &&
          firstBatchResult.localitiesActiveAfter === 10 &&
          provCount1 === 10 &&
          locCount1 === 10 &&
          santaFe?.active === true &&
          santaFe.syncedAt.getTime() === batchDate1.getTime() &&
          rosario?.active === true &&
          rosario.syncedAt.getTime() === batchDate1.getTime(),
        "Sincronización con batchSize=3 procesa los 4 lotes (3+3+3+1) con conteos exactos incluyendo el último lote parcial",
        JSON.stringify({ firstBatchResult, provCount1, locCount1, santaFe, rosario })
      );

      const secondBatchResult = await syncGeorefCatalogFromCsv(
        provincesCsv,
        localitiesCsv,
        { tx, batchSize: 3, syncedAt: batchDate2 }
      );
      const santaFeUpdated = await tx.georefProvince.findUnique({
        where: { id: "82" },
      });
      const rosarioUpdated = await tx.georefLocality.findUnique({
        where: { id: "82084270" },
      });

      assert(
        secondBatchResult.provincesActiveAfter === 10 &&
          secondBatchResult.localitiesActiveAfter === 10 &&
          secondBatchResult.provincesDeactivated === 0 &&
          secondBatchResult.localitiesDeactivated === 0 &&
          santaFeUpdated?.syncedAt.getTime() === batchDate2.getTime() &&
          rosarioUpdated?.syncedAt.getTime() === batchDate2.getTime(),
        "Re-ejecución con batchSize=3 actualiza todos los lotes de forma idempotente sin duplicados",
        JSON.stringify({ secondBatchResult })
      );
    });

    // =========================================================================
    // 9. CAMINO SIN tx: ROLLBACK ATÓMICO REAL ANTE FALLA A MITAD DE ESCRITURA
    // =========================================================================
    console.log("\n--- 9. Camino sin tx (rollback atómico real de prisma.$transaction ante falla a mitad de escritura) ---");

    const MID_WRITE_FAILURE_SENTINEL = "__SENTINEL_MID_WRITE_ROLLBACK__";
    const sentinelDate = new Date("2099-01-01T00:00:00.000Z");
    const provincesWithSentinelCsv = `${provincesCsv.trim()}\nProvincia,-10.0,-60.0,TEST,99,AR-Z,Provincia Centinela,Provincia Centinela,Provincia Centinela\n`;

    const realFormosaBefore = await prisma.georefProvince.findUnique({
      where: { id: "34" },
    });
    const realSentinelBefore = await prisma.georefProvince.findUnique({
      where: { id: "99" },
    });

    // Sonda segura dentro de tx descartada para verificar que el servicio soporta onStageCompleted
    // antes de invocar force:true sobre la BD real (evita escribir si el hook aún no está implementado)
    let stageHookSupported = false;
    await runInRolledBackTx(async (tx) => {
      try {
        await syncGeorefCatalogFromCsv(provincesWithSentinelCsv, localitiesCsv, {
          tx,
          force: true,
          syncedAt: sentinelDate,
          onStageCompleted: (stage) => {
            if (stage === "provinces_upserted") {
              stageHookSupported = true;
              throw new Error(MID_WRITE_FAILURE_SENTINEL);
            }
          },
        });
      } catch {
        // esperado cuando el hook está implementado
      }
    });

    if (!stageHookSupported) {
      assert(
        false,
        "Camino sin tx: syncGeorefCatalog revierte la escritura de provincias ante falla a mitad de escritura",
        "El hook onStageCompleted no fue invocado durante syncGeorefCatalogFromCsv"
      );
    } else {
      let sawSentinelInsideTx = false;
      let caughtMidWriteError = "";

      const sentinelFetcher: GeorefCsvFetcher = async (url) => {
        if (url === GEOREF_PROVINCES_CSV_URL) {
          return {
            ok: true,
            status: 200,
            statusText: "OK",
            text: async () => provincesWithSentinelCsv,
          };
        }
        if (url === GEOREF_LOCALITIES_CSV_URL) {
          return {
            ok: true,
            status: 200,
            statusText: "OK",
            text: async () => localitiesCsv,
          };
        }
        throw new Error(`URL inesperada: ${url}`);
      };

      try {
        await syncGeorefCatalog({
          force: true,
          syncedAt: sentinelDate,
          fetcher: sentinelFetcher,
          onStageCompleted: async (stage, activeTx) => {
            if (stage === "provinces_upserted") {
              const sentinelInside = await activeTx.georefProvince.findUnique({
                where: { id: "99" },
              });
              sawSentinelInsideTx =
                sentinelInside !== null &&
                sentinelInside.name === "Provincia Centinela" &&
                sentinelInside.syncedAt.getTime() === sentinelDate.getTime();
              throw new Error(MID_WRITE_FAILURE_SENTINEL);
            }
          },
        });
      } catch (err: unknown) {
        caughtMidWriteError = err instanceof Error ? err.message : String(err);
      }

      const realSentinelAfter = await prisma.georefProvince.findUnique({
        where: { id: "99" },
      });
      const realProvincesWithSentinelDate = await prisma.georefProvince.count({
        where: { syncedAt: sentinelDate },
      });
      const realLocalitiesWithSentinelDate = await prisma.georefLocality.count({
        where: { syncedAt: sentinelDate },
      });
      const realFormosaAfter = await prisma.georefProvince.findUnique({
        where: { id: "34" },
      });
      const activeProvAfterNoTx = await prisma.georefProvince.count({
        where: { active: true },
      });
      const activeLocAfterNoTx = await prisma.georefLocality.count({
        where: { active: true },
      });
      const totalProvAfterNoTx = await prisma.georefProvince.count();
      const totalLocAfterNoTx = await prisma.georefLocality.count();

      assert(
        realSentinelBefore === null &&
          sawSentinelInsideTx &&
          caughtMidWriteError === MID_WRITE_FAILURE_SENTINEL &&
          realSentinelAfter === null &&
          realProvincesWithSentinelDate === 0 &&
          realLocalitiesWithSentinelDate === 0 &&
          activeProvAfterNoTx === activeProvincesBefore &&
          activeLocAfterNoTx === activeLocalitiesBefore &&
          totalProvAfterNoTx === totalProvincesBefore &&
          totalLocAfterNoTx === totalLocalitiesBefore &&
          realFormosaAfter?.active === realFormosaBefore?.active &&
          realFormosaAfter?.syncedAt.getTime() ===
            realFormosaBefore?.syncedAt.getTime(),
        "Camino sin tx: provincia centinela '99' se escribe dentro de la transacción y se revierte por completo dejando el catálogo real intacto",
        JSON.stringify({
          sawSentinelInsideTx,
          caughtMidWriteError,
          realSentinelAfter,
          realProvincesWithSentinelDate,
          realLocalitiesWithSentinelDate,
          countsBefore: {
            activeProvincesBefore,
            activeLocalitiesBefore,
            totalProvincesBefore,
            totalLocalitiesBefore,
          },
          countsAfter: {
            activeProvAfterNoTx,
            activeLocAfterNoTx,
            totalProvAfterNoTx,
            totalLocAfterNoTx,
          },
        })
      );
    }

    // =========================================================================
    // 10. VERIFICACIÓN DE AISLAMIENTO ESTRICTO (ROLLBACK TOTAL)
    // =========================================================================
    console.log("\n--- 10. Verificación de aislamiento total de la base de datos ---");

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
