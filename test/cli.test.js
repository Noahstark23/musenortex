// La línea de comandos del dueño (src/cli.js + scripts/asistente.mjs) usa la
// ruta real: sesión del Demo + API de Nortex. Acá con un Nortex HTTP falso.

import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Asistente } from '../src/asistente.js';
import { atenderLinea, puertoDemoPerezoso } from '../src/cli.js';
import { EmberClient } from '../src/ember-client.js';
import { emberConGuion, nortexHttpConLogin } from './fakes.js';
import { FAKE_KEY, tempTracePath } from './helpers.js';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const TMP = join(RAIZ, 'test', '.tmp');
const FOTO = join(RAIZ, 'fixtures', 'factura-sintetica.jpg');

function credenciales(t) {
  mkdirSync(TMP, { recursive: true });
  const dir = mkdtempSync(join(TMP, 'cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ruta = join(dir, 'creds.txt');
  writeFileSync(ruta, 'Cuenta 2 (ACTIVA):\n  Negocio: Pulpería La Demo\n  Email:   demo@ejemplo.test\n  Clave:   clave-de-test-cli\n');
  chmodSync(ruta, 0o600);
  return ruta;
}

function armar(t, pasos, httpOpts = {}, envExtra = {}) {
  const http = nortexHttpConLogin(httpOpts);
  const env = { NORTEX_DEMO_CREDS: credenciales(t), NORTEX_API_BASE: 'https://nortex.test', ...envExtra };
  const { transport, calls } = emberConGuion(pasos);
  const ember = new EmberClient({ transport, env: { META_MODEL_API_KEY: FAKE_KEY }, tracePath: tempTracePath(t) });
  const asistente = new Asistente({ ember, nortex: puertoDemoPerezoso({ env, transport: http.transport }), env });
  return { asistente, http, calls };
}

const RENGLONES = [
  { nombre: 'Aceite vegetal 900 ml', cantidad: 12, unidad: 'unidad', costo: 62, precio: 72 },
  { nombre: 'Frijol negro (libra)', cantidad: 25, unidad: 'libra', costo: 21, precio: 26 },
];

test('cli: «foto <ruta>» -> «sí» crea los productos en Nortex por la API del Demo; la guía registra la venta', async (t) => {
  const { asistente, http } = armar(t, [{ tool: 'proponer_productos', args: { productos: RENGLONES } }]);
  let r = await atenderLinea(asistente, `foto ${FOTO}`);
  assert.equal(r.exitCode, undefined, r.errores.join('\n'));
  assert.match(r.salida.join('\n'), /Encontré 2 productos para agregar/);
  assert.equal(http.llamadas.length, 0, 'leer la foto no toca Nortex');

  r = await atenderLinea(asistente, 'sí');
  assert.equal(r.exitCode, undefined, r.errores.join('\n'));
  assert.match(r.salida.join('\n'), /Quedaron 2 productos registrados en Nortex/);
  assert.deepEqual(http.catalogo.map((p) => [p.name, p.price, p.cost, p.stock]), [
    ['Aceite vegetal 900 ml', 72, 62, 12],
    ['Frijol negro (libra)', 26, 21, 25],
  ]);
  assert.equal(http.llamadas.filter((l) => l.ruta === '/api/auth/login').length, 1);
  assert.ok(http.llamadas.findIndex((l) => l.ruta === '/api/tenant/info') < http.llamadas.findIndex((l) => l.metodo === 'POST' && l.ruta === '/api/products'), 'el candado va antes de escribir');

  for (const linea of ['2', '3', 'sí']) r = await atenderLinea(asistente, linea);
  assert.match(r.salida.join('\n'), /¡Primera venta hecha! Factura A-100 por C\$78\.00\. A Frijol negro \(libra\) le quedan 22\./);
  assert.equal(http.ventas.length, 1);
  assert.equal(http.llamadas.filter((l) => l.ruta === '/api/auth/login').length, 1, 'un solo login en toda la sesión');
});

test('cli: si el negocio conectado no es el Demo -> BLOCKED (2) y ningún POST', async (t) => {
  const { asistente, http } = armar(t, [{ tool: 'proponer_productos', args: { productos: RENGLONES } }], { negocio: 'Ferretería de un cliente' });
  await atenderLinea(asistente, `foto ${FOTO}`);
  const r = await atenderLinea(asistente, 'sí');
  assert.equal(r.exitCode, 2);
  assert.match(r.errores[0], /^BLOCKED — El negocio conectado/);
  assert.equal(http.llamadas.filter((l) => l.metodo === 'POST' && l.ruta !== '/api/auth/login').length, 0);
});

test('cli: login rechazado -> BLOCKED (2), sin reintentar y sin mostrar la clave', async (t) => {
  const { asistente, http } = armar(t, [{ tool: 'proponer_productos', args: { productos: RENGLONES } }], { loginStatus: 401 });
  await atenderLinea(asistente, `foto ${FOTO}`);
  let r = await atenderLinea(asistente, 'sí');
  assert.equal(r.exitCode, 2);
  assert.match(r.errores[0], /Nortex rechazó el login del Demo \(HTTP 401\)/);
  assert.doesNotMatch(JSON.stringify(r), /clave-de-test-cli|demo@ejemplo\.test/);
  // Un segundo intento en el mismo proceso no vuelve a hacer login.
  await assert.rejects(asistente.nortex.identidad(), { name: 'LoginDemoFallido' });
  assert.equal(http.llamadas.filter((l) => l.ruta === '/api/auth/login').length, 1);
  r = await atenderLinea(asistente, 'foto /no/existe.jpg');
  assert.match(r.salida.join('\n'), /No encontré la foto/);
});

test('cli: formato de foto no aceptado no llama al modelo', async (t) => {
  const { asistente, calls } = armar(t, []);
  const r = await atenderLinea(asistente, 'foto factura.pdf');
  assert.match(r.salida.join('\n'), /JPG, PNG o WEBP/);
  assert.equal(calls.length, 0);
});
