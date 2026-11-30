import crypto from "crypto";
import { prisma } from "../src/lib/prisma";
import {
  decryptCustomerSession,
  getCustomerSession,
  setTestContextCustomerToken,
} from "../src/lib/customerSession";
import { buildCustomerPasswordResetEmail } from "../src/lib/emailService";
import {
  loginCustomerAction,
  registerCustomerAction,
} from "../src/server/actions/ecommerce/customerActions";
import {
  requestCustomerPasswordResetAction,
  resetCustomerPasswordAction,
  validateCustomerPasswordResetTokenAction,
} from "../src/server/actions/ecommerce/customerPasswordResetActions";
import {
  GENERIC_FORGOT_PASSWORD_MESSAGE,
  PASSWORD_RESET_TOKEN_TTL_MINUTES,
  hashResetToken,
  maskEmailAddress,
  requestCustomerPasswordReset,
  resetCustomerPassword,
} from "../src/server/services/customerPasswordResetService";

async function runPasswordRecoveryTests() {
  // Asegurar que la suite nunca envíe correos reales por Resend
  process.env.RESEND_API_KEY = "";

  console.log("=====================================================================");
  console.log("🧪 TEST SUITE: Recuperación de Contraseña de Clientes (E-commerce)");
  console.log("=====================================================================\n");

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, testName: string, detail?: string) {
    if (condition) {
      console.log(`  ✅ [PASS] ${testName}`);
      passed++;
    } else {
      console.error(`  ❌ [FAIL] ${testName}`);
      if (detail) console.error(`     Detalle: ${detail}`);
      failed++;
    }
  }

  const runId = Date.now().toString();
  const standardEmail = `test-pwreset-${runId}@matacos.test`;
  const standardName = `Lucía <Test> & "Pérez"`;
  const nonExistentEmail = `no-existe-jamas-${runId}@matacos.test`;
  const googleEmail = `test-pwreset-google-${runId}@matacos.test`;
  const googleId = `google_test_${runId}`;

  const createdCustomerIds: string[] = [];
  const createdEmails: string[] = [standardEmail, googleEmail];

  try {
    // ------------------------------------------------------------------------
    // 1. Solicitud estándar, persistencia segura de hash y plantilla de email
    // ------------------------------------------------------------------------
    console.log("🔹 1. Solicitud estándar, hash SHA-256 en DB y plantilla de correo");

    const regRes = await registerCustomerAction({
      name: standardName,
      email: standardEmail,
      password: "ClaveVieja123",
      acceptedTerms: true,
      acceptedPrivacy: true,
    });

    assert(
      regRes.success && Boolean(regRes.data?.customer.id),
      "registerCustomerAction() crea cliente estándar para la suite",
      regRes.error
    );

    if (!regRes.data?.customer.id) {
      throw new Error("No se pudo crear el cliente estándar para continuar la suite");
    }

    const standardCustomerId = regRes.data.customer.id;
    createdCustomerIds.push(standardCustomerId);

    const reqBefore = Date.now();
    const requestRes = await requestCustomerPasswordReset(standardEmail);

    assert(
      requestRes.dispatched === true &&
        requestRes.simulated === true &&
        requestRes.message === GENERIC_FORGOT_PASSWORD_MESSAGE,
      "requestCustomerPasswordReset() despacha simulación limpia con mensaje genérico"
    );

    const rawToken = requestRes.rawToken;
    assert(
      typeof rawToken === "string" && rawToken.length >= 32,
      "requestCustomerPasswordReset() retorna rawToken en entorno de pruebas"
    );

    if (!rawToken) {
      throw new Error("No se recibió rawToken en entorno no productivo");
    }

    const expectedHash = hashResetToken(rawToken);
    const dbTokens = await prisma.customerPasswordResetToken.findMany({
      where: { customerId: standardCustomerId },
    });

    assert(
      dbTokens.length === 1,
      "Persiste exactamente un registro en CustomerPasswordResetToken"
    );

    const firstToken = dbTokens[0];
    const diffMinutes = firstToken
      ? (firstToken.expiresAt.getTime() - reqBefore) / 60_000
      : -1;

    assert(
      Boolean(firstToken) &&
        firstToken!.tokenHash === expectedHash &&
        firstToken!.tokenHash !== rawToken &&
        firstToken!.usedAt === null,
      "DB almacena únicamente el hash SHA-256 (nunca el token en claro) con usedAt = null"
    );

    assert(
      diffMinutes >= PASSWORD_RESET_TOKEN_TTL_MINUTES - 2 &&
        diffMinutes <= PASSWORD_RESET_TOKEN_TTL_MINUTES + 2,
      `expiresAt se configura a ~${PASSWORD_RESET_TOKEN_TTL_MINUTES} minutos en el futuro`,
      `Diferencia observada: ${diffMinutes.toFixed(2)} min`
    );

    const sampleResetUrl = `https://matacosdeportes.com/cuenta/restablecer?token=${rawToken}`;
    const builtEmail = buildCustomerPasswordResetEmail(
      {
        to: standardEmail,
        customerName: standardName,
        resetUrl: sampleResetUrl,
        expiresInMinutes: PASSWORD_RESET_TOKEN_TTL_MINUTES,
      },
      {
        storeName: "Matacos Deportes",
        storeAddress: "Saavedra 241",
        storeCity: "Formosa Capital",
        storePostalCode: "3600",
        businessHours: "Lunes a Sábado de 08:30 a 12:30 y de 16:30 a 20:30 hs",
        contactEmail: "ventas@matacosdeportes.com",
        whatsappNumber: "5493704287158",
      }
    );

    const escapedCustomerName = "Lucía &lt;Test&gt; &amp; &quot;Pérez&quot;";
    const hasClockEmoji =
      builtEmail.html.includes("⏱") ||
      builtEmail.html.includes("⏰") ||
      builtEmail.html.includes("🕒") ||
      builtEmail.text.includes("⏱") ||
      builtEmail.text.includes("⏰") ||
      builtEmail.text.includes("🕒");

    assert(
      builtEmail.subject.includes("Restablecé tu contraseña"),
      "Asunto del correo incluye 'Restablecé tu contraseña'"
    );
    assert(
      builtEmail.html.includes(escapedCustomerName) &&
        !builtEmail.html.includes("<Test>"),
      "HTML escapa correctamente el nombre del cliente contra inyección HTML"
    );
    assert(
      builtEmail.html.includes(sampleResetUrl) &&
        builtEmail.html.includes("30 minutos") &&
        builtEmail.html.includes("#06241d") &&
        builtEmail.html.includes("#00D615") &&
        builtEmail.html.includes("https://wa.me/5493704287158"),
      "HTML contiene enlace de reset, '30 minutos', paleta corporativa (#06241d, #00D615) y enlace de WhatsApp"
    );
    assert(
      !hasClockEmoji,
      "Plantilla de correo (HTML y texto) no contiene emojis de reloj (⏱, ⏰, 🕒)"
    );
    assert(
      builtEmail.text.includes(sampleResetUrl) &&
        builtEmail.text.includes("30 minutos"),
      "Versión texto plano incluye enlace de reset y '30 minutos'"
    );

    // ------------------------------------------------------------------------
    // 2. Anti-enumeración para correo inexistente
    // ------------------------------------------------------------------------
    console.log("\n🔹 2. Protección anti-enumeración para correos inexistentes");

    const tokenCountBefore = await prisma.customerPasswordResetToken.count();
    const nonExistentRes = await requestCustomerPasswordResetAction({
      email: nonExistentEmail,
    });
    const tokenCountAfter = await prisma.customerPasswordResetToken.count();

    assert(
      nonExistentRes.success === true &&
        nonExistentRes.message === GENERIC_FORGOT_PASSWORD_MESSAGE,
      "requestCustomerPasswordResetAction() devuelve respuesta genérica exitosa para email inexistente"
    );
    assert(
      tokenCountAfter === tokenCountBefore,
      "No crea ningún registro de token para un correo inexistente"
    );

    // ------------------------------------------------------------------------
    // 3. Cooldown anti-abuso (60 segundos)
    // ------------------------------------------------------------------------
    console.log("\n🔹 3. Cooldown anti-abuso de 60 segundos");

    const cooldownRes = await requestCustomerPasswordReset(standardEmail);
    const activeTokensAfterCooldown =
      await prisma.customerPasswordResetToken.findMany({
        where: { customerId: standardCustomerId, usedAt: null },
      });

    assert(
      cooldownRes.rateLimited === true &&
        cooldownRes.dispatched === false &&
        cooldownRes.rawToken === undefined,
      "Solicitud inmediata dentro de 60s responde rateLimited = true y dispatched = false"
    );
    assert(
      activeTokensAfterCooldown.length === 1 &&
        activeTokensAfterCooldown[0]?.tokenHash === expectedHash,
      "Mantiene intacto el único token activo previo en DB durante el cooldown"
    );

    // ------------------------------------------------------------------------
    // 4. Invalidación inmediata de sesión (sessionVersion) + flujo completo
    // ------------------------------------------------------------------------
    console.log("\n🔹 4. Flujo completo de reset e invalidación inmediata de sesiones JWT");

    const oldLoginRes = await loginCustomerAction({
      email: standardEmail,
      password: "ClaveVieja123",
    });

    assert(
      oldLoginRes.success && Boolean(oldLoginRes.data?.token),
      "loginCustomerAction() autentica con la contraseña anterior",
      oldLoginRes.error
    );

    const oldSessionToken = oldLoginRes.data!.token;
    const oldJwtPayload = await decryptCustomerSession(oldSessionToken);
    setTestContextCustomerToken(oldSessionToken);
    const sessionBeforeReset = await getCustomerSession();

    assert(
      oldJwtPayload?.sessionVersion === 0 &&
        sessionBeforeReset !== null &&
        sessionBeforeReset.customerId === standardCustomerId,
      "JWT previo posee sessionVersion = 0 y getCustomerSession() lo reconoce activo"
    );

    const validateRes = await validateCustomerPasswordResetTokenAction(rawToken);
    assert(
      validateRes.valid === true &&
        validateRes.maskedEmail === maskEmailAddress(standardEmail),
      "validateCustomerPasswordResetTokenAction() valida token activo y devuelve email enmascarado"
    );

    const resetRes = await resetCustomerPasswordAction({
      token: rawToken,
      newPassword: "NuevaClave456",
      confirmPassword: "NuevaClave456",
    });

    assert(
      resetRes.success === true,
      "resetCustomerPasswordAction() actualiza contraseña exitosamente",
      resetRes.error
    );

    // Restaurar explícitamente el JWT anterior para comprobar revocación inmediata vía sessionVersion
    setTestContextCustomerToken(oldSessionToken);
    const sessionAfterReset = await getCustomerSession();

    assert(
      sessionAfterReset === null,
      "Sesión JWT previa (sessionVersion: 0) queda revocada INMEDIATAMENTE tras el reset"
    );

    const oldPasswordRetry = await loginCustomerAction({
      email: standardEmail,
      password: "ClaveVieja123",
    });

    assert(
      oldPasswordRetry.success === false,
      "La contraseña anterior deja de funcionar en loginCustomerAction()"
    );

    const newPasswordLogin = await loginCustomerAction({
      email: standardEmail,
      password: "NuevaClave456",
    });

    assert(
      newPasswordLogin.success === true && Boolean(newPasswordLogin.data?.token),
      "loginCustomerAction() funciona correctamente con la nueva contraseña",
      newPasswordLogin.error
    );

    const newSessionToken = newPasswordLogin.data!.token;
    const newJwtPayload = await decryptCustomerSession(newSessionToken);
    setTestContextCustomerToken(newSessionToken);
    const newActiveSession = await getCustomerSession();

    assert(
      newJwtPayload?.sessionVersion === 1 &&
        newActiveSession !== null &&
        newActiveSession.sessionVersion === 1,
      "Nuevo JWT emitido posee sessionVersion = 1 y es aceptado por getCustomerSession()"
    );

    // ------------------------------------------------------------------------
    // 5. Token de un solo uso y protección contra replay concurrente
    // ------------------------------------------------------------------------
    console.log("\n🔹 5. Protección de un solo uso y carrera concurrente (Promise.all)");

    const reuseValidate = await validateCustomerPasswordResetTokenAction(rawToken);
    assert(
      !reuseValidate.valid && reuseValidate.reason === "USED",
      "validateCustomerPasswordResetTokenAction() rechaza token ya consumido con reason = 'USED'"
    );

    const reuseReset = await resetCustomerPasswordAction({
      token: rawToken,
      newPassword: "OtraClave789",
      confirmPassword: "OtraClave789",
    });
    assert(
      !reuseReset.success && reuseReset.reason === "USED",
      "resetCustomerPasswordAction() rechaza reutilización de token con reason = 'USED'"
    );

    // Retroceder createdAt (> 61s) para sortear el cooldown y emitir un token fresco
    await prisma.customerPasswordResetToken.updateMany({
      where: { customerId: standardCustomerId },
      data: { createdAt: new Date(Date.now() - 65_000) },
    });

    const concurrentReq = await requestCustomerPasswordReset(standardEmail);
    assert(
      concurrentReq.dispatched === true && Boolean(concurrentReq.rawToken),
      "Emite token fresco tras expirar ventana de cooldown"
    );

    const concurrentToken = concurrentReq.rawToken!;
    const [raceA, raceB] = await Promise.all([
      resetCustomerPassword(concurrentToken, "ClaveA123"),
      resetCustomerPassword(concurrentToken, "ClaveB456"),
    ]);

    const raceWinners = [raceA, raceB].filter((r) => r.success);
    const raceLosers = [raceA, raceB].filter((r) => !r.success);

    assert(
      raceWinners.length === 1 &&
        raceLosers.length === 1 &&
        raceLosers[0]?.reason === "USED",
      "Ante dos envíos concurrentes con el mismo token, exactamente uno gana y el otro falla (USED)",
      `Resultados: A=${JSON.stringify(raceA)} | B=${JSON.stringify(raceB)}`
    );

    // ------------------------------------------------------------------------
    // 6. Rechazo de token expirado
    // ------------------------------------------------------------------------
    console.log("\n🔹 6. Rechazo de tokens expirados");

    const rawExpiredToken = crypto.randomBytes(32).toString("hex");
    await prisma.customerPasswordResetToken.create({
      data: {
        customerId: standardCustomerId,
        tokenHash: hashResetToken(rawExpiredToken),
        expiresAt: new Date(Date.now() - 60_000),
        usedAt: null,
      },
    });

    const expiredValidate =
      await validateCustomerPasswordResetTokenAction(rawExpiredToken);
    assert(
      !expiredValidate.valid && expiredValidate.reason === "EXPIRED",
      "validateCustomerPasswordResetTokenAction() rechaza token expirado con reason = 'EXPIRED'"
    );

    const expiredReset = await resetCustomerPasswordAction({
      token: rawExpiredToken,
      newPassword: "ClaveExpirada1",
      confirmPassword: "ClaveExpirada1",
    });
    assert(
      !expiredReset.success && expiredReset.reason === "EXPIRED",
      "resetCustomerPasswordAction() rechaza token expirado con reason = 'EXPIRED'"
    );

    // ------------------------------------------------------------------------
    // 7. Cliente creado solo con Google -> configuración de acceso híbrido
    // ------------------------------------------------------------------------
    console.log("\n🔹 7. Cuenta creada solo con Google habilita acceso híbrido tras reset");

    const googleCustomer = await prisma.customer.create({
      data: {
        email: googleEmail,
        name: "Sofía Google",
        googleId,
        password: null,
      },
    });
    createdCustomerIds.push(googleCustomer.id);

    const googleLoginBefore = await loginCustomerAction({
      email: googleEmail,
      password: "IntentoSinPassword1",
    });

    assert(
      !googleLoginBefore.success &&
        Boolean(googleLoginBefore.error?.includes("Continuar con Google")) &&
        Boolean(googleLoginBefore.error?.includes("¿Olvidaste tu contraseña?")),
      "loginCustomerAction() guía a clientes Google-only hacia 'Continuar con Google' o '¿Olvidaste tu contraseña?'",
      googleLoginBefore.error
    );

    const googleResetReq = await requestCustomerPasswordReset(googleEmail);
    assert(
      googleResetReq.dispatched === true && Boolean(googleResetReq.rawToken),
      "Permite solicitar recuperación de contraseña para una cuenta Google-only"
    );

    const googleResetRes = await resetCustomerPasswordAction({
      token: googleResetReq.rawToken!,
      newPassword: "HybridPass789",
      confirmPassword: "HybridPass789",
    });
    assert(
      googleResetRes.success === true,
      "resetCustomerPasswordAction() establece contraseña para cuenta Google-only",
      googleResetRes.error
    );

    const refreshedGoogleCustomer = await prisma.customer.findUnique({
      where: { id: googleCustomer.id },
      select: { googleId: true, password: true, sessionVersion: true },
    });

    assert(
      refreshedGoogleCustomer?.googleId === googleId &&
        Boolean(refreshedGoogleCustomer?.password) &&
        refreshedGoogleCustomer?.sessionVersion === 1,
      "Preserva googleId intacto al agregar contraseña e incrementa sessionVersion"
    );

    const googleLoginAfter = await loginCustomerAction({
      email: googleEmail,
      password: "HybridPass789",
    });

    assert(
      googleLoginAfter.success === true &&
        googleLoginAfter.data?.customer.hasPassword === true &&
        googleLoginAfter.data?.customer.isGoogleLinked === true,
      "Cliente Google-only inicia sesión exitosamente con su nueva contraseña manteniendo vínculo Google",
      googleLoginAfter.error
    );

    console.log("\n=====================================================================");
    console.log(
      `📊 RESULTADO FINAL RECUPERACIÓN DE CONTRASEÑA: ${passed} pruebas superadas, ${failed} fallidas.`
    );
    console.log("=====================================================================\n");

    if (failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    setTestContextCustomerToken(null);

    await prisma.legalConsentLog
      .deleteMany({
        where: {
          OR: [
            { email: { in: createdEmails } },
            ...(createdCustomerIds.length > 0
              ? [{ customerId: { in: createdCustomerIds } }]
              : []),
          ],
        },
      })
      .catch(() => {});

    if (createdCustomerIds.length > 0) {
      await prisma.customer
        .deleteMany({
          where: { id: { in: createdCustomerIds } },
        })
        .catch(() => {});
    }

    await prisma.$disconnect();
  }
}

runPasswordRecoveryTests().catch((err) => {
  console.error("Error fatal en test-customer-password-recovery:", err);
  process.exit(1);
});
