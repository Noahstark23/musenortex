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

// Juez ronda 1 (Z1): Number(true) es 1 y Number([10]) es 10 — tampoco son una
// existencia. Por el adaptador HTTP real, como lo reprodujo el juez.
for (const raro of [true, [10], '0x0A']) {
  test(`Y4 por HTTP: Nortex devuelve existencia ${JSON.stringify(raro)} en la relectura previa -> no escribe y dice el motivo`, async () => {
    const h = nortexHttpConLogin();
    h.catalogo.push({ id: 'p1', name: 'Frijol', price: 18, cost: 15, stock: 10, unit: 'libra' });
    let pisar = false;
    const transport = async (url, init) => {
      const r = await h.transport(url, init);
      if (pisar && new URL(url).pathname === '/api/products' && (init.method ?? 'GET') === 'GET') {
        const body = structuredClone(await r.json());
        for (const p of body) p.stock = raro;
        return { ...r, json: async () => body };
      }
      return r;
    };
    const nortex = puertoNortexApi({ base: 'https://nortex.test', token: 'tok-cli-falso' }, { transport });
    const g = new GuiaPrimeraVenta({ nortex, productos: [{ id: 'p1' }], env: {} });
    await g.iniciar();
    await g.responder('1');
    await g.responder('1');
    pisar = true;
    const r = await g.responder('sí');
    assert.equal(h.ventas.length, 0, 'Se registró una venta con existencia no numérica');
    assert.equal(h.catalogo[0].stock, 10);
    assert.match(r.texto, /no inform[oó] la existencia/i);
    assert.match(r.texto, /No registré la venta/);
  });
}

for (const ausente of [null, '', 'diez', true, [10]]) {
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
 * Guía contra el adaptador HTTP real. `cambiar(ruta, producto)` corre en cada
 * POST antes de que Nortex lo procese: con ruta '/api/sales' es la
 * reproducción del juez (el producto cambia después de la última relectura y
 * antes de que Nortex guarde la venta); con '/api/quotations', el cambio entra
 * justo antes de que Nortex fije los términos de la venta.
 */
async function guiaHttp(cambiar, { unidad = 'libra' } = {}) {
  const h = nortexHttpConLogin();
  h.catalogo.push({ id: 'p1', name: 'Frijol', price: 18, cost: 15, stock: 10, unit: unidad });
  const transport = async (url, init) => {
    if (init.method === 'POST') cambiar(new URL(url).pathname, h.catalogo[0]);
    return h.transport(url, init);
  };
  const nortex = puertoNortexApi({ base: 'https://nortex.test', token: 'tok-cli-falso' }, { transport, ahora: () => new Date('2026-11-24T20:00:00Z') });
  const g = new GuiaPrimeraVenta({ nortex, productos: [{ id: 'p1' }], env: {} });
  await g.iniciar();
  await g.responder('1');
  const propuesta = await g.responder('2');
  return { h, g, propuesta };
}

const enVenta = (f) => (ruta, p) => { if (ruta === '/api/sales') f(p); };
const alCotizar = (f) => (ruta, p) => { if (ruta === '/api/quotations') f(p); };

/** Lo guardado es exactamente lo confirmado: 2 <unidad> a C$18 = C$36, stock 10 -> 8. */
function guardadoComoConfirmado(h, { unidad = 'libra' } = {}) {
  assert.equal(h.ventas.length, 1);
  assert.equal(Number(h.ventas[0].total), 36, `se guardó una venta de C$${h.ventas[0].total} después de confirmar dos ${unidad}s a C$18`);
  assert.deepEqual(h.ventas[0].lineas, [{ productId: 'p1', quantity: 2, unitPrice: 18, unitAtSale: unidad }]);
  assert.equal(h.catalogo[0].stock, 8);
}

test('Y1: el precio cambia (C$18 -> C$20) entre la última lectura y el guardado -> se guarda C$36, lo confirmado', async () => {
  const { h, g, propuesta } = await guiaHttp(enVenta((p) => { p.price = 20; }));
  assert.match(propuesta.texto, /2 libras de Frijol a C\$18\.00/);
  const r = await g.responder('sí');
  guardadoComoConfirmado(h);
  assert.equal(r.guia, 'hecho');
  assert.match(r.texto, /Factura A-100 por C\$36\.00/);
});

test('Y1 variante: el precio cambia antes de que Nortex fije la venta -> no escribe y vuelve a pedir el «sí» con C$20 a la vista', async () => {
  const { h, g } = await guiaHttp(alCotizar((p) => { p.price = 20; }));
  const r = await g.responder('sí');
  assert.equal(h.ventas.length, 0, 'Se guardó una venta a C$40 después de confirmar dos libras a C$18');
  assert.equal(h.catalogo[0].stock, 10);
  assert.equal(g.paso, 'confirmar');
  assert.match(r.texto, /el precio pasó de C\$18\.00 a C\$20\.00/);
  assert.match(r.texto, /No registré la venta/);
  assert.match(r.texto, /2 libras de Frijol a C\$20\.00/);
  const r2 = await g.responder('sí');
  assert.equal(r2.guia, 'hecho');
  assert.equal(h.ventas.length, 1);
  assert.equal(Number(h.ventas[0].total), 40);
});

test('Y2: la unidad cambia (libra -> arroba) entre la última lectura y el guardado -> se guardan 2 libras a C$18, lo confirmado', async () => {
  const { h, g, propuesta } = await guiaHttp(enVenta((p) => { p.unit = 'arroba'; }));
  assert.match(propuesta.texto, /2 libras de Frijol a C\$18\.00/);
  await g.responder('sí');
  guardadoComoConfirmado(h);
  assert.doesNotMatch(JSON.stringify(h.ventas), /arroba/, 'Registró arrobas después de confirmar libras');
});

test('Y2 variante: la unidad cambia antes de que Nortex fije la venta -> no escribe y vuelve a pedir el «sí» con arrobas a la vista', async () => {
  const { h, g } = await guiaHttp(alCotizar((p) => { p.unit = 'arroba'; }));
  const r = await g.responder('sí');
  assert.equal(h.ventas.length, 0, 'Registró dos arrobas después de confirmar dos libras');
  assert.equal(h.catalogo[0].stock, 10);
  assert.equal(g.paso, 'confirmar', 'se vuelve a pedir el «sí» con el dato nuevo');
  assert.match(r.texto, /No registré la venta/);
  assert.match(r.texto, /2 arrobas de Frijol a C\$18\.00/);
  const r2 = await g.responder('sí');
  assert.equal(r2.guia, 'hecho');
  assert.equal(h.ventas.length, 1);
  assert.equal(h.ventas[0].lineas[0].unitAtSale, 'arroba');
});

test('Y2 con unidad confirmada vacía («2 unidades»), cambia a arroba en el guardado -> se guardan 2 unidades a C$18 (juez ronda 1, Z2)', async () => {
  const { h, g, propuesta } = await guiaHttp(enVenta((p) => { p.unit = 'arroba'; }), { unidad: null });
  assert.match(propuesta.texto, /2 unidades de Frijol a C\$18\.00/);
  await g.responder('sí');
  guardadoComoConfirmado(h, { unidad: 'unidad' });
  assert.doesNotMatch(JSON.stringify(h.ventas), /arroba/, 'Registró arrobas sin unidad confirmada');
});

test('Y2 con unidad confirmada vacía, cambia a arroba antes de fijar la venta -> no escribe', async () => {
  const { h, g } = await guiaHttp(alCotizar((p) => { p.unit = 'arroba'; }), { unidad: null });
  const r = await g.responder('sí');
  assert.equal(h.ventas.length, 0);
  assert.equal(h.catalogo[0].stock, 10);
  assert.equal(g.paso, 'confirmar');
  assert.match(r.texto, /2 arrobas de Frijol/);
});

test('Y3 control: sin cambios, una sola venta con el precio y la unidad confirmados', async () => {
  const { h, g } = await guiaHttp(() => {});
  const r = await g.responder('sí');
  assert.equal(r.guia, 'hecho');
  guardadoComoConfirmado(h);
  assert.deepEqual(h.cotizaciones.map((q) => q.status), ['CONVERTED'], 'una proforma, consumida por la venta');
});
