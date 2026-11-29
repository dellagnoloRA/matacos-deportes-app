import { Prisma, type ShippingMethodType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  GuestCheckoutSchema,
  type GuestCheckoutInput,
  type ShippingMethod,
} from "@/schemas/ecommerce";
import { WEB_ORDER_RESERVATION_MINUTES } from "@/types/ecommerce";
import { formatCurrency } from "@/lib/utils";
import { companyConfig } from "@/config/company";
import {
  resolveAndValidateCheckoutShippingTx,
  resolveEffectiveVariantPricing,
  type CheckoutShippingErrorCode,
} from "@/server/services/shippingConfigService";

const DEFAULT_LEGACY_SHIPPING_COSTS: Record<ShippingMethod, number> = {
  RETIRO_LOCAL: 0,
  CADETERIA_FORMOSA: 2500,
  CORREO_ARGENTINO: 7500,
  CORREO_ARGENTINO_DOMICILIO: 7500,
  CORREO_ARGENTINO_SUCURSAL: 5500,
};

export interface GuestOrderItemSummary {
  variantId: string;
  productId: string;
  productName: string;
  size: string;
  color: string;
  sku: string;
  quantity: number;
  originalPrice?: number;
  discount?: number;
  unitPrice: number;
  subtotal: number;
}

export interface GuestOrderCreatedResult {
  saleId: string;
  orderCode: string; // Ej: WEB-2026-0001
  status: "PENDIENTE_PAGO";
  channel: "WEB";
  customer: {
    name: string;
    dni: string;
    email: string;
    phone: string;
    isGuest: boolean;
  };
  shipping: {
    method: string;
    methodId?: string | null;
    methodName?: string | null;
    methodType?: ShippingMethodType | null;
    freeApplied?: boolean;
    zoneMatched?: string | null;
    provinceId?: string | null;
    provinceName?: string | null;
    localityId?: string | null;
    localityName?: string | null;
    address: string;
    city: string;
    postalCode: string | null;
    cost: number;
  };
  totals: {
    subtotalProducts: number;
    subtotalGross?: number;
    discount?: number;
    shippingCost: number;
    total: number;
    totalFormatted: string;
  };
  items: GuestOrderItemSummary[];
  reservation: {
    expiresAt: string;
    expirationMinutes: number;
  };
  whatsappContingencyUrl: string;
  createdAt: string;
}

export type CreateGuestOrderErrorCode =
  | CheckoutShippingErrorCode
  | "VALIDATION_ERROR"
  | "STOCK_OR_PRODUCT_ERROR"
  | "INTERNAL_ERROR";

export interface CreateGuestOrderResult {
  success: boolean;
  data?: GuestOrderCreatedResult;
  code?: CreateGuestOrderErrorCode;
  error?: string;
  recalculatedShippingCost?: number;
  freeShippingApplied?: boolean;
}

export interface CreateGuestOrderServiceOptions {
  tx?: Prisma.TransactionClient;
}

class CheckoutOrderDomainError extends Error {
  readonly code: CreateGuestOrderErrorCode;
  readonly recalculatedShippingCost?: number;
  readonly freeShippingApplied?: boolean;

  constructor(
    code: CreateGuestOrderErrorCode,
    message: string,
    extra?: { recalculatedShippingCost?: number; freeShippingApplied?: boolean }
  ) {
    super(message);
    this.name = "CheckoutOrderDomainError";
    this.code = code;
    this.recalculatedShippingCost = extra?.recalculatedShippingCost;
    this.freeShippingApplied = extra?.freeShippingApplied;
  }
}

function getCurrentArgentinaYear(): number {
  const formatted = new Intl.DateTimeFormat("es-AR", {
    year: "numeric",
    timeZone: "America/Argentina/Buenos_Aires",
  }).format(new Date());
  return parseInt(formatted, 10) || new Date().getFullYear();
}

async function generateNextWebOrderCode(
  tx: Prisma.TransactionClient
): Promise<string> {
  const year = getCurrentArgentinaYear();
  const prefix = `WEB-${year}-`;

  const lastWebOrder = await tx.sale.findFirst({
    where: {
      channel: "WEB",
      invoiceNumber: {
        startsWith: prefix,
      },
    },
    orderBy: {
      invoiceNumber: "desc",
    },
    select: {
      invoiceNumber: true,
    },
  });

  let nextSequence = 1;
  if (lastWebOrder?.invoiceNumber) {
    const suffix = lastWebOrder.invoiceNumber.replace(prefix, "");
    const parsed = parseInt(suffix, 10);
    if (!isNaN(parsed) && parsed >= 1) {
      nextSequence = parsed + 1;
    }
  }

  return `${prefix}${String(nextSequence).padStart(4, "0")}`;
}

/**
 * Servicio transaccional de creación de orden web (Guest Checkout + RF-19).
 * Acepta `options.tx` para pruebas deterministas con rollback automático.
 */
export async function createGuestOrderService(
  payload: GuestCheckoutInput,
  options?: CreateGuestOrderServiceOptions
): Promise<CreateGuestOrderResult> {
  try {
    // 1. Validar el payload completo con GuestCheckoutSchema (Zod)
    const parsed = GuestCheckoutSchema.safeParse(payload);
    if (!parsed.success) {
      return {
        success: false,
        code: "VALIDATION_ERROR",
        error:
          parsed.error.errors[0]?.message ||
          "Datos del formulario de checkout inválidos",
      };
    }
    const validated = parsed.data;

    // Consolidar ítems repetidos del mismo variantId
    const consolidatedItemsMap = new Map<string, number>();
    for (const item of validated.items) {
      consolidatedItemsMap.set(
        item.variantId,
        (consolidatedItemsMap.get(item.variantId) || 0) + item.quantity
      );
    }
    const variantIds = Array.from(consolidatedItemsMap.keys());

    const isConfigurableShippingFlow =
      validated.shippingMethodId !== undefined ||
      validated.shippingProvinceId !== undefined ||
      validated.shippingLocalityId !== undefined;

    const executeInTx = async (
      tx: Prisma.TransactionClient
    ): Promise<GuestOrderCreatedResult> => {
      // Bloqueo pesimista a nivel de fila (FOR UPDATE) sobre las variantes solicitadas (Directiva AGENTS.md y Riesgo R-01)
      await tx.$queryRaw`
        SELECT id
        FROM "ProductVariant"
        WHERE id IN (${Prisma.join(variantIds)})
        FOR UPDATE
      `;

      // Leer estado actual exacto de cada variante dentro del bloqueo transaccional
      const variants = await tx.productVariant.findMany({
        where: { id: { in: variantIds } },
        select: {
          id: true,
          size: true,
          color: true,
          sku: true,
          price: true,
          stockStore: true,
          stockWarehouse: true,
          stockReserved: true,
          product: {
            select: {
              id: true,
              name: true,
              price: true,
              active: true,
              discountActive: true,
              discountPercentage: true,
              discountPrice: true,
              discountStartDate: true,
              discountEndDate: true,
            },
          },
        },
      });

      const variantMap = new Map(variants.map((v) => [v.id, v]));

      let subtotalProducts = 0;
      let subtotalGrossTotal = 0;
      let totalOrderDiscount = 0;
      const preparedItems: GuestOrderItemSummary[] = [];
      const now = new Date();

      // Verificar disponibilidad real y congelar precios vigentes en DB (paridad exacta)
      for (const [variantId, quantity] of consolidatedItemsMap.entries()) {
        const variant = variantMap.get(variantId);

        if (!variant) {
          throw new CheckoutOrderDomainError(
            "STOCK_OR_PRODUCT_ERROR",
            `El artículo seleccionado (${variantId}) no existe en el inventario.`
          );
        }

        if (!variant.product.active) {
          throw new CheckoutOrderDomainError(
            "STOCK_OR_PRODUCT_ERROR",
            `El producto "${variant.product.name}" ya no se encuentra disponible para la venta.`
          );
        }

        const availableStock =
          variant.stockStore + variant.stockWarehouse - variant.stockReserved;

        if (availableStock < quantity) {
          throw new CheckoutOrderDomainError(
            "STOCK_OR_PRODUCT_ERROR",
            `Stock insuficiente para "${variant.product.name}" (Talle ${variant.size}, Color ${variant.color}). Disponible: ${Math.max(0, availableStock)} un., Solicitado: ${quantity} un.`
          );
        }

        const pricing = resolveEffectiveVariantPricing(variant, now);
        const itemSubtotal = pricing.finalUnitPrice * quantity;
        subtotalProducts += itemSubtotal;
        subtotalGrossTotal += pricing.listPrice * quantity;
        totalOrderDiscount += pricing.unitDiscount * quantity;

        preparedItems.push({
          variantId: variant.id,
          productId: variant.product.id,
          productName: variant.product.name,
          size: variant.size,
          color: variant.color,
          sku: variant.sku,
          quantity,
          originalPrice: pricing.listPrice,
          discount: pricing.unitDiscount,
          unitPrice: pricing.finalUnitPrice,
          subtotal: itemSubtotal,
        });
      }

      // 2. Resolver envío DENTRO de la misma transacción (RF-19 o legado temporal en 4a)
      let shippingMethodLegacy: string;
      let shippingCost: number;
      let effectiveAddress: string;
      let effectiveCity: string;
      let effectivePostalCode: string | null;
      let shippingBranchCode: string | null = null;
      let shippingBranchName: string | null = null;

      // Campos snapshot RF-19 (S8)
      let shippingMethodId: string | null = null;
      let shippingMethodName: string | null = null;
      let shippingMethodType: ShippingMethodType | null = null;
      let shippingFreeApplied: boolean | null = null;
      let shippingZoneMatched: string | null = null;
      let shippingProvinceId: string | null = null;
      let shippingProvinceName: string | null = null;
      let shippingLocalityId: string | null = null;
      let shippingLocalityName: string | null = null;

      if (isConfigurableShippingFlow) {
        const shippingCheck = await resolveAndValidateCheckoutShippingTx(tx, {
          shippingMethodId: validated.shippingMethodId,
          provinceId: validated.shippingProvinceId,
          localityId: validated.shippingLocalityId,
          shippingAddress: validated.shippingAddress,
          shippingPostalCode: validated.shippingPostalCode,
          expectedShippingCost: validated.expectedShippingCost,
          subtotalAfterDiscounts: subtotalProducts,
        });

        if (!shippingCheck.success) {
          throw new CheckoutOrderDomainError(
            shippingCheck.code,
            shippingCheck.error,
            {
              recalculatedShippingCost: shippingCheck.recalculatedShippingCost,
              freeShippingApplied: shippingCheck.freeShippingApplied,
            }
          );
        }

        const snap = shippingCheck.snapshot;
        shippingMethodLegacy = snap.legacyShippingMethod;
        shippingCost = snap.shippingCost;
        effectiveAddress = snap.effectiveAddress;
        effectiveCity = snap.effectiveCity;
        effectivePostalCode = snap.effectivePostalCode;
        shippingMethodId = snap.shippingMethodId;
        shippingMethodName = snap.shippingMethodName;
        shippingMethodType = snap.shippingMethodType;
        shippingFreeApplied = snap.shippingFreeApplied;
        shippingZoneMatched = snap.shippingZoneMatched;
        shippingProvinceId = snap.shippingProvinceId;
        shippingProvinceName = snap.shippingProvinceName;
        shippingLocalityId = snap.shippingLocalityId;
        shippingLocalityName = snap.shippingLocalityName;
      } else {
        // Camino legado (compatibilidad SOLO durante Tanda 4a; en Tanda 4b se rechaza)
        const legacyMethod: ShippingMethod =
          validated.shippingMethod ?? "RETIRO_LOCAL";
        shippingMethodLegacy = legacyMethod;
        shippingCost =
          validated.shippingCost !== undefined
            ? validated.shippingCost
            : DEFAULT_LEGACY_SHIPPING_COSTS[legacyMethod];

        effectiveAddress = "Retiro en Salón — Saavedra 241, Formosa Capital";
        if (legacyMethod === "CORREO_ARGENTINO_SUCURSAL") {
          effectiveAddress = validated.shippingBranchName
            ? `Sucursal Correo Argentino: ${validated.shippingBranchName} (${validated.shippingBranchCode || ""})`
            : "Sucursal Correo Argentino";
        } else if (legacyMethod !== "RETIRO_LOCAL") {
          effectiveAddress = (validated.shippingAddress || "").trim();
        }
        effectiveCity = validated.shippingCity?.trim() || "Formosa";
        effectivePostalCode = validated.shippingPostalCode?.trim() || "3600";
        shippingBranchCode = validated.shippingBranchCode ?? null;
        shippingBranchName = validated.shippingBranchName ?? null;
      }

      const totalOrder = Math.round((subtotalProducts + shippingCost) * 100) / 100;

      // 3.1. Validar defensivamente el vínculo con la tabla Customer (RF-29)
      let validCustomerId: string | null = null;
      if (validated.customerId) {
        const existingCustomer = await tx.customer.findUnique({
          where: { id: validated.customerId },
          select: { id: true },
        });
        if (existingCustomer) {
          validCustomerId = existingCustomer.id;
        }
      }

      if (!validCustomerId && validated.customerEmail) {
        const customerByEmail = await tx.customer.findUnique({
          where: { email: validated.customerEmail.trim().toLowerCase() },
          select: { id: true },
        });
        if (customerByEmail) {
          validCustomerId = customerByEmail.id;
        }
      }

      // Generar código correlativo (ej: WEB-2026-0001) y crear registro en tabla Sale
      const orderCode = await generateNextWebOrderCode(tx);

      // Sea cual sea el método de pago del cliente al finalizar compra, la orden se registra en PENDIENTE_VERIFICACION
      // para revisión y aprobación por parte del encargado en el Panel Admin (RF-17).
      const initialSaleStatus = "PENDIENTE_VERIFICACION" as const;

      const sale = await tx.sale.create({
        data: {
          invoiceNumber: orderCode,
          ticketCode: orderCode,
          channel: "WEB",
          status: initialSaleStatus,
          reservedUntil: new Date(
            Date.now() + WEB_ORDER_RESERVATION_MINUTES * 60 * 1000
          ),
          customerId: validCustomerId,
          customerName: validated.customerName,
          customerDni: validated.customerDni,
          customerEmail: validated.customerEmail,
          customerPhone: validated.customerPhone,
          shippingMethod: shippingMethodLegacy,
          shippingCost: new Prisma.Decimal(shippingCost),
          shippingAddress: effectiveAddress,
          shippingCity: effectiveCity,
          shippingPostalCode: effectivePostalCode,
          shippingBranchCode,
          shippingBranchName,
          // Snapshot RF-19 S8
          shippingMethodId,
          shippingMethodName,
          shippingMethodType,
          shippingFreeApplied,
          shippingZoneMatched,
          shippingProvinceId,
          shippingProvinceName,
          shippingLocalityId,
          shippingLocalityName,
          subtotalGross: new Prisma.Decimal(subtotalGrossTotal),
          discount: new Prisma.Decimal(totalOrderDiscount),
          total: new Prisma.Decimal(totalOrder),
          notes: validated.notes ?? null,
        },
      });

      // 3.2 y 3.3. Incrementar stockReserved en cada ProductVariant y crear registros en SaleItem
      for (const item of preparedItems) {
        await tx.productVariant.update({
          where: { id: item.variantId },
          data: {
            stockReserved: {
              increment: item.quantity,
            },
          },
        });

        await tx.saleItem.create({
          data: {
            saleId: sale.id,
            variantId: item.variantId,
            quantity: item.quantity,
            originalPrice: new Prisma.Decimal(item.originalPrice ?? item.unitPrice),
            discount: new Prisma.Decimal(item.discount ?? 0),
            unitPrice: new Prisma.Decimal(item.unitPrice),
            price: new Prisma.Decimal(item.unitPrice),
            subtotal: new Prisma.Decimal(item.subtotal),
          },
        });
      }

      const expiresAtDate = new Date(
        sale.createdAt.getTime() + WEB_ORDER_RESERVATION_MINUTES * 60 * 1000
      );

      const itemsText = preparedItems
        .map((i) => `${i.quantity}x ${i.productName} (${i.size}/${i.color})`)
        .join(", ");
      const waMessage = encodeURIComponent(
        `¡Hola Matacos Deportes! Generé el pedido web *${orderCode}* a nombre de ${validated.customerName} (DNI ${validated.customerDni}) por ${formatCurrency(totalOrder)}. Detalle: ${itemsText}.`
      );

      return {
        saleId: sale.id,
        orderCode,
        status: "PENDIENTE_PAGO",
        channel: "WEB",
        customer: {
          name: validated.customerName,
          dni: validated.customerDni,
          email: validated.customerEmail,
          phone: validated.customerPhone,
          isGuest: !validated.customerId,
        },
        shipping: {
          method: shippingMethodLegacy,
          methodId: shippingMethodId,
          methodName: shippingMethodName,
          methodType: shippingMethodType,
          freeApplied: shippingFreeApplied ?? false,
          zoneMatched: shippingZoneMatched,
          provinceId: shippingProvinceId,
          provinceName: shippingProvinceName,
          localityId: shippingLocalityId,
          localityName: shippingLocalityName,
          address: effectiveAddress,
          city: effectiveCity,
          postalCode: effectivePostalCode,
          cost: shippingCost,
        },
        totals: {
          subtotalProducts,
          subtotalGross: subtotalGrossTotal,
          discount: totalOrderDiscount,
          shippingCost,
          total: totalOrder,
          totalFormatted: formatCurrency(totalOrder),
        },
        items: preparedItems,
        reservation: {
          expiresAt: expiresAtDate.toISOString(),
          expirationMinutes: WEB_ORDER_RESERVATION_MINUTES,
        },
        whatsappContingencyUrl: `https://wa.me/${companyConfig.whatsappNumber}?text=${waMessage}`,
        createdAt: sale.createdAt.toISOString(),
      };
    };

    const orderResult = options?.tx
      ? await executeInTx(options.tx)
      : await prisma.$transaction(executeInTx);

    return {
      success: true,
      data: orderResult,
    };
  } catch (error: unknown) {
    if (error instanceof CheckoutOrderDomainError) {
      return {
        success: false,
        code: error.code,
        error: error.message,
        recalculatedShippingCost: error.recalculatedShippingCost,
        freeShippingApplied: error.freeShippingApplied,
      };
    }

    console.error("Error en createGuestOrderService:", error);
    if (error instanceof Error) {
      return { success: false, code: "INTERNAL_ERROR", error: error.message };
    }
    return {
      success: false,
      code: "INTERNAL_ERROR",
      error: "No se pudo procesar la orden de compra web",
    };
  }
}
