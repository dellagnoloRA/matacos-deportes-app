import { extractFourDigitPostalCode } from "@/schemas/shippingConfig";

export interface MercadoPagoSaleItemInput {
  variantId: string;
  quantity: number;
  unitPrice: unknown;
  variant: {
    size: string;
    color: string;
    product: {
      name: string;
    };
  };
}

export interface MercadoPagoSalePricingInput {
  shippingCost: unknown;
  items: MercadoPagoSaleItemInput[];
}

export interface MercadoPagoSaleAddressInput {
  shippingAddress: string | null;
  shippingPostalCode: string | null;
}

export interface MercadoPagoPreferenceItem {
  id: string;
  title: string;
  quantity: number;
  unit_price: number;
  currency_id: "ARS";
}

export interface MercadoPagoPreferenceShipments {
  cost: number;
  mode: "not_specified";
}

export interface MercadoPagoPreferencePricing {
  items: MercadoPagoPreferenceItem[];
  shipments: MercadoPagoPreferenceShipments | undefined;
  itemsSubtotal: number;
  shippingCost: number;
  totalMercadoPago: number;
}

export interface MercadoPagoPayerAddress {
  street_name: string;
  zip_code?: string;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Construye los ítems y el bloque de envío (`shipments`) para Checkout Pro de Mercado Pago.
 * El total enviado a la pasarela es exactamente:
 *   Σ(item.unitPrice * item.quantity) [productos con descuento] + shippingCost.
 */
export function buildMercadoPagoPreferencePricing(
  sale: MercadoPagoSalePricingInput
): MercadoPagoPreferencePricing {
  const items: MercadoPagoPreferenceItem[] = sale.items.map((item) => {
    const productName = item.variant.product.name;
    const variantDesc = `Talle ${item.variant.size} - Color ${item.variant.color}`;
    return {
      id: item.variantId,
      title: `${productName} (${variantDesc})`,
      quantity: item.quantity,
      unit_price: Number(item.unitPrice),
      currency_id: "ARS",
    };
  });

  const itemsSubtotal = roundMoney(
    items.reduce((acc, it) => acc + it.unit_price * it.quantity, 0)
  );
  const shippingCost = roundMoney(Number(sale.shippingCost || 0));
  const shipments: MercadoPagoPreferenceShipments | undefined =
    shippingCost > 0
      ? {
          cost: shippingCost,
          mode: "not_specified",
        }
      : undefined;

  return {
    items,
    shipments,
    itemsSubtotal,
    shippingCost,
    totalMercadoPago: roundMoney(itemsSubtotal + (shipments?.cost ?? 0)),
  };
}

/**
 * Construye `payer.address` para Mercado Pago enviando únicamente los 4 dígitos
 * numéricos del código postal (ej. "P3600ABC" -> "3600").
 */
export function buildMercadoPagoPayerAddress(
  sale: MercadoPagoSaleAddressInput
): MercadoPagoPayerAddress | undefined {
  if (!sale.shippingAddress) {
    return undefined;
  }

  return {
    street_name: sale.shippingAddress,
    zip_code: extractFourDigitPostalCode(sale.shippingPostalCode),
  };
}
