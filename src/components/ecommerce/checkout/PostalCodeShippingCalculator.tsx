"use client";

import React, { useEffect, useMemo, useState, useTransition } from "react";
import {
  AlertCircle,
  Calculator,
  Clock,
  Loader2,
  MapPin,
  MessageCircle,
  Store,
  Truck,
} from "lucide-react";
import {
  CatalogSearchableSelect,
  type CatalogSelectOption,
} from "@/components/ui/CatalogSearchableSelect";
import {
  listPublicGeorefLocalitiesAction,
  listPublicGeorefProvincesAction,
  quoteCartShippingAction,
  quoteProductShippingAction,
} from "@/server/actions/ecommerce/shippingQuoteActions";
import type {
  GeorefLocalityOption,
  GeorefProvinceOption,
  QuotedShippingMethod,
  ShippingQuoteData,
} from "@/schemas/shippingConfig";
import { formatCurrency } from "@/lib/utils";
import { companyConfig } from "@/config/company";

export interface PostalCodeShippingCalculatorProps {
  mode?: "product" | "cart";
  productId?: string;
  variantId?: string | null;
  quantity?: number;
  cartItems?: Array<{ variantId: string; quantity: number }>;
  initialProvinceId?: string;
  initialLocalityId?: string;
  selectedMethodId?: string | null;
  onSelectMethod?: (method: QuotedShippingMethod, quote: ShippingQuoteData) => void;
  onQuoteLoaded?: (quote: ShippingQuoteData) => void;
  className?: string;
}

/**
 * Calculadora pública de costos de envío por Provincia y Localidad oficial (Georef).
 * RF-19 S10 / S18 / S19: solicita únicamente provincia y localidad (nunca código postal)
 * y consulta siempre la cotización en el servidor.
 */
export function PostalCodeShippingCalculator({
  mode = "product",
  productId,
  variantId = null,
  quantity = 1,
  cartItems = [],
  initialProvinceId = "",
  initialLocalityId = "",
  selectedMethodId = null,
  onSelectMethod,
  onQuoteLoaded,
  className = "",
}: PostalCodeShippingCalculatorProps) {
  const [provinces, setProvinces] = useState<GeorefProvinceOption[]>([]);
  const [localities, setLocalities] = useState<GeorefLocalityOption[]>([]);
  const [loadingProvinces, setLoadingProvinces] = useState(true);
  const [loadingLocalities, setLoadingLocalities] = useState(false);

  const [provinceId, setProvinceId] = useState(initialProvinceId);
  const [localityId, setLocalityId] = useState(initialLocalityId);
  const [quoteData, setQuoteData] = useState<ShippingQuoteData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isQuoting, startQuotingTransition] = useTransition();

  // Cargar provincias activas del catálogo local
  useEffect(() => {
    let active = true;
    setLoadingProvinces(true);
    listPublicGeorefProvincesAction()
      .then((res) => {
        if (!active) return;
        if (res.success && res.data) {
          setProvinces(res.data);
        } else {
          setError(res.error || "No pudimos cargar las provincias disponibles.");
        }
      })
      .catch(() => {
        if (active) {
          setError("Error de conexión al cargar el catálogo de provincias.");
        }
      })
      .finally(() => {
        if (active) setLoadingProvinces(false);
      });

    return () => {
      active = false;
    };
  }, []);

  // Cargar localidades filtradas por provincia elegida
  useEffect(() => {
    if (!provinceId) {
      setLocalities([]);
      return;
    }

    let active = true;
    setLoadingLocalities(true);
    listPublicGeorefLocalitiesAction({ provinceId })
      .then((res) => {
        if (!active) return;
        if (res.success && res.data) {
          setLocalities(res.data);
        } else {
          setLocalities([]);
          setError(res.error || "No pudimos cargar las localidades de esa provincia.");
        }
      })
      .catch(() => {
        if (active) {
          setLocalities([]);
          setError("Error de conexión al cargar las localidades.");
        }
      })
      .finally(() => {
        if (active) setLoadingLocalities(false);
      });

    return () => {
      active = false;
    };
  }, [provinceId]);

  const provinceOptions = useMemo<CatalogSelectOption[]>(
    () =>
      provinces.map((p) => ({
        id: p.id,
        label: p.name,
      })),
    [provinces]
  );

  const localityOptions = useMemo<CatalogSelectOption[]>(
    () =>
      localities.map((l) => ({
        id: l.id,
        label: l.name,
        subtitle: l.departmentName ? `Depto. ${l.departmentName}` : null,
      })),
    [localities]
  );

  const handleProvinceChange = (nextProvinceId: string) => {
    setProvinceId(nextProvinceId);
    setLocalityId("");
    setQuoteData(null);
    setError(null);
  };

  const handleCalculate = () => {
    setError(null);

    if (!provinceId) {
      setError("Seleccioná una provincia.");
      return;
    }
    if (!localityId) {
      setError("Seleccioná una localidad.");
      return;
    }

    startQuotingTransition(async () => {
      try {
        const res =
          mode === "cart"
            ? await quoteCartShippingAction({
                provinceId,
                localityId,
                items: cartItems,
              })
            : await quoteProductShippingAction({
                provinceId,
                localityId,
                productId: productId ?? "",
                variantId: variantId ?? null,
                quantity,
              });

        if (!res.success || !res.data) {
          setQuoteData(null);
          setError(res.error || "No pudimos cotizar el envío para tu destino.");
          return;
        }

        setQuoteData(res.data);
        if (onQuoteLoaded) {
          onQuoteLoaded(res.data);
        }
      } catch {
        setQuoteData(null);
        setError("Error de conexión al cotizar el envío. Intentá nuevamente.");
      }
    });
  };

  const whatsappUrl = useMemo(() => {
    const provName = provinces.find((p) => p.id === provinceId)?.name ?? "";
    const locName = localities.find((l) => l.id === localityId)?.name ?? "";
    const destText = locName && provName ? ` para ${locName}, ${provName}` : "";
    const msg = encodeURIComponent(
      `¡Hola Matacos Deportes! Quiero consultar por opciones de envío${destText}.`
    );
    return `https://wa.me/${companyConfig.whatsappNumber}?text=${msg}`;
  }, [provinces, localities, provinceId, localityId]);

  return (
    <div
      className={`rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3.5 ${className}`}
      data-testid="shipping-calculator"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-slate-900 font-bold text-xs uppercase tracking-wider">
          <Calculator className="w-4 h-4 text-[#00A811]" />
          <span>Calculá el envío</span>
        </div>
        <span className="text-[11px] text-slate-500 font-medium">
          Solo provincia y localidad
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <CatalogSearchableSelect
          label="Provincia"
          ariaLabel="Provincia para calcular envío"
          options={provinceOptions}
          value={provinceId}
          onChange={handleProvinceChange}
          loading={loadingProvinces}
          placeholder="Seleccioná tu provincia"
          searchPlaceholder="Buscar provincia..."
        />

        <CatalogSearchableSelect
          label="Localidad"
          ariaLabel="Localidad para calcular envío"
          options={localityOptions}
          value={localityId}
          onChange={(nextLocId) => {
            setLocalityId(nextLocId);
            setQuoteData(null);
            setError(null);
          }}
          disabled={!provinceId}
          loading={loadingLocalities}
          placeholder={
            provinceId ? "Seleccioná tu localidad" : "Primero elegí provincia"
          }
          searchPlaceholder="Buscar localidad..."
        />
      </div>

      <button
        type="button"
        onClick={handleCalculate}
        disabled={isQuoting || !provinceId || !localityId}
        className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-xs font-bold uppercase tracking-wider transition-all cursor-pointer"
      >
        {isQuoting ? (
          <>
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Cotizando...</span>
          </>
        ) : (
          <span>Calcular envío</span>
        )}
      </button>

      {error && (
        <div
          role="alert"
          className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {isQuoting && (
        <div className="space-y-2 pt-1 animate-pulse">
          <div className="h-14 bg-slate-200 rounded-xl w-full" />
          <div className="h-14 bg-slate-200 rounded-xl w-full" />
        </div>
      )}

      {!isQuoting && quoteData && (
        <div className="space-y-2.5 pt-1">
          <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">
            <MapPin className="w-3.5 h-3.5 text-[#00A811]" />
            <span>
              Opciones para {quoteData.destination.localityName},{" "}
              {quoteData.destination.provinceName}:
            </span>
          </div>

          {quoteData.methods.length === 0 ? (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-2">
              <p className="font-bold">No hay envíos disponibles para tu destino</p>
              <p className="text-[11px] text-amber-800">
                Consultanos por WhatsApp para coordinar una alternativa de entrega.
              </p>
              <a
                href={whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] transition-colors"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                <span>Consultar por WhatsApp</span>
              </a>
            </div>
          ) : (
            <div className="space-y-2">
              {quoteData.methods.map((method) => {
                const isSelected = selectedMethodId === method.id;
                return (
                  <div
                    key={method.id}
                    onClick={() => onSelectMethod && onSelectMethod(method, quoteData)}
                    className={`p-3 rounded-xl border text-xs flex items-start justify-between gap-3 transition-all ${
                      isSelected
                        ? "bg-emerald-50/40 border-[#00A811] ring-1 ring-[#00A811]"
                        : "bg-white border-slate-200 hover:border-slate-300"
                    } ${onSelectMethod ? "cursor-pointer" : ""}`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <div className="mt-0.5 shrink-0 text-slate-700">
                        {method.type === "RETIRO" ? (
                          <Store className="w-4 h-4 text-[#00A811]" />
                        ) : (
                          <Truck className="w-4 h-4 text-slate-700" />
                        )}
                      </div>
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold text-slate-900">
                            {method.name}
                          </span>
                          {method.freeShippingApplied && (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-extrabold uppercase">
                              Envío gratis
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 flex items-center gap-1">
                          <Clock className="w-3 h-3 shrink-0" />
                          <span>{method.estimatedDeliveryText}</span>
                        </p>
                        {method.type === "RETIRO" && (
                          <p className="text-[11px] text-slate-500">
                            {quoteData.storePickupInfo.storeAddress},{" "}
                            {quoteData.storePickupInfo.storeCity} •{" "}
                            {quoteData.storePickupInfo.businessHours}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      {method.freeShippingApplied && method.basePrice > 0 && (
                        <span className="block text-[10px] text-slate-400 line-through">
                          {formatCurrency(method.basePrice)}
                        </span>
                      )}
                      <span
                        className={`font-black text-xs sm:text-sm ${
                          method.isFree ? "text-[#00A811]" : "text-slate-900"
                        }`}
                      >
                        {method.isFree ? "Gratis" : formatCurrency(method.finalPrice)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
