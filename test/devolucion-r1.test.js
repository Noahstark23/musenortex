// Devolución del juez, ronda 1: cada hallazgo bloqueante reproducido como
// conducta (se ejercitan la guía, el asistente y el alta; no se lee código).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { prepararPropuesta } from '../src/alta-productos.js';
import { Asistente } from '../src/asistente.js';
import { EmberClient } from '../src/ember-client.js';
import { GuiaPrimeraVenta } from '../src/guia.js';
import { emberConGuion, nortexFalso } from './fakes.js';
import { FAKE_KEY, tempTracePath } from './helpers.js';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const FOTO = { base64: readFileSync(join(RAIZ, 'fixtures', 'factura-sintetica.jpg')).toString('base64'), mime: 'image/jpeg' };

function armar(t, pasos, opts = {}) {
  const { transport, calls } = emberConGuion(pasos);
  const ember = new EmberClient({ transport, env: { META_MODEL_API_KEY: FAKE_KEY }, tracePath: tempTracePath(t) });
  const nortex = opts.nortex ?? nortexFalso();
  const asistente = new Asistente({ ember, nortex, env: opts.env ?? {} });
  return { asistente, nortex, calls };
}

async function guiaEnConfirmar(nortex) {
  const g = new GuiaPrimeraVenta({ nortex, productos: [{ id: 'p1' }], env: {} });
  await g.iniciar();
  await g.responder('1');
  await g.responder('2');
  assert.equal(g.paso, 'confirmar');
  return g;
}

// ── Hallazgo 1: ventas duplicadas ────────────────────────────────────────

test('R1-1a guía: dos «sí» concurrentes registran UNA sola venta', async () => {
  const nortex = nortexFalso({ productos: [{ id: 'p1', nombre: 'Jabón', precio: 18, stock: 10 }] });
  const g = await guiaEnConfirmar(nortex);
  const [a, b] = await Promise.all([g.responder('sí'), g.responder('sí')]);
  assert.equal(nortex.ventas.length, 1);
  assert.equal(nortex.productos[0].stock, 8);
  const textos = [a?.texto, b?.texto].join('\n');
  assert.match(textos, /Primera venta hecha/);
  assert.match(textos, /estoy guardando/i, 'el segundo «sí» recibe un aviso, no otra venta');
});

test('R1-1b guía: si la relectura posterior a la venta falla, repetir «sí» NO registra otra venta', async () => {
  const nortex = nortexFalso({ productos: [{ id: 'p1', nombre: 'Jabón', precio: 18, stock: 10 }] });
  // Nortex registra la venta pero la relectura no muestra el stock bajado.
  const registrar = nortex.registrarVenta.bind(nortex);
  nortex.registrarVenta = async (d) => {
    const v = await registrar(d);
    nortex.productos[0].stock += d.items[0].cantidad;
    return v;
  };
  const g = await guiaEnConfirmar(nortex);
  const r1 = await g.responder('sí').catch((e) => ({ error: e }));
  assert.equal(nortex.ventas.length, 1);
  assert.notEqual(g.paso, 'confirmar', 'la guía no puede quedar lista para volver a registrar');
  assert.match(r1.texto ?? '', /no la repito|No vuelvo a registrar/i);
  const r2 = await g.responder('sí').catch((e) => ({ error: e }));
  assert.equal(nortex.ventas.length, 1, 'el segundo «sí» no duplica la venta');
  assert.match(r2?.texto ?? '', /No repito la venta/);
});

// ── Hallazgo 2: abrir caja sin confirmación ni candado ───────────────────

test('R1-2a guía: un número no abre la caja; hace falta el «sí» del dueño', async () => {
  const nortex = nortexFalso({ cajaAbierta: false, productos: [{ id: 'p1', nombre: 'Jabón', precio: 18, stock: 4 }] });
  const g = new GuiaPrimeraVenta({ nortex, productos: [{ id: 'p1' }], env: {} });
  await g.iniciar();
  let r = await g.responder('500');
  assert.deepEqual(nortex.escrituras, []);
  assert.match(r.texto, /Voy a abrir la caja con C\$500\.00\. ¿Confirma\? \(sí\/no\)/);
  r = await g.responder('no');
  assert.deepEqual(nortex.escrituras, []);
  assert.match(r.texto, /No abrí la caja/);
  await g.responder('300');
  r = await g.responder('sí');
  assert.deepEqual(nortex.escrituras, ['abrirCaja']);
  assert.match(r.texto, /^Caja abierta con C\$300\.00\. Paso 1 listo\./);
});

test('R1-2b guía: en otro tenant, confirmar la caja NO la abre (candado Demo)', async () => {
  const nortex = nortexFalso({ nombre: 'Ferretería de un cliente real', cajaAbierta: false, productos: [{ id: 'p1', nombre: 'Jabón', precio: 18, stock: 4 }] });
  const g = new GuiaPrimeraVenta({ nortex, productos: [{ id: 'p1' }], env: {} });
  await g.iniciar();
  await g.responder('500');
  await assert.rejects(g.responder('sí'), { name: 'TenantNoEsDemo' });
  assert.deepEqual(nortex.escrituras, []);
});

test('R1-2c guía: mismo nombre de tenant pero otro ID (NORTEX_DEMO_TENANT_ID) tampoco abre la caja', async () => {
  const nortex = nortexFalso({ id: 'impostor', cajaAbierta: false, productos: [{ id: 'p1', nombre: 'Jabón', precio: 18, stock: 4 }] });
  const g = new GuiaPrimeraVenta({ nortex, productos: [{ id: 'p1' }], env: { NORTEX_DEMO_TENANT_ID: 't-demo' } });
  await g.iniciar();
  await g.responder('500');
  await assert.rejects(g.responder('sí'), { name: 'TenantNoEsDemo' });
  assert.deepEqual(nortex.escrituras, []);
});

test('R1-2d guía: dos «sí» concurrentes a la caja la abren una sola vez', async () => {
  const nortex = nortexFalso({ cajaAbierta: false, productos: [{ id: 'p1', nombre: 'Jabón', precio: 18, stock: 4 }] });
  const g = new GuiaPrimeraVenta({ nortex, productos: [{ id: 'p1' }], env: {} });
  await g.iniciar();
  await g.responder('500');
  await Promise.all([g.responder('sí'), g.responder('sí')]);
  assert.deepEqual(nortex.escrituras, ['abrirCaja']);
});

// ── Hallazgo 5: cantidad desconocida -> stock cero ───────────────────────

test('R1-5 alta por foto: un renglón sin cantidad NO se propone con cero unidades; se pregunta', async (t) => {
  const p = prepararPropuesta([{ nombre: 'Jabón de cuaba', precio: 18, costo: 12 }]);
  assert.equal(p.listos.length, 0);
  assert.equal(p.listos.some((x) => x.stock_inicial === 0), false);

  const { asistente, nortex, calls } = armar(t, [
    { tool: 'proponer_productos', args: { productos: [{ nombre: 'Jabón de cuaba', precio: 18, costo: 12 }] } },
  ]);
  let r = await asistente.recibirFoto(FOTO);
  assert.match(r.texto, /¿Cuántas unidades de Jabón de cuaba entran\?/);
  assert.equal(asistente.pendiente, null, 'nada queda listo para escribir sin la cantidad');
  r = await asistente.decir('sí');
  assert.deepEqual(nortex.escrituras, [], '«sí» no es una cantidad');
  r = await asistente.decir('7');
  assert.match(r.texto, /1\) Jabón de cuaba: 7 unidades, a C\$18\.00 \(costo C\$12\.00\)/);
  r = await asistente.decir('sí');
  assert.deepEqual(nortex.productos.map((x) => [x.nombre, x.precio, x.stock, x.costo]), [['Jabón de cuaba', 18, 7, 12]]);
  assert.equal(calls.length, 1, 'aclarar y confirmar no llaman al modelo');
});

test('R1-5b alta por voz: «agregá jabón a 18» sin cantidad pregunta en vez de registrar cero', async (t) => {
  const { asistente, nortex, calls } = armar(t, [{ tool: 'agregar_producto', args: { nombre: 'Jabón de cuaba', precio: 18 } }]);
  let r = await asistente.decir('agregá jabón de cuaba a 18 córdobas');
  assert.match(r.texto, /¿Cuántas unidades de Jabón de cuaba entran\?/);
  assert.equal(asistente.pendiente, null);
  r = await asistente.decir('12');
  assert.match(r.texto, /Jabón de cuaba: 12 unidades, a C\$18\.00/);
  await asistente.decir('sí');
  assert.deepEqual(nortex.productos.map((x) => [x.nombre, x.precio, x.stock]), [['Jabón de cuaba', 18, 12]]);
  assert.equal(calls.length, 1);
});

// ── Hallazgo 6: se pierden los productos pendientes de aclaración ────────

test('R1-6 alta por foto: responder «35» al precio de Cloro lo agrega con su cantidad y costo, sin llamar al modelo', async (t) => {
  const renglones = [
    { nombre: 'Arroz precocido 1 lb', cantidad: 10, costo: 20, precio: 25 },
    { nombre: 'Cloro 1 litro', cantidad: 6, costo: 25 },
  ];
  const { asistente, nortex, calls } = armar(t, [{ tool: 'proponer_productos', args: { productos: renglones } }]);
  let r = await asistente.recibirFoto(FOTO);
  r = await asistente.decir('sí');
  assert.deepEqual(nortex.productos.map((p) => p.nombre), ['Arroz precocido 1 lb']);
  assert.match(r.texto, /¿A cuánto vende Cloro 1 litro\? \(le costó C\$25\.00\)/);
  assert.doesNotMatch(r.texto, /Ahora le enseño a vender/, 'la guía espera a que termine el alta');
  r = await asistente.decir('35');
  assert.match(r.texto, /1\) Cloro 1 litro: 6 unidades, a C\$35\.00 \(costo C\$25\.00\)/);
  assert.equal(calls.length, 1, '«35» no se manda al modelo');
  r = await asistente.decir('sí');
  const cloro = nortex.productos.find((p) => p.nombre === 'Cloro 1 litro');
  assert.deepEqual([cloro.precio, cloro.stock, cloro.costo], [35, 6, 25]);
  assert.match(r.texto, /Ahora le enseño a vender/);
  assert.match(r.texto, /2\) Cloro 1 litro — C\$35\.00 \(hay 6\)/);
});

test('R1-6b aclaración: «saltar» deja ese producto afuera y no inventa nada', async (t) => {
  const renglones = [{ nombre: 'Cloro 1 litro', cantidad: 6, costo: 25 }];
  const { asistente, nortex } = armar(t, [{ tool: 'proponer_productos', args: { productos: renglones } }]);
  let r = await asistente.recibirFoto(FOTO);
  assert.match(r.texto, /¿A cuánto vende Cloro 1 litro\?/);
  r = await asistente.decir('saltar');
  assert.match(r.texto, /No agregué Cloro 1 litro/);
  assert.deepEqual(nortex.escrituras, []);
});

test('R1-6c aclaración: si el dueño contesta el precio antes del «sí», lo listo no se pierde', async (t) => {
  const renglones = [
    { nombre: 'Arroz precocido 1 lb', cantidad: 10, costo: 20, precio: 25 },
    { nombre: 'Cloro 1 litro', cantidad: 6, costo: 25 },
  ];
  const { asistente, nortex, calls } = armar(t, [{ tool: 'proponer_productos', args: { productos: renglones } }]);
  await asistente.recibirFoto(FOTO);
  let r = await asistente.decir('a 35 córdobas');
  assert.deepEqual(nortex.escrituras, []);
  assert.match(r.texto, /1\) Arroz precocido 1 lb: 10 unidades, a C\$25\.00/);
  assert.match(r.texto, /2\) Cloro 1 litro: 6 unidades, a C\$35\.00/);
  r = await asistente.decir('sí');
  assert.deepEqual(nortex.productos.map((p) => [p.nombre, p.precio, p.stock]), [['Arroz precocido 1 lb', 25, 10], ['Cloro 1 litro', 35, 6]]);
  assert.equal(calls.length, 1);
});
