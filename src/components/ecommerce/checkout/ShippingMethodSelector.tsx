"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Clock,
  ExternalLink,
  Loader2,
  MapPin,
  MessageCircle,
  RefreshCw,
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
} from "@/server/actions/ecommerce/shippingQuoteActions";
import type {
  GeorefLocalityOption,
  GeorefProvinceOption,
  QuotedShippingMethod,
  ShippingQuoteData,
  StorePickupInfo,
} from "@/schemas/shippingConfig";
import { formatCurrency } from "@/lib/utils";
import { companyConfig } from "@/config/company";

export interface CheckoutAddressFields {
  street: string;
  streetNumber: string;
  floorApt: string;
  postalCode: string;
  recipientName: string;
  notes: string;
}

export interface ShippingMethodSelectorProps {
  cartItems: Array<{ variantId: string; quantity: number }>;
  provinceId: string;
  localityId: string;
  onDestinationChange: (dest: {
    provinceId: string;
    provinceName: string;
    localityId: string;
    localityName: string;
  }) => void;
  selectedMethodId: string | null;
  onSelectMethod: (
    method: QuotedShippingMethod | null,
    quote: ShippingQuoteData | null
  ) => void;
  address: CheckoutAddressFields;
  onAddressChange: (patch: Partial<CheckoutAddressFields>) => void;
  errors?: {
    provinceId?: string;
    localityId?: string;
    shippingMethodId?: string;
    postalCode?: string;
    street?: string;
    streetNumber?: string;
    recipientName?: string;
  };
  priceChangedAlert?: {
    message: string;
    recalculatedShippingCost?: number;
  } | null;
  onClearPriceChangedAlert?: () => void;
  requoteSignal?: number;
  className?: string;
}

/**
 * Selector de destino y métodos de envío configurables para el checkout (RF-19).
 * Flujo de sección 6:
 * 1. El comprador elige provincia y localidad del catálogo Georef (sin CP).
 * 2. El servidor valida el destino y devuelve solo los métodos disponibles con precio real.
 * 3. DOMICILIO solicita calle, altura, piso/depto opcional y CP (validado solo por formato);
 *    RETIRO no solicita dirección ni CP y muestra dirección y horarios desde StoreSetting.
 * 4. Si el precio cambió entre cotización y confirmación, muestra aviso y botón "Volver a cotizar".
 */
export function ShippingMethodSelector({
  cartItems,
  provinceId,
  localityId,
  onDestinationChange,
  selectedMethodId,
  onSelectMethod,
  address,
  onAddressChange,
  errors = {},
  priceChangedAlert = null,
  onClearPriceChangedAlert,
  requoteSignal = 0,
  className = "",
}: ShippingMethodSelectorProps) {
  const [provinces, setProvinces] = useState<GeorefProvinceOption[]>([]);
  const [localities, setLocalities] = useState<GeorefLocalityOption[]>([]);
  const [loadingProvinces, setLoadingProvinces] = useState(true);
  const [loadingLocalities, setLoadingLocalities] = useState(false);

  const [quoteData, setQuoteData] = useState<ShippingQuoteData | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [isQuoting, setIsQuoting] = useState(false);

  const cartSignature = useMemo(
    () =>
      cartItems
        .map((i) => `${i.variantId}:${i.quantity}`)
        .sort()
        .join("|"),
    [cartItems]
  );

  // Refs estables para evitar loops de efectos
  const selectedMethodIdRef = useRef<string | null>(selectedMethodId);
  selectedMethodIdRef.current = selectedMethodId;
  const onSelectMethodRef = useRef(onSelectMethod);
  onSelectMethodRef.current = onSelectMethod;
  const onClearPriceChangedAlertRef = useRef(onClearPriceChangedAlert);
  onClearPriceChangedAlertRef.current = onClearPriceChangedAlert;
  const cartItemsRef = useRef(cartItems);
  cartItemsRef.current = cartItems;
  const requestSeqRef = useRef(0);

  // 1. Cargar provincias activas del catálogo local Georef
  useEffect(() => {
    let active = true;
    setLoadingProvinces(true);
    listPublicGeorefProvincesAction()
      .then((res) => {
        if (!active) return;
        if (res.success && res.data) {
          setProvinces(res.data);
        } else {
          setQuoteError(res.error || "No pudimos cargar las provincias disponibles.");
        }
      })
      .catch(() => {
        if (active) {
          setQuoteError("Error de conexión al cargar las provincias.");
        }
      })
      .finally(() => {
        if (active) setLoadingProvinces(false);
      });

    return () => {
      active = false;
    };
  }, []);

  // 2. Cargar localidades activas de la provincia seleccionada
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
          setQuoteError(res.error || "No pudimos cargar las localidades de esta provincia.");
        }
      })
      .catch(() => {
        if (active) {
          setLocalities([]);
          setQuoteError("Error de conexión al cargar las localidades.");
        }
      })
      .finally(() => {
        if (active) setLoadingLocalities(false);
      });

    return () => {
      active = false;
    };
  }, [provinceId]);

  // 3. Ejecutar cotización en servidor
  const runQuote = useCallback(
    async (targetProvinceId: string, targetLocalityId: string, clearAlert: boolean) => {
      const items = cartItemsRef.current;
      if (!targetProvinceId || !targetLocalityId || items.length === 0) {
        setQuoteData(null);
        setQuoteError(null);
        onSelectMethodRef.current(null, null);
        return;
      }

      const seq = ++requestSeqRef.current;
      setIsQuoting(true);
      setQuoteError(null);

      try {
        const res = await quoteCartShippingAction({
          provinceId: targetProvinceId,
          localityId: targetLocalityId,
          items,
        });

        if (seq !== requestSeqRef.current) return;

        if (!res.success || !res.data) {
          setQuoteData(null);
          setQuoteError(res.error || "No pudimos cotizar el envío para tu destino.");
          onSelectMethodRef.current(null, null);
          return;
        }

        setQuoteData(res.data);
        if (clearAlert && onClearPriceChangedAlertRef.current) {
          onClearPriceChangedAlertRef.current();
        }

        // Conservar selección previa si sigue disponible; de lo contrario elegir el primero disponible
        const prevId = selectedMethodIdRef.current;
        const stillAvailable = prevId
          ? res.data.methods.find((m) => m.id === prevId) ?? null
          : null;
        const nextMethod = stillAvailable ?? res.data.methods[0] ?? null;
        onSelectMethodRef.current(nextMethod, res.data);
      } catch {
        if (seq !== requestSeqRef.current) return;
        setQuoteData(null);
        setQuoteError("Error de conexión al cotizar el envío. Intentá nuevamente.");
        onSelectMethodRef.current(null, null);
      } finally {
        if (seq === requestSeqRef.current) {
          setIsQuoting(false);
        }
      }
    },
    []
  );

  // Cotizar automáticamente cuando cambia destino, carrito o señal externa de recotización
  useEffect(() => {
    if (provinceId && localityId && cartSignature) {
      void runQuote(provinceId, localityId, requoteSignal > 0);
    } else {
      setQuoteData(null);
      onSelectMethodRef.current(null, null);
    }
  }, [provinceId, localityId, cartSignature, requoteSignal, runQuote]);

  const provinceOptions = useMemo<CatalogSelectOption[]>(
    () => provinces.map((p) => ({ id: p.id, label: p.name })),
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

  const selectedMethod = useMemo<QuotedShippingMethod | null>(
    () => quoteData?.methods.find((m) => m.id === selectedMethodId) ?? null,
    [quoteData, selectedMethodId]
  );

  const storePickupInfo: StorePickupInfo | null = quoteData?.storePickupInfo ?? null;

  const handleProvinceSelect = (nextProvId: string) => {
    const prov = provinces.find((p) => p.id === nextProvId);
    onDestinationChange({
      provinceId: nextProvId,
      provinceName: prov?.name ?? "",
      localityId: "",
      localityName: "",
    });
    setQuoteData(null);
    setQuoteError(null);
    onSelectMethod(null, null);
  };

  const handleLocalitySelect = (nextLocId: string) => {
    const prov = provinces.find((p) => p.id === provinceId);
    const loc = localities.find((l) => l.id === nextLocId);
    onDestinationChange({
      provinceId,
      provinceName: prov?.name ?? "",
      localityId: nextLocId,
      localityName: loc?.name ?? "",
    });
  };

  const whatsappContingencyUrl = useMemo(() => {
    const provName = quoteData?.destination.provinceName ?? "";
    const locName = quoteData?.destination.localityName ?? "";
    const msg = encodeURIComponent(
      `¡Hola Matacos Deportes! No encontré métodos de envío disponibles para ${locName}, ${provName}. ¿Cómo podemos coordinar la entrega?`
    );
    return `https://wa.me/${companyConfig.whatsappNumber}?text=${msg}`;
  }, [quoteData]);

  return (
    <div className={`space-y-5 ${className}`} data-testid="shipping-method-selector">
      {/* Aviso de cambio de precio o método no disponible con botón Volver a cotizar */}
      {priceChangedAlert && (
        <div
          role="alert"
          data-testid="shipping-price-changed-alert"
          className="p-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs space-y-2.5"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-bold">{priceChangedAlert.message}</p>
              {priceChangedAlert.recalculatedShippingCost !== undefined && (
                <p className="text-[11px] text-amber-900">
                  Nuevo importe calculado:{" "}
                  <strong>
                    {priceChangedAlert.recalculatedShippingCost === 0
                      ? "Gratis"
                      : formatCurrency(priceChangedAlert.recalculatedShippingCost)}
                  </strong>
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            disabled={isQuoting || !provinceId || !localityId}
            onClick={() => void runQuote(provinceId, localityId, true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-900 hover:bg-amber-950 disabled:opacity-50 text-white text-xs font-bold transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isQuoting ? "animate-spin" : ""}`} />
            <span>Volver a cotizar</span>
          </button>
        </div>
      )}

      {/* Paso A: Selección de Provincia y Localidad oficial (Georef, sin CP) */}
      <div className="space-y-3">
        <div>
          <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
            1. Elegí tu destino (provincia y localidad)
          </h4>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Seleccioná tu provincia y localidad para ver las opciones de envío disponibles y sus tarifas vigentes.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <CatalogSearchableSelect
            label="Provincia"
            ariaLabel="Provincia de destino"
            required
            options={provinceOptions}
            value={provinceId}
            onChange={handleProvinceSelect}
            loading={loadingProvinces}
            placeholder="Seleccioná una provincia"
            searchPlaceholder="Buscar provincia..."
            error={errors.provinceId}
          />

          <CatalogSearchableSelect
            label="Localidad"
            ariaLabel="Localidad de destino"
            required
            options={localityOptions}
            value={localityId}
            onChange={handleLocalitySelect}
            disabled={!provinceId}
            loading={loadingLocalities}
            placeholder={
              provinceId ? "Seleccioná una localidad" : "Primero elegí una provincia"
            }
            searchPlaceholder="Buscar localidad..."
            error={errors.localityId}
          />
        </div>
      </div>

      {/* Error de cotización del servidor */}
      {quoteError && (
        <div
          role="alert"
          className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
          <span>{quoteError}</span>
        </div>
      )}

      {/* Estado de carga de cotización */}
      {isQuoting && (
        <div className="space-y-2.5 animate-pulse">
          <div className="flex items-center gap-2 text-xs text-slate-600 font-semibold">
            <Loader2 className="w-4 h-4 animate-spin text-[#00A811]" />
            <span>Calculando opciones de envío disponibles...</span>
          </div>
          <div className="h-16 bg-slate-100 rounded-xl border border-slate-200" />
          <div className="h-16 bg-slate-100 rounded-xl border border-slate-200" />
        </div>
      )}

      {/* Paso B: Opciones disponibles devueltas por el servidor */}
      {!isQuoting && quoteData && (
        <div className="space-y-3 pt-2 border-t border-slate-100">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
              2. Elegí cómo querés recibir tu pedido
            </h4>
            <button
              type="button"
              onClick={() => void runQuote(provinceId, localityId, true)}
              className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600 hover:text-slate-950 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Actualizar tarifas</span>
            </button>
          </div>

          {quoteData.methods.length === 0 ? (
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-2">
              <p className="font-bold">No hay envíos disponibles para tu destino</p>
              <p className="text-[11px] text-amber-800">
                Por el momento no hay métodos configurados para{" "}
                <strong>
                  {quoteData.destination.localityName},{" "}
                  {quoteData.destination.provinceName}
                </strong>
                . Contactanos por WhatsApp para coordinar la entrega.
              </p>
              <a
                href={whatsappContingencyUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition-colors"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                <span>Consultar por WhatsApp</span>
              </a>
            </div>
          ) : (
            <div className="space-y-2.5" role="radiogroup" aria-label="Métodos de envío disponibles">
              {quoteData.methods.map((method) => {
                const isSelected = selectedMethodId === method.id;
                return (
                  <label
                    key={method.id}
                    data-testid={`shipping-option-${method.id}`}
                    className={`flex items-start justify-between gap-3 p-4 rounded-xl border cursor-pointer transition-all ${
                      isSelected
                        ? "border-[#00D615] bg-emerald-50/40 ring-1 ring-[#00D615]"
                        : "border-slate-200 hover:border-slate-300 bg-white"
                    }`}
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <input
                        type="radio"
                        name="shippingMethodId"
                        value={method.id}
                        checked={isSelected}
                        onChange={() => {
                          onSelectMethod(method, quoteData);
                          if (onClearPriceChangedAlert) {
                            onClearPriceChangedAlert();
                          }
                        }}
                        className="mt-1 text-[#00A811] focus:ring-[#00D615]"
                      />
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          {method.type === "RETIRO" ? (
                            <Store className="w-4 h-4 text-[#00A811] shrink-0" />
                          ) : (
                            <Truck className="w-4 h-4 text-slate-700 shrink-0" />
                          )}
                          <span className="text-xs sm:text-sm font-bold text-slate-900">
                            {method.name}
                          </span>
                          {method.freeShippingApplied && (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-extrabold uppercase">
                              Envío gratis aplicado
                            </span>
                          )}
                        </div>
                        {method.description && (
                          <p className="text-xs text-slate-600">{method.description}</p>
                        )}
                        <p className="text-[11px] text-slate-500 flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span>{method.estimatedDeliveryText}</span>
                        </p>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      {method.freeShippingApplied && method.basePrice > 0 && (
                        <span className="block text-[11px] text-slate-400 line-through">
                          {formatCurrency(method.basePrice)}
                        </span>
                      )}
                      <span
                        className={`text-xs sm:text-sm font-black ${
                          method.isFree ? "text-[#00A811]" : "text-slate-900"
                        }`}
                      >
                        {method.isFree ? "Gratis" : formatCurrency(method.finalPrice)}
                      </span>
                    </div>
                  </label>
                );
              })}
            </div>
          )}

          {errors.shippingMethodId && (
            <p className="text-red-500 text-xs font-medium">{errors.shippingMethodId}</p>
          )}
        </div>
      )}

      {/* Paso C1: Información de Retiro en Local (desde StoreSetting, sin dirección ni CP) */}
      {selectedMethod && !selectedMethod.requiresAddress && storePickupInfo && (
        <div
          data-testid="store-pickup-info"
          className="p-4 rounded-xl bg-emerald-50/60 border border-emerald-200 space-y-1.5 text-xs text-emerald-950"
        >
          <div className="flex items-center gap-2 font-bold text-emerald-900">
            <MapPin className="w-4 h-4 text-[#00A811] shrink-0" />
            <span>Punto de retiro en local</span>
          </div>
          <p className="font-semibold">
            {storePickupInfo.storeAddress}, {storePickupInfo.storeCity} (CP{" "}
            {storePickupInfo.storePostalCode})
          </p>
          <p className="text-[11px] text-emerald-900/90 flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 text-[#00A811] shrink-0" />
            <span>{storePickupInfo.businessHours}</span>
          </p>
          <p className="text-[11px] text-slate-600 pt-1">
            No necesitás ingresar dirección ni código postal. Presentá tu DNI y el código de pedido al retirar.
          </p>
        </div>
      )}

      {/* Paso C2: Dirección y Código Postal (solo para métodos DOMICILIO) */}
      {selectedMethod && selectedMethod.requiresAddress && (
        <div
          data-testid="domicilio-address-fields"
          className="pt-4 border-t border-slate-100 space-y-3.5"
        >
          <div>
            <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
              3. Dirección de entrega ({quoteData?.destination.localityName},{" "}
              {quoteData?.destination.provinceName})
            </h4>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Completá tu calle, altura y código postal para el rótulo y la entrega.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Calle *
              </label>
              <input
                type="text"
                value={address.street}
                onChange={(e) => onAddressChange({ street: e.target.value })}
                placeholder="Ej: Av. 25 de Mayo"
                className={`w-full px-3 py-2 rounded-lg border text-xs text-slate-900 transition-colors focus:outline-none ${
                  errors.street
                    ? "border-red-500 focus:ring-2 focus:ring-red-400"
                    : "border-slate-300 focus:ring-2 focus:ring-[#00D615]"
                }`}
              />
              {errors.street && (
                <p className="text-red-500 text-[11px] mt-1 font-medium">{errors.street}</p>
              )}
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Altura / Número *
              </label>
              <input
                type="text"
                value={address.streetNumber}
                onChange={(e) => onAddressChange({ streetNumber: e.target.value })}
                placeholder="Ej: 450"
                className={`w-full px-3 py-2 rounded-lg border text-xs text-slate-900 transition-colors focus:outline-none ${
                  errors.streetNumber
                    ? "border-red-500 focus:ring-2 focus:ring-red-400"
                    : "border-slate-300 focus:ring-2 focus:ring-[#00D615]"
                }`}
              />
              {errors.streetNumber && (
                <p className="text-red-500 text-[11px] mt-1 font-medium">
                  {errors.streetNumber}
                </p>
              )}
            </div>

            <div className="sm:col-span-2">
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Piso o departamento (Opcional)
              </label>
              <input
                type="text"
                value={address.floorApt}
                onChange={(e) => onAddressChange({ floorApt: e.target.value })}
                placeholder="Ej: Piso 2 Dpto B"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-[#00D615] text-xs text-slate-900"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Código postal *
              </label>
              <input
                type="text"
                maxLength={10}
                value={address.postalCode}
                onChange={(e) => onAddressChange({ postalCode: e.target.value })}
                placeholder="3600 o P3600ABC"
                className={`w-full px-3 py-2 rounded-lg border text-xs font-mono text-slate-900 uppercase transition-colors focus:outline-none ${
                  errors.postalCode
                    ? "border-red-500 focus:ring-2 focus:ring-red-400"
                    : "border-slate-300 focus:ring-2 focus:ring-[#00D615]"
                }`}
              />
              {errors.postalCode ? (
                <p className="text-red-500 text-[11px] mt-1 font-medium">
                  {errors.postalCode}
                </p>
              ) : (
                <a
                  href="https://www.correoargentino.com.ar/formularios/cpa"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-1 text-[10px] text-sky-700 hover:text-sky-900 font-semibold underline inline-flex items-center gap-1"
                >
                  <span>Consultar CPA</span>
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              )}
            </div>

            <div className="sm:col-span-3">
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Destinatario *
              </label>
              <input
                type="text"
                value={address.recipientName}
                onChange={(e) => onAddressChange({ recipientName: e.target.value })}
                placeholder="Nombre completo de quien recibe"
                className={`w-full px-3 py-2 rounded-lg border text-xs text-slate-900 uppercase font-semibold transition-colors focus:outline-none ${
                  errors.recipientName
                    ? "border-red-500 focus:ring-2 focus:ring-red-400"
                    : "border-slate-300 focus:ring-2 focus:ring-[#00D615]"
                }`}
              />
              {errors.recipientName && (
                <p className="text-red-500 text-[11px] mt-1 font-medium">
                  {errors.recipientName}
                </p>
              )}
            </div>

            <div className="sm:col-span-3">
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Aclaraciones o notas para la entrega (Opcional)
              </label>
              <textarea
                value={address.notes}
                onChange={(e) => onAddressChange({ notes: e.target.value })}
                placeholder="Ej: Dejar en portería, entre qué calles queda..."
                rows={2}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-[#00D615] text-xs text-slate-900 bg-white"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
