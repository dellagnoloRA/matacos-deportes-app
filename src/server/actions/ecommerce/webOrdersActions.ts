"use server";

import { prisma } from "@/lib/prisma";
import { formatCurrency } from "@/lib/utils";
import { sendOrderShippingUpdateEmail } from "@/lib/emailService";
import { formatStaffToCustomerWhatsAppUrl } from "@/lib/whatsapp";
import {
  WebOrdersFilterSchema,
  UpdateWebOrderShippingSchema,
  CancelWebOrderSchema,
  type WebOrdersFilterInput,
  type UpdateWebOrderShippingInput,
  type CancelWebOrderInput,
} from "@/schemas/webOrders";
import {
  buildTrackingUrl,
  DEFAULT_STORE_PICKUP_INFO,
  resolveOrderShippingMethodType,
  resolveShippingDisplayLabel,
  validateShippingStatusTransition,
  type StorePickupInfo,
} from "@/schemas/shippingConfig";
import { readStorePickupInfo } from "@/server/services/shippingConfigService";
import { revalidatePath } from "next/cache";
import { Prisma, SaleStatus, ShippingStatus } from "@prisma/client";

export interface WebOrderItemDTO {
  id: string;
  variantId: string;
  productId: string;
  productName: string;
  brandName: string;
  categoryName: string;
  imageUrl: string | null;
  size: string;
  color: string;
  sku: string;
  quantity: number;
  unitPrice: number;
  unitPriceFormatted: string;
  subtotal: number;
  subtotalFormatted: string;
  stockStore: number;
  stockWarehouse: number;
}

export interface WebOrderPaymentDTO {
  id: string;
  method: string;
  amount: number;
  referenceCode: string | null;
  cardBrand: string | null;
}

export interface WebOrderDTO {
  id: string;
  orderCode: string;
  channel: string;
  status: SaleStatus;
  shippingStatus: ShippingStatus;
  shippingMethod: string;
  shippingMethodId: string | null;
  shippingMethodName: string | null;
  shippingMethodType: string | null;
  shippingFreeApplied: boolean | null;
  shippingProvinceName: string | null;
  shippingLocalityName: string | null;
  shippingTrackingCode: string | null;
  shippingTrackingUrl: string | null;
  trackingUrlTemplate: string | null;
  storePickupInfo: StorePickupInfo;
  shippingBranchCode: string | null;
  shippingBranchName: string | null;
  shippingCost: number;
  shippingAddress: string | null;
  shippingCity: string | null;
  shippingPostalCode: string | null;
  subtotalGross: number;
  discount: number;
  total: number;
  totalFormatted: string;
  customerName: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
  customerDni: string | null;
  notes: string | null;
  reservedUntil: string | null;
  createdAt: string;
  updatedAt: string;
  items: WebOrderItemDTO[];
  payments: WebOrderPaymentDTO[];
  customerWhatsAppUrl: string | null;
  transferProofUrl: string | null;
  transferProofUploadedAt: string | null;
}

export interface WebOrdersSummaryCounts {
  total: number;
  pendingPayment: number;
  pendingVerification: number;
  inPreparation: number;
  readyForPickup: number;
  onTheWay: number;
  delivered: number;
  cancelled: number;
}

export interface WebOrdersResponse {
  success: boolean;
  orders: WebOrderDTO[];
  counts: WebOrdersSummaryCounts;
  pagination: {
    page: number;
    limit: number;
    totalMatching: number;
    totalPages: number;
  };
  error?: string;
}

const WEB_ORDER_INCLUDE = {
  items: {
    include: {
      variant: {
        include: {
          product: {
            select: {
              id: true,
              name: true,
              imageUrl: true,
              brand: { select: { name: true } },
              category: { select: { name: true } },
            },
          },
        },
      },
    },
  },
  payments: true,
  customer: {
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      dni: true,
    },
  },
  shippingMethodRef: {
    select: {
      id: true,
      name: true,
      type: true,
      trackingUrlTemplate: true,
    },
  },
} satisfies Prisma.SaleInclude;

type SaleWithRelations = Prisma.SaleGetPayload<{
  include: typeof WEB_ORDER_INCLUDE;
}>;

function mapSaleToWebOrderDTO(
  sale: SaleWithRelations,
  storePickupInfo: StorePickupInfo = DEFAULT_STORE_PICKUP_INFO
): WebOrderDTO {
  const orderCode =
    sale.invoiceNumber || sale.ticketCode || `WEB-${sale.id.slice(0, 8).toUpperCase()}`;

  const totalNum = Number(sale.total);
  const subtotalGrossNum = Number(sale.subtotalGross || 0);
  const discountNum = Number(sale.discount || 0);
  const shippingCostNum = Number(sale.shippingCost || 0);

  const items: WebOrderItemDTO[] = sale.items.map((item) => {
    const unitPriceNum = Number(item.unitPrice || item.price || 0);
    const subtotalNum = Number(item.subtotal || unitPriceNum * item.quantity);
    const variant = item.variant;
    const product = variant?.product;

    return {
      id: item.id,
      variantId: item.variantId,
      productId: product?.id || "",
      productName: product?.name || "Artículo Web",
      brandName: product?.brand?.name || "Matacos Deportes",
      categoryName: product?.category?.name || "General",
      imageUrl: product?.imageUrl || null,
      size: variant?.size || "Único",
      color: variant?.color || "Único",
      sku: variant?.sku || "S/SKU",
      quantity: item.quantity,
      unitPrice: unitPriceNum,
      unitPriceFormatted: formatCurrency(unitPriceNum),
      subtotal: subtotalNum,
      subtotalFormatted: formatCurrency(subtotalNum),
      stockStore: variant?.stockStore ?? 0,
      stockWarehouse: variant?.stockWarehouse ?? 0,
    };
  });

  const payments: WebOrderPaymentDTO[] = sale.payments.map((p) => ({
    id: p.id,
    method: p.method,
    amount: Number(p.amount),
    referenceCode: p.referenceCode,
    cardBrand: p.cardBrand,
  }));

  const customerWhatsAppUrl = sale.customerPhone
    ? formatStaffToCustomerWhatsAppUrl({
        customerPhone: sale.customerPhone,
        customerName: sale.customerName,
        orderCode,
        shippingStatus: sale.shippingStatus,
      })
    : null;

  const trackingUrlTemplate = sale.shippingMethodRef?.trackingUrlTemplate ?? null;
  const shippingTrackingUrl = buildTrackingUrl(
    sale.shippingTrackingCode,
    trackingUrlTemplate
  );

  return {
    id: sale.id,
    orderCode,
    channel: sale.channel,
    status: sale.status,
    shippingStatus: sale.shippingStatus,
    shippingMethod: sale.shippingMethod || "RETIRO_LOCAL",
    shippingMethodId: sale.shippingMethodId ?? null,
    shippingMethodName: sale.shippingMethodName ?? null,
    shippingMethodType: sale.shippingMethodType ?? null,
    shippingFreeApplied: sale.shippingFreeApplied ?? null,
    shippingProvinceName: sale.shippingProvinceName ?? null,
    shippingLocalityName: sale.shippingLocalityName ?? null,
    shippingTrackingCode: sale.shippingTrackingCode,
    shippingTrackingUrl,
    trackingUrlTemplate,
    storePickupInfo,
    shippingBranchCode: sale.shippingBranchCode ?? null,
    shippingBranchName: sale.shippingBranchName ?? null,
    shippingCost: shippingCostNum,
    shippingAddress: sale.shippingAddress,
    shippingCity: sale.shippingCity,
    shippingPostalCode: sale.shippingPostalCode,
    subtotalGross: subtotalGrossNum,
    discount: discountNum,
    total: totalNum,
    totalFormatted: formatCurrency(totalNum),
    customerName: sale.customerName || sale.customer?.name || null,
    customerEmail: sale.customerEmail || sale.customer?.email || null,
    customerPhone: sale.customerPhone || sale.customer?.phone || null,
    customerDni: sale.customerDni || sale.customer?.dni || null,
    notes: sale.notes,
    reservedUntil: sale.reservedUntil ? sale.reservedUntil.toISOString() : null,
    createdAt: sale.createdAt.toISOString(),
    updatedAt: sale.updatedAt.toISOString(),
    items,
    payments,
    customerWhatsAppUrl,
    transferProofUrl: sale.transferProofUrl ?? null,
    transferProofUploadedAt: sale.transferProofUploadedAt ? sale.transferProofUploadedAt.toISOString() : null,
  };
}

/**
 * Consulta de órdenes web paginadas con filtros por estado de pago, estado logístico y buscador de texto.
 */
export async function getWebOrdersAction(
  rawInput: Partial<WebOrdersFilterInput> = {}
): Promise<WebOrdersResponse> {
  try {
    const parsed = WebOrdersFilterSchema.safeParse(rawInput);
    const filters = parsed.success
      ? parsed.data
      : {
          page: 1,
          limit: 20,
          paymentStatus: "TODAS" as const,
          shippingStatus: "TODAS" as const,
          shippingMethod: "TODOS" as const,
        };

    const where: Prisma.SaleWhereInput = {
      channel: "WEB",
    };

    const andConditions: Prisma.SaleWhereInput[] = [];

    if (filters.paymentStatus !== "TODAS") {
      if (filters.paymentStatus === "PENDIENTE_VERIFICACION") {
        andConditions.push({
          OR: [
            { status: "PENDIENTE_VERIFICACION" },
            { transferProofUrl: { not: null }, status: "PENDIENTE_PAGO" },
            { notes: { contains: "TRANSFERENCIA", mode: "insensitive" }, status: "PENDIENTE_PAGO" },
          ],
        });
      } else if (filters.paymentStatus === "PENDIENTE_PAGO") {
        where.status = "PENDIENTE_PAGO";
        where.NOT = [
          { notes: { contains: "TRANSFERENCIA", mode: "insensitive" } },
          { transferProofUrl: { not: null } },
        ];
      } else {
        where.status = filters.paymentStatus as SaleStatus;
      }
    }

    if (filters.shippingStatus !== "TODAS") {
      where.shippingStatus = filters.shippingStatus as ShippingStatus;
    }

    if (filters.shippingMethod === "RETIRO") {
      andConditions.push({
        OR: [
          { shippingMethodType: "RETIRO" },
          {
            shippingMethodType: null,
            shippingMethod: { in: ["RETIRO_LOCAL", "PICKUP_STORE"] },
          },
        ],
      });
    } else if (filters.shippingMethod === "DOMICILIO") {
      andConditions.push({
        OR: [
          { shippingMethodType: "DOMICILIO" },
          {
            shippingMethodType: null,
            shippingMethod: { notIn: ["RETIRO_LOCAL", "PICKUP_STORE"] },
          },
        ],
      });
    }

    if (filters.search && filters.search.trim().length > 0) {
      const search = filters.search.trim();
      andConditions.push({
        OR: [
          { invoiceNumber: { contains: search, mode: "insensitive" } },
          { ticketCode: { contains: search, mode: "insensitive" } },
          { customerName: { contains: search, mode: "insensitive" } },
          { customerEmail: { contains: search, mode: "insensitive" } },
          { customerPhone: { contains: search, mode: "insensitive" } },
          { customerDni: { contains: search, mode: "insensitive" } },
          { shippingTrackingCode: { contains: search, mode: "insensitive" } },
        ],
      });
    }

    if (andConditions.length > 0) {
      where.AND = andConditions;
    }

    // Consulta de conteos globales para las pestañas de métricas
    const [
      totalCount,
      pendingPaymentCount,
      pendingVerificationCount,
      inPrepCount,
      readyPickupCount,
      onTheWayCount,
      deliveredCount,
      cancelledCount,
      totalMatching,
      sales,
    ] = await Promise.all([
      prisma.sale.count({ where: { channel: "WEB" } }),
      prisma.sale.count({
        where: {
          channel: "WEB",
          status: "PENDIENTE_PAGO",
          NOT: [
            { notes: { contains: "TRANSFERENCIA", mode: "insensitive" } },
            { transferProofUrl: { not: null } },
          ],
        },
      }),
      prisma.sale.count({
        where: {
          channel: "WEB",
          OR: [
            { status: "PENDIENTE_VERIFICACION" },
            { transferProofUrl: { not: null }, status: "PENDIENTE_PAGO" },
            { notes: { contains: "TRANSFERENCIA", mode: "insensitive" }, status: "PENDIENTE_PAGO" },
          ],
        },
      }),
      prisma.sale.count({
        where: { channel: "WEB", status: "COMPLETADA", shippingStatus: "EN_PREPARACION" },
      }),
      prisma.sale.count({
        where: { channel: "WEB", status: "COMPLETADA", shippingStatus: "LISTO_RETIRO" },
      }),
      prisma.sale.count({
        where: { channel: "WEB", status: "COMPLETADA", shippingStatus: "EN_CAMINO" },
      }),
      prisma.sale.count({
        where: { channel: "WEB", status: "COMPLETADA", shippingStatus: "ENTREGADO" },
      }),
      prisma.sale.count({ where: { channel: "WEB", status: "CANCELADA" } }),
      prisma.sale.count({ where }),
      prisma.sale.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (filters.page - 1) * filters.limit,
        take: filters.limit,
        include: WEB_ORDER_INCLUDE,
      }),
    ]);

    const storePickupInfo = await readStorePickupInfo(prisma);
    const orders = sales.map((sale) => mapSaleToWebOrderDTO(sale, storePickupInfo));

    return {
      success: true,
      orders,
      counts: {
        total: totalCount,
        pendingPayment: pendingPaymentCount,
        pendingVerification: pendingVerificationCount,
        inPreparation: inPrepCount,
        readyForPickup: readyPickupCount,
        onTheWay: onTheWayCount,
        delivered: deliveredCount,
        cancelled: cancelledCount,
      },
      pagination: {
        page: filters.page,
        limit: filters.limit,
        totalMatching,
        totalPages: Math.ceil(totalMatching / filters.limit) || 1,
      },
    };
  } catch (error) {
    console.error("Error en getWebOrdersAction:", error);
    return {
      success: false,
      orders: [],
      counts: {
        total: 0,
        pendingPayment: 0,
        pendingVerification: 0,
        inPreparation: 0,
        readyForPickup: 0,
        onTheWay: 0,
        delivered: 0,
        cancelled: 0,
      },
      pagination: {
        page: 1,
        limit: 20,
        totalMatching: 0,
        totalPages: 1,
      },
      error: error instanceof Error ? error.message : "Error al consultar órdenes web",
    };
  }
}

/**
 * Consulta el detalle completo de una orden web específica por ID.
 */
export async function getWebOrderDetailAction(
  orderId: string,
  options?: { tx?: Prisma.TransactionClient }
): Promise<{ success: boolean; data?: WebOrderDTO; error?: string }> {
  try {
    if (!orderId || !orderId.trim()) {
      return { success: false, error: "ID de orden requerido" };
    }

    const db = options?.tx ?? prisma;

    const [sale, storePickupInfo] = await Promise.all([
      db.sale.findUnique({
        where: { id: orderId.trim() },
        include: WEB_ORDER_INCLUDE,
      }),
      readStorePickupInfo(db),
    ]);

    if (!sale || sale.channel !== "WEB") {
      return { success: false, error: "Orden web no encontrada" };
    }

    return {
      success: true,
      data: mapSaleToWebOrderDTO(sale, storePickupInfo),
    };
  } catch (error) {
    console.error("Error en getWebOrderDetailAction:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Error al obtener orden web",
    };
  }
}

/**
 * Actualiza el estado logístico de un pedido web (PENDIENTE, EN_PREPARACION, LISTO_RETIRO,
 * EN_CAMINO, ENTREGADO, CANCELADO) validando transiciones según el tipo de método (`RETIRO` vs `DOMICILIO`),
 * guarda el código de seguimiento manual y dispara la notificación por email con link desde `trackingUrlTemplate`.
 */
export async function updateWebOrderShippingStatusAction(
  input: UpdateWebOrderShippingInput,
  options?: { tx?: Prisma.TransactionClient }
): Promise<{
  success: boolean;
  data?: WebOrderDTO;
  emailDispatched?: boolean;
  error?: string;
}> {
  try {
    const parsed = UpdateWebOrderShippingSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors[0]?.message || "Datos de estado logístico inválidos",
      };
    }

    const { orderId, shippingStatus, shippingTrackingCode, notifyCustomer, notes } = parsed.data;
    const db = options?.tx ?? prisma;

    const existingSale = await db.sale.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        channel: true,
        status: true,
        shippingStatus: true,
        shippingMethod: true,
        shippingMethodId: true,
        shippingMethodName: true,
        shippingMethodType: true,
        shippingTrackingCode: true,
        customerEmail: true,
        customerName: true,
        invoiceNumber: true,
        ticketCode: true,
        notes: true,
      },
    });

    if (!existingSale) {
      return { success: false, error: "Orden no encontrada" };
    }

    const methodType = resolveOrderShippingMethodType({
      shippingMethodType: existingSale.shippingMethodType,
      shippingMethod: existingSale.shippingMethod,
    });

    const transition = validateShippingStatusTransition({
      currentStatus: existingSale.shippingStatus,
      nextStatus: shippingStatus,
      methodType,
      saleStatus: existingSale.status,
    });

    if (!transition.valid) {
      return { success: false, error: transition.error };
    }

    const storePickupInfo = await readStorePickupInfo(db);

    const hasExplicitTrackingCode = input.shippingTrackingCode !== undefined;
    const effectiveTrackingCode = hasExplicitTrackingCode
      ? shippingTrackingCode && shippingTrackingCode.trim().length > 0
        ? shippingTrackingCode.trim()
        : null
      : existingSale.shippingTrackingCode;

    const methodLabel = resolveShippingDisplayLabel({
      shippingMethod: existingSale.shippingMethod,
      shippingMethodName: existingSale.shippingMethodName,
    });

    let auditNote = "";
    if (notes && notes.trim().length > 0) {
      auditNote = `\n[NOTA LOGÍSTICA]: ${notes.trim()}`;
    }
    if (shippingStatus === "LISTO_RETIRO" && existingSale.shippingStatus !== "LISTO_RETIRO") {
      auditNote += `\n[SALÓN]: Pedido listo para retiro en ${storePickupInfo.storeAddress}`;
    } else if (shippingStatus === "EN_CAMINO" && effectiveTrackingCode) {
      auditNote += `\n[LOGÍSTICA]: Despachado (${methodLabel} — Seguimiento: ${effectiveTrackingCode})`;
    }

    const newNotes = existingSale.notes ? `${existingSale.notes}${auditNote}` : auditNote.trim();

    const updatedSale = await db.sale.update({
      where: { id: orderId },
      data: {
        shippingStatus: shippingStatus as ShippingStatus,
        shippingTrackingCode: effectiveTrackingCode,
        notes: newNotes || undefined,
      },
      include: WEB_ORDER_INCLUDE,
    });

    const dto = mapSaleToWebOrderDTO(updatedSale, storePickupInfo);

    let emailDispatched = false;
    if (notifyCustomer && updatedSale.customerEmail) {
      try {
        const emailRes = await sendOrderShippingUpdateEmail({
          to: updatedSale.customerEmail,
          customerName: updatedSale.customerName || "Cliente",
          orderCode: dto.orderCode,
          shippingStatus,
          shippingMethod: updatedSale.shippingMethod || "RETIRO_LOCAL",
          shippingMethodName: updatedSale.shippingMethodName ?? null,
          shippingMethodType: methodType,
          shippingTrackingCode: updatedSale.shippingTrackingCode,
          shippingTrackingUrl: dto.shippingTrackingUrl,
          storePickupInfo,
        });
        emailDispatched = emailRes.sent;
      } catch (emailErr) {
        console.error("Error al despachar email de actualización logística:", emailErr);
      }
    }

    try {
      revalidatePath("/dashboard");
      revalidatePath("/seguimiento");
      revalidatePath(`/pedido/${orderId}`);
    } catch {}

    return {
      success: true,
      data: dto,
      emailDispatched,
    };
  } catch (error) {
    console.error("Error en updateWebOrderShippingStatusAction:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Error al actualizar estado logístico",
    };
  }
}

/**
 * Server Action: cancelWebOrderAction (BE-RF25 Subtarea 5)
 * Ejecuta la anulación transaccional de la orden con restitución atómica de existencias:
 * - Si estaba PENDIENTE_PAGO: libera `stockReserved`.
 * - Si estaba COMPLETADA o preparada: reingresa las unidades físicas en `stockStore`
 *   y asienta un movimiento de inventario inmutable de tipo `ANULACION_VENTA`.
 */
export async function cancelWebOrderAction(
  rawInput: CancelWebOrderInput & { operatorName?: string },
  options?: { tx?: Prisma.TransactionClient }
): Promise<{ success: boolean; data?: WebOrderDTO; error?: string }> {
  try {
    const parsed = CancelWebOrderSchema.safeParse(rawInput);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors[0]?.message || "Datos de cancelación inválidos",
      };
    }

    const { orderId, reason } = parsed.data;
    const operator = rawInput.operatorName || "operador mostrador";
    const db = options?.tx ?? prisma;

    const sale = await db.sale.findUnique({
      where: { id: orderId },
      include: {
        items: true,
      },
    });

    if (!sale) {
      return { success: false, error: "Orden no encontrada" };
    }

    if (sale.status === "CANCELADA") {
      return { success: false, error: "La orden ya se encuentra cancelada" };
    }

    const orderCode = sale.invoiceNumber || sale.ticketCode || `WEB-${sale.id.slice(0, 8)}`;
    const auditText = `\n[CANCELACIÓN]: Motivo: "${reason}". Ejecutado por ${operator} el ${new Date().toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" })}`;

    const executeCancel = async (tx: Prisma.TransactionClient) => {
      // 1. Restitución atómica de existencias
      if (
        sale.status === "PENDIENTE_PAGO" ||
        sale.status === "PENDIENTE_VERIFICACION"
      ) {
        // Estados previos al cobro efectivo: solo revertir reserva temporal (sin tocar stockStore/stockWarehouse)
        for (const item of sale.items) {
          const { count } = await tx.productVariant.updateMany({
            where: { id: item.variantId, stockReserved: { gte: item.quantity } },
            data: { stockReserved: { decrement: item.quantity } },
          });
          if (count === 0) {
            await tx.productVariant.updateMany({
              where: { id: item.variantId, stockReserved: { lt: item.quantity } },
              data: { stockReserved: 0 },
            });
            console.warn(
              `[stock] stockReserved inconsistente (< cantidad) al liberar reserva: sale=${sale.id} variant=${item.variantId} qty=${item.quantity}`
            );
          }
        }
      } else {
        // Estaba pagada o confirmada: reincorporar al stock de salón y asentar movimiento
        for (const item of sale.items) {
          const variant = await tx.productVariant.findUnique({
            where: { id: item.variantId },
            select: { id: true, stockStore: true, stockWarehouse: true },
          });

          if (variant) {
            const newStoreStock = variant.stockStore + item.quantity;
            await tx.productVariant.update({
              where: { id: variant.id },
              data: {
                stockStore: newStoreStock,
              },
            });

            await tx.inventoryMovement.create({
              data: {
                variantId: variant.id,
                type: "ANULACION_VENTA",
                quantity: item.quantity,
                stockAfter: newStoreStock + variant.stockWarehouse,
                location: "STORE",
                reason: `Restitución por anulación de pedido web ${orderCode}: ${reason}`,
              },
            });
          }
        }
      }

      // 2. Actualizar estado de la venta y logística
      await tx.sale.update({
        where: { id: sale.id },
        data: {
          status: "CANCELADA",
          shippingStatus: "CANCELADO",
          notes: sale.notes ? `${sale.notes}${auditText}` : auditText.trim(),
        },
      });
    };

    if (options?.tx) {
      await executeCancel(options.tx);
    } else {
      await prisma.$transaction(executeCancel);
    }

    const [updatedSale, storePickupInfo] = await Promise.all([
      db.sale.findUnique({
        where: { id: sale.id },
        include: WEB_ORDER_INCLUDE,
      }),
      readStorePickupInfo(db),
    ]);

    try {
      revalidatePath("/admin");
      revalidatePath("/dashboard");
      revalidatePath("/seguimiento");
    } catch {}

    return {
      success: true,
      data: updatedSale ? mapSaleToWebOrderDTO(updatedSale, storePickupInfo) : undefined,
    };
  } catch (error) {
    console.error("Error en cancelWebOrderAction:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Error al anular orden web",
    };
  }
}

/**
 * Alias retrocompatible para el mostrador
 */
export async function cancelWebOrderManualAction({
  orderId,
  reason,
}: {
  orderId: string;
  reason?: string;
}): Promise<{ success: boolean; data?: WebOrderDTO; error?: string }> {
  return cancelWebOrderAction({
    orderId,
    reason: reason || "Cancelación manual desde mostrador Saavedra 241",
  });
}

/**
 * Server Action para Administrador para conciliar o rechazar una transferencia bancaria (RF-17).
 * Si approved === true: marca COMPLETADA, shippingStatus EN_PREPARACION, descuenta stock físico y genera movimiento VENTA_WEB.
 * Si approved === false: rechaza el comprobante y opcionalmente cancela la orden devolviendo el stock reservado.
 */
export async function verifyWebOrderTransferPaymentAction(input: {
  orderId: string;
  approved: boolean;
  rejectionReason?: string;
  cancelOrderOnReject?: boolean;
  adminNotes?: string;
  operatorName?: string;
}): Promise<{ success: boolean; data?: WebOrderDTO; message?: string; error?: string }> {
  try {
    const { verifyTransferPayment } = await import("./bankTransferActions");
    const result = await verifyTransferPayment({
      orderId: input.orderId,
      approved: input.approved,
      rejectionReason: input.rejectionReason,
      cancelOrderOnReject: input.cancelOrderOnReject,
      adminNotes: input.adminNotes,
      reconciledBy: input.operatorName || "Administrador Matacos",
    });

    if (!result.success) {
      return { success: false, error: result.error || "No se pudo verificar la transferencia" };
    }

    const [updatedSale, storePickupInfo] = await Promise.all([
      prisma.sale.findUnique({
        where: { id: input.orderId },
        include: WEB_ORDER_INCLUDE,
      }),
      readStorePickupInfo(prisma),
    ]);

    try {
      revalidatePath("/admin");
      revalidatePath("/dashboard");
      revalidatePath("/seguimiento");
    } catch {}

    return {
      success: true,
      data: updatedSale ? mapSaleToWebOrderDTO(updatedSale, storePickupInfo) : undefined,
      message: result.message,
    };
  } catch (error) {
    console.error("Error en verifyWebOrderTransferPaymentAction:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Error al procesar la verificación",
    };
  }
}
