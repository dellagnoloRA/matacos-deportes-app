import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  GeorefLocalityCsvRowSchema,
  GeorefProvinceCsvRowSchema,
  type GeorefLocalityRecord,
  type GeorefProvinceRecord,
} from "@/schemas/georef";

export const GEOREF_PROVINCES_CSV_URL =
  "https://apis.datos.gob.ar/georef/api/v2.1/provincias.csv";
export const GEOREF_LOCALITIES_CSV_URL =
  "https://apis.datos.gob.ar/georef/api/v2.1/localidades.csv";

export const MIN_ACTIVE_RETENTION_RATIO = 0.9;
export const DEFAULT_BATCH_SIZE = 1000;
export const DEFAULT_TX_MAX_WAIT_MS = 10_000;
export const DEFAULT_TX_TIMEOUT_MS = 60_000;

export interface GeorefFetchResponse {
  ok: boolean;
  status: number;
  statusText: string;
  text: () => Promise<string>;
}

export type GeorefCsvFetcher = (url: string) => Promise<GeorefFetchResponse>;

export interface SyncGeorefCatalogOptions {
  tx?: Prisma.TransactionClient;
  force?: boolean;
  syncedAt?: Date;
  fetcher?: GeorefCsvFetcher;
  batchSize?: number;
}

export interface SyncGeorefCatalogResult {
  provincesProcessed: number;
  localitiesProcessed: number;
  provincesActiveAfter: number;
  localitiesActiveAfter: number;
  provincesDeactivated: number;
  localitiesDeactivated: number;
  forced: boolean;
  durationMs: number;
  syncedAt: Date;
}

const REQUIRED_PROVINCE_HEADERS = [
  "id",
  "nombre",
  "nombre_completo",
  "iso_id",
] as const;

const REQUIRED_LOCALITY_HEADERS = [
  "id",
  "nombre",
  "categoria",
  "departamento_id",
  "departamento_nombre",
  "provincia_id",
] as const;

/**
 * Parser CSV compatible con RFC 4180 (sin dependencias externas).
 * Soporta BOM UTF-8, saltos \r\n y \n, campos entrecomillados y comillas escapadas ("").
 */
export function parseCsvTable(csvContent: string): {
  headers: string[];
  rows: Record<string, string>[];
} {
  const cleaned = csvContent.replace(/^\uFEFF/, "");
  if (cleaned.trim().length === 0) {
    throw new Error("El archivo CSV está vacío.");
  }

  const rawRows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i]!;

    if (inQuotes) {
      if (ch === '"') {
        const next = cleaned[i + 1];
        if (next === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (currentField.length === 0) {
        inQuotes = true;
      } else {
        currentField += ch;
      }
    } else if (ch === ",") {
      currentRow.push(currentField);
      currentField = "";
    } else if (ch === "\r") {
      if (cleaned[i + 1] === "\n") {
        i++;
      }
      currentRow.push(currentField);
      rawRows.push(currentRow);
      currentRow = [];
      currentField = "";
    } else if (ch === "\n") {
      currentRow.push(currentField);
      rawRows.push(currentRow);
      currentRow = [];
      currentField = "";
    } else {
      currentField += ch;
    }
  }

  if (inQuotes) {
    throw new Error("El archivo CSV contiene una comilla doble sin cerrar.");
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rawRows.push(currentRow);
  }

  const nonEmptyRows = rawRows.filter(
    (row) => !(row.length === 1 && row[0]!.trim() === "")
  );

  if (nonEmptyRows.length === 0) {
    throw new Error("El archivo CSV no contiene encabezados ni registros.");
  }

  const headers = nonEmptyRows[0]!.map((h) => h.trim());
  const rows: Record<string, string>[] = [];

  for (let r = 1; r < nonEmptyRows.length; r++) {
    const rawRow = nonEmptyRows[r]!;
    const record: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const header = headers[c]!;
      record[header] = rawRow[c] ?? "";
    }
    rows.push(record);
  }

  return { headers, rows };
}

function assertRequiredHeaders(
  headers: string[],
  required: readonly string[],
  resourceLabel: string
): void {
  const headerSet = new Set(headers);
  const missing = required.filter((col) => !headerSet.has(col));
  if (missing.length > 0) {
    throw new Error(
      `El CSV de ${resourceLabel} no contiene las columnas obligatorias: ${missing.join(", ")}.`
    );
  }
}

export function parseGeorefProvincesCsv(
  csvContent: string
): GeorefProvinceRecord[] {
  const { headers, rows } = parseCsvTable(csvContent);
  assertRequiredHeaders(headers, REQUIRED_PROVINCE_HEADERS, "provincias");

  if (rows.length === 0) {
    throw new Error("El CSV de provincias vino vacío (sin filas de datos).");
  }

  const parsed: GeorefProvinceRecord[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < rows.length; i++) {
    const result = GeorefProvinceCsvRowSchema.safeParse(rows[i]);
    if (!result.success) {
      const issue = result.error.issues[0]?.message ?? "fila inválida";
      throw new Error(
        `Error de validación en provincias.csv (línea ${i + 2}): ${issue}`
      );
    }

    if (seenIds.has(result.data.id)) {
      throw new Error(
        `ID de provincia duplicado en provincias.csv: '${result.data.id}'.`
      );
    }
    seenIds.add(result.data.id);
    parsed.push(result.data);
  }

  return parsed;
}

export function parseGeorefLocalitiesCsv(
  csvContent: string,
  validProvinceIds: ReadonlySet<string>
): GeorefLocalityRecord[] {
  const { headers, rows } = parseCsvTable(csvContent);
  assertRequiredHeaders(headers, REQUIRED_LOCALITY_HEADERS, "localidades");

  if (rows.length === 0) {
    throw new Error("El CSV de localidades vino vacío (sin filas de datos).");
  }

  const parsed: GeorefLocalityRecord[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < rows.length; i++) {
    const result = GeorefLocalityCsvRowSchema.safeParse(rows[i]);
    if (!result.success) {
      const issue = result.error.issues[0]?.message ?? "fila inválida";
      throw new Error(
        `Error de validación en localidades.csv (línea ${i + 2}): ${issue}`
      );
    }

    if (!validProvinceIds.has(result.data.provinceId)) {
      throw new Error(
        `Integridad referencial inválida en localidades.csv (línea ${i + 2}): la localidad '${result.data.id}' (${result.data.name}) referencia la provincia inexistente '${result.data.provinceId}'.`
      );
    }

    if (seenIds.has(result.data.id)) {
      throw new Error(
        `ID de localidad duplicado en localidades.csv: '${result.data.id}'.`
      );
    }
    seenIds.add(result.data.id);
    parsed.push(result.data);
  }

  return parsed;
}

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const chunkSize = Math.max(1, size);
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

async function upsertProvincesInBatches(
  tx: Prisma.TransactionClient,
  provinces: readonly GeorefProvinceRecord[],
  syncedAt: Date,
  batchSize: number
): Promise<void> {
  const batches = chunkArray(provinces, batchSize);
  for (const batch of batches) {
    const ids = batch.map((p) => p.id);
    const names = batch.map((p) => p.name);
    const fullNames = batch.map((p) => p.fullName);
    const isoIds = batch.map((p) => p.isoId);

    await tx.$executeRaw`
      INSERT INTO "GeorefProvince" ("id", "name", "fullName", "isoId", "active", "syncedAt")
      SELECT
        u."id",
        u."name",
        u."fullName",
        u."isoId",
        true,
        ${syncedAt}::timestamp(3)
      FROM UNNEST(
        ${ids}::text[],
        ${names}::text[],
        ${fullNames}::text[],
        ${isoIds}::text[]
      ) AS u("id", "name", "fullName", "isoId")
      ON CONFLICT ("id") DO UPDATE SET
        "name" = EXCLUDED."name",
        "fullName" = EXCLUDED."fullName",
        "isoId" = EXCLUDED."isoId",
        "active" = true,
        "syncedAt" = EXCLUDED."syncedAt"
    `;
  }
}

async function upsertLocalitiesInBatches(
  tx: Prisma.TransactionClient,
  localities: readonly GeorefLocalityRecord[],
  syncedAt: Date,
  batchSize: number
): Promise<void> {
  const batches = chunkArray(localities, batchSize);
  for (const batch of batches) {
    const ids = batch.map((l) => l.id);
    const provinceIds = batch.map((l) => l.provinceId);
    const names = batch.map((l) => l.name);
    const categories = batch.map((l) => l.category);
    const departmentIds = batch.map((l) => l.departmentId);
    const departmentNames = batch.map((l) => l.departmentName);

    await tx.$executeRaw`
      INSERT INTO "GeorefLocality" (
        "id",
        "provinceId",
        "name",
        "category",
        "departmentId",
        "departmentName",
        "active",
        "syncedAt"
      )
      SELECT
        u."id",
        u."provinceId",
        u."name",
        u."category",
        u."departmentId",
        u."departmentName",
        true,
        ${syncedAt}::timestamp(3)
      FROM UNNEST(
        ${ids}::text[],
        ${provinceIds}::text[],
        ${names}::text[],
        ${categories}::text[],
        ${departmentIds}::text[],
        ${departmentNames}::text[]
      ) AS u("id", "provinceId", "name", "category", "departmentId", "departmentName")
      ON CONFLICT ("id") DO UPDATE SET
        "provinceId" = EXCLUDED."provinceId",
        "name" = EXCLUDED."name",
        "category" = EXCLUDED."category",
        "departmentId" = EXCLUDED."departmentId",
        "departmentName" = EXCLUDED."departmentName",
        "active" = true,
        "syncedAt" = EXCLUDED."syncedAt"
    `;
  }
}

async function applyGeorefSyncInTx(
  tx: Prisma.TransactionClient,
  provinces: readonly GeorefProvinceRecord[],
  localities: readonly GeorefLocalityRecord[],
  options: {
    force: boolean;
    syncedAt: Date;
    batchSize: number;
    startedAtMs: number;
  }
): Promise<SyncGeorefCatalogResult> {
  const { force, syncedAt, batchSize, startedAtMs } = options;

  // Protección contra descargas incompletas (< 90% de las filas activas actuales)
  const [existingActiveProvinces, existingActiveLocalities] = await Promise.all(
    [
      tx.georefProvince.count({ where: { active: true } }),
      tx.georefLocality.count({ where: { active: true } }),
    ]
  );

  if (!force) {
    if (
      existingActiveProvinces > 0 &&
      provinces.length * 10 < existingActiveProvinces * 9
    ) {
      const pct = ((provinces.length / existingActiveProvinces) * 100).toFixed(
        1
      );
      throw new Error(
        `Sincronización abortada: la descarga contiene ${provinces.length} provincias (${pct}% de las ${existingActiveProvinces} activas actualmente), por debajo del umbral mínimo de seguridad del 90%. Ningún dato fue modificado. Si el recorte es intencional, ejecutá nuevamente con --force.`
      );
    }

    if (
      existingActiveLocalities > 0 &&
      localities.length * 10 < existingActiveLocalities * 9
    ) {
      const pct = (
        (localities.length / existingActiveLocalities) *
        100
      ).toFixed(1);
      throw new Error(
        `Sincronización abortada: la descarga contiene ${localities.length} localidades (${pct}% de las ${existingActiveLocalities} activas actualmente), por debajo del umbral mínimo de seguridad del 90%. Ningún dato fue modificado. Si el recorte es intencional, ejecutá nuevamente con --force.`
      );
    }
  }

  // 1. Upsert masivo en bloque por lotes (provincias primero para satisfacer FK)
  await upsertProvincesInBatches(tx, provinces, syncedAt, batchSize);
  await upsertLocalitiesInBatches(tx, localities, syncedAt, batchSize);

  // 2. Baja lógica de filas ausentes (NUNCA se borran registros físicamente)
  const provinceIds = provinces.map((p) => p.id);
  const localityIds = localities.map((l) => l.id);

  const localitiesDeactivated = await tx.$executeRaw`
    UPDATE "GeorefLocality"
    SET "active" = false, "syncedAt" = ${syncedAt}::timestamp(3)
    WHERE "active" = true
      AND NOT ("id" = ANY(${localityIds}::text[]))
  `;

  const provincesDeactivated = await tx.$executeRaw`
    UPDATE "GeorefProvince"
    SET "active" = false, "syncedAt" = ${syncedAt}::timestamp(3)
    WHERE "active" = true
      AND NOT ("id" = ANY(${provinceIds}::text[]))
  `;

  const [provincesActiveAfter, localitiesActiveAfter] = await Promise.all([
    tx.georefProvince.count({ where: { active: true } }),
    tx.georefLocality.count({ where: { active: true } }),
  ]);

  return {
    provincesProcessed: provinces.length,
    localitiesProcessed: localities.length,
    provincesActiveAfter,
    localitiesActiveAfter,
    provincesDeactivated,
    localitiesDeactivated,
    forced: force,
    durationMs: Date.now() - startedAtMs,
    syncedAt,
  };
}

/**
 * Sincroniza el catálogo territorial a partir de los textos CSV de provincias y localidades.
 * Si se provee `options.tx`, opera sobre esa transacción sin abrir una nueva (útil para pruebas aisladas).
 */
export async function syncGeorefCatalogFromCsv(
  provincesCsv: string,
  localitiesCsv: string,
  options: Omit<SyncGeorefCatalogOptions, "fetcher"> = {}
): Promise<SyncGeorefCatalogResult> {
  const startedAtMs = Date.now();
  const syncedAt = options.syncedAt ?? new Date();
  const force = options.force ?? false;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;

  // Validar y parsear completamente ANTES de escribir nada en la base de datos
  const provinces = parseGeorefProvincesCsv(provincesCsv);
  const validProvinceIds = new Set(provinces.map((p) => p.id));
  const localities = parseGeorefLocalitiesCsv(localitiesCsv, validProvinceIds);

  if (options.tx) {
    return applyGeorefSyncInTx(options.tx, provinces, localities, {
      force,
      syncedAt,
      batchSize,
      startedAtMs,
    });
  }

  return prisma.$transaction(
    (tx) =>
      applyGeorefSyncInTx(tx, provinces, localities, {
        force,
        syncedAt,
        batchSize,
        startedAtMs,
      }),
    {
      maxWait: DEFAULT_TX_MAX_WAIT_MS,
      timeout: DEFAULT_TX_TIMEOUT_MS,
    }
  );
}

async function fetchCsvText(
  fetcher: GeorefCsvFetcher,
  url: string,
  label: string
): Promise<string> {
  let response: GeorefFetchResponse;
  try {
    response = await fetcher(url);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `No se pudo descargar ${label} desde ${url}: ${detail}. Catálogo sin modificaciones.`
    );
  }

  if (!response.ok) {
    throw new Error(
      `Error HTTP ${response.status} (${response.statusText}) al descargar ${label} desde ${url}. Catálogo sin modificaciones.`
    );
  }

  const body = await response.text();
  if (body.trim().length === 0) {
    throw new Error(
      `La descarga de ${label} desde ${url} devolvió una respuesta vacía. Catálogo sin modificaciones.`
    );
  }

  return body;
}

const defaultFetcher: GeorefCsvFetcher = (url) => fetch(url);

/**
 * Descarga los listados oficiales de Georef 2.1 (provincias.csv y localidades.csv)
 * y sincroniza el catálogo local de forma atómica e idempotente.
 */
export async function syncGeorefCatalog(
  options: SyncGeorefCatalogOptions = {}
): Promise<SyncGeorefCatalogResult> {
  const fetcher = options.fetcher ?? defaultFetcher;

  const [provincesCsv, localitiesCsv] = await Promise.all([
    fetchCsvText(fetcher, GEOREF_PROVINCES_CSV_URL, "provincias.csv"),
    fetchCsvText(fetcher, GEOREF_LOCALITIES_CSV_URL, "localidades.csv"),
  ]);

  return syncGeorefCatalogFromCsv(provincesCsv, localitiesCsv, {
    tx: options.tx,
    force: options.force,
    syncedAt: options.syncedAt,
    batchSize: options.batchSize,
  });
}
