import fs from "fs/promises";
import path from "path";
import {
  ShippingMethodType,
  ShippingZoneMode,
  type Prisma,
} from "@prisma/client";
import { prisma } from "../src/lib/prisma";
import { syncGeorefCatalogFromCsv } from "../src/server/services/georefSyncService";
import {
  FORMOSA_CAPITAL_LOCALITY_ID,
  FORMOSA_PROVINCE_ID,
  SHIPPING_CONFIG_PERMISSION,
  SHIPPING_SYSTEM_KEYS,
  seedDefaultShippingMethods,
} from "../src/server/services/shippingSeedService";
import {
  S20_ERR_EXCLUDED_LOCALITY_INVALID,
  S20_ERR_EXCLUDED_LOCALITY_WRONG_PROVINCE,
  S20_ERR_EXCLUSION_ONLY_ON_PROVINCE,
  S20_ERR_LOCALITY_INCLUDED_AND_EXCLUDED,
  formatShippingZonePreview,
} from "../src/schemas/shippingConfig";
import {
  createShippingMethodService,
  deleteShippingMethodService,
  listGeorefLocalitiesAdminService,
  listGeorefProvincesAdminService,
  listShippingMethodsAdminService,
  reorderShippingMethodsService,
  toggleShippingMethodActiveService,
  updateShippingMethodService,
} from "../src/server/services/shippingConfigService";
import {
  createShippingMethodAction,
  deleteShippingMethodAction,
  listGeorefLocalitiesAdminAction,
  listGeorefProvincesAdminAction,
  listShippingMethodsAdminAction,
  reorderShippingMethodsAction,
  toggleShippingMethodActiveAction,
  updateShippingMethodAction,
} from "../src/server/actions/shippingConfigActions";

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

const CLORINDA_LOCALITY_ID = "34049010";
const PIRANE_LOCALITY_ID = "34056030";
const CHACO_PROVINCE_ID = "22";
const RESISTENCIA_LOCALITY_ID = "22140060";

interface TestActors {
  authorizedDirectUserId: string;
  authorizedInheritedUserId: string;
  unauthorizedUserId: string;
  unauthorizedAdminRoleNoPermUserId: string;
}

async function setupCatalogAndActorsInTx(
  tx: Prisma.TransactionClient,
  provincesCsv: string,
  localitiesCsv: string
): Promise<TestActors> {
  // Sincronizar catálogo fixture en la transacción aislada
  await tx.georefLocality.updateMany({ data: { active: false } });
  await tx.georefProvince.updateMany({ data: { active: false } });
  await syncGeorefCatalogFromCsv(provincesCsv, localitiesCsv, {
    tx,
    force: true,
  });

  // Asegurar permiso ecommerce.envios_configurar
  const shippingPerm = await tx.permission.upsert({
    where: { code: SHIPPING_CONFIG_PERMISSION },
    create: {
      code: SHIPPING_CONFIG_PERMISSION,
      module: "ECOMMERCE",
      description: "Configurar métodos, tarifas y zonas de envío de la tienda online",
    },
    update: {},
  });

  // Perfil con permiso directo
  const directProfile = await tx.profile.create({
    data: {
      name: "Test_Logistica_Directa_RF19",
      level: 50,
      permissions: {
        create: [{ permissionId: shippingPerm.id }],
      },
    },
  });

  // Perfil hijo que hereda el permiso del padre
  const childProfile = await tx.profile.create({
    data: {
      name: "Test_Logistica_Heredada_RF19",
      level: 30,
      parentProfileId: directProfile.id,
    },
  });

  // Perfil SIN ecommerce.envios_configurar
  const noPermProfile = await tx.profile.create({
    data: {
      name: "Test_SinPermiso_Envios_RF19",
      level: 10,
    },
  });

  // Perfil nivel 100 con role ADMIN pero SIN el permiso ecommerce.envios_configurar
  const adminNoPermProfile = await tx.profile.create({
    data: {
      name: "Test_AdminSinPermiso_Envios_RF19",
      level: 100,
    },
  });

  const authorizedDirectUser = await tx.user.create({
    data: {
      email: "test-rf19-direct@matacos.local",
      username: "test_rf19_direct",
      name: "Test Logística Directa",
      password: "hashed-test-password",
      role: "DESPACHO",
      profileId: directProfile.id,
      active: true,
    },
  });

  const authorizedInheritedUser = await tx.user.create({
    data: {
      email: "test-rf19-inherited@matacos.local",
      username: "test_rf19_inherited",
      name: "Test Logística Heredada",
      password: "hashed-test-password",
      role: "DESPACHO",
      profileId: childProfile.id,
      active: true,
    },
  });

  const unauthorizedUser = await tx.user.create({
    data: {
      email: "test-rf19-noperm@matacos.local",
      username: "test_rf19_noperm",
      name: "Test Cajero Sin Permiso",
      password: "hashed-test-password",
      role: "CAJERO",
      profileId: noPermProfile.id,
      active: true,
    },
  });

  const unauthorizedAdminRoleNoPermUser = await tx.user.create({
    data: {
      email: "test-rf19-admin-noperm@matacos.local",
      username: "test_rf19_admin_noperm",
      name: "Test Admin Sin Permiso Envíos",
      password: "hashed-test-password",
      role: "ADMIN",
      profileId: adminNoPermProfile.id,
      active: true,
    },
  });

  return {
    authorizedDirectUserId: authorizedDirectUser.id,
    authorizedInheritedUserId: authorizedInheritedUser.id,
    unauthorizedUserId: unauthorizedUser.id,
    unauthorizedAdminRoleNoPermUserId: unauthorizedAdminRoleNoPermUser.id,
  };
}

async function runRf19ShippingAdminTests() {
  console.log("=================================================================");
  console.log("🧪 SUITE DE PRUEBAS RF-19 (PARTE 3a): ABM ADMIN MÉTODOS DE ENVÍO");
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

  // Snapshot previo de BD para verificar aislamiento absoluto al finalizar
  const [
    salesBefore,
    methodsBefore,
    zoneEntriesBefore,
    provincesBefore,
    localitiesBefore,
    usersBefore,
    profilesBefore,
  ] = await Promise.all([
    prisma.sale.count(),
    prisma.shippingMethod.count(),
    prisma.shippingZoneEntry.count(),
    prisma.georefProvince.count(),
    prisma.georefLocality.count(),
    prisma.user.count(),
    prisma.profile.count(),
  ]);

  try {
    // =========================================================================
    // 1. PERMISO RBAC ecommerce.envios_configurar (S12, Criterio 13)
    // =========================================================================
    console.log("--- 1. Permiso RBAC ecommerce.envios_configurar (lectura y escritura) ---");

    // 1a. Server Actions sin sesión activa -> deniegan lectura y escritura
    const [
      unauthListRes,
      unauthProvsRes,
      unauthLocsRes,
      unauthCreateRes,
      unauthUpdateRes,
      unauthToggleRes,
      unauthDeleteRes,
      unauthReorderRes,
    ] = await Promise.all([
      listShippingMethodsAdminAction(),
      listGeorefProvincesAdminAction(),
      listGeorefLocalitiesAdminAction({ provinceId: FORMOSA_PROVINCE_ID }),
      createShippingMethodAction({
        name: "No debería crearse",
        type: "DOMICILIO",
        price: 1000,
        estimatedDaysMin: 1,
        estimatedDaysMax: 2,
        zoneMode: "TODO_EL_PAIS",
        zoneEntries: [],
      }),
      updateShippingMethodAction({
        id: "00000000-0000-4000-8000-000000000001",
        name: "No debería editarse",
        type: "DOMICILIO",
        price: 1000,
        estimatedDaysMin: 1,
        estimatedDaysMax: 2,
        zoneMode: "TODO_EL_PAIS",
        zoneEntries: [],
      }),
      toggleShippingMethodActiveAction({
        id: "00000000-0000-4000-8000-000000000001",
        active: false,
      }),
      deleteShippingMethodAction({
        id: "00000000-0000-4000-8000-000000000001",
      }),
      reorderShippingMethodsAction({
        items: [
          { id: "00000000-0000-4000-8000-000000000001", displayOrder: 0 },
        ],
      }),
    ]);

    assert(
      !unauthListRes.success &&
        !unauthProvsRes.success &&
        !unauthLocsRes.success &&
        !unauthCreateRes.success &&
        !unauthUpdateRes.success &&
        !unauthToggleRes.success &&
        !unauthDeleteRes.success &&
        !unauthReorderRes.success,
      "Server Actions sin sesión rechazan todas las operaciones de lectura y escritura",
      JSON.stringify({
        unauthListRes,
        unauthCreateRes,
      })
    );

    // 1b. Usuario sin permiso (y usuario con role ADMIN pero sin el permiso explícito) no puede leer ni escribir
    await runInRolledBackTx(async (tx) => {
      const actors = await setupCatalogAndActorsInTx(
        tx,
        provincesCsv,
        localitiesCsv
      );
      await seedDefaultShippingMethods({ tx });

      const existingMethods = await tx.shippingMethod.findMany();
      const targetMethod = existingMethods[0]!;
      const countBefore = existingMethods.length;

      for (const [label, userId] of [
        ["Cajero sin permiso", actors.unauthorizedUserId],
        ["Perfil sin ecommerce.envios_configurar", actors.unauthorizedAdminRoleNoPermUserId],
      ] as const) {
        const listRes = await listShippingMethodsAdminService(userId, { tx });
        const provsRes = await listGeorefProvincesAdminService(userId, { tx });
        const locsRes = await listGeorefLocalitiesAdminService(
          userId,
          { provinceId: FORMOSA_PROVINCE_ID },
          { tx }
        );
        const createRes = await createShippingMethodService(
          userId,
          {
            name: "Intento no autorizado",
            type: "DOMICILIO",
            price: 1500,
            estimatedDaysMin: 1,
            estimatedDaysMax: 3,
            zoneMode: "TODO_EL_PAIS",
            zoneEntries: [],
          },
          { tx }
        );
        const updateRes = await updateShippingMethodService(
          userId,
          {
            id: targetMethod.id,
            name: "Intento edición",
            type: "RETIRO",
            price: 0,
            estimatedDaysMin: 0,
            estimatedDaysMax: 1,
            zoneMode: "TODO_EL_PAIS",
            zoneEntries: [],
          },
          { tx }
        );
        const toggleRes = await toggleShippingMethodActiveService(
          userId,
          { id: targetMethod.id, active: false },
          { tx }
        );
        const deleteRes = await deleteShippingMethodService(
          userId,
          { id: targetMethod.id },
          { tx }
        );
        const reorderRes = await reorderShippingMethodsService(
          userId,
          { items: [{ id: targetMethod.id, displayOrder: 99 }] },
          { tx }
        );

        const countAfter = await tx.shippingMethod.count();
        const reloadedTarget = await tx.shippingMethod.findUnique({
          where: { id: targetMethod.id },
        });

        assert(
          !listRes.success &&
            listRes.data === undefined &&
            !provsRes.success &&
            provsRes.data === undefined &&
            !locsRes.success &&
            locsRes.data === undefined &&
            !createRes.success &&
            !updateRes.success &&
            !toggleRes.success &&
            !deleteRes.success &&
            !reorderRes.success &&
            countAfter === countBefore &&
            reloadedTarget?.name === targetMethod.name &&
            reloadedTarget?.active === targetMethod.active &&
            reloadedTarget?.displayOrder === targetMethod.displayOrder,
          `${label}: acceso denegado en lectura y escritura sin persistir ningún cambio`,
          JSON.stringify({
            listErr: listRes.error,
            createErr: createRes.error,
            countBefore,
            countAfter,
          })
        );
      }

      // 1c. Usuario con permiso directo y usuario con permiso heredado pueden leer y crear
      const directList = await listShippingMethodsAdminService(
        actors.authorizedDirectUserId,
        { tx }
      );
      const inheritedList = await listShippingMethodsAdminService(
        actors.authorizedInheritedUserId,
        { tx }
      );
      assert(
        directList.success &&
          (directList.data?.methods.length ?? 0) >= 2 &&
          inheritedList.success &&
          (inheritedList.data?.methods.length ?? 0) >= 2,
        "Perfiles con permiso ecommerce.envios_configurar (directo y heredado) pueden listar métodos y datos de retiro",
        JSON.stringify({
          directCount: directList.data?.methods.length,
          inheritedCount: inheritedList.data?.methods.length,
        })
      );
    });

    // =========================================================================
    // 2. REGLAS DE EXCLUSIÓN S20 CON MENSAJES EXACTOS Y ATOMICIDAD (Criterios 25–27)
    // =========================================================================
    console.log("\n--- 2. Validaciones S20 (mensajes exactos + rechazo no guarda nada) ---");

    await runInRolledBackTx(async (tx) => {
      const actors = await setupCatalogAndActorsInTx(
        tx,
        provincesCsv,
        localitiesCsv
      );
      const userId = actors.authorizedDirectUserId;

      // Marcar Pirané (34056030) inactiva para probar rechazo de localidad excluida inactiva
      await tx.georefLocality.update({
        where: { id: PIRANE_LOCALITY_ID },
        data: { active: false },
      });

      const methodsBeforeS20 = await tx.shippingMethod.count();
      const entriesBeforeS20 = await tx.shippingZoneEntry.count();

      // 2a. Exclusiones en una entrada LOCALIDAD -> mensaje exacto S20 #1
      const exclOnLocality = await createShippingMethodService(
        userId,
        {
          name: "Método Inválido 1",
          type: "DOMICILIO",
          price: 3000,
          estimatedDaysMin: 1,
          estimatedDaysMax: 3,
          zoneMode: "PROVINCIA_LOCALIDAD",
          zoneEntries: [
            {
              kind: "LOCALIDAD",
              provinceId: FORMOSA_PROVINCE_ID,
              localityId: FORMOSA_CAPITAL_LOCALITY_ID,
              excludedLocalityIds: [CLORINDA_LOCALITY_ID],
            },
          ],
        },
        { tx }
      );

      assert(
        !exclOnLocality.success &&
          exclOnLocality.error === S20_ERR_EXCLUSION_ONLY_ON_PROVINCE,
        `S20 #1: exclusiones en entrada LOCALIDAD rechazadas con mensaje exacto`,
        JSON.stringify(exclOnLocality)
      );

      // 2b. Localidad excluida inexistente -> mensaje exacto S20 #2
      const exclNonExistent = await createShippingMethodService(
        userId,
        {
          name: "Método Inválido 2a",
          type: "DOMICILIO",
          price: 6000,
          estimatedDaysMin: 2,
          estimatedDaysMax: 4,
          zoneMode: "PROVINCIA_LOCALIDAD",
          zoneEntries: [
            {
              kind: "PROVINCIA",
              provinceId: FORMOSA_PROVINCE_ID,
              excludedLocalityIds: ["99999999"],
            },
          ],
        },
        { tx }
      );

      assert(
        !exclNonExistent.success &&
          exclNonExistent.error === S20_ERR_EXCLUDED_LOCALITY_INVALID,
        `S20 #2a: localidad excluida inexistente rechazada con mensaje exacto`,
        JSON.stringify(exclNonExistent)
      );

      // 2c. Localidad excluida inactiva -> mensaje exacto S20 #2
      const exclInactive = await createShippingMethodService(
        userId,
        {
          name: "Método Inválido 2b",
          type: "DOMICILIO",
          price: 6000,
          estimatedDaysMin: 2,
          estimatedDaysMax: 4,
          zoneMode: "PROVINCIA_LOCALIDAD",
          zoneEntries: [
            {
              kind: "PROVINCIA",
              provinceId: FORMOSA_PROVINCE_ID,
              excludedLocalityIds: [PIRANE_LOCALITY_ID],
            },
          ],
        },
        { tx }
      );

      assert(
        !exclInactive.success &&
          exclInactive.error === S20_ERR_EXCLUDED_LOCALITY_INVALID,
        `S20 #2b: localidad excluida inactiva rechazada con mensaje exacto`,
        JSON.stringify(exclInactive)
      );

      // 2d. Localidad excluida de otra provincia (Chaco en entrada Formosa) -> mensaje exacto S20 #3
      const exclWrongProvince = await createShippingMethodService(
        userId,
        {
          name: "Método Inválido 3",
          type: "DOMICILIO",
          price: 6000,
          estimatedDaysMin: 2,
          estimatedDaysMax: 4,
          zoneMode: "PROVINCIA_LOCALIDAD",
          zoneEntries: [
            {
              kind: "PROVINCIA",
              provinceId: FORMOSA_PROVINCE_ID,
              excludedLocalityIds: [RESISTENCIA_LOCALITY_ID],
            },
          ],
        },
        { tx }
      );

      assert(
        !exclWrongProvince.success &&
          exclWrongProvince.error === S20_ERR_EXCLUDED_LOCALITY_WRONG_PROVINCE,
        `S20 #3: localidad excluida de otra provincia (Chaco en Formosa) rechazada con mensaje exacto`,
        JSON.stringify(exclWrongProvince)
      );

      // 2e. Misma localidad incluida como LOCALIDAD y excluida en PROVINCIA -> mensaje exacto S20 #4
      const conflictInclExcl = await createShippingMethodService(
        userId,
        {
          name: "Método Inválido 4",
          type: "DOMICILIO",
          price: 6000,
          estimatedDaysMin: 2,
          estimatedDaysMax: 4,
          zoneMode: "PROVINCIA_LOCALIDAD",
          zoneEntries: [
            {
              kind: "PROVINCIA",
              provinceId: FORMOSA_PROVINCE_ID,
              excludedLocalityIds: [FORMOSA_CAPITAL_LOCALITY_ID],
            },
            {
              kind: "LOCALIDAD",
              provinceId: FORMOSA_PROVINCE_ID,
              localityId: FORMOSA_CAPITAL_LOCALITY_ID,
            },
          ],
        },
        { tx }
      );

      assert(
        !conflictInclExcl.success &&
          conflictInclExcl.error === S20_ERR_LOCALITY_INCLUDED_AND_EXCLUDED,
        `S20 #4: misma localidad incluida y excluida a la vez rechazada con mensaje exacto`,
        JSON.stringify(conflictInclExcl)
      );

      const methodsAfterS20Creates = await tx.shippingMethod.count();
      const entriesAfterS20Creates = await tx.shippingZoneEntry.count();

      assert(
        methodsAfterS20Creates === methodsBeforeS20 &&
          entriesAfterS20Creates === entriesBeforeS20,
        "Ninguno de los 5 rechazos S20 en alta persistió métodos ni entradas de zona",
        JSON.stringify({
          methodsBeforeS20,
          methodsAfterS20Creates,
          entriesBeforeS20,
          entriesAfterS20Creates,
        })
      );

      // 2f. Crear método válido "Envío interior de Formosa" (Formosa excepto Formosa) y verificar que un rechazo al EDITAR no altera nada
      const createdInterior = await createShippingMethodService(
        userId,
        {
          name: "Envío interior de Formosa",
          description: "Entrega a localidades del interior provincial",
          type: "DOMICILIO",
          price: 6000,
          estimatedDaysMin: 2,
          estimatedDaysMax: 4,
          minOrderAmount: 10000,
          maxOrderAmount: 250000,
          freeShippingFromAmount: 80000,
          trackingUrlTemplate: "https://seguimiento.ejemplo.com/{codigo}",
          zoneMode: "PROVINCIA_LOCALIDAD",
          zoneEntries: [
            {
              kind: "PROVINCIA",
              provinceId: FORMOSA_PROVINCE_ID,
              excludedLocalityIds: [FORMOSA_CAPITAL_LOCALITY_ID],
            },
          ],
        },
        { tx }
      );

      assert(
        createdInterior.success &&
          createdInterior.data !== undefined &&
          createdInterior.data.requiresAddress === true &&
          createdInterior.data.zonePreview ===
            "Formosa (toda la provincia) excepto: Formosa",
        "Creación válida 'Envío interior de Formosa': vista previa exacta 'Formosa (toda la provincia) excepto: Formosa' y requiresAddress=true",
        JSON.stringify(createdInterior)
      );

      // Intentar editar cambiando nombre, precio y excluyendo una localidad de Chaco -> debe rechazar sin tocar nada
      const failedEdit = await updateShippingMethodService(
        userId,
        {
          id: createdInterior.data!.id,
          name: "Nombre alterado que no debe guardarse",
          type: "DOMICILIO",
          price: 9999,
          estimatedDaysMin: 1,
          estimatedDaysMax: 2,
          zoneMode: "PROVINCIA_LOCALIDAD",
          zoneEntries: [
            {
              kind: "PROVINCIA",
              provinceId: FORMOSA_PROVINCE_ID,
              excludedLocalityIds: [RESISTENCIA_LOCALITY_ID],
            },
          ],
        },
        { tx }
      );

      const reloadedInterior = await tx.shippingMethod.findUnique({
        where: { id: createdInterior.data!.id },
        include: { zoneEntries: true },
      });

      assert(
        !failedEdit.success &&
          failedEdit.error === S20_ERR_EXCLUDED_LOCALITY_WRONG_PROVINCE &&
          reloadedInterior !== null &&
          reloadedInterior.name === "Envío interior de Formosa" &&
          Number(reloadedInterior.price) === 6000 &&
          reloadedInterior.zoneEntries.length === 2,
        "Rechazo S20 al editar un método existente no modifica ni nombre, ni precio, ni sus entradas previas",
        JSON.stringify({ failedEdit, reloadedInterior })
      );

      // 2g (Obs 2c). Edición exitosa que reemplaza zonas y exclusiones -> las exclusiones viejas desaparecen
      const replacedZonesEdit = await updateShippingMethodService(
        userId,
        {
          id: createdInterior.data!.id,
          name: "Envío interior de Formosa (actualizado)",
          type: "DOMICILIO",
          price: 6500,
          estimatedDaysMin: 2,
          estimatedDaysMax: 4,
          zoneMode: "PROVINCIA_LOCALIDAD",
          zoneEntries: [
            {
              kind: "PROVINCIA",
              provinceId: FORMOSA_PROVINCE_ID,
              excludedLocalityIds: [CLORINDA_LOCALITY_ID],
            },
          ],
        },
        { tx }
      );

      const dbEntriesAfterReplace = await tx.shippingZoneEntry.findMany({
        where: { shippingMethodId: createdInterior.data!.id },
      });
      const dbExcludedIds = dbEntriesAfterReplace
        .filter((e) => e.kind === "EXCLUSION_LOCALIDAD")
        .map((e) => e.localityId);

      assert(
        replacedZonesEdit.success &&
          replacedZonesEdit.data?.zonePreview ===
            "Formosa (toda la provincia) excepto: Clorinda" &&
          dbEntriesAfterReplace.length === 2 &&
          dbExcludedIds.length === 1 &&
          dbExcludedIds[0] === CLORINDA_LOCALITY_ID &&
          !dbExcludedIds.includes(FORMOSA_CAPITAL_LOCALITY_ID),
        "Obs (2c): edición exitosa que reemplaza zonas y exclusiones elimina las exclusiones viejas en BD y DTO",
        JSON.stringify({
          preview: replacedZonesEdit.data?.zonePreview,
          dbEntriesAfterReplace,
        })
      );

      // 2h (Obs 2a). Desactivar método y editar precio SIN enviar `active` -> debe seguir inactivo
      const deactivatedInterior = await toggleShippingMethodActiveService(
        userId,
        { id: createdInterior.data!.id, active: false },
        { tx }
      );
      const editedWithoutActive = await updateShippingMethodService(
        userId,
        {
          id: createdInterior.data!.id,
          name: "Envío interior de Formosa (actualizado)",
          type: "DOMICILIO",
          price: 7200,
          estimatedDaysMin: 2,
          estimatedDaysMax: 4,
          zoneMode: "PROVINCIA_LOCALIDAD",
          zoneEntries: [
            {
              kind: "PROVINCIA",
              provinceId: FORMOSA_PROVINCE_ID,
              excludedLocalityIds: [CLORINDA_LOCALITY_ID],
            },
          ],
        },
        { tx }
      );

      assert(
        deactivatedInterior.success &&
          deactivatedInterior.data?.active === false &&
          editedWithoutActive.success &&
          editedWithoutActive.data?.price === 7200 &&
          editedWithoutActive.data?.active === false,
        "Obs (2a): editar un método desactivado sin enviar `active` conserva active=false y actualiza el precio",
        JSON.stringify({
          afterToggle: deactivatedInterior.data?.active,
          afterEdit: {
            price: editedWithoutActive.data?.price,
            active: editedWithoutActive.data?.active,
          },
        })
      );
    });

    // =========================================================================
    // 3. LOCALIDAD Y PROVINCIA INACTIVAS RECHAZADAS COMO ZONA (S17)
    // =========================================================================
    console.log("\n--- 3. Rechazo de provincias/localidades inactivas o inexistentes (S17) ---");

    await runInRolledBackTx(async (tx) => {
      const actors = await setupCatalogAndActorsInTx(
        tx,
        provincesCsv,
        localitiesCsv
      );
      const userId = actors.authorizedDirectUserId;

      await tx.georefLocality.update({
        where: { id: CLORINDA_LOCALITY_ID },
        data: { active: false },
      });
      await tx.georefProvince.update({
        where: { id: CHACO_PROVINCE_ID },
        data: { active: false },
      });

      const beforeCount = await tx.shippingMethod.count();

      const inactiveLocRes = await createShippingMethodService(
        userId,
        {
          name: "Zona Localidad Inactiva",
          type: "DOMICILIO",
          price: 2500,
          estimatedDaysMin: 1,
          estimatedDaysMax: 2,
          zoneMode: "PROVINCIA_LOCALIDAD",
          zoneEntries: [
            {
              kind: "LOCALIDAD",
              provinceId: FORMOSA_PROVINCE_ID,
              localityId: CLORINDA_LOCALITY_ID,
            },
          ],
        },
        { tx }
      );

      const inactiveProvRes = await createShippingMethodService(
        userId,
        {
          name: "Zona Provincia Inactiva",
          type: "DOMICILIO",
          price: 4500,
          estimatedDaysMin: 2,
          estimatedDaysMax: 5,
          zoneMode: "PROVINCIA_LOCALIDAD",
          zoneEntries: [
            {
              kind: "PROVINCIA",
              provinceId: CHACO_PROVINCE_ID,
              excludedLocalityIds: [],
            },
          ],
        },
        { tx }
      );

      const nonexistentLocRes = await createShippingMethodService(
        userId,
        {
          name: "Zona Localidad Inexistente",
          type: "DOMICILIO",
          price: 2500,
          estimatedDaysMin: 1,
          estimatedDaysMax: 2,
          zoneMode: "PROVINCIA_LOCALIDAD",
          zoneEntries: [
            {
              kind: "LOCALIDAD",
              provinceId: FORMOSA_PROVINCE_ID,
              localityId: "34999999",
            },
          ],
        },
        { tx }
      );

      // Localidad activa pero de otra provincia respecto al provinceId declarado
      const mismatchedProvLocRes = await createShippingMethodService(
        userId,
        {
          name: "Localidad de otra provincia",
          type: "DOMICILIO",
          price: 3000,
          estimatedDaysMin: 1,
          estimatedDaysMax: 3,
          zoneMode: "PROVINCIA_LOCALIDAD",
          zoneEntries: [
            {
              kind: "LOCALIDAD",
              provinceId: FORMOSA_PROVINCE_ID,
              localityId: RESISTENCIA_LOCALITY_ID,
            },
          ],
        },
        { tx }
      );

      const afterCount = await tx.shippingMethod.count();

      assert(
        !inactiveLocRes.success &&
          !inactiveProvRes.success &&
          !nonexistentLocRes.success &&
          !mismatchedProvLocRes.success &&
          afterCount === beforeCount,
        "S17: localidad inactiva, provincia inactiva, localidad inexistente y localidad de otra provincia son rechazadas sin persistir nada",
        JSON.stringify({
          inactiveLocErr: inactiveLocRes.error,
          inactiveProvErr: inactiveProvRes.error,
          nonexistentLocErr: nonexistentLocRes.error,
          mismatchedErr: mismatchedProvLocRes.error,
          beforeCount,
          afterCount,
        })
      );

      // Además los selectores de catálogo del admin solo devuelven provincias y localidades ACTIVAS
      const provList = await listGeorefProvincesAdminService(userId, { tx });
      const locList = await listGeorefLocalitiesAdminService(
        userId,
        { provinceId: FORMOSA_PROVINCE_ID },
        { tx }
      );

      assert(
        provList.success &&
          !provList.data!.some((p) => p.id === CHACO_PROVINCE_ID) &&
          locList.success &&
          !locList.data!.some((l) => l.id === CLORINDA_LOCALITY_ID) &&
          locList.data!.some((l) => l.id === FORMOSA_CAPITAL_LOCALITY_ID),
        "Selectores del catálogo devuelven únicamente provincias y localidades activas",
        JSON.stringify({
          provincesCount: provList.data?.length,
          formosaLocalities: locList.data?.map((l) => l.id),
        })
      );
    });

    // =========================================================================
    // 4. BAJA LÓGICA CON PEDIDOS ASOCIADOS (S9) Y PROTECCIÓN DE systemKey
    // =========================================================================
    console.log("\n--- 4. Baja lógica con pedidos asociados (S9) y protección de systemKey ---");

    await runInRolledBackTx(async (tx) => {
      const actors = await setupCatalogAndActorsInTx(
        tx,
        provincesCsv,
        localitiesCsv
      );
      const userId = actors.authorizedDirectUserId;

      await seedDefaultShippingMethods({ tx });

      const retiroSeed = await tx.shippingMethod.findUnique({
        where: { systemKey: SHIPPING_SYSTEM_KEYS.RETIRO_LOCAL },
      });
      const cadeteriaSeed = await tx.shippingMethod.findUnique({
        where: { systemKey: SHIPPING_SYSTEM_KEYS.CADETERIA_FORMOSA },
      });

      // 4a. Métodos con systemKey (RETIRO_LOCAL, CADETERIA_FORMOSA) SIN pedidos asociados NO se pueden borrar físicamente
      const deleteRetiroRes = await deleteShippingMethodService(
        userId,
        { id: retiroSeed!.id },
        { tx }
      );
      const deleteCadeteriaRes = await deleteShippingMethodService(
        userId,
        { id: cadeteriaSeed!.id },
        { tx }
      );

      const retiroStillThere = await tx.shippingMethod.findUnique({
        where: { id: retiroSeed!.id },
      });
      const cadeteriaStillThere = await tx.shippingMethod.findUnique({
        where: { id: cadeteriaSeed!.id },
      });

      // Sí se pueden desactivar
      const deactivateCadeteriaRes = await toggleShippingMethodActiveService(
        userId,
        { id: cadeteriaSeed!.id, active: false },
        { tx }
      );

      assert(
        !deleteRetiroRes.success &&
          deleteRetiroRes.isSystemMethod === true &&
          !deleteCadeteriaRes.success &&
          deleteCadeteriaRes.isSystemMethod === true &&
          retiroStillThere !== null &&
          cadeteriaStillThere !== null &&
          deactivateCadeteriaRes.success &&
          deactivateCadeteriaRes.data?.active === false,
        "Métodos con systemKey (RETIRO_LOCAL y CADETERIA_FORMOSA) sin pedidos no se eliminan físicamente, responden mensaje claro y sí se desactivan",
        JSON.stringify({
          deleteRetiroRes,
          deleteCadeteriaRes,
          deactivateCadeteriaRes,
        })
      );

      // 4b. Método personalizado CON pedido asociado -> no se elimina físicamente, solo se desactiva (S9, Criterio 10)
      const customWithOrder = await createShippingMethodService(
        userId,
        {
          name: "Expreso Regional con Pedidos",
          type: "DOMICILIO",
          price: 5500,
          estimatedDaysMin: 2,
          estimatedDaysMax: 5,
          zoneMode: "TODO_EL_PAIS",
          zoneEntries: [],
        },
        { tx }
      );

      const saleLinked = await tx.sale.create({
        data: {
          channel: "WEB",
          status: "COMPLETADA",
          subtotalGross: 40000,
          total: 45500,
          shippingMethodId: customWithOrder.data!.id,
          shippingMethodName: customWithOrder.data!.name,
          shippingMethodType: ShippingMethodType.DOMICILIO,
          shippingCost: 5500,
          shippingFreeApplied: false,
          shippingZoneMatched: "Todo el país",
        },
      });

      const deleteWithOrderRes = await deleteShippingMethodService(
        userId,
        { id: customWithOrder.data!.id },
        { tx }
      );
      const stillExistsWithOrder = await tx.shippingMethod.findUnique({
        where: { id: customWithOrder.data!.id },
      });
      const deactivateWithOrderRes = await toggleShippingMethodActiveService(
        userId,
        { id: customWithOrder.data!.id, active: false },
        { tx }
      );
      const saleStillReadable = await tx.sale.findUnique({
        where: { id: saleLinked.id },
      });

      assert(
        !deleteWithOrderRes.success &&
          deleteWithOrderRes.hasAssociatedOrders === true &&
          deleteWithOrderRes.ordersCount === 1 &&
          stillExistsWithOrder !== null &&
          deactivateWithOrderRes.success &&
          deactivateWithOrderRes.data?.active === false &&
          saleStillReadable?.shippingMethodId === customWithOrder.data!.id,
        "S9: método con pedidos asociados rechaza borrado físico, se desactiva correctamente y el pedido sigue legible",
        JSON.stringify({ deleteWithOrderRes, deactivateWithOrderRes })
      );

      // 4c. Método personalizado SIN pedidos y sin systemKey -> SÍ puede eliminarse físicamente
      const customNoOrder = await createShippingMethodService(
        userId,
        {
          name: "Envío Temporal Borrable",
          type: "RETIRO",
          price: 0,
          estimatedDaysMin: 0,
          estimatedDaysMax: 1,
          zoneMode: "TODO_EL_PAIS",
          zoneEntries: [],
        },
        { tx }
      );

      assert(
        customNoOrder.success && customNoOrder.data?.requiresAddress === false,
        "S2: método tipo RETIRO deriva requiresAddress = false",
        JSON.stringify(customNoOrder)
      );

      const deleteNoOrderRes = await deleteShippingMethodService(
        userId,
        { id: customNoOrder.data!.id },
        { tx }
      );
      const goneAfterDelete = await tx.shippingMethod.findUnique({
        where: { id: customNoOrder.data!.id },
      });

      assert(
        deleteNoOrderRes.success && goneAfterDelete === null,
        "S9: método personalizado sin pedidos asociados y sin systemKey se elimina físicamente",
        JSON.stringify({ deleteNoOrderRes, goneAfterDelete })
      );

      // 4d (Obs 2c). Borrar un método personalizado CON zonas y exclusiones (sin pedidos) -> borra método y cascada de zonas
      const customWithZones = await createShippingMethodService(
        userId,
        {
          name: "Envío Borrable con Zonas",
          type: "DOMICILIO",
          price: 3800,
          estimatedDaysMin: 1,
          estimatedDaysMax: 3,
          zoneMode: "PROVINCIA_LOCALIDAD",
          zoneEntries: [
            {
              kind: "PROVINCIA",
              provinceId: FORMOSA_PROVINCE_ID,
              excludedLocalityIds: [FORMOSA_CAPITAL_LOCALITY_ID],
            },
          ],
        },
        { tx }
      );

      const entriesBeforeDeleteWithZones = await tx.shippingZoneEntry.count({
        where: { shippingMethodId: customWithZones.data!.id },
      });
      const deleteWithZonesRes = await deleteShippingMethodService(
        userId,
        { id: customWithZones.data!.id },
        { tx }
      );
      const entriesAfterDeleteWithZones = await tx.shippingZoneEntry.count({
        where: { shippingMethodId: customWithZones.data!.id },
      });

      assert(
        customWithZones.success &&
          entriesBeforeDeleteWithZones === 2 &&
          deleteWithZonesRes.success &&
          entriesAfterDeleteWithZones === 0,
        "Obs (2c): borrar método personalizado con zonas y exclusiones elimina el método y todas sus entradas de zona",
        JSON.stringify({
          entriesBeforeDeleteWithZones,
          deleteWithZonesRes,
          entriesAfterDeleteWithZones,
        })
      );

      // 4e (Obs 2b). deleteShippingMethodService captura errores inesperados y no expone detalles de Prisma al cliente
      const fakeBrokenTx = {
        user: tx.user,
        shippingMethod: {
          findUnique: async () => {
            throw new Error(
              "PrismaClientKnownRequestError P2025 internal database failure detail"
            );
          },
        },
      } as unknown as Prisma.TransactionClient;

      let deleteUnexpectedThrew = false;
      let deleteUnexpectedRes: Awaited<
        ReturnType<typeof deleteShippingMethodService>
      > | null = null;
      try {
        deleteUnexpectedRes = await deleteShippingMethodService(
          userId,
          { id: "00000000-0000-4000-8000-000000000099" },
          { tx: fakeBrokenTx }
        );
      } catch {
        deleteUnexpectedThrew = true;
      }

      assert(
        !deleteUnexpectedThrew &&
          deleteUnexpectedRes !== null &&
          !deleteUnexpectedRes.success &&
          typeof deleteUnexpectedRes.error === "string" &&
          deleteUnexpectedRes.error.length > 0 &&
          !deleteUnexpectedRes.error.includes("PrismaClient") &&
          !deleteUnexpectedRes.error.includes("P2025"),
        "Obs (2b): deleteShippingMethodService captura errores inesperados y devuelve mensaje genérico sin exponer detalles técnicos",
        JSON.stringify({ deleteUnexpectedThrew, deleteUnexpectedRes })
      );
    });

    // =========================================================================
    // 5. VALIDACIONES DE MONTOS, DEMORA, URL DE SEGUIMIENTO Y REORDENAMIENTO
    // =========================================================================
    console.log("\n--- 5. Validaciones de montos, demora, URL {codigo} y reordenamiento ---");

    await runInRolledBackTx(async (tx) => {
      const actors = await setupCatalogAndActorsInTx(
        tx,
        provincesCsv,
        localitiesCsv
      );
      const userId = actors.authorizedDirectUserId;

      const beforeCount = await tx.shippingMethod.count();

      // Precio negativo
      const negPrice = await createShippingMethodService(
        userId,
        {
          name: "Precio Negativo",
          type: "DOMICILIO",
          price: -1,
          estimatedDaysMin: 1,
          estimatedDaysMax: 2,
          zoneMode: "TODO_EL_PAIS",
          zoneEntries: [],
        },
        { tx }
      );

      // minOrderAmount > maxOrderAmount
      const invalidRange = await createShippingMethodService(
        userId,
        {
          name: "Rango Invertido",
          type: "DOMICILIO",
          price: 2000,
          estimatedDaysMin: 1,
          estimatedDaysMax: 2,
          minOrderAmount: 50000,
          maxOrderAmount: 30000,
          zoneMode: "TODO_EL_PAIS",
          zoneEntries: [],
        },
        { tx }
      );

      // freeShippingFromAmount === 0 (debe ser > 0)
      const zeroFree = await createShippingMethodService(
        userId,
        {
          name: "Envío Gratis Cero",
          type: "DOMICILIO",
          price: 2000,
          estimatedDaysMin: 1,
          estimatedDaysMax: 2,
          freeShippingFromAmount: 0,
          zoneMode: "TODO_EL_PAIS",
          zoneEntries: [],
        },
        { tx }
      );

      // freeShippingFromAmount negativo
      const negFree = await createShippingMethodService(
        userId,
        {
          name: "Envío Gratis Negativo",
          type: "DOMICILIO",
          price: 2000,
          estimatedDaysMin: 1,
          estimatedDaysMax: 2,
          freeShippingFromAmount: -500,
          zoneMode: "TODO_EL_PAIS",
          zoneEntries: [],
        },
        { tx }
      );

      // estimatedDaysMin > estimatedDaysMax
      const invalidDays = await createShippingMethodService(
        userId,
        {
          name: "Demora Invertida",
          type: "DOMICILIO",
          price: 2000,
          estimatedDaysMin: 5,
          estimatedDaysMax: 2,
          zoneMode: "TODO_EL_PAIS",
          zoneEntries: [],
        },
        { tx }
      );

      // trackingUrlTemplate sin {codigo} y con esquema inseguro
      const trackingNoPlaceholder = await createShippingMethodService(
        userId,
        {
          name: "URL sin placeholder",
          type: "DOMICILIO",
          price: 2000,
          estimatedDaysMin: 1,
          estimatedDaysMax: 2,
          trackingUrlTemplate: "https://seguimiento.ejemplo.com/rastreo",
          zoneMode: "TODO_EL_PAIS",
          zoneEntries: [],
        },
        { tx }
      );
      const trackingUnsafeScheme = await createShippingMethodService(
        userId,
        {
          name: "URL insegura",
          type: "DOMICILIO",
          price: 2000,
          estimatedDaysMin: 1,
          estimatedDaysMax: 2,
          trackingUrlTemplate: "javascript:alert('{codigo}')",
          zoneMode: "TODO_EL_PAIS",
          zoneEntries: [],
        },
        { tx }
      );

      const afterInvalidCount = await tx.shippingMethod.count();

      assert(
        !negPrice.success &&
          !invalidRange.success &&
          !zeroFree.success &&
          !negFree.success &&
          !invalidDays.success &&
          !trackingNoPlaceholder.success &&
          !trackingUnsafeScheme.success &&
          afterInvalidCount === beforeCount,
        "Validaciones de montos (price>=0, min<=max, free>0), demora (min<=max) y URL ({codigo}, http/https) rechazan sin persistir nada",
        JSON.stringify({
          negPrice: negPrice.error,
          invalidRange: invalidRange.error,
          zeroFree: zeroFree.error,
          negFree: negFree.error,
          invalidDays: invalidDays.error,
          trackingNoPlaceholder: trackingNoPlaceholder.error,
          trackingUnsafeScheme: trackingUnsafeScheme.error,
        })
      );

      // Casos borde válidos: price = 0, minOrderAmount === maxOrderAmount, freeShippingFromAmount > 0
      const m1 = await createShippingMethodService(
        userId,
        {
          name: "Envío Borde Válido",
          type: "DOMICILIO",
          price: 0,
          estimatedDaysMin: 0,
          estimatedDaysMax: 0,
          minOrderAmount: 15000,
          maxOrderAmount: 15000,
          freeShippingFromAmount: 1,
          zoneMode: "TODO_EL_PAIS",
          zoneEntries: [],
        },
        { tx }
      );

      const m2 = await createShippingMethodService(
        userId,
        {
          name: "Envío Segundo Orden",
          type: "DOMICILIO",
          price: 4200,
          estimatedDaysMin: 1,
          estimatedDaysMax: 3,
          zoneMode: "PROVINCIA_LOCALIDAD",
          zoneEntries: [
            {
              kind: "PROVINCIA",
              provinceId: FORMOSA_PROVINCE_ID,
              excludedLocalityIds: [],
            },
          ],
        },
        { tx }
      );

      assert(
        m1.success &&
          m2.success &&
          m2.data!.zonePreview === "Formosa (toda la provincia)",
        "Casos borde válidos (price=0, min==max, free>0) y vista previa sin exclusiones ('Formosa (toda la provincia)') funcionan",
        JSON.stringify({ m1: m1.success, m2Preview: m2.data?.zonePreview })
      );

      // Reordenar m2 antes que m1
      const reorderRes = await reorderShippingMethodsService(
        userId,
        {
          items: [
            { id: m2.data!.id, displayOrder: 0 },
            { id: m1.data!.id, displayOrder: 1 },
          ],
        },
        { tx }
      );

      const idxM2 = reorderRes.data?.methods.findIndex((m) => m.id === m2.data!.id) ?? -1;
      const idxM1 = reorderRes.data?.methods.findIndex((m) => m.id === m1.data!.id) ?? -1;

      assert(
        reorderRes.success && idxM2 !== -1 && idxM1 !== -1 && idxM2 < idxM1,
        "Reordenamiento atómico actualiza displayOrder y refleja el nuevo orden al listar",
        JSON.stringify({ idxM2, idxM1 })
      );

      // 5b (Obs 2c). Activar/editar un ID inexistente -> error controlado sin modificar nada
      const missingUuid = "00000000-0000-4000-8000-000000000404";
      const toggleMissing = await toggleShippingMethodActiveService(
        userId,
        { id: missingUuid, active: false },
        { tx }
      );
      const editMissing = await updateShippingMethodService(
        userId,
        {
          id: missingUuid,
          name: "Inexistente",
          type: "DOMICILIO",
          price: 1000,
          estimatedDaysMin: 1,
          estimatedDaysMax: 2,
          zoneMode: "TODO_EL_PAIS",
          zoneEntries: [],
        },
        { tx }
      );

      assert(
        !toggleMissing.success && !editMissing.success,
        "Obs (2c): activar/desactivar y editar un ID inexistente devuelven error controlado",
        JSON.stringify({ toggleMissing, editMissing })
      );

      // 5c (Obs 2c). Reordenar con IDs repetidos o inexistentes -> rechazo sin modificar displayOrder vigente
      const orderBeforeBadReorder = await tx.shippingMethod.findMany({
        where: { id: { in: [m1.data!.id, m2.data!.id] } },
        select: { id: true, displayOrder: true },
        orderBy: { id: "asc" },
      });

      const reorderDuplicate = await reorderShippingMethodsService(
        userId,
        {
          items: [
            { id: m1.data!.id, displayOrder: 10 },
            { id: m1.data!.id, displayOrder: 20 },
          ],
        },
        { tx }
      );
      const reorderMissing = await reorderShippingMethodsService(
        userId,
        {
          items: [
            { id: m1.data!.id, displayOrder: 10 },
            { id: missingUuid, displayOrder: 20 },
          ],
        },
        { tx }
      );

      const orderAfterBadReorder = await tx.shippingMethod.findMany({
        where: { id: { in: [m1.data!.id, m2.data!.id] } },
        select: { id: true, displayOrder: true },
        orderBy: { id: "asc" },
      });

      assert(
        !reorderDuplicate.success &&
          !reorderMissing.success &&
          JSON.stringify(orderBeforeBadReorder) ===
            JSON.stringify(orderAfterBadReorder),
        "Obs (2c): reordenar con IDs repetidos o inexistentes se rechaza sin alterar el orden vigente",
        JSON.stringify({
          reorderDuplicate: reorderDuplicate.error,
          reorderMissing: reorderMissing.error,
          orderBeforeBadReorder,
          orderAfterBadReorder,
        })
      );

      // Preview puro helper
      const previewCheck = formatShippingZonePreview(
        ShippingZoneMode.PROVINCIA_LOCALIDAD,
        [
          {
            id: "1",
            kind: "PROVINCIA",
            provinceId: FORMOSA_PROVINCE_ID,
            provinceName: "Formosa",
            provinceActive: true,
            localityId: null,
            localityName: null,
            departmentName: null,
            localityActive: null,
            exclusions: [
              {
                id: "e1",
                localityId: FORMOSA_CAPITAL_LOCALITY_ID,
                localityName: "Formosa",
                departmentName: "Formosa",
                localityActive: true,
              },
            ],
          },
        ]
      );

      assert(
        previewCheck === "Formosa (toda la provincia) excepto: Formosa",
        "formatShippingZonePreview genera exactamente 'Formosa (toda la provincia) excepto: Formosa'",
        previewCheck
      );
    });

    // =========================================================================
    // 6. VERIFICACIÓN DE AISLAMIENTO ESTRICTO (ROLLBACK TOTAL)
    // =========================================================================
    console.log("\n--- 6. Verificación de aislamiento total de la base de datos ---");

    const [
      salesAfter,
      methodsAfter,
      zoneEntriesAfter,
      provincesAfter,
      localitiesAfter,
      usersAfter,
      profilesAfter,
    ] = await Promise.all([
      prisma.sale.count(),
      prisma.shippingMethod.count(),
      prisma.shippingZoneEntry.count(),
      prisma.georefProvince.count(),
      prisma.georefLocality.count(),
      prisma.user.count(),
      prisma.profile.count(),
    ]);

    assert(
      salesBefore === salesAfter &&
        methodsBefore === methodsAfter &&
        zoneEntriesBefore === zoneEntriesAfter &&
        provincesBefore === provincesAfter &&
        localitiesBefore === localitiesAfter &&
        usersBefore === usersAfter &&
        profilesBefore === profilesAfter,
      "Conteos de BD idénticos antes y después de toda la suite (rollback limpio)",
      JSON.stringify({
        before: {
          salesBefore,
          methodsBefore,
          zoneEntriesBefore,
          provincesBefore,
          localitiesBefore,
          usersBefore,
          profilesBefore,
        },
        after: {
          salesAfter,
          methodsAfter,
          zoneEntriesAfter,
          provincesAfter,
          localitiesAfter,
          usersAfter,
          profilesAfter,
        },
      })
    );

    console.log("\n=================================================================");
    console.log(`📊 RESULTADOS RF-19 (PARTE 3a): ${passed} aprobadas, ${failed} fallidas.`);
    console.log("=================================================================\n");

    if (failed > 0) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error("Error fatal ejecutando suite RF-19 (Parte 3a):", error);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

runRf19ShippingAdminTests();
