"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  Truck,
  Store,
  Plus,
  Pencil,
  Trash2,
  ArrowUp,
  ArrowDown,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  X,
  Loader2,
  MapPin,
  Globe,
  Clock,
  Link2,
  ShieldAlert,
  PanelLeft,
} from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import {
  CatalogSearchableSelect,
  type CatalogSelectOption,
} from "@/components/ui/CatalogSearchableSelect";
import {
  formatShippingZonePreview,
  type GeorefLocalityOption,
  type GeorefProvinceOption,
  type SerializedShippingMethod,
  type SerializedShippingZoneEntry,
  type ShippingMethodTypeValue,
  type ShippingZoneModeValue,
  type StorePickupInfo,
} from "@/schemas/shippingConfig";
import {
  createShippingMethodAction,
  deleteShippingMethodAction,
  listGeorefLocalitiesAdminAction,
  listGeorefProvincesAdminAction,
  listShippingMethodsAdminAction,
  reorderShippingMethodsAction,
  toggleShippingMethodActiveAction,
  updateShippingMethodAction,
} from "@/server/actions/shippingConfigActions";

interface ShippingMethodsManagementViewProps {
  isSidebarOpen?: boolean;
  onToggleSidebar?: () => void;
}

interface DraftExclusionItem {
  localityId: string;
  localityName: string;
  departmentName: string | null;
  localityActive: boolean;
}

interface DraftZoneEntry {
  localKey: string;
  kind: "PROVINCIA" | "LOCALIDAD";
  provinceId: string;
  provinceName: string;
  provinceActive: boolean;
  localityId: string | null;
  localityName: string | null;
  departmentName: string | null;
  localityActive: boolean | null;
  exclusions: DraftExclusionItem[];
}

interface FormState {
  name: string;
  description: string;
  type: ShippingMethodTypeValue;
  price: string;
  estimatedDaysMin: string;
  estimatedDaysMax: string;
  minOrderAmount: string;
  maxOrderAmount: string;
  freeShippingFromAmount: string;
  trackingUrlTemplate: string;
  zoneMode: ShippingZoneModeValue;
  zoneEntries: DraftZoneEntry[];
}

function createEmptyFormState(): FormState {
  return {
    name: "",
    description: "",
    type: "DOMICILIO",
    price: "0",
    estimatedDaysMin: "1",
    estimatedDaysMax: "3",
    minOrderAmount: "",
    maxOrderAmount: "",
    freeShippingFromAmount: "",
    trackingUrlTemplate: "",
    zoneMode: "TODO_EL_PAIS",
    zoneEntries: [],
  };
}

function formatEstimatedDaysLabel(min: number, max: number): string {
  if (min === 0 && max === 0) return "En el día";
  if (min === max) return `${min} día${min === 1 ? "" : "s"} hábil${min === 1 ? "" : "es"}`;
  return `${min} a ${max} días hábiles`;
}

function parseOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function draftEntriesToPreview(
  zoneMode: ShippingZoneModeValue,
  entries: readonly DraftZoneEntry[]
): string {
  const mapped: SerializedShippingZoneEntry[] = entries.map((e) => ({
    id: e.localKey,
    kind: e.kind,
    provinceId: e.provinceId,
    provinceName: e.provinceName,
    provinceActive: e.provinceActive,
    localityId: e.localityId,
    localityName: e.localityName,
    departmentName: e.departmentName,
    localityActive: e.localityActive,
    exclusions: e.exclusions.map((ex) => ({
      id: `${e.localKey}-${ex.localityId}`,
      localityId: ex.localityId,
      localityName: ex.localityName,
      departmentName: ex.departmentName,
      localityActive: ex.localityActive,
    })),
  }));
  return formatShippingZonePreview(zoneMode, mapped);
}

export function ShippingMethodsManagementView({
  isSidebarOpen = true,
  onToggleSidebar,
}: ShippingMethodsManagementViewProps) {
  const [methods, setMethods] = useState<SerializedShippingMethod[]>([]);
  const [storePickupInfo, setStorePickupInfo] = useState<StorePickupInfo | null>(
    null
  );
  const [provinces, setProvinces] = useState<GeorefProvinceOption[]>([]);
  const [localitiesByProvince, setLocalitiesByProvince] = useState<
    Record<string, GeorefLocalityOption[]>
  >({});
  const [loadingLocalitiesFor, setLoadingLocalitiesFor] = useState<
    Record<string, boolean>
  >({});

  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [busyMethodId, setBusyMethodId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Modal crear / editar
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingMethod, setEditingMethod] =
    useState<SerializedShippingMethod | null>(null);
  const [form, setForm] = useState<FormState>(createEmptyFormState);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  // Controles para agregar una nueva entrada de zona en el modal
  const [builderProvinceId, setBuilderProvinceId] = useState("");
  const [builderScope, setBuilderScope] = useState<"PROVINCIA" | "LOCALIDAD">(
    "PROVINCIA"
  );
  const [builderLocalityId, setBuilderLocalityId] = useState("");
  const [builderError, setBuilderError] = useState<string | null>(null);

  // Confirmación de borrado
  const [deleteTarget, setDeleteTarget] =
    useState<SerializedShippingMethod | null>(null);

  const loadLocalitiesForProvince = useCallback(
    async (provinceId: string) => {
      if (!provinceId) return;
      if (localitiesByProvince[provinceId]) return;
      setLoadingLocalitiesFor((prev) => ({ ...prev, [provinceId]: true }));
      try {
        const res = await listGeorefLocalitiesAdminAction({ provinceId });
        if (res.success && res.data) {
          setLocalitiesByProvince((prev) => ({
            ...prev,
            [provinceId]: res.data!,
          }));
        }
      } finally {
        setLoadingLocalitiesFor((prev) => ({ ...prev, [provinceId]: false }));
      }
    },
    [localitiesByProvince]
  );

  const loadData = useCallback(async () => {
    setIsLoading(true);
    try {
      const [methodsRes, provsRes] = await Promise.all([
        listShippingMethodsAdminAction(),
        listGeorefProvincesAdminAction(),
      ]);

      if (methodsRes.success && methodsRes.data) {
        setMethods(methodsRes.data.methods);
        setStorePickupInfo(methodsRes.data.storePickupInfo);
      } else {
        setFeedback({
          type: "error",
          message:
            methodsRes.error ??
            "No se pudieron cargar los métodos de envío configurados.",
        });
      }

      if (provsRes.success && provsRes.data) {
        setProvinces(provsRes.data);
      }
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const provinceOptions = useMemo<CatalogSelectOption[]>(
    () =>
      provinces.map((p) => ({
        id: p.id,
        label: p.name,
        subtitle: p.isoId ? `Código ${p.isoId}` : null,
      })),
    [provinces]
  );

  const provinceNameById = useMemo(
    () => new Map(provinces.map((p) => [p.id, p.name])),
    [provinces]
  );

  const builderLocalityOptions = useMemo<CatalogSelectOption[]>(() => {
    if (!builderProvinceId) return [];
    const list = localitiesByProvince[builderProvinceId] ?? [];
    return list.map((loc) => ({
      id: loc.id,
      label: loc.name,
      subtitle: loc.departmentName ? `Depto. ${loc.departmentName}` : loc.category,
    }));
  }, [builderProvinceId, localitiesByProvince]);

  const liveZonePreview = useMemo(
    () => draftEntriesToPreview(form.zoneMode, form.zoneEntries),
    [form.zoneMode, form.zoneEntries]
  );

  const openCreateModal = () => {
    setEditingMethod(null);
    setForm(createEmptyFormState());
    setFormError(null);
    setFieldErrors({});
    setBuilderProvinceId("");
    setBuilderScope("PROVINCIA");
    setBuilderLocalityId("");
    setBuilderError(null);
    setIsModalOpen(true);
  };

  const openEditModal = (method: SerializedShippingMethod) => {
    setEditingMethod(method);
    const draftEntries: DraftZoneEntry[] = method.zoneEntries.map((entry) => ({
      localKey: entry.id,
      kind: entry.kind,
      provinceId: entry.provinceId,
      provinceName: entry.provinceName,
      provinceActive: entry.provinceActive,
      localityId: entry.localityId,
      localityName: entry.localityName,
      departmentName: entry.departmentName,
      localityActive: entry.localityActive,
      exclusions: entry.exclusions.map((ex) => ({
        localityId: ex.localityId,
        localityName: ex.localityName,
        departmentName: ex.departmentName,
        localityActive: ex.localityActive,
      })),
    }));

    setForm({
      name: method.name,
      description: method.description ?? "",
      type: method.type,
      price: String(method.price),
      estimatedDaysMin: String(method.estimatedDaysMin),
      estimatedDaysMax: String(method.estimatedDaysMax),
      minOrderAmount:
        method.minOrderAmount !== null ? String(method.minOrderAmount) : "",
      maxOrderAmount:
        method.maxOrderAmount !== null ? String(method.maxOrderAmount) : "",
      freeShippingFromAmount:
        method.freeShippingFromAmount !== null
          ? String(method.freeShippingFromAmount)
          : "",
      trackingUrlTemplate: method.trackingUrlTemplate ?? "",
      zoneMode: method.zoneMode,
      zoneEntries: draftEntries,
    });
    setFormError(null);
    setFieldErrors({});
    setBuilderProvinceId("");
    setBuilderScope("PROVINCIA");
    setBuilderLocalityId("");
    setBuilderError(null);
    setIsModalOpen(true);

    // Precargar localidades activas de todas las entradas PROVINCIA para el selector "Excepto estas localidades"
    const provinceIdsToLoad = new Set(
      draftEntries
        .filter((e) => e.kind === "PROVINCIA")
        .map((e) => e.provinceId)
    );
    provinceIdsToLoad.forEach((provId) => {
      void loadLocalitiesForProvince(provId);
    });
  };

  const closeModal = () => {
    if (isSaving) return;
    setIsModalOpen(false);
    setEditingMethod(null);
  };

  const handleBuilderProvinceChange = (provinceId: string) => {
    setBuilderProvinceId(provinceId);
    setBuilderLocalityId("");
    setBuilderError(null);
    if (provinceId) {
      void loadLocalitiesForProvince(provinceId);
    }
  };

  const handleAddZoneEntry = () => {
    setBuilderError(null);
    setFormError(null);

    if (!builderProvinceId) {
      setBuilderError("Seleccioná una provincia del catálogo oficial.");
      return;
    }

    const provinceName = provinceNameById.get(builderProvinceId) ?? builderProvinceId;

    if (builderScope === "PROVINCIA") {
      const alreadyExists = form.zoneEntries.some(
        (e) => e.kind === "PROVINCIA" && e.provinceId === builderProvinceId
      );
      if (alreadyExists) {
        setBuilderError(
          `La provincia ${provinceName} ya fue agregada como "Toda la provincia".`
        );
        return;
      }

      const newEntry: DraftZoneEntry = {
        localKey: `prov-${builderProvinceId}-${Date.now()}`,
        kind: "PROVINCIA",
        provinceId: builderProvinceId,
        provinceName,
        provinceActive: true,
        localityId: null,
        localityName: null,
        departmentName: null,
        localityActive: null,
        exclusions: [],
      };

      setForm((prev) => ({
        ...prev,
        zoneEntries: [...prev.zoneEntries, newEntry],
      }));
      void loadLocalitiesForProvince(builderProvinceId);
      setBuilderProvinceId("");
      setBuilderLocalityId("");
      return;
    }

    // Modo LOCALIDAD
    if (!builderLocalityId) {
      setBuilderError("Seleccioná una localidad del catálogo oficial.");
      return;
    }

    const alreadyIncluded = form.zoneEntries.some(
      (e) => e.kind === "LOCALIDAD" && e.localityId === builderLocalityId
    );
    if (alreadyIncluded) {
      setBuilderError("Esa localidad ya está incluida en el método.");
      return;
    }

    const loc = (localitiesByProvince[builderProvinceId] ?? []).find(
      (l) => l.id === builderLocalityId
    );
    if (!loc) {
      setBuilderError("La localidad seleccionada no pertenece al catálogo activo.");
      return;
    }

    const newEntry: DraftZoneEntry = {
      localKey: `loc-${loc.id}-${Date.now()}`,
      kind: "LOCALIDAD",
      provinceId: builderProvinceId,
      provinceName,
      provinceActive: true,
      localityId: loc.id,
      localityName: loc.name,
      departmentName: loc.departmentName,
      localityActive: true,
      exclusions: [],
    };

    setForm((prev) => ({
      ...prev,
      zoneEntries: [...prev.zoneEntries, newEntry],
    }));
    setBuilderLocalityId("");
  };

  const handleRemoveZoneEntry = (localKey: string) => {
    setForm((prev) => ({
      ...prev,
      zoneEntries: prev.zoneEntries.filter((e) => e.localKey !== localKey),
    }));
    setFormError(null);
  };

  const handleUpdateProvinceExclusions = (
    localKey: string,
    provinceId: string,
    selectedLocalityIds: string[]
  ) => {
    const activeLocs = localitiesByProvince[provinceId] ?? [];
    const activeById = new Map(activeLocs.map((l) => [l.id, l]));

    setForm((prev) => ({
      ...prev,
      zoneEntries: prev.zoneEntries.map((entry) => {
        if (entry.localKey !== localKey) return entry;
        const previousById = new Map(
          entry.exclusions.map((ex) => [ex.localityId, ex])
        );
        const nextExclusions: DraftExclusionItem[] = selectedLocalityIds.map(
          (locId) => {
            const activeLoc = activeById.get(locId);
            if (activeLoc) {
              return {
                localityId: activeLoc.id,
                localityName: activeLoc.name,
                departmentName: activeLoc.departmentName,
                localityActive: true,
              };
            }
            const prevEx = previousById.get(locId);
            return (
              prevEx ?? {
                localityId: locId,
                localityName: locId,
                departmentName: null,
                localityActive: false,
              }
            );
          }
        );
        return { ...entry, exclusions: nextExclusions };
      }),
    }));
    setFormError(null);
  };

  const handleRemoveSingleExclusion = (localKey: string, localityId: string) => {
    setForm((prev) => ({
      ...prev,
      zoneEntries: prev.zoneEntries.map((entry) => {
        if (entry.localKey !== localKey) return entry;
        return {
          ...entry,
          exclusions: entry.exclusions.filter(
            (ex) => ex.localityId !== localityId
          ),
        };
      }),
    }));
    setFormError(null);
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFieldErrors({});

    const priceNum = Number(form.price);
    const daysMinNum = Number(form.estimatedDaysMin);
    const daysMaxNum = Number(form.estimatedDaysMax);
    const minOrderNum = parseOptionalNumber(form.minOrderAmount);
    const maxOrderNum = parseOptionalNumber(form.maxOrderAmount);
    const freeFromNum = parseOptionalNumber(form.freeShippingFromAmount);

    const payloadBase = {
      name: form.name,
      description: form.description.trim() || null,
      type: form.type,
      price: priceNum,
      estimatedDaysMin: daysMinNum,
      estimatedDaysMax: daysMaxNum,
      minOrderAmount: minOrderNum,
      maxOrderAmount: maxOrderNum,
      freeShippingFromAmount: freeFromNum,
      trackingUrlTemplate: form.trackingUrlTemplate.trim() || null,
      zoneMode: form.zoneMode,
      zoneEntries:
        form.zoneMode === "PROVINCIA_LOCALIDAD"
          ? form.zoneEntries.map((entry) => ({
              kind: entry.kind,
              provinceId: entry.provinceId,
              localityId: entry.kind === "LOCALIDAD" ? entry.localityId : null,
              excludedLocalityIds:
                entry.kind === "PROVINCIA"
                  ? entry.exclusions.map((ex) => ex.localityId)
                  : [],
            }))
          : [],
    };

    setIsSaving(true);
    try {
      const res = editingMethod
        ? await updateShippingMethodAction({
            id: editingMethod.id,
            ...payloadBase,
          })
        : await createShippingMethodAction(payloadBase);

      if (!res.success) {
        setFormError(
          res.error ?? "No se pudo guardar el método de envío. Revisá los datos."
        );
        if (res.fieldErrors) {
          setFieldErrors(res.fieldErrors);
        }
        return;
      }

      setIsModalOpen(false);
      setEditingMethod(null);
      setFeedback({
        type: "success",
        message: editingMethod
          ? `Método "${res.data?.name ?? form.name}" actualizado correctamente.`
          : `Método "${res.data?.name ?? form.name}" creado correctamente.`,
      });
      await loadData();
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleActive = async (method: SerializedShippingMethod) => {
    setBusyMethodId(method.id);
    setFeedback(null);
    try {
      const nextActive = !method.active;
      const res = await toggleShippingMethodActiveAction({
        id: method.id,
        active: nextActive,
      });
      if (res.success && res.data) {
        setMethods((prev) =>
          prev.map((m) => (m.id === method.id ? res.data! : m))
        );
        setFeedback({
          type: "success",
          message: nextActive
            ? `Método "${method.name}" activado.`
            : `Método "${method.name}" desactivado.`,
        });
      } else {
        setFeedback({
          type: "error",
          message: res.error ?? "No se pudo cambiar el estado del método.",
        });
      }
    } finally {
      setBusyMethodId(null);
    }
  };

  const handleMove = async (index: number, direction: "up" | "down") => {
    const targetIndex = direction === "up" ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= methods.length) return;

    const reordered = [...methods];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(targetIndex, 0, moved!);

    const items = reordered.map((m, idx) => ({ id: m.id, displayOrder: idx }));
    setBusyMethodId(moved!.id);
    setFeedback(null);
    try {
      const res = await reorderShippingMethodsAction({ items });
      if (res.success && res.data) {
        setMethods(res.data.methods);
      } else {
        setFeedback({
          type: "error",
          message: res.error ?? "No se pudo reordenar los métodos de envío.",
        });
      }
    } finally {
      setBusyMethodId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setBusyMethodId(deleteTarget.id);
    setFeedback(null);
    try {
      const res = await deleteShippingMethodAction({ id: deleteTarget.id });
      if (res.success) {
        setMethods((prev) => prev.filter((m) => m.id !== deleteTarget.id));
        setFeedback({
          type: "success",
          message: `Método "${deleteTarget.name}" eliminado permanentemente.`,
        });
        setDeleteTarget(null);
      } else {
        setFeedback({
          type: "error",
          message: res.error ?? "No se pudo eliminar el método de envío.",
        });
        setDeleteTarget(null);
      }
    } finally {
      setBusyMethodId(null);
    }
  };

  const pricePreviewNumber = Number(form.price);
  const minAmountPreview = parseOptionalNumber(form.minOrderAmount);
  const maxAmountPreview = parseOptionalNumber(form.maxOrderAmount);
  const freeFromPreview = parseOptionalNumber(form.freeShippingFromAmount);

  return (
    <div className="flex-1 flex flex-col bg-[#f8fafc] min-h-screen min-w-0">
      {/* Barra superior sticky */}
      <header className="bg-white border-b border-slate-200 px-4 lg:px-8 py-4 sticky top-0 z-20 shadow-2xs">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            {onToggleSidebar && (
              <button
                type="button"
                onClick={onToggleSidebar}
                aria-label="Alternar menú lateral"
                className={`${
                  isSidebarOpen ? "md:hidden" : "flex"
                } items-center justify-center p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 cursor-pointer shrink-0`}
              >
                <PanelLeft className="w-5 h-5" />
              </button>
            )}
            <div className="w-11 h-11 rounded-2xl bg-emerald-50 text-emerald-700 border border-emerald-200/70 flex items-center justify-center shrink-0">
              <Truck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-lg sm:text-xl font-extrabold text-slate-900 tracking-tight truncate">
                Métodos y Zonas de Envío
              </h1>
              <p className="text-xs text-slate-500 mt-0.5 truncate">
                Configurá entregas a domicilio, retiro en local, tarifas, reglas de monto y cobertura territorial oficial.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadData()}
              disabled={isLoading}
              title="Actualizar listado"
              className="p-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`w-4 h-4 ${isLoading ? "animate-spin text-emerald-600" : ""}`}
              />
            </button>

            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#00D615] hover:bg-[#00b812] active:scale-[0.98] text-slate-950 font-bold text-xs uppercase tracking-wider shadow-sm shadow-[#00D615]/25 transition-all cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Nuevo método</span>
            </button>
          </div>
        </div>
      </header>

      {/* Contenido principal */}
      <main className="flex-1 px-4 lg:px-8 py-6">
        <div className="max-w-6xl mx-auto space-y-5">
          {/* Mensaje de feedback */}
          {feedback && (
            <div
              role="status"
              className={`p-4 rounded-2xl border text-xs flex items-center justify-between gap-3 animate-in fade-in slide-in-from-top-1 ${
                feedback.type === "success"
                  ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                  : "bg-red-50 border-red-200 text-red-900"
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {feedback.type === "success" ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                )}
                <span className="font-semibold">{feedback.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setFeedback(null)}
                aria-label="Cerrar aviso"
                className="text-slate-400 hover:text-slate-700 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Listado de métodos */}
          {isLoading ? (
            <div className="bg-white rounded-3xl border border-slate-200 p-14 flex flex-col items-center justify-center gap-3 text-slate-500">
              <Loader2 className="w-7 h-7 animate-spin text-emerald-600" />
              <p className="text-xs font-semibold">
                Cargando métodos de envío y catálogo territorial...
              </p>
            </div>
          ) : methods.length === 0 ? (
            <div className="bg-white rounded-3xl border border-dashed border-slate-300 p-12 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                <Truck className="w-6 h-6" />
              </div>
              <h2 className="text-base font-bold text-slate-900">
                Todavía no hay métodos de envío configurados
              </h2>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Creá tu primer método de envío a domicilio o retiro en local para ofrecerlo en la tienda online.
              </p>
              <button
                type="button"
                onClick={openCreateModal}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#00D615] hover:bg-[#00b812] text-slate-950 font-bold text-xs uppercase tracking-wider cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Crear primer método</span>
              </button>
            </div>
          ) : (
            <div className="space-y-3.5">
              {methods.map((method, idx) => {
                const isBusy = busyMethodId === method.id;
                const cannotDelete =
                  method.ordersCount > 0 || method.systemKey !== null;

                return (
                  <article
                    key={method.id}
                    className={`bg-white rounded-3xl border p-5 sm:p-6 transition-all ${
                      method.active
                        ? "border-slate-200 hover:border-slate-300 shadow-xs"
                        : "border-slate-200/80 bg-slate-50/70 opacity-80"
                    }`}
                  >
                    <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                      {/* Info principal */}
                      <div className="space-y-3 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-slate-100 text-slate-600 font-bold text-[11px] shrink-0">
                            {idx + 1}
                          </span>
                          <h2 className="text-base sm:text-lg font-extrabold text-slate-900 tracking-tight">
                            {method.name}
                          </h2>
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                              method.type === "RETIRO"
                                ? "bg-indigo-50 text-indigo-800 border-indigo-200"
                                : "bg-emerald-50 text-emerald-800 border-emerald-200"
                            }`}
                          >
                            {method.type === "RETIRO" ? (
                              <Store className="w-3 h-3" />
                            ) : (
                              <Truck className="w-3 h-3" />
                            )}
                            <span>
                              {method.type === "RETIRO"
                                ? "Retiro en local"
                                : "Envío a domicilio"}
                            </span>
                          </span>

                          {method.systemKey && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-slate-100 text-slate-600 border border-slate-200">
                              Base del sistema
                            </span>
                          )}

                          {method.ordersCount > 0 && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                              {method.ordersCount} pedido
                              {method.ordersCount === 1 ? "" : "s"} asociado
                              {method.ordersCount === 1 ? "" : "s"}
                            </span>
                          )}

                          {method.hasInactiveZones && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10.5px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                              <AlertTriangle className="w-3 h-3" />
                              <span>Contiene zonas inactivas en Georef</span>
                            </span>
                          )}
                        </div>

                        {method.description && (
                          <p className="text-xs text-slate-600 leading-relaxed">
                            {method.description}
                          </p>
                        )}

                        {/* Precio, demora y reglas de monto */}
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-slate-900 text-white font-extrabold">
                            {method.price === 0
                              ? `Gratis (${formatCurrency(0)})`
                              : formatCurrency(method.price)}
                          </span>

                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-slate-100 text-slate-700 font-semibold">
                            <Clock className="w-3.5 h-3.5 text-slate-400" />
                            <span>
                              {formatEstimatedDaysLabel(
                                method.estimatedDaysMin,
                                method.estimatedDaysMax
                              )}
                            </span>
                          </span>

                          {method.minOrderAmount !== null && (
                            <span className="inline-flex items-center px-2.5 py-1 rounded-xl bg-slate-100 text-slate-700 font-medium">
                              Mínimo: {formatCurrency(method.minOrderAmount)}
                            </span>
                          )}

                          {method.maxOrderAmount !== null && (
                            <span className="inline-flex items-center px-2.5 py-1 rounded-xl bg-slate-100 text-slate-700 font-medium">
                              Máximo: {formatCurrency(method.maxOrderAmount)}
                            </span>
                          )}

                          {method.freeShippingFromAmount !== null && (
                            <span className="inline-flex items-center px-2.5 py-1 rounded-xl bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold">
                              Envío gratis desde{" "}
                              {formatCurrency(method.freeShippingFromAmount)}
                            </span>
                          )}

                          {method.trackingUrlTemplate && (
                            <span
                              title={method.trackingUrlTemplate}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-sky-50 text-sky-800 border border-sky-200 font-medium"
                            >
                              <Link2 className="w-3 h-3" />
                              <span>Seguimiento configurado</span>
                            </span>
                          )}
                        </div>

                        {/* Cobertura / Zona */}
                        <div className="flex items-start gap-2 rounded-2xl bg-slate-50 border border-slate-200/80 px-3.5 py-2.5 text-xs">
                          {method.zoneMode === "TODO_EL_PAIS" ? (
                            <Globe className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                          ) : (
                            <MapPin className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                          )}
                          <div className="min-w-0">
                            <span className="font-bold text-slate-700 mr-1.5">
                              Zona:
                            </span>
                            <span className="text-slate-800 font-medium">
                              {method.zonePreview}
                            </span>
                          </div>
                        </div>

                        {/* Info de retiro en local si aplica (S2/S4) */}
                        {method.type === "RETIRO" && storePickupInfo && (
                          <div className="flex items-start gap-2 rounded-2xl bg-indigo-50/60 border border-indigo-200/70 px-3.5 py-2 text-[11.5px] text-indigo-950">
                            <Store className="w-3.5 h-3.5 text-indigo-600 shrink-0 mt-0.5" />
                            <span>
                              <strong>Punto de retiro (desde Configuración):</strong>{" "}
                              {storePickupInfo.storeAddress},{" "}
                              {storePickupInfo.storeCity} (CP{" "}
                              {storePickupInfo.storePostalCode}) —{" "}
                              {storePickupInfo.businessHours}
                            </span>
                          </div>
                        )}
                      </div>

                      {/* Acciones */}
                      <div className="flex flex-row lg:flex-col items-center lg:items-end justify-between gap-3 shrink-0 pt-2 lg:pt-0 border-t lg:border-t-0 border-slate-100">
                        {/* Switch Activo / Inactivo */}
                        <button
                          type="button"
                          role="switch"
                          aria-checked={method.active}
                          aria-label={
                            method.active
                              ? `Desactivar ${method.name}`
                              : `Activar ${method.name}`
                          }
                          disabled={isBusy}
                          onClick={() => void handleToggleActive(method)}
                          className="inline-flex items-center gap-2.5 cursor-pointer disabled:opacity-50 group"
                        >
                          <span className="text-xs font-bold text-slate-600 group-hover:text-slate-900">
                            {method.active ? "Activo" : "Inactivo"}
                          </span>
                          <span
                            className={`w-11 h-6 rounded-full transition-colors p-0.5 flex items-center ${
                              method.active ? "bg-[#00D615]" : "bg-slate-300"
                            }`}
                          >
                            <span
                              className={`w-5 h-5 rounded-full bg-white shadow-xs transition-transform ${
                                method.active ? "translate-x-5" : "translate-x-0"
                              }`}
                            />
                          </span>
                        </button>

                        {/* Botones de orden, editar y eliminar/desactivar */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={idx === 0 || isBusy}
                            onClick={() => void handleMove(idx, "up")}
                            title="Subir prioridad"
                            aria-label={`Subir ${method.name}`}
                            className="p-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            disabled={idx === methods.length - 1 || isBusy}
                            onClick={() => void handleMove(idx, "down")}
                            title="Bajar prioridad"
                            aria-label={`Bajar ${method.name}`}
                            className="p-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => openEditModal(method)}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-800 font-semibold text-xs cursor-pointer disabled:opacity-50"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            <span>Editar</span>
                          </button>

                          {!cannotDelete ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setDeleteTarget(method)}
                              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold text-xs cursor-pointer disabled:opacity-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Eliminar</span>
                            </button>
                          ) : (
                            <span
                              title={
                                method.systemKey
                                  ? "Método base del sistema: solo se desactiva."
                                  : "Tiene pedidos asociados: no se elimina, solo se desactiva."
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl bg-slate-100 text-slate-500 text-[11px] font-medium border border-slate-200"
                            >
                              <ShieldAlert className="w-3.5 h-3.5" />
                              <span>
                                {method.active
                                  ? "Solo desactivar"
                                  : "Desactivado"}
                              </span>
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </main>

      {/* Modal Crear / Editar Método de Envío */}
      {isModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="shipping-method-modal-title"
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
        >
          <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden my-auto">
            {/* Cabecera del modal */}
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0">
              <div>
                <h2
                  id="shipping-method-modal-title"
                  className="text-lg font-extrabold text-slate-900"
                >
                  {editingMethod
                    ? `Editar método: ${editingMethod.name}`
                    : "Nuevo método de envío"}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Definí nombre, tarifa única, reglas de monto y cobertura por catálogo territorial oficial.
                </p>
              </div>
              <button
                type="button"
                onClick={closeModal}
                aria-label="Cerrar formulario"
                className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Cuerpo scrollable */}
            <form
              id="shipping-method-form"
              onSubmit={handleSubmitForm}
              className="flex-1 overflow-y-auto px-6 py-5 space-y-6"
            >
              {formError && (
                <div
                  role="alert"
                  className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2.5"
                >
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span className="font-semibold">{formError}</span>
                </div>
              )}

              {/* 1. Identificación y tipo */}
              <section className="space-y-4">
                <h3 className="text-xs font-black uppercase tracking-wider text-slate-400">
                  1. Datos generales
                </h3>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5 sm:col-span-2">
                    <label
                      htmlFor="shipping-name"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Nombre visible en el checkout{" "}
                      <span className="text-red-500">*</span>
                    </label>
                    <input
                      id="shipping-name"
                      type="text"
                      value={form.name}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, name: e.target.value }))
                      }
                      placeholder="Ej: Envío interior de Formosa"
                      required
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#00D615]/40 focus:border-[#00D615]"
                    />
                    {fieldErrors.name && (
                      <p className="text-xs text-red-600 font-medium">
                        {fieldErrors.name}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5 sm:col-span-2">
                    <label
                      htmlFor="shipping-description"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Descripción (opcional)
                    </label>
                    <textarea
                      id="shipping-description"
                      rows={2}
                      value={form.description}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          description: e.target.value,
                        }))
                      }
                      placeholder="Ej: Entregas de lunes a viernes por transporte provincial."
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#00D615]/40 focus:border-[#00D615] resize-none"
                    />
                  </div>

                  {/* Tipo DOMICILIO / RETIRO */}
                  <div className="space-y-1.5 sm:col-span-2">
                    <span className="block text-xs font-semibold text-slate-700">
                      Tipo de entrega <span className="text-red-500">*</span>
                    </span>
                    <div className="grid grid-cols-2 gap-3">
                      <button
                        type="button"
                        onClick={() =>
                          setForm((prev) => ({ ...prev, type: "DOMICILIO" }))
                        }
                        className={`p-3 rounded-2xl border text-left transition-all cursor-pointer flex items-center gap-2.5 ${
                          form.type === "DOMICILIO"
                            ? "border-[#00D615] bg-emerald-50/70 text-slate-900 ring-2 ring-[#00D615]/25"
                            : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
                        }`}
                      >
                        <Truck className="w-4 h-4 text-emerald-600 shrink-0" />
                        <div>
                          <div className="text-xs font-bold">
                            Envío a domicilio
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Solicita calle, altura y CP al comprador
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          setForm((prev) => ({ ...prev, type: "RETIRO" }))
                        }
                        className={`p-3 rounded-2xl border text-left transition-all cursor-pointer flex items-center gap-2.5 ${
                          form.type === "RETIRO"
                            ? "border-[#00D615] bg-emerald-50/70 text-slate-900 ring-2 ring-[#00D615]/25"
                            : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
                        }`}
                      >
                        <Store className="w-4 h-4 text-indigo-600 shrink-0" />
                        <div>
                          <div className="text-xs font-bold">
                            Retiro en local
                          </div>
                          <div className="text-[11px] text-slate-500">
                            No solicita dirección del comprador
                          </div>
                        </div>
                      </button>
                    </div>

                    {form.type === "RETIRO" && storePickupInfo && (
                      <div className="mt-2 p-3 rounded-2xl bg-indigo-50 border border-indigo-200 text-[11.5px] text-indigo-950 flex items-start gap-2">
                        <Store className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                        <div>
                          <p className="font-bold">
                            Usa la dirección y horarios del local desde Configuración de Tienda:
                          </p>
                          <p className="mt-0.5">
                            {storePickupInfo.storeAddress},{" "}
                            {storePickupInfo.storeCity} (CP{" "}
                            {storePickupInfo.storePostalCode}) —{" "}
                            {storePickupInfo.businessHours}
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </section>

              {/* 2. Precio, demora y reglas de monto */}
              <section className="space-y-4 pt-2 border-t border-slate-100">
                <h3 className="text-xs font-black uppercase tracking-wider text-slate-400">
                  2. Tarifa, plazo estimado y reglas de monto
                </h3>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="shipping-price"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Precio único ($ ARS){" "}
                      <span className="text-red-500">*</span>
                    </label>
                    <input
                      id="shipping-price"
                      type="number"
                      step="0.01"
                      min="0"
                      value={form.price}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, price: e.target.value }))
                      }
                      required
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#00D615]/40 focus:border-[#00D615]"
                    />
                    <p className="text-[11px] text-slate-500">
                      Vista:{" "}
                      <strong className="text-slate-700">
                        {Number.isFinite(pricePreviewNumber) &&
                        pricePreviewNumber >= 0
                          ? formatCurrency(pricePreviewNumber)
                          : "—"}
                      </strong>
                    </p>
                    {fieldErrors.price && (
                      <p className="text-xs text-red-600 font-medium">
                        {fieldErrors.price}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="shipping-days-min"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Plazo mínimo (días){" "}
                      <span className="text-red-500">*</span>
                    </label>
                    <input
                      id="shipping-days-min"
                      type="number"
                      step="1"
                      min="0"
                      value={form.estimatedDaysMin}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          estimatedDaysMin: e.target.value,
                        }))
                      }
                      required
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#00D615]/40 focus:border-[#00D615]"
                    />
                    {fieldErrors.estimatedDaysMin && (
                      <p className="text-xs text-red-600 font-medium">
                        {fieldErrors.estimatedDaysMin}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="shipping-days-max"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Plazo máximo (días){" "}
                      <span className="text-red-500">*</span>
                    </label>
                    <input
                      id="shipping-days-max"
                      type="number"
                      step="1"
                      min="0"
                      value={form.estimatedDaysMax}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          estimatedDaysMax: e.target.value,
                        }))
                      }
                      required
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#00D615]/40 focus:border-[#00D615]"
                    />
                    {fieldErrors.estimatedDaysMax && (
                      <p className="text-xs text-red-600 font-medium">
                        {fieldErrors.estimatedDaysMax}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="shipping-min-order"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Monto mínimo del pedido (opcional)
                    </label>
                    <input
                      id="shipping-min-order"
                      type="number"
                      step="0.01"
                      min="0"
                      value={form.minOrderAmount}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          minOrderAmount: e.target.value,
                        }))
                      }
                      placeholder="Sin mínimo"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#00D615]/40 focus:border-[#00D615]"
                    />
                    {minAmountPreview !== null &&
                      Number.isFinite(minAmountPreview) && (
                        <p className="text-[11px] text-slate-500">
                          Desde {formatCurrency(minAmountPreview)}
                        </p>
                      )}
                    {fieldErrors.minOrderAmount && (
                      <p className="text-xs text-red-600 font-medium">
                        {fieldErrors.minOrderAmount}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="shipping-max-order"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Monto máximo del pedido (opcional)
                    </label>
                    <input
                      id="shipping-max-order"
                      type="number"
                      step="0.01"
                      min="0"
                      value={form.maxOrderAmount}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          maxOrderAmount: e.target.value,
                        }))
                      }
                      placeholder="Sin máximo"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#00D615]/40 focus:border-[#00D615]"
                    />
                    {maxAmountPreview !== null &&
                      Number.isFinite(maxAmountPreview) && (
                        <p className="text-[11px] text-slate-500">
                          Hasta {formatCurrency(maxAmountPreview)}
                        </p>
                      )}
                    {fieldErrors.maxOrderAmount && (
                      <p className="text-xs text-red-600 font-medium">
                        {fieldErrors.maxOrderAmount}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="shipping-free-from"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Envío gratis desde (opcional)
                    </label>
                    <input
                      id="shipping-free-from"
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={form.freeShippingFromAmount}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          freeShippingFromAmount: e.target.value,
                        }))
                      }
                      placeholder="Ej: 80000"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#00D615]/40 focus:border-[#00D615]"
                    />
                    {freeFromPreview !== null &&
                      Number.isFinite(freeFromPreview) && (
                        <p className="text-[11px] text-emerald-700 font-medium">
                          Gratis desde {formatCurrency(freeFromPreview)}
                        </p>
                      )}
                    {fieldErrors.freeShippingFromAmount && (
                      <p className="text-xs text-red-600 font-medium">
                        {fieldErrors.freeShippingFromAmount}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5 sm:col-span-3">
                    <label
                      htmlFor="shipping-tracking-url"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      URL de seguimiento (opcional)
                    </label>
                    <input
                      id="shipping-tracking-url"
                      type="text"
                      value={form.trackingUrlTemplate}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          trackingUrlTemplate: e.target.value,
                        }))
                      }
                      placeholder="https://seguimiento.ejemplo.com/{codigo}"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#00D615]/40 focus:border-[#00D615]"
                    />
                    <p className="text-[11px] text-slate-500">
                      Si la completás, usá el marcador{" "}
                      <code className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 font-bold">
                        {"{codigo}"}
                      </code>{" "}
                      donde se reemplazará el número de guía cargado al despachar.
                    </p>
                    {fieldErrors.trackingUrlTemplate && (
                      <p className="text-xs text-red-600 font-medium">
                        {fieldErrors.trackingUrlTemplate}
                      </p>
                    )}
                  </div>
                </div>
              </section>

              {/* 3. Zona de cobertura */}
              <section className="space-y-4 pt-2 border-t border-slate-100">
                <h3 className="text-xs font-black uppercase tracking-wider text-slate-400">
                  3. Zona de cobertura (Catálogo oficial Georef)
                </h3>

                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() =>
                      setForm((prev) => ({
                        ...prev,
                        zoneMode: "TODO_EL_PAIS",
                        zoneEntries: [],
                      }))
                    }
                    className={`p-3 rounded-2xl border text-left transition-all cursor-pointer flex items-center gap-2.5 ${
                      form.zoneMode === "TODO_EL_PAIS"
                        ? "border-[#00D615] bg-emerald-50/70 text-slate-900 ring-2 ring-[#00D615]/25"
                        : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
                    }`}
                  >
                    <Globe className="w-4 h-4 text-emerald-600 shrink-0" />
                    <div>
                      <div className="text-xs font-bold">Todo el país</div>
                      <div className="text-[11px] text-slate-500">
                        Sin restricción territorial
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setForm((prev) => ({
                        ...prev,
                        zoneMode: "PROVINCIA_LOCALIDAD",
                      }))
                    }
                    className={`p-3 rounded-2xl border text-left transition-all cursor-pointer flex items-center gap-2.5 ${
                      form.zoneMode === "PROVINCIA_LOCALIDAD"
                        ? "border-[#00D615] bg-emerald-50/70 text-slate-900 ring-2 ring-[#00D615]/25"
                        : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
                    }`}
                  >
                    <MapPin className="w-4 h-4 text-emerald-600 shrink-0" />
                    <div>
                      <div className="text-xs font-bold">
                        Por provincia / localidad
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Provincias completas (con exclusiones) o localidades
                      </div>
                    </div>
                  </button>
                </div>

                {form.zoneMode === "PROVINCIA_LOCALIDAD" && (
                  <div className="space-y-4">
                    {/* Constructor para agregar entradas de zona */}
                    <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <CatalogSearchableSelect
                          mode="single"
                          label="Provincia"
                          ariaLabel="Seleccionar provincia del catálogo"
                          options={provinceOptions}
                          value={builderProvinceId}
                          onChange={handleBuilderProvinceChange}
                          placeholder="Elegí una provincia..."
                          searchPlaceholder="Buscar provincia..."
                        />

                        <div className="space-y-1.5">
                          <span className="block text-xs font-semibold text-slate-700">
                            Alcance en la provincia
                          </span>
                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setBuilderScope("PROVINCIA");
                                setBuilderLocalityId("");
                                setBuilderError(null);
                              }}
                              className={`px-3 py-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                                builderScope === "PROVINCIA"
                                  ? "bg-slate-900 text-white border-slate-900"
                                  : "bg-white text-slate-600 border-slate-300 hover:border-slate-400"
                              }`}
                            >
                              Toda la provincia
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setBuilderScope("LOCALIDAD");
                                setBuilderError(null);
                                if (builderProvinceId) {
                                  void loadLocalitiesForProvince(
                                    builderProvinceId
                                  );
                                }
                              }}
                              className={`px-3 py-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                                builderScope === "LOCALIDAD"
                                  ? "bg-slate-900 text-white border-slate-900"
                                  : "bg-white text-slate-600 border-slate-300 hover:border-slate-400"
                              }`}
                            >
                              Una localidad
                            </button>
                          </div>
                        </div>
                      </div>

                      {builderScope === "LOCALIDAD" && (
                        <CatalogSearchableSelect
                          mode="single"
                          label="Localidad"
                          ariaLabel="Seleccionar localidad del catálogo"
                          options={builderLocalityOptions}
                          value={builderLocalityId}
                          onChange={(locId) => {
                            setBuilderLocalityId(locId);
                            setBuilderError(null);
                          }}
                          disabled={!builderProvinceId}
                          loading={Boolean(
                            builderProvinceId &&
                              loadingLocalitiesFor[builderProvinceId]
                          )}
                          placeholder={
                            builderProvinceId
                              ? "Elegí una localidad de la provincia..."
                              : "Primero elegí una provincia"
                          }
                          searchPlaceholder="Buscar localidad..."
                        />
                      )}

                      {builderError && (
                        <p className="text-xs text-red-600 font-medium">
                          {builderError}
                        </p>
                      )}

                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={handleAddZoneEntry}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Agregar zona</span>
                        </button>
                      </div>
                    </div>

                    {/* Lista de zonas agregadas */}
                    {form.zoneEntries.length > 0 && (
                      <div className="space-y-3">
                        {form.zoneEntries.map((entry) => {
                          const provLocalities =
                            localitiesByProvince[entry.provinceId] ?? [];
                          const exclusionOptions: CatalogSelectOption[] =
                            provLocalities.map((l) => ({
                              id: l.id,
                              label: l.name,
                              subtitle: l.departmentName
                                ? `Depto. ${l.departmentName}`
                                : l.category,
                            }));

                          return (
                            <div
                              key={entry.localKey}
                              className="p-4 rounded-2xl border border-slate-200 bg-white space-y-3"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
                                    <MapPin className="w-3.5 h-3.5 text-emerald-600" />
                                    {entry.kind === "PROVINCIA"
                                      ? `${entry.provinceName} (toda la provincia)`
                                      : `${entry.localityName ?? entry.localityId} (${entry.provinceName})`}
                                  </span>

                                  {(!entry.provinceActive ||
                                    entry.localityActive === false) && (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                                      <AlertTriangle className="w-3 h-3" />
                                      <span>Inactiva en catálogo</span>
                                    </span>
                                  )}
                                </div>

                                <button
                                  type="button"
                                  onClick={() =>
                                    handleRemoveZoneEntry(entry.localKey)
                                  }
                                  aria-label="Quitar zona"
                                  className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                                >
                                  <X className="w-4 h-4" />
                                </button>
                              </div>

                              {/* Selector "Excepto estas localidades" SOLO en entradas Toda la provincia */}
                              {entry.kind === "PROVINCIA" && (
                                <div className="space-y-2 pt-2 border-t border-slate-100">
                                  <CatalogSearchableSelect
                                    mode="multiple"
                                    label="Excepto estas localidades (opcional)"
                                    ariaLabel={`Excepto estas localidades de ${entry.provinceName}`}
                                    options={exclusionOptions}
                                    values={entry.exclusions.map(
                                      (ex) => ex.localityId
                                    )}
                                    onChange={(ids) =>
                                      handleUpdateProvinceExclusions(
                                        entry.localKey,
                                        entry.provinceId,
                                        ids
                                      )
                                    }
                                    loading={Boolean(
                                      loadingLocalitiesFor[entry.provinceId]
                                    )}
                                    placeholder={`Elegí localidades de ${entry.provinceName} a excluir...`}
                                    searchPlaceholder={`Buscar localidad en ${entry.provinceName}...`}
                                    selectedCountLabel={(count) =>
                                      `${count} localidad${count === 1 ? "" : "es"} excluida${count === 1 ? "" : "s"}`
                                    }
                                  />

                                  {entry.exclusions.length > 0 && (
                                    <div className="flex flex-wrap gap-1.5 pt-1">
                                      {entry.exclusions.map((ex) => (
                                        <span
                                          key={ex.localityId}
                                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                                            ex.localityActive
                                              ? "bg-amber-50 text-amber-900 border-amber-200"
                                              : "bg-rose-50 text-rose-800 border-rose-200"
                                          }`}
                                        >
                                          <span>
                                            Excepto: {ex.localityName}
                                            {!ex.localityActive
                                              ? " (inactiva)"
                                              : ""}
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              handleRemoveSingleExclusion(
                                                entry.localKey,
                                                ex.localityId
                                              )
                                            }
                                            aria-label={`Quitar exclusión ${ex.localityName}`}
                                            className="hover:text-rose-700 cursor-pointer"
                                          >
                                            <X className="w-3 h-3" />
                                          </button>
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {fieldErrors.zoneEntries && (
                      <p className="text-xs text-red-600 font-medium">
                        {fieldErrors.zoneEntries}
                      </p>
                    )}
                  </div>
                )}

                {/* Vista previa en vivo de la zona */}
                <div className="p-3.5 rounded-2xl bg-emerald-50/70 border border-emerald-200 text-xs">
                  <span className="font-bold text-emerald-900 block mb-0.5">
                    Vista previa de la zona
                  </span>
                  <span
                    data-testid="shipping-zone-preview"
                    className="text-emerald-950 font-semibold"
                  >
                    {liveZonePreview}
                  </span>
                </div>
              </section>
            </form>

            {/* Pie del modal */}
            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2.5 shrink-0">
              <button
                type="button"
                disabled={isSaving}
                onClick={closeModal}
                className="px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-bold text-xs cursor-pointer disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="submit"
                form="shipping-method-form"
                disabled={isSaving}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#00D615] hover:bg-[#00b812] text-slate-950 font-bold text-xs uppercase tracking-wider shadow-sm cursor-pointer disabled:opacity-50"
              >
                {isSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>
                  {isSaving
                    ? "Guardando..."
                    : editingMethod
                      ? "Guardar cambios"
                      : "Crear método"}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal confirmación de eliminación */}
      {deleteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-shipping-method-title"
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h2
                  id="delete-shipping-method-title"
                  className="text-base font-extrabold text-slate-900"
                >
                  Eliminar método de envío
                </h2>
                <p className="text-xs text-slate-600 mt-1">
                  ¿Seguro que querés eliminar{" "}
                  <strong>{deleteTarget.name}</strong>? Esta acción borra el
                  método y sus zonas configuradas.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-bold text-xs cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                disabled={busyMethodId === deleteTarget.id}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs cursor-pointer disabled:opacity-50"
              >
                Eliminar definitivamente
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
