# [RF-19] Gestión de Opciones de Envío y Tarifas Logísticas

> **Estado:** `Implementada` (Q1 a Q9 resueltas, slices 1 a 6 completados). Detalle completo y criterios de aceptación en [`SPEC-RF19-ENVIOS-CONFIGURABLES.md`](./SPEC-RF19-ENVIOS-CONFIGURABLES.md). Reemplaza el enfoque anterior de métodos hardcodeados y la integración API con Correo Argentino (el comercio puede seguir usando Correo Argentino como transportista configurando un método propio con `trackingUrlTemplate` manual).

## 1. Descripción y Objetivo
Permite que el **administrador de Matacos Deportes** defina por sí mismo las opciones de envío de la tienda online, al estilo de los "Envíos Personalizados" de Tiendanube, sin depender de APIs de transportistas ni de cambios en el código:

1. **Métodos de envío configurables (`ShippingMethod`):** nombre visible en el checkout, descripción, orden, estado activo, tipo `DOMICILIO` o `RETIRO`, **precio único**, demora estimada y URL de seguimiento opcional.
2. **Zonas de disponibilidad:** por método, el admin elige `TODO_EL_PAIS`, o `PROVINCIA_LOCALIDAD` (provincias y localidades elegidas del **catálogo oficial Georef**, por ID; una entrada "Toda la provincia" puede **excluir localidades**, ej. "Interior de Formosa" = Formosa excepto Formosa capital, Q9). Si varios métodos aplican al mismo destino, el comprador elige entre todos. No hay zonas por código postal: Georef no provee CP y no existe fuente oficial que los vincule con una localidad (Q8). Las zonas solo definen *dónde se ofrece* el método; para otro precio se crea otro método. El **CP** es un dato de entrega obligatorio solo para `DOMICILIO`, validado por formato, que el comprador ingresa bajo su responsabilidad.
3. **Reglas por monto:** monto mínimo / máximo del pedido para ofrecer el método y **envío gratis desde un monto**, comparados contra el subtotal **después de descuentos** y sin envío.
4. **Retiro en el local:** los métodos `RETIRO` muestran la dirección y horarios del único punto de retiro, el local (Saavedra 241, Formosa Capital), tomados de `StoreSetting`. Usan los estados existentes `PENDIENTE` → `EN_PREPARACION` → `LISTO_RETIRO` → `ENTREGADO`; no se agregan estados nuevos.
5. **Seguimiento manual:** el admin carga el código de seguimiento al despachar; si el método define una plantilla (`{codigo}`), el cliente recibe un enlace directo.

El costo se **calcula siempre en el servidor** y la orden guarda un **snapshot inmutable** (método, nombre, precio cobrado, envío gratis aplicado, zona), por lo que editar o desactivar un método no altera órdenes pasadas. Se **elimina del alcance** la integración con la API de Correo Argentino.

---

## 2. Tecnologías, Herramientas y Librerías

- **API Georef (datos.gob.ar, v2.1):** fuente oficial de provincias y localidades con IDs estables, descargada con un script `pnpm` a tablas locales; el checkout nunca la consulta en vivo.
- **Zod:** validación de los payloads del ABM de envíos y del checkout (precio ≥ 0, `min ≤ max`, formato del CP: 4 dígitos o CPA, solo en `DOMICILIO`).
- **Next.js 15 (Server Actions):** ABM de métodos y cálculo de disponibilidad y precio por provincia y localidad.
- **PostgreSQL 16 & Prisma ORM 6:** nuevas entidades `ShippingMethod`, `ShippingZoneEntry` y columnas de snapshot en `Sale`.
- **RBAC (RF-23):** permiso atómico `ecommerce.envios_configurar`.
- **`formatCurrency`:** importes en ARS (`$ 45.000,00`); fechas en `America/Argentina/Buenos_Aires`.

---

## 3. Archivos Involucrados en el Requerimiento (implementados)

- Catálogo territorial (`GeorefProvince`, `GeorefLocality`), `src/server/services/georefSyncService.ts` y script `pnpm georef:sync` (idempotente, baja lógica).
- `prisma/schema.prisma`, migraciones aditivas y `src/server/services/shippingSeedService.ts` (seed de "Retiro en local" y "Cadetería Formosa Capital").
- `src/schemas/shippingConfig.ts`, `src/schemas/ecommerce.ts` y `src/schemas/webOrders.ts`: esquemas Zod del ABM, cotización, checkout (`shippingMethodId`), seguimiento manual y transiciones.
- `src/server/services/shippingConfigService.ts`, `src/server/actions/shippingConfigActions.ts`, `src/server/actions/ecommerce/shippingQuoteActions.ts`, `src/server/services/checkoutOrderService.ts` y `src/server/actions/ecommerce/webOrdersActions.ts`.
- `src/components/ecommerce/checkout/ShippingMethodSelector.tsx` y `PostalCodeShippingCalculator.tsx`: listado dinámico de métodos disponibles ("Gratis" o precio) y calculadora por provincia + localidad.
- Dashboard: `src/components/dashboard/ShippingMethodsManagementView.tsx` (pestaña **Envíos**, permiso `ecommerce.envios_configurar`) y seguimiento manual en `WebOrderDetailModal.tsx`.
- `src/lib/emailService.ts`, `src/server/services/shippingLabelService.ts` y `src/app/api/shipping/labels/[orderId]/route.ts`: enlace de seguimiento por plantilla `{codigo}` y rótulo imprimible adaptado a RF-19 y pedidos históricos.
- Retirados (slice 6): `correoArgentinoService.ts`, `shippingActions.ts`, `CheckoutView.tsx`, `src/schemas/shipping.ts` y `updateCadeteriaCostAction`.
- Pruebas: suites `scripts/test-rf19-*.ts` registradas en `scripts/run-all-backend-tests.ts`.

> Implementación entregada en 6 slices incrementales (el catálogo territorial es el slice 1); ver SPEC sección 7. El `DROP COLUMN` de `StoreSetting.cadeteriaCost` queda diferido a la próxima entrega tras ejecutar el seed inicial en producción.

---

## 4. Flujo de Datos y Control

```mermaid
flowchart TD
    A[Admin crea/edita ShippingMethod] --> B[Zod + permiso ecommerce.envios_configurar]
    B --> C[(PostgreSQL)]
    D[Comprador elige provincia y localidad del catálogo] --> D2{¿Provincia y localidad válidas y consistentes?}
    D2 -->|No| D3[Rechazo con mensaje; nada se guarda]
    D2 -->|Sí| F{¿Activo, zona OK y subtotal entre min y max?}
    F -->|No| G[No se ofrece el método]
    F -->|Sí| H{¿Subtotal >= envío gratis desde?}
    H -->|Sí| I[Muestra: Gratis]
    H -->|No| J[Muestra: precio del método]
    I --> K[Confirma orden: servidor recalcula y guarda snapshot en Sale]
    J --> K
    K --> L[Admin despacha: carga código de seguimiento y cambia estado]
    L --> M[Cliente ve enlace según trackingUrlTemplate]
```

### Detalle del Flujo de Control
1. **Disponibilidad:** un método se ofrece solo si está activo, el destino coincide con su zona (solo ID de localidad/provincia del catálogo; el CP nunca se usa) y el subtotal (después de descuentos, sin envío) está dentro del rango mín./máx.
2. **CP:** para métodos `DOMICILIO` se exige y se valida solo por formato (4 dígitos o CPA), se normaliza y se guarda en la orden; no se exige para `RETIRO`.
3. **Precio:** nunca se confía en el valor enviado por el cliente; se recalcula en el servidor con la configuración vigente.
4. **Inmutabilidad:** los métodos con órdenes se desactivan, no se eliminan.
5. **Seguimiento:** el código se carga a mano; los estados de `ShippingStatus` los cambia el admin.

---

## 5. Pruebas y Validación (QA)

1. **Paso 1 (Localidad incluida):** método "Moto Formosa" `$ 2.500,00` con zona localidad `Formosa` (ID `34014020`); elegir provincia `Formosa` y localidad `Formosa` con carrito de `$ 30.000,00` → se ofrece a `$ 2.500,00`.
2. **Paso 2 (Localidad excluida):** elegir localidad `Clorinda` (ID `34049010`) → no se ofrece.
3. **Paso 3 (Monto mínimo):** con mínimo de `$ 10.000,00`, carrito de `$ 9.999,00` → no se ofrece.
4. **Paso 4 (Envío gratis):** con envío gratis desde `$ 80.000,00`, subtotal de `$ 80.000,00` → "Gratis", `shippingCost = 0`. Con productos por `$ 85.000,00` y un descuento de `$ 10.000,00` (subtotal `$ 75.000,00`) se cobra el envío.
5. **Paso 5 (Snapshot):** crear una orden y luego cambiar el precio del método → la orden conserva el precio original.
6. **Paso 6 (Seguimiento):** cargar código y verificar el enlace generado con la plantilla `{codigo}`.
7. **Paso 7 (Localidad válida):** elegir provincia `Formosa` y localidad `Clorinda` → se acepta; una localidad de otra provincia → se rechaza con "La localidad seleccionada no pertenece a la provincia elegida." y no se guarda nada.
8. **Paso 8 (Zona por localidad):** método zonificado a la localidad `Formosa` → se ofrece para `Formosa` y no para `Clorinda`.
9. **Paso 9 (Catálogo):** re-ejecutar `pnpm georef:sync` → sin filas duplicadas y sin borrar localidades referenciadas por zonas u órdenes. Regla del CP: la coherencia CP ↔ localidad no se verifica; el CP nunca decide disponibilidad ni precio, solo se valida por formato en `DOMICILIO` y se guarda para el rótulo y la entrega.
10. **Paso 10 (Provincia excepto localidades):** método "Envío interior de Formosa" `$ 6.000,00` = toda la provincia `Formosa` excepto la localidad `Formosa`, y "Cadetería Formosa Capital" `$ 2.500,00` (localidad `Formosa`) → en `Clorinda` se ve el primero; en `Formosa` solo el segundo. Excluir una localidad de otra provincia (ej. de Chaco) → se rechaza con "La localidad excluida no pertenece a la provincia de la entrada." y no se guarda nada; incluir y excluir la misma localidad en un método también se rechaza.
11. **Resultado Esperado:** cálculo siempre server-side, órdenes históricas intactas y migración sin pérdida de datos de envío. Criterios completos en la SPEC (sección 8).
