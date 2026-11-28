import { z } from "zod";

const OptionalNonEmptyString = z
  .string()
  .optional()
  .transform((val) => {
    if (val === undefined) return null;
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : null;
  });

export const GeorefProvinceCsvRowSchema = z
  .object({
    id: z.string().trim().min(1, "El campo 'id' de provincia es obligatorio"),
    nombre: z.string().min(1, "El campo 'nombre' de provincia es obligatorio"),
    nombre_completo: z
      .string()
      .min(1, "El campo 'nombre_completo' de provincia es obligatorio"),
    iso_id: OptionalNonEmptyString,
  })
  .transform((row) => ({
    id: row.id,
    name: row.nombre,
    fullName: row.nombre_completo,
    isoId: row.iso_id,
  }));

export const GeorefLocalityCsvRowSchema = z
  .object({
    id: z.string().trim().min(1, "El campo 'id' de localidad es obligatorio"),
    provincia_id: z
      .string()
      .trim()
      .min(1, "El campo 'provincia_id' de localidad es obligatorio"),
    nombre: z.string().min(1, "El campo 'nombre' de localidad es obligatorio"),
    categoria: z
      .string()
      .min(1, "El campo 'categoria' de localidad es obligatorio"),
    departamento_id: OptionalNonEmptyString,
    departamento_nombre: OptionalNonEmptyString,
  })
  .transform((row) => ({
    id: row.id,
    provinceId: row.provincia_id,
    name: row.nombre,
    category: row.categoria,
    departmentId: row.departamento_id,
    departmentName: row.departamento_nombre,
  }));

export type GeorefProvinceRecord = z.infer<typeof GeorefProvinceCsvRowSchema>;
export type GeorefLocalityRecord = z.infer<typeof GeorefLocalityCsvRowSchema>;
