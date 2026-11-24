// Devolución del juez, ronda 2 (encargo 032): los cinco defectos J1–J5,
// reproducidos con el Nortex falso como conducta (se ejercitan la corrida,
// la guía y el ejecutor; no se lee código).
//
// La regla detrás de los cinco: se ejecuta exactamente lo que el dueño
// confirmó, y un dato que falta es un error que se dice, nunca un cero ni un
// «Listo».

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Asistente } from '../src/asistente.js';
import { ejecutarAlta } from '../src/alta-productos.js';
import { correrAceptacion } from '../src/corrida.js';
import { cordobas, ejecutar } from '../src/ejecutores.js';
import { GuiaPrimeraVenta, describirResumen } from '../src/guia.js';
import { nortexFalso } from './fakes.js';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const FACTURA = JSON.parse(readFileSync(join(RAIZ, 'fixtures', 'factura-sintetica.json'), 'utf8'));
const FOTO = { mime: 'image/jpeg', base64: readFileSync(join(RAIZ, 'fixtures', 'factura-sintetica.jpg')).toString('base64') };
const VOZ = { frase: 'agregá 20 libras de azúcar morena a 20 córdobas', nombre: 'Azúcar morena', precio: 20, stock: 20 };

/** Modelo con guion: cada llamada devuelve la siguiente llamada a herramienta. */
function emberGuion(pasos) {
  const cola = [...pasos];
  return { chat: async () => ({ response: { choices: [{ message: { tool_calls: [{ function: cola.shift() }] } }] } }) };
}

/** Corrida de aceptación completa contra el Nortex falso dado (sin red). */
async function corrida(nortex) {
  const ember = emberGuion([
    { name: 'proponer_productos', arguments: JSON.stringify({ productos: FACTURA.renglones }) },
    { name: 'agregar_producto', arguments: JSON.stringify({ nombre: VOZ.nombre, precio: 20, stock_inicial: 20, unidad: 'libra' }) },
  ]);
  const asistente = new Asistente({ ember, nortex, env: {} });
  return correrAceptacion({
    asistente,
    nortex,
    foto: FOTO,
    renglones: FACTURA.renglones,
    voz: VOZ,
    venta: { producto: 'Frijol negro (libra)', cantidad: 3 },
    evidencia: {},
    log: () => {},
  });
}

// ── J1: auditoría de la venta sin ID ni SALE_CREATED ─────────────────────

test('J1 corrida: sin ID de venta ni SALE_CREATED la aceptación NO queda COMPLETA', async () => {
  const nortex = nortexFalso();
  const registrar = nortex.registrarVenta;
  nortex.registrarVenta = async (a) => {
    const v = await registrar(a);
    delete v.id;
    return v;
  };
  const leer = nortex.leerAuditoria;
  nortex.leerAuditoria = async () => (await leer()).filter((r) => r.accion !== 'SALE_CREATED');
  const ev = await corrida(nortex);
  assert.notEqual(ev.resultado, 'COMPLETA', 'aprobó una venta sin ID ni registro de auditoría');
  assert.equal(ev.chequeos.auditoria.ok, false);
  assert.ok(ev.chequeos.auditoria.faltan.some((f) => f.accion === 'SALE_CREATED'), 'tiene que decir que falta SALE_CREATED');
});

test('J1 corrida: con ID de venta pero sin SALE_CREATED en la bitácora tampoco queda COMPLETA', async () => {
  const nortex = nortexFalso();
  const leer = nortex.leerAuditoria;
  nortex.leerAuditoria = async () => (await leer()).filter((r) => r.accion !== 'SALE_CREATED');
  const ev = await corrida(nortex);
  assert.notEqual(ev.resultado, 'COMPLETA');
  assert.deepEqual(ev.chequeos.auditoria.faltan.map((f) => f.accion), ['SALE_CREATED']);
});

test('J1 corrida: con todo en orden sigue quedando COMPLETA', async () => {
  const ev = await corrida(nortexFalso());
  assert.equal(ev.resultado, 'COMPLETA', JSON.stringify(ev.fallidos ?? ev.error));
});

// ── J2: el precio cambia entre la propuesta y el «sí» ────────────────────

async function guiaPropuesta(producto = { id: 'p1', nombre: 'Jabón', precio: 18, stock: 10 }) {
  const nortex = nortexFalso({ productos: [producto] });
  const g = new GuiaPrimeraVenta({ nortex, productos: [{ id: producto.id }], env: {} });
  await g.iniciar();
  await g.responder('1');
  const propuesta = await g.responder('2');
  assert.equal(g.paso, 'confirmar');
  return { nortex, g, propuesta };
}

test('J2 guía: si el precio cambia antes del «sí», no cobra y vuelve a proponer con el precio nuevo', async () => {
  const { nortex, g, propuesta } = await guiaPropuesta();
  assert.match(propuesta.texto, /a C\$18\.00 cada una/);
  nortex.productos[0].precio = 20;
  const r = await g.responder('sí');
  assert.equal(nortex.ventas.length, 0, 'cobró a C$20 aunque el dueño confirmó C$18');
  assert.equal(nortex.productos[0].stock, 10);
  assert.equal(g.paso, 'confirmar', 'tiene que volver a pedir un «sí»');
  assert.match(r.texto, /C\$18\.00/);
  assert.match(r.texto, /C\$20\.00/);
  assert.match(r.texto, /¿Confirma\?/);
  // Con el «sí» nuevo se cobra lo que se mostró la segunda vez.
  const r2 = await g.responder('sí');
  assert.equal(r2.guia, 'hecho', r2.texto);
  assert.equal(nortex.ventas.length, 1);
  assert.equal(nortex.ventas[0].total, 40);
});

test('J2 guía: si la unidad cambia antes del «sí», tampoco cobra sin otra confirmación', async () => {
  const { nortex, g } = await guiaPropuesta({ id: 'p1', nombre: 'Frijol', precio: 26, stock: 10, unidad: 'libra' });
  nortex.productos[0].unidad = 'arroba';
  const r = await g.responder('sí');
  assert.equal(nortex.ventas.length, 0);
  assert.equal(g.paso, 'confirmar');
  assert.match(r.texto, /arroba/);
});

// ── J3: la relectura del alta ignora costo y unidad ──────────────────────

/** Nortex que guarda el producto pero lo devuelve con otros datos. */
function nortexQueCambia(cambio) {
  const nortex = nortexFalso();
  const crear = nortex.crearProducto;
  nortex.crearProducto = async (a) => {
    const p = await crear(a);
    Object.assign(nortex.productos.find((x) => x.id === p.id), cambio);
    return p;
  };
  return nortex;
}

const ARROZ = { nombre: 'Arroz', precio: 18, stock_inicial: 20, costo: 15, unidad: 'libra' };

test('J3 ejecutor: costo 0 y unidad «unidad» cuando se pidió costo C$15 en libras -> VerificacionFallida, no «Listo»', async () => {
  const nortex = nortexQueCambia({ costo: 0, unidad: 'unidad' });
  await assert.rejects(() => ejecutar('agregar_producto', ARROZ, nortex, {}), { name: 'VerificacionFallida' });
});

test('J3 ejecutor: solo el costo distinto también falla', async () => {
  await assert.rejects(() => ejecutar('agregar_producto', ARROZ, nortexQueCambia({ costo: 0 }), {}), { name: 'VerificacionFallida' });
});

test('J3 ejecutor: costo que falta en la relectura (null) es un error, no se da por bueno', async () => {
  await assert.rejects(() => ejecutar('agregar_producto', ARROZ, nortexQueCambia({ costo: null }), {}), { name: 'VerificacionFallida' });
});

test('J3 ejecutor: solo la unidad distinta también falla', async () => {
  await assert.rejects(() => ejecutar('agregar_producto', ARROZ, nortexQueCambia({ unidad: 'unidad' }), {}), { name: 'VerificacionFallida' });
});

test('J3 ejecutor: con costo y unidad como se pidieron sigue diciendo «Listo»', async () => {
  const r = await ejecutar('agregar_producto', ARROZ, nortexFalso(), {});
  assert.match(r.mensaje, /^Listo\. Arroz quedó a C\$18\.00 con 20 libras/);
});

test('J3 alta por foto: un renglón que vuelve con otro costo no cuenta como creado', async () => {
  const nortex = nortexQueCambia({ costo: 0 });
  const r = await ejecutarAlta(nortex, [ARROZ], {});
  assert.equal(r.creados.length, 0);
  assert.equal(r.omitidos[0].codigo, 'VERIFICACION_FALLIDA');
});

// ── J4: resumen del día sin total ────────────────────────────────────────

function nortexConResumen(cambio) {
  const nortex = nortexFalso();
  const resumen = nortex.resumenDelDia;
  nortex.resumenDelDia = async () => ({ ...(await resumen()), ...cambio });
  return nortex;
}

test('J4 corrida: un resumen con total null no se muestra como C$0 ni deja la aceptación COMPLETA', async () => {
  const ev = await corrida(nortexConResumen({ total: null }));
  const salida = ev.pasos.find((p) => p.paso === '3c. Guía: confirma')?.salida ?? '';
  assert.doesNotMatch(salida, /C\$0\.00 vendidos/, 'mostró un cero que Nortex no dio');
  assert.match(salida, /Nortex no informó el total/);
  assert.notEqual(ev.resultado, 'COMPLETA');
  assert.equal(ev.chequeos.resumen.ok, false);
});

test('J4 corrida: un resumen con total menor que la venta recién hecha tampoco aprueba', async () => {
  const ev = await corrida(nortexConResumen({ total: 0 }));
  assert.notEqual(ev.resultado, 'COMPLETA');
  assert.equal(ev.chequeos.resumen.ok, false);
});

test('J4 describirResumen: cantidad o promedio que faltan se dicen, no se inventan', () => {
  const texto = describirResumen({ fecha: '2026-11-24', total: 78, cantidad: null, ticketPromedio: null, formasPago: [], masVendidos: [] });
  assert.doesNotMatch(texto, /todavía no hay ventas/, 'una cantidad que falta no es «cero ventas»');
  assert.match(texto, /Nortex no informó/);
});

test('J4 raíz: cordobas() no convierte un monto que falta en C$0.00', () => {
  for (const falta of [null, undefined, '', 'abc']) assert.throws(() => cordobas(falta), { name: 'VerificacionFallida' });
  assert.equal(cordobas(0), 'C$0.00');
});

test('J4 raíz: «ventas de hoy» sin total dice que falta, no «C$0»', async () => {
  const nortex = nortexFalso();
  nortex.ventasDeHoy = async () => ({ total: null, cantidad: 1 });
  await assert.rejects(() => ejecutar('ventas_de_hoy', {}, nortex, {}), { name: 'VerificacionFallida', message: /no informó el total/ });
});

// ── J5: «sí, pero …» es una corrección, no un sí ─────────────────────────

test('J5 guía: «sí, pero solo una» no registra las dos propuestas', async () => {
  const { nortex, g } = await guiaPropuesta();
  await g.responder('sí, pero solo una');
  assert.equal(nortex.ventas.length, 0, 'vendió dos unidades ignorando la corrección a una');
  assert.equal(nortex.productos[0].stock, 10);
  assert.equal(nortex.escrituras.length, 0);
});

test('J5 guía: otras confirmaciones con corrección tampoco escriben', async () => {
  for (const frase of ['sí pero 3', 'dale, mejor tres', 'ok, aunque son 3', 'sí, no, espere', 'sí 3']) {
    const { nortex, g } = await guiaPropuesta();
    await g.responder(frase);
    assert.equal(nortex.ventas.length, 0, `«${frase}» registró la venta`);
  }
});

test('J5 guía: un «sí» limpio (con o sin puntuación o cortesía) sigue registrando', async () => {
  for (const frase of ['sí', 'Sí.', 'si!', 'dale', 'ok', 'sí, por favor', 'sí, confirmo']) {
    const { nortex, g } = await guiaPropuesta();
    const r = await g.responder(frase);
    assert.equal(nortex.ventas.length, 1, `«${frase}» no registró: ${r?.texto}`);
  }
});

test('J5 guía: «sí, pero solo una» pide la cantidad de nuevo y con el nuevo «sí» registra UNA', async () => {
  const { nortex, g } = await guiaPropuesta();
  const r = await g.responder('sí, pero solo una');
  assert.ok(r, 'la corrección tiene que contestarse en la guía, no perderse');
  assert.match(r.texto, /¿Confirma\?/);
  assert.match(r.texto, /1 unidad de Jabón/);
  const r2 = await g.responder('sí');
  assert.equal(r2.guia, 'hecho', r2.texto);
  assert.equal(nortex.ventas.length, 1);
  assert.equal(nortex.ventas[0].total, 18);
  assert.equal(nortex.productos[0].stock, 9);
});

test('J5 asistente: «sí, pero a 25» ante un alta pendiente no la ejecuta con el precio viejo', async () => {
  const nortex = nortexFalso();
  const ember = emberGuion([
    { name: 'agregar_producto', arguments: JSON.stringify({ nombre: 'Arroz', precio: 18, stock_inicial: 20 }) },
    { name: 'agregar_producto', arguments: JSON.stringify({ nombre: 'Arroz', precio: 25, stock_inicial: 20 }) },
  ]);
  const asistente = new Asistente({ ember, nortex, env: {} });
  await asistente.decir('agregá 20 de arroz a 18');
  assert.ok(asistente.pendiente);
  await asistente.decir('sí, pero a 25');
  assert.equal(nortex.productos.length, 0, 'creó el producto a C$18 aunque el dueño corrigió a 25');
});

test('J5 raíz: abrir la caja con «sí, pero con 300» no abre con 500; se vuelve a proponer', async () => {
  const nortex = nortexFalso({ cajaAbierta: false, productos: [{ id: 'p1', nombre: 'Jabón', precio: 18, stock: 10 }] });
  const g = new GuiaPrimeraVenta({ nortex, productos: [{ id: 'p1' }], env: {} });
  await g.iniciar();
  await g.responder('500');
  const r = await g.responder('sí, pero con 300');
  assert.deepEqual(nortex.escrituras, [], 'abrió la caja sin un «sí» limpio');
  assert.match(r.texto, /C\$300\.00\. ¿Confirma\?/);
  await g.responder('sí');
  assert.deepEqual(nortex.escrituras, ['abrirCaja']);
  assert.equal((await nortex.turnoActual()).efectivo, 300);
});
