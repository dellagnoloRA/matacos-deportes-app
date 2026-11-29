"use client";

import React, { useState, useMemo, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Check,
  CheckCircle2,
  ChevronRight,
  CreditCard,
  Building2,
  Truck,
  MapPin,
  Lock,
  ArrowRight,
  ShoppingBag,
  AlertCircle,
  Loader2,
  FileUp,
  Tag,
  Copy,
  Plus,
  Percent,
  ExternalLink,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { CheckoutHeader } from "@/components/ecommerce/checkout/CheckoutHeader";
import { LegalConsentCheckboxGroup } from "@/components/ecommerce/legal/LegalConsentCheckboxGroup";
import { useCart, useCartStore } from "@/stores/cartStore";
import { formatCurrency } from "@/lib/utils";
import { createGuestOrder } from "@/server/actions/ecommerce/checkoutActions";
import { getCurrentUserAction } from "@/server/actions/authActions";
import { getCurrentCustomerAction } from "@/server/actions/ecommerce/customerActions";
import { companyConfig } from "@/config/company";
import {
  ShippingMethodSelector,
  type CheckoutAddressFields,
} from "@/components/ecommerce/checkout/ShippingMethodSelector";
import {
  S18_ERR_LOCALITY_REQUIRED,
  S18_ERR_PROVINCE_REQUIRED,
  normalizeAndValidatePostalCode,
  type QuotedShippingMethod,
  type ShippingQuoteData,
} from "@/schemas/shippingConfig";

type PaymentMethodType = "CREDITO" | "DEBITO" | "MERCADO_PAGO" | "TRANSFERENCIA";

// Cross-selling complementary accessories ("Completá tu compra" style Asics)
import {
  COMPLEMENTARY_ITEMS,
  type ComplementaryItem,
  type ComplementaryVariant,
} from "@/lib/complementaryItems";

function ComplementaryAccessoryCard({
  item,
  cartItems,
  onAddToCart,
}: {
  item: ComplementaryItem;
  cartItems: { variantId: string; quantity: number }[];
  onAddToCart: (variant: ComplementaryVariant, item: ComplementaryItem) => void;
}) {
  const colors = useMemo(() => Array.from(new Set(item.variants.map((v) => v.color))), [item.variants]);
  const sizes = useMemo(() => Array.from(new Set(item.variants.map((v) => v.size))), [item.variants]);

  const [selectedColor, setSelectedColor] = useState(colors[0] || "");
  const [selectedSize, setSelectedSize] = useState(sizes[0] || "");

  useEffect(() => {
    if (colors.length > 0 && (!selectedColor || !colors.includes(selectedColor))) {
      setSelectedColor(colors[0]);
    }
  }, [colors, selectedColor]);

  useEffect(() => {
    if (sizes.length > 0 && (!selectedSize || !sizes.includes(selectedSize))) {
      setSelectedSize(sizes[0]);
    }
  }, [sizes, selectedSize]);

  const handleColorChange = (newColor: string) => {
    setSelectedColor(newColor);
    const validSizes = item.variants.filter((v) => v.color === newColor).map((v) => v.size);
    if (validSizes.length > 0 && !validSizes.includes(selectedSize)) {
      setSelectedSize(validSizes[0]);
    }
  };

  const handleSizeChange = (newSize: string) => {
    setSelectedSize(newSize);
    const validColors = item.variants.filter((v) => v.size === newSize).map((v) => v.color);
    if (validColors.length > 0 && !validColors.includes(selectedColor)) {
      setSelectedColor(validColors[0]);
    }
  };

  // Encontrar la variante que coincida con color y talle seleccionados
  const currentVariant = useMemo(() => {
    return (
      item.variants.find((v) => v.color === selectedColor && v.size === selectedSize) ||
      item.variants.find((v) => v.color === selectedColor) ||
      item.variants.find((v) => v.size === selectedSize) ||
      item.variants[0]
    );
  }, [item.variants, selectedColor, selectedSize]);

  // Verificar si esta variante específica ya fue agregada al carrito
  const isAlreadyInCart = useMemo(() => {
    if (!currentVariant) return false;
    return cartItems.some((ci) => ci.variantId === currentVariant.id);
  }, [cartItems, currentVariant]);

  return (
    <div className="bg-white rounded-2xl p-4 border border-slate-200/90 shadow-2xs flex flex-col justify-between hover:border-slate-300 transition-all text-left group">
      <div>
        {/* Discount tag badge (Estilo original Matacos) */}
        <span className="inline-block px-2 py-0.5 rounded bg-[#06241d] text-[#00D615] text-[10px] font-black tracking-wide mb-3">
          {item.discountTag}
        </span>

        {/* Product Image */}
        <div className="w-full h-32 rounded-xl bg-slate-50 flex items-center justify-center p-2 mb-3">
          <img
            src={item.image}
            alt={item.name}
            className="max-h-full max-w-full object-contain group-hover:scale-105 transition-transform"
          />
        </div>

        {/* Marca del producto (Orden original) */}
        <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
          {item.brand}
        </span>

        {/* Nombre del producto (Orden original) */}
        <h4 className="text-xs font-bold text-slate-900 line-clamp-2 mt-0.5 min-h-8">
          {item.name}
        </h4>
      </div>

      <div>
        {/* Precio en el medio con precio tachado justo debajo (Tipografía original) */}
        <div className="mt-3 text-center">
          <span className="text-xs sm:text-sm font-black text-slate-900 block">
            {formatCurrency(item.price)}
          </span>
          {item.originalPrice > item.price && (
            <span className="text-[10px] text-slate-400 line-through font-normal block mt-0.5">
              {formatCurrency(item.originalPrice)}
            </span>
          )}
        </div>

        {/* Selectors: Color & Talle */}
        <div className="mt-3 space-y-2 pt-2 border-t border-slate-100">
          <div className="grid grid-cols-2 gap-1.5">
            {/* Color Dropdown */}
            <div className="relative">
              <select
                value={selectedColor}
                onChange={(e) => handleColorChange(e.target.value)}
                className="w-full text-[11px] py-1.5 px-2 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg text-slate-800 font-medium focus:outline-none focus:border-slate-400 cursor-pointer"
                title="Seleccionar Color"
              >
                {colors.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            {/* Size / Talle Dropdown */}
            <div className="relative">
              <select
                value={selectedSize}
                onChange={(e) => handleSizeChange(e.target.value)}
                className="w-full text-[11px] py-1.5 px-2 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg text-slate-800 font-medium focus:outline-none focus:border-slate-400 cursor-pointer"
                title="Seleccionar Talle"
              >
                {sizes.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Action Button: Paleta Matacos (Verde Lima para Agregar, Verde Flúor con texto blanco para Agregado) */}
          {isAlreadyInCart ? (
            <button
              type="button"
              disabled
              className="w-full py-2.5 px-3 rounded-full bg-[#00D615] text-white text-xs font-black uppercase tracking-wider flex items-center justify-center gap-1.5 shadow-sm shadow-[#00D615]/25 cursor-default transition-all"
            >
              <Check className="w-4 h-4 stroke-[3] text-white" />
              <span>Agregado</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onAddToCart(currentVariant, item)}
              className="w-full py-2.5 px-3 rounded-full bg-[#9bdc65] hover:bg-[#8ccb55] active:scale-98 text-slate-950 text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-sm transition-all cursor-pointer"
            >
              <ShoppingBag className="w-3.5 h-3.5" />
              <span>Agregar al carrito</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default function CheckoutPage() {
  const router = useRouter();
  const cart = useCart();

  // Active step in the Asics progressive stepper: 1 | 2 | 3
  const [activeStep, setActiveStep] = useState<1 | 2 | 3>(1);
  const [step1Completed, setStep1Completed] = useState(false);
  const [step2Completed, setStep2Completed] = useState(false);

  // ==========================================================
  // STEP 1: IDENTIFICACIÓN
  // ==========================================================
  const [email, setEmail] = useState("");
  const [emailConfirmed, setEmailConfirmed] = useState(true);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [dni, setDni] = useState("");
  // Asics Style Phone inputs
  const [isCellPhone, setIsCellPhone] = useState(true);
  const [phoneAreaCode, setPhoneAreaCode] = useState("370");
  const [phoneLocalNumber, setPhoneLocalNumber] = useState("");
  const [subscribeNewsletter, setSubscribeNewsletter] = useState(false);
  const [step1Error, setStep1Error] = useState<string | null>(null);

  // Granular errors per field for custom inline validation (Asics style)
  const [errorsStep1, setErrorsStep1] = useState<{
    email?: string;
    emailConfirmed?: string;
    firstName?: string;
    lastName?: string;
    dni?: string;
    phone?: string;
  }>({});

  const [loggedInUser, setLoggedInUser] = useState<{
    customerId?: string;
    name: string;
    email: string;
    isCustomer?: boolean;
  } | null>(null);

  useEffect(() => {
    // 1. Verificar si hay un cliente web registrado (Customer)
    getCurrentCustomerAction()
      .then((res) => {
        if (res.success && res.data) {
          const cust = res.data;
          setLoggedInUser({
            customerId: cust.id,
            name: cust.name,
            email: cust.email,
            isCustomer: true,
          });
          setEmail((prev) => prev || cust.email);
          if (cust.dni) setDni((prev) => prev || cust.dni || "");
          if (cust.phone) {
            const clean = cust.phone.replace(/\D/g, "");
            if (clean.length > 6) {
              setPhoneLocalNumber((prev) => prev || clean.slice(-7));
            } else {
              setPhoneLocalNumber((prev) => prev || clean);
            }
          }
          const parts = cust.name.trim().split(" ");
          setFirstName((prev) => prev || parts[0] || "");
          setLastName((prev) => prev || parts.slice(1).join(" ") || "");
          if (cust.defaultAddress) setStreet((prev) => prev || cust.defaultAddress || "");
          if (cust.defaultPostalCode) setPostalCode((prev) => prev || cust.defaultPostalCode || "");
          return;
        }

        // 2. Si no hay cliente web autenticado, verificar si es staff/admin probando el checkout
        return getCurrentUserAction().then((user) => {
          if (user) {
            setLoggedInUser({
              name: user.name,
              email: user.email,
              isCustomer: false, // ¡No es un id de Customer!
            });
            setEmail((prev) => prev || user.email);
            const parts = user.name.trim().split(" ");
            setFirstName((prev) => prev || parts[0] || "");
            setLastName((prev) => prev || parts.slice(1).join(" ") || "");
          }
        });
      })
      .catch(() => {});
  }, []);

  // ==========================================================
  // STEP 2: DESTINO OFICIAL GEOREF Y MÉTODO DE ENTREGA (RF-19)
  // ==========================================================
  const [shippingProvinceId, setShippingProvinceId] = useState("");
  const [shippingProvinceName, setShippingProvinceName] = useState("");
  const [shippingLocalityId, setShippingLocalityId] = useState("");
  const [shippingLocalityName, setShippingLocalityName] = useState("");
  const [selectedQuoteMethod, setSelectedQuoteMethod] =
    useState<QuotedShippingMethod | null>(null);
  const [latestQuoteData, setLatestQuoteData] =
    useState<ShippingQuoteData | null>(null);
  const [shippingPriceChangedAlert, setShippingPriceChangedAlert] = useState<{
    message: string;
    recalculatedShippingCost?: number;
  } | null>(null);
  const [requoteSignal, setRequoteSignal] = useState(0);

  const [postalCode, setPostalCode] = useState("");
  const [street, setStreet] = useState("");
  const [streetNumber, setStreetNumber] = useState("");
  const [floorApt, setFloorApt] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [step2Error, setStep2Error] = useState<string | null>(null);

  const [errorsStep2, setErrorsStep2] = useState<{
    provinceId?: string;
    localityId?: string;
    shippingMethodId?: string;
    postalCode?: string;
    street?: string;
    streetNumber?: string;
    recipientName?: string;
  }>({});

  // ==========================================================
  // STEP 3: FORMA DE PAGO
  // ==========================================================
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodType>("CREDITO");

  const [errorsStep3, setErrorsStep3] = useState<{
    cardNumber?: string;
    cardHolder?: string;
    cardCvv?: string;
    cardExp?: string;
  }>({});

  // Current year & month for card expiration validation (e.g. Oct 2026 -> year 26, month 10)
  const currentYearShort = useMemo(() => new Date().getFullYear() % 100, []);
  const currentMonth = useMemo(() => new Date().getMonth() + 1, []);
  const availableYears = useMemo(() => {
    return Array.from({ length: 15 }, (_, i) => String(currentYearShort + i));
  }, [currentYearShort]);

  // Tarjeta de Crédito State
  const [creditCardNumber, setCreditCardNumber] = useState("");
  const [creditCardHolder, setCreditCardHolder] = useState("");
  const [creditCardExpMonth, setCreditCardExpMonth] = useState("12");
  const [creditCardExpYear, setCreditCardExpYear] = useState("28");
  const [creditCardCvv, setCreditCardCvv] = useState("");
  const [creditInstallments, setCreditInstallments] = useState<1 | 3 | 6>(1);
  const [sameBillingAddress, setSameBillingAddress] = useState(true);

  // Tarjeta de Débito State
  const [debitCardNumber, setDebitCardNumber] = useState("");
  const [debitCardHolder, setDebitCardHolder] = useState("");
  const [debitCardExpMonth, setDebitCardExpMonth] = useState("12");
  const [debitCardExpYear, setDebitCardExpYear] = useState("28");
  const [debitCardCvv, setDebitCardCvv] = useState("");

  // Transferencia State (Tiendanube Style - Foto 4)
  const [transferDocType, setTransferDocType] = useState<"DNI" | "CUIT">("DNI");
  const [transferDocNumber, setTransferDocNumber] = useState("");
  const [transferDocError, setTransferDocError] = useState<string | null>(null);
  const [receiptFileName, setReceiptFileName] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  // Track if user manually modified or cleared the transfer document
  const transferDocTouchedRef = React.useRef(false);

  // Legal Consent Checkboxes (Foto 1)
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [acceptedPrivacy, setAcceptedPrivacy] = useState(false);
  const [legalError, setLegalError] = useState<string | null>(null);

  // Auto-sync transfer document with contact DNI from Step 1 only if user hasn't manually edited it
  useEffect(() => {
    if (!transferDocTouchedRef.current && dni) {
      setTransferDocNumber(dni);
    }
  }, [dni]);

  // General notes
  const [notes, setNotes] = useState("");

  // Discount coupon
  const [couponInput, setCouponInput] = useState("");
  const [discountPercent, setDiscountPercent] = useState(0);
  const [couponNotice, setCouponNotice] = useState<string | null>(null);

  // Form submission status
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submissionError, setSubmissionError] = useState<string | null>(null);

  // Sync recipient name with Step 1 names
  useEffect(() => {
    if (firstName || lastName) {
      setRecipientName(`${firstName.trim()} ${lastName.trim()}`.trim());
    }
  }, [firstName, lastName]);

  // Validations for Step 1
  const isEmailValid = email.includes("@") && email.includes(".");
  const isFirstNameValid = firstName.trim().length >= 2;
  const isLastNameValid = lastName.trim().length >= 2;
  const cleanDni = dni.replace(/\D/g, "");
  const isDniValid = cleanDni.length >= 7 && cleanDni.length <= 11;

  // Phone validation & formatting (Asics Style)
  const cleanArea = phoneAreaCode.replace(/\D/g, "").slice(0, 4);
  const cleanLocal = phoneLocalNumber.replace(/\D/g, "").slice(0, 8);
  const isAreaCodeValid = cleanArea.length >= 2 && cleanArea.length <= 4;
  const isLocalNumberValid = cleanLocal.length >= 6 && cleanLocal.length <= 8;
  const isPhoneValid = isAreaCodeValid && isLocalNumberValid;

  const fullFormattedPhone = useMemo(() => {
    if (!cleanArea && !cleanLocal) return "";
    return isCellPhone
      ? `0${cleanArea} 15 ${cleanLocal}`
      : `0${cleanArea} ${cleanLocal}`;
  }, [isCellPhone, cleanArea, cleanLocal]);

  const internationalPhone = useMemo(() => {
    if (!cleanArea && !cleanLocal) return "";
    return isCellPhone
      ? `+54 9 ${cleanArea} ${cleanLocal}`
      : `+54 ${cleanArea} ${cleanLocal}`;
  }, [isCellPhone, cleanArea, cleanLocal]);

  // Scroll smoothly and immediately to the header of a step
  const scrollToStep = (stepNumber: 1 | 2 | 3) => {
    // Small timeout allows React to re-render collapsing/expanding sections first
    setTimeout(() => {
      const el = document.getElementById(`step-${stepNumber}`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }, 60);
  };

  // Format card number with spaces (#### #### #### ####)
  const formatCardInput = (val: string) => {
    const raw = val.replace(/\D/g, "").slice(0, 16);
    return raw.replace(/(\d{4})(?=\d)/g, "$1 ");
  };

  // Detect card issuer
  const detectCardBrand = (num: string) => {
    const clean = num.replace(/\D/g, "");
    if (clean.startsWith("4")) return "Visa";
    if (/^(5[1-5]|2[2-7])/.test(clean)) return "Mastercard";
    if (/^(34|37)/.test(clean)) return "Amex";
    if (/^(5896|6042|6043)/.test(clean)) return "Cabal";
    return null;
  };

  // Granular validator for Step 1
  const validateStep1 = () => {
    const errs: typeof errorsStep1 = {};

    // Email
    if (!email.trim()) {
      errs.email = "Este campo es obligatorio.";
    } else if (!email.includes("@") || !email.includes(".")) {
      errs.email = "Introduzca un correo electrónico válido, por favor.";
    }

    // Email confirmation
    if (!emailConfirmed) {
      errs.emailConfirmed = "Debes confirmar que el mail ingresado es correcto.";
    }

    // First Name
    if (!firstName.trim()) {
      errs.firstName = "Este campo es obligatorio.";
    } else if (firstName.trim().length < 2) {
      errs.firstName = "El nombre debe tener al menos 2 caracteres.";
    }

    // Last Name
    if (!lastName.trim()) {
      errs.lastName = "Este campo es obligatorio.";
    } else if (lastName.trim().length < 2) {
      errs.lastName = "El apellido debe tener al menos 2 caracteres.";
    }

    // DNI (sin puntos ni espacios)
    const cleanDniVal = dni.replace(/\D/g, "");
    if (!cleanDniVal) {
      errs.dni = "Este campo es obligatorio.";
    } else if (cleanDniVal.length < 7 || cleanDniVal.length > 11) {
      errs.dni = "Revisá haber cargado al menos 7 dígitos";
    }

    // Teléfono / Celular (Asics Style)
    if (!cleanArea && !cleanLocal) {
      errs.phone = "Este campo es obligatorio.";
    } else if (!isAreaCodeValid) {
      errs.phone = "Código de área inválido (ej: 370 para Formosa, 11 para CABA).";
    } else if (!isLocalNumberValid) {
      errs.phone = "Número incompleto (debe tener entre 6 y 8 dígitos).";
    }

    return errs;
  };

  // Granular validator for Step 2 (RF-19 S18 / S19 / S2)
  const validateStep2 = () => {
    const errs: typeof errorsStep2 = {};

    if (!shippingProvinceId) {
      errs.provinceId = S18_ERR_PROVINCE_REQUIRED;
    }
    if (!shippingLocalityId) {
      errs.localityId = S18_ERR_LOCALITY_REQUIRED;
    }
    if (!selectedQuoteMethod) {
      errs.shippingMethodId = "Seleccioná un método de envío disponible para tu destino.";
    } else if (selectedQuoteMethod.requiresAddress) {
      const cpCheck = normalizeAndValidatePostalCode(postalCode);
      if (!cpCheck.valid) {
        errs.postalCode = cpCheck.error;
      }
      if (!street.trim()) {
        errs.street = "Este campo es obligatorio.";
      }
      if (!streetNumber.trim()) {
        errs.streetNumber = "Este campo es obligatorio.";
      }
      if (!recipientName.trim()) {
        errs.recipientName = "Este campo es obligatorio.";
      }
    }

    return errs;
  };

  // Granular validator for Step 3
  const validateStep3 = () => {
    const errs: typeof errorsStep3 = {};

    if (paymentMethod === "CREDITO") {
      const cleanNum = creditCardNumber.replace(/\D/g, "");
      if (!cleanNum) {
        errs.cardNumber = "Este campo es obligatorio.";
      } else if (cleanNum.length < 15) {
        errs.cardNumber = "Introduzca un número de tarjeta válido, por favor.";
      }

      if (!creditCardHolder.trim()) {
        errs.cardHolder = "Este campo es obligatorio.";
      }

      const cleanCvv = creditCardCvv.replace(/\D/g, "");
      if (!cleanCvv) {
        errs.cardCvv = "Este campo es obligatorio.";
      } else if (cleanCvv.length < 3) {
        errs.cardCvv = "Introduzca un código de seguridad válido, por favor.";
      }

      // Validar fecha de vencimiento crédito
      const expMonth = parseInt(creditCardExpMonth, 10);
      const expYear = parseInt(creditCardExpYear, 10);
      if (
        expYear < currentYearShort ||
        (expYear === currentYearShort && expMonth < currentMonth)
      ) {
        errs.cardExp = "La tarjeta se encuentra vencida. Ingrese una fecha válida.";
      }
    } else if (paymentMethod === "DEBITO") {
      const cleanNum = debitCardNumber.replace(/\D/g, "");
      if (!cleanNum) {
        errs.cardNumber = "Este campo es obligatorio.";
      } else if (cleanNum.length < 15) {
        errs.cardNumber = "Introduzca un número de tarjeta de débito válido, por favor.";
      }

      if (!debitCardHolder.trim()) {
        errs.cardHolder = "Este campo es obligatorio.";
      }

      const cleanCvv = debitCardCvv.replace(/\D/g, "");
      if (!cleanCvv) {
        errs.cardCvv = "Este campo es obligatorio.";
      } else if (cleanCvv.length < 3) {
        errs.cardCvv = "Introduzca un código de seguridad válido, por favor.";
      }

      // Validar fecha de vencimiento débito
      const expMonth = parseInt(debitCardExpMonth, 10);
      const expYear = parseInt(debitCardExpYear, 10);
      if (
        expYear < currentYearShort ||
        (expYear === currentYearShort && expMonth < currentMonth)
      ) {
        errs.cardExp = "La tarjeta se encuentra vencida. Ingrese una fecha válida.";
      }
    } else if (paymentMethod === "TRANSFERENCIA") {
      const cleanDoc = transferDocNumber.replace(/\D/g, "");
      if (!cleanDoc) {
        setTransferDocError("Ingresá el número de documento del titular de la cuenta bancaria.");
        errs.cardHolder = "Documento del titular requerido";
      } else if (cleanDoc.length < 7 || cleanDoc.length > 11) {
        setTransferDocError("El documento o CUIT debe tener entre 7 y 11 dígitos numéricos.");
        errs.cardHolder = "Documento del titular inválido";
      } else {
        setTransferDocError(null);
      }
    }

    return errs;
  };

  // Handler Step 1 -> Step 2
  const handleContinueStep1 = (e: React.FormEvent) => {
    e.preventDefault();
    setStep1Error(null);

    const errs = validateStep1();
    setErrorsStep1(errs);

    if (Object.keys(errs).length > 0) {
      return;
    }

    setStep1Completed(true);
    setActiveStep(2);
    scrollToStep(2);
  };

  // Handler Step 2 -> Step 3
  const handleContinueStep2 = (e: React.FormEvent) => {
    e.preventDefault();
    setStep2Error(null);

    const errs = validateStep2();
    setErrorsStep2(errs);

    if (Object.keys(errs).length > 0) {
      return;
    }

    setStep2Completed(true);
    setActiveStep(3);
    scrollToStep(3);
  };

  // Copy to clipboard helper
  const copyToClipboard = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2500);
  };

  // Coupon apply
  const handleApplyCoupon = () => {
    const code = couponInput.trim().toUpperCase();
    if (code === "MATACOS10" || code === "ASICS10") {
      setDiscountPercent(10);
      setCouponNotice("¡Cupón del 10% de descuento aplicado con éxito!");
    } else if (code) {
      setDiscountPercent(0);
      setCouponNotice("El cupón ingresado no es válido o ha expirado.");
    }
  };

  // Cost calculations (respaldado por cotización del servidor)
  const rawSubtotal = latestQuoteData?.subtotalAfterDiscounts ?? cart.subtotal;
  const discountAmount = discountPercent > 0 ? (rawSubtotal * discountPercent) / 100 : 0;
  const subtotalWithDiscount = rawSubtotal - discountAmount;
  const currentShippingCost = selectedQuoteMethod?.finalPrice ?? 0;
  const totalAmount = subtotalWithDiscount + currentShippingCost;

  // Cuotas amounts for credit card
  const cuota1Monto = totalAmount;
  const cuota3Monto = totalAmount / 3;
  const cuota6Monto = totalAmount / 6;

  // Re-cotizar desde el aviso de cambio de precio
  const handleRequoteFromAlert = () => {
    setSubmissionError(null);
    setRequoteSignal((prev) => prev + 1);
    setStep2Completed(false);
    setActiveStep(2);
    scrollToStep(2);
  };

  // Final Order Submission
  const handleFinalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmissionError(null);

    if (!selectedQuoteMethod || !shippingProvinceId || !shippingLocalityId) {
      setSubmissionError("Seleccioná primero un destino y un método de envío disponible.");
      setStep2Completed(false);
      setActiveStep(2);
      scrollToStep(2);
      return;
    }

    if (!acceptedTerms || !acceptedPrivacy) {
      setLegalError("Debés aceptar los Términos y Condiciones y las Políticas de Privacidad para continuar.");
      return;
    } else {
      setLegalError(null);
    }

    const errs = validateStep3();
    setErrorsStep3(errs);

    if (Object.keys(errs).length > 0) {
      return;
    }

    setIsSubmitting(true);

    try {
      const fullName = `${firstName.trim()} ${lastName.trim()}`;

      // Formatear dirección solo para métodos DOMICILIO; RETIRO no envía dirección ni CP
      const isDomicilio = selectedQuoteMethod.requiresAddress;
      const formattedAddress = isDomicilio
        ? `${street.trim()} ${streetNumber.trim()}${
            floorApt.trim() ? `, Piso/Dpto ${floorApt.trim()}` : ""
          }`
        : null;
      const effectiveCp = isDomicilio ? postalCode.trim() : null;

      // Prepare items payload
      const cartItemsPayload = cart.items.map((item) => ({
        variantId: item.variantId,
        quantity: item.quantity,
        expectedUnitPrice: item.price,
      }));

      // Build notes string including payment & card summary
      let paymentNotes = `Método: ${paymentMethod}`;
      if (paymentMethod === "CREDITO") {
        const last4 = creditCardNumber.replace(/\D/g, "").slice(-4);
        paymentNotes += ` | Tarjeta Crédito (**** ${last4}) en ${creditInstallments} cuota(s) fija(s)`;
      } else if (paymentMethod === "DEBITO") {
        const last4 = debitCardNumber.replace(/\D/g, "").slice(-4);
        paymentNotes += ` | Tarjeta Débito (**** ${last4}) 1 pago`;
      } else if (paymentMethod === "TRANSFERENCIA") {
        const cleanDoc = transferDocNumber.replace(/\D/g, "");
        paymentNotes += ` | Titular cuenta origen: ${transferDocType} ${cleanDoc}`;
        if (receiptFileName) {
          paymentNotes += ` | Comprobante adjunto: ${receiptFileName}`;
        }
      }

      if (isDomicilio && notes.trim()) {
        paymentNotes += ` | Indicaciones de entrega: ${notes.trim()}`;
      }

      // Call transactional Server Action with RF-19 server-side shipping recalculation & atomic stock reservation
      const res = await createGuestOrder({
        customerName: fullName,
        customerDni: cleanDni,
        customerEmail: email.trim().toLowerCase(),
        customerPhone: internationalPhone || fullFormattedPhone || "5493704287158",
        shippingMethodId: selectedQuoteMethod.id,
        shippingProvinceId,
        shippingLocalityId,
        expectedShippingCost: selectedQuoteMethod.finalPrice,
        shippingAddress: formattedAddress,
        shippingPostalCode: effectiveCp,
        customerId: loggedInUser?.customerId || null,
        notes: paymentNotes,
        items: cartItemsPayload,
        acceptedTerms: true,
        acceptedPrivacy: true,
      });

      if (!res.success || !res.data) {
        if (
          res.code === "SHIPPING_PRICE_CHANGED" ||
          res.code === "SHIPPING_METHOD_UNAVAILABLE"
        ) {
          setShippingPriceChangedAlert({
            message:
              res.error ||
              "El costo de envío cambió. Revisá el nuevo importe antes de confirmar.",
            recalculatedShippingCost: res.recalculatedShippingCost,
          });
          setSubmissionError(
            res.error ||
              "El costo de envío cambió. Revisá el nuevo importe antes de confirmar."
          );
        } else {
          setSubmissionError(
            res.error || "No se pudo procesar tu orden. Por favor verificá los datos."
          );
        }
        setIsSubmitting(false);
        return;
      }

      const orderData = res.data;
      setShippingPriceChangedAlert(null);

      // Clear cart from Zustand store
      useCartStore.getState().clearCart();

      // Redirigir directamente a la pantalla de confirmación/resultado
      router.push(`/checkout/resultado?orderCode=${encodeURIComponent(orderData.orderCode || orderData.saleId)}&status=review`);
    } catch (err) {
      console.error("Error al finalizar orden:", err);
      setSubmissionError("Error de conexión al procesar la compra. Por favor reintentá en unos instantes.");
      setIsSubmitting(false);
    }
  };

  // If store is hydrating
  if (!cart.isReady) {
    return (
      <div className="min-h-screen bg-[#f4f6f8] flex flex-col font-sans">
        <CheckoutHeader />
        <div className="flex-1 flex items-center justify-center py-20">
          <Loader2 className="w-8 h-8 text-[#00A811] animate-spin" />
        </div>
      </div>
    );
  }

  // If cart is empty
  if (cart.items.length === 0) {
    return (
      <div className="min-h-screen bg-[#f4f6f8] flex flex-col font-sans">
        <CheckoutHeader />
        <div className="flex-1 max-w-xl mx-auto px-4 py-20 flex flex-col items-center justify-center text-center">
          <div className="w-20 h-20 rounded-full bg-white shadow-xs flex items-center justify-center mb-5 border border-slate-200">
            <ShoppingBag className="w-10 h-10 text-slate-300" />
          </div>
          <h1 className="text-2xl font-black text-slate-900 tracking-tight">
            Tu carrito está vacío
          </h1>
          <p className="text-sm text-slate-500 mt-2 max-w-sm">
            Para continuar con el proceso de compra, agregá algún producto desde nuestro catálogo oficial.
          </p>
          <Link
            href="/catalogo"
            className="mt-6 px-6 py-3 rounded-full bg-[#00D615] hover:bg-[#00b812] active:scale-98 text-slate-950 font-black text-xs uppercase tracking-wider transition-all inline-flex items-center gap-2 shadow-lg shadow-[#00D615]/20"
          >
            <span>Ir al Catálogo</span>
            <ArrowRight className="w-4 h-4" />
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#f4f6f8] text-slate-900 flex flex-col font-sans antialiased">
      {/* 1. Header (Logo on Left, Compra Segura on Right, Sub-bar with Volver & Breadcrumbs) */}
      <CheckoutHeader />

      {/* 2. Top Promotional Bar (Matacos Deportes Brand Style: Deep Green + #00D615 + #c2f25b) */}
      <div className="bg-[#06241d] text-white py-3 px-4 border-b border-emerald-950/80 shadow-xs">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-center gap-3 sm:gap-8 text-center text-xs font-sans antialiased uppercase">
          <div className="flex items-center gap-2">
            <Percent className="w-3.5 h-3.5 text-[#00D615] shrink-0" />
            <span className="text-[#00D615] font-black tracking-wider text-xs sm:text-sm">
              3 Y 6 CUOTAS SIN INTERÉS
            </span>
            <span className="text-emerald-100/90 font-medium tracking-wide text-[11px] sm:text-xs hidden md:inline">
              | CON TODAS LAS TARJETAS BANCARIAS
            </span>
          </div>

          <span className="text-emerald-800 hidden sm:inline">•</span>

          <div className="flex items-center gap-1.5">
            <MapPin className="w-3.5 h-3.5 text-[#00D615] shrink-0" />
            <span className="text-slate-100 font-bold tracking-wide text-xs">
              RETIRO GRATIS EN SAAVEDRA 241
            </span>
            <span className="text-[#c2f25b] font-black tracking-wider text-xs">
              (FORMOSA CAPITAL)
            </span>
          </div>

          <span className="text-emerald-800 hidden lg:inline">•</span>

          <div className="hidden lg:flex items-center gap-1.5">
            <Truck className="w-3.5 h-3.5 text-[#00D615] shrink-0" />
            <span className="text-slate-100 font-bold tracking-wide text-xs">
              ENVÍOS A TODO EL PAÍS
            </span>
          </div>
        </div>
      </div>

      {/* 3. Main Stepper Checkout Container */}
      <main className="flex-1 max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-8 sm:py-10">
        {/* Global Error Banner */}
        {submissionError && (
          <div className="mb-6 p-4 rounded-xl bg-red-50 border border-red-200 text-red-800 flex items-start gap-3 animate-in fade-in duration-200">
            <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
            <div className="flex-1 text-xs sm:text-sm font-semibold">{submissionError}</div>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          {/* Left Column: Progressive Stepper (7 Cols) */}
          <div className="lg:col-span-7 space-y-4">
            {/* ========================================================== */}
            {/* STEP 1: IDENTIFICACIÓN (ASICS STYLE) */}
            {/* ========================================================== */}
            <div
              id="step-1"
              className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden transition-all scroll-mt-28 sm:scroll-mt-32"
            >
              {/* Step 1 Header */}
              <div className="p-5 sm:p-6 flex items-center justify-between border-b border-slate-100">
                <div className="flex items-center gap-3">
                  <div
                    className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-black shrink-0 ${
                      step1Completed
                        ? "bg-[#00A811] text-white"
                        : "bg-[#06241d] text-[#00D615] ring-2 ring-[#00D615]/30"
                    }`}
                  >
                    {step1Completed ? <Check className="w-4 h-4 stroke-[3]" /> : "1"}
                  </div>
                  <div>
                    <h2 className="text-base sm:text-lg font-bold text-slate-900 tracking-tight">
                      Identificación
                    </h2>
                  </div>
                </div>

                {step1Completed && (
                  <button
                    type="button"
                    onClick={() => {
                      setActiveStep(1);
                      scrollToStep(1);
                    }}
                    className="text-xs font-bold text-[#00A811] hover:underline cursor-pointer"
                  >
                    Modificar
                  </button>
                )}

                {activeStep === 1 && (
                  <span className="text-[11px] text-slate-400 font-medium">
                    * campos requeridos
                  </span>
                )}
              </div>

              {/* Step 1 Expanded Body */}
              {activeStep === 1 ? (
                <form noValidate onSubmit={handleContinueStep1} className="p-5 sm:p-6 space-y-4">
                  <p className="text-xs text-slate-500">
                    Solicitamos únicamente la información esencial para finalizar la compra.
                  </p>

                  {loggedInUser && (
                    <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-950 text-xs font-semibold flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 text-[#00A811] shrink-0" />
                        <span>Sesión activa: <strong>{loggedInUser.name}</strong> ({loggedInUser.email})</span>
                      </div>
                      <span className="text-[10px] text-emerald-800 bg-emerald-100/90 px-2 py-0.5 rounded-full font-bold uppercase tracking-wider">
                        Autocompletado
                      </span>
                    </div>
                  )}

                  {step1Error && (
                    <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{step1Error}</span>
                    </div>
                  )}

                  {/* Email Input */}
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Email *
                    </label>
                    <div className="relative">
                      <input
                        type="email"
                        value={email}
                        onChange={(e) => {
                          setEmail(e.target.value);
                          if (errorsStep1.email) setErrorsStep1((prev) => ({ ...prev, email: undefined }));
                        }}
                        placeholder="tu-correo@ejemplo.com"
                        className={`w-full px-3.5 py-2.5 rounded-lg border text-xs font-medium text-slate-900 bg-white transition-colors focus:outline-none ${
                          errorsStep1.email
                            ? "border-red-500 focus:ring-2 focus:ring-red-400 focus:border-red-500"
                            : "border-slate-300 focus:ring-2 focus:ring-[#00D615] focus:border-[#00D615]"
                        }`}
                      />
                      {isEmailValid && !errorsStep1.email && (
                        <div className="absolute right-3 top-2.5 text-[#00A811]">
                          <Check className="w-4 h-4" />
                        </div>
                      )}
                    </div>
                    {errorsStep1.email && (
                      <p className="text-red-500 text-xs mt-1 font-medium animate-in fade-in duration-150">
                        {errorsStep1.email}
                      </p>
                    )}
                  </div>

                  {/* Confirm Email Checkbox */}
                  <div>
                    <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer pt-0.5">
                      <input
                        type="checkbox"
                        checked={emailConfirmed}
                        onChange={(e) => {
                          setEmailConfirmed(e.target.checked);
                          if (errorsStep1.emailConfirmed) {
                            setErrorsStep1((prev) => ({ ...prev, emailConfirmed: undefined }));
                          }
                        }}
                        className={`rounded text-[#00A811] focus:ring-[#00D615] ${
                          errorsStep1.emailConfirmed ? "border-red-500" : ""
                        }`}
                      />
                      <span className={errorsStep1.emailConfirmed ? "text-red-500 font-medium" : ""}>
                        Confirmo que el mail ingresado es correcto *
                      </span>
                    </label>
                    {errorsStep1.emailConfirmed && (
                      <p className="text-red-500 text-xs mt-1 font-medium animate-in fade-in duration-150">
                        {errorsStep1.emailConfirmed}
                      </p>
                    )}
                  </div>

                  {/* Name and Last Name */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        Nombre *
                      </label>
                      <div className="relative">
                        <input
                          type="text"
                          value={firstName}
                          onChange={(e) => {
                            setFirstName(e.target.value);
                            if (errorsStep1.firstName) setErrorsStep1((prev) => ({ ...prev, firstName: undefined }));
                          }}
                          placeholder="Ej: Juan"
                          className={`w-full px-3.5 py-2.5 rounded-lg border text-xs font-medium text-slate-900 bg-white transition-colors focus:outline-none ${
                            errorsStep1.firstName
                              ? "border-red-500 focus:ring-2 focus:ring-red-400 focus:border-red-500"
                              : "border-slate-300 focus:ring-2 focus:ring-[#00D615] focus:border-[#00D615]"
                          }`}
                        />
                        {isFirstNameValid && !errorsStep1.firstName && (
                          <div className="absolute right-3 top-2.5 text-[#00A811]">
                            <Check className="w-4 h-4" />
                          </div>
                        )}
                      </div>
                      {errorsStep1.firstName && (
                        <p className="text-red-500 text-xs mt-1 font-medium animate-in fade-in duration-150">
                          {errorsStep1.firstName}
                        </p>
                      )}
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        Apellidos *
                      </label>
                      <div className="relative">
                        <input
                          type="text"
                          value={lastName}
                          onChange={(e) => {
                            setLastName(e.target.value);
                            if (errorsStep1.lastName) setErrorsStep1((prev) => ({ ...prev, lastName: undefined }));
                          }}
                          placeholder="Ej: Pérez"
                          className={`w-full px-3.5 py-2.5 rounded-lg border text-xs font-medium text-slate-900 bg-white transition-colors focus:outline-none ${
                            errorsStep1.lastName
                              ? "border-red-500 focus:ring-2 focus:ring-red-400 focus:border-red-500"
                              : "border-slate-300 focus:ring-2 focus:ring-[#00D615] focus:border-[#00D615]"
                          }`}
                        />
                        {isLastNameValid && !errorsStep1.lastName && (
                          <div className="absolute right-3 top-2.5 text-[#00A811]">
                            <Check className="w-4 h-4" />
                          </div>
                        )}
                      </div>
                      {errorsStep1.lastName && (
                        <p className="text-red-500 text-xs mt-1 font-medium animate-in fade-in duration-150">
                          {errorsStep1.lastName}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* DNI and Phone */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        DNI (sin puntos ni espacios) *
                      </label>
                      <div className="relative">
                        <input
                          type="text"
                          value={dni}
                          onChange={(e) => {
                            setDni(e.target.value);
                            if (errorsStep1.dni) setErrorsStep1((prev) => ({ ...prev, dni: undefined }));
                          }}
                          placeholder="Ej: 35123456"
                          className={`w-full px-3.5 py-2.5 rounded-lg border text-xs font-medium text-slate-900 bg-white transition-colors focus:outline-none ${
                            errorsStep1.dni
                              ? "border-red-500 focus:ring-2 focus:ring-red-400 focus:border-red-500"
                              : "border-slate-300 focus:ring-2 focus:ring-[#00D615] focus:border-[#00D615]"
                          }`}
                        />
                        {isDniValid && !errorsStep1.dni && (
                          <div className="absolute right-3 top-2.5 text-[#00A811]">
                            <Check className="w-4 h-4" />
                          </div>
                        )}
                      </div>
                      {errorsStep1.dni ? (
                        <p className="text-red-500 text-xs mt-1 font-medium animate-in fade-in duration-150">
                          {errorsStep1.dni}
                        </p>
                      ) : (
                        <p className="text-[11px] text-slate-400 mt-1">
                          Revisá haber cargado al menos 7 dígitos
                        </p>
                      )}
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1.5">
                        Teléfono *
                      </label>

                      {/* Fila 1: Checkbox Celular + Código de Área (0 [ 370 ]) */}
                      <div className="flex items-center gap-2.5">
                        <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={isCellPhone}
                            onChange={(e) => setIsCellPhone(e.target.checked)}
                            className="w-4 h-4 rounded text-[#00A811] focus:ring-[#00D615] cursor-pointer"
                          />
                          <span>Celular</span>
                        </label>

                        <span className="text-xs font-bold text-slate-500 select-none ml-1">
                          0
                        </span>

                        <div className="relative w-24">
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={4}
                            value={phoneAreaCode}
                            onChange={(e) => {
                              const val = e.target.value.replace(/\D/g, "").slice(0, 4);
                              setPhoneAreaCode(val);
                              if (errorsStep1.phone) {
                                setErrorsStep1((prev) => ({ ...prev, phone: undefined }));
                              }
                            }}
                            placeholder="370"
                            className={`w-full px-3 py-1.5 rounded-lg border text-xs font-bold text-slate-900 bg-white transition-colors focus:outline-none ${
                              errorsStep1.phone && !isAreaCodeValid
                                ? "border-red-500 focus:ring-2 focus:ring-red-400"
                                : "border-slate-300 focus:ring-2 focus:ring-[#00D615]"
                            }`}
                          />
                          {isAreaCodeValid && (
                            <div className="absolute right-2 top-2 text-[#00A811]">
                              <Check className="w-3.5 h-3.5 stroke-[3]" />
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Fila 2: Prefijo 15 (si es celular) + Casilla de Número Local */}
                      <div className="flex items-center gap-2 mt-2">
                        {isCellPhone && (
                          <span className="text-xs font-bold text-slate-600 select-none pl-1">
                            15
                          </span>
                        )}

                        <div className="relative flex-1">
                          <input
                            type="tel"
                            inputMode="numeric"
                            maxLength={8}
                            value={phoneLocalNumber}
                            onChange={(e) => {
                              const val = e.target.value.replace(/\D/g, "").slice(0, 8);
                              setPhoneLocalNumber(val);
                              if (errorsStep1.phone) {
                                setErrorsStep1((prev) => ({ ...prev, phone: undefined }));
                              }
                            }}
                            placeholder="4231094"
                            className={`w-full px-3 py-2 rounded-lg border text-xs font-semibold text-slate-900 bg-white transition-colors focus:outline-none ${
                              errorsStep1.phone && !isLocalNumberValid
                                ? "border-red-500 focus:ring-2 focus:ring-red-400"
                                : "border-slate-300 focus:ring-2 focus:ring-[#00D615]"
                            }`}
                          />
                          {isLocalNumberValid && (
                            <div className="absolute right-3 top-2.5 text-[#00A811]">
                              <Check className="w-4 h-4 stroke-[3]" />
                            </div>
                          )}
                        </div>
                      </div>

                      {errorsStep1.phone && (
                        <p className="text-red-500 text-xs mt-1.5 font-medium animate-in fade-in duration-150">
                          {errorsStep1.phone}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Newsletter & Legal Disclaimer */}
                  <div className="pt-2 space-y-2 border-t border-slate-100">
                    <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={subscribeNewsletter}
                        onChange={(e) => setSubscribeNewsletter(e.target.checked)}
                        className="rounded text-[#00A811] focus:ring-[#00D615]"
                      />
                      <span>Enterate de todas nuestras ofertas y novedades por e-mail.</span>
                    </label>

                    <p className="text-[11px] text-slate-400">
                      Al enviar los datos, acepto los Términos y Condiciones de Matacos Deportes.
                    </p>
                  </div>

                  {/* Continuar Button (Matacos Green Style) */}
                  <div className="pt-3">
                    <button
                      type="submit"
                      className="w-full sm:w-64 py-3.5 px-6 rounded-full bg-[#00D615] hover:bg-[#00b812] active:scale-98 text-slate-950 font-black text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-[#00D615]/20 transition-all cursor-pointer"
                    >
                      <span>Continuar</span>
                      <ChevronRight className="w-4 h-4 stroke-[3]" />
                    </button>
                  </div>
                </form>
              ) : step1Completed ? (
                /* Step 1 Collapsed Summary */
                <div className="p-4 sm:p-5 text-xs text-slate-600 bg-emerald-50/20 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-slate-900">
                      {firstName} {lastName}
                    </span>{" "}
                    (DNI: {cleanDni}) • <span className="text-slate-700">{email}</span> •{" "}
                    <span className="font-mono text-slate-800">{isCellPhone ? "Cel: " : "Tel: "}{fullFormattedPhone}</span>
                  </div>
                </div>
              ) : null}
            </div>

            {/* ========================================================== */}
            {/* STEP 2: MÉTODO DE ENTREGA (ASICS & CORREO ARGENTINO STYLE) */}
            {/* ========================================================== */}
            <div
              id="step-2"
              className={`bg-white rounded-2xl border transition-all scroll-mt-28 sm:scroll-mt-32 ${
                !step1Completed
                  ? "border-slate-200/60 opacity-80"
                  : "border-slate-200 shadow-2xs"
              }`}
            >
              {/* Step 2 Header */}
              <div className="p-5 sm:p-6 flex items-center justify-between border-b border-slate-100">
                <div className="flex items-center gap-3">
                  <div
                    className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-black shrink-0 ${
                      step2Completed
                        ? "bg-[#00A811] text-white"
                        : activeStep === 2
                        ? "bg-[#06241d] text-[#00D615] ring-2 ring-[#00D615]/30"
                        : "border border-slate-300 text-slate-400 bg-white"
                    }`}
                  >
                    {step2Completed ? <Check className="w-4 h-4 stroke-[3]" /> : "2"}
                  </div>
                  <div>
                    <h2
                      className={`text-base sm:text-lg font-bold tracking-tight ${
                        !step1Completed ? "text-slate-400" : "text-slate-900"
                      }`}
                    >
                      Método de entrega
                    </h2>
                  </div>
                </div>

                {step2Completed && (
                  <button
                    type="button"
                    onClick={() => {
                      setActiveStep(2);
                      scrollToStep(2);
                    }}
                    className="text-xs font-bold text-[#00A811] hover:underline cursor-pointer"
                  >
                    Modificar
                  </button>
                )}
              </div>

              {/* Step 2 Expanded Body (Only if step1Completed and activeStep === 2) */}
              {step1Completed && activeStep === 2 ? (
                <form noValidate onSubmit={handleContinueStep2} className="p-5 sm:p-6 space-y-5">
                  {step2Error && (
                    <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{step2Error}</span>
                    </div>
                  )}

                  <ShippingMethodSelector
                    cartItems={cart.items.map((i) => ({
                      variantId: i.variantId,
                      quantity: i.quantity,
                    }))}
                    provinceId={shippingProvinceId}
                    localityId={shippingLocalityId}
                    onDestinationChange={(dest) => {
                      setShippingProvinceId(dest.provinceId);
                      setShippingProvinceName(dest.provinceName);
                      setShippingLocalityId(dest.localityId);
                      setShippingLocalityName(dest.localityName);
                      setErrorsStep2((prev) => ({
                        ...prev,
                        provinceId: undefined,
                        localityId: undefined,
                        shippingMethodId: undefined,
                      }));
                    }}
                    selectedMethodId={selectedQuoteMethod?.id ?? null}
                    onSelectMethod={(method, quote) => {
                      setSelectedQuoteMethod(method);
                      setLatestQuoteData(quote);
                      setErrorsStep2((prev) => ({
                        ...prev,
                        shippingMethodId: undefined,
                      }));
                    }}
                    address={{
                      street,
                      streetNumber,
                      floorApt,
                      postalCode,
                      recipientName,
                      notes,
                    }}
                    onAddressChange={(patch: Partial<CheckoutAddressFields>) => {
                      if (patch.street !== undefined) {
                        setStreet(patch.street);
                        setErrorsStep2((prev) => ({ ...prev, street: undefined }));
                      }
                      if (patch.streetNumber !== undefined) {
                        setStreetNumber(patch.streetNumber);
                        setErrorsStep2((prev) => ({ ...prev, streetNumber: undefined }));
                      }
                      if (patch.floorApt !== undefined) setFloorApt(patch.floorApt);
                      if (patch.postalCode !== undefined) {
                        setPostalCode(patch.postalCode);
                        setErrorsStep2((prev) => ({ ...prev, postalCode: undefined }));
                      }
                      if (patch.recipientName !== undefined) {
                        setRecipientName(patch.recipientName);
                        setErrorsStep2((prev) => ({ ...prev, recipientName: undefined }));
                      }
                      if (patch.notes !== undefined) setNotes(patch.notes);
                    }}
                    errors={errorsStep2}
                    priceChangedAlert={shippingPriceChangedAlert}
                    onClearPriceChangedAlert={() => setShippingPriceChangedAlert(null)}
                    requoteSignal={requoteSignal}
                  />

                  {/* Continuar al Pago Button */}
                  <div className="pt-3">
                    <button
                      type="submit"
                      disabled={!selectedQuoteMethod}
                      className="w-full sm:w-64 py-3.5 px-6 rounded-full bg-[#00D615] hover:bg-[#00b812] disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed active:scale-98 text-slate-950 font-black text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-[#00D615]/20 transition-all cursor-pointer"
                    >
                      <span>Continuar al Pago</span>
                      <ChevronRight className="w-4 h-4 stroke-[3]" />
                    </button>
                  </div>
                </form>
              ) : step2Completed && selectedQuoteMethod ? (
                /* Step 2 Collapsed Summary */
                <div className="p-4 sm:p-5 text-xs text-slate-600 bg-emerald-50/20 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-slate-900">
                      {selectedQuoteMethod.name}
                    </span>{" "}
                    (
                    {selectedQuoteMethod.isFree
                      ? "Gratis"
                      : formatCurrency(selectedQuoteMethod.finalPrice)}
                    )
                    {selectedQuoteMethod.requiresAddress && street ? (
                      <span className="block sm:inline text-slate-500">
                        {" "}
                        • {street} {streetNumber}
                        {floorApt ? ` (${floorApt})` : ""}, {shippingLocalityName},{" "}
                        {shippingProvinceName} (CP {postalCode.trim().toUpperCase()})
                      </span>
                    ) : (
                      <span className="block sm:inline text-slate-500">
                        {" "}
                        • {latestQuoteData?.storePickupInfo.storeAddress || "Saavedra 241"},{" "}
                        {latestQuoteData?.storePickupInfo.storeCity || "Formosa Capital"}
                      </span>
                    )}
                  </div>
                </div>
              ) : null}
            </div>

            {/* ========================================================== */}
            {/* STEP 3: PAGO (ASICS STYLE: CRÉDITO, DÉBITO, MP, TRANSF) */}
            {/* ========================================================== */}
            <div
              id="step-3"
              className={`bg-white rounded-2xl border transition-all scroll-mt-28 sm:scroll-mt-32 ${
                !step2Completed
                  ? "border-slate-200/60 opacity-80"
                  : "border-slate-200 shadow-2xs"
              }`}
            >
              {/* Step 3 Header */}
              <div className="p-5 sm:p-6 flex items-center justify-between border-b border-slate-100">
                <div className="flex items-center gap-3">
                  <div
                    className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-black shrink-0 ${
                      activeStep === 3
                        ? "bg-[#06241d] text-[#00D615] ring-2 ring-[#00D615]/30"
                        : "border border-slate-300 text-slate-400 bg-white"
                    }`}
                  >
                    3
                  </div>
                  <div>
                    <h2
                      className={`text-base sm:text-lg font-bold tracking-tight ${
                        !step2Completed ? "text-slate-400" : "text-slate-900"
                      }`}
                    >
                      Pago
                    </h2>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 text-xs text-slate-500">
                  <Lock className="w-3.5 h-3.5 text-[#00A811]" />
                  <span>Transacción Encriptada</span>
                </div>
              </div>

              {/* Step 3 Expanded Body */}
              {step2Completed && activeStep === 3 && (
                <form noValidate onSubmit={handleFinalSubmit} className="p-5 sm:p-6 space-y-5 animate-in fade-in duration-200">
                  {/* Payment Methods Tabs (4 Grid Buttons - Asics Style) */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    {/* 1. Tarjeta de Crédito */}
                    <button
                      type="button"
                      onClick={() => {
                        setPaymentMethod("CREDITO");
                        setErrorsStep3({});
                      }}
                      className={`p-3 rounded-xl border flex flex-col items-center justify-center text-center transition-all cursor-pointer ${
                        paymentMethod === "CREDITO"
                          ? "border-[#00D615] bg-emerald-50/50 ring-2 ring-[#00D615] text-slate-950 font-bold"
                          : "border-slate-200 hover:border-slate-300 bg-white text-slate-600"
                      }`}
                    >
                      <CreditCard className={`w-5 h-5 mb-1.5 ${paymentMethod === "CREDITO" ? "text-[#00A811]" : "text-slate-500"}`} />
                      <span className="text-xs">Tarjeta de crédito</span>
                      <span className="text-[10px] text-emerald-700 font-extrabold mt-0.5">3 y 6 cuotas</span>
                    </button>

                    {/* 2. Tarjeta de Débito */}
                    <button
                      type="button"
                      onClick={() => {
                        setPaymentMethod("DEBITO");
                        setErrorsStep3({});
                      }}
                      className={`p-3 rounded-xl border flex flex-col items-center justify-center text-center transition-all cursor-pointer ${
                        paymentMethod === "DEBITO"
                          ? "border-[#00D615] bg-emerald-50/50 ring-2 ring-[#00D615] text-slate-950 font-bold"
                          : "border-slate-200 hover:border-slate-300 bg-white text-slate-600"
                      }`}
                    >
                      <CreditCard className={`w-5 h-5 mb-1.5 ${paymentMethod === "DEBITO" ? "text-[#00A811]" : "text-slate-500"}`} />
                      <span className="text-xs">Tarjeta de débito</span>
                      <span className="text-[10px] text-slate-400 font-medium mt-0.5">1 pago directo</span>
                    </button>

                    {/* 3. Mercado Pago */}
                    <button
                      type="button"
                      onClick={() => {
                        setPaymentMethod("MERCADO_PAGO");
                        setErrorsStep3({});
                      }}
                      className={`p-3 rounded-xl border flex flex-col items-center justify-center text-center transition-all cursor-pointer ${
                        paymentMethod === "MERCADO_PAGO"
                          ? "border-[#009EE3] bg-sky-50/50 ring-2 ring-[#009EE3] text-slate-950 font-bold"
                          : "border-slate-200 hover:border-slate-300 bg-white text-slate-600"
                      }`}
                    >
                      <div className="h-6 w-full mb-1 flex items-center justify-center">
                        <img
                          src="/images/mercadopago-logo.png"
                          alt="Mercado Pago"
                          className="h-5 w-auto object-contain"
                        />
                      </div>
                      <span className="text-xs">Mercado Pago</span>
                      <span className="text-[10px] text-sky-700 font-semibold mt-0.5">Tarjetas o saldo</span>
                    </button>

                    {/* 4. Transferencia Bancaria */}
                    <button
                      type="button"
                      onClick={() => {
                        setPaymentMethod("TRANSFERENCIA");
                        setErrorsStep3({});
                      }}
                      className={`p-3 rounded-xl border flex flex-col items-center justify-center text-center transition-all cursor-pointer ${
                        paymentMethod === "TRANSFERENCIA"
                          ? "border-[#00D615] bg-emerald-50/50 ring-2 ring-[#00D615] text-slate-950 font-bold"
                          : "border-slate-200 hover:border-slate-300 bg-white text-slate-600"
                      }`}
                    >
                      <Building2 className={`w-5 h-5 mb-1.5 ${paymentMethod === "TRANSFERENCIA" ? "text-[#00A811]" : "text-slate-500"}`} />
                      <span className="text-xs">Transferencia</span>
                      <span className="text-[10px] text-emerald-800 font-semibold mt-0.5">CBU / Alias</span>
                    </button>
                  </div>

                  {/* ================================================== */}
                  {/* OPTION A: TARJETA DE CRÉDITO */}
                  {/* ================================================== */}
                  {paymentMethod === "CREDITO" && (
                    <div className="p-4 sm:p-5 rounded-xl border border-slate-200 bg-slate-50/60 space-y-4 animate-in fade-in duration-200">
                      <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                        <span className="text-xs font-bold text-slate-800">
                          Datos de la Tarjeta de Crédito
                        </span>
                        {detectCardBrand(creditCardNumber) && (
                          <span className="px-2 py-0.5 rounded bg-slate-900 text-white text-[10px] font-black">
                            {detectCardBrand(creditCardNumber)}
                          </span>
                        )}
                      </div>

                      {/* Card Number */}
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          Número de tarjeta *
                        </label>
                        <input
                          type="text"
                          value={creditCardNumber}
                          onChange={(e) => {
                            setCreditCardNumber(formatCardInput(e.target.value));
                            if (errorsStep3.cardNumber) {
                              setErrorsStep3((prev) => ({ ...prev, cardNumber: undefined }));
                            }
                          }}
                          placeholder="0000 0000 0000 0000"
                          className={`w-full px-3 py-2 rounded-lg border text-xs font-mono tracking-widest text-slate-900 bg-white transition-colors focus:outline-none ${
                            errorsStep3.cardNumber
                              ? "border-red-500 focus:ring-2 focus:ring-red-400 focus:border-red-500"
                              : "border-slate-300 focus:ring-2 focus:ring-[#00D615]"
                          }`}
                        />
                        {errorsStep3.cardNumber && (
                          <p className="text-red-500 text-xs mt-1 font-medium animate-in fade-in duration-150">
                            {errorsStep3.cardNumber}
                          </p>
                        )}
                      </div>

                      {/* Cuotas Disponibles Selector (Requested explicitly by user) */}
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          Cuotas disponibles *
                        </label>
                        <select
                          value={creditInstallments}
                          onChange={(e) => setCreditInstallments(Number(e.target.value) as 1 | 3 | 6)}
                          className="w-full px-3 py-2.5 rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-[#00D615] text-xs font-bold text-slate-900 bg-white cursor-pointer"
                        >
                          <option value={1}>
                            1 cuota de {formatCurrency(cuota1Monto)} — Total: {formatCurrency(totalAmount)}
                          </option>
                          <option value={3}>
                            3 cuotas fijas de {formatCurrency(cuota3Monto)} — Total: {formatCurrency(totalAmount)}
                          </option>
                          <option value={6}>
                            6 cuotas fijas de {formatCurrency(cuota6Monto)} — Total: {formatCurrency(totalAmount)}
                          </option>
                        </select>
                      </div>

                      {/* Cardholder Name */}
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          Nombre y Apellido como figura en la tarjeta *
                        </label>
                        <input
                          type="text"
                          value={creditCardHolder}
                          onChange={(e) => {
                            setCreditCardHolder(e.target.value.toUpperCase());
                            if (errorsStep3.cardHolder) {
                              setErrorsStep3((prev) => ({ ...prev, cardHolder: undefined }));
                            }
                          }}
                          placeholder="JUAN PEREZ"
                          className={`w-full px-3 py-2 rounded-lg border text-xs uppercase font-medium text-slate-900 bg-white transition-colors focus:outline-none ${
                            errorsStep3.cardHolder
                              ? "border-red-500 focus:ring-2 focus:ring-red-400 focus:border-red-500"
                              : "border-slate-300 focus:ring-2 focus:ring-[#00D615]"
                          }`}
                        />
                        {errorsStep3.cardHolder && (
                          <p className="text-red-500 text-xs mt-1 font-medium animate-in fade-in duration-150">
                            {errorsStep3.cardHolder}
                          </p>
                        )}
                      </div>

                      {/* Expiration & CVV */}
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-bold text-slate-700 mb-1">
                            Fecha de Vencimiento *
                          </label>
                          <div className="flex items-center gap-1.5">
                            <select
                              value={creditCardExpMonth}
                              onChange={(e) => {
                                setCreditCardExpMonth(e.target.value);
                                if (errorsStep3.cardExp) {
                                  setErrorsStep3((prev) => ({ ...prev, cardExp: undefined }));
                                }
                              }}
                              className={`w-1/2 px-2 py-2 rounded-lg border text-xs font-bold text-slate-900 bg-white transition-colors focus:outline-none ${
                                errorsStep3.cardExp
                                  ? "border-red-500 focus:ring-2 focus:ring-red-400 focus:border-red-500"
                                  : "border-slate-300 focus:ring-2 focus:ring-[#00D615]"
                              }`}
                            >
                              {Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0")).map(
                                (m) => {
                                  const isExpired =
                                    Number(creditCardExpYear) === currentYearShort &&
                                    Number(m) < currentMonth;
                                  return (
                                    <option key={m} value={m} disabled={isExpired}>
                                      {m} {isExpired ? "(Vencido)" : ""}
                                    </option>
                                  );
                                }
                              )}
                            </select>
                            <span className="text-slate-400 font-bold">/</span>
                            <select
                              value={creditCardExpYear}
                              onChange={(e) => {
                                const newYear = e.target.value;
                                setCreditCardExpYear(newYear);
                                if (
                                  Number(newYear) === currentYearShort &&
                                  Number(creditCardExpMonth) < currentMonth
                                ) {
                                  setCreditCardExpMonth(String(currentMonth).padStart(2, "0"));
                                }
                                if (errorsStep3.cardExp) {
                                  setErrorsStep3((prev) => ({ ...prev, cardExp: undefined }));
                                }
                              }}
                              className={`w-1/2 px-2 py-2 rounded-lg border text-xs font-bold text-slate-900 bg-white transition-colors focus:outline-none ${
                                errorsStep3.cardExp
                                  ? "border-red-500 focus:ring-2 focus:ring-red-400 focus:border-red-500"
                                  : "border-slate-300 focus:ring-2 focus:ring-[#00D615]"
                              }`}
                            >
                              {availableYears.map((y) => (
                                <option key={y} value={y}>
                                  {y}
                                </option>
                              ))}
                            </select>
                          </div>
                          {errorsStep3.cardExp && (
                            <p className="text-red-500 text-xs mt-1 font-medium animate-in fade-in duration-150">
                              {errorsStep3.cardExp}
                            </p>
                          )}
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold text-slate-700 mb-1">
                            Código de Seguridad *
                          </label>
                          <input
                            type="password"
                            maxLength={4}
                            value={creditCardCvv}
                            onChange={(e) => {
                              setCreditCardCvv(e.target.value.replace(/\D/g, "").slice(0, 4));
                              if (errorsStep3.cardCvv) {
                                setErrorsStep3((prev) => ({ ...prev, cardCvv: undefined }));
                              }
                            }}
                            placeholder="CVV"
                            className={`w-full px-3 py-2 rounded-lg border text-xs font-mono text-slate-900 bg-white transition-colors focus:outline-none ${
                              errorsStep3.cardCvv
                                ? "border-red-500 focus:ring-2 focus:ring-red-400 focus:border-red-500"
                                : "border-slate-300 focus:ring-2 focus:ring-[#00D615]"
                            }`}
                          />
                          {errorsStep3.cardCvv && (
                            <p className="text-red-500 text-xs mt-1 font-medium animate-in fade-in duration-150">
                              {errorsStep3.cardCvv}
                            </p>
                          )}
                        </div>
                      </div>

                      {/* Same billing address checkbox */}
                      <label className="flex items-center gap-2 text-xs text-slate-600 pt-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={sameBillingAddress}
                          onChange={(e) => setSameBillingAddress(e.target.checked)}
                          className="rounded text-[#00A811] focus:ring-[#00D615]"
                        />
                        <span>La dirección de la factura de la tarjeta es la misma que la de entrega</span>
                      </label>
                    </div>
                  )}

                  {/* ================================================== */}
                  {/* OPTION B: TARJETA DE DÉBITO */}
                  {/* ================================================== */}
                  {paymentMethod === "DEBITO" && (
                    <div className="p-4 sm:p-5 rounded-xl border border-slate-200 bg-slate-50/60 space-y-4 animate-in fade-in duration-200">
                      <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                        <span className="text-xs font-bold text-slate-800">
                          Datos de la Tarjeta de Débito (1 Pago Directo)
                        </span>
                        {detectCardBrand(debitCardNumber) && (
                          <span className="px-2 py-0.5 rounded bg-slate-900 text-white text-[10px] font-black">
                            {detectCardBrand(debitCardNumber)}
                          </span>
                        )}
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          Número de tarjeta de débito *
                        </label>
                        <input
                          type="text"
                          value={debitCardNumber}
                          onChange={(e) => {
                            setDebitCardNumber(formatCardInput(e.target.value));
                            if (errorsStep3.cardNumber) {
                              setErrorsStep3((prev) => ({ ...prev, cardNumber: undefined }));
                            }
                          }}
                          placeholder="0000 0000 0000 0000"
                          className={`w-full px-3 py-2 rounded-lg border text-xs font-mono tracking-widest text-slate-900 bg-white transition-colors focus:outline-none ${
                            errorsStep3.cardNumber
                              ? "border-red-500 focus:ring-2 focus:ring-red-400 focus:border-red-500"
                              : "border-slate-300 focus:ring-2 focus:ring-[#00D615]"
                          }`}
                        />
                        {errorsStep3.cardNumber && (
                          <p className="text-red-500 text-xs mt-1 font-medium animate-in fade-in duration-150">
                            {errorsStep3.cardNumber}
                          </p>
                        )}
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          Titular como figura en la tarjeta *
                        </label>
                        <input
                          type="text"
                          value={debitCardHolder}
                          onChange={(e) => {
                            setDebitCardHolder(e.target.value.toUpperCase());
                            if (errorsStep3.cardHolder) {
                              setErrorsStep3((prev) => ({ ...prev, cardHolder: undefined }));
                            }
                          }}
                          placeholder="JUAN PEREZ"
                          className={`w-full px-3 py-2 rounded-lg border text-xs uppercase font-medium text-slate-900 bg-white transition-colors focus:outline-none ${
                            errorsStep3.cardHolder
                              ? "border-red-500 focus:ring-2 focus:ring-red-400 focus:border-red-500"
                              : "border-slate-300 focus:ring-2 focus:ring-[#00D615]"
                          }`}
                        />
                        {errorsStep3.cardHolder && (
                          <p className="text-red-500 text-xs mt-1 font-medium animate-in fade-in duration-150">
                            {errorsStep3.cardHolder}
                          </p>
                        )}
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-bold text-slate-700 mb-1">
                            Vencimiento *
                          </label>
                          <div className="flex items-center gap-1.5">
                            <select
                              value={debitCardExpMonth}
                              onChange={(e) => {
                                setDebitCardExpMonth(e.target.value);
                                if (errorsStep3.cardExp) {
                                  setErrorsStep3((prev) => ({ ...prev, cardExp: undefined }));
                                }
                              }}
                              className={`w-1/2 px-2 py-2 rounded-lg border text-xs font-bold text-slate-900 bg-white transition-colors focus:outline-none ${
                                errorsStep3.cardExp
                                  ? "border-red-500 focus:ring-2 focus:ring-red-400 focus:border-red-500"
                                  : "border-slate-300 focus:ring-2 focus:ring-[#00D615]"
                              }`}
                            >
                              {Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0")).map(
                                (m) => {
                                  const isExpired =
                                    Number(debitCardExpYear) === currentYearShort &&
                                    Number(m) < currentMonth;
                                  return (
                                    <option key={m} value={m} disabled={isExpired}>
                                      {m} {isExpired ? "(Vencido)" : ""}
                                    </option>
                                  );
                                }
                              )}
                            </select>
                            <span className="text-slate-400 font-bold">/</span>
                            <select
                              value={debitCardExpYear}
                              onChange={(e) => {
                                const newYear = e.target.value;
                                setDebitCardExpYear(newYear);
                                if (
                                  Number(newYear) === currentYearShort &&
                                  Number(debitCardExpMonth) < currentMonth
                                ) {
                                  setDebitCardExpMonth(String(currentMonth).padStart(2, "0"));
                                }
                                if (errorsStep3.cardExp) {
                                  setErrorsStep3((prev) => ({ ...prev, cardExp: undefined }));
                                }
                              }}
                              className={`w-1/2 px-2 py-2 rounded-lg border text-xs font-bold text-slate-900 bg-white transition-colors focus:outline-none ${
                                errorsStep3.cardExp
                                  ? "border-red-500 focus:ring-2 focus:ring-red-400 focus:border-red-500"
                                  : "border-slate-300 focus:ring-2 focus:ring-[#00D615]"
                              }`}
                            >
                              {availableYears.map((y) => (
                                <option key={y} value={y}>
                                  {y}
                                </option>
                              ))}
                            </select>
                          </div>
                          {errorsStep3.cardExp && (
                            <p className="text-red-500 text-xs mt-1 font-medium animate-in fade-in duration-150">
                              {errorsStep3.cardExp}
                            </p>
                          )}
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold text-slate-700 mb-1">
                            Código de Seguridad *
                          </label>
                          <input
                            type="password"
                            maxLength={4}
                            value={debitCardCvv}
                            onChange={(e) => {
                              setDebitCardCvv(e.target.value.replace(/\D/g, "").slice(0, 4));
                              if (errorsStep3.cardCvv) {
                                setErrorsStep3((prev) => ({ ...prev, cardCvv: undefined }));
                              }
                            }}
                            placeholder="CVV"
                            className={`w-full px-3 py-2 rounded-lg border text-xs font-mono text-slate-900 bg-white transition-colors focus:outline-none ${
                              errorsStep3.cardCvv
                                ? "border-red-500 focus:ring-2 focus:ring-red-400 focus:border-red-500"
                                : "border-slate-300 focus:ring-2 focus:ring-[#00D615]"
                            }`}
                          />
                          {errorsStep3.cardCvv && (
                            <p className="text-red-500 text-xs mt-1 font-medium animate-in fade-in duration-150">
                              {errorsStep3.cardCvv}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* ================================================== */}
                  {/* OPTION C: MERCADO PAGO (PROMINENT BOTÓN "Pagar con Mercado Pago") */}
                  {/* ================================================== */}
                  {paymentMethod === "MERCADO_PAGO" && (
                    <div className="p-4 sm:p-5 rounded-2xl border border-sky-200 bg-sky-50/60 space-y-4 animate-in fade-in duration-200 text-xs">
                      <div className="flex items-center gap-2.5 text-sky-950 font-bold">
                        <div className="w-8 h-8 rounded-lg bg-white border border-sky-200 p-1 flex items-center justify-center shrink-0 shadow-2xs">
                          <img
                            src="/images/mercadopago-logo.png"
                            alt="Mercado Pago"
                            className="h-5 w-auto object-contain"
                          />
                        </div>
                        <span className="text-sm font-black">Mercado Pago</span>
                      </div>
                      <p className="text-slate-600 leading-relaxed">
                        Pagá de forma rápida y protegida con dinero en cuenta, tarjetas de crédito o débito, o efectivo en puntos habilitados a través de Mercado Pago.
                      </p>
                      <div className="p-3 rounded-xl bg-white border border-sky-100 flex items-center justify-between font-medium">
                        <span className="text-slate-600">Total a procesar:</span>
                        <strong className="text-base text-slate-950 font-black">{formatCurrency(totalAmount)}</strong>
                      </div>
                    </div>
                  )}

                  {/* ================================================== */}
                  {/* OPTION D: TRANSFERENCIA BANCARIA (TIENDANUBE STYLE - FOTO 4) */}
                  {/* ================================================== */}
                  {paymentMethod === "TRANSFERENCIA" && (
                    <div className="p-4 sm:p-5 rounded-2xl bg-white border border-slate-200 text-xs space-y-4 shadow-xs animate-in fade-in duration-200">
                      {/* Header con badge PAGÁS estilo Tiendanube */}
                      <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                        <div className="flex items-center gap-2 font-bold text-slate-900 text-sm">
                          <Building2 className="w-4 h-4 text-emerald-700" />
                          <span>Transferencia bancaria</span>
                        </div>
                        <span className="px-3 py-1 rounded-full bg-amber-400 text-slate-950 font-black text-xs uppercase tracking-tight shadow-2xs">
                          PAGÁS {formatCurrency(totalAmount)}
                        </span>
                      </div>

                      {/* Título de instrucción */}
                      <p className="text-xs sm:text-[13px] font-bold text-slate-800 leading-snug">
                        Ingresá el número de documento del titular de la cuenta bancaria desde la que vas a transferir.
                      </p>

                      {/* Caja de Ayuda Orientativa (Opción 1) */}
                      <div className="p-3.5 rounded-xl bg-amber-50/90 border border-amber-200/90 flex items-start gap-3 text-amber-950 text-xs">
                        <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                        <p className="font-semibold leading-relaxed">
                          Si transferís desde la cuenta de otra persona o empresa, ingresá su DNI/CUIT o adjuntá el comprobante al finalizar para que podamos identificar tu pago y preparar tu pedido más rápido.
                        </p>
                      </div>

                      {/* Campos Tipo y Número de Documento (Foto 4) */}
                      <div className="space-y-3 pt-1">
                        <div>
                          <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1">
                            Tipo de documento
                          </label>
                          <select
                            value={transferDocType}
                            onChange={(e) => setTransferDocType(e.target.value as "DNI" | "CUIT")}
                            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-[#00D615] text-xs font-bold text-slate-900 bg-white"
                          >
                            <option value="DNI">DNI</option>
                            <option value="CUIT">CUIT</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1">
                            Documento del titular de la cuenta
                          </label>
                          <input
                            type="text"
                            value={transferDocNumber}
                            onChange={(e) => {
                              transferDocTouchedRef.current = true;
                              setTransferDocNumber(e.target.value);
                              if (transferDocError) setTransferDocError(null);
                            }}
                            placeholder={transferDocType === "CUIT" ? "20-33222111-9" : "33.222.111"}
                            className={`w-full px-3.5 py-2.5 rounded-xl border font-mono text-sm font-bold text-slate-900 bg-white focus:outline-none focus:ring-2 ${
                              transferDocError
                                ? "border-rose-400 focus:ring-rose-500"
                                : "border-slate-300 focus:ring-[#00D615]"
                            }`}
                          />
                          {transferDocError && (
                            <p className="text-[11px] font-bold text-rose-600 mt-1 flex items-center gap-1">
                              <AlertCircle className="w-3 h-3 shrink-0" />
                              <span>{transferDocError}</span>
                            </p>
                          )}
                          <p className="text-[11px] text-slate-400 mt-1">
                            Precompletado con tu documento de contacto. Modificalo si transferís desde una cuenta de otra persona.
                          </p>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Aviso de cambio de precio de envío o error al confirmar */}
                  {shippingPriceChangedAlert && (
                    <div
                      role="alert"
                      data-testid="step3-shipping-price-changed-alert"
                      className="p-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs space-y-2.5"
                    >
                      <div className="flex items-start gap-2.5">
                        <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                        <div className="space-y-1">
                          <p className="font-bold">{shippingPriceChangedAlert.message}</p>
                          {shippingPriceChangedAlert.recalculatedShippingCost !== undefined && (
                            <p className="text-[11px] text-amber-900">
                              Nuevo importe del envío:{" "}
                              <strong>
                                {shippingPriceChangedAlert.recalculatedShippingCost === 0
                                  ? "Gratis"
                                  : formatCurrency(
                                      shippingPriceChangedAlert.recalculatedShippingCost
                                    )}
                              </strong>
                            </p>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={handleRequoteFromAlert}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-900 hover:bg-amber-950 text-white text-xs font-bold transition-colors cursor-pointer"
                      >
                        <span>Volver a cotizar</span>
                      </button>
                    </div>
                  )}

                  {/* Action Button: Custom for Mercado Pago or Standard */}
                  <div className="pt-2">
                    {paymentMethod === "MERCADO_PAGO" ? (
                      <button
                        type="submit"
                        disabled={isSubmitting}
                        className="w-full py-4 px-6 rounded-full bg-[#009EE3] hover:bg-[#0089c7] active:scale-98 text-white font-black text-sm uppercase tracking-wider flex items-center justify-center gap-3 shadow-xl shadow-[#009EE3]/30 transition-all cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        {isSubmitting ? (
                          <>
                            <Loader2 className="w-5 h-5 animate-spin text-white" />
                            <span>REDIRIGIENDO A MERCADO PAGO...</span>
                          </>
                        ) : (
                          <>
                            <div className="w-7 h-7 rounded-lg bg-white flex items-center justify-center p-0.5 shrink-0 shadow-2xs">
                              <img
                                src="/images/mercadopago-logo.png"
                                alt="Mercado Pago"
                                className="w-5 h-5 object-contain"
                              />
                            </div>
                            <span>PAGAR CON MERCADO PAGO — {formatCurrency(totalAmount)}</span>
                            <ArrowRight className="w-5 h-5 text-white" />
                          </>
                        )}
                      </button>
                    ) : (
                      <div>
                        <button
                          type="submit"
                          disabled={isSubmitting}
                          className="w-full py-4 px-6 rounded-full bg-[#00D615] hover:bg-[#00b812] active:scale-98 text-slate-950 font-black text-sm uppercase tracking-wider flex items-center justify-center gap-2 shadow-xl shadow-[#00D615]/25 transition-all cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                          {isSubmitting ? (
                            <>
                              <Loader2 className="w-5 h-5 animate-spin text-slate-950" />
                              <span>RESERVANDO STOCK Y GENERANDO PEDIDO...</span>
                            </>
                          ) : (
                            <>
                              <span>
                                {paymentMethod === "TRANSFERENCIA"
                                  ? "REALIZAR PEDIDO"
                                  : `FINALIZAR COMPRA — ${formatCurrency(totalAmount)}`}
                              </span>
                              <ArrowRight className="w-5 h-5" />
                            </>
                          )}
                        </button>
                        <p className="text-center text-[11px] text-slate-500 mt-2 font-medium">
                          Al hacer clic, tu stock queda reservado por 15 min en el inventario de Saavedra 241.
                        </p>
                      </div>
                    )}
                  </div>
                </form>
              )}
            </div>
          </div>

          {/* Right Column: Sticky Order Summary (5 Cols - Asics Style) */}
          <div className="lg:col-span-5">
            <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs p-5 sm:p-6 space-y-4 lg:sticky lg:top-24">
              <h3 className="text-base font-bold text-slate-900 tracking-tight pb-3 border-b border-slate-100">
                Resumen de la compra
              </h3>

              {/* Items List */}
              <div className="space-y-4">
                {cart.items.map((item) => (
                  <div key={item.variantId} className="flex gap-3.5 items-center justify-between">
                    <div className="flex items-center gap-3 min-w-0">
                      {/* Thumbnail with quantity badge like Asics */}
                      <div className="relative w-16 h-16 rounded-xl bg-slate-50 border border-slate-100 p-1 flex items-center justify-center shrink-0">
                        <img
                          src={item.imageUrl || "/placeholder-product.svg"}
                          alt={item.name}
                          className="w-full h-full object-contain"
                        />
                        <span className="absolute -top-1.5 -left-1.5 w-5 h-5 rounded-full bg-slate-100 border border-slate-300 text-[10px] font-bold text-slate-700 flex items-center justify-center">
                          {item.quantity}
                        </span>
                      </div>

                      <div className="min-w-0">
                        <h4 className="text-xs font-bold text-slate-900 truncate">{item.name}</h4>
                        <div className="text-[11px] text-slate-500 mt-0.5 space-y-0.5">
                          {item.color && <p>Color: {item.color}</p>}
                          {item.size && <p>Talle: {item.size}</p>}
                        </div>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <span className="text-xs font-black text-slate-900">
                        {formatCurrency(item.price * item.quantity)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>

              {/* Discount Coupon (Asics Style) */}
              <div className="pt-2 border-t border-slate-100">
                <label className="block text-xs text-slate-600 mb-1.5 font-medium">
                  Cupón de descuento
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={couponInput}
                    onChange={(e) => setCouponInput(e.target.value)}
                    placeholder="Código"
                    className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-1 focus:ring-[#00D615]"
                  />
                  <button
                    type="button"
                    onClick={handleApplyCoupon}
                    className="px-4 py-2 rounded-full bg-slate-900 hover:bg-black text-white font-bold text-xs transition-colors cursor-pointer"
                  >
                    Añadir
                  </button>
                </div>
                {couponNotice && (
                  <p
                    className={`text-[11px] mt-1.5 font-medium ${
                      discountPercent > 0 ? "text-[#00A811]" : "text-amber-700"
                    }`}
                  >
                    {couponNotice}
                  </p>
                )}
              </div>

              {/* Totals Breakdown */}
              <div className="border-t border-slate-100 pt-3 space-y-2 text-xs">
                <div className="flex items-center justify-between text-slate-600">
                  <span>Subtotal</span>
                  <span className="font-semibold text-slate-800">{formatCurrency(rawSubtotal)}</span>
                </div>

                {discountPercent > 0 && (
                  <div className="flex items-center justify-between text-[#00A811] font-semibold">
                    <span>Descuento cupón ({discountPercent}%)</span>
                    <span>- {formatCurrency(discountAmount)}</span>
                  </div>
                )}

                <div className="flex items-center justify-between text-slate-600">
                  <span>
                    Envío{" "}
                    {selectedQuoteMethod
                      ? `(${selectedQuoteMethod.name})`
                      : "(a cotizar)"}
                  </span>
                  <span
                    className={`font-semibold ${
                      selectedQuoteMethod?.isFree
                        ? "text-[#00A811] font-bold"
                        : "text-slate-800"
                    }`}
                  >
                    {!selectedQuoteMethod
                      ? "—"
                      : selectedQuoteMethod.isFree
                        ? "Gratis"
                        : formatCurrency(currentShippingCost)}
                  </span>
                </div>

                <div className="flex items-center justify-between text-base font-black text-slate-950 pt-3 border-t border-slate-200">
                  <span className="text-base font-bold">Total</span>
                  <span className="text-xl sm:text-2xl font-black text-[#00A811]">
                    {formatCurrency(totalAmount)}
                  </span>
                </div>
              </div>

              {/* Checkboxes de Términos y Condiciones y Privacidad (Foto 1) */}
              <div className="pt-4 border-t border-slate-100 space-y-2">
                <LegalConsentCheckboxGroup
                  acceptedTerms={acceptedTerms}
                  acceptedPrivacy={acceptedPrivacy}
                  onTermsChange={(checked) => {
                    setAcceptedTerms(checked);
                    if (checked && acceptedPrivacy) setLegalError(null);
                  }}
                  onPrivacyChange={(checked) => {
                    setAcceptedPrivacy(checked);
                    if (checked && acceptedTerms) setLegalError(null);
                  }}
                />
                {legalError && (
                  <p className="text-xs font-bold text-rose-600 flex items-center gap-1.5 animate-in fade-in">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{legalError}</span>
                  </p>
                )}
              </div>

              {/* Card Informativo de Protección de Stock (Foto 2) */}
              <div className="p-4 rounded-2xl bg-emerald-50/80 border border-emerald-200/90 text-xs text-emerald-950 space-y-1.5 shadow-2xs">
                <div className="flex items-center gap-2 font-bold text-emerald-950 text-xs">
                  <ShieldCheck className="w-4 h-4 text-[#00A811] shrink-0" />
                  <span>¿Cómo protegemos tu stock mientras pagás?</span>
                </div>
                <p className="text-[11px] text-emerald-900/85 leading-relaxed">
                  Al hacer clic en <strong>{paymentMethod === "TRANSFERENCIA" ? "Realizar Pedido" : "Continuar al Pago y Reservar Stock"}</strong>, bloquearemos tus unidades durante <strong>15 minutos</strong> en nuestro inventario para que nadie más pueda comprarlas mientras completás el pago con Tarjeta, Mercado Pago, Transferencia o en Caja.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* ========================================================== */}
        {/* 4. Bottom Section: "Completá tu compra" (Asics Style) */}
        {/* ========================================================== */}
        <section className="mt-14 pt-8 border-t border-slate-200">
          <div className="mb-6">
            <h2 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">
              Completá tu compra
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Accesorios esenciales con ofertas especiales para sumar a tu pedido.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
            {COMPLEMENTARY_ITEMS.map((item) => (
              <ComplementaryAccessoryCard
                key={item.id}
                item={item}
                cartItems={cart.items}
                onAddToCart={(variant, compItem) => {
                  useCartStore.getState().addItem({
                    variantId: variant.id,
                    productId: compItem.id,
                    name: compItem.name,
                    brand: compItem.brand,
                    size: variant.size,
                    color: variant.color,
                    sku: variant.sku,
                    price: compItem.price,
                    originalPrice: compItem.originalPrice,
                    imageUrl: compItem.image,
                    availableStock: variant.stock,
                    quantity: 1,
                  });
                }}
              />
            ))}
          </div>
        </section>
      </main>

      {/* 5. Minimal Checkout Footer */}
      <footer className="mt-auto py-8 bg-white border-t border-slate-200 text-center text-xs text-slate-500">
        <div className="max-w-7xl mx-auto px-4 space-y-2">
          <p className="font-semibold text-slate-700">
            Matacos Deportes • Saavedra 241, Formosa Capital, Argentina
          </p>
          <p className="text-[11px] text-slate-400">
            Transacciones seguras procesadas con encriptación SSL de 256 bits.
          </p>
        </div>
      </footer>
    </div>
  );
}
