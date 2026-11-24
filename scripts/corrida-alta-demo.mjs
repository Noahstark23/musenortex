#!/usr/bin/env node
// Corrida de aceptación del alta con IA contra el tenant Demo de Nortex:
//   foto de factura -> propuesta -> «sí» -> relectura por ID
//   -> alta por texto dictado -> «sí» -> relectura
//   -> primera venta guiada -> relectura del inventario -> resumen del día.
//
//   node scripts/corrida-alta-demo.mjs --evidencia /tmp/x/evidencia.json [--modelo-guion [--sufijo L2]]
//
// Resultado: COMPLETA (exit 0) SOLO si todos los chequeos contra la relectura
// dan ok — productos de la foto (precio, costo, existencia), producto dictado,
// stock después de la venta y la bitácora de auditoría de Nortex. Si uno no
// coincide: FALLIDA, exit 1. Si algo se interrumpe: INTERRUMPIDA, exit 1.
//
// --sufijo (solo con --modelo-guion): agrega « <sufijo>» a los nombres del
// guion para poder repetir la corrida sin chocar con el anti-duplicado. La
// evidencia lo registra.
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
import { correrAceptacion } from '../src/corrida.js';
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

const iSuf = args.indexOf('--sufijo');
const sufijo = iSuf >= 0 ? String(args[iSuf + 1] ?? '').trim() : '';
if (iSuf >= 0 && (!conGuion || !sufijo)) {
  console.error('--sufijo necesita un valor y solo vale con --modelo-guion (la foto real no cambia de nombres).');
  process.exit(2);
}
const conSufijo = (n) => (sufijo ? `${n} ${sufijo}` : n);
const FRASE_VOZ = 'agregá 20 libras de azúcar morena a 20 córdobas';
const VOZ = { nombre: conSufijo('Azúcar morena'), precio: 20, stock: 20 };
const factura = JSON.parse(readFileSync(join(RAIZ, 'fixtures', 'factura-sintetica.json'), 'utf8'));
factura.renglones = factura.renglones.map((r) => ({ ...r, nombre: conSufijo(r.nombre) }));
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
    { name: 'agregar_producto', arguments: { nombre: VOZ.nombre, precio: VOZ.precio, stock_inicial: VOZ.stock, unidad: 'libra' } },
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
  sufijo: sufijo || null,
  nortex: { base: sesion.base, negocio, tenantId: sesion.tenantId, rol: sesion.rol, candadoTenantId: env.NORTEX_DEMO_TENANT_ID ?? null },
  pasos: [],
};
const asistente = new Asistente({ ember, nortex, env, alGastar: () => modelo === 'MUSE_EMBER' && escribirResumenGasto(REGISTRO_GASTO_PATH, RESUMEN_GASTO_PATH, ember.budgetCapUsd) });

try {
  await correrAceptacion({
    asistente,
    nortex,
    foto,
    renglones: factura.renglones,
    voz: { frase: FRASE_VOZ, ...VOZ },
    venta: { producto: conSufijo('Frijol negro (libra)'), cantidad: 3 },
    evidencia,
  });
  if (evidencia.resultado !== 'COMPLETA') process.exitCode = 1;
} finally {
  evidencia.fin = new Date().toISOString();
  evidencia.llamadasNortex = bitacora;
  writeFileSync(rutaEvidencia, JSON.stringify(evidencia, null, 2));
  console.log(`\nResultado: ${evidencia.resultado} · evidencia: ${rutaEvidencia} · llamadas a Nortex: ${bitacora.length} · modelo: ${modelo}`);
}
