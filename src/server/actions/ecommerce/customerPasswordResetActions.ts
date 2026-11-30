"use server";

import {
  CustomerForgotPasswordSchema,
  CustomerResetPasswordSchema,
  type CustomerForgotPasswordInput,
  type CustomerResetPasswordInput,
} from "@/schemas/customer";
import { deleteCustomerSessionCookie } from "@/lib/customerSession";
import {
  GENERIC_FORGOT_PASSWORD_MESSAGE,
  requestCustomerPasswordReset,
  resetCustomerPassword,
  validateCustomerPasswordResetToken,
  type TokenInvalidReason,
  type ValidateResetTokenResult,
} from "@/server/services/customerPasswordResetService";

export interface RequestCustomerPasswordResetActionResult {
  success: boolean;
  message?: string;
  error?: string;
}

export interface ResetCustomerPasswordActionResult {
  success: boolean;
  reason?: TokenInvalidReason;
  error?: string;
}

/**
 * Solicitar envío de enlace de recuperación de contraseña para cliente web (`Customer`).
 * Nunca revela si el correo existe en la base de datos ni expone el token generado.
 */
export async function requestCustomerPasswordResetAction(
  input: CustomerForgotPasswordInput
): Promise<RequestCustomerPasswordResetActionResult> {
  try {
    const parsed = CustomerForgotPasswordSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error:
          parsed.error.errors[0]?.message ||
          "Debe proporcionar un correo electrónico válido",
      };
    }

    const result = await requestCustomerPasswordReset(parsed.data.email);
    return {
      success: true,
      message: result.message || GENERIC_FORGOT_PASSWORD_MESSAGE,
    };
  } catch (error) {
    console.error("Error en requestCustomerPasswordResetAction:", error);
    return {
      success: false,
      error:
        "No pudimos procesar tu solicitud en este momento. Intentá nuevamente en unos minutos.",
    };
  }
}

/**
 * Validar el estado de un token de recuperación antes de mostrar el formulario de cambio de clave.
 */
export async function validateCustomerPasswordResetTokenAction(
  token: string
): Promise<ValidateResetTokenResult> {
  try {
    return await validateCustomerPasswordResetToken(token || "");
  } catch (error) {
    console.error("Error en validateCustomerPasswordResetTokenAction:", error);
    return {
      valid: false,
      reason: "INVALID",
      error: "No pudimos validar el enlace de recuperación. Solicitá uno nuevo.",
    };
  }
}

/**
 * Restablecer la contraseña de un cliente web usando un token válido de un solo uso.
 * Invalida las sesiones activas en todos los dispositivos y limpia la cookie local actual.
 */
export async function resetCustomerPasswordAction(
  input: CustomerResetPasswordInput
): Promise<ResetCustomerPasswordActionResult> {
  try {
    const parsed = CustomerResetPasswordSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error:
          parsed.error.errors[0]?.message ||
          "Revisá los datos ingresados e intentá nuevamente",
      };
    }

    const result = await resetCustomerPassword(
      parsed.data.token,
      parsed.data.newPassword
    );

    if (!result.success) {
      return {
        success: false,
        reason: result.reason,
        error:
          result.error ||
          "El enlace de recuperación no es válido o ya caducó.",
      };
    }

    await deleteCustomerSessionCookie();

    return { success: true };
  } catch (error) {
    console.error("Error en resetCustomerPasswordAction:", error);
    return {
      success: false,
      error:
        "Ocurrió un error al actualizar tu contraseña. Intentá nuevamente.",
    };
  }
}
