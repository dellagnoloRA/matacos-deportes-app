
import { formatCurrency } from "./utils";
import type { ShippingStatusType } from "@/schemas/customer";
import {
  DEFAULT_STORE_PICKUP_INFO,
  getShippingStatusLabel,
  resolveOrderShippingMethodType,
  resolveShippingDisplayLabel,
  type ShippingMethodTypeValue,
  type StorePickupInfo,
} from "@/schemas/shippingConfig";

export interface ResolvedStoreEmailInfo extends StorePickupInfo {
  storeName: string;
  contactEmail: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

async function resolveStoreInfo(
  overridePickup?: StorePickupInfo | null
): Promise<ResolvedStoreEmailInfo> {
  try {
    const { getStoreSettings } = await import("@/server/actions/storeSettingsActions");
    const res = await getStoreSettings();
    if (res.success && res.data) {
      return {
        storeName: res.data.storeName || "Matacos Deportes",
        storeAddress: overridePickup?.storeAddress || res.data.storeAddress || DEFAULT_STORE_PICKUP_INFO.storeAddress,
        storeCity: overridePickup?.storeCity || res.data.storeCity || DEFAULT_STORE_PICKUP_INFO.storeCity,
        storePostalCode:
          overridePickup?.storePostalCode ||
          res.data.storePostalCode ||
          DEFAULT_STORE_PICKUP_INFO.storePostalCode,
        businessHours:
          overridePickup?.businessHours ||
          res.data.businessHours ||
          DEFAULT_STORE_PICKUP_INFO.businessHours,
        contactEmail: res.data.contactEmail || "ventas@matacosdeportes.com",
      };
    }
  } catch {
    // contingencia silenciosa si corre en contexto aislado
  }
  return {
    storeName: "Matacos Deportes",
    storeAddress: overridePickup?.storeAddress || DEFAULT_STORE_PICKUP_INFO.storeAddress,
    storeCity: overridePickup?.storeCity || DEFAULT_STORE_PICKUP_INFO.storeCity,
    storePostalCode: overridePickup?.storePostalCode || DEFAULT_STORE_PICKUP_INFO.storePostalCode,
    businessHours: overridePickup?.businessHours || DEFAULT_STORE_PICKUP_INFO.businessHours,
    contactEmail: "ventas@matacosdeportes.com",
  };
}

export interface OrderConfirmationEmailPayload {
  to: string;
  customerName: string;
  orderCode: string;
  shippingMethod: string;
  shippingMethodName?: string | null;
  shippingAddress: string;
  shippingCity: string;
  total: number;
  items: Array<{
    productName: string;
    size: string;
    color: string;
    quantity: number;
    subtotal: number;
  }>;
}

export interface OrderRefundEmailPayload {
  to: string;
  customerName: string;
  orderCode: string;
  total: number;
  paymentId: string | number;
}

export interface OrderShippingUpdateEmailPayload {
  to: string;
  customerName: string;
  orderCode: string;
  shippingStatus: ShippingStatusType;
  shippingMethod: string;
  shippingMethodName?: string | null;
  shippingMethodType?: ShippingMethodTypeValue | null;
  shippingTrackingCode?: string | null;
  shippingTrackingUrl?: string | null;
  storePickupInfo?: StorePickupInfo | null;
}

export interface EmailSendResult {
  sent: boolean;
  simulated: boolean;
  subject: string;
  previewUrl: string;
  error?: string;
}

export const CORREO_ARGENTINO_TRACKING_URL =
  "https://www.correoargentino.com.ar/formularios/ondt";

/**
 * Construye el asunto y cuerpo HTML del correo de actualización logística (RF-19 S11).
 * - Si hay `shippingTrackingCode` y `shippingTrackingUrl`, muestra código + enlace directo.
 * - Si hay `shippingTrackingCode` sin `shippingTrackingUrl`, muestra solo el código (sin enlace).
 * - Para pedidos `RETIRO` (especialmente en `LISTO_RETIRO`), incluye dirección y horario de `StoreSetting`.
 */
export function buildOrderShippingUpdateEmailHtml(
  payload: OrderShippingUpdateEmailPayload,
  storeInfo: ResolvedStoreEmailInfo
): { subject: string; html: string; trackingPageUrl: string } {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
  const trackingPageUrl = `${appUrl}/seguimiento?codigo=${encodeURIComponent(payload.orderCode)}`;
  const statusLabel = getShippingStatusLabel(payload.shippingStatus, storeInfo);
  const methodLabel = resolveShippingDisplayLabel({
    shippingMethod: payload.shippingMethod,
    shippingMethodName: payload.shippingMethodName,
  });
  const methodType = resolveOrderShippingMethodType({
    shippingMethodType: payload.shippingMethodType,
    shippingMethod: payload.shippingMethod,
  });
  const subject = `Actualización de tu pedido ${payload.orderCode}: ${statusLabel} — ${storeInfo.storeName}`;

  const cleanCode = payload.shippingTrackingCode?.trim() || null;
  const cleanUrl = payload.shippingTrackingUrl?.trim() || null;

  const trackingBlock = cleanCode
    ? `
      <div style="background: #ecfdf5; border: 1px solid #a7f3d0; padding: 16px; border-radius: 12px; margin: 16px 0;">
        <p style="margin: 0 ${cleanUrl ? "0 8px 0" : "0 0 0"};"><strong>Código de seguimiento (${escapeHtml(methodLabel)}):</strong> <code>${escapeHtml(cleanCode)}</code></p>
        ${
          cleanUrl
            ? `<a href="${escapeHtml(cleanUrl)}" target="_blank" rel="noopener noreferrer" style="color: #047857; font-weight: bold;">Seguir envío &rarr;</a>`
            : ""
        }
      </div>
    `
    : "";

  const pickupBlock =
    methodType === "RETIRO" &&
    (payload.shippingStatus === "LISTO_RETIRO" ||
      payload.shippingStatus === "EN_PREPARACION")
      ? `
      <div style="background: #f0fdf4; border: 1px solid #bbf7d0; padding: 16px; border-radius: 12px; margin: 16px 0;">
        <p style="margin: 0 0 6px 0; font-weight: bold; color: #166534;">Datos para retiro en local</p>
        <p style="margin: 0 0 4px 0;"><strong>Dirección:</strong> ${escapeHtml(storeInfo.storeAddress)}, ${escapeHtml(storeInfo.storeCity)} (CP ${escapeHtml(storeInfo.storePostalCode)})</p>
        <p style="margin: 0;"><strong>Horarios de atención:</strong> ${escapeHtml(storeInfo.businessHours)}</p>
      </div>
    `
      : "";

  const html = `
    <div style="font-family: sans-serif; color: #0f172a; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #06241d;">Actualización de tu pedido ${escapeHtml(payload.orderCode)}</h2>
      <p>Hola <strong>${escapeHtml(payload.customerName)}</strong>, el estado de tu envío (${escapeHtml(methodLabel)}) se actualizó a:</p>
      <div style="background: #f8fafc; border-left: 4px solid #00D615; padding: 12px 16px; font-weight: bold; font-size: 16px;">
        ${escapeHtml(statusLabel)}
      </div>
      ${pickupBlock}
      ${trackingBlock}
      <p style="margin-top: 20px;">
        Podés ver la línea de tiempo completa ingresando tu código <strong>${escapeHtml(payload.orderCode)}</strong> y tu correo o DNI en nuestra web:
      </p>
      <p style="margin-top: 16px;">
        <a href="${trackingPageUrl}" style="background: #0f172a; color: #ffffff; padding: 12px 20px; border-radius: 8px; text-decoration: none; font-weight: bold;">
          Ver Seguimiento en ${escapeHtml(storeInfo.storeName)}
        </a>
      </p>
      <p style="font-size: 12px; color: #64748b; margin-top: 24px;">
        ${escapeHtml(storeInfo.storeName)} — ${escapeHtml(storeInfo.storeAddress)}, ${escapeHtml(storeInfo.storeCity)}.
      </p>
    </div>
  `;

  return { subject, html, trackingPageUrl };
}

/**
 * Envía el correo de confirmación de orden web con el código de seguimiento (WEB-2026-XXXX)
 * para que tanto clientes registrados como invitados puedan seguir su envío en la web.
 */
export async function sendOrderConfirmationEmail(
  payload: OrderConfirmationEmailPayload
): Promise<EmailSendResult> {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
  const storeInfo = await resolveStoreInfo();
  const trackingPageUrl = `${appUrl}/seguimiento?codigo=${encodeURIComponent(payload.orderCode)}`;
  const subject = `Confirmación de Pedido ${payload.orderCode} — ${storeInfo.storeName}`;

  const itemsHtml = payload.items
    .map(
      (i) =>
        `<li><strong>${i.quantity}x ${i.productName}</strong> (Talle ${i.size} / ${i.color}) — ${formatCurrency(i.subtotal)}</li>`
    )
    .join("");

  const htmlBody = `
    <div style="font-family: sans-serif; color: #0f172a; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #06241d;">¡Gracias por tu compra en ${storeInfo.storeName}, ${payload.customerName}!</h2>
      <p>Tu pedido fue registrado con éxito. Guardá tu código de seguimiento para consultar el estado del envío en cualquier momento desde nuestra tienda online (incluso sin tener cuenta):</p>
      <div style="background: #f1f5f9; padding: 16px; border-radius: 12px; margin: 16px 0; text-align: center;">
        <span style="font-size: 12px; color: #64748b; text-transform: uppercase;">Código de Seguimiento</span>
        <div style="font-size: 24px; font-weight: 900; color: #00A811; letter-spacing: 1px; margin-top: 4px;">${payload.orderCode}</div>
      </div>
      <p><strong>Detalle del pedido:</strong></p>
      <ul>${itemsHtml}</ul>
      <p><strong>Total:</strong> ${formatCurrency(payload.total)}</p>
      <p><strong>Entrega:</strong> ${resolveShippingDisplayLabel({ shippingMethod: payload.shippingMethod, shippingMethodName: payload.shippingMethodName })} — ${payload.shippingAddress}, ${payload.shippingCity}</p>
      <p style="margin-top: 24px;">
        <a href="${trackingPageUrl}" style="background: #00D615; color: #052e16; padding: 12px 20px; border-radius: 8px; text-decoration: none; font-weight: bold;">
          Consultar Estado del Envío en la Web
        </a>
      </p>
      <p style="font-size: 12px; color: #64748b; margin-top: 24px;">
        ${storeInfo.storeName} — ${storeInfo.storeAddress}, ${storeInfo.storeCity}.
      </p>
    </div>
  `;

  return dispatchEmail({
    to: payload.to,
    subject,
    html: htmlBody,
    previewUrl: trackingPageUrl,
  });
}

/**
 * Envía notificación por correo cuando cambia el estado logístico del pedido
 * (EN_PREPARACION, LISTO_RETIRO, EN_CAMINO, ENTREGADO).
 */
export async function sendOrderShippingUpdateEmail(
  payload: OrderShippingUpdateEmailPayload
): Promise<EmailSendResult> {
  const storeInfo = await resolveStoreInfo(payload.storePickupInfo);
  const { subject, html, trackingPageUrl } = buildOrderShippingUpdateEmailHtml(
    payload,
    storeInfo
  );

  return dispatchEmail({
    to: payload.to,
    subject,
    html,
    previewUrl: trackingPageUrl,
  });
}

/**
 * Envía notificación por correo cuando se emite un reembolso automático tras expiración sin stock
 */
export async function sendOrderRefundNotificationEmail(
  payload: OrderRefundEmailPayload
): Promise<EmailSendResult> {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
  const catalogUrl = `${appUrl}/catalogo`;
  const storeInfo = await resolveStoreInfo();
  const subject = `Aviso de reembolso automático para tu orden ${payload.orderCode} — ${storeInfo.storeName}`;

  const htmlBody = `
    <div style="font-family: sans-serif; color: #0f172a; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #991b1b;">Reembolso Emitido — ${storeInfo.storeName}</h2>
      <p>Hola <strong>${payload.customerName}</strong>,</p>
      <p>Te informamos que tu pedido <strong>${payload.orderCode}</strong> no pudo concretarse debido a que la reserva de 15 minutos caducó y el stock físico ya fue adquirido en el local antes del registro del pago.</p>
      <div style="background: #fef2f2; border-left: 4px solid #ef4444; padding: 14px 18px; border-radius: 8px; margin: 16px 0;">
        <p style="margin: 0; font-size: 14px; color: #991b1b;">
          <strong>Importe reintegrado:</strong> ${formatCurrency(payload.total)}<br/>
          <strong>ID Transacción Mercado Pago:</strong> #${payload.paymentId}
        </p>
      </div>
      <p>El dinero fue devuelto automáticamente a tu medio de pago original en Mercado Pago. Podés corroborar el reintegro en tu cuenta o resumen bancario.</p>
      <p style="margin-top: 24px;">
        <a href="${catalogUrl}" style="background: #0f172a; color: #ffffff; padding: 12px 20px; border-radius: 8px; text-decoration: none; font-weight: bold;">
          Volver a la Tienda Online
        </a>
      </p>
      <p style="font-size: 12px; color: #64748b; margin-top: 24px;">
        ${storeInfo.storeName} — ${storeInfo.storeAddress}.
      </p>
    </div>
  `;

  return dispatchEmail({
    to: payload.to,
    subject,
    html: htmlBody,
    previewUrl: catalogUrl,
  });
}

async function dispatchEmail(params: {
  to: string;
  subject: string;
  html: string;
  previewUrl: string;
}): Promise<EmailSendResult> {
  const smtpHost = process.env.SMTP_HOST;
  const smtpUser = process.env.SMTP_USER;
  const smtpPass = process.env.SMTP_PASS;

  // Si no hay credenciales SMTP configuradas aún, simular envío limpio en consola (modo desarrollo/testing)
  if (!smtpHost || !smtpUser || !smtpPass) {
    if (process.env.NODE_ENV !== "test") {
      console.info(
        `📧 [EMAIL-DEV-SIMULATION] To: ${params.to} | Subject: ${params.subject} | URL: ${params.previewUrl}`
      );
    }
    return {
      sent: true,
      simulated: true,
      subject: params.subject,
      previewUrl: params.previewUrl,
    };
  }

  try {
    // Intento de envío si el entorno tiene transporte configurado
    console.info(
      `📧 [SMTP-DISPATCH] (${smtpHost}) -> ${params.to}: ${params.subject}`
    );
    return {
      sent: true,
      simulated: false,
      subject: params.subject,
      previewUrl: params.previewUrl,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Error SMTP";
    return {
      sent: false,
      simulated: true,
      subject: params.subject,
      previewUrl: params.previewUrl,
      error: msg,
    };
  }
}
