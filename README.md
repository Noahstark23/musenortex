# MuseNortex

**El asistente personal de los negocios de Nortex.** Un asistente en español que no solo responde: **ejecuta** el trabajo del negocio. Hoy entra texto (por ejemplo, el dictado del teléfono); no hay voz propia. Proyecto individual de Noel Pineda para el hackatón **Muse Ember** de Meta (Cerebral Valley), corriendo íntegramente sobre **Muse Ember vía Meta Model API**.

> **Estado (2026-11-24):** la ruta de escritura contra el tenant Demo (API de Nortex con la sesión del Demo) **corrió de verdad**: alta de 9 productos desde la factura sintética, 1 por texto dictado y una primera venta guiada, todo releído por ID. **La lectura con el modelo sigue BLOQUEADA**: no hay llave de la Meta Model API, así que en esa corrida la foto y la frase las «leyó» un guion fijo (`--modelo-guion`), no Muse Ember. **Todavía no se hizo ninguna llamada viva a Ember.**

> **Estado (2026-11-27, trabajo 087):** el arco completo corrió de verdad contra el tenant Demo con Muse Ember (`muse-ember-1.0`): alta → venta → **gasto** → **fiado** → **resumen completo del día**, cada efecto releído por la API y el resumen cuadrado número por número contra los registros del día. El gasto y el fiado usan las rutas reales de Nortex (ver «Gasto, fiado y resumen completo»). La nota de arriba queda como historia.

## Qué es trabajo previo y qué es trabajo nuevo

El evento exige «new work only». Por eso se separa con claridad:

### Plataforma previa (NO es trabajo del hackatón)

**Nortex** es el SaaS de Noel Pineda, anterior al hackatón: facturación electrónica DGI, inventario, fiado/cuentas por cobrar y caja. Vive en su propio repositorio y **no forma parte de esta entrega**. El asistente se conecta a Nortex desde afuera, por su **API HTTP** con la sesión del tenant Demo (`src/nortex-api.js`). El repo trae además un cliente de solo lectura para el **MCP público** de Nortex (`https://mcp.somosnortex.com/mcp`), pero el asistente no lo usa: hoy solo lo ejercita la comprobación de transporte. Nortex se acredita como plataforma preexistente.

### Trabajo nuevo (construido durante la ventana del hackatón, 2026-11-23 → 2026-12-02)

**El asistente MuseNortex: este repo.** Todo lo que hay acá se escribió dentro de la ventana del hackatón, en un repositorio propio y nuevo.

## Qué hace el asistente

- **En español, por texto.** El dueño escribe (o dicta con el teclado del teléfono) lo que le diría a un empleado de confianza.
- **Ejecuta acciones, con confirmación del dueño:** agregar productos, registrar ventas, registrar gastos de caja y anotar fiados. Nada se escribe sin el «sí» del dueño, y solo en el tenant Demo.
- **Alta de productos sin formularios:** el dueño manda la foto de una factura de compra o dicta un producto; el asistente propone, y con el «sí» los carga y lo guía en su primera venta.
- **Resumen del día:** ventas, gastos, fiado y caja, cuadrado contra los registros de Nortex.

### Razón económica

Muse Ember cuesta **US$0,10 por millón de tokens de entrada** y **US$0,50 por millón de tokens de salida**. A esas tarifas (las que usa `src/budget.js` para medir), atender a cada negocio cuesta centavos: el arco completo de 2026-11-27 (alta, venta, gasto, fiado y resumen; llamadas 7 a 11 del registro de gasto) costó US$0,003148 en total.

### Registro público de gasto

`registro-gasto.jsonl` es la traza real de **todas** las llamadas a la Meta Model API hechas durante el evento (una línea por llamada, tal como la escribió el cliente medido) y `registro-gasto.md` es su resumen, regenerado con `src/gasto.js`. A la fecha: **15 llamadas, todas a `muse-ember-1.0`, US$0,007925 acumulado** de un tope de US$8. Las llamadas 1 a 11 (2026-11-27) son del código de este repo; las 12 a 15 (2026-11-30 UTC) son de corridas reales del alta por foto hechas con una rama posterior (trabajo 118), cuyo código no está en esta versión.

## Estructura

| Ruta | Qué es |
| --- | --- |
| `src/ember-client.js` | Cliente medido de chat completions contra la Meta Model API. |
| `src/budget.js` | Matemática de costo, traza de uso y corte duro de presupuesto. |
| `src/mcp-client.js` | Cliente JSON-RPC para el MCP público de Nortex. |
| `src/tools.js` | Esquemas de las herramientas del asistente (sin ejecutores). |
| `src/asistente.js` | El asistente: frase del dueño → Ember con herramientas → confirmación → ejecutor. |
| `src/ejecutores.js` | Ejecutores de `agregar_producto`, `registrar_venta`, `registrar_gasto`, `anotar_fiado` y `ventas_de_hoy` (resumen completo), con preparación de solo lectura y relectura. |
| `src/nortex-demo.js` | Contrato del puerto de Nortex y candado de tenant Demo (nombre + ID opcional). |
| `src/demo-sesion.js` | Un login con la cuenta ACTIVA del Demo; la credencial vive fuera del repo (archivo 600). |
| `src/nortex-api.js` | Adaptador HTTP real del puerto: productos, relectura por ID, caja, venta (contado y crédito), gasto, clientes y el día completo. |
| `src/alta-productos.js` | Alta con IA: foto de factura → Ember → propuesta → «sí» → alta en lote con relectura. |
| `src/guia.js` | «El asistente enseña»: primera venta guiada en 3 pasos y resumen del día, sin llamar al modelo. |
| `scripts/corrida-alta-demo.mjs` | Corrida de aceptación contra el Demo (evidencia JSON fuera del repo). |
| `src/corrida.js` · `src/aceptacion.js` | Cuerpo de la corrida y sus chequeos: COMPLETA solo si relectura, venta y auditoría coinciden. |
| `src/cli.js` | Línea de comandos conectada al Demo real: sesión perezosa (un login), «foto <ruta>», códigos de salida. |
| `scripts/factura-svg.mjs` | Dibuja la factura sintética de `fixtures/`. |
| `fixtures/` | Factura de compra sintética (JSON + foto JPG). |
| `src/gasto.js` | Registro de gasto en el repo: `registro-gasto.jsonl` + resumen `registro-gasto.md`. |
| `scripts/asistente.mjs` | Línea de comandos del asistente contra el Demo (una frase por línea; «foto <ruta>» para facturas). |
| `scripts/check-mcp-transport.mjs` | Comprobación de transporte del MCP (sin credenciales). |
| `test/` | Tests unitarios con `node:test`. |
| `TESTS-OUTPUT.txt` | Salida íntegra de la última corrida de la suite. |

Stack: **Node.js ≥ 20, ES modules, cero dependencias externas** (solo stdlib: `fetch` global y `node:test`). No hay `npm install` que correr.

## Cliente medido de Ember

Configuración, toda por variables de entorno:

| Variable | Default | Para qué |
| --- | --- | --- |
| `META_MODEL_API_KEY` | — (obligatoria) | Llave de la Meta Model API. Se lee **solo** del entorno. |
| `META_MODEL_API_BASE` | `https://api.meta.ai/v1` | Base URL de la API. |
| `EMBER_MODEL` | `muse-ember-1.0` | ID del modelo. |
| `EMBER_TRACE_PATH` | `./trace/usage.jsonl` | Archivo de traza de uso. |
| `EMBER_BUDGET_CAP_USD` | `8.00` | Tope duro de gasto acumulado. Se puede bajar; un valor mayor a 8.00 se rechaza. |

> **Nota sobre el modelo:** `muse-ember-1.0` es el ID que lista `GET /v1/models` con la llave de la casa (verificado en vivo el 2026-11-27; `muse-ember` a secas responde 404 `model_not_found`). El modelo razona antes de responder y ese razonamiento se cobra como salida y cuenta dentro de `max_tokens`: el asistente pide un techo de 4000 por llamada.

Garantías:

- **Sin llave no hay llamada.** Si falta `META_MODEL_API_KEY`, el cliente lanza `MissingApiKey` sin tocar la red. La llave nunca se escribe en archivos ni en la traza.
- **Traza de uso.** Cada llamada exitosa agrega **una** línea JSON con `ts`, `prompt_summary` (máx. 120 caracteres), `model`, `tokens_in`, `tokens_out`, `cost_usd` y `total_usd` (acumulado tras esa llamada).
- **Costo.** `cost_usd = tokens_in/1e6 × 0,10 + tokens_out/1e6 × 0,50`.
- **Corte duro a US$8,00.** El evento da US$10 de créditos y pasarse descalifica. El acumulado se deriva de la traza en disco (suma de `cost_usd`), así que el tope sobrevive reinicios. Antes de cada llamada se suma al acumulado lo **peor** que puede costar esa llamada (entrada acotada por los bytes del cuerpo, salida por `max_tokens`, que es obligatorio); si eso pasaría el tope, el cliente se niega con `BudgetExceeded`: no llama y no agrega línea de cobro. Supuesto no verificado contra Ember: la API respeta `max_tokens` y no cobra más tokens de entrada que bytes tiene el cuerpo.
- **Reserva durable con id de llamada (JZ1).** Antes de enviar, cada llamada anota en `<traza>.reservas.jsonl` una reserva con su id (`call_id`, uno nuevo si no se pasa) por lo peor que puede costar; desde ese momento cuenta como gastada para cualquier instancia o proceso. Con el resultado en la mano la reserva se reemplaza por el costo real. **Una llamada enviada cuyo resultado no vuelve** (el transporte falla, o llega un 5xx) **queda anotada en la traza como gastada por la reserva entera** (`sin_respuesta: true`); si ni eso se puede anotar, la reserva queda abierta y sigue contando. Solo un 4xx (rechazo explícito sin procesar) libera la reserva, y queda escrito. Un proceso que muere con la llamada en vuelo deja la reserva abierta: cuenta hasta que alguien la cierre a mano.
- **Un id no se envía dos veces.** Repetir `chat()` con un `call_id` ya usado lanza `LlamadaRepetida` sin llamar ni cobrar. Un reintento es una llamada nueva, con otro id y su propia reserva. El id no viaja al proveedor (no se asume que la API deduplique).
- **Falla cerrado.** Si la traza o el diario de reservas están corruptos, el cliente bloquea (`TraceCorrupt`) en vez de subcontar. Si la API no informa `usage`, se cobra la reserva entera, marcada con `usage_estimated: true`.
- **Transporte inyectable.** El parámetro `transport` (default: `fetch` real) permite que los tests usen uno falso.

```js
import { EmberClient } from './src/ember-client.js';
import { toolDefinitions } from './src/tools.js';

const ember = new EmberClient();
const { response, usage } = await ember.chat({
  messages: [{ role: 'user', content: '¿Cuánto vendí hoy?' }],
  tools: toolDefinitions(),
});
```

## Cliente MCP de Nortex

`src/mcp-client.js` habla JSON-RPC 2.0 con `https://mcp.somosnortex.com/mcp` usando el header `Authorization: Bearer <token>`. El token se lee **solo** de la variable de entorno `NORTEX_MCP_TOKEN`; si falta, lanza `MissingMcpToken` sin intentar la llamada. En el código solo figura el nombre de la variable, nunca un token.

## Herramientas del asistente

`src/tools.js` define las herramientas en formato de funciones para chat completions, más los metadatos de la casa (`kind`, `requiresConfirmation`, `targetTenant`):

| Herramienta | Tipo | Confirmación | Tenant |
| --- | --- | --- | --- |
| `ventas_de_hoy` | lectura | no | — |
| `stock_bajo` | lectura | no | — |
| `productos_top` | lectura | no | — |
| `agregar_producto` | acción | **sí** | solo Demo |
| `registrar_venta` | acción | **sí** | solo Demo |
| `registrar_gasto` | acción | **sí** | solo Demo |
| `anotar_fiado` | acción | **sí** | solo Demo |
| `configurar_negocio_alta` | acción | **sí** | solo Demo |

Tienen ejecutor `ventas_de_hoy`, `agregar_producto`, `registrar_venta`, `registrar_gasto` y `anotar_fiado` (`src/ejecutores.js`); las otras tres siguen siendo solo esquemas.

## Gasto, fiado y resumen completo (087)

Las tres piezas usan la API real de Nortex con la sesión del Demo; nada se simula ni se guarda local.

| Pieza | Ruta real | Qué se confirma y qué se relee |
| --- | --- | --- |
| `registrar_gasto` | `POST /api/cash-movements` `{ type: 'OUT', amount, currency: 'NIO', category: 'GASTO_OPERATIVO', description }` (la misma del POS: Nortex crea el gasto y el asiento) | Antes: `GET /api/cash-movements/balance` — caja abierta a nombre del usuario y efectivo que alcance. Después: el movimiento por ID en `GET /api/cash-movements` (tipo, categoría, moneda, monto, concepto, no anulado, enlazado a su gasto) y la caja bajó exactamente el monto. |
| `anotar_fiado` | `POST /api/sales` `{ items, paymentMethod: 'CREDIT', customerId }`, con las líneas fijadas por proforma (`POST /api/quotations`) como la venta de contado | Al proponer: cliente por nombre exacto (`GET /api/customers?search=`; tiene que existir, ser único y no estar bloqueado), precios, total, deuda de hoy y crédito disponible. Con el «sí»: si la deuda o el precio cambiaron, no escribe. Después: la venta por ID (`GET /api/sales/search`: `CREDIT`, `CREDIT_PENDING`, cliente, total, saldo = total, líneas) y la deuda del cliente subió exactamente el total. |
| `ventas_de_hoy` (resumen completo) | `GET /api/reports/sales`, `/api/reports/sales/transactions` (todas las páginas), `/api/reports/expenses`, `/api/cash-movements`, `/api/cash-movements/balance`, `/api/credits/debtors` | Cada agregado de Nortex se cuadra contra sus registros: ventas una por una, fiado = ventas `CREDIT` del día, gastos de caja = movimientos `GASTO_OPERATIVO` (una anulación de hoy resta). Si algo no cuadra o falta un número, no hay resumen (`VerificacionFallida`). |

Límites conocidos: el fiado es siempre de **productos** a un **cliente que ya existe** con límite de crédito (el asistente no crea clientes ni fía un monto suelto: Nortex no tiene esa operación). El gasto sale siempre del **efectivo de la caja** en córdobas. Los gastos de otros rubros que informa Nortex (nómina, compras) se dicen aparte, como total de Nortex, sin revisión registro por registro. Los movimientos de gasto se leen del turno de caja abierto: un gasto de hoy hecho en un turno ya cerrado haría que el resumen no cuadre y se niegue. Una escritura que Nortex no contesta (5xx o red caída) no se reintenta: el asistente avisa que no sabe si quedó (`EscrituraSinConfirmar`).

## Cómo correr los tests

```sh
node --test test/*.test.js
# o: npm test
```

Los tests no tocan la red: usan un transporte falso y trazas temporales en `test/.tmp/` (ignorado por git). La salida íntegra de la última corrida está en `TESTS-OUTPUT.txt`.

## Cómo correr la comprobación de transporte

```sh
node scripts/check-mcp-transport.mjs
# o: npm run check:mcp
```

Hace **una** petición al MCP de Nortex **sin** header de autorización e imprime una línea de evidencia con el código HTTP y la fecha. Lo esperado es **401**: acredita que el transporte llega y que el endpoint exige autenticación. No usa credenciales, no gasta nada y no toca datos. Sale con código 0 si observa 401.

## El asistente (ruta de escritura)

```sh
node scripts/asistente.mjs "Agregá el producto Gaseosa Roja 500ml a C$25 con 24 unidades" "sí"
```

- **Una llamada al modelo por comando.** Ember elige la herramienta; confirmar, ejecutar y releer no llaman al modelo.
- **Nada se escribe sin el «sí» del dueño**, y solo en el tenant Demo: antes de cada escritura el candado compara el nombre del negocio conectado con `NORTEX_DEMO_TENANT` (default `Pulpería La Demo`) y, si está `NORTEX_DEMO_TENANT_ID`, también el ID; falla cerrado.
- **Toda escritura se confirma releyendo** desde Nortex. Si lo releído no coincide, el asistente lanza `VerificacionFallida` en vez de decir «listo».
- **Registro de gasto en el repo:** cada llamada queda en `registro-gasto.jsonl` (hora, modelo, prompt resumido, tokens, costo y acumulado) y `registro-gasto.md` se regenera con el resumen legible. Al llegar al corte de US$8 el asistente se detiene y lo dice.
- **Un rechazo de la API no se rodea:** la línea de comandos imprime `BLOCKED` con el error exacto y sale con código 3.

La línea de comandos usa la API de Nortex con la sesión del Demo (se abre en el primer uso, un solo login). `foto /ruta/factura.jpg` manda la foto de una factura. Códigos: 1 error al escribir o verificar en Nortex · 2 falta configuración/credencial o no es el Demo · 3 BLOQUEO de la Meta Model API · 4 corte de presupuesto. El formato de llamadas a herramientas de Ember (`choices[0].message.tool_calls`) y el de imágenes (`image_url` con data URI) no están verificados contra la API real.

## Alta con IA y primera venta guiada

```sh
NORTEX_DEMO_TENANT_ID=<id del Demo> node scripts/corrida-alta-demo.mjs --evidencia /tmp/algo/evidencia.json [--modelo-guion [--sufijo R3]]
```

1. **Foto de la factura** → Ember lee los renglones con la herramienta forzada `proponer_productos` → el asistente muestra la lista (nombre, existencia, precio de venta, costo) → **«sí»** → cada producto se crea en el Demo, se relee por ID y se informa con su ID. Lo que ya existe con el mismo nombre no se duplica; lo que no trae precio de venta impreso o cantidad legible no se agrega: el asistente lo pregunta uno por uno (sin modelo; «saltar» lo deja afuera) y después propone lo aclarado para otro «sí».
2. **Texto dictado** («agregá 20 libras de azúcar morena a 20 córdobas») → `agregar_producto` → aviso si ya hay algo parecido → «sí» → alta con relectura. Si la frase no trae precio o cantidad, se pregunta; nunca se asume cero.
3. **La guía** arranca sola al terminar el alta: caja (si está cerrada, pide el efectivo y un «sí», y pasa por el candado Demo), producto por número, cantidad, «sí». Un «sí» repetido mientras se guarda no escribe otra vez; si algo falla después de mandar la venta, la guía NO la vuelve a registrar. La venta la registra Nortex (precio y total los pone Nortex), se relee el inventario y se muestra el resumen del día con los números del reporte de Nortex.

Sin `META_MODEL_API_KEY` la corrida se niega (`BLOCKED`, código 3). Con `--modelo-guion` corre solo la parte de Nortex: las lecturas del modelo salen de un guion fijo y la evidencia lo marca `modelo: "GUION"`. `--sufijo` (solo con guion) agrega un sufijo a los nombres para repetir la corrida sin chocar con el anti-duplicado. El resultado es COMPLETA (código 0) solo si coinciden la relectura de cada producto, el stock después de la venta y la bitácora de auditoría de Nortex (`PRODUCT_CREATED`, `SALE_CREATED`, `SHIFT_OPENED`); si no, FALLIDA o INTERRUMPIDA (código 1).

## Lo que todavía NO hace

- La lectura de la foto de una factura con el Muse Ember real: en esta versión pide la herramienta forzada (`tool_choice` con `proponer_productos`) y Ember la rechaza con HTTP 400 («only "auto" is supported for tool_choice»), así que el paso de la foto no pasa contra la API real; con `--modelo-guion` sí corre. Las frases dictadas sí corrieron en vivo.
- Voz como audio: hoy entra texto (el dictado del teléfono); no hay transcripción propia.
- Abonos a un fiado, alta de clientes, fiado de un monto suelto sin producto, resumen de la mañana y memoria por negocio.
- `stock_bajo`, `productos_top` y `configurar_negocio_alta` existen solo como esquemas en `src/tools.js`: no tienen ejecutor y el asistente no se los ofrece al modelo.
