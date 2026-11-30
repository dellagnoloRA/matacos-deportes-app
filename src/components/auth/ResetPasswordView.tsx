"use client";

import React, { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  Eye,
  EyeOff,
  Loader2,
  Lock,
} from "lucide-react";
import { resetCustomerPasswordAction } from "@/server/actions/ecommerce/customerPasswordResetActions";
import type { ValidateResetTokenResult } from "@/server/services/customerPasswordResetService";

interface ResetPasswordViewProps {
  token: string;
  initialValidation: ValidateResetTokenResult;
}

export function ResetPasswordView({
  token,
  initialValidation,
}: ResetPasswordViewProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [validation, setValidation] =
    useState<ValidateResetTokenResult>(initialValidation);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (newPassword.length < 6) {
      setErrorMessage(
        "La nueva contraseña debe tener al menos 6 caracteres."
      );
      return;
    }

    if (newPassword !== confirmPassword) {
      setErrorMessage(
        "Las contraseñas no coinciden. Verificá e intentá nuevamente."
      );
      return;
    }

    startTransition(async () => {
      const res = await resetCustomerPasswordAction({
        token,
        newPassword,
        confirmPassword,
      });

      if (!res.success) {
        if (res.reason) {
          setValidation({
            valid: false,
            reason: res.reason,
            error:
              res.error ||
              "El enlace de recuperación no es válido o ya caducó.",
          });
          return;
        }

        setErrorMessage(
          res.error ||
            "No pudimos actualizar tu contraseña. Revisá los datos e intentá nuevamente."
        );
        return;
      }

      router.replace("/cuenta?mode=login&reset=success");
    });
  };

  return (
    <div className="min-h-screen bg-white relative flex flex-col justify-between p-3 sm:p-4 lg:p-5 font-sans selection:bg-slate-900 selection:text-white">
      {/* Navegación superior */}
      <div className="w-full max-w-5xl mx-auto pt-1 sm:pt-1.5 flex items-center justify-between">
        <Link
          href="/cuenta"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-950 transition-colors py-1 px-2.5 rounded-lg hover:bg-slate-100 active:bg-slate-200"
        >
          <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
          <span>Volver a iniciar sesión</span>
        </Link>

        <Link
          href="/"
          className="text-xs font-medium text-slate-500 hover:text-slate-900 hover:underline py-1 px-2.5"
        >
          Ir a la tienda
        </Link>
      </div>

      {/* Contenedor principal centrado */}
      <main className="w-full max-w-[420px] sm:max-w-[440px] mx-auto flex flex-col items-center justify-center my-auto py-6 px-3 sm:px-0">
        <Link href="/" className="mb-3 sm:mb-4 text-center block">
          <img
            src="/matacos-deportes-logo.png"
            alt="Matacos Deportes"
            className="h-9 sm:h-10 w-auto object-contain mx-auto"
          />
        </Link>

        {!validation.valid ? (
          <div className="w-full rounded-xl border border-slate-200 bg-white p-5 sm:p-6 shadow-2xs animate-in fade-in duration-200">
            <div className="w-10 h-10 rounded-full bg-red-50 border border-red-200 text-red-600 flex items-center justify-center mb-3.5">
              <AlertCircle className="w-5 h-5" />
            </div>

            <h1 className="text-xl font-bold text-slate-900 tracking-tight">
              Enlace no disponible
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 mt-1.5 leading-relaxed">
              {validation.error}
            </p>

            <div className="mt-5 space-y-2.5">
              <Link
                href="/cuenta/recuperar"
                className="w-full py-2.5 bg-slate-900 hover:bg-black text-white text-xs sm:text-sm font-semibold rounded-lg transition-all shadow-xs flex items-center justify-center"
              >
                Solicitar un nuevo enlace
              </Link>

              <Link
                href="/cuenta"
                className="w-full py-2 px-3 rounded-lg border border-slate-200 hover:border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-medium transition-colors flex items-center justify-center gap-1.5"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Volver a iniciar sesión</span>
              </Link>
            </div>
          </div>
        ) : (
          <div className="w-full animate-in fade-in duration-200">
            <div className="mb-4">
              <div className="inline-flex items-center justify-center w-9 h-9 rounded-lg bg-slate-100 text-slate-800 mb-3">
                <Lock className="w-4 h-4" />
              </div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
                Crear nueva contraseña
              </h1>
              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                Definí una nueva clave para la cuenta{" "}
                <span className="font-semibold text-slate-800">
                  {validation.maskedEmail}
                </span>
                .
              </p>
            </div>

            {errorMessage && (
              <div className="mb-3.5 w-full p-3 rounded-xl text-xs font-semibold flex items-center justify-between gap-2 bg-red-600 text-white shadow-2xs animate-in fade-in slide-in-from-top-2">
                <div className="flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span className="leading-snug">{errorMessage}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setErrorMessage(null)}
                  className="text-white/80 hover:text-white ml-2 text-xs shrink-0 cursor-pointer"
                >
                  ✕
                </button>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-3">
              <div>
                <label
                  htmlFor="new-password"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Nueva contraseña (mínimo 6 caracteres)
                </label>
                <div className="relative">
                  <input
                    id="new-password"
                    type={showNewPassword ? "text" : "password"}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Ingresá tu nueva contraseña"
                    minLength={6}
                    disabled={isPending}
                    className="w-full px-3 py-2 sm:py-2.5 rounded-lg border border-slate-200 text-xs sm:text-sm placeholder:text-slate-400 focus:outline-none focus:border-slate-900 focus:ring-1 focus:ring-slate-900 transition-colors bg-white pr-9 shadow-2xs [&::-ms-reveal]:hidden [&::-ms-clear]:hidden"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((prev) => !prev)}
                    aria-label={
                      showNewPassword
                        ? "Ocultar nueva contraseña"
                        : "Mostrar nueva contraseña"
                    }
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5 cursor-pointer"
                  >
                    {showNewPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="confirm-password"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Confirmar nueva contraseña
                </label>
                <div className="relative">
                  <input
                    id="confirm-password"
                    type={showConfirmPassword ? "text" : "password"}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Repetí tu nueva contraseña"
                    minLength={6}
                    disabled={isPending}
                    className="w-full px-3 py-2 sm:py-2.5 rounded-lg border border-slate-200 text-xs sm:text-sm placeholder:text-slate-400 focus:outline-none focus:border-slate-900 focus:ring-1 focus:ring-slate-900 transition-colors bg-white pr-9 shadow-2xs [&::-ms-reveal]:hidden [&::-ms-clear]:hidden"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                    aria-label={
                      showConfirmPassword
                        ? "Ocultar confirmación de contraseña"
                        : "Mostrar confirmación de contraseña"
                    }
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5 cursor-pointer"
                  >
                    {showConfirmPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={isPending}
                className="w-full py-2.5 bg-slate-900 hover:bg-black disabled:opacity-60 text-white text-xs sm:text-sm font-semibold rounded-lg transition-all shadow-xs cursor-pointer active:scale-[0.99] mt-1 flex items-center justify-center gap-2"
              >
                {isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>
                  {isPending
                    ? "Guardando contraseña..."
                    : "Guardar nueva contraseña"}
                </span>
              </button>
            </form>

            <div className="text-center mt-4 pt-3 border-t border-slate-100">
              <Link
                href="/cuenta"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 hover:underline"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Volver a iniciar sesión</span>
              </Link>
            </div>
          </div>
        )}
      </main>

      <footer className="w-full max-w-5xl mx-auto text-center py-2 text-[11px] text-slate-400">
        <span>Matacos Deportes • Saavedra 241, Formosa Capital</span>
      </footer>
    </div>
  );
}
