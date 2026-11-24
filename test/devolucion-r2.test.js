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
import { correrAceptacion } from '../src/corrida.js';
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
