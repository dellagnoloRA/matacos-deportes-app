import fs from "fs/promises";
import path from "path";
import type { Prisma } from "@prisma/client";
import { prisma } from "../src/lib/prisma";
import { syncGeorefCatalogFromCsv } from "../src/server/services/georefSyncService";
import {
  DEFAULT_CADETERIA_PRICE,
  FORMOSA_CAPITAL_LOCALITY_ID,
  FORMOSA_PROVINCE_ID,
  SHIPPING_CONFIG_PERMISSION,
  SHIPPING_SYSTEM_KEYS,
  seedDefaultShippingMethods,
} from "../src/server/services/shippingSeedService";
import {
  USER_WITH_PERMISSIONS_INCLUDE,
  resolveUserEffectivePermissions,
} from "../src/server/services/staffAuthService";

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

async function expectConstraintRejection(
  tx: Prisma.TransactionClient,
  savepointName: string,
  operation: () => Promise<unknown>
): Promise<{ rejected: boolean; errorMessage: string }> {
  await tx.$executeRawUnsafe(`SAVEPOINT "${savepointName}"`);
  try {
    await operation();
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT "${savepointName}"`);
    return { rejected: false, errorMessage: "" };
  } catch (error: unknown) {
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT "${savepointName}"`);
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT "${savepointName}"`);
    return {
      rejected: true,
      errorMessage: error instanceof Error ? error.message : String(error),
    };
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

async function runRf19ShippingSchemaSeedTests() {
  console.log("=================================================================");
  console.log("🧪 SUITE DE PRUEBAS RF-19 (PARTE 2): ESQUEMA, MIGRACIÓN Y SEED");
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

  // Snapshot previo para comprobar aislamiento total al final de la suite
  const [
    salesBefore,
    webSalesBefore,
    methodsBefore,
    zoneEntriesBefore,
    provincesBefore,
    localitiesBefore,
    permissionsBefore,
  ] = await Promise.all([
    prisma.sale.count(),
    prisma.sale.count({ where: { channel: "WEB" } }),
    prisma.shippingMethod.count(),
    prisma.shippingZoneEntry.count(),
    prisma.georefProvince.count(),
    prisma.georefLocality.count(),
    prisma.permission.count(),
  ]);

  try {
    // =========================================================================
    // 1. COMPATIBILIDAD DE PEDIDOS EXISTENTES Y COLUMNAS DE SNAPSHOT EN SALE (S8, S9, S13)
    // =========================================================================
    console.log("--- 1. Integridad de Sale existentes y columnas snapshot opcionales ---");

    const existingWebSales = await prisma.sale.findMany({
      where: { channel: "WEB" },
      select: {
        id: true,
        shippingMethod: true,
        shippingStatus: true,
        shippingCost: true,
        shippingCity: true,
        shippingAddress: true,
        shippingPostalCode: true,
        shippingTrackingCode: true,
        shippingMethodId: true,
        shippingMethodName: true,
        shippingMethodType: true,
        shippingFreeApplied: true,
        shippingZoneMatched: true,
        shippingProvinceId: true,
        shippingProvinceName: true,
        shippingLocalityId: true,
        shippingLocalityName: true,
      },
      orderBy: { createdAt: "asc" },
    });

    assert(
      existingWebSales.every(
        (s) =>
          s.shippingMethodId === null &&
          s.shippingMethodName === null &&
          s.shippingMethodType === null &&
          s.shippingFreeApplied === null &&
          s.shippingZoneMatched === null &&
          s.shippingProvinceId === null &&
          s.shippingProvinceName === null &&
          s.shippingLocalityId === null &&
          s.shippingLocalityName === null
      ),
      "Pedidos web existentes conservan columnas de snapshot nuevas en NULL (sin backfill retroactivo)",
      `Revisados ${existingWebSales.length} pedidos web`
    );

    await runInRolledBackTx(async (tx) => {
      // Garantizar catálogo base desde fixture en la tx
      await tx.georefLocality.updateMany({ data: { active: false } });
      await tx.georefProvince.updateMany({ data: { active: false } });
      await syncGeorefCatalogFromCsv(provincesCsv, localitiesCsv, { tx });

      // 1a. Crear una Sale legada sin columnas nuevas (compatibilidad con código actual)
      const legacySale = await tx.sale.create({
        data: {
          channel: "WEB",
          status: "COMPLETADA",
          subtotalGross: 50000,
          total: 57500,
          shippingMethod: "CORREO_ARGENTINO_DOMICILIO",
          shippingStatus: "EN_CAMINO",
          shippingCost: 7500,
          shippingAddress: "Av. 25 de Mayo 123",
          shippingCity: "Formosa",
          shippingPostalCode: "3600",
          shippingTrackingCode: "CA123456789AR",
        },
      });

      assert(
        legacySale.shippingMethod === "CORREO_ARGENTINO_DOMICILIO" &&
          Number(legacySale.shippingCost) === 7500 &&
          legacySale.shippingMethodId === null &&
          legacySale.shippingFreeApplied === null &&
          legacySale.shippingProvinceId === null &&
          legacySale.shippingLocalityId === null,
        "Una Sale creada con el esquema legado (sin columnas nuevas) sigue funcionando sin cambios",
        JSON.stringify(legacySale)
      );

      // 1b. Crear un ShippingMethod y una Sale con snapshot completo (S8) + baja lógica protegida (S9)
      const method = await tx.shippingMethod.create({
        data: {
          name: "Moto Formosa Test",
          description: "Entrega urbana de prueba",
          active: true,
          displayOrder: 10,
          type: "DOMICILIO",
          price: 2500,
          estimatedDaysMin: 0,
          estimatedDaysMax: 1,
          minOrderAmount: 10000,
          maxOrderAmount: 200000,
          freeShippingFromAmount: 80000,
          zoneMode: "PROVINCIA_LOCALIDAD",
        },
      });

      const snapshotSale = await tx.sale.create({
        data: {
          channel: "WEB",
          status: "COMPLETADA",
          subtotalGross: 85000,
          total: 85000,
          shippingCost: 0,
          shippingMethodId: method.id,
          shippingMethodName: method.name,
          shippingMethodType: method.type,
          shippingFreeApplied: true,
          shippingZoneMatched: "Formosa (Formosa)",
          shippingProvinceId: FORMOSA_PROVINCE_ID,
          shippingProvinceName: "Formosa",
          shippingLocalityId: FORMOSA_CAPITAL_LOCALITY_ID,
          shippingLocalityName: "Formosa",
          shippingAddress: "Saavedra 241",
          shippingPostalCode: "3600",
        },
      });

      assert(
        snapshotSale.shippingMethodId === method.id &&
          snapshotSale.shippingMethodName === "Moto Formosa Test" &&
          snapshotSale.shippingMethodType === "DOMICILIO" &&
          Number(snapshotSale.shippingCost) === 0 &&
          snapshotSale.shippingFreeApplied === true &&
          snapshotSale.shippingProvinceId === FORMOSA_PROVINCE_ID &&
          snapshotSale.shippingProvinceName === "Formosa" &&
          snapshotSale.shippingLocalityId === FORMOSA_CAPITAL_LOCALITY_ID &&
          snapshotSale.shippingLocalityName === "Formosa",
        "Sale guarda correctamente todos los campos de snapshot (método, tipo, precio, envío gratis, provincia y localidad)"
      );

      // S9: no se puede eliminar físicamente un método con órdenes asociadas (onDelete: Restrict)
      const deleteMethodRes = await expectConstraintRejection(
        tx,
        "sp_delete_method_with_sale",
        () => tx.shippingMethod.delete({ where: { id: method.id } })
      );

      // Pero sí se puede desactivar (baja lógica)
      const deactivated = await tx.shippingMethod.update({
        where: { id: method.id },
        data: { active: false },
      });

      assert(
        deleteMethodRes.rejected && deactivated.active === false,
        "Un ShippingMethod con órdenes no puede eliminarse físicamente (Restrict) y admite baja lógica (active=false)",
        deleteMethodRes.errorMessage
      );

      // Tampoco se puede eliminar físicamente una localidad referenciada por una orden
      const deleteLocWithSaleRes = await expectConstraintRejection(
        tx,
        "sp_delete_loc_with_sale",
        () =>
          tx.georefLocality.delete({
            where: { id: FORMOSA_CAPITAL_LOCALITY_ID },
          })
      );

      assert(
        deleteLocWithSaleRes.rejected,
        "No se puede eliminar físicamente una GeorefLocality referenciada por Sale (onDelete: Restrict)",
        deleteLocWithSaleRes.errorMessage
      );
    });

    // =========================================================================
    // 2. SEED REPETIBLE, PRECIO DE CADETERÍA Y RESPETO POR EDICIONES DEL ADMIN
    // =========================================================================
    console.log("\n--- 2. Seed idempotente, precio de cadetería, renombrado y desactivación ---");

    await runInRolledBackTx(async (tx) => {
      await tx.georefLocality.updateMany({ data: { active: false } });
      await tx.georefProvince.updateMany({ data: { active: false } });
      await syncGeorefCatalogFromCsv(provincesCsv, localitiesCsv, { tx });

      // Limpiar métodos sembrados dentro de esta tx aislada (sin órdenes asociadas a ellos)
      await tx.shippingMethod.deleteMany({
        where: {
          systemKey: {
            in: [
              SHIPPING_SYSTEM_KEYS.RETIRO_LOCAL,
              SHIPPING_SYSTEM_KEYS.CADETERIA_FORMOSA,
            ],
          },
        },
      });

      // Configurar StoreSetting.cadeteriaCost = 3750
      await tx.storeSetting.upsert({
        where: { id: "default" },
        update: { cadeteriaCost: 3750 },
        create: { id: "default", cadeteriaCost: 3750 },
      });

      const firstRun = await seedDefaultShippingMethods({ tx });

      const retiro = await tx.shippingMethod.findUnique({
        where: { systemKey: SHIPPING_SYSTEM_KEYS.RETIRO_LOCAL },
        include: { zoneEntries: true },
      });
      const cadeteria = await tx.shippingMethod.findUnique({
        where: { systemKey: SHIPPING_SYSTEM_KEYS.CADETERIA_FORMOSA },
        include: { zoneEntries: true },
      });

      assert(
        firstRun.createdCount === 2 &&
          firstRun.skippedCount === 0 &&
          retiro !== null &&
          retiro.name === "Retiro en local" &&
          retiro.type === "RETIRO" &&
          Number(retiro.price) === 0 &&
          retiro.zoneMode === "TODO_EL_PAIS" &&
          retiro.active === true &&
          retiro.estimatedDaysMin === 0 &&
          retiro.estimatedDaysMax === 1 &&
          retiro.zoneEntries.length === 0,
        "Seed crea 'Retiro en local' (systemKey=RETIRO_LOCAL, RETIRO, $0, TODO_EL_PAIS, 0-1 días)",
        JSON.stringify({ firstRun, retiro })
      );

      assert(
        cadeteria !== null &&
          cadeteria.name === "Cadetería Formosa Capital" &&
          cadeteria.type === "DOMICILIO" &&
          Number(cadeteria.price) === 3750 &&
          cadeteria.zoneMode === "PROVINCIA_LOCALIDAD" &&
          cadeteria.active === true &&
          cadeteria.estimatedDaysMin === 0 &&
          cadeteria.estimatedDaysMax === 1 &&
          cadeteria.zoneEntries.length === 1 &&
          cadeteria.zoneEntries[0]!.kind === "LOCALIDAD" &&
          cadeteria.zoneEntries[0]!.provinceId === FORMOSA_PROVINCE_ID &&
          cadeteria.zoneEntries[0]!.localityId === FORMOSA_CAPITAL_LOCALITY_ID &&
          cadeteria.zoneEntries[0]!.parentEntryId === null,
        "Seed crea 'Cadetería Formosa Capital' tomando StoreSetting.cadeteriaCost ($ 3.750,00) y zona localidad 34014020",
        JSON.stringify(cadeteria)
      );

      // Segunda corrida inmediata: no duplica nada
      const countBeforeSecond = await tx.shippingMethod.count();
      const entriesBeforeSecond = await tx.shippingZoneEntry.count();
      const secondRun = await seedDefaultShippingMethods({ tx });
      const countAfterSecond = await tx.shippingMethod.count();
      const entriesAfterSecond = await tx.shippingZoneEntry.count();

      assert(
        secondRun.createdCount === 0 &&
          secondRun.skippedCount === 2 &&
          countBeforeSecond === countAfterSecond &&
          entriesBeforeSecond === entriesAfterSecond,
        "Re-ejecutar el seed no duplica métodos ni entradas de zona",
        JSON.stringify({ secondRun, countBeforeSecond, countAfterSecond })
      );

      // Renombrar la cadetería y cambiarle el precio, luego re-ejecutar el seed: no duplica ni pisa
      await tx.shippingMethod.update({
        where: { systemKey: SHIPPING_SYSTEM_KEYS.CADETERIA_FORMOSA },
        data: { name: "Moto Express Formosa", price: 4200 },
      });
      await tx.storeSetting.update({
        where: { id: "default" },
        data: { cadeteriaCost: 9999 },
      });

      const afterRenameRun = await seedDefaultShippingMethods({ tx });
      const countAfterRename = await tx.shippingMethod.count();
      const cadeteriaAfterRename = await tx.shippingMethod.findUnique({
        where: { systemKey: SHIPPING_SYSTEM_KEYS.CADETERIA_FORMOSA },
      });

      assert(
        afterRenameRun.createdCount === 0 &&
          afterRenameRun.skippedCount === 2 &&
          countAfterRename === countBeforeSecond &&
          cadeteriaAfterRename !== null &&
          cadeteriaAfterRename.name === "Moto Express Formosa" &&
          Number(cadeteriaAfterRename.price) === 4200,
        "Renombrar la cadetería y re-ejecutar el seed no crea duplicado ni sobreescribe nombre/precio",
        JSON.stringify({ afterRenameRun, cadeteriaAfterRename })
      );

      // Desactivar la cadetería y re-ejecutar el seed: no la reactiva ni crea duplicado
      await tx.shippingMethod.update({
        where: { systemKey: SHIPPING_SYSTEM_KEYS.CADETERIA_FORMOSA },
        data: { active: false },
      });

      const afterDeactivateRun = await seedDefaultShippingMethods({ tx });
      const countAfterDeactivate = await tx.shippingMethod.count();
      const cadeteriaAfterDeactivate = await tx.shippingMethod.findUnique({
        where: { systemKey: SHIPPING_SYSTEM_KEYS.CADETERIA_FORMOSA },
      });

      assert(
        afterDeactivateRun.createdCount === 0 &&
          afterDeactivateRun.skippedCount === 2 &&
          countAfterDeactivate === countBeforeSecond &&
          cadeteriaAfterDeactivate !== null &&
          cadeteriaAfterDeactivate.active === false,
        "Desactivar la cadetería y re-ejecutar el seed NO la reactiva ni crea duplicado",
        JSON.stringify({ afterDeactivateRun, cadeteriaAfterDeactivate })
      );
    });

    // 2b. Respaldo de precio $ 2.500,00 cuando no existe fila StoreSetting
    await runInRolledBackTx(async (tx) => {
      await tx.georefLocality.updateMany({ data: { active: false } });
      await tx.georefProvince.updateMany({ data: { active: false } });
      await syncGeorefCatalogFromCsv(provincesCsv, localitiesCsv, { tx });

      await tx.shippingMethod.deleteMany({
        where: {
          systemKey: {
            in: [
              SHIPPING_SYSTEM_KEYS.RETIRO_LOCAL,
              SHIPPING_SYSTEM_KEYS.CADETERIA_FORMOSA,
            ],
          },
        },
      });
      await tx.storeSetting.deleteMany({ where: { id: "default" } });

      await seedDefaultShippingMethods({ tx });
      const cadeteriaFallback = await tx.shippingMethod.findUnique({
        where: { systemKey: SHIPPING_SYSTEM_KEYS.CADETERIA_FORMOSA },
      });

      assert(
        cadeteriaFallback !== null &&
          Number(cadeteriaFallback.price) === DEFAULT_CADETERIA_PRICE &&
          DEFAULT_CADETERIA_PRICE === 2500,
        "Sin StoreSetting configurado, el seed usa el respaldo de $ 2.500,00 para Cadetería Formosa Capital",
        JSON.stringify(cadeteriaFallback)
      );
    });

    // =========================================================================
    // 3. SEED FALLA CON ERROR CLARO SI FALTA LA LOCALIDAD 34014020
    // =========================================================================
    console.log("\n--- 3. Dependencia del catálogo Georef (error claro si falta 34014020) ---");

    await runInRolledBackTx(async (tx) => {
      await tx.shippingZoneEntry.deleteMany({
        where: { localityId: FORMOSA_CAPITAL_LOCALITY_ID },
      });
      await tx.shippingMethod.deleteMany({
        where: {
          systemKey: {
            in: [
              SHIPPING_SYSTEM_KEYS.RETIRO_LOCAL,
              SHIPPING_SYSTEM_KEYS.CADETERIA_FORMOSA,
            ],
          },
        },
      });
      await tx.georefLocality.deleteMany({
        where: { id: FORMOSA_CAPITAL_LOCALITY_ID },
      });

      let missingLocError = "";
      try {
        await seedDefaultShippingMethods({ tx });
      } catch (err: unknown) {
        missingLocError = err instanceof Error ? err.message : String(err);
      }

      const retiroCreatedOnFail = await tx.shippingMethod.findUnique({
        where: { systemKey: SHIPPING_SYSTEM_KEYS.RETIRO_LOCAL },
      });
      const cadeteriaCreatedOnFail = await tx.shippingMethod.findUnique({
        where: { systemKey: SHIPPING_SYSTEM_KEYS.CADETERIA_FORMOSA },
      });

      assert(
        missingLocError.includes(FORMOSA_CAPITAL_LOCALITY_ID) &&
          missingLocError.includes("pnpm georef:sync") &&
          retiroCreatedOnFail === null &&
          cadeteriaCreatedOnFail === null,
        "Si falta la localidad 34014020, el seed falla indicando correr 'pnpm georef:sync' y no crea métodos a medias",
        JSON.stringify({ missingLocError, retiroCreatedOnFail, cadeteriaCreatedOnFail })
      );
    });

    // 3b. Localidad 34014020 existe pero está INACTIVA -> falla con error claro y no crea nada
    await runInRolledBackTx(async (tx) => {
      await tx.georefLocality.updateMany({ data: { active: false } });
      await tx.georefProvince.updateMany({ data: { active: false } });
      await syncGeorefCatalogFromCsv(provincesCsv, localitiesCsv, { tx });

      await tx.shippingZoneEntry.deleteMany({
        where: {
          shippingMethod: {
            systemKey: {
              in: [
                SHIPPING_SYSTEM_KEYS.RETIRO_LOCAL,
                SHIPPING_SYSTEM_KEYS.CADETERIA_FORMOSA,
              ],
            },
          },
        },
      });
      await tx.shippingMethod.deleteMany({
        where: {
          systemKey: {
            in: [
              SHIPPING_SYSTEM_KEYS.RETIRO_LOCAL,
              SHIPPING_SYSTEM_KEYS.CADETERIA_FORMOSA,
            ],
          },
        },
      });

      // Desactivar únicamente la localidad 34014020 (existe en BD pero active = false)
      await tx.georefLocality.update({
        where: { id: FORMOSA_CAPITAL_LOCALITY_ID },
        data: { active: false },
      });

      let inactiveLocError = "";
      try {
        await seedDefaultShippingMethods({ tx });
      } catch (err: unknown) {
        inactiveLocError = err instanceof Error ? err.message : String(err);
      }

      const retiroCreatedOnInactive = await tx.shippingMethod.findUnique({
        where: { systemKey: SHIPPING_SYSTEM_KEYS.RETIRO_LOCAL },
      });
      const cadeteriaCreatedOnInactive = await tx.shippingMethod.findUnique({
        where: { systemKey: SHIPPING_SYSTEM_KEYS.CADETERIA_FORMOSA },
      });
      const zoneCreatedOnInactive = await tx.shippingZoneEntry.findFirst({
        where: {
          localityId: FORMOSA_CAPITAL_LOCALITY_ID,
          shippingMethod: {
            systemKey: SHIPPING_SYSTEM_KEYS.CADETERIA_FORMOSA,
          },
        },
      });

      assert(
        inactiveLocError.includes(FORMOSA_CAPITAL_LOCALITY_ID) &&
          inactiveLocError.toLowerCase().includes("inactiva") &&
          inactiveLocError.includes("pnpm georef:sync") &&
          retiroCreatedOnInactive === null &&
          cadeteriaCreatedOnInactive === null &&
          zoneCreatedOnInactive === null,
        "Si la localidad 34014020 existe pero está inactiva, el seed falla con error claro y no crea métodos ni zonas",
        JSON.stringify({
          inactiveLocError,
          retiroCreatedOnInactive,
          cadeteriaCreatedOnInactive,
          zoneCreatedOnInactive,
        })
      );
    });

    // =========================================================================
    // 4. INTEGRIDAD REFERENCIAL (RESTRICT), SYNC CON BAJA LÓGICA Y ZONAS ÚNICAS
    // =========================================================================
    console.log("\n--- 4. ShippingZoneEntry: Restrict, sync con baja lógica e índices únicos parciales ---");

    // 4.0 Verificar en pg_indexes la existencia exacta de los dos índices únicos parciales
    const partialIndexes = await prisma.$queryRaw<
      Array<{ indexname: string; indexdef: string }>
    >`
      SELECT indexname, indexdef
      FROM pg_indexes
      WHERE schemaname = current_schema()
        AND tablename = 'ShippingZoneEntry'
        AND indexname IN (
          'ShippingZoneEntry_shippingMethodId_provinceId_provincia_key',
          'ShippingZoneEntry_shippingMethodId_localityId_localidad_key'
        )
      ORDER BY indexname ASC
    `;

    const provPartialIdx = partialIndexes.find(
      (idx) =>
        idx.indexname ===
        "ShippingZoneEntry_shippingMethodId_provinceId_provincia_key"
    );
    const locPartialIdx = partialIndexes.find(
      (idx) =>
        idx.indexname ===
        "ShippingZoneEntry_shippingMethodId_localityId_localidad_key"
    );

    assert(
      provPartialIdx !== undefined &&
        provPartialIdx.indexdef.includes("CREATE UNIQUE INDEX") &&
        provPartialIdx.indexdef.includes("WHERE") &&
        provPartialIdx.indexdef.includes("PROVINCIA") &&
        locPartialIdx !== undefined &&
        locPartialIdx.indexdef.includes("CREATE UNIQUE INDEX") &&
        locPartialIdx.indexdef.includes("WHERE") &&
        locPartialIdx.indexdef.includes("LOCALIDAD"),
      "pg_indexes confirma la existencia de los dos índices únicos parciales de ShippingZoneEntry (PROVINCIA y LOCALIDAD)",
      JSON.stringify(partialIndexes)
    );

    await runInRolledBackTx(async (tx) => {
      await tx.georefLocality.updateMany({ data: { active: false } });
      await tx.georefProvince.updateMany({ data: { active: false } });
      await syncGeorefCatalogFromCsv(provincesCsv, localitiesCsv, { tx });

      // 4a. ShippingZoneEntry impide borrar físicamente la localidad (onDelete: Restrict)
      // y la localidad sobrevive (active=false) tras un sync que la omite
      const piraneId = "34056030"; // Pirané (Formosa)
      const piraneMethod = await tx.shippingMethod.create({
        data: {
          name: "Envío Pirané Test",
          type: "DOMICILIO",
          price: 4500,
          estimatedDaysMin: 1,
          estimatedDaysMax: 3,
          zoneMode: "PROVINCIA_LOCALIDAD",
          zoneEntries: {
            create: [
              {
                kind: "LOCALIDAD",
                provinceId: FORMOSA_PROVINCE_ID,
                localityId: piraneId,
              },
            ],
          },
        },
        include: { zoneEntries: true },
      });

      const deleteReferencedLoc = await expectConstraintRejection(
        tx,
        "sp_delete_loc_referenced_by_zone",
        () => tx.georefLocality.delete({ where: { id: piraneId } })
      );

      // Sync que omite Pirané (9/10 = 90%, dentro del umbral permitido sin --force)
      const localitiesWithoutPirane = removeCsvDataRowsById(
        localitiesCsv,
        new Set([piraneId])
      );
      const syncRes = await syncGeorefCatalogFromCsv(
        provincesCsv,
        localitiesWithoutPirane,
        { tx }
      );

      const piraneAfterSync = await tx.georefLocality.findUnique({
        where: { id: piraneId },
      });
      const entryAfterSync = await tx.shippingZoneEntry.findUnique({
        where: { id: piraneMethod.zoneEntries[0]!.id },
        include: { locality: true },
      });

      assert(
        deleteReferencedLoc.rejected &&
          syncRes.localitiesDeactivated === 1 &&
          piraneAfterSync !== null &&
          piraneAfterSync.active === false &&
          entryAfterSync !== null &&
          entryAfterSync.locality?.id === piraneId &&
          entryAfterSync.locality?.active === false,
        "ShippingZoneEntry impide borrar la localidad (Restrict) y tras un sync que la omite sigue existiendo con active=false",
        JSON.stringify({ deleteReferencedLoc, syncRes, piraneAfterSync })
      );

      // 4b. Índices únicos parciales (PROVINCIA, LOCALIDAD) y unicidad de EXCLUSION_LOCALIDAD
      // Re-sincronizar fixture completo para tener todas las localidades activas
      await syncGeorefCatalogFromCsv(provincesCsv, localitiesCsv, { tx });

      const zoneTestMethod = await tx.shippingMethod.create({
        data: {
          name: "Envío Interior Formosa Test",
          type: "DOMICILIO",
          price: 6000,
          estimatedDaysMin: 2,
          estimatedDaysMax: 5,
          zoneMode: "PROVINCIA_LOCALIDAD",
        },
      });

      // Crear entrada PROVINCIA (Formosa 34)
      const provEntry = await tx.shippingZoneEntry.create({
        data: {
          shippingMethodId: zoneTestMethod.id,
          kind: "PROVINCIA",
          provinceId: FORMOSA_PROVINCE_ID,
        },
      });

      // Intentar duplicar PROVINCIA (34) en el mismo método -> debe fallar por índice único parcial
      const dupProvRes = await expectConstraintRejection(
        tx,
        "sp_dup_province_entry",
        () =>
          tx.shippingZoneEntry.create({
            data: {
              shippingMethodId: zoneTestMethod.id,
              kind: "PROVINCIA",
              provinceId: FORMOSA_PROVINCE_ID,
            },
          })
      );

      assert(
        dupProvRes.rejected,
        "Índice único parcial impide duplicar entrada PROVINCIA (shippingMethodId, provinceId) en el mismo método",
        dupProvRes.errorMessage
      );

      // Crear entrada EXCLUSION_LOCALIDAD colgando de provEntry (Formosa Capital 34014020)
      const exclEntry = await tx.shippingZoneEntry.create({
        data: {
          shippingMethodId: zoneTestMethod.id,
          kind: "EXCLUSION_LOCALIDAD",
          provinceId: FORMOSA_PROVINCE_ID,
          localityId: FORMOSA_CAPITAL_LOCALITY_ID,
          parentEntryId: provEntry.id,
        },
      });

      // Intentar duplicar EXCLUSION_LOCALIDAD (parentEntryId, localityId) -> debe fallar
      const dupExclRes = await expectConstraintRejection(
        tx,
        "sp_dup_exclusion_entry",
        () =>
          tx.shippingZoneEntry.create({
            data: {
              shippingMethodId: zoneTestMethod.id,
              kind: "EXCLUSION_LOCALIDAD",
              provinceId: FORMOSA_PROVINCE_ID,
              localityId: FORMOSA_CAPITAL_LOCALITY_ID,
              parentEntryId: provEntry.id,
            },
          })
      );

      assert(
        dupExclRes.rejected,
        "Constraint único (parentEntryId, localityId) impide duplicar EXCLUSION_LOCALIDAD en la misma entrada PROVINCIA",
        dupExclRes.errorMessage
      );

      // Crear entrada LOCALIDAD (Clorinda 34049010) en otro método e intentar duplicarla
      const clorindaId = "34049010";
      const locTestMethod = await tx.shippingMethod.create({
        data: {
          name: "Envío Clorinda Test",
          type: "DOMICILIO",
          price: 5500,
          estimatedDaysMin: 2,
          estimatedDaysMax: 4,
          zoneMode: "PROVINCIA_LOCALIDAD",
          zoneEntries: {
            create: [
              {
                kind: "LOCALIDAD",
                provinceId: FORMOSA_PROVINCE_ID,
                localityId: clorindaId,
              },
            ],
          },
        },
      });

      const dupLocRes = await expectConstraintRejection(
        tx,
        "sp_dup_locality_entry",
        () =>
          tx.shippingZoneEntry.create({
            data: {
              shippingMethodId: locTestMethod.id,
              kind: "LOCALIDAD",
              provinceId: FORMOSA_PROVINCE_ID,
              localityId: clorindaId,
            },
          })
      );

      assert(
        dupLocRes.rejected,
        "Índice único parcial impide duplicar entrada LOCALIDAD (shippingMethodId, localityId) en el mismo método",
        dupLocRes.errorMessage
      );

      // Verificar que borrar la entrada padre PROVINCIA borra en cascada su EXCLUSION_LOCALIDAD
      await tx.shippingZoneEntry.delete({ where: { id: provEntry.id } });
      const exclAfterParentDelete = await tx.shippingZoneEntry.findUnique({
        where: { id: exclEntry.id },
      });

      assert(
        exclAfterParentDelete === null,
        "Borrar una entrada PROVINCIA elimina en cascada sus entradas EXCLUSION_LOCALIDAD"
      );
    });

    // =========================================================================
    // 5. PERMISO RBAC ecommerce.envios_configurar (S12)
    // =========================================================================
    console.log("\n--- 5. Permiso RBAC ecommerce.envios_configurar ---");

    const shippingPerm = await prisma.permission.findUnique({
      where: { code: SHIPPING_CONFIG_PERMISSION },
    });

    const [adminProfile, cajeroProfile, vendedorProfile] = await Promise.all([
      prisma.profile.findUnique({
        where: { name: "Administrador" },
        include: { permissions: { include: { permission: true } } },
      }),
      prisma.profile.findUnique({
        where: { name: "Cajero Mostrador" },
        include: { permissions: { include: { permission: true } } },
      }),
      prisma.profile.findUnique({
        where: { name: "Vendedor Salón" },
        include: { permissions: { include: { permission: true } } },
      }),
    ]);

    const adminHasPerm =
      adminProfile?.permissions.some(
        (pp) => pp.permission.code === SHIPPING_CONFIG_PERMISSION
      ) ?? false;
    const cajeroHasPerm =
      cajeroProfile?.permissions.some(
        (pp) => pp.permission.code === SHIPPING_CONFIG_PERMISSION
      ) ?? false;
    const vendedorHasPerm =
      vendedorProfile?.permissions.some(
        (pp) => pp.permission.code === SHIPPING_CONFIG_PERMISSION
      ) ?? false;

    const adminUser = await prisma.user.findFirst({
      where: { username: "admin" },
      include: USER_WITH_PERMISSIONS_INCLUDE,
    });
    const adminEffectivePerms = adminUser
      ? resolveUserEffectivePermissions(adminUser)
      : [];

    assert(
      shippingPerm !== null &&
        shippingPerm.code === "ecommerce.envios_configurar" &&
        shippingPerm.module === "ECOMMERCE" &&
        adminHasPerm &&
        !cajeroHasPerm &&
        !vendedorHasPerm &&
        adminEffectivePerms.includes("ecommerce.envios_configurar"),
      "Permiso RBAC 'ecommerce.envios_configurar' (módulo ECOMMERCE) existe y está asignado a Administrador (y no a Cajero/Vendedor)",
      JSON.stringify({
        shippingPerm,
        adminHasPerm,
        cajeroHasPerm,
        vendedorHasPerm,
      })
    );

    // =========================================================================
    // 6. VERIFICACIÓN DE AISLAMIENTO ESTRICTO (ROLLBACK TOTAL)
    // =========================================================================
    console.log("\n--- 6. Verificación de aislamiento total de la base de datos ---");

    const [
      salesAfter,
      webSalesAfter,
      methodsAfter,
      zoneEntriesAfter,
      provincesAfter,
      localitiesAfter,
      permissionsAfter,
    ] = await Promise.all([
      prisma.sale.count(),
      prisma.sale.count({ where: { channel: "WEB" } }),
      prisma.shippingMethod.count(),
      prisma.shippingZoneEntry.count(),
      prisma.georefProvince.count(),
      prisma.georefLocality.count(),
      prisma.permission.count(),
    ]);

    assert(
      salesBefore === salesAfter &&
        webSalesBefore === webSalesAfter &&
        methodsBefore === methodsAfter &&
        zoneEntriesBefore === zoneEntriesAfter &&
        provincesBefore === provincesAfter &&
        localitiesBefore === localitiesAfter &&
        permissionsBefore === permissionsAfter,
      "Conteos de BD (Sale, ShippingMethod, ShippingZoneEntry, Georef, Permission) idénticos antes y después de la suite",
      JSON.stringify({
        before: {
          salesBefore,
          webSalesBefore,
          methodsBefore,
          zoneEntriesBefore,
          provincesBefore,
          localitiesBefore,
          permissionsBefore,
        },
        after: {
          salesAfter,
          webSalesAfter,
          methodsAfter,
          zoneEntriesAfter,
          provincesAfter,
          localitiesAfter,
          permissionsAfter,
        },
      })
    );

    console.log("\n=================================================================");
    console.log(`📊 RESULTADOS RF-19 (PARTE 2): ${passed} aprobadas, ${failed} fallidas.`);
    console.log("=================================================================\n");

    if (failed > 0) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error("Error fatal ejecutando suite RF-19 (Parte 2):", error);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

runRf19ShippingSchemaSeedTests();
