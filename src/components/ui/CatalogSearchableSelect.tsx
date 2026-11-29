"use client";

import React, {
  useState,
  useRef,
  useEffect,
  useMemo,
  useId,
  useCallback,
} from "react";
import { ChevronDown, Search, Check, X, Loader2 } from "lucide-react";
import { normalizeSearch } from "@/lib/utils";

export interface CatalogSelectOption {
  id: string;
  label: string;
  subtitle?: string | null;
}

interface CatalogSearchableSelectBaseProps {
  label?: string;
  ariaLabel?: string;
  options: readonly CatalogSelectOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  disabled?: boolean;
  loading?: boolean;
  required?: boolean;
  error?: string | null;
  maxVisibleOptions?: number;
}

export interface CatalogSearchableSelectSingleProps
  extends CatalogSearchableSelectBaseProps {
  mode?: "single";
  value: string;
  onChange: (id: string) => void;
}

export interface CatalogSearchableSelectMultipleProps
  extends CatalogSearchableSelectBaseProps {
  mode: "multiple";
  values: readonly string[];
  onChange: (ids: string[]) => void;
  selectedCountLabel?: (count: number) => string;
}

export type CatalogSearchableSelectProps =
  | CatalogSearchableSelectSingleProps
  | CatalogSearchableSelectMultipleProps;

/**
 * Selector con búsqueda basado exclusivamente en IDs del catálogo oficial (sin texto libre).
 * Soporta modo selección única y múltiple, búsqueda tolerante a tildes (`normalizeSearch`),
 * navegación completa por teclado (Flechas, Enter, Escape) y atributos ARIA de combobox/listbox.
 */
export function CatalogSearchableSelect(props: CatalogSearchableSelectProps) {
  const {
    label,
    ariaLabel,
    options,
    placeholder = "Seleccioná una opción del catálogo",
    searchPlaceholder = "Buscar...",
    emptyMessage = "No se encontraron resultados en el catálogo",
    disabled = false,
    loading = false,
    required = false,
    error,
    maxVisibleOptions = 150,
  } = props;

  const isMultiple = props.mode === "multiple";
  const selectedIds = useMemo<string[]>(() => {
    if (props.mode === "multiple") {
      return [...props.values];
    }
    return props.value ? [props.value] : [];
  }, [props]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const optionById = useMemo(
    () => new Map(options.map((opt) => [opt.id, opt])),
    [options]
  );

  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const baseId = useId();
  const labelId = `${baseId}-label`;
  const listboxId = `${baseId}-listbox`;

  const indexedOptions = useMemo(
    () =>
      options.map((opt) => ({
        opt,
        searchHaystack: normalizeSearch(
          `${opt.label} ${opt.subtitle ?? ""}`
        ),
      })),
    [options]
  );

  const filteredOptions = useMemo(() => {
    const normalizedQuery = normalizeSearch(searchQuery);
    if (!normalizedQuery) {
      return options;
    }
    return indexedOptions
      .filter((item) => item.searchHaystack.includes(normalizedQuery))
      .map((item) => item.opt);
  }, [indexedOptions, options, searchQuery]);

  const visibleOptions = useMemo(
    () => filteredOptions.slice(0, maxVisibleOptions),
    [filteredOptions, maxVisibleOptions]
  );

  const closeDropdown = useCallback((returnFocus = false) => {
    setIsOpen(false);
    setSearchQuery("");
    setActiveIndex(0);
    if (returnFocus) {
      setTimeout(() => {
        triggerRef.current?.focus();
      }, 0);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;

    function handleClickOutside(event: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        closeDropdown(false);
      }
    }

    document.addEventListener("mousedown", handleClickOutside);
    const focusTimer = setTimeout(() => {
      searchInputRef.current?.focus();
    }, 20);

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      clearTimeout(focusTimer);
    };
  }, [isOpen, closeDropdown]);

  useEffect(() => {
    setActiveIndex(0);
  }, [searchQuery, options]);

  useEffect(() => {
    if (!isOpen || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(
      `[data-option-index="${activeIndex}"]`
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, isOpen]);

  const handleSelectOption = useCallback(
    (optionId: string) => {
      if (props.mode === "multiple") {
        const exists = props.values.includes(optionId);
        const nextValues = exists
          ? props.values.filter((id) => id !== optionId)
          : [...props.values, optionId];
        props.onChange(nextValues);
      } else {
        props.onChange(optionId);
        closeDropdown(true);
      }
    },
    [props, closeDropdown]
  );

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setIsOpen(true);
    } else if (e.key === "Escape" && isOpen) {
      e.preventDefault();
      closeDropdown(true);
    }
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeDropdown(true);
      return;
    }

    if (visibleOptions.length === 0) {
      if (e.key === "Enter") {
        e.preventDefault();
      }
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) =>
        prev < visibleOptions.length - 1 ? prev + 1 : 0
      );
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) =>
        prev > 0 ? prev - 1 : visibleOptions.length - 1
      );
    } else if (e.key === "Home") {
      e.preventDefault();
      setActiveIndex(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setActiveIndex(visibleOptions.length - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = visibleOptions[activeIndex];
      if (target) {
        handleSelectOption(target.id);
      }
    }
  };

  const triggerText = useMemo(() => {
    if (loading) return "Cargando catálogo...";
    if (props.mode === "multiple") {
      if (props.values.length === 0) return placeholder;
      if (props.selectedCountLabel) {
        return props.selectedCountLabel(props.values.length);
      }
      const names = props.values
        .map((id) => optionById.get(id)?.label ?? id)
        .slice(0, 2);
      return props.values.length > 2
        ? `${names.join(", ")} (+${props.values.length - 2})`
        : names.join(", ");
    }
    if (!props.value) return placeholder;
    const selected = optionById.get(props.value);
    if (!selected) return props.value;
    return selected.subtitle
      ? `${selected.label} — ${selected.subtitle}`
      : selected.label;
  }, [loading, props, placeholder, optionById]);

  const hasSelection = selectedIds.length > 0;
  const activeOptionId =
    isOpen && visibleOptions[activeIndex]
      ? `${baseId}-opt-${activeIndex}`
      : undefined;

  return (
    <div className="relative w-full" ref={containerRef}>
      {label && (
        <label
          id={labelId}
          className="block text-xs font-semibold text-slate-700 mb-1.5"
        >
          {label} {required && <span className="text-red-500">*</span>}
        </label>
      )}

      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-controls={listboxId}
        aria-labelledby={label ? labelId : undefined}
        aria-label={ariaLabel ?? label ?? placeholder}
        disabled={disabled || loading}
        onClick={() => {
          if (!disabled && !loading) {
            setIsOpen((prev) => !prev);
          }
        }}
        onKeyDown={handleTriggerKeyDown}
        className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border text-xs text-left transition-all ${
          disabled || loading
            ? "bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed"
            : isOpen
              ? "border-[#00D615] ring-2 ring-[#00D615]/25 bg-white text-slate-900 cursor-pointer"
              : error
                ? "border-red-500 ring-1 ring-red-400 bg-white text-slate-900 cursor-pointer"
                : hasSelection
                  ? "border-slate-300 text-slate-900 bg-white hover:border-slate-400 cursor-pointer"
                  : "border-slate-300 text-slate-400 bg-white hover:border-slate-400 cursor-pointer"
        }`}
      >
        <span className="truncate font-medium">{triggerText}</span>
        {loading ? (
          <Loader2 className="w-4 h-4 text-slate-400 shrink-0 animate-spin" />
        ) : (
          <ChevronDown
            className={`w-4 h-4 text-slate-400 shrink-0 transition-transform duration-150 ${
              isOpen ? "rotate-180 text-slate-700" : ""
            }`}
          />
        )}
      </button>

      {isOpen && !disabled && !loading && (
        <div className="absolute z-50 left-0 right-0 mt-1.5 bg-white rounded-xl border border-slate-200 shadow-xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
          <div className="p-2 border-b border-slate-100 bg-slate-50">
            <div className="relative flex items-center">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                aria-controls={listboxId}
                aria-activedescendant={activeOptionId}
                className="w-full pl-8 pr-7 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#00D615]/50 focus:border-[#00D615] bg-white"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    searchInputRef.current?.focus();
                  }}
                  aria-label="Limpiar búsqueda"
                  className="absolute right-2 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          <div
            ref={listRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel ?? label ?? placeholder}
            aria-multiselectable={isMultiple || undefined}
            className="max-h-56 overflow-y-auto py-1 divide-y divide-slate-50"
          >
            {visibleOptions.length > 0 ? (
              <>
                {visibleOptions.map((option, idx) => {
                  const isSelected = selectedSet.has(option.id);
                  const isActive = idx === activeIndex;
                  return (
                    <button
                      key={option.id}
                      id={`${baseId}-opt-${idx}`}
                      data-option-index={idx}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => handleSelectOption(option.id)}
                      className={`w-full text-left px-3.5 py-2 text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        isSelected
                          ? isActive
                            ? "bg-emerald-100/80 text-emerald-950 font-bold"
                            : "bg-emerald-50 text-emerald-900 font-bold"
                          : isActive
                            ? "bg-slate-100 text-slate-900"
                            : "text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate">{option.label}</div>
                        {option.subtitle && (
                          <div className="text-[10.5px] text-slate-400 font-normal truncate">
                            {option.subtitle}
                          </div>
                        )}
                      </div>
                      {isSelected && (
                        <Check className="w-3.5 h-3.5 text-[#00A811] shrink-0" />
                      )}
                    </button>
                  );
                })}
                {filteredOptions.length > maxVisibleOptions && (
                  <div className="px-3.5 py-2 text-[11px] text-slate-500 bg-slate-50 text-center">
                    Mostrando {maxVisibleOptions} de {filteredOptions.length}{" "}
                    resultados. Escribí para acotar la búsqueda.
                  </div>
                )}
              </>
            ) : (
              <div className="p-3.5 text-center text-xs text-slate-400">
                {emptyMessage}
              </div>
            )}
          </div>

          {isMultiple && (
            <div className="px-3 py-2 border-t border-slate-100 bg-slate-50 flex items-center justify-between text-[11px]">
              <span className="text-slate-500 font-medium">
                {selectedIds.length === 0
                  ? "Ninguna seleccionada"
                  : `${selectedIds.length} seleccionada${selectedIds.length === 1 ? "" : "s"}`}
              </span>
              <button
                type="button"
                onClick={() => closeDropdown(true)}
                className="px-2.5 py-1 rounded-lg bg-slate-900 text-white font-semibold hover:bg-slate-800 cursor-pointer"
              >
                Listo
              </button>
            </div>
          )}
        </div>
      )}

      {error && (
        <p className="text-xs text-red-600 font-medium mt-1 animate-in fade-in duration-150">
          {error}
        </p>
      )}
    </div>
  );
}
