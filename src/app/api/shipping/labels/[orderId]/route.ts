import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getCompanyConfig } from "@/config/company";
import { readStorePickupInfo } from "@/server/services/shippingConfigService";
import { buildShippingLabelHtml } from "@/server/services/shippingLabelService";

interface RouteParams {
  params: Promise<{
    orderId: string;
  }>;
}

export async function GET(_req: NextRequest, { params }: RouteParams) {
  try {
    const { orderId } = await params;
    if (!orderId) {
      return NextResponse.json({ error: "orderId es requerido" }, { status: 400 });
    }

    const [sale, storePickupInfo, storeSetting] = await Promise.all([
      prisma.sale.findUnique({
        where: { id: orderId },
        include: {
          items: {
            include: {
              variant: {
                include: {
                  product: {
                    select: { name: true, brand: { select: { name: true } } },
                  },
                },
              },
            },
          },
        },
      }),
      readStorePickupInfo(prisma),
      prisma.storeSetting.findUnique({
        where: { id: "default" },
        select: { storeName: true, contactPhone: true },
      }),
    ]);

    if (!sale) {
      return NextResponse.json({ error: "Orden no encontrada" }, { status: 404 });
    }

    const company = getCompanyConfig();
    const orderCode =
      sale.invoiceNumber || sale.ticketCode || `WEB-${sale.id.slice(0, 8).toUpperCase()}`;

    const html = buildShippingLabelHtml({
      orderCode,
      shippingMethod: sale.shippingMethod,
      shippingMethodName: sale.shippingMethodName ?? null,
      shippingMethodType: sale.shippingMethodType ?? null,
      shippingTrackingCode: sale.shippingTrackingCode,
      shippingAddress: sale.shippingAddress,
      shippingCity: sale.shippingCity,
      shippingLocalityName: sale.shippingLocalityName ?? null,
      shippingProvinceName: sale.shippingProvinceName ?? null,
      shippingPostalCode: sale.shippingPostalCode,
      shippingBranchCode: sale.shippingBranchCode ?? null,
      shippingBranchName: sale.shippingBranchName ?? null,
      customerName: sale.customerName,
      customerDni: sale.customerDni,
      customerPhone: sale.customerPhone,
      items: sale.items.map((item) => ({
        quantity: item.quantity,
        productName: item.variant.product.name,
        size: item.variant.size,
        color: item.variant.color,
        sku: item.variant.sku,
      })),
      storePickupInfo,
      senderMeta: {
        storeName: storeSetting?.storeName || company.name,
        cuit: company.cuit,
        phone: storeSetting?.contactPhone || company.phone,
      },
    });

    return new NextResponse(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-cache",
      },
    });
  } catch (error) {
    console.error("[Label Route] Error al generar rótulo:", error);
    return NextResponse.json({ error: "Error interno al generar rótulo" }, { status: 500 });
  }
}
