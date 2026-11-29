# Especificación Técnica (spec.md)
## Requerimientos: Envíos Configurables por el Administrador (estilo "Envíos Personalizados" de Tiendanube) — RF-19

**Proyecto:** Sistema Integral de Gestión, POS Offline y E-commerce — Matacos Deportes  
**Cliente:** Matacos Deportes (Saavedra 241, Formosa Capital, Argentina)  
**Institución:** Universidad de la Cuenca del Plata — Práctica Profesional Supervisada I (PPS I)  
**Estado:** `Implementada` (slices 1 a 6 completados; Q1 a Q9 resueltas, ver sección 10)  
**Reemplaza a:** [`SPEC-RF19-RF25-LOGISTICA-ENVIOS-CORREO-ARGENTINO.md`](./SPEC-RF19-RF25-LOGISTICA-ENVIOS-CORREO-ARGENTINO.md) (en lo referido a envíos)  
**Requerimiento resumido:** [`RF-19_Gestion_Opciones_Envio_Logistica.md`](./RF-19_Gestion_Opciones_Envio_Logistica.md)  

---

## 1. Problem Statement y decisión de enfoque

Hoy las modalidades de envío están **hardcodeadas** en código (`RETIRO_LOCAL`, `CADETERIA_FORMOSA`, `CORREO_ARGENTINO_DOMICILIO`, `CORREO_ARGENTINO_SUCURSAL`), con costos fijos y la regla "cadetería solo para CP 3600" escrita a mano (que esta SPEC reemplaza por una zona por localidad oficial). Cualquier cambio de precio o de zona exige tocar código.

**Decisión del cliente:** abandonar la integración con la API de Correo Argentino. Integrarla "a full" requiere un convenio y credenciales que el correo suele no otorgar ni responder. La única alternativa viable es que **el administrador defina sus propios envíos** ("Envíos Personalizados"): nombre, precio, zona y reglas, sin depender de ningún transportista.

### Investigación de referencia (Tiendanube)
- [Cómo ofrecer otros envíos o entregas personalizadas](https://ayuda.tiendanube.com/es_AR/122892-envios-personalizados/como-ofrecer-otros-envios-o-entregas-personalizadas): el comerciante define el **nombre** que ve el comprador en el checkout, el **costo** y las **zonas** (tipo "Por país, estado o ciudad").
- [Cómo limitar mis envíos por código postal](https://ayuda.tiendanube.com/como-limitar-mis-envios-por-codigo-postal-en-tiendanube): Tiendanube permite limitar por código postal. *Referencia descartada para Matacos: no existe fuente oficial que vincule un CP con una localidad, por lo que las zonas se definen solo por provincia/localidad oficiales (Q8).*
- [Cómo limitar mis opciones de envío por zona, producto, peso o monto](https://ayuda.tiendanube.com/es_ES/122809-informacion/como-limitar-mis-opciones-de-envio-por-zona-producto-peso-o-monto): límites por zona, producto, peso o monto del pedido.
- [Cómo agregar un local o punto de retiro](https://ayuda.tiendanube.com/es_AR/locales-y-puntos-de-retiro/como-agregar-un-local-o-punto-de-retiro-en-mi-tienda): los puntos de retiro son una **entidad separada** del envío, con estados propios ("En traslado" / "Listo para retirar"). *Referencia descartada para Matacos: hay un único punto de retiro (el local) y no se agregan estados nuevos (ver Q2 y Q5 resueltas).*

### Alcance adoptado (decisiones del cliente)
| # | Decisión |
|---|----------|
| 1 | Se elimina del alcance la integración con Correo Argentino; todo envío es un método configurable. |
| 2 | Zona por método: **todo el país** o **provincia/localidad oficiales** (por ID de Georef; inclusión, más **exclusión de localidades dentro de una entrada "Toda la provincia"**, Q9); el admin elige el modo por método. Sin zonas por código postal (Q8, reemplaza la decisión anterior "Ambas opciones"). |
| 3 | Reglas de precio: **envío gratis desde un monto** y **monto mínimo / máximo del pedido**. |
| 4 | **Un precio único por método**. Las zonas solo definen *disponibilidad*; para cobrar distinto en otra zona se crea otro método. |
| 5 | Seguimiento **manual**: el admin carga el código al despachar; el método puede tener una plantilla de URL de rastreo; los estados logísticos los cambia el admin. |
| 6 | Entregable: reescribir RF-19 + esta SPEC. |
| 7 | Las provincias y localidades de las zonas y del checkout salen de un **catálogo territorial oficial** (API Georef), no de texto libre (Q7). |

### Fuente oficial de unidades territoriales (Georef)
La **API Georef** (Servicio de Normalización de Direcciones y Unidades Territoriales de Argentina, datos.gob.ar; datos de IGN, BAHRA e INDEC) es la referencia oficial de nombres y códigos de provincias, departamentos, municipios y localidades, cada uno con un **ID oficial estable**. Permite además la **descarga de la base completa** en CSV, JSON, GeoJSON y NDJSON.
- Versión: la v1.0 será discontinuada y reemplazada por **Georef 2.1**; se usa `https://apis.datos.gob.ar/georef/api/v2.1` (verificado: `…/v2.1/provincias.csv` y `…/v2.1/localidades.csv` responden la descarga completa; la página de descargas todavía muestra ejemplos con `v2.0`).
- Descargas usadas: `https://apis.datos.gob.ar/georef/api/v2.1/provincias.csv` y `…/localidades.csv`. Campos relevantes de localidades: `id` (8 dígitos, ej. `34049010`), `nombre`, `categoria`, `departamento_id`, `departamento_nombre`, `provincia_id` (2 dígitos, ej. `34`), `provincia_nombre`. Provincias: `id`, `nombre`, `nombre_completo`, `iso_id`.
- Fuentes consultadas: <https://www.argentina.gob.ar/georef>, <https://www.argentina.gob.ar/georef/descarga-de-la-base-completa>, <https://georef.argentina.apidocs.ar> (recurso `Listados completos`).
- **Georef NO provee códigos postales** (issue #47 de `datosgobar/georef-ar-api`). El CPA pertenece a Correo Argentino, que no ofrece una API pública gratuita, y los datasets no oficiales (ej. `OpenDataCordoba/codigo-postal-argentino`, que se define a sí mismo como "no oficial") **no se usan**. Por eso **ninguna decisión de disponibilidad ni de precio depende del CP**: las zonas usan solo los IDs de provincia/localidad del catálogo y el CP es un dato de entrega validado únicamente por formato (S19, Q8).

---

## 2. Requerimientos

### S1 — Entidad `ShippingMethod` (ABM del administrador)
El administrador puede crear, editar, activar/desactivar y ordenar métodos de envío desde el dashboard. Cada método tiene: `name` (visible en el checkout), `description`, `active`, `displayOrder`, `type` (`DOMICILIO` | `RETIRO`), `price` (único), `estimatedDaysMin` / `estimatedDaysMax`, `minOrderAmount?`, `maxOrderAmount?`, `freeShippingFromAmount?`, `trackingUrlTemplate?`, `zoneMode` y sus entradas de zona.

### S2 — Tipo y dirección requerida
`requiresAddress` se **deriva** del tipo: `DOMICILIO` exige calle, altura, localidad, provincia y CP; `RETIRO` no exige dirección del comprador y muestra la dirección y horarios del propio local (Saavedra 241, Formosa Capital), tomados de la configuración de tienda existente (`StoreSetting.storeAddress`, `storeCity`, `storePostalCode`, `businessHours`; ver S4).

### S3 — Modos de zona
`zoneMode` ∈ `TODO_EL_PAIS` (sin restricción) o `PROVINCIA_LOCALIDAD` (lista de provincias y/o localidades **del catálogo oficial**, por ID; ver S17). No existen zonas por código postal. Las zonas son de **inclusión**: el método se ofrece únicamente si el destino coincide. La única exclusión admitida es la de **localidades dentro de una entrada "Toda la provincia"** (S20, Q9); no existen exclusiones sueltas ni exclusiones de provincias.

### S4 — Punto de retiro único: el local
Existe un solo punto de retiro: el local (Saavedra 241, Formosa Capital). No hay entidad `PickupPoint`: los métodos `RETIRO` muestran la dirección y los horarios leídos de `StoreSetting` (`storeAddress`, `storeCity`, `storePostalCode`, `businessHours`, valores por defecto en `prisma/schema.prisma`), de modo que editar la configuración de tienda actualiza el retiro. Los datos fiscales de `src/config/company.ts` (`companyConfig`) no son la fuente de esta información. Los estados del retiro son los de `ShippingStatus` existentes (ver regla 11).

### S5 — Reglas de disponibilidad por monto
Si el método define `minOrderAmount` y/o `maxOrderAmount`, solo se ofrece cuando el subtotal del carrito está dentro del rango (inclusive en ambos extremos).

### S6 — Envío gratis desde un monto
Si el subtotal alcanza `freeShippingFromAmount`, el precio cobrado es `$ 0,00` y se muestra "Gratis". Se registra `freeShippingApplied = true` en la orden.

### S7 — Cálculo siempre en servidor
El precio y la disponibilidad se calculan **en el servidor** con la configuración vigente. El cliente solo envía `shippingMethodId` y datos de destino; jamás se confía en un precio enviado por el cliente.

### S8 — Snapshot inmutable en la orden
La orden (`Sale`) guarda: id del método, nombre, tipo, precio cobrado, flag de envío gratis, zona coincidente (texto) y datos de destino, incluidos **ID y nombre de la provincia y de la localidad elegidas** del catálogo oficial, además del CP (dato de entrega) y la dirección. Editar o eliminar un método, o refrescar el catálogo, nunca altera órdenes pasadas.

### S9 — Baja lógica
Un método con órdenes asociadas **no se elimina físicamente**: se desactiva (`active = false`). Solo pueden borrarse métodos sin órdenes.

### S10 — Calculadora de envío por provincia y localidad
El comprador elige **provincia y localidad** del catálogo oficial (S18), **sin ingresar CP**, y ve **solo los métodos disponibles**, con su precio formateado con `formatCurrency` o la leyenda "Gratis", y la demora estimada. La misma calculadora (mismos selectores, solo provincia + localidad) se ofrece en la página de producto.

### S11 — Seguimiento manual
Al despachar, el admin ingresa manualmente `shippingTrackingCode` en la orden y cambia el `ShippingStatus` a mano. Si el método tiene `trackingUrlTemplate` (ej. `https://…/{codigo}`), el cliente recibe un enlace directo reemplazando `{codigo}`; si no la tiene, solo se muestra el código.

### S12 — Permiso RBAC
La gestión de métodos de envío requiere un permiso atómico nuevo (ver sección 4.3). Se valida en servidor en cada Server Action.

### S13 — Migración sin pérdida de datos
Las órdenes existentes conservan su información de envío; se siembran métodos equivalentes "Retiro en local" y "Cadetería Formosa Capital" (ver sección 7).

### S14 — Retiro de la integración Correo Argentino
Se elimina el código de la API (cotización, sucursales, rótulos vía API) una vez migrado el checkout (ver sección 7.4).

### S15 — Catálogo territorial oficial local
Existen tablas locales de **provincias** y **localidades** (con departamento como dato de visualización y desambiguación) pobladas desde la descarga oficial de Georef, con clave primaria = **ID oficial de Georef** (texto, ej. provincia `34`, localidad `34049010`). Los nombres se guardan **tal como los devuelve Georef** (ej. `Formosa`, `Clorinda`), sin editarse a mano. Ver sección 4.1.

### S16 — Sincronización del catálogo (script)
Un script `pnpm` (ej. `pnpm georef:sync`) descarga `provincias` y `localidades` desde Georef (S15) y las importa/refresca. Es **idempotente** (re-ejecutarlo no duplica filas; actualiza por ID). **Nunca borra físicamente** una localidad o provincia referenciada por una zona o una orden: si desaparece de la descarga se marca `active = false` (por simplicidad, tampoco se borran las no referenciadas). Si la descarga falla o viene vacía, el script aborta sin modificar nada (transacción única). **El checkout y el panel jamás llaman a Georef en vivo**: leen solo la base local (sin dependencia de disponibilidad externa; coherente con el principio offline-first).

### S17 — Zonas `PROVINCIA_LOCALIDAD` por ID del catálogo
Las entradas `PROVINCIA`/`LOCALIDAD` de una zona referencian **solo IDs del catálogo** (sin texto libre). El admin las elige con selectores con búsqueda: primero la provincia y luego una de sus localidades, o la opción **"Toda la provincia"** (entrada `PROVINCIA`), a la que además puede asignar localidades excluidas (S20). El servidor rechaza IDs inexistentes o inactivos al guardar el método.

### S18 — Destino del checkout validado contra el catálogo
En el checkout el comprador elige **provincia** y **localidad** del catálogo (selector con búsqueda; la localidad se filtra por la provincia elegida). Para los métodos `DOMICILIO` escribe además el CP, junto con calle y altura, bajo su responsabilidad (no se exige para `RETIRO`). El servidor valida siempre, con Zod y contra la base local:

| Condición | Mensaje exacto |
|-----------|----------------|
| Provincia no informada | `Seleccioná una provincia.` |
| Provincia inexistente o inactiva | `La provincia seleccionada no es válida.` |
| Localidad no informada | `Seleccioná una localidad.` |
| Localidad inexistente o inactiva | `La localidad seleccionada no es válida.` |
| Localidad que no pertenece a la provincia | `La localidad seleccionada no pertenece a la provincia elegida.` |
| CP con formato inválido (solo métodos `DOMICILIO`; validación únicamente de formato) | `Ingresá un código postal válido: 4 dígitos (ej. 3600) o CPA (ej. P3600ABC).` |

Una combinación inválida se rechaza **sin crear orden ni persistir nada**.

### S19 — Regla de coincidencia y rol del CP
`TODO_EL_PAIS` siempre coincide. `PROVINCIA_LOCALIDAD` coincide si (a) el ID de la **localidad** elegida figura como entrada `LOCALIDAD` de la zona, **o** (b) el ID de su **provincia** figura como entrada `PROVINCIA` ("toda la provincia") **y** la localidad **no** figura entre las exclusiones de esa entrada (S20). Como S20 prohíbe que una misma localidad esté incluida y excluida en un método, no hay conflicto que resolver en la evaluación. La coincidencia usa **únicamente** los IDs de provincia/localidad que el comprador eligió del catálogo oficial.

**Regla del CP (Q8):** no existe fuente oficial gratuita que vincule un CP con una localidad, por lo que el CP **nunca** se usa para decidir disponibilidad ni precio, y su consistencia con la localidad no se verifica. El CP es un dato de entrega obligatorio para los métodos `DOMICILIO` (no para `RETIRO`), validado **solo por formato** (4 dígitos, o CPA: letra + 4 dígitos + 3 letras), normalizado y guardado en la orden para el rótulo y la entrega. El comprador lo ingresa bajo su responsabilidad, igual que calle y altura.

### S20 — Exclusión de localidades en una entrada "Toda la provincia" (Q9)
Una entrada `PROVINCIA` puede llevar una lista de **localidades excluidas** (IDs oficiales de Georef). Ejemplo: "Envío interior de Formosa" = provincia `Formosa` (ID `34`) **excepto** la localidad `Formosa` (ID `34014020`). Reglas, validadas siempre en servidor con Zod y contra la base local:

| Condición | Mensaje exacto |
|-----------|----------------|
| Se informan exclusiones en una entrada que no es `PROVINCIA` (es decir, `LOCALIDAD`) | `Solo se pueden excluir localidades en una entrada "Toda la provincia".` |
| Localidad excluida inexistente o inactiva | `La localidad excluida no es válida.` |
| Localidad excluida que no pertenece a la provincia de la entrada | `La localidad excluida no pertenece a la provincia de la entrada.` |
| La misma localidad está excluida en una entrada `PROVINCIA` e incluida como entrada `LOCALIDAD` en el mismo método | `La localidad no puede estar incluida y excluida a la vez en el mismo método.` |

**Regla de conflicto incluir + excluir (decisión):** se **prohíbe** la combinación con el último error de la tabla (no se resuelve por precedencia). Así la configuración guardada es siempre inequívoca. Un rechazo no persiste nada (ni el método ni sus entradas). Un método sin exclusiones se comporta como antes.

---

## 3. Reglas de negocio

1. **Un precio por método.** Las zonas no tienen precio propio.
2. **Orden de evaluación** para ofrecer un método, todas deben cumplirse: `active` → zona coincide → subtotal ≥ `minOrderAmount` → subtotal ≤ `maxOrderAmount`. Luego se calcula el precio (gratis si subtotal ≥ `freeShippingFromAmount`).
3. **Base del subtotal (regla firme, Q1 resuelta):** el umbral de envío gratis y los montos mínimo/máximo se comparan contra el subtotal del carrito **después de descuentos** (promociones RF-27 y descuentos de orden), **sin incluir el envío**. Un descuento puede, por lo tanto, dejar el subtotal por debajo del umbral de envío gratis, y entonces el envío se cobra.
4. **Formato y normalización del CP (solo datos de entrega):** se acepta el CP numérico de 4 dígitos (`3600`) o el CPA (`P3600ABC`: letra + 4 dígitos + 3 letras); se normaliza (sin espacios, en mayúsculas) y se guarda en la orden. Un CP con otro formato se rechaza con el mensaje de S18. El CP **no interviene** en la disponibilidad ni en el precio.
5. **Zonas solo por ID oficial:** la coincidencia de zona se decide únicamente con los IDs de provincia/localidad elegidos del catálogo (S19, con las exclusiones de S20); no hay zonas por CP ni subdivisión por barrios.
5b. **Solapamientos entre métodos (intencionales):** cada método se evalúa por separado. Si dos o más métodos aplican al mismo destino (ej. "Moto" y "Retiro en local"), el comprador ve **todos** los aplicables y elige uno. Las exclusiones (S20) existen para que un método no aplique donde otro más específico ya corresponde (ej. interior de Formosa vs. cadetería de la capital), no para eliminar solapamientos en general.
6. **Moneda:** importes con `formatCurrency(amount)` (ARS, `$ 45.000,00`). Precio ≥ 0; `minOrderAmount ≤ maxOrderAmount`; `freeShippingFromAmount` > 0 si se informa.
7. **Zona horaria:** fechas de despacho/entrega y auditoría en `America/Argentina/Buenos_Aires`.
8. **Validación:** todo payload de admin y de checkout se valida con Zod; prohibido `any`.
9. **Sin envíos disponibles:** si ningún método cumple, el checkout informa "No hay envíos disponibles para tu destino" y sugiere contactar por WhatsApp (RF-18); no se bloquea el retiro si existe un método `RETIRO` con `TODO_EL_PAIS`.
10. **Stock y reservas:** el cambio de método no altera la reserva de stock de 15 minutos; el envío se recalcula al confirmar la orden.
11. **Estados:** `SaleStatus` y `ShippingStatus` siguen desacoplados; las transiciones logísticas son manuales. **No se agregan estados nuevos** (Q2 resuelta). Los pedidos de retiro usan el flujo existente `PENDIENTE` → `EN_PREPARACION` → `LISTO_RETIRO` → `ENTREGADO` (`CANCELADO` como hoy). Cualquier movimiento interno de mercadería del depósito (`stockWarehouse`) al local queda cubierto por `EN_PREPARACION` y no se muestra al cliente como estado separado.

---

## 4. Modelo de datos (descripción)

### 4.1 Entidades nuevas
**`ShippingMethod`**

| Campo | Tipo | Notas |
|-------|------|-------|
| `id` | identificador | |
| `name` | texto | visible en checkout, obligatorio |
| `description` | texto opcional | |
| `active` | booleano | baja lógica |
| `displayOrder` | entero | orden en checkout |
| `type` | enum `DOMICILIO` \| `RETIRO` | |
| `price` | decimal(12,2) ≥ 0 | único por método |
| `estimatedDaysMin` / `estimatedDaysMax` | enteros | `min ≤ max` |
| `minOrderAmount` / `maxOrderAmount` | decimal opcional | disponibilidad |
| `freeShippingFromAmount` | decimal opcional | |
| `trackingUrlTemplate` | texto opcional | con placeholder `{codigo}` |
| `zoneMode` | enum `TODO_EL_PAIS` \| `PROVINCIA_LOCALIDAD` | |
| `createdAt` / `updatedAt` | fechas | |

`requiresAddress` **no se persiste**: se deriva de `type`.

**`ShippingZoneEntry`** (muchas por método)

| Campo | Notas |
|-------|-------|
| `shippingMethodId` | referencia |
| `kind` | `PROVINCIA` \| `LOCALIDAD` \| `EXCLUSION_LOCALIDAD` |
| `provinceId` | referencia al catálogo (en las tres variantes); sin texto libre |
| `localityId` | referencia al catálogo (`kind` = `LOCALIDAD` o `EXCLUSION_LOCALIDAD`); sin cascada de borrado |
| `parentEntryId` | solo para `EXCLUSION_LOCALIDAD`: referencia a la entrada `PROVINCIA` del mismo método a la que pertenece la exclusión (obligatoria en ese `kind`, nula en los demás; borrar la entrada `PROVINCIA` borra sus exclusiones) |

**Representación de las exclusiones (Q9):** cada localidad excluida es una fila `ShippingZoneEntry` con `kind` = `EXCLUSION_LOCALIDAD`, enlazada por `parentEntryId` a su entrada `PROVINCIA`, con `provinceId` igual al de la entrada padre y `localityId` = ID oficial de Georef de una localidad **de esa provincia**. Restricciones: solo puede colgar de una entrada `PROVINCIA`; unicidad (`parentEntryId`, `localityId`); validaciones y mensajes en S20.

No hay campos de código postal en las zonas.

**Catálogo territorial (Georef, S15/S16)** — de solo lectura para la aplicación; lo escribe únicamente el script de sincronización.

`GeorefProvince`

| Campo | Notas |
|-------|-------|
| `id` | texto, **ID oficial de Georef** (2 dígitos, ej. `34`), clave primaria |
| `name` | nombre tal como lo devuelve Georef (ej. `Formosa`) |
| `fullName` | `nombre_completo` de Georef |
| `isoId` | `iso_id` (ej. `AR-P`), opcional |
| `active` | booleano; `false` si dejó de figurar en la descarga |
| `syncedAt` | fecha de la última sincronización |

`GeorefLocality`

| Campo | Notas |
|-------|-------|
| `id` | texto, **ID oficial de Georef** (8 dígitos, ej. `34049010`), clave primaria |
| `provinceId` | referencia a `GeorefProvince`, obligatoria, índice |
| `name` | nombre tal como lo devuelve Georef (ej. `Clorinda`) |
| `category` | `categoria` de Georef (ej. `Localidad simple`) |
| `departmentId` / `departmentName` | departamento (visualización y desambiguación, ej. `Pilcomayo`) |
| `active` | booleano; `false` si dejó de figurar en la descarga |
| `syncedAt` | fecha de la última sincronización |

Solo se importa el recurso `localidades` (no asentamientos ni localidades censales). No hay tabla de códigos postales: ver la regla del CP en S19.

**Sin `PickupPoint`:** no hay tabla de puntos de retiro. Los métodos `RETIRO` leen dirección y horarios de `StoreSetting` (`storeAddress`, `storeCity`, `storePostalCode`, `businessHours`).

### 4.2 Cambios en `Sale` (snapshot)
Se agregan: `shippingMethodId` (referencia opcional, sin cascada de borrado), `shippingMethodName`, `shippingMethodType`, `shippingFreeApplied` (booleano), `shippingZoneMatched` (texto), `shippingProvinceId` + `shippingProvinceName` y `shippingLocalityId` + `shippingLocalityName` (snapshot del destino elegido en el catálogo; el nombre se copia para que el refresco del catálogo no altere la orden). Se mantienen `shippingCost`, `shippingAddress`, `shippingCity`, `shippingPostalCode`, `shippingTrackingCode`, `shippingStatus`. Las órdenes existentes conservan su `shippingCity` de texto libre: la migración **no** intenta mapearlas al catálogo. El campo `shippingMethod` (texto) conserva el valor histórico para órdenes antiguas. Los campos `shippingBranchCode` / `shippingBranchName` quedan como legado (S14).

### 4.2.1 `StoreSetting.cadeteriaCost` (retirado de UI/acciones; `DROP` diferido)
El precio de la cadetería deja de editarse en `StoreSetting.cadeteriaCost`: pasa a ser el `price` del método configurable "Cadetería Formosa Capital" (decisión Q6). En el slice 6 se eliminan `updateCadeteriaCostAction`, el campo en `StoreSettingsOutput`/`StoreSettingSchema`/`updateStoreSettings` y el bloque de cadetería en `StoreSettingsView` (reemplazado por un enlace a la pestaña Envíos). La columna `StoreSetting.cadeteriaCost` permanece en base de datos marcada como obsoleta para que el seed inicial de producción (`shippingSeedService`) pueda leer el precio configurado antes del primer arranque; su eliminación física (`DROP COLUMN`) queda para la entrega siguiente, una vez sembrado el método en producción.

### 4.3 Permiso RBAC
Convención vigente (RF-23): código `modulo.accion` en minúsculas con guion bajo (`ecommerce.pedidos`, `productos.descuento_bajo_costo`, `admin.perfiles`). Se adopta **`ecommerce.envios_configurar`** (módulo `ECOMMERCE`), asignado por defecto al perfil Administrador (Q4 resuelta como decisión técnica por convención del equipo). Esto lleva el catálogo de 29 a 30 permisos y exige actualizar `src/lib/authConfig.ts`, el seed y RF-23.

---

## 5. Flujo UX del administrador
1. Dashboard → pestaña **Envíos** (visible con `ecommerce.envios_configurar`).
2. Listado de métodos con nombre, tipo, precio, zona resumida, estado y orden (reordenable).
3. **Nuevo método** (formulario): nombre, descripción, tipo (si es `RETIRO`, se informa que usa la dirección y horarios del local según la configuración de tienda; no se elige punto), precio, demora estimada, montos mínimo/máximo, "Envío gratis desde", URL de seguimiento (con ayuda del placeholder `{codigo}`).
4. **Zona:** selector de modo; en `PROVINCIA_LOCALIDAD`, selectores con búsqueda alimentados por el catálogo oficial (provincia → sus localidades, u opción "Toda la provincia"; sin texto libre). En una entrada "Toda la provincia" aparece un selector con búsqueda **"Excepto estas localidades"**, limitado a las localidades activas de esa provincia (multiselección); no se ofrece en entradas de localidad. No hay zona por código postal. Vista previa de las entradas elegidas, ej. `Formosa (toda la provincia) excepto: Formosa`; sin exclusiones solo `Formosa (toda la provincia)`. Una localidad que quedó inactiva tras una sincronización se muestra marcada.
5. **Activar/desactivar** con un interruptor; **Eliminar** solo si no tiene órdenes (si las tiene, la UI ofrece desactivar).
6. En el detalle de una orden web: campo **Código de seguimiento** y cambio manual de estado; el enlace al cliente se arma con `trackingUrlTemplate`.

## 6. Flujo UX del checkout
1. El comprador elige **provincia** y **localidad** (selectores con búsqueda del catálogo oficial; la localidad se filtra por la provincia) en la calculadora (checkout y página de producto); **no se pide CP** en este paso.
2. El servidor valida el destino (S18) y devuelve solo los métodos disponibles, ordenados por `displayOrder`, con precio (`formatCurrency`) o "Gratis", y demora estimada.
3. Al elegir un método `DOMICILIO` se piden los datos de dirección, incluidos calle, altura y **CP** (validado solo por formato, bajo responsabilidad del comprador); con `RETIRO` se muestra la dirección y horarios del local (Saavedra 241, desde `StoreSetting`).
4. Al confirmar, el servidor **recalcula** disponibilidad y precio, y persiste el snapshot (S8, incluidos provincia y localidad elegidas). Si la configuración cambió y el método ya no aplica, se informa y se pide re-elegir.

```mermaid
flowchart TD
    A[Comprador elige provincia y localidad del catálogo] --> V{¿Provincia y localidad válidas y consistentes?}
    V -->|No| Z[Se rechaza con mensaje; nada se guarda]
    V -->|Sí| C[Filtra métodos activos]
    C --> D{¿Zona coincide? ID de localidad, o provincia completa sin exclusión de esa localidad}
    D -->|No| X[No se ofrece]
    D -->|Sí| E{¿Subtotal dentro de min/max?}
    E -->|No| X
    E -->|Sí| F{¿Subtotal >= envío gratis desde?}
    F -->|Sí| G[Precio = Gratis]
    F -->|No| H[Precio = price del método]
    G --> I[Se muestra la opción]
    H --> I
    I --> J[Confirmación: DOMICILIO exige CP con formato válido; recálculo en servidor + snapshot en Sale]
```

---

## 7. Estado actual y migración

### 7.1 Estado actual (hardcodeado)
- **Métodos:** `RETIRO_LOCAL`, `CADETERIA_FORMOSA`, `CORREO_ARGENTINO_DOMICILIO`, `CORREO_ARGENTINO_SUCURSAL` (más el alias `CORREO_ARGENTINO`).
- **Costos:** `DEFAULT_SHIPPING_COSTS` en `src/server/actions/ecommerce/checkoutActions.ts` (`$ 0` / `$ 2.500` / `$ 7.500` / `$ 7.500` / `$ 5.500`); `StoreSetting.cadeteriaCost` (default 2500, `prisma/schema.prisma`); valores de respaldo distintos en `ShippingMethodSelector.tsx` (7900 y 5800).
- **Regla CP 3600:** cadetería solo si el CP normalizado es `"3600"` (`shippingActions.ts` ~L113-124; `ShippingMethodSelector.tsx` ~L56); el esquema asume `shippingPostalCode` por defecto `"3600"` (`src/schemas/ecommerce.ts` L191).

### 7.2 Dependencias detectadas (solo lectura)
| Archivo | Dependencia |
|---------|-------------|
| `src/server/actions/ecommerce/shippingActions.ts` | `calculateShippingCostAction`, `getAgenciesAction`, `applyShippingToOrderAction`, `updateCadeteriaCostAction`; usa `correoArgentinoService`, `calculateVirtualPackage` y la regla CP 3600. |
| `src/server/services/correoArgentinoService.ts` (877 líneas) | Cliente de API, `PROVINCE_CODES`, `getProvinceCodeFromPostalCode`. A eliminar. |
| `src/schemas/shipping.ts` | Pesos/dimensiones heurísticas, `ShippingCalculationSchema`, `CorreoArgentinoAgency`, alias legados, `SetOrderTrackingInfoSchema` (con `courierName` default "Correo Argentino"). |
| `src/schemas/ecommerce.ts` | `ShippingMethodEnum` cerrado a 5 valores; `.refine()` de domicilio (L218-220) y de sucursal (L236). |
| `src/components/ecommerce/checkout/ShippingMethodSelector.tsx` | 4 opciones fijas, texto "CP 3600", costos de respaldo. |
| `src/components/ecommerce/checkout/PostalCodeShippingCalculator.tsx` | Ejemplo "3600 (Formosa)"; consume la acción de cálculo; pasa a pedir solo provincia + localidad (sin CP). |
| `src/components/ecommerce/checkout/CheckoutView.tsx` | Usa `getAgenciesAction` y la selección de sucursal. |
| `src/app/api/shipping/labels/[orderId]/route.ts` | Rótulo que lee `sale.shippingMethod` y datos de sucursal. |
| `src/server/actions/ecommerce/checkoutActions.ts` | `DEFAULT_SHIPPING_COSTS` (L68-71), lógica de sucursal (~L724), dirección efectiva y CP 3600 por defecto (~L1142-1192). |
| `prisma/schema.prisma` | `Sale.shippingMethod` (texto libre con los 4 valores), `shippingBranchCode/Name`, `enum ShippingStatus`, `StoreSetting.cadeteriaCost`. |
| `src/lib/emailService.ts` | URL fija de seguimiento (`correoargentino.com.ar/formularios/ondt`) y texto "Código de Guía Correo Argentino". |
| Otros que mencionan los valores | `webOrdersActions.ts`, `bankTransferActions.ts`, `mercadopagoActions.ts`, `customerActions.ts`, `analyticsActions.ts`, `schemas/webOrders.ts`, `config/company.ts`, vistas de dashboard (`WebOrdersView`, `WebOrderDetailModal`, `WebOrderPackingSlipModal`), cuenta/seguimiento/orden del cliente (`CustomerAccountView`, `OrderTrackingView`, `OrderDetailView`), `OrderSummaryCard`, páginas de checkout y pago. |

### 7.3 Estrategia de migración (preservar órdenes existentes)
- Agregar tablas y columnas **aditivas** (no destructivas); no alterar ni borrar `Sale.shippingMethod` ni el resto de columnas existentes.
- Sembrar dos métodos equivalentes: **"Retiro en local"** (`RETIRO`, `$ 0,00`, `TODO_EL_PAIS`; dirección y horarios tomados de `StoreSetting`, sin entidad de punto de retiro) y **"Cadetería Formosa Capital"** (`DOMICILIO`, precio = valor vigente de `StoreSetting.cadeteriaCost`, con respaldo al valor hardcodeado actual (`$ 2.500,00`) si no estuviera definido; zona `PROVINCIA_LOCALIDAD` = localidad `Formosa`, ID `34014020`, no el CP 3600). Desde la migración, el precio de la cadetería se edita **solo** desde la pantalla admin de métodos de envío (ver Q6 resuelta).
- Opcional: completar `shippingMethodName` en órdenes históricas a partir del valor textual legado (mapeo fijo), sin tocar `shippingCost`.
- Las órdenes con `CORREO_ARGENTINO_*` quedan legibles tal como están (rótulo, seguimiento, emails, detalle) mediante el campo legado.
- Crear las tablas del catálogo territorial (`GeorefProvince`, `GeorefLocality`) y poblarlas con el script de sincronización (S16) **antes** de sembrar cualquier zona `PROVINCIA_LOCALIDAD`. "Retiro en local" usa `TODO_EL_PAIS`; "Cadetería Formosa Capital" referencia la localidad `34014020`, por lo que el seed corre después de la sincronización y falla de forma explícita si el ID no existe en el catálogo.
- Las órdenes existentes conservan su `shippingCity` de texto libre; las columnas nuevas de provincia/localidad quedan nulas y **no se hace mapeo retroactivo**.
- Aplicar el procedimiento de la skill `safe-migration` (respaldo previo y verificación posterior).

### 7.4 Riesgo: **ALTO**
Combina migración de esquema con el cambio de un valor consumido por rótulos, órdenes web, seguimiento y emails. Un error puede romper la lectura de órdenes pagas o el checkout.

### 7.5 Entrega propuesta en slices pequeños (< ~400 líneas cada uno)
1. **Catálogo territorial oficial** (`GeorefProvince`, `GeorefLocality`, migración aditiva y script `pnpm georef:sync` idempotente con baja lógica; S15 y S16). Se separa en su propio slice porque sumarlo al esquema de envíos superaría las ~400 líneas.
2. **Schema + migración + seed de envíos** (tablas nuevas con `ShippingZoneEntry` referenciando el catálogo, columnas de snapshot incluidas provincia/localidad, métodos sembrados —"Cadetería Formosa Capital" con el precio tomado de `StoreSetting.cadeteriaCost`—, permiso RBAC).
3. **ABM admin** (Server Actions con Zod y permiso + pestaña Envíos, con selectores de provincia/localidad del catálogo y "Excepto estas localidades"; S17, S20).
4. **Checkout/calculadora**: selectores de provincia/localidad, validación de destino (S18), cálculo y disponibilidad en servidor (S19), snapshot en `Sale`, reemplazo de `ShippingMethodSelector` y `PostalCodeShippingCalculator` (también en la página de producto; la calculadora pide solo provincia + localidad) y validación de formato del CP para métodos `DOMICILIO`.
5. **Seguimiento manual + enlace al cliente** (`trackingUrlTemplate`, emails, vistas de orden/seguimiento, rótulo).
6. **Retiro de la integración API de Correo Argentino** (servicio `correoArgentinoService`, acciones `shippingActions`, esquemas `shipping.ts`, `CheckoutView`, imposición automática), retiro de `cadeteriaCost` de UI/acciones/esquemas (dejando el `DROP COLUMN` de `StoreSetting.cadeteriaCost` para la entrega siguiente, una vez ejecutado el seed inicial en producción), adaptación del rótulo `/api/shipping/labels/[orderId]`, y actualización de `CONTEXT.md` y docs asociadas.

> **Renumeración:** el catálogo pasó a ser el slice 1, por lo que los slices anteriores 1–5 son ahora 2–6.

Cada slice dejó el sistema funcionando sin pérdida de datos históricos; `StoreSetting.cadeteriaCost` permanece obsoleto únicamente para el seed inicial de producción y su `DROP COLUMN` se ejecutará en la próxima entrega.
Ejemplo operativo sin integración API: el comercio puede crear un método **"Correo Argentino a domicilio"** con `trackingUrlTemplate = https://www.correoargentino.com.ar/formularios/ondt?codigo={codigo}` y cargar el código manualmente al despachar el paquete en sucursal.

---

## 8. Criterios de aceptación (Given / When / Then)

**Datos base:** método "Moto Formosa", `DOMICILIO`, `$ 2.500,00`, zona `PROVINCIA_LOCALIDAD` = localidad `Formosa` (ID `34014020`), `minOrderAmount = $ 10.000,00`, `freeShippingFromAmount = $ 80.000,00`. Salvo indicación contraria, el destino elegido es provincia `Formosa` y localidad `Formosa`; el CP nunca interviene en la coincidencia (S19).

**Datos del catálogo (Georef 2.1, verificados):** provincia `Formosa` (ID `34`); localidad `Formosa` (ID `34014020`, departamento `Formosa`) y localidad `Clorinda` (ID `34049010`, departamento `Pilcomayo`), ambas de la provincia `Formosa`.

1. **Localidad incluida.** *Given* carrito de `$ 30.000,00`; *When* el comprador elige provincia `Formosa` y localidad `Formosa` (sin CP); *Then* se ofrece "Moto Formosa" a `$ 2.500,00`.
2. **Localidad excluida.** *Given* el mismo carrito; *When* elige localidad `Clorinda` (ID `34049010`); *Then* "Moto Formosa" no aparece.
3. **CP normalizado y no decisivo.** *Given* "Moto Formosa" elegido con localidad `Formosa`; *When* el comprador escribe el CP `p3600abc`; *Then* se acepta por formato y se guarda normalizado como `P3600ABC`; el CP no cambia la disponibilidad ni el precio (un CP `9999`, válido por formato, también deja el método disponible).
4. **Monto mínimo.** *Given* carrito de `$ 9.999,00`, localidad `Formosa`; *Then* "Moto Formosa" no se ofrece. Con `$ 10.000,00` sí se ofrece (límite inclusivo).
5. **Envío gratis.** *Given* subtotal (tras descuentos) de `$ 80.000,00`, localidad `Formosa`; *Then* se muestra "Gratis", `shippingCost = 0` y `shippingFreeApplied = true`. Con `$ 79.999,99` se cobra `$ 2.500,00`.
5b. **Descuento bajo el umbral.** *Given* productos por `$ 85.000,00` con un descuento de `$ 10.000,00` (subtotal tras descuentos `$ 75.000,00`), localidad `Formosa`; *Then* el umbral de envío gratis de `$ 80.000,00` **no** aplica, se cobra `$ 2.500,00`, `shippingFreeApplied = false`. Sin el descuento (`$ 85.000,00`) el envío sería gratis.
6. **Monto máximo.** *Given* un método con `maxOrderAmount = $ 200.000,00` y carrito de `$ 200.001,00`; *Then* no se ofrece.
7. **Toda la provincia.** *Given* un método con zona "Toda la provincia" `Formosa` (ID `34`); *When* el comprador elige localidad `Formosa` o `Clorinda`; *Then* se ofrece en ambos casos; con una localidad de otra provincia no.
8. **Precio no confiable.** *Given* un payload de checkout que envía `shippingCost = 0` para "Moto Formosa"; *When* se crea la orden; *Then* el servidor ignora el valor y cobra `$ 2.500,00`.
9. **Snapshot inmutable.** *Given* una orden creada con "Moto Formosa" a `$ 2.500,00`; *When* el admin cambia el precio a `$ 3.000,00`; *Then* la orden sigue mostrando `$ 2.500,00` y el nombre original.
10. **Baja lógica.** *Given* un método con órdenes; *When* el admin intenta eliminarlo; *Then* se rechaza la eliminación y se ofrece desactivar; las órdenes siguen legibles.
11. **Retiro.** *Given* un método `RETIRO` "Retiro en local" (`$ 0,00`, `TODO_EL_PAIS`); *When* el comprador lo elige; *Then* no se le piden calle ni altura y se muestra Saavedra 241 con los horarios de `StoreSetting.businessHours`.
11b. **Estados de retiro.** *Given* una orden con método `RETIRO`; *When* el admin avanza el estado; *Then* solo dispone de `PENDIENTE` → `EN_PREPARACION` → `LISTO_RETIRO` → `ENTREGADO` (o `CANCELADO`); no existe un estado "en traslado" y el movimiento interno de depósito a local queda dentro de `EN_PREPARACION`.
12. **Seguimiento manual.** *Given* un método con `trackingUrlTemplate = https://seguimiento.ejemplo.com/{codigo}`; *When* el admin carga `AB123456789AR` y pasa la orden a `EN_CAMINO`; *Then* el cliente ve el enlace `https://seguimiento.ejemplo.com/AB123456789AR`. Sin plantilla, solo ve el código.
13. **Permiso.** *Given* un usuario sin `ecommerce.envios_configurar`; *When* invoca crear/editar un método; *Then* el servidor responde con error de permisos y no persiste cambios.
14. **Validación admin.** *When* se guarda un método con `price = -1`, o `minOrderAmount > maxOrderAmount`, o una zona `PROVINCIA_LOCALIDAD` con un ID de localidad inexistente o inactivo; *Then* Zod rechaza con mensaje por campo y no se persiste nada.
15. **Sin envíos.** *Given* un destino (ej. una localidad de otra provincia) sin método aplicable; *Then* el checkout muestra "No hay envíos disponibles para tu destino" sin errores.
16. **Migración.** *Given* órdenes previas con `CORREO_ARGENTINO_DOMICILIO` y `shippingCost = 7500`; *When* se aplica la migración; *Then* su método, costo, dirección y código de guía permanecen idénticos y se pueden ver/imprimir.
17. **Precio de cadetería configurable.** *Given* el admin cambia el precio de "Cadetería Formosa Capital" de `$ 2.500,00` a `$ 3.000,00`; *When* un cliente con destino localidad `Formosa` cotiza el envío; *Then* el checkout muestra `$ 3.000,00`, y las órdenes creadas antes del cambio conservan `$ 2.500,00` en su snapshot.
18. **Localidad válida.** *Given* el catálogo sincronizado; *When* el comprador elige provincia `Formosa` y localidad `Clorinda`; *Then* el destino se acepta y la orden guarda `shippingProvinceId = 34`, `shippingProvinceName = Formosa`, `shippingLocalityId = 34049010`, `shippingLocalityName = Clorinda`, además del CP y la dirección.
19. **Localidad de otra provincia.** *Given* una localidad que no pertenece a la provincia elegida (ej. provincia `Formosa` con una localidad de otra provincia); *When* se envía el checkout; *Then* el servidor responde `La localidad seleccionada no pertenece a la provincia elegida.`, no se crea la orden y no se persiste nada.
20. **Zona por localidad.** *Given* un método con zona `PROVINCIA_LOCALIDAD` = localidad `Formosa` (ID `34014020`); *When* el comprador elige la localidad `Formosa`; *Then* el método se ofrece; *When* elige `Clorinda` (ID `34049010`); *Then* no aparece. Con una entrada "Toda la provincia" `Formosa` (ID `34`) se ofrece para ambas.
21. **El CP no decide la zona.** *Given* "Moto Formosa" (zona localidad `Formosa`); *When* el comprador elige localidad `Clorinda` y escribe el CP `3600`; *Then* el método **no** se ofrece (el CP no lo habilita); *When* elige localidad `Formosa` y escribe `3610`; *Then* se ofrece (el CP no lo excluye). El CP solo se valida por formato, y solo para métodos `DOMICILIO`: con `RETIRO` no se exige.
22. **Sincronización idempotente.** *Given* el catálogo ya importado y una localidad referenciada por una zona o una orden; *When* se re-ejecuta `pnpm georef:sync`; *Then* no se duplican filas (mismo conteo de provincias y localidades), y si esa localidad ya no figurara en la descarga queda `active = false` pero **no se elimina** y la zona/orden que la referencia sigue legible.
23. **Sin llamadas en vivo y descarga fallida.** *Given* Georef no disponible; *When* el comprador usa el checkout o el script falla al descargar; *Then* el checkout funciona con la base local, y el script aborta sin modificar el catálogo.
24. **Validación de destino.** *When* el checkout recibe provincia o localidad inexistente, o CP `36A`; *Then* se responde con el mensaje exacto de S18 que corresponda (`La provincia seleccionada no es válida.`, `La localidad seleccionada no es válida.`, `Ingresá un código postal válido: 4 dígitos (ej. 3600) o CPA (ej. P3600ABC).`) y no se persiste nada.

25. **Interior de Formosa (provincia excepto la capital).** *Given* dos métodos: "Cadetería Formosa Capital" `$ 2.500,00` (zona localidad `Formosa`, ID `34014020`) y "Envío interior de Formosa" `$ 6.000,00` (zona "Toda la provincia" `Formosa`, ID `34`, **excepto** la localidad `Formosa`, ID `34014020`); *When* el comprador elige provincia `Formosa` y localidad `Clorinda` (ID `34049010`); *Then* ve "Envío interior de Formosa" a `$ 6.000,00` y no ve "Cadetería Formosa Capital". *When* elige localidad `Formosa`; *Then* ve solo "Cadetería Formosa Capital" a `$ 2.500,00` y **no** ve "Envío interior de Formosa". La vista previa del admin muestra `Formosa (toda la provincia) excepto: Formosa`. (Los métodos `TODO_EL_PAIS`, como "Retiro en local", se ofrecen en ambos casos: ver regla 5b.)
26. **Exclusión de otra provincia.** *Given* el admin edita "Envío interior de Formosa" (provincia `Formosa`); *When* intenta excluir una localidad de la provincia `Chaco` (ID de provincia `22`); *Then* el servidor responde `La localidad excluida no pertenece a la provincia de la entrada.` y no se persiste nada (el método y sus entradas quedan como estaban). Igualmente, excluir localidades en una entrada de localidad se rechaza con `Solo se pueden excluir localidades en una entrada "Toda la provincia".` y una localidad inexistente o inactiva con `La localidad excluida no es válida.`, sin persistir nada.
27. **Conflicto incluir + excluir.** *Given* un método con "Toda la provincia" `Formosa` excepto la localidad `Formosa`; *When* el admin agrega también la entrada de localidad `Formosa` (ID `34014020`) en el mismo método (o viceversa); *Then* se rechaza con `La localidad no puede estar incluida y excluida a la vez en el mismo método.` y no se persiste nada (no hay regla de precedencia: la combinación está prohibida, S20).
28. **Solapamiento intencional.** *Given* "Moto Formosa" (localidad `Formosa`) y "Retiro en local" (`TODO_EL_PAIS`); *When* el comprador elige localidad `Formosa`; *Then* ve **ambos** y elige entre ellos.

---

## 9. No-objetivos
- No hay integración con APIs de transportistas (Correo Argentino, Andreani, etc.): sin cotización en tiempo real, sin sucursales, sin generación de guías.
- No hay precio por peso/volumen; se elimina el "paquete virtual" heurístico.
- No hay precio por zona dentro de un mismo método (un precio único por método).
- Las exclusiones se limitan a **localidades dentro de una entrada "Toda la provincia"** (S20, Q9): no hay exclusiones de provincias, ni exclusiones sueltas fuera de una entrada de provincia, ni exclusión por CP o por barrio.
- Los solapamientos entre métodos que subsisten (dos métodos que aplican al mismo destino, ej. "Moto" y "Retiro en local") son **intencionales**: el comprador elige entre todos los métodos aplicables; no se busca un único método por destino.
- No hay restricción de métodos por producto en la v1 (ver Q3, resuelta en la sección 10): los pedidos voluminosos usan "Retiro en local".
- No hay estados nuevos para el retiro: un estado "En traslado" queda fuera de alcance (Q2); se usa el `ShippingStatus` existente.
- No hay múltiples puntos de retiro ni entidad `PickupPoint`: solo el local (Saavedra 241). Varios puntos de retiro quedan como posible extensión futura (Q5).
- No hay zonas por código postal ni mapeo CP → localidad: el CP es un dato de entrega validado solo por formato y la consistencia CP ↔ localidad no se verifica (S19, Q8).
- No se usan datasets de códigos postales no oficiales.
- Posible extensión futura: zonas por código postal / subdivisión por barrios dentro de una localidad (Georef no subdivide localidades); requeriría una fuente oficial de CP.
- No hay llamadas a Georef en vivo desde el checkout ni el panel: solo el script de sincronización consulta la fuente.
- No se mapean retroactivamente las órdenes existentes al catálogo (conservan `shippingCity` libre).
- No se toca el POS ni el canal `MOSTRADOR`.

---

## 10. Preguntas abiertas
No hay preguntas abiertas: Q1 a Q9 están resueltas.

### Resueltas
- **Q1 — RESUELTA.** ¿Umbral de envío gratis y montos mín./máx. contra el subtotal antes o después de descuentos? Respuesta del usuario (textual): *"Respuesta 1: Lo comparamos después de descuentos."*
  **Decisión:** se comparan contra el subtotal después de descuentos y sin envío (regla 3; criterio de aceptación 5b).
- **Q2 — RESUELTA.** ¿Estados propios para el retiro ("En traslado" / "Listo para retirar")? Respuesta del usuario (textual): *"Respuesta 2: Por qué tendriamos un estado \"En traslado\" si se va a retirar en el local, no sería mejor \"En preparación\"?"*
  **Decisión:** no se agregan estados. El retiro usa `PENDIENTE` → `EN_PREPARACION` → `LISTO_RETIRO` → `ENTREGADO` (`CANCELADO`); el traslado interno depósito → local es parte de `EN_PREPARACION`. "En traslado" queda fuera de alcance (sección 9).
- **Q3 — RESUELTA.** ¿Se necesitan restricciones por producto (ej. un método no disponible si el carrito incluye cierto producto)? Respuesta del usuario (textual): *"Por ahora, al ser la primer versión, no hace falta limitar tanto. Las personas que suelen realizar esa clase de compras "Grandes" o de productos que no suelen entrar en una moto suelen ser establecimientos deportivos específicos que luego suelen venir a retirar"*
  **Decisión:** sin restricciones por producto ni por categoría en la v1; las compras voluminosas (típicamente de establecimientos deportivos) usan "Retiro en local". Posible extensión futura: exclusión por categoría.
- **Q4 — RESUELTA (decisión técnica, no respuesta del cliente).** Nombre del permiso: `ecommerce.envios_configurar`, decidido por la convención `modulo.accion` de RF-23 (módulo `ECOMMERCE` existente, sin crear módulo nuevo). Descartado: `envios.configurar`.
- **Q5 — RESUELTA.** ¿Más de un punto de retiro? Respuesta del usuario (textual): *"Respuesta 5: Por ahora no consideramos otro punto de retiro además del propio local (Saavedra 241)"*
  **Decisión:** un único punto de retiro, el local; se elimina la entidad `PickupPoint` y los métodos `RETIRO` toman dirección y horarios de `StoreSetting`. Múltiples puntos quedan como posible extensión futura (sección 9).
- **Q6 — RESUELTA.** ¿Qué se hace con `StoreSetting.cadeteriaCost` tras la migración? Respuesta del usuario (textual): *"el precio de la cadetería va a cambiar después. Tiene que ser configurable"*.
  **Decisión:** la migración siembra el método configurable "Cadetería Formosa Capital" con `price` = valor actual de `StoreSetting.cadeteriaCost` (respaldo: el valor hardcodeado actual, `$ 2.500,00`, si no estuviera definido). Desde entonces el precio se edita únicamente desde la pantalla admin de métodos de envío, como cualquier otro método. En el slice 6 se retiran `updateCadeteriaCostAction`, el campo en `StoreSettingsOutput`/`StoreSettingSchema` y el bloque de cadetería en `StoreSettingsView`; la columna física `StoreSetting.cadeteriaCost` queda marcada como obsoleta en `prisma/schema.prisma` para que `migrate deploy` + bootstrap en producción preserve el precio actual al sembrar el método, y su `DROP COLUMN` queda para la entrega siguiente.
- **Q7 — RESUELTA.** ¿Cómo se constatan oficialmente localidades y zonas, si el CP no permite deducir la localidad? Respuesta del usuario (textual): *"Realicemos este ajuste, porque sino no hay manera de constatar las localidades, zonas y demás. Tiene que ser oficial y no dejar nada al azar"*.
  **Decisión:** catálogo territorial local de provincias y localidades sincronizado desde la descarga oficial de Georef 2.1 con IDs oficiales (S15, S16); zonas y checkout usan esos IDs (S17, S18); el CP se usa solo como dato de entrega (ver Q8 para la decisión final sobre zonas por CP, que reemplaza la parte de zonas por CP de esta decisión). Descartados: datasets no oficiales de CP y llamadas a Georef en vivo (sección 9). Efecto: el catálogo pasa a ser el slice 1 y los demás se renumeran (sección 7.5).
- **Q8 — RESUELTA.** ¿Cómo encarar los códigos postales si no hay forma de constatar tantos CP ni de relacionar un CP con su zona/ciudad? Pregunta del usuario (textual): *"En el SPEC nuevo me hablas de que el usuario ingresa el CP se ve si coincide con la zona, pero no tenemos manera de constatar tantos códigos postales, o de relacionar si el código postal realmente es de dicha zona/ciudad. ¿Cuál es la mejor manera de encarar eso? ¿Dejamos que el usuario propio ingrese su código postal en conjunto con su Ciudad y su Localidad?"* Opción elegida: **"Solo provincia/localidad oficiales (recomendado)"**.
  **Decisión:** se elimina el modo de zona `CODIGOS_POSTALES` (y las entradas `CP`/`CP_RANGO`); las zonas son `TODO_EL_PAIS` o `PROVINCIA_LOCALIDAD` por ID de Georef. La disponibilidad y el precio se deciden solo con la provincia/localidad elegidas del catálogo oficial. El CP queda como dato de entrega obligatorio para `DOMICILIO` (no para `RETIRO`), validado solo por formato, normalizado y guardado en la orden; el comprador lo ingresa bajo su responsabilidad. La calculadora de la página de producto pide solo provincia + localidad. "Cadetería Formosa Capital" se zonifica por la localidad `Formosa` (`34014020`), no por CP 3600. **Reemplaza** la decisión anterior de zonas "Ambas opciones" (provincia/localidad **y** códigos postales). Extensión futura posible: sección 9.
- **Q9 — RESUELTA.** ¿Se pueden definir envíos a un precio para toda una provincia, o hay que definir provincia y localidad exacta? Pregunta del usuario (textual): *"Y supongamos que yo quiero definir envios a X precio para toda una provincia. Eso lo podemos hacer o hay que definir el precio exacto para provincia y localidad exacta?"* Se respondió que las zonas de provincia completa ya existen (el precio es por método) y se planteó el solapamiento: "Cadetería Formosa Capital" `$ 2.500,00` (localidad `Formosa`, `34014020`) y "Envío interior de Formosa" `$ 6.000,00` (toda la provincia `Formosa`, `34`) coinciden ambos para un cliente de Formosa capital. Opción elegida: **"Permitir excluir localidades (recomendado)"**.
  **Decisión:** en una entrada "Toda la provincia" el admin puede marcar localidades excluidas (S20): fila `ShippingZoneEntry` con `kind` = `EXCLUSION_LOCALIDAD` enlazada por `parentEntryId` a la entrada `PROVINCIA`, solo con localidades de esa provincia. Un método coincide si la localidad está incluida explícitamente, o su provincia está incluida completa y la localidad no está excluida (S19). Incluir y excluir la misma localidad en un método se **prohíbe** con error de validación (sin precedencia). Los solapamientos restantes entre métodos son intencionales (regla 5b, sección 9). Criterios 25 a 28.
