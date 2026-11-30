
import { Resend } from "resend";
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
  whatsappNumber?: string;
}

const DEFAULT_WHATSAPP_NUMBER = "5493704287158";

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
        whatsappNumber: res.data.whatsappNumber || DEFAULT_WHATSAPP_NUMBER,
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
    whatsappNumber: DEFAULT_WHATSAPP_NUMBER,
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
  messageId?: string;
  error?: string;
}

export interface CustomerPasswordResetEmailPayload {
  to: string;
  customerName: string;
  resetUrl: string;
  expiresInMinutes: number;
}

/**
 * Construye asunto, cuerpo HTML (Corporativo Matacos, sin emoji de reloj) y texto plano
 * para el correo de recuperación de contraseña de clientes.
 */
export function buildCustomerPasswordResetEmail(
  payload: CustomerPasswordResetEmailPayload,
  storeInfo: ResolvedStoreEmailInfo
): { subject: string; html: string; text: string } {
  const safeStoreName = escapeHtml(storeInfo.storeName || "Matacos Deportes");
  const safeStoreAddress = escapeHtml(
    storeInfo.storeAddress || DEFAULT_STORE_PICKUP_INFO.storeAddress
  );
  const safeStoreCity = escapeHtml(
    storeInfo.storeCity || DEFAULT_STORE_PICKUP_INFO.storeCity
  );
  const safeBusinessHours = escapeHtml(
    storeInfo.businessHours || DEFAULT_STORE_PICKUP_INFO.businessHours
  );
  const safeCustomerName = escapeHtml(payload.customerName.trim() || "Cliente");
  const safeResetUrl = escapeHtml(payload.resetUrl);
  const rawWhatsapp = (storeInfo.whatsappNumber || DEFAULT_WHATSAPP_NUMBER).replace(
    /[^\d]/g,
    ""
  );
  const whatsappHref = `https://wa.me/${rawWhatsapp}?text=${encodeURIComponent(
    "Hola Matacos Deportes, necesito ayuda con mi cuenta."
  )}`;

  const subject = `Restablecé tu contraseña — ${storeInfo.storeName || "Matacos Deportes"}`;
  const preheader = `Recibimos una solicitud para restablecer tu contraseña. Este enlace vence en ${payload.expiresInMinutes} minutos.`;

  const html = `<!DOCTYPE html>
<html lang="es">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(subject)}</title>
  </head>
  <body style="margin: 0; padding: 0; background-color: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #0f172a;">
    <div style="display: none; max-height: 0; overflow: hidden; opacity: 0; mso-hide: all;">
      ${escapeHtml(preheader)}
    </div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #f1f5f9; padding: 28px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width: 600px; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0;">
            <!-- Cabecera Corporativa Matacos -->
            <tr>
              <td style="background-color: #06241d; padding: 24px 32px; text-align: left;">
                <div style="font-size: 20px; font-weight: 800; letter-spacing: 0.08em; color: #ffffff; text-transform: uppercase;">
                  ${safeStoreName}
                </div>
              </td>
            </tr>

            <!-- Cuerpo Principal -->
            <tr>
              <td style="padding: 32px;">
                <h1 style="margin: 0 0 16px 0; font-size: 22px; line-height: 1.3; font-weight: 700; color: #06241d;">
                  Restablecé tu contraseña
                </h1>
                <p style="margin: 0 0 14px 0; font-size: 15px; line-height: 1.6; color: #1e293b;">
                  Hola <strong>${safeCustomerName}</strong>,
                </p>
                <p style="margin: 0 0 24px 0; font-size: 15px; line-height: 1.6; color: #334155;">
                  Recibimos una solicitud para restablecer la contraseña de tu cuenta en <strong>${safeStoreName}</strong>. Hacé clic en el siguiente botón para elegir una nueva clave:
                </p>

                <!-- Botón CTA -->
                <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin: 0 0 24px 0;">
                  <tr>
                    <td align="center" style="border-radius: 10px; background-color: #00D615;">
                      <a href="${safeResetUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; padding: 14px 28px; font-size: 15px; font-weight: 700; color: #06241d; text-decoration: none; border-radius: 10px;">
                        Restablecer mi contraseña
                      </a>
                    </td>
                  </tr>
                </table>

                <!-- Aviso de vigencia -->
                <div style="background-color: #f0fdf4; border-left: 4px solid #00A811; border-radius: 8px; padding: 14px 16px; margin: 0 0 24px 0;">
                  <p style="margin: 0; font-size: 13px; line-height: 1.5; color: #14532d;">
                    <strong>Importante:</strong> Este enlace es personal, de un solo uso y caduca en <strong>${payload.expiresInMinutes} minutos</strong>.
                  </p>
                </div>

                <!-- Enlace plano de respaldo -->
                <p style="margin: 0 0 8px 0; font-size: 13px; line-height: 1.5; color: #475569;">
                  Si el botón no funciona, copiá y pegá este enlace en tu navegador:
                </p>
                <p style="margin: 0 0 24px 0; font-size: 12px; line-height: 1.5; word-break: break-all;">
                  <a href="${safeResetUrl}" target="_blank" rel="noopener noreferrer" style="color: #06241d; text-decoration: underline;">
                    ${safeResetUrl}
                  </a>
                </p>

                <!-- Bloque de seguridad -->
                <div style="border-top: 1px solid #e2e8f0; padding-top: 18px;">
                  <p style="margin: 0 0 6px 0; font-size: 13px; font-weight: 700; color: #0f172a;">
                    ¿No solicitaste este cambio?
                  </p>
                  <p style="margin: 0; font-size: 13px; line-height: 1.5; color: #64748b;">
                    Podés ignorar este correo con tranquilidad: tu cuenta sigue protegida y tu contraseña actual no será modificada.
                  </p>
                </div>
              </td>
            </tr>

            <!-- Pie de página con datos dinámicos de StoreSetting -->
            <tr>
              <td style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 20px 32px;">
                <p style="margin: 0 0 4px 0; font-size: 12px; font-weight: 700; color: #334155;">
                  ${safeStoreName} &middot; ${safeStoreAddress}, ${safeStoreCity}
                </p>
                <p style="margin: 0 0 10px 0; font-size: 12px; color: #64748b;">
                  Horarios: ${safeBusinessHours}
                </p>
                <p style="margin: 0; font-size: 12px; color: #64748b;">
                  ¿Necesitás ayuda?
                  <a href="${escapeHtml(whatsappHref)}" target="_blank" rel="noopener noreferrer" style="color: #06241d; font-weight: 600; text-decoration: underline;">
                    Escribinos por WhatsApp
                  </a>
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const text = [
    `${storeInfo.storeName || "Matacos Deportes"} — Restablecé tu contraseña`,
    "",
    `Hola ${payload.customerName.trim() || "Cliente"},`,
    "",
    `Recibimos una solicitud para restablecer la contraseña de tu cuenta en ${storeInfo.storeName || "Matacos Deportes"}.`,
    "",
    "Usá el siguiente enlace para elegir una nueva clave:",
    payload.resetUrl,
    "",
    `Importante: Este enlace es personal, de un solo uso y caduca en ${payload.expiresInMinutes} minutos.`,
    "",
    "¿No solicitaste este cambio?",
    "Podés ignorar este correo con tranquilidad: tu cuenta sigue protegida y tu contraseña actual no será modificada.",
    "",
    "---",
    `${storeInfo.storeName || "Matacos Deportes"} · ${storeInfo.storeAddress || DEFAULT_STORE_PICKUP_INFO.storeAddress}, ${storeInfo.storeCity || DEFAULT_STORE_PICKUP_INFO.storeCity}`,
    `Horarios: ${storeInfo.businessHours || DEFAULT_STORE_PICKUP_INFO.businessHours}`,
    `WhatsApp: ${whatsappHref}`,
  ].join("\n");

  return { subject, html, text };
}

/**
 * Envía el correo de recuperación de contraseña de cliente vía Resend (o simulación local)
 */
export async function sendCustomerPasswordResetEmail(
  payload: CustomerPasswordResetEmailPayload
): Promise<EmailSendResult> {
  const storeInfo = await resolveStoreInfo();
  const { subject, html, text } = buildCustomerPasswordResetEmail(
    payload,
    storeInfo
  );

  return dispatchEmail({
    to: payload.to,
    subject,
    html,
    text,
    replyTo: storeInfo.contactEmail,
    previewUrl: payload.resetUrl,
    isSensitive: true,
  });
}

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
  text?: string;
  replyTo?: string;
  previewUrl: string;
  isSensitive?: boolean;
}): Promise<EmailSendResult> {
  const resendApiKey = process.env.RESEND_API_KEY?.trim();
  const resendFrom = process.env.RESEND_FROM?.trim();
  const isTestEnv = process.env.NODE_ENV === "test";
  const isProdEnv = process.env.NODE_ENV === "production";

  // En entorno de tests o cuando no hay API Key de Resend configurada, simular envío limpio
  if (isTestEnv || !resendApiKey) {
    if (!isTestEnv && !isProdEnv) {
      console.info(
        `[EMAIL-DEV-SIMULATION] To: ${params.to} | Subject: ${params.subject} | URL: ${params.previewUrl}`
      );
    } else if (!isTestEnv && isProdEnv) {
      console.warn(
        `[EMAIL-CONFIG-WARNING] RESEND_API_KEY no configurada. No se pudo enviar correo real a ${params.to} (${params.subject}).`
      );
    }
    return {
      sent: true,
      simulated: true,
      subject: params.subject,
      previewUrl: params.previewUrl,
    };
  }

  if (!resendFrom) {
    const errorMsg =
      "Falta configurar la variable de entorno RESEND_FROM para enviar correos con Resend.";
    console.error(`[RESEND-CONFIG-ERROR] ${errorMsg}`);
    return {
      sent: false,
      simulated: false,
      subject: params.subject,
      previewUrl: params.isSensitive && isProdEnv ? "" : params.previewUrl,
      error: errorMsg,
    };
  }

  try {
    const resend = new Resend(resendApiKey);
    const { data, error } = await resend.emails.send({
      from: resendFrom,
      to: [params.to],
      subject: params.subject,
      html: params.html,
      ...(params.text ? { text: params.text } : {}),
      ...(params.replyTo ? { replyTo: params.replyTo } : {}),
    });

    if (error) {
      console.error(
        `[RESEND-DISPATCH-ERROR] To: ${params.to} | Subject: ${params.subject} | Error: ${error.message}`
      );
      return {
        sent: false,
        simulated: false,
        subject: params.subject,
        previewUrl: params.isSensitive && isProdEnv ? "" : params.previewUrl,
        error: error.message,
      };
    }

    if (!isProdEnv && !params.isSensitive) {
      console.info(
        `[RESEND-DISPATCH] ID: ${data?.id || "ok"} -> ${params.to}: ${params.subject}`
      );
    }

    return {
      sent: true,
      simulated: false,
      subject: params.subject,
      previewUrl: params.isSensitive && isProdEnv ? "" : params.previewUrl,
      messageId: data?.id,
    };
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Error de red al enviar correo con Resend";
    console.error(
      `[RESEND-NETWORK-ERROR] To: ${params.to} | Subject: ${params.subject} | Error: ${msg}`
    );
    return {
      sent: false,
      simulated: false,
      subject: params.subject,
      previewUrl: params.isSensitive && isProdEnv ? "" : params.previewUrl,
      error: msg,
    };
  }
}
