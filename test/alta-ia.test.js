// Alta de productos con IA + guía de la primera venta, de punta a punta con
// transporte falso de Ember y un Nortex Demo en memoria.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { HERRAMIENTA_LECTURA, leerFoto, prepararPropuesta } from '../src/alta-productos.js';
import { Asistente } from '../src/asistente.js';
import { readTrace } from '../src/budget.js';
import { EmberClient } from '../src/ember-client.js';
import { GuiaPrimeraVenta, describirResumen, leerNumero } from '../src/guia.js';
import { emberConGuion, nortexFalso } from './fakes.js';
import { FAKE_KEY, tempTracePath } from './helpers.js';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const FACTURA = JSON.parse(readFileSync(join(RAIZ, 'fixtures', 'factura-sintetica.json'), 'utf8'));
const FOTO = { base64: readFileSync(join(RAIZ, 'fixtures', 'factura-sintetica.jpg')).toString('base64'), mime: 'image/jpeg' };

function armar(t, pasos, opts = {}) {
  const tracePath = tempTracePath(t);
  const { transport, calls } = emberConGuion(pasos);
  const ember = new EmberClient({ transport, env: { META_MODEL_API_KEY: FAKE_KEY }, tracePath, budgetCapUsd: opts.cap ?? 8 });
  const nortex = opts.nortex ?? nortexFalso();
  const asistente = new Asistente({ ember, nortex, env: opts.env ?? {} });
  return { asistente, nortex, calls, tracePath };
}

const lecturaFactura = { tool: 'proponer_productos', args: { productos: FACTURA.renglones } };

test('alta por foto: propuesta -> un «sí» -> 9 productos creados y releídos por ID -> arranca la guía', async (t) => {
  const { asistente, nortex, calls, tracePath } = armar(t, [lecturaFactura]);

  let r = await asistente.recibirFoto(FOTO);
  // La foto viaja como imagen y se fuerza la herramienta de lectura.
  const body = calls[0].body;
  assert.equal(body.messages[1].content[1].type, 'image_url');
  assert.match(body.messages[1].content[1].image_url.url, /^data:image\/jpeg;base64,\/9j\//);
  assert.deepEqual(body.tool_choice, { type: 'function', function: { name: 'proponer_productos' } });
  assert.deepEqual(body.tools, [HERRAMIENTA_LECTURA]);

  assert.match(r.texto, /^Encontré 9 productos para agregar:\n1\) Aceite vegetal 900 ml: 12 unidades, a C\$72\.00 \(costo C\$62\.00\)/);
  assert.match(r.texto, /2\) Frijol negro \(libra\): 25 libras, a C\$26\.00/);
  assert.match(r.texto, /¿Agrego estos 9 productos con su existencia\? \(sí\/no\)$/);
  assert.deepEqual(nortex.escrituras, [], 'nada se escribe antes del sí');

  r = await asistente.decir('sí');
  assert.equal(nortex.productos.length, 9);
  assert.equal(r.datos.creados.length, 9);
  assert.deepEqual(r.datos.omitidos, []);
  for (const [i, renglon] of FACTURA.renglones.entries()) {
    const p = nortex.productos[i];
    assert.equal(p.nombre, renglon.nombre);
    assert.equal(p.precio, renglon.precio);
    assert.equal(p.costo, renglon.costo);
    assert.equal(p.stock, renglon.cantidad);
    assert.equal(r.datos.creados[i].id, p.id);
  }
  assert.match(r.texto, /^Listo\. Quedaron 9 productos registrados en Nortex \(lo releí para confirmar\):/);
  assert.match(r.texto, /- Fósforos \(caja\): C\$4\.00, 30 en existencia \(ID p7\)/);
  assert.match(r.texto, /Ahora le enseño a vender/);
  assert.match(r.texto, /Paso 1 de 3 — la caja: ya está abierta/);
  assert.match(r.texto, /Paso 2 de 3 — qué vendió\. Toque el número del producto:\n1\) Aceite vegetal 900 ml — C\$72\.00 \(hay 12\)/);
  assert.equal(r.guia, 'producto');

  // Guía: un toque por paso, sin llamar al modelo.
  r = await asistente.decir('2');
  assert.equal(r.texto, '¿Cuántas libras de Frijol negro (libra) vendió? (hay 25)');
  r = await asistente.decir('3');
  assert.match(r.texto, /^Paso 3 de 3 — confirmar\. Voy a registrar: 3 libras de Frijol negro \(libra\) a C\$26\.00 cada una, pago en efectivo\./);
  assert.deepEqual(nortex.escrituras.filter((e) => e === 'registrarVenta'), [], 'la venta espera el sí');
  r = await asistente.decir('sí');
  assert.match(r.texto, /^¡Primera venta hecha! Factura F-0001 por C\$78\.00\. A Frijol negro \(libra\) le quedan 22\./);
  assert.match(r.texto, /Así va su día \(2026-11-24\): lleva C\$78\.00 vendidos en 1 venta\./);
  assert.match(r.texto, /para vender solo dígame, por ejemplo: «vendí 2 de Frijol negro \(libra\)»/);
  assert.equal(r.guia, 'hecho');
  assert.equal(nortex.productos[1].stock, 22);

  // Una sola llamada al modelo en todo el recorrido: la lectura de la foto.
  assert.equal(calls.length, 1);
  assert.equal(readTrace(tracePath).length, 1);
});

test('alta por foto: lo que no trae precio de venta NO se agrega y se pregunta', async (t) => {
  const renglones = [
    { nombre: 'Arroz precocido 1 lb', cantidad: 10, costo: 20, precio: 26 },
    { nombre: 'Cloro 1 litro', cantidad: 6, costo: 25 },
  ];
  const { asistente, nortex } = armar(t, [{ tool: 'proponer_productos', args: { productos: renglones } }]);
  let r = await asistente.recibirFoto(FOTO);
  assert.match(r.texto, /Encontré 1 producto para agregar:\n1\) Arroz precocido 1 lb/);
  assert.match(r.texto, /A este le falta un dato, así que no lo agrego todavía\. Se lo pregunto después de su «sí»:\n- Cloro 1 litro: 6 unidades, sin precio de venta \(costo C\$25\.00\)/);
  r = await asistente.decir('sí');
  assert.deepEqual(nortex.productos.map((p) => p.nombre), ['Arroz precocido 1 lb']);
  assert.match(r.texto, /¿A cuánto vende Cloro 1 litro\? \(le costó C\$25\.00\)/);
});

test('alta por foto: el modelo NO pone precio de venta a partir del costo (prepararPropuesta)', () => {
  const p = prepararPropuesta([
    { nombre: 'A', cantidad: 2, costo: 10 },
    { nombre: 'B', cantidad: 2, costo: 10, precio: 0 },
    { nombre: '  ', precio: 5 },
    { nombre: 'C', cantidad: 1, precio: 5 },
    { nombre: 'c', precio: 6 },
    { nombre: 'D', precio: 7 },
  ]);
  assert.deepEqual(p.listos, [{ nombre: 'C', stock_inicial: 1, precio: 5 }]);
  assert.deepEqual(p.incompletos.map((x) => [x.nombre, x.faltan]), [['A', ['precio']], ['B', ['precio']], ['D', ['cantidad']]]);
  assert.deepEqual(p.descartados.map((d) => d.motivo), ['sin nombre', 'repetido en la factura']);
});

test('alta por foto: un producto que ya existe se omite y los demás quedan', async (t) => {
  const nortex = nortexFalso({ productos: [{ id: 'p0', nombre: 'Atún en agua 140 g', precio: 48, stock: 3 }] });
  const { asistente } = armar(t, [lecturaFactura], { nortex });
  await asistente.recibirFoto(FOTO);
  const r = await asistente.decir('sí');
  assert.equal(r.datos.creados.length, 8);
  assert.equal(r.datos.omitidos.length, 1);
  assert.match(r.texto, /No pude con este:\n- Atún en agua 140 g: Ya existe Atún en agua 140 g \(ID p0, C\$48\.00, 3 en existencia\)\. No lo dupliqué\./);
  assert.equal(nortex.productos.filter((p) => p.nombre === 'Atún en agua 140 g').length, 1);
});

test('alta por foto: si el negocio conectado no es el Demo, no escribe NADA', async (t) => {
  const nortex = nortexFalso({ nombre: 'Ferretería de un cliente real' });
  const { asistente } = armar(t, [lecturaFactura], { nortex });
  await asistente.recibirFoto(FOTO);
  await assert.rejects(asistente.decir('sí'), { name: 'TenantNoEsDemo' });
  assert.deepEqual(nortex.escrituras, []);
});

test('alta por foto: con NORTEX_DEMO_TENANT_ID, un tenant con el mismo nombre pero otro ID no se toca', async (t) => {
  const nortex = nortexFalso({ id: 'tenant-impostor' });
  const { asistente } = armar(t, [lecturaFactura], { nortex, env: { NORTEX_DEMO_TENANT_ID: 't-demo' } });
  await asistente.recibirFoto(FOTO);
  await assert.rejects(asistente.decir('sí'), { name: 'TenantNoEsDemo' });
  assert.deepEqual(nortex.escrituras, []);
});

test('alta por foto: «no» cancela sin escribir', async (t) => {
  const { asistente, nortex } = armar(t, [lecturaFactura]);
  await asistente.recibirFoto(FOTO);
  assert.equal((await asistente.decir('no')).texto, 'Cancelado. No hice ningún cambio.');
  assert.deepEqual(nortex.escrituras, []);
});

test('leerFoto: formato no aceptado no llama al modelo', async (t) => {
  const { transport, calls } = emberConGuion([]);
  const ember = new EmberClient({ transport, env: { META_MODEL_API_KEY: FAKE_KEY }, tracePath: tempTracePath(t) });
  await assert.rejects(leerFoto(ember, { base64: 'AAAA', mime: 'application/pdf' }), { name: 'ArgumentosInvalidos' });
  await assert.rejects(leerFoto(ember, { base64: '', mime: 'image/png' }), { name: 'ArgumentosInvalidos' });
  assert.equal(calls.length, 0);
});

test('alta por voz/texto dictado: «agregá 20 libras de arroz a 18 córdobas» -> aviso de parecidos -> sí -> guía', async (t) => {
  const nortex = nortexFalso({ productos: [{ id: 'p0', nombre: 'Arroz (libra)', precio: 18, stock: 92, unidad: 'unidad' }] });
  const { asistente, calls } = armar(
    t,
    [{ tool: 'agregar_producto', args: { nombre: 'Arroz precocido', precio: 18, stock_inicial: 20, unidad: 'libra' } }],
    { nortex },
  );
  let r = await asistente.decir('agregá 20 libras de arroz precocido a 18 córdobas');
  assert.equal(
    r.texto,
    'Ojo: ya tiene Arroz (libra) (C$18.00, hay 92). Si es otro producto, siga.\nVoy a agregar Arroz precocido a C$18.00 con 20 libras. ¿Confirma? (sí/no)',
  );
  assert.deepEqual(nortex.escrituras, []);
  r = await asistente.decir('sí');
  assert.match(r.texto, /^Listo\. Arroz precocido quedó a C\$18\.00 con 20 libras \(ID p2\)\.\n\nAhora le enseño a vender/);
  // La guía ofrece SOLO lo que el dueño acaba de dar de alta.
  assert.match(r.texto, /1\) Arroz precocido — C\$18\.00 \(hay 20\)$/);
  assert.equal(calls.length, 1);
});

test('guía: una segunda alta se suma a la lista de la guía en curso', async (t) => {
  const { asistente } = armar(t, [
    lecturaFactura,
    { tool: 'agregar_producto', args: { nombre: 'Azúcar morena', precio: 20, stock_inicial: 20, unidad: 'libra' } },
  ]);
  await asistente.recibirFoto(FOTO);
  await asistente.decir('sí');
  await asistente.decir('agregá 20 libras de azúcar morena a 20 córdobas');
  const r = await asistente.decir('sí');
  assert.match(r.texto, /Sigamos con su primera venta\.\nPaso 2 de 3/);
  assert.match(r.texto, /10\) Azúcar morena — C\$20\.00 \(hay 20\)$/);
});

test('guía: con la caja cerrada, primero enseña a abrirla', async () => {
  const nortex = nortexFalso({ cajaAbierta: false, productos: [{ id: 'p1', nombre: 'Jabón', precio: 18, stock: 4 }] });
  const g = new GuiaPrimeraVenta({ nortex, productos: [{ id: 'p1' }], env: {} });
  let r = await g.iniciar();
  assert.match(r.texto, /Paso 1 de 3 — abrir la caja\. ¿Con cuánto efectivo empieza hoy\?/);
  assert.equal(await g.responder('qué tal'), null, 'lo que no es respuesta de la guía va al asistente');
  r = await g.responder('500');
  assert.deepEqual(nortex.escrituras, [], 'abrir la caja espera el «sí»');
  r = await g.responder('sí');
  assert.deepEqual(nortex.escrituras, ['abrirCaja']);
  assert.match(r.texto, /^Caja abierta con C\$500\.00\. Paso 1 listo\.\nPaso 2 de 3/);
});

test('guía: si pide más de lo que hay, no registra y vuelve a ofrecer', async () => {
  const nortex = nortexFalso({ productos: [{ id: 'p1', nombre: 'Jabón', precio: 18, stock: 4 }] });
  const g = new GuiaPrimeraVenta({ nortex, productos: [{ id: 'p1' }], env: {} });
  await g.iniciar();
  await g.responder('1');
  await g.responder('9');
  const r = await g.responder('sí');
  assert.match(r.texto, /^Solo hay 4 de Jabón\. No registré la venta\.\nPaso 2 de 3/);
  assert.deepEqual(nortex.escrituras, []);
  assert.equal(g.paso, 'producto');
});

test('guía: «salir» la pausa; «primera venta» la retoma', async (t) => {
  const { asistente } = armar(t, [lecturaFactura, { content: 'Con gusto.' }]);
  await asistente.recibirFoto(FOTO);
  await asistente.decir('sí');
  let r = await asistente.decir('después');
  assert.match(r.texto, /lo dejamos para después/);
  r = await asistente.decir('gracias');
  assert.equal(r.texto, 'Con gusto.', 'en pausa, las frases van al modelo');
  r = await asistente.decir('primera venta');
  assert.match(r.texto, /Sigamos con su primera venta\.\nPaso 2 de 3/);
});

test('guía: el resumen del día es el de Nortex, no una cuenta del asistente', async () => {
  const nortex = nortexFalso({ productos: [{ id: 'p1', nombre: 'Jabón', precio: 18, stock: 4 }] });
  nortex.resumenDelDia = async () => ({
    fecha: '2026-11-24',
    total: 1234.5,
    neto: 1073.48,
    cantidad: 7,
    ticketPromedio: 176.36,
    formasPago: [{ forma: 'Efectivo', ventas: 7 }],
    masVendidos: [{ nombre: 'Jabón', cantidad: 3 }],
  });
  const g = new GuiaPrimeraVenta({ nortex, productos: [{ id: 'p1' }], env: {} });
  await g.iniciar();
  await g.responder('1');
  await g.responder('1');
  const r = await g.responder('sí');
  assert.match(
    r.texto,
    /Así va su día \(2026-11-24\): lleva C\$1,234\.50 vendidos en 7 ventas\. Cada cliente le compró en promedio C\$176\.36\. Cobró: Efectivo \(7\)\. Lo que más vendió: Jabón \(3\)\./,
  );
});

test('guía: leerNumero entiende dígitos, «el 3», palabras y coma decimal', () => {
  assert.equal(leerNumero('3'), 3);
  assert.equal(leerNumero('el 3'), 3);
  assert.equal(leerNumero('tres'), 3);
  assert.equal(leerNumero('2,5'), 2.5);
  assert.equal(leerNumero('vendí 2'), 2);
  assert.equal(leerNumero('3 de arroz'), 3);
  assert.equal(leerNumero('hola'), null);
  assert.equal(leerNumero('3x'), null);
  assert.equal(describirResumen({ cantidad: 0 }), 'Hoy todavía no hay ventas registradas.');
});
