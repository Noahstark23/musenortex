import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { test } from 'node:test';

import { Asistente, HERRAMIENTAS_ACTIVAS, MAX_TOKENS_RESPUESTA } from '../src/asistente.js';
import { EmberClient, EmberHttpError } from '../src/ember-client.js';
import { escribirResumenGasto, renderResumenGasto } from '../src/gasto.js';
import { readTrace } from '../src/budget.js';
import { emberConGuion, nortexFalso } from './fakes.js';
import { FAKE_KEY, tempTracePath } from './helpers.js';

function armar(t, pasos, opts = {}) {
  const tracePath = tempTracePath(t);
  const { transport, calls } = emberConGuion(pasos, opts.uso);
  const ember = new EmberClient({
    transport,
    env: { META_MODEL_API_KEY: FAKE_KEY },
    tracePath,
    budgetCapUsd: opts.cap ?? 8,
  });
  const nortex = opts.nortex ?? nortexFalso();
  const asistente = new Asistente({ ember, nortex, env: {} });
  return { asistente, nortex, calls, tracePath };
}

test('asistente: los cuatro comandos de punta a punta, con «sí» antes de cada escritura', async (t) => {
  const { asistente, nortex, calls, tracePath } = armar(t, [
    { tool: 'agregar_producto', args: { nombre: 'Gaseosa Roja 500ml', precio: 25, stock_inicial: 24 } },
    { tool: 'registrar_venta', args: { items: [{ producto: 'Gaseosa Roja 500ml', cantidad: 3 }], forma_pago: 'efectivo' } },
    { tool: 'anotar_fiado', args: { cliente: 'Cliente Sintético Uno', items: [{ producto: 'Gaseosa Roja 500ml', cantidad: 2 }] } },
    { tool: 'ventas_de_hoy', args: {} },
  ], { nortex: nortexFalso({ clientes: [{ id: 'c1', nombre: 'Cliente Sintético Uno', limite: 500, deuda: 0 }] }) });

  let r = await asistente.decir('Agregá el producto Gaseosa Roja 500ml a C$25 con 24 unidades');
  assert.equal(r.texto, 'Voy a agregar Gaseosa Roja 500ml a C$25.00 con 24 unidades. ¿Confirma? (sí/no)');
  assert.deepEqual(nortex.escrituras, [], 'nada se escribe antes del sí');
  r = await asistente.decir('sí');
  assert.match(r.texto, /^Listo\. Gaseosa Roja 500ml quedó a C\$25\.00 con 24 unidades \(ID p1\)\.\n\nAhora le enseño a vender/);
  assert.equal(r.guia, 'producto', 'apenas termina el alta, arranca la guía de la primera venta');

  r = await asistente.decir('Registrá una venta de 3 Gaseosa Roja 500ml');
  assert.match(r.texto, /¿Confirma\?/);
  r = await asistente.decir('Sí, dale');
  assert.equal(r.texto, 'Listo. Venta registrada: factura F-0001 por C$75.00.');

  // 087: el fiado es una venta al crédito (cliente + producto), no un monto suelto.
  r = await asistente.decir('Fiale 2 Gaseosa Roja 500ml a Cliente Sintético Uno');
  assert.equal(r.texto, 'Voy a anotar un fiado a Cliente Sintético Uno: 2 Gaseosa Roja 500ml a C$25.00. Son C$50.00 al crédito. Hoy debe C$0.00 y quedará debiendo C$50.00. ¿Confirma? (sí/no)');
  r = await asistente.decir('si');
  assert.equal(r.texto, 'Listo. Fiado anotado a Cliente Sintético Uno: factura F-0002 por C$50.00. Ahora debe C$50.00.');

  r = await asistente.decir('¿Cuánto vendí hoy?');
  assert.equal(r.texto, 'Hoy lleva C$125.00 en 2 ventas.');

  assert.deepEqual(nortex.escrituras, ['crearProducto', 'registrarVenta', 'registrarVenta']);
  // Confirmar no llama al modelo: 4 comandos = 4 llamadas, todas asentadas.
  assert.equal(calls.length, 4);
  assert.equal(readTrace(tracePath).length, 4);
});

test('asistente: cada llamada manda solo las herramientas activas y un max_tokens acotado', async (t) => {
  const { asistente, calls } = armar(t, [{ content: 'Buenas.' }]);
  await asistente.decir('Hola');
  const body = calls[0].body;
  assert.deepEqual(body.tools.map((x) => x.function.name).sort(), [...HERRAMIENTAS_ACTIVAS].sort());
  assert.equal(body.max_tokens, MAX_TOKENS_RESPUESTA);
  assert.equal(body.messages[0].role, 'system');
  assert.match(body.messages[0].content, /español neutro/);
});

test('asistente: «no» cancela y otra frase descarta la acción pendiente, sin escribir', async (t) => {
  const venta = { tool: 'anotar_fiado', args: { cliente: 'Cliente Uno', items: [{ producto: 'Jabón', cantidad: 5 }] } };
  const { asistente, nortex } = armar(t, [venta, venta, { content: 'De nada.' }, { content: '¿Sí a qué?' }], {
    nortex: nortexFalso({ productos: [{ id: 'p1', nombre: 'Jabón', precio: 10, stock: 20, unidad: 'unidad' }], clientes: [{ id: 'c1', nombre: 'Cliente Uno', limite: 500, deuda: 0 }] }),
  });

  assert.match((await asistente.decir('Fiale 5 jabones a Cliente Uno')).texto, /Son C\$50\.00 al crédito\..*¿Confirma\?/);
  assert.equal((await asistente.decir('no')).texto, 'Cancelado. No hice ningún cambio.');

  await asistente.decir('Fiale 5 jabones a Cliente Uno');
  assert.notEqual(asistente.pendiente, null);
  await asistente.decir('gracias'); // ni sí ni no: se descarta
  assert.equal(asistente.pendiente, null);
  // Un «sí» suelto, sin nada pendiente, no ejecuta nada: va al modelo como cualquier frase.
  assert.equal((await asistente.decir('sí')).texto, '¿Sí a qué?');
  assert.deepEqual(nortex.escrituras, []);
});

test('asistente: sin llamada a herramienta devuelve el texto del modelo', async (t) => {
  const { asistente } = armar(t, [{ content: '¿A qué precio lo agrego?' }]);
  assert.equal((await asistente.decir('Agregá jabón')).texto, '¿A qué precio lo agrego?');
});

test('asistente: argumentos inválidos o herramienta fuera de la lista no escriben nada', async (t) => {
  const { asistente, nortex } = armar(t, [
    { tool: 'agregar_producto', args: { nombre: 'Jabón' } },
    { tool: 'configurar_negocio_alta', args: {} },
    { tool: 'borrar_todo', args: {} },
  ]);
  assert.match((await asistente.decir('Agregá jabón')).texto, /precio/);
  assert.equal((await asistente.decir('Dame de alta el negocio')).texto, 'Eso todavía no lo sé hacer.');
  assert.equal((await asistente.decir('Borrá todo')).texto, 'Eso todavía no lo sé hacer.');
  assert.equal(asistente.pendiente, null);
  assert.deepEqual(nortex.escrituras, []);
});

test('asistente: al llegar al corte se detiene, lo dice y no llama al modelo', async (t) => {
  // Cada llamada cuesta US$0,0006 y reserva lo peor que puede costar (el cuerpo
  // más MAX_TOKENS_RESPUESTA de salida: algo más de US$0,002 desde la 086). Con
  // tope US$0,0033 pasan 2 (0 + reserva y 0,0006 + reserva entran) y la 3.ª se
  // corta (0,0012 + reserva no entra): el máximo nunca se cruza (J-60).
  const { asistente, calls, tracePath } = armar(
    t,
    [{ tool: 'ventas_de_hoy' }, { tool: 'ventas_de_hoy' }, { tool: 'ventas_de_hoy' }],
    { cap: 0.0033, uso: { promptTokens: 1000, completionTokens: 1000 } },
  );
  await asistente.decir('¿Cuánto vendí hoy?');
  await asistente.decir('¿Cuánto vendí hoy?');
  const r = await asistente.decir('¿Cuánto vendí hoy?');
  assert.equal(r.detenido, true);
  assert.match(r.texto, /tope de gasto/);
  assert.equal(asistente.detenido, true);
  assert.equal(calls.length, 2);
  assert.equal(readTrace(tracePath).length, 2);
});

test('asistente: un rechazo de la API por facturación sube con el error exacto y no se asienta gasto', async (t) => {
  const { asistente, tracePath } = armar(t, [{ status: 402, body: '{"error":"insufficient_credits"}' }]);
  await assert.rejects(asistente.decir('¿Cuánto vendí hoy?'), (err) => {
    assert.ok(err instanceof EmberHttpError);
    assert.equal(err.status, 402);
    assert.match(err.message, /insufficient_credits/);
    return true;
  });
  assert.equal(existsSync(tracePath), false);
});

test('registro de gasto: el resumen legible sale de la traza y cuadra con ella', async (t) => {
  const { asistente, tracePath } = armar(t, [{ tool: 'ventas_de_hoy' }, { content: 'Buenas.' }]);
  await asistente.decir('¿Cuánto vendí hoy?');
  await asistente.decir('Hola | qué tal');
  const resumenPath = join(dirname(tracePath), 'resumen.md');
  const texto = escribirResumenGasto(tracePath, resumenPath, 8);
  assert.equal(readFileSync(resumenPath, 'utf8'), texto);

  const entradas = readTrace(tracePath);
  assert.match(texto, /Llamadas registradas: \*\*2\*\*/);
  assert.match(texto, /Tokens de entrada \/ salida: \*\*800\*\* \/ \*\*80\*\*/);
  // 2 × (400 × 1e-7 + 40 × 5e-7) = US$0,00012
  assert.equal(entradas[1].total_usd, 0.00012);
  assert.match(texto, /Gasto acumulado: \*\*US\$0\.000120\*\*/);
  assert.match(texto, /dentro del presupuesto/);
  assert.match(texto, /\| 1 \| .* \| muse-ember \| ¿Cuánto vendí hoy\? \| 400 \| 40 \| US\$0\.000060 \| US\$0\.000060 \|/);
  assert.match(texto, /Hola \\\| qué tal/, 'las barras del prompt no rompen la tabla');
});

test('registro de gasto: sin llamadas lo dice; en el tope marca el corte', () => {
  assert.match(renderResumenGasto([], 8), /Todavía no se hizo ninguna llamada/);
  const enTope = renderResumenGasto(
    [{ ts: 't', model: 'm', prompt_summary: 'p', tokens_in: 0, tokens_out: 16_000_000, cost_usd: 8, total_usd: 8 }],
    8,
  );
  assert.match(enTope, /CORTE ALCANZADO/);
});
