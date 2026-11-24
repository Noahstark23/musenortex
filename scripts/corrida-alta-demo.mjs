#!/usr/bin/env node
// Corrida de aceptación del alta con IA contra el tenant Demo de Nortex:
//   foto de factura -> propuesta -> «sí» -> relectura por ID
//   -> alta por texto dictado -> «sí» -> relectura
//   -> primera venta guiada -> relectura del inventario -> resumen del día.
//
//   node scripts/corrida-alta-demo.mjs --evidencia /tmp/x/evidencia.json [--modelo-guion]
//
// Nortex: SIEMPRE real (API con la sesión del Demo, candado de tenant antes
// de cada escritura). Modelo: Muse Ember real si hay META_MODEL_API_KEY. Sin
// llave, la corrida se niega, salvo con --modelo-guion: entonces las dos
// lecturas del modelo (la foto y la frase) salen de un GUION fijo construido
// desde fixtures/factura-sintetica.json, la evidencia lo marca
// `modelo: "GUION"` y nada se asienta en registro-gasto.jsonl.
//
// La credencial nunca se imprime: solo se usa para el login.

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Asistente } from '../src/asistente.js';
import { abrirSesionDemo } from '../src/demo-sesion.js';
import { API_KEY_ENV, EmberClient } from '../src/ember-client.js';
import { REGISTRO_GASTO_PATH, RESUMEN_GASTO_PATH, escribirResumenGasto } from '../src/gasto.js';
import { assertDemo } from '../src/nortex-demo.js';
import { puertoNortexApi } from '../src/nortex-api.js';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const conGuion = args.includes('--modelo-guion');
const iEv = args.indexOf('--evidencia');
const rutaEvidencia = iEv >= 0 ? args[iEv + 1] : null;
if (!rutaEvidencia) {
  console.error('Falta --evidencia <ruta fuera del repo>.');
  process.exit(2);
}
if (rutaEvidencia.startsWith(RAIZ)) {
  console.error('La evidencia va FUERA del repo.');
  process.exit(2);
}

const FRASE_VOZ = 'agregá 20 libras de azúcar morena a 20 córdobas';
const factura = JSON.parse(readFileSync(join(RAIZ, 'fixtures', 'factura-sintetica.json'), 'utf8'));
const foto = { base64: readFileSync(join(RAIZ, 'fixtures', 'factura-sintetica.jpg')).toString('base64'), mime: 'image/jpeg' };

// ── Modelo ───────────────────────────────────────────────────────────────
let ember;
let modelo;
if (process.env[API_KEY_ENV]) {
  modelo = 'MUSE_EMBER';
  ember = new EmberClient({ tracePath: REGISTRO_GASTO_PATH });
} else if (conGuion) {
  modelo = 'GUION';
  const guion = [
    { name: 'proponer_productos', arguments: { productos: factura.renglones } },
    { name: 'agregar_producto', arguments: { nombre: 'Azúcar morena', precio: 20, stock_inicial: 20, unidad: 'libra' } },
  ];
  const transport = async () => {
    const paso = guion.shift();
    if (!paso) throw new Error('GUION agotado: el asistente pidió una llamada al modelo de más');
    const payload = {
      model: 'GUION-sin-modelo',
      choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'g', type: 'function', function: { name: paso.name, arguments: JSON.stringify(paso.arguments) } }] } }],
      usage: { prompt_tokens: 0, completion_tokens: 0 },
    };
    return { ok: true, status: 200, json: async () => payload };
  };
  // Traza en un temporal: el guion no gasta y no va al registro de gasto.
  ember = new EmberClient({
    transport,
    env: { [API_KEY_ENV]: 'guion-sin-llave' },
    tracePath: join(mkdtempSync(join(tmpdir(), 'musenortex-guion-')), 'traza.jsonl'),
  });
} else {
  console.error(`BLOCKED — falta ${API_KEY_ENV}: sin llave no se lee la foto. Use --modelo-guion para correr solo la parte de Nortex con lecturas guionadas.`);
  process.exit(3);
}

// ── Nortex Demo real ─────────────────────────────────────────────────────
const bitacora = [];
const env = { ...process.env };
const sesion = await abrirSesionDemo({ env });
const nortex = puertoNortexApi(sesion, { alLlamar: (l) => bitacora.push({ ts: new Date().toISOString(), ...l }) });
const negocio = await assertDemo(nortex, env);

const evidencia = {
  encargo: 'N-ACTIVACION-20261123-01',
  inicio: new Date().toISOString(),
  modelo,
  nortex: { base: sesion.base, negocio, tenantId: sesion.tenantId, rol: sesion.rol, candadoTenantId: env.NORTEX_DEMO_TENANT_ID ?? null },
  pasos: [],
};
const asistente = new Asistente({ ember, nortex, env, alGastar: () => modelo === 'MUSE_EMBER' && escribirResumenGasto(REGISTRO_GASTO_PATH, RESUMEN_GASTO_PATH, ember.budgetCapUsd) });

async function paso(nombre, entrada, hacer) {
  console.log(`\n=== ${nombre} ===\n> ${entrada}`);
  const r = await hacer();
  console.log(r.texto);
  evidencia.pasos.push({ paso: nombre, entrada, salida: r.texto, datos: r.datos ?? r.venta ?? null, resumen: r.resumen ?? null });
  return r;
}

async function releer(nombre, ids) {
  const filas = [];
  for (const id of ids) filas.push(await nortex.leerProducto(id));
  console.log(`\n--- Relectura independiente (${nombre}): GET /api/products?ids=… ---`);
  for (const p of filas) console.log(p ? `${p.id} | ${p.nombre} | precio ${p.precio} | costo ${p.costo} | stock ${p.stock} ${p.unidad}` : 'NO ENCONTRADO');
  evidencia.pasos.push({ paso: `relectura: ${nombre}`, productos: filas });
  return filas;
}

try {
  // 1) Alta por foto.
  const prop = await paso('1a. Foto de factura -> propuesta', `[foto ${foto.mime}, ${Buffer.from(foto.base64, 'base64').length} bytes]`, () => asistente.recibirFoto(foto));
  if (!asistente.pendiente) throw new Error('La propuesta no quedó pendiente de confirmación.');
  const alta = await paso('1b. Un toque: «sí»', 'sí', () => asistente.decir('sí'));
  const idsFoto = alta.datos.creados.map((c) => c.id);
  const relFoto = await releer('alta por foto', idsFoto);
  evidencia.chequeoFoto = factura.renglones.map((r) => {
    const p = relFoto.find((x) => x?.nombre === r.nombre);
    return { nombre: r.nombre, esperado: { precio: r.precio, costo: r.costo, stock: r.cantidad }, leido: p ? { id: p.id, precio: p.precio, costo: p.costo, stock: p.stock } : null, ok: !!p && p.precio === r.precio && p.costo === r.costo && p.stock === r.cantidad };
  });
  void prop;

  // 2) Alta por voz / texto dictado.
  await paso('2a. Texto dictado -> propuesta', FRASE_VOZ, () => asistente.decir(FRASE_VOZ));
  const voz = await paso('2b. Un toque: «sí»', 'sí', () => asistente.decir('sí'));
  await releer('alta por voz', [voz.datos.id]);

  // 3) Primera venta guiada: Frijol negro (número 2 de la lista), 3 libras.
  await paso('3a. Guía: elige producto', '2', () => asistente.decir('2'));
  await paso('3b. Guía: cantidad', '3', () => asistente.decir('3'));
  const venta = await paso('3c. Guía: confirma', 'sí', () => asistente.decir('sí'));
  if (venta.guia !== 'hecho') throw new Error('La guía no cerró la venta.');
  await releer('inventario después de la venta', venta.venta.items.map((i) => i.productoId));
  evidencia.resultado = 'COMPLETA';
} catch (err) {
  evidencia.resultado = 'INTERRUMPIDA';
  evidencia.error = { nombre: err.name, codigo: err.code ?? null, mensaje: err.message };
  console.error(`\nINTERRUMPIDA — ${err.name}: ${err.message}`);
  process.exitCode = 1;
} finally {
  evidencia.fin = new Date().toISOString();
  evidencia.llamadasNortex = bitacora;
  writeFileSync(rutaEvidencia, JSON.stringify(evidencia, null, 2));
  console.log(`\nEvidencia: ${rutaEvidencia} · llamadas a Nortex: ${bitacora.length} · modelo: ${modelo}`);
}
