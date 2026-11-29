import {
  resolveOrderShippingMethodType,
  resolveShippingDisplayLabel,
  type StorePickupInfo,
} from "@/schemas/shippingConfig";

export interface ShippingLabelItemInput {
  quantity: number;
  productName: string;
  size: string;
  color: string;
  sku: string;
}

export interface ShippingLabelSenderMeta {
  storeName: string;
  cuit: string;
  phone: string;
}

export interface BuildShippingLabelInput {
  orderCode: string;
  shippingMethod: string | null;
  shippingMethodName: string | null;
  shippingMethodType: string | null;
  shippingTrackingCode: string | null;
  shippingAddress: string | null;
  shippingCity: string | null;
  shippingLocalityName: string | null;
  shippingProvinceName: string | null;
  shippingPostalCode: string | null;
  shippingBranchCode: string | null;
  shippingBranchName: string | null;
  customerName: string | null;
  customerDni: string | null;
  customerPhone: string | null;
  items: readonly ShippingLabelItemInput[];
  storePickupInfo: StorePickupInfo;
  senderMeta: ShippingLabelSenderMeta;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Construye el HTML imprimible (100x150mm / A4) del rótulo de envío para pedidos
 * RF-19 y pedidos históricos. Escapa todos los valores interpolados para prevenir XSS.
 */
export function buildShippingLabelHtml(input: BuildShippingLabelInput): string {
  const methodLabel = resolveShippingDisplayLabel({
    shippingMethod: input.shippingMethod,
    shippingMethodName: input.shippingMethodName,
  });
  const methodType = resolveOrderShippingMethodType({
    shippingMethodType: input.shippingMethodType,
    shippingMethod: input.shippingMethod,
  });

  const isLegacyBranch =
    Boolean(input.shippingBranchName?.trim()) ||
    input.shippingMethod === "CORREO_ARGENTINO_SUCURSAL";

  const serviceBadge =
    methodType === "RETIRO"
      ? "RETIRO EN LOCAL"
      : isLegacyBranch
        ? "RETIRO EN SUCURSAL (HISTÓRICO)"
        : "ENVÍO A DOMICILIO";

  const trackingCode = input.shippingTrackingCode?.trim() || null;
  const totalUnits = input.items.reduce((acc, item) => acc + item.quantity, 0);

  const localityText =
    input.shippingLocalityName?.trim() || input.shippingCity?.trim() || "";
  const provinceText = input.shippingProvinceName?.trim() || "";
  const locationLine = [localityText, provinceText].filter(Boolean).join(", ");

  const destinationHtml =
    methodType === "RETIRO"
      ? `<div style="margin-top: 2mm; padding: 2mm; background: #ecfdf5; border: 1px solid #10b981; border-radius: 4px;">
          <div style="font-weight: bold; color: #065f46;">RETIRO PRESENCIAL EN LOCAL:</div>
          <div style="font-weight: 800; font-size: 10pt;">${escapeHtml(input.storePickupInfo.storeAddress)}, ${escapeHtml(input.storePickupInfo.storeCity)}</div>
          <div>CP ${escapeHtml(input.storePickupInfo.storePostalCode)}</div>
          <div style="font-size: 8pt; margin-top: 1mm;">${escapeHtml(input.storePickupInfo.businessHours)}</div>
         </div>`
      : isLegacyBranch
        ? `<div style="margin-top: 2mm; padding: 2mm; background: #fef3c7; border: 1px solid #f59e0b; border-radius: 4px;">
            <div style="font-weight: bold; color: #92400e;">SUCURSAL DE RETIRO:</div>
            <div style="font-weight: 800; font-size: 10.5pt;">${escapeHtml(input.shippingBranchName || "Sucursal")}</div>
            ${input.shippingBranchCode ? `<div>Código de Agencia: <strong>${escapeHtml(input.shippingBranchCode)}</strong></div>` : ""}
            ${locationLine ? `<div>Localidad: ${escapeHtml(locationLine)}</div>` : ""}
           </div>`
        : `<div class="party-address" style="margin-top: 1mm;">
            <div>${escapeHtml(input.shippingAddress || "Domicilio no informado")}</div>
            ${locationLine ? `<div>${escapeHtml(locationLine)}</div>` : ""}
           </div>`;

  const postalBlock =
    methodType === "DOMICILIO" && input.shippingPostalCode?.trim()
      ? `<div class="party-postal">CÓDIGO POSTAL: ${escapeHtml(input.shippingPostalCode.trim())}</div>`
      : "";

  const itemsRowsHtml = input.items
    .map(
      (item) => `<tr>
        <td>• ${item.quantity}x ${escapeHtml(item.productName)} (T: ${escapeHtml(item.size)}, Col: ${escapeHtml(item.color)})</td>
        <td style="text-align: right; font-family: monospace;">${escapeHtml(item.sku)}</td>
      </tr>`
    )
    .join("");

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <title>Rótulo de Envío - ${escapeHtml(input.orderCode)}</title>
  <style>
    @page {
      size: 100mm 150mm;
      margin: 4mm;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    }
    body {
      background: #f8fafc;
      padding: 10px;
      display: flex;
      justify-content: center;
    }
    .label-container {
      width: 100mm;
      min-height: 145mm;
      background: #fff;
      border: 2px solid #000;
      padding: 6mm;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    }
    .header {
      border-bottom: 2px solid #000;
      padding-bottom: 3mm;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 2mm;
    }
    .method-title {
      font-size: 12pt;
      font-weight: 900;
      letter-spacing: -0.3px;
    }
    .service-badge {
      font-size: 8pt;
      font-weight: bold;
      border: 1.5px solid #000;
      padding: 1mm 2mm;
      border-radius: 2mm;
      text-transform: uppercase;
      white-space: nowrap;
    }
    .tracking-section {
      text-align: center;
      padding: 3.5mm 0;
      border-bottom: 2px dashed #000;
    }
    .tracking-code {
      font-family: monospace;
      font-size: 12pt;
      font-weight: 800;
      margin-top: 1.5mm;
      padding: 1.5mm 2mm;
      background: #f1f5f9;
      border: 1px solid #cbd5e1;
      display: inline-block;
    }
    .tracking-empty {
      font-size: 9pt;
      color: #475569;
      margin-top: 1.5mm;
      font-style: italic;
    }
    .party-block {
      padding: 3mm 0;
      border-bottom: 1.5px solid #000;
      font-size: 9pt;
      line-height: 1.35;
    }
    .party-title {
      font-size: 8pt;
      font-weight: bold;
      text-transform: uppercase;
      color: #333;
      margin-bottom: 1mm;
    }
    .party-name {
      font-size: 11pt;
      font-weight: bold;
    }
    .party-address {
      font-size: 10pt;
    }
    .party-postal {
      font-size: 11pt;
      font-weight: 800;
      margin-top: 1mm;
    }
    .items-slip {
      font-size: 7.5pt;
      color: #444;
      padding-top: 2mm;
    }
    .items-slip table {
      width: 100%;
      border-collapse: collapse;
    }
    .items-slip th, .items-slip td {
      padding: 1mm 0;
      text-align: left;
    }
    .footer {
      font-size: 7pt;
      text-align: center;
      color: #666;
      border-top: 1px solid #ccc;
      padding-top: 2mm;
      margin-top: 2mm;
    }
    @media print {
      body {
        background: none;
        padding: 0;
      }
      .label-container {
        border: 2px solid #000;
        width: 100%;
        min-height: 100%;
      }
      .no-print {
        display: none;
      }
    }
  </style>
</head>
<body>
  <div>
    <div class="no-print" style="margin-bottom: 12px; text-align: center;">
      <button onclick="window.print()" style="padding: 8px 16px; background: #00D615; font-weight: bold; border: none; border-radius: 6px; cursor: pointer; font-size: 13px;">
        🖨️ Imprimir Rótulo (100x150 mm o A4)
      </button>
    </div>

    <div class="label-container">
      <div>
        <div class="header">
          <div class="method-title">${escapeHtml(methodLabel)}</div>
          <div class="service-badge">${escapeHtml(serviceBadge)}</div>
        </div>

        <div class="tracking-section">
          <div class="party-title">CÓDIGO DE SEGUIMIENTO</div>
          ${
            trackingCode
              ? `<div class="tracking-code">${escapeHtml(trackingCode)}</div>`
              : `<div class="tracking-empty">Sin código de seguimiento asignado</div>`
          }
          <div style="font-size: 8pt; color: #555; margin-top: 1.5mm;">Pedido ${escapeHtml(input.senderMeta.storeName)}: ${escapeHtml(input.orderCode)}</div>
        </div>

        <!-- DESTINATARIO -->
        <div class="party-block">
          <div class="party-title">DESTINATARIO:</div>
          <div class="party-name">${escapeHtml(input.customerName || "Cliente")}</div>
          ${input.customerDni ? `<div>DNI/CUIT: ${escapeHtml(input.customerDni)}</div>` : ""}
          ${input.customerPhone ? `<div>Tel: ${escapeHtml(input.customerPhone)}</div>` : ""}
          ${destinationHtml}
          ${postalBlock}
        </div>

        <!-- REMITENTE -->
        <div class="party-block" style="border-bottom: none;">
          <div class="party-title">REMITENTE:</div>
          <div class="party-name">${escapeHtml(input.senderMeta.storeName)}</div>
          <div>Dirección: ${escapeHtml(input.storePickupInfo.storeAddress)}</div>
          <div>Ciudad: ${escapeHtml(input.storePickupInfo.storeCity)} (CP ${escapeHtml(input.storePickupInfo.storePostalCode)})</div>
          <div>CUIT: ${escapeHtml(input.senderMeta.cuit)} | Tel: ${escapeHtml(input.senderMeta.phone)}</div>
        </div>
      </div>

      <div>
        <!-- RESUMEN DE EMPAQUE (SLIP) -->
        <div class="items-slip">
          <div style="font-weight: bold; margin-bottom: 1mm;">Artículos en el bulto (${totalUnits} ${totalUnits === 1 ? "unidad" : "unidades"}):</div>
          <table>
            ${itemsRowsHtml}
          </table>
        </div>

        <div class="footer">
          Generado por el Sistema Integral ${escapeHtml(input.senderMeta.storeName)} (${escapeHtml(input.storePickupInfo.storeAddress)}, ${escapeHtml(input.storePickupInfo.storeCity)}).
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;
}
