// La corrida de aceptación (src/corrida.js) con el Nortex en memoria: solo
// puede terminar COMPLETA si cada número releído coincide y la auditoría está.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { chequearAuditoria, chequearProductos, chequearVenta, veredicto } from '../src/aceptacion.js';
import { Asistente } from '../src/asistente.js';
import { correrAceptacion } from '../src/corrida.js';
import { EmberClient } from '../src/ember-client.js';
import { emberConGuion, nortexFalso } from './fakes.js';
import { FAKE_KEY, tempTracePath } from './helpers.js';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const FACTURA = JSON.parse(readFileSync(join(RAIZ, 'fixtures', 'factura-sintetica.json'), 'utf8'));
const FOTO = { base64: readFileSync(join(RAIZ, 'fixtures', 'factura-sintetica.jpg')).toString('base64'), mime: 'image/jpeg' };
const VOZ = { frase: 'agregá 20 libras de azúcar morena a 20 córdobas', nombre: 'Azúcar morena', precio: 20, stock: 20 };

function correr(t, { nortex = nortexFalso(), lectura = FACTURA.renglones } = {}) {
  const { transport } = emberConGuion([
    { tool: 'proponer_productos', args: { productos: lectura } },
    { tool: 'agregar_producto', args: { nombre: VOZ.nombre, precio: VOZ.precio, stock_inicial: VOZ.stock, unidad: 'libra' } },
  ]);
  const ember = new EmberClient({ transport, env: { META_MODEL_API_KEY: FAKE_KEY }, tracePath: tempTracePath(t) });
  const asistente = new Asistente({ ember, nortex, env: {} });
  const evidencia = {};
  return correrAceptacion({
    asistente,
    nortex,
    foto: FOTO,
    renglones: FACTURA.renglones,
    voz: VOZ,
    venta: { producto: 'Frijol negro (libra)', cantidad: 3 },
    evidencia,
    log: () => {},
  });
}

test('corrida: todo coincide -> COMPLETA, con IDs, venta y auditoría', async (t) => {
  const nortex = nortexFalso();
  const ev = await correr(t, { nortex });
  assert.equal(ev.resultado, 'COMPLETA', JSON.stringify(ev.error ?? ev.fallidos));
  assert.equal(ev.chequeos.altaFoto.filas.length, 9);
  assert.equal(ev.chequeos.venta.stockLeido, 22);
  assert.equal(ev.chequeos.auditoria.encontrados.length, 11, '10 PRODUCT_CREATED + 1 SALE_CREATED');
  assert.equal(nortex.ventas.length, 1);
});

test('corrida: con la caja cerrada, la abre con «sí» y exige SHIFT_OPENED en la auditoría', async (t) => {
  const nortex = nortexFalso({ cajaAbierta: false });
  const ev = await correr(t, { nortex });
  assert.equal(ev.resultado, 'COMPLETA', JSON.stringify(ev.error ?? ev.fallidos));
  assert.ok(ev.chequeos.auditoria.encontrados.some((e) => e.accion === 'SHIFT_OPENED'));
});

test('corrida: existencia releída 11 donde la factura dice 12 -> FALLIDA (no COMPLETA)', async (t) => {
  // El modelo «lee» 11 en vez de 12: Nortex guarda y relee 11 sin error, y
  // solo la comparación contra la factura puede notarlo.
  const lectura = FACTURA.renglones.map((r, i) => (i === 0 ? { ...r, cantidad: r.cantidad - 1 } : r));
  const ev = await correr(t, { lectura });
  assert.equal(ev.resultado, 'FALLIDA');
  assert.deepEqual(ev.fallidos, ['altaFoto']);
  const fila = ev.chequeos.altaFoto.filas.find((f) => !f.ok);
  assert.equal(fila.nombre, 'Aceite vegetal 900 ml');
  assert.equal(fila.leido.stock, 11);
});

test('corrida: si Nortex no asentó la venta en la auditoría -> FALLIDA', async (t) => {
  const nortex = nortexFalso();
  const leer = nortex.leerAuditoria;
  nortex.leerAuditoria = async () => (await leer()).filter((a) => a.accion !== 'SALE_CREATED');
  const ev = await correr(t, { nortex });
  assert.equal(ev.resultado, 'FALLIDA');
  assert.deepEqual(ev.fallidos, ['auditoria']);
  assert.deepEqual(ev.chequeos.auditoria.faltan.map((f) => f.accion), ['SALE_CREATED']);
});

test('corrida: si la venta no baja el stock, la guía no la da por hecha -> INTERRUMPIDA', async (t) => {
  const nortex = nortexFalso();
  const registrar = nortex.registrarVenta;
  nortex.registrarVenta = async (d) => {
    const v = await registrar(d);
    nortex.productos.find((p) => p.id === d.items[0].productoId).stock += d.items[0].cantidad;
    return v;
  };
  const ev = await correr(t, { nortex });
  assert.equal(ev.resultado, 'INTERRUMPIDA');
  assert.equal(nortex.ventas.length, 1);
});

test('aceptacion: chequeos puros', () => {
  const ok = chequearProductos([{ nombre: 'A', precio: 5, costo: 3, stock: 12 }], [{ id: 'x', nombre: 'A', precio: 5, costo: 3, stock: 12 }]);
  assert.equal(ok.ok, true);
  assert.equal(chequearProductos([{ nombre: 'A', precio: 5, stock: 12 }], [{ id: 'x', nombre: 'A', precio: 5, stock: 11 }]).ok, false);
  assert.equal(chequearProductos([{ nombre: 'A', precio: 5, stock: 12 }], [null]).ok, false, 'un ID sin relectura no pasa');
  assert.equal(chequearProductos([{ nombre: 'A', precio: 5, stock: 12 }], []).ok, false);
  assert.equal(chequearProductos([], []).ok, false, 'sin nada que comparar no es COMPLETA');
  assert.equal(chequearVenta({ stockAntes: 25, despues: { stock: 22 }, cantidad: 3, venta: { numeroFactura: 'A-1' } }).ok, true);
  assert.equal(chequearVenta({ stockAntes: 25, despues: { stock: 23 }, cantidad: 3, venta: { numeroFactura: 'A-1' } }).ok, false);
  assert.equal(chequearVenta({ stockAntes: undefined, despues: { stock: 22 }, cantidad: 3, venta: { numeroFactura: 'A-1' } }).ok, false);
  assert.equal(chequearAuditoria([], { productoIds: ['p1'] }).ok, false);
  assert.equal(chequearAuditoria([{ accion: 'PRODUCT_CREATED', detalles: { productId: 'p1' } }], { productoIds: ['p1'] }).ok, true);
  assert.deepEqual(veredicto({ a: { ok: true }, b: { ok: false } }), { resultado: 'FALLIDA', fallidos: ['b'] });
  assert.equal(veredicto({}).resultado, 'FALLIDA');
});
