# MuseNortex

**El asistente personal de los negocios de Nortex.** Un asistente de voz en español que no solo responde: **ejecuta** el trabajo del negocio. Proyecto individual de Noel Pineda para el hackatón **Muse Ember** de Meta (Cerebral Valley), corriendo íntegramente sobre **Muse Ember vía Meta Model API**.

> **Estado: esqueleto.** Cliente medido, cliente MCP, esquemas de herramientas y tests. **Todavía no se hizo ninguna llamada viva a Ember.**

## Qué es trabajo previo y qué es trabajo nuevo

El evento exige «new work only». Por eso se separa con claridad:

### Plataforma previa (NO es trabajo del hackatón)

**Nortex** es el SaaS de Noel Pineda, anterior al hackatón: facturación electrónica DGI, inventario, fiado/cuentas por cobrar y caja. Vive en su propio repositorio y **no forma parte de esta entrega**. El asistente se conecta a Nortex desde afuera, por su **MCP público** (`https://mcp.somosnortex.com/mcp`) y su API. Nortex se acredita como plataforma preexistente.

### Trabajo nuevo (construido durante la ventana del hackatón, 2026-11-23 → 2026-12-02)

**El asistente MuseNortex: este repo.** Todo lo que hay acá se escribió dentro de la ventana del hackatón, en un repositorio propio y nuevo.

## Qué hace el asistente

- **Voz en español, con voseo.** El dueño le habla como le habla a un empleado de confianza.
- **Ejecuta acciones, con confirmación del dueño:** agregar productos, registrar ventas, anotar fiados y **configurar el negocio en el alta**. Nada se escribe sin el «sí» del dueño.
- **Mata el cuello de botella de la activación:** en el alta, el dueño dicta su negocio y sus primeros productos; el asistente los carga y lo deja vendiendo, sin formularios.
- **Resumen de la mañana:** cuánto se vendió, qué se está acabando, qué se vende más.
- **Memoria por negocio:** recuerda el contexto de cada negocio entre conversaciones.

### Razón económica

Muse Ember cuesta **US$0,10 por millón de tokens de entrada** y **US$0,50 por millón de tokens de salida**. A esas tarifas, atender a cada negocio cuesta centavos: un asistente que hace el trabajo es viable incluso para una pulpería.

## Estructura

| Ruta | Qué es |
| --- | --- |
| `src/ember-client.js` | Cliente medido de chat completions contra la Meta Model API. |
| `src/budget.js` | Matemática de costo, traza de uso y corte duro de presupuesto. |
| `src/mcp-client.js` | Cliente JSON-RPC para el MCP público de Nortex. |
| `src/tools.js` | Esquemas de las herramientas del asistente (sin ejecutores). |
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
| `EMBER_MODEL` | `muse-ember` | ID del modelo. |
| `EMBER_TRACE_PATH` | `./trace/usage.jsonl` | Archivo de traza de uso. |
| `EMBER_BUDGET_CAP_USD` | `8.00` | Tope duro de gasto acumulado. |

> **Nota sobre el modelo:** `muse-ember` es un valor provisional. El ID exacto del modelo (y la base URL) se **confirman en el Paso 0** contra la cuenta de Noel antes de la primera llamada viva.

Garantías:

- **Sin llave no hay llamada.** Si falta `META_MODEL_API_KEY`, el cliente lanza `MissingApiKey` sin tocar la red. La llave nunca se escribe en archivos ni en la traza.
- **Traza de uso.** Cada llamada exitosa agrega **una** línea JSON con `ts`, `prompt_summary` (máx. 120 caracteres), `model`, `tokens_in`, `tokens_out`, `cost_usd` y `total_usd` (acumulado tras esa llamada).
- **Costo.** `cost_usd = tokens_in/1e6 × 0,10 + tokens_out/1e6 × 0,50`.
- **Corte duro a US$8,00.** El evento da US$10 de créditos y pasarse descalifica. El acumulado se deriva de la traza en disco (suma de `cost_usd`), así que el tope sobrevive reinicios. Antes de cada llamada, si el acumulado es ≥ tope, el cliente se niega con `BudgetExceeded`: no llama y no agrega línea de cobro.
- **Falla cerrado.** Si la traza está corrupta, el cliente bloquea (`TraceCorrupt`) en vez de subcontar. Si la API no informa `usage`, se cobra una estimación conservadora marcada con `usage_estimated: true`.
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
| `anotar_fiado` | acción | **sí** | solo Demo |
| `configurar_negocio_alta` | acción | **sí** | solo Demo |

Son **solo esquemas**: en este esqueleto no hay ningún ejecutor de escrituras.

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

## Lo que este esqueleto todavía NO hace

- Ninguna llamada viva a Muse Ember (pendiente: créditos y Paso 0).
- Ninguna escritura en Nortex: no hay ejecutores de acciones.
- Voz, resumen de la mañana y memoria por negocio: diseñados, sin implementar todavía.
