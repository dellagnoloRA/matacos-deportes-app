import crypto from "crypto";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { sendCustomerPasswordResetEmail } from "@/lib/emailService";

export const PASSWORD_RESET_TOKEN_TTL_MINUTES = 30;
export const PASSWORD_RESET_COOLDOWN_SECONDS = 60;

export const GENERIC_FORGOT_PASSWORD_MESSAGE =
  "Si existe una cuenta asociada a ese correo, te enviamos un enlace para restablecer tu contraseña. Revisá tu bandeja de entrada o carpeta de spam.";

export type TokenInvalidReason = "INVALID" | "EXPIRED" | "USED";

export interface RequestPasswordResetServiceResult {
  message: string;
  dispatched: boolean;
  simulated?: boolean;
  rateLimited?: boolean;
  /** Solo presente para pruebas/uso interno del servicio; nunca se expone al cliente desde Server Actions */
  rawToken?: string;
}

export type ValidateResetTokenResult =
  | {
      valid: true;
      maskedEmail: string;
      expiresAt: string;
    }
  | {
      valid: false;
      reason: TokenInvalidReason;
      error: string;
    };

export interface ResetPasswordServiceResult {
  success: boolean;
  reason?: TokenInvalidReason;
  error?: string;
}

/**
 * Calcula el hash SHA-256 hexadecimal de un token de recuperación en claro.
 * Solo este hash se persiste en base de datos.
 */
export function hashResetToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

/**
 * Enmascara parcialmente un correo electrónico para mostrarlo de forma segura en la UI
 * (ej. "nahir.fornari@gmail.com" -> "na***@gmail.com").
 */
export function maskEmailAddress(email: string): string {
  const [localPart, domain] = email.split("@");
  if (!localPart || !domain) return "***";
  if (localPart.length <= 2) {
    return `${localPart[0] ?? "*"}***@${domain}`;
  }
  return `${localPart.slice(0, 2)}***@${domain}`;
}

function getInvalidTokenErrorMessage(reason: TokenInvalidReason): string {
  switch (reason) {
    case "EXPIRED":
      return "Este enlace de recuperación caducó (tiene una vigencia de 30 minutos). Solicitá uno nuevo.";
    case "USED":
      return "Este enlace de recuperación ya fue utilizado o reemplazado por uno más reciente. Solicitá uno nuevo si necesitás cambiar tu contraseña.";
    case "INVALID":
    default:
      return "El enlace de recuperación no es válido. Verificá que hayas copiado la dirección completa o solicitá uno nuevo.";
  }
}

/**
 * Solicita un enlace de recuperación de contraseña para una cuenta de cliente (`Customer`).
 * - Compatible con cuentas tradicionales y cuentas creadas con Google (`password: null`),
 *   habilitando acceso híbrido tras establecer la nueva contraseña.
 * - Anti-enumeración: siempre responde el mismo mensaje genérico.
 * - Anti-abuso: aplica cooldown de 60 segundos si ya existe un token vigente reciente.
 */
export async function requestCustomerPasswordReset(
  normalizedEmail: string
): Promise<RequestPasswordResetServiceResult> {
  const email = normalizedEmail.trim().toLowerCase();

  const customer = await prisma.customer.findUnique({
    where: { email },
    select: {
      id: true,
      email: true,
      name: true,
    },
  });

  if (!customer) {
    return {
      message: GENERIC_FORGOT_PASSWORD_MESSAGE,
      dispatched: false,
    };
  }

  const now = new Date();
  const cooldownCutoff = new Date(
    now.getTime() - PASSWORD_RESET_COOLDOWN_SECONDS * 1000
  );

  // Anti-abuso: si ya se emitió un token activo dentro de la ventana de cooldown, omitir silenciosamente
  const recentActiveToken = await prisma.customerPasswordResetToken.findFirst({
    where: {
      customerId: customer.id,
      usedAt: null,
      expiresAt: { gt: now },
      createdAt: { gte: cooldownCutoff },
    },
    select: { id: true },
  });

  if (recentActiveToken) {
    return {
      message: GENERIC_FORGOT_PASSWORD_MESSAGE,
      dispatched: false,
      rateLimited: true,
    };
  }

  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashResetToken(rawToken);
  const expiresAt = new Date(
    now.getTime() + PASSWORD_RESET_TOKEN_TTL_MINUTES * 60 * 1000
  );

  await prisma.$transaction(async (tx) => {
    // Invalidar cualquier token previo sin usar del mismo cliente
    await tx.customerPasswordResetToken.updateMany({
      where: {
        customerId: customer.id,
        usedAt: null,
      },
      data: {
        usedAt: now,
      },
    });

    await tx.customerPasswordResetToken.create({
      data: {
        customerId: customer.id,
        tokenHash,
        expiresAt,
      },
    });
  });

  const appUrl = (
    process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000"
  ).replace(/\/+$/, "");
  const resetUrl = `${appUrl}/cuenta/restablecer?token=${encodeURIComponent(
    rawToken
  )}`;

  const emailResult = await sendCustomerPasswordResetEmail({
    to: customer.email,
    customerName: customer.name,
    resetUrl,
    expiresInMinutes: PASSWORD_RESET_TOKEN_TTL_MINUTES,
  });

  return {
    message: GENERIC_FORGOT_PASSWORD_MESSAGE,
    dispatched: emailResult.sent,
    simulated: emailResult.simulated,
    ...(process.env.NODE_ENV !== "production" ? { rawToken } : {}),
  };
}

/**
 * Verifica si un token de recuperación en claro es válido, no expiró y no fue utilizado.
 */
export async function validateCustomerPasswordResetToken(
  rawToken: string
): Promise<ValidateResetTokenResult> {
  const trimmed = rawToken.trim();
  if (trimmed.length < 32 || trimmed.length > 128) {
    return {
      valid: false,
      reason: "INVALID",
      error: getInvalidTokenErrorMessage("INVALID"),
    };
  }

  const tokenHash = hashResetToken(trimmed);
  const record = await prisma.customerPasswordResetToken.findUnique({
    where: { tokenHash },
    select: {
      expiresAt: true,
      usedAt: true,
      customer: {
        select: { email: true },
      },
    },
  });

  if (!record) {
    return {
      valid: false,
      reason: "INVALID",
      error: getInvalidTokenErrorMessage("INVALID"),
    };
  }

  if (record.usedAt) {
    return {
      valid: false,
      reason: "USED",
      error: getInvalidTokenErrorMessage("USED"),
    };
  }

  if (record.expiresAt <= new Date()) {
    return {
      valid: false,
      reason: "EXPIRED",
      error: getInvalidTokenErrorMessage("EXPIRED"),
    };
  }

  return {
    valid: true,
    maskedEmail: maskEmailAddress(record.customer.email),
    expiresAt: record.expiresAt.toISOString(),
  };
}

/**
 * Consume de forma atómica el token de un solo uso, actualiza la contraseña del cliente
 * e incrementa `sessionVersion` para invalidar todas sus sesiones JWT activas.
 */
export async function resetCustomerPassword(
  rawToken: string,
  newPassword: string
): Promise<ResetPasswordServiceResult> {
  const trimmed = rawToken.trim();
  if (trimmed.length < 32 || trimmed.length > 128) {
    return {
      success: false,
      reason: "INVALID",
      error: getInvalidTokenErrorMessage("INVALID"),
    };
  }

  const tokenHash = hashResetToken(trimmed);
  const existing = await prisma.customerPasswordResetToken.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      customerId: true,
      expiresAt: true,
      usedAt: true,
    },
  });

  if (!existing) {
    return {
      success: false,
      reason: "INVALID",
      error: getInvalidTokenErrorMessage("INVALID"),
    };
  }

  if (existing.usedAt) {
    return {
      success: false,
      reason: "USED",
      error: getInvalidTokenErrorMessage("USED"),
    };
  }

  if (existing.expiresAt <= new Date()) {
    return {
      success: false,
      reason: "EXPIRED",
      error: getInvalidTokenErrorMessage("EXPIRED"),
    };
  }

  // Hashear fuera de la transacción para no retener bloqueos en PostgreSQL
  const hashedPassword = await bcrypt.hash(newPassword, 10);

  const txResult = await prisma.$transaction(async (tx) => {
    const now = new Date();

    // Consumo atómico condicional: garantiza un único ganador ante envíos concurrentes
    const claimed = await tx.customerPasswordResetToken.updateMany({
      where: {
        id: existing.id,
        usedAt: null,
        expiresAt: { gt: now },
      },
      data: {
        usedAt: now,
      },
    });

    if (claimed.count !== 1) {
      const latest = await tx.customerPasswordResetToken.findUnique({
        where: { id: existing.id },
        select: { usedAt: true, expiresAt: true },
      });

      const reason: TokenInvalidReason = !latest
        ? "INVALID"
        : latest.usedAt
          ? "USED"
          : "EXPIRED";

      return {
        success: false,
        reason,
        error: getInvalidTokenErrorMessage(reason),
      };
    }

    // Invalidar cualquier otro token pendiente del cliente por seguridad
    await tx.customerPasswordResetToken.updateMany({
      where: {
        customerId: existing.customerId,
        usedAt: null,
      },
      data: {
        usedAt: now,
      },
    });

    // Actualizar contraseña e incrementar sessionVersion para revocar sesiones activas
    await tx.customer.update({
      where: { id: existing.customerId },
      data: {
        password: hashedPassword,
        sessionVersion: { increment: 1 },
      },
    });

    return { success: true };
  });

  return txResult;
}
