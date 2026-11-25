// Devolución del juez del 032 (bloqueantes A y B), reproducciones Y1, Y2 e Y4
// convertidas en pruebas del repo, tal como el juez las corrió: guía de la
// primera venta contra el adaptador HTTP real (src/nortex-api.js) con un
// Nortex HTTP falso, o contra el puerto en memoria.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { GuiaPrimeraVenta } from '../src/guia.js';
import { puertoNortexApi } from '../src/nortex-api.js';
import { nortexFalso, nortexHttpConLogin } from './fakes.js';

// ── Bloqueante B — sin existencia comprobable no hay venta ─────────────────

test('Y4: la relectura previa a vender no trae la existencia -> no escribe y dice el motivo', async () => {
  const n = nortexFalso({ productos: [{ id: 'p1', nombre: 'Jabón', precio: 18, stock: 10, unidad: 'unidad' }] });
  const g = new GuiaPrimeraVenta({ nortex: n, productos: [{ id: 'p1' }], env: {} });
  await g.iniciar();
  await g.responder('1');
  await g.responder('2');
  const leer = n.leerProducto;
  n.leerProducto = async (id) => ({ ...(await leer(id)), stock: undefined });
  const r = await g.responder('sí');
  assert.equal(n.ventas.length, 0, 'Escribió aunque no pudo leer la existencia antes de vender');
  assert.deepEqual(n.escrituras, []);
  assert.equal(n.productos[0].stock, 10);
  assert.doesNotMatch(r.texto, /NaN|undefined|null/, 'un dato que falta se dice, no se muestra crudo');
  assert.match(r.texto, /no inform[oó] la existencia/i);
  assert.match(r.texto, /No registré la venta/);
  assert.notEqual(g.paso, 'revisar', 'no se escribió nada: no hay venta que revisar');
});

for (const ausente of [null, '', 'diez']) {
  test(`Y4 variante: existencia ${JSON.stringify(ausente)} en la relectura previa -> no escribe`, async () => {
    const n = nortexFalso({ productos: [{ id: 'p1', nombre: 'Jabón', precio: 18, stock: 10, unidad: 'unidad' }] });
    const g = new GuiaPrimeraVenta({ nortex: n, productos: [{ id: 'p1' }], env: {} });
    await g.iniciar();
    await g.responder('1');
    await g.responder('2');
    n.productos[0].stock = ausente;
    const r = await g.responder('sí');
    assert.equal(n.ventas.length, 0);
    assert.deepEqual(n.escrituras, []);
    assert.match(r.texto, /No registré la venta/);
  });
}

// ── Bloqueante A — se guarda exactamente lo confirmado, o no se escribe ────

/**
 * Guía contra el adaptador HTTP real. `cambiarEnPost` cambia el producto en
 * Nortex justo cuando llega el POST de la venta: después de la última
 * relectura del asistente y antes de que Nortex guarde (la reproducción del juez).
 */
async function guiaHttp(cambiarEnPost) {
  const h = nortexHttpConLogin();
  h.catalogo.push({ id: 'p1', name: 'Frijol', price: 18, cost: 15, stock: 10, unit: 'libra' });
  const transport = async (url, init) => {
    if (new URL(url).pathname === '/api/sales' && init.method === 'POST') cambiarEnPost(h.catalogo[0]);
    return h.transport(url, init);
  };
  const nortex = puertoNortexApi({ base: 'https://nortex.test', token: 'tok-cli-falso' }, { transport, ahora: () => new Date('2026-11-24T20:00:00Z') });
  const g = new GuiaPrimeraVenta({ nortex, productos: [{ id: 'p1' }], env: {} });
  await g.iniciar();
  await g.responder('1');
  const propuesta = await g.responder('2');
  return { h, g, propuesta };
}

test('Y2: la unidad cambia (libra -> arroba) entre la última lectura y el guardado -> no escribe y vuelve a pedir confirmación', async () => {
  const { h, g, propuesta } = await guiaHttp((p) => { p.unit = 'arroba'; });
  assert.match(propuesta.texto, /2 libras de Frijol a C\$18\.00/);
  const r = await g.responder('sí');
  assert.equal(h.ventas.length, 0, 'Registró dos arrobas después de confirmar dos libras');
  assert.equal(h.catalogo[0].stock, 10);
  assert.notEqual(g.paso, 'hecho');
  assert.equal(g.paso, 'confirmar', 'se vuelve a pedir el «sí» con el dato nuevo');
  assert.match(r.texto, /No registré la venta/);
  assert.match(r.texto, /arrobas? de Frijol/, 'la nueva propuesta muestra la unidad nueva');
  // Con el dato nuevo a la vista, un «sí» nuevo sí registra lo que se ve.
  const r2 = await g.responder('sí');
  assert.equal(r2.guia, 'hecho');
  assert.equal(h.ventas.length, 1);
  assert.equal(h.catalogo[0].stock, 8);
});

test('Y3 control: sin cambios, una sola venta con el precio y la unidad confirmados', async () => {
  const { h, g } = await guiaHttp(() => {});
  const r = await g.responder('sí');
  assert.equal(r.guia, 'hecho');
  assert.equal(h.ventas.length, 1);
  assert.equal(Number(h.ventas[0].total), 36);
  assert.equal(h.catalogo[0].stock, 8);
});

// Y1 NO está resuelto y queda a la vista como `todo`: corre en cada `npm test`
// y su resultado se informa, pero no tumba la suite. Nortex calcula el precio
// de la línea desde el producto dentro de su transacción
// (calculateAuthoritativeUnitPrice) e ignora el precio que manda el cliente:
// un cambio de precio que entra entre la última relectura y el guardado no se
// puede atar desde el asistente. Hace falta que Nortex acepte un precio
// esperado por línea y rechace si no coincide (o vender desde una proforma).
// Hoy la venta queda y el asistente lo detecta después: «salió por C$40.00 y
// esperaba C$36.00», sin repetirla (guía en 'revisar').
test('Y1: el precio cambia (C$18 -> C$20) entre la última lectura y el guardado -> no debería cobrar sin nueva confirmación', {
  todo: 'necesita que Nortex condicione la venta al precio confirmado (PREGUNTA a Noel, trabajo 042)',
}, async () => {
  const { h, g } = await guiaHttp((p) => { p.price = 20; });
  const r = await g.responder('sí');
  // Lo que hoy sí está garantizado: no dice «hecho» y avisa la diferencia.
  assert.notEqual(g.paso, 'hecho');
  assert.match(r.texto, /salió por C\$40\.00 y esperaba C\$36\.00/);
  // Lo que falta: que no se guarde.
  assert.equal(h.ventas.length, 0, 'Se guardó y descontó una venta a C$40 después de confirmar dos libras a C$18');
});
