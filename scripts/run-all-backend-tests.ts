/**
 * Runner Maestro de Pruebas de Backend — Matacos Deportes
 * Ejecuta de forma secuencial y estructurada todas las suites de prueba de backend:
 * 1. Generación de Códigos EAN-13 y Etiquetas Térmicas (RF-05)
 * 2. Actualización Porcentual de Precios y Políticas de Redondeo (RF-01.1)
 * 3. Alertas de Stock Mínimo y Productos Agotados (RF-06)
 * 4. Gestión Transaccional de Productos, Variantes y Baja Lógica (RF-01, RF-02)
 * 5. Control de Stock Dual, Movimientos Atómicos y Ventas (RF-03, CU-INV-03, CU-INV-04)
 * 6. Ingestión Masiva y Carga Progresiva de Inventario (RF-04, CU-INV-02)
 * 7. Botón Contextual de WhatsApp y Asistencia (RF-18)
 * 8. Transferencia Bancaria y Comprobantes de Pago (RF-17)
 * 9. Gestión y Publicación de Banners en Landing (RF-26)
 * 10. Descuentos Promocionales y Salvaguarda de Costos (RF-27)
 * 11. Landing Page de Alto Rendimiento y Caché ISR (RF-28)
 * 12. Portal de Clientes, Favoritos y Seguimiento Web (RF-29)
 */

import { execSync } from "child_process";

interface SuiteResult {
  name: string;
  rf: string;
  command: string;
  durationMs: number;
  success: boolean;
  output: string;
}

const SUITES = [
  {
    name: "Códigos de Barras EAN-13 y Formato de Etiquetas",
    rf: "RF-05 / CU-INV-06",
    script: "scripts/test-barcode-rf05.ts",
  },
  {
    name: "Actualización Porcentual Masiva y Redondeo",
    rf: "RF-01.1 / CU-INV-05",
    script: "scripts/test-price-update.ts",
  },
  {
    name: "Alertas de Stock Crítico y Reposición",
    rf: "RF-06 / CU-INV-08",
    script: "scripts/test-stock-alerts-rf.ts",
  },
  {
    name: "ABM de Productos, Variantes y Baja Lógica",
    rf: "RF-01, RF-02 / CU-INV-01",
    script: "scripts/test-product-actions.ts",
  },
  {
    name: "Control de Stock Dual, Movimientos y Ventas",
    rf: "RF-03 / CU-INV-03, CU-INV-04",
    script: "scripts/test-stock-and-sales.ts",
  },
  {
    name: "Ingestión Masiva y Carga Progresiva de Stock",
    rf: "RF-04 / CU-INV-02",
    script: "scripts/test-rf04-bulk-import.ts",
  },
  {
    name: "Botón Contextual de WhatsApp y Asistencia",
    rf: "RF-18",
    script: "scripts/test-rf18-whatsapp-contingency.ts",
  },
  {
    name: "Pasarela de Pagos Mercado Pago y Checkout",
    rf: "RF-16",
    script: "scripts/test-rf16-mercadopago-checkout.ts",
  },
  {
    name: "Transferencia Bancaria y Comprobantes de Pago",
    rf: "RF-17",
    script: "scripts/test-rf17-bank-transfer.ts",
  },
  {
    name: "Gestión y Publicación de Banners en Landing",
    rf: "RF-26",
    script: "scripts/test-rf26-banners.ts",
  },
  {
    name: "Descuentos Promocionales y Salvaguarda de Costos",
    rf: "RF-27",
    script: "scripts/test-rf27-promotional-discounts.ts",
  },
  {
    name: "Landing Page de Alto Rendimiento y Caché ISR",
    rf: "RF-28",
    script: "scripts/test-rf28-landing-page.ts",
  },
  {
    name: "Portal de Clientes, Favoritos y Seguimiento Web",
    rf: "RF-29",
    script: "scripts/test-rf29-customer-portal.ts",
  },
  {
    name: "Pantalla Gerencial de Reportes, Estadísticas y Ganancias",
    rf: "RF-24",
    script: "scripts/test-rf24-analytics.ts",
  },
  {
    name: "Retiro Integración Correo, Legados, Rótulo y Anulación RF-25",
    rf: "RF-19 (Parte 6) / RF-25",
    script: "scripts/test-rf19-cleanup-and-logistics.ts",
  },
  {
    name: "Catálogo Territorial Oficial (Georef 2.1)",
    rf: "RF-19 (S15/S16)",
    script: "scripts/test-rf19-georef-catalog.ts",
  },
  {
    name: "Esquema, Migración y Seed de Envíos Configurables",
    rf: "RF-19 (Parte 2)",
    script: "scripts/test-rf19-shipping-schema-seed.ts",
  },
  {
    name: "Arranque Productivo, Respaldo CSV Georef y Seed de Envíos",
    rf: "RF-19 (Parte 2b)",
    script: "scripts/test-rf19-shipping-bootstrap.ts",
  },
  {
    name: "ABM Administrativo de Métodos y Zonas de Envío",
    rf: "RF-19 (Parte 3a)",
    script: "scripts/test-rf19-shipping-admin.ts",
  },
  {
    name: "Cancelación Web desde PENDIENTE_VERIFICACION y Stock",
    rf: "RF-19 (Grupo 0)",
    script: "scripts/test-rf19-web-cancellation-stock.ts",
  },
  {
    name: "Cotización de Envíos y Validación de Destino Georef",
    rf: "RF-19 (Parte 4a-B)",
    script: "scripts/test-rf19-shipping-quote.ts",
  },
  {
    name: "Creación de Pedido RF-19, Snapshot y Totales MP",
    rf: "RF-19 (Parte 4a-C)",
    script: "scripts/test-rf19-shipping-checkout.ts",
  },
  {
    name: "Seguimiento Manual, Enlace con Plantilla y Transiciones",
    rf: "RF-19 (Parte 5 — S11)",
    script: "scripts/test-rf19-shipping-tracking.ts",
  },
  {
    name: "Recuperación de Contraseña de Clientes (Token, Cooldown y Sesiones)",
    rf: "RF-29 (Auth)",
    script: "scripts/test-customer-password-recovery.ts",
  },
];

async function main() {
  console.log("================================================================================");
  console.log("🚀 EJECUCIÓN MAESTRA DE PRUEBAS DE BACKEND — MATACOS DEPORTES");
  console.log("================================================================================\n");

  const results: SuiteResult[] = [];
  const globalStart = Date.now();

  for (let i = 0; i < SUITES.length; i++) {
    const suite = SUITES[i]!;
    console.log(`[${i + 1}/${SUITES.length}] Ejecutando: ${suite.name} (${suite.rf})...`);

    const start = Date.now();
    let success = false;
    let output = "";

    try {
      output = execSync(`pnpm tsx ${suite.script}`, {
        encoding: "utf-8",
        stdio: ["pipe", "pipe", "pipe"],
      });
      success = true;
      console.log(`   ✅ SUPERADO (${Date.now() - start} ms)\n`);
    } catch (error: unknown) {
      success = false;
      const errObj = error as { stdout?: Buffer; stderr?: Buffer; message?: string };
      output =
        errObj.stdout?.toString() ||
        errObj.stderr?.toString() ||
        errObj.message ||
        "Error en ejecución de suite";
      console.error(`   ❌ FALLÓ (${Date.now() - start} ms)\n`);
    }

    results.push({
      name: suite.name,
      rf: suite.rf,
      command: suite.script,
      durationMs: Date.now() - start,
      success,
      output,
    });
  }

  const globalDuration = Date.now() - globalStart;
  const passed = results.filter((r) => r.success).length;
  const failed = results.filter((r) => !r.success).length;

  console.log("================================================================================");
  console.log("📊 RESUMEN CONSOLIDADO DE PRUEBAS DE BACKEND");
  console.log("================================================================================");
  results.forEach((r, idx) => {
    const badge = r.success ? "✅ PASS" : "❌ FAIL";
    console.log(`${idx + 1}. [${badge}] ${r.rf.padEnd(20)} | ${r.name.padEnd(48)} (${r.durationMs} ms)`);
  });

  console.log("--------------------------------------------------------------------------------");
  console.log(`Total Suites: ${SUITES.length} | Aprobadas: ${passed} | Fallidas: ${failed} | Tiempo Total: ${(globalDuration / 1000).toFixed(2)}s`);
  console.log("================================================================================\n");

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Error fatal en el runner maestro:", err);
  process.exit(1);
});
