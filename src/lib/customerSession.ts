import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { prisma } from "./prisma";
import { isHttpsRequest } from "./session";

export const CUSTOMER_COOKIE_NAME = "matacos_customer_token";

// 30 días de validez según SPEC-RF29
export const CUSTOMER_SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

const CUSTOMER_SECRET_STRING =
  process.env.CUSTOMER_JWT_SECRET ||
  "matacos_customer_jwt_secret_dev_2026_isolated_fallback!";

export const CUSTOMER_JWT_SECRET_KEY = new TextEncoder().encode(
  CUSTOMER_SECRET_STRING
);

export interface CustomerSessionPayload {
  customerId: string;
  email: string;
  name: string;
  role: "CUSTOMER"; // Marcador explícito de aislamiento frente a User interno
  sessionVersion?: number; // Revocación inmediata de sesiones activas tras cambio/reset de contraseña
  [key: string]: unknown;
}

// Almacenamiento en memoria de respaldo para suites de prueba CLI fuera de contexto HTTP de Next.js
let testContextCustomerToken: string | null = null;

export function setTestContextCustomerToken(token: string | null): void {
  testContextCustomerToken = token;
}

export function getTestContextCustomerToken(): string | null {
  return testContextCustomerToken;
}

/**
 * Firma y cifra un token JWT HS256 válido por 30 días para un cliente de la tienda online
 */
export async function encryptCustomerSession(
  payload: CustomerSessionPayload,
  expirationTime: string | number = "30d"
): Promise<string> {
  return new SignJWT({ ...payload, role: "CUSTOMER" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(expirationTime)
    .sign(CUSTOMER_JWT_SECRET_KEY);
}

/**
 * Descifra y verifica el token JWT de un cliente web
 */
export async function decryptCustomerSession(
  token: string
): Promise<CustomerSessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, CUSTOMER_JWT_SECRET_KEY, {
      algorithms: ["HS256"],
    });
    if (
      !payload ||
      typeof payload.customerId !== "string" ||
      payload.role !== "CUSTOMER"
    ) {
      return null;
    }
    return payload as unknown as CustomerSessionPayload;
  } catch {
    return null;
  }
}

/**
 * Establece la cookie HttpOnly `matacos_customer_token`
 */
export async function setCustomerSessionCookie(token: string): Promise<void> {
  testContextCustomerToken = token;
  try {
    const [cookieStore, secure] = await Promise.all([
      cookies(),
      isHttpsRequest(),
    ]);
    cookieStore.set(CUSTOMER_COOKIE_NAME, token, {
      httpOnly: true,
      secure,
      sameSite: "lax",
      path: "/",
      maxAge: CUSTOMER_SESSION_MAX_AGE_SECONDS,
    });
  } catch {
    // Ejecución desde CLI / scripts de test fuera de Next.js Request Context
  }
}

/**
 * Elimina la cookie `matacos_customer_token`
 */
export async function deleteCustomerSessionCookie(): Promise<void> {
  testContextCustomerToken = null;
  try {
    const [cookieStore, secure] = await Promise.all([
      cookies(),
      isHttpsRequest(),
    ]);
    cookieStore.set(CUSTOMER_COOKIE_NAME, "", {
      httpOnly: true,
      secure,
      sameSite: "lax",
      path: "/",
      maxAge: 0,
      expires: new Date(0),
    });
    cookieStore.delete(CUSTOMER_COOKIE_NAME);
  } catch {
    // Ejecución desde CLI / scripts de test fuera de Next.js Request Context
  }
}

/**
 * Obtiene la sesión activa del cliente web desde la cookie o desde el contexto de test,
 * validando contra la BD que la sesión no haya sido revocada (`sessionVersion`).
 */
export async function getCustomerSession(): Promise<CustomerSessionPayload | null> {
  let payload: CustomerSessionPayload | null = null;
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(CUSTOMER_COOKIE_NAME)?.value;
    if (token) {
      payload = await decryptCustomerSession(token);
    }
  } catch {
    // Fallback para scripts de prueba CLI
    if (testContextCustomerToken) {
      payload = await decryptCustomerSession(testContextCustomerToken);
    }
  }

  if (!payload) {
    return null;
  }

  try {
    const customer = await prisma.customer.findUnique({
      where: { id: payload.customerId },
      select: { sessionVersion: true },
    });

    if (!customer) {
      return null;
    }

    const tokenVersion =
      typeof payload.sessionVersion === "number" ? payload.sessionVersion : 0;

    if (customer.sessionVersion !== tokenVersion) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}
