import fs from "fs/promises";
import path from "path";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import {
  GeorefLocalityCsvRowSchema,
  GeorefProvinceCsvRowSchema,
  type GeorefLocalityRecord,
  type GeorefProvinceRecord,
} from "../../schemas/georef";

export const GEOREF_PROVINCES_CSV_URL =
  "https://apis.datos.gob.ar/georef/api/v2.1/provincias.csv";
export const GEOREF_LOCALITIES_CSV_URL =
  "https://apis.datos.gob.ar/georef/api/v2.1/localidades.csv";

export const MIN_ACTIVE_RETENTION_RATIO = 0.9;
export const DEFAULT_BATCH_SIZE = 1000;
export const DEFAULT_FETCH_TIMEOUT_MS = 30_000;
export const DEFAULT_BOOTSTRAP_FETCH_TIMEOUT_MS = 8_000;
export const DEFAULT_TX_MAX_WAIT_MS = 10_000;
export const DEFAULT_TX_TIMEOUT_MS = 60_000;
export const DEFAULT_GEOREF_SNAPSHOT_DIR = path.resolve(
  process.cwd(),
  "prisma",
  "data",
  "georef"
);

export interface GeorefFetchResponse {
  ok: boolean;
  status: number;
  statusText: string;
  text: () => Promise<string>;
}

export type GeorefCsvFetcher = (
  url: string,
  init?: { signal?: AbortSignal }
) => Promise<GeorefFetchResponse>;

export type GeorefSyncStage =
  | "provinces_upserted"
  | "localities_upserted"
  | "deactivated";

export interface SyncGeorefCatalogOptions {
  tx?: Prisma.TransactionClient;
  force?: boolean;
  syncedAt?: Date;
  fetcher?: GeorefCsvFetcher;
  fetchTimeoutMs?: number;
  batchSize?: number;
  /**
   * Hook opcional de uso exclusivo para pruebas automatizadas (no expuesto en CLI).
   * Permite inspeccionar la transacción activa o inyectar fallas controladas entre etapas de escritura.
   */
  onStageCompleted?: (
    stage: GeorefSyncStage,
    tx: Prisma.TransactionClient
  ) => Promise<void> | void;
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
    throw new Error(
      "El archivo CSV contiene una comilla doble sin cerrar. Catálogo sin modificaciones."
    );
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
      `El CSV de ${resourceLabel} no contiene las columnas obligatorias: ${missing.join(", ")}. Catálogo sin modificaciones.`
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
    onStageCompleted?: SyncGeorefCatalogOptions["onStageCompleted"];
  }
): Promise<SyncGeorefCatalogResult> {
  const { force, syncedAt, batchSize, startedAtMs, onStageCompleted } = options;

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
  await onStageCompleted?.("provinces_upserted", tx);

  await upsertLocalitiesInBatches(tx, localities, syncedAt, batchSize);
  await onStageCompleted?.("localities_upserted", tx);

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

  await onStageCompleted?.("deactivated", tx);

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
  options: Omit<SyncGeorefCatalogOptions, "fetcher" | "fetchTimeoutMs"> = {}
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
      onStageCompleted: options.onStageCompleted,
    });
  }

  return prisma.$transaction(
    (tx) =>
      applyGeorefSyncInTx(tx, provinces, localities, {
        force,
        syncedAt,
        batchSize,
        startedAtMs,
        onStageCompleted: options.onStageCompleted,
      }),
    {
      maxWait: DEFAULT_TX_MAX_WAIT_MS,
      timeout: DEFAULT_TX_TIMEOUT_MS,
    }
  );
}

export class GeorefRemoteSourceError extends Error {
  readonly causeSummary: string;

  constructor(message: string, causeSummary: string) {
    super(message);
    this.name = "GeorefRemoteSourceError";
    this.causeSummary = causeSummary;
  }
}

function isTimeoutAbortError(error: unknown, signal: AbortSignal): boolean {
  if (error instanceof Error && error.name === "TimeoutError") {
    return true;
  }
  if (
    signal.aborted &&
    signal.reason instanceof Error &&
    signal.reason.name === "TimeoutError"
  ) {
    return true;
  }
  return false;
}

async function fetchCsvText(
  fetcher: GeorefCsvFetcher,
  url: string,
  label: string,
  timeoutMs: number
): Promise<string> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(
      `Tiempo límite de descarga inválido (${String(timeoutMs)} ms): debe ser un número positivo. Catálogo sin modificaciones.`
    );
  }

  const signal = AbortSignal.timeout(timeoutMs);

  let response: GeorefFetchResponse;
  try {
    response = await fetcher(url, { signal });
  } catch (error: unknown) {
    const isTimeout = isTimeoutAbortError(error, signal);
    const detail = isTimeout
      ? `tiempo límite excedido (${timeoutMs} ms)`
      : error instanceof Error
        ? error.message
        : String(error);
    const causeSummary = isTimeout
      ? `tiempo agotado (${timeoutMs} ms) al descargar ${label}`
      : `error de red al descargar ${label}: ${detail}`;
    throw new GeorefRemoteSourceError(
      `No se pudo descargar ${label} desde ${url}: ${detail}. Catálogo sin modificaciones.`,
      causeSummary
    );
  }

  if (!response.ok) {
    const statusDetail = response.statusText
      ? `HTTP ${response.status} (${response.statusText})`
      : `HTTP ${response.status}`;
    throw new GeorefRemoteSourceError(
      `Error HTTP ${response.status} (${response.statusText}) al descargar ${label} desde ${url}. Catálogo sin modificaciones.`,
      `${statusDetail} al descargar ${label}`
    );
  }

  let body: string;
  try {
    body = await response.text();
  } catch (error: unknown) {
    const isTimeout = isTimeoutAbortError(error, signal);
    const detail = isTimeout
      ? `tiempo límite excedido (${timeoutMs} ms)`
      : error instanceof Error
        ? error.message
        : String(error);
    const causeSummary = isTimeout
      ? `tiempo agotado (${timeoutMs} ms) al leer ${label}`
      : `error de red al leer ${label}: ${detail}`;
    throw new GeorefRemoteSourceError(
      `No se pudo descargar ${label} desde ${url}: ${detail}. Catálogo sin modificaciones.`,
      causeSummary
    );
  }

  if (body.trim().length === 0) {
    throw new GeorefRemoteSourceError(
      `La descarga de ${label} desde ${url} devolvió una respuesta vacía. Catálogo sin modificaciones.`,
      `cuerpo vacío en ${label}`
    );
  }

  return body;
}

const defaultFetcher: GeorefCsvFetcher = (url, init) =>
  fetch(url, {
    signal: init?.signal ?? AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
  });

/**
 * Descarga los listados oficiales de Georef 2.1 (provincias.csv y localidades.csv)
 * y sincroniza el catálogo local de forma atómica e idempotente.
 */
export async function syncGeorefCatalog(
  options: SyncGeorefCatalogOptions = {}
): Promise<SyncGeorefCatalogResult> {
  const startedAtMs = Date.now();
  const fetcher = options.fetcher ?? defaultFetcher;
  const fetchTimeoutMs = options.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const syncedAt = options.syncedAt ?? new Date();
  const force = options.force ?? false;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;

  const [provincesCsv, localitiesCsv] = await Promise.all([
    fetchCsvText(
      fetcher,
      GEOREF_PROVINCES_CSV_URL,
      "provincias.csv",
      fetchTimeoutMs
    ),
    fetchCsvText(
      fetcher,
      GEOREF_LOCALITIES_CSV_URL,
      "localidades.csv",
      fetchTimeoutMs
    ),
  ]);

  let provinces: GeorefProvinceRecord[];
  let localities: GeorefLocalityRecord[];
  try {
    provinces = parseGeorefProvincesCsv(provincesCsv);
    const validProvinceIds = new Set(provinces.map((p) => p.id));
    localities = parseGeorefLocalitiesCsv(localitiesCsv, validProvinceIds);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new GeorefRemoteSourceError(detail, `CSV inválido: ${detail}`);
  }

  if (options.tx) {
    return applyGeorefSyncInTx(options.tx, provinces, localities, {
      force,
      syncedAt,
      batchSize,
      startedAtMs,
      onStageCompleted: options.onStageCompleted,
    });
  }

  return prisma.$transaction(
    (tx) =>
      applyGeorefSyncInTx(tx, provinces, localities, {
        force,
        syncedAt,
        batchSize,
        startedAtMs,
        onStageCompleted: options.onStageCompleted,
      }),
    {
      maxWait: DEFAULT_TX_MAX_WAIT_MS,
      timeout: DEFAULT_TX_TIMEOUT_MS,
    }
  );
}

export interface GeorefSnapshotMetadata {
  source: string;
  georefVersion?: string;
  downloadedAt: string;
  provincesUrl: string;
  localitiesUrl: string;
  provincesCount: number;
  localitiesCount: number;
  provincesBytes?: number;
  localitiesBytes?: number;
  provincesSha256?: string;
  localitiesSha256?: string;
}

export interface SyncGeorefCatalogFromLocalOptions
  extends Omit<SyncGeorefCatalogOptions, "fetcher" | "fetchTimeoutMs"> {
  snapshotDir?: string;
}

export interface BootstrapLogger {
  info: (message: string) => void;
  warn: (message: string) => void;
  error?: (message: string) => void;
}

export interface BootstrapGeorefCatalogOptions extends SyncGeorefCatalogOptions {
  snapshotDir?: string;
  logger?: BootstrapLogger;
}

export type BootstrapGeorefCatalogResult =
  | {
      source: "skipped";
      existingProvincesCount: number;
      existingLocalitiesCount: number;
    }
  | {
      source: "remote";
      result: SyncGeorefCatalogResult;
    }
  | {
      source: "local_snapshot";
      result: SyncGeorefCatalogResult;
      remoteError: string;
      snapshotDownloadedAt: string | null;
    };

/**
 * Lee los metadatos (fecha de descarga, conteos y SHA-256) de la copia local de Georef.
 */
export async function readGeorefSnapshotMetadata(
  snapshotDir: string = DEFAULT_GEOREF_SNAPSHOT_DIR
): Promise<GeorefSnapshotMetadata | null> {
  const metadataPath = path.join(snapshotDir, "metadata.json");
  try {
    const raw = await fs.readFile(metadataPath, "utf-8");
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof (parsed as Record<string, unknown>).downloadedAt !== "string"
    ) {
      return null;
    }
    return parsed as GeorefSnapshotMetadata;
  } catch {
    return null;
  }
}

/**
 * Sincroniza el catálogo territorial leyendo los CSV oficiales guardados localmente.
 * Reutiliza `syncGeorefCatalogFromCsv`, preservando exactamente las validaciones Zod,
 * la protección del 90%, la transacción atómica y la baja lógica.
 */
export async function syncGeorefCatalogFromLocalFiles(
  options: SyncGeorefCatalogFromLocalOptions = {}
): Promise<SyncGeorefCatalogResult> {
  const snapshotDir = options.snapshotDir ?? DEFAULT_GEOREF_SNAPSHOT_DIR;
  const provincesPath = path.join(snapshotDir, "provincias.csv");
  const localitiesPath = path.join(snapshotDir, "localidades.csv");

  let provincesCsv: string;
  let localitiesCsv: string;
  try {
    [provincesCsv, localitiesCsv] = await Promise.all([
      fs.readFile(provincesPath, "utf-8"),
      fs.readFile(localitiesPath, "utf-8"),
    ]);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `No se pudo leer la copia local del catálogo Georef en '${snapshotDir}': ${detail}. Catálogo sin modificaciones.`
    );
  }

  return syncGeorefCatalogFromCsv(provincesCsv, localitiesCsv, {
    tx: options.tx,
    force: options.force,
    syncedAt: options.syncedAt,
    batchSize: options.batchSize,
    onStageCompleted: options.onStageCompleted,
  });
}

export function resolveBootstrapFetchTimeoutMs(overrideMs?: number): number {
  if (overrideMs !== undefined) {
    return overrideMs;
  }
  const envVal = process.env.GEOREF_BOOTSTRAP_TIMEOUT_MS;
  if (envVal !== undefined && envVal.trim().length > 0) {
    const parsed = Number(envVal);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return DEFAULT_BOOTSTRAP_FETCH_TIMEOUT_MS;
}

const defaultBootstrapLogger: BootstrapLogger = {
  info: (message) => console.log(message),
  warn: (message) => console.warn(message),
  error: (message) => console.error(message),
};

/**
 * Inicialización de arranque para el catálogo Georef:
 * - Si el catálogo ya tiene provincias y localidades: no hace ninguna llamada externa.
 * - Si está vacío: intenta descargar de Georef 2.1 con timeout corto.
 *   - Ante cualquier falla del origen remoto (red, timeout, HTTP 4xx/5xx, cuerpo vacío,
 *     CSV/Zod inválido), carga la copia oficial local y registra [ADVERTENCIA] con la causa real.
 *   - Ante errores de base de datos, registra [ERROR] con el motivo real, NO reintenta
 *     con la copia local y relanza el error.
 */
export async function bootstrapGeorefCatalog(
  options: BootstrapGeorefCatalogOptions = {}
): Promise<BootstrapGeorefCatalogResult> {
  const db = options.tx ?? prisma;
  const logger = options.logger ?? defaultBootstrapLogger;
  const logError = logger.error ?? defaultBootstrapLogger.error!;
  const snapshotDir = options.snapshotDir ?? DEFAULT_GEOREF_SNAPSHOT_DIR;

  const [existingProvincesCount, existingLocalitiesCount] = await Promise.all([
    db.georefProvince.count(),
    db.georefLocality.count(),
  ]);

  if (existingProvincesCount > 0 && existingLocalitiesCount > 0) {
    return {
      source: "skipped",
      existingProvincesCount,
      existingLocalitiesCount,
    };
  }

  const fetchTimeoutMs = resolveBootstrapFetchTimeoutMs(options.fetchTimeoutMs);

  try {
    logger.info(
      `Catálogo Georef vacío. Intentando descarga oficial desde Georef 2.1 (tiempo límite: ${fetchTimeoutMs} ms)...`
    );
    const result = await syncGeorefCatalog({
      tx: options.tx,
      force: options.force,
      syncedAt: options.syncedAt,
      fetcher: options.fetcher,
      fetchTimeoutMs,
      batchSize: options.batchSize,
      onStageCompleted: options.onStageCompleted,
    });
    return { source: "remote", result };
  } catch (error: unknown) {
    if (!(error instanceof GeorefRemoteSourceError)) {
      const dbReason = error instanceof Error ? error.message : String(error);
      logError(
        `[ERROR] Error de base de datos al inicializar el catálogo Georef (${dbReason}). No se reintentará con la copia local.`
      );
      throw error;
    }

    const remoteError = error.message;
    const metadata = await readGeorefSnapshotMetadata(snapshotDir);
    const snapshotDownloadedAt = metadata?.downloadedAt ?? null;
    const dateNote = snapshotDownloadedAt
      ? `copia descargada el ${snapshotDownloadedAt}`
      : "fecha de copia no disponible";

    logger.warn(
      `[ADVERTENCIA] Origen remoto Georef 2.1 falló (${error.causeSummary}). Se cargará el catálogo desde la copia oficial local (${dateNote}).`
    );

    const result = await syncGeorefCatalogFromLocalFiles({
      tx: options.tx,
      force: options.force,
      syncedAt: options.syncedAt,
      batchSize: options.batchSize,
      onStageCompleted: options.onStageCompleted,
      snapshotDir,
    });

    return {
      source: "local_snapshot",
      result,
      remoteError,
      snapshotDownloadedAt,
    };
  }
}
