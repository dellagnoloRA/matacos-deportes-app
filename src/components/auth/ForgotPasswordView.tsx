"use client";

import React, { useState, useTransition } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  Loader2,
  Mail,
} from "lucide-react";
import { requestCustomerPasswordResetAction } from "@/server/actions/ecommerce/customerPasswordResetActions";
import { useStoreSettings } from "@/hooks/useStoreSettings";

const DEFAULT_CONFIRMATION_MESSAGE =
  "Si existe una cuenta asociada a ese correo, te enviamos un enlace para restablecer tu contraseña. Revisá tu bandeja de entrada o carpeta de spam.";

export function ForgotPasswordView() {
  const storeSettings = useStoreSettings();
  const [isPending, startTransition] = useTransition();

  const [email, setEmail] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submittedMessage, setSubmittedMessage] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const normalizedEmail = email.trim();
    if (!normalizedEmail) {
      setErrorMessage("Ingresá tu correo electrónico para continuar.");
      return;
    }

    startTransition(async () => {
      const res = await requestCustomerPasswordResetAction({
        email: normalizedEmail,
      });

      if (!res.success) {
        setErrorMessage(
          res.error ||
            "No pudimos procesar tu solicitud en este momento. Intentá nuevamente."
        );
        return;
      }

      setSubmittedMessage(res.message || DEFAULT_CONFIRMATION_MESSAGE);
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

        {submittedMessage ? (
          <div className="w-full rounded-xl border border-slate-200 bg-white p-5 sm:p-6 shadow-2xs animate-in fade-in duration-200">
            <div className="w-10 h-10 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center mb-3.5">
              <CheckCircle2 className="w-5 h-5" />
            </div>

            <h1 className="text-xl font-bold text-slate-900 tracking-tight">
              Revisá tu correo
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 mt-1.5 leading-relaxed">
              {submittedMessage}
            </p>

            <div className="mt-4 p-3 rounded-lg bg-slate-50 border border-slate-200/80 text-xs text-slate-600 space-y-1">
              <p>
                El enlace de recuperación tiene una validez de{" "}
                <span className="font-semibold text-slate-900">30 minutos</span>.
              </p>
              <p>
                Si no lo encontrás en unos instantes, revisá tu carpeta de correo
                no deseado o spam.
              </p>
            </div>

            <div className="mt-5 space-y-2.5">
              <Link
                href="/cuenta"
                className="w-full py-2.5 bg-slate-900 hover:bg-black text-white text-xs sm:text-sm font-semibold rounded-lg transition-all shadow-xs flex items-center justify-center gap-2"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Volver a iniciar sesión</span>
              </Link>

              <button
                type="button"
                onClick={() => {
                  setSubmittedMessage(null);
                  setErrorMessage(null);
                }}
                className="w-full py-2 px-3 rounded-lg border border-slate-200 hover:border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-medium transition-colors cursor-pointer"
              >
                Probar con otro correo electrónico
              </button>
            </div>

            <div className="mt-4 pt-3 border-t border-slate-100 text-center">
              <p className="text-[11px] text-slate-500">
                ¿Seguís teniendo problemas para acceder?{" "}
                <a
                  href={`https://wa.me/${storeSettings.whatsappNumber}?text=Hola%20Matacos%20Deportes!%20Necesito%20ayuda%20para%20recuperar%20mi%20contrase%C3%B1a`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold text-slate-700 hover:text-slate-900 hover:underline"
                >
                  Escribinos por WhatsApp
                </a>
              </p>
            </div>
          </div>
        ) : (
          <div className="w-full animate-in fade-in duration-200">
            <div className="mb-4">
              <div className="inline-flex items-center justify-center w-9 h-9 rounded-lg bg-slate-100 text-slate-800 mb-3">
                <KeyRound className="w-4 h-4" />
              </div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
                Recuperar contraseña
              </h1>
              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                Ingresá el correo electrónico asociado a tu cuenta y te
                enviaremos un enlace seguro para crear una nueva clave.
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

            <form onSubmit={handleSubmit} className="space-y-3.5">
              <div>
                <label
                  htmlFor="recover-email"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Correo electrónico
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="recover-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="ejemplo@correo.com"
                    disabled={isPending}
                    className="w-full pl-9 pr-3 py-2 sm:py-2.5 rounded-lg border border-slate-200 text-xs sm:text-sm placeholder:text-slate-400 focus:outline-none focus:border-slate-900 focus:ring-1 focus:ring-slate-900 transition-colors bg-white shadow-2xs"
                    required
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={isPending}
                className="w-full py-2.5 bg-slate-900 hover:bg-black disabled:opacity-60 text-white text-xs sm:text-sm font-semibold rounded-lg transition-all shadow-xs cursor-pointer active:scale-[0.99] flex items-center justify-center gap-2"
              >
                {isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>
                  {isPending
                    ? "Enviando enlace..."
                    : "Enviar enlace de recuperación"}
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
