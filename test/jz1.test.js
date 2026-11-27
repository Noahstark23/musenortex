// Juicio del 042, ronda 2 (trabajo 085): el bloqueante JZ1 y su vecino JZ2,
// reproducidos con las mismas condiciones que usó el juez
// (/tmp/juicio-042.*/budget/extra.test.mjs), como pruebas del repo.
// Transporte falso, traza temporal, sin red. `actual` es gasto SIMULADO.
//
// JZ1: el proveedor PROCESA la llamada y la respuesta se pierde. Sobre
// be06608 el rechazo del transporte soltaba el candado sin anotar nada: 3
// llamadas cobradas, 8.008 real contra 7.99 anotado.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';

import * as budget from '../src/budget.js';
import { EmberClient } from '../src/ember-client.js';
import { tempTracePath } from './helpers.js';

const { readTotalUsd, readTrace } = budget;
const REQ = { messages: [{ role: 'user', content: 'hola' }], max_tokens: 12000 };
const ENV = { META_MODEL_API_KEY: 'solo-falsa' };
const COSTO_REAL = 0.006; // el proveedor completó los 12000 tokens y los cobró

/** La traza del juez: una sola línea con US$7,99 gastados. */
function trazaDelJuez(t, usd = 7.99) {
  const tracePath = tempTracePath(t);
  mkdirSync(dirname(tracePath), { recursive: true });
  writeFileSync(tracePath, JSON.stringify({ cost_usd: usd }) + '\n');
  return tracePath;
}

function respuestaPerdida() {
  return Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_SOCKET', message: 'other side closed after completing generation' } });
}

async function intentar(fn) {
  try {
    await fn();
    return 'OK';
  } catch (e) {
    return e.code ?? e.name;
  }
}

test('JZ1: respuesta perdida despues de ejecutar no habilita gasto repetido sin registrar', async (t) => {
  const tracePath = trazaDelJuez(t);
  let calls = 0;
  let actual = 7.99;
  const errors = [];
  const transport = async () => {
    calls++;
    actual += COSTO_REAL;
    throw respuestaPerdida();
  };
  const opts = { transport, env: ENV, tracePath };
  const a = new EmberClient(opts);
  for (const c of [a, a, new EmberClient(opts)]) errors.push(await intentar(() => c.chat(REQ)));
  const recorded = readTotalUsd(tracePath);
  console.log(JSON.stringify({ case: 'JZ1', calls, actual: actual.toFixed(6), recorded, lock: existsSync(tracePath + '.lock'), errors }));
  assert.equal(calls, 1, 'una llamada enviada cuyo resultado se perdio debe conservar la reserva o bloquear nuevas llamadas');
  assert.ok(actual <= 8, `gasto real simulado US$${actual.toFixed(6)} supera el tope`);
  assert.ok(recorded >= actual - 1e-9, `lo anotado (US$${recorded}) no puede ser menos que lo cobrado (US$${actual.toFixed(6)})`);
  assert.deepEqual(errors, ['TypeError', 'BUDGET_EXCEEDED', 'BUDGET_EXCEEDED']);
});

test('JZ1: la llamada perdida queda en la traza como gastada por la reserva entera, con su id', async (t) => {
  const tracePath = trazaDelJuez(t, 1);
  const transport = async () => { throw respuestaPerdida(); };
  const client = new EmberClient({ transport, env: ENV, tracePath });
  let err;
  await client.chat({ ...REQ, call_id: 'venta-17' }).catch((e) => { err = e; });
  assert.equal(err?.name, 'TypeError', 'el error del transporte llega tal cual');
  assert.equal(err.contabilizada, true);
  assert.equal(err.callId, 'venta-17');
  const linea = readTrace(tracePath).at(-1);
  assert.equal(linea.sin_respuesta, true);
  assert.equal(linea.call_id, 'venta-17');
  assert.equal(linea.tokens_out, 12000);
  assert.ok(linea.cost_usd >= COSTO_REAL, `se anotó US$${linea.cost_usd}`);
  assert.equal(linea.cost_usd, err.reservaUsd);
  assert.equal(readTotalUsd(tracePath), 1 + linea.cost_usd, 'la reserva no se cuenta dos veces (traza + diario)');
  assert.equal(existsSync(tracePath + '.lock'), false, 'anotado el gasto, el candado se suelta');
  assert.equal(JSON.stringify(readTrace(tracePath)).includes('solo-falsa'), false);
});

test('JZ1: la reserva se anota en disco ANTES de enviar y la ve cualquier otro lector', async (t) => {
  const tracePath = trazaDelJuez(t, 1);
  let vistoEnVuelo;
  let diarioEnVuelo;
  const transport = async () => {
    vistoEnVuelo = readTotalUsd(tracePath);
    diarioEnVuelo = readFileSync(tracePath + '.reservas.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    return { ok: true, status: 200, json: async () => ({ model: 'fake', choices: [], usage: { prompt_tokens: 10, completion_tokens: 20 } }) };
  };
  const { usage, callId } = await new EmberClient({ transport, env: ENV, tracePath }).chat(REQ);
  assert.ok(vistoEnVuelo >= 1 + COSTO_REAL, `en vuelo el acumulado era US$${vistoEnVuelo}`);
  assert.equal(diarioEnVuelo.length, 1);
  assert.equal(diarioEnVuelo[0].estado, 'reservada');
  assert.equal(diarioEnVuelo[0].call_id, callId);
  assert.equal(diarioEnVuelo[0].tokens_out_max, 12000);
  // Con el resultado en la mano, la reserva se reemplaza por el costo real.
  assert.equal(usage.cost_usd, 0.000011);
  assert.equal(readTotalUsd(tracePath), 1.000011);
});

test('JZ1: una reserva que nadie cerró (el proceso murió con la llamada en vuelo) sigue contando para otro proceso', async (t) => {
  const tracePath = trazaDelJuez(t);
  const modulo = new URL('../src/ember-client.js', import.meta.url).href;
  const hijo = `
    const { EmberClient } = await import(${JSON.stringify(modulo)});
    const transport = async () => { process.exit(7); };
    await new EmberClient({ transport, env: { META_MODEL_API_KEY: 'solo-falsa' }, tracePath: ${JSON.stringify(tracePath)} }).chat({ messages: [{ role: 'user', content: 'hola' }], max_tokens: 12000 });
  `;
  const p = spawnSync(process.execPath, ['--input-type=module', '-e', hijo], { stdio: 'ignore' });
  assert.equal(p.status, 7, 'el hijo murió dentro de la llamada');
  assert.ok(readTotalUsd(tracePath) >= 7.99 + COSTO_REAL, `acumulado US$${readTotalUsd(tracePath)}`);
  let calls = 0;
  const transport = async () => { calls++; throw respuestaPerdida(); };
  const error = await intentar(() => new EmberClient({ transport, env: ENV, tracePath }).chat(REQ));
  assert.equal(calls, 0, `otro proceso volvió a llamar con la reserva del muerto pendiente (${error})`);
});

test('JZ1 id: repetir la misma llamada con el mismo id no se envía ni se cobra dos veces', async (t) => {
  const tracePath = trazaDelJuez(t, 1);
  let calls = 0;
  let falla = true;
  const transport = async () => {
    calls++;
    if (falla) throw respuestaPerdida();
    return { ok: true, status: 200, json: async () => ({ model: 'fake', choices: [], usage: { prompt_tokens: 10, completion_tokens: 20 } }) };
  };
  const opts = { transport, env: ENV, tracePath };
  const a = new EmberClient(opts);
  // Perdida, y repetida con el mismo id desde la misma instancia y desde otra.
  const errores = [await intentar(() => a.chat({ ...REQ, call_id: 'c-1' }))];
  const trasLaPrimera = readTotalUsd(tracePath);
  errores.push(await intentar(() => a.chat({ ...REQ, call_id: 'c-1' })));
  errores.push(await intentar(() => new EmberClient(opts).chat({ ...REQ, call_id: 'c-1' })));
  assert.deepEqual(errores, ['TypeError', 'LLAMADA_REPETIDA', 'LLAMADA_REPETIDA']);
  assert.equal(calls, 1);
  assert.equal(readTotalUsd(tracePath), trasLaPrimera);
  // Una cobrada con éxito tampoco se repite con su id.
  falla = false;
  await a.chat({ ...REQ, call_id: 'c-2' });
  const trasLaSegunda = readTotalUsd(tracePath);
  assert.equal(await intentar(() => a.chat({ ...REQ, call_id: 'c-2' })), 'LLAMADA_REPETIDA');
  assert.equal(calls, 2);
  assert.equal(readTotalUsd(tracePath), trasLaSegunda);
  assert.equal(readTrace(tracePath).length, 3);
  // El id no viaja al proveedor: el cuerpo es el mismo de siempre.
  let cuerpo;
  await new EmberClient({ ...opts, transport: async (_u, init) => { cuerpo = JSON.parse(init.body); return transport(); } }).chat({ ...REQ, call_id: 'c-3' });
  assert.deepEqual(Object.keys(cuerpo).sort(), ['max_tokens', 'messages', 'model']);
});

test('JZ1: un 5xx (pudo procesarse) se contabiliza; un 4xx (rechazada sin procesar) libera la reserva y queda escrito', async (t) => {
  for (const [status, gastada] of [[502, true], [503, true], [401, false], [429, false]]) {
    const tracePath = trazaDelJuez(t, 1);
    const transport = async () => ({ ok: false, status, text: async () => 'x' });
    const error = await intentar(() => new EmberClient({ transport, env: ENV, tracePath }).chat({ ...REQ, call_id: 'h' }));
    assert.equal(error, 'EMBER_HTTP_ERROR');
    assert.equal(readTotalUsd(tracePath) > 1, gastada, `HTTP ${status}: acumulado US$${readTotalUsd(tracePath)}`);
    assert.equal(budget.estadoDeLlamada(tracePath, 'h'), gastada ? 'sin_respuesta' : 'liberada');
    assert.equal(existsSync(tracePath + '.lock'), false);
  }
});

test('JZ1: si ni el gasto perdido se puede anotar en la traza, la reserva queda abierta y frena igual', async (t) => {
  const tracePath = trazaDelJuez(t);
  const { chmodSync } = await import('node:fs');
  let calls = 0;
  const transport = async () => {
    calls++;
    chmodSync(tracePath, 0o444);
    throw respuestaPerdida();
  };
  const opts = { transport, env: ENV, tracePath };
  const primero = await intentar(() => new EmberClient(opts).chat(REQ));
  chmodSync(tracePath, 0o644);
  const segundo = await intentar(() => new EmberClient(opts).chat(REQ));
  assert.equal(calls, 1, `errores: ${primero}, ${segundo}`);
  assert.equal(readTrace(tracePath).length, 1, 'la traza no recibió la línea');
  assert.ok(readTotalUsd(tracePath) >= 7.99 + COSTO_REAL, 'pero la reserva abierta cuenta');
});

test('JZ1: un diario de reservas ilegible bloquea (no se subcuenta)', async (t) => {
  const tracePath = trazaDelJuez(t, 1);
  writeFileSync(tracePath + '.reservas.jsonl', '{"call_id":"x","estado":"reservada","reserva_units":10}\n{roto\n');
  let calls = 0;
  const transport = async () => { calls++; throw respuestaPerdida(); };
  assert.equal(await intentar(() => new EmberClient({ transport, env: ENV, tracePath }).chat(REQ)), 'TRACE_CORRUPT');
  assert.equal(calls, 0);
});

test('JZ2: usage ausente no devuelve al saldo la reserva que pudo consumirse', async (t) => {
  const tracePath = trazaDelJuez(t);
  let calls = 0;
  let actual = 7.99;
  const transport = async () => {
    calls++;
    actual += COSTO_REAL;
    // Un resultado sin usage puede omitir tokens de razonamiento o una respuesta incompleta.
    return { ok: true, status: 200, json: async () => ({ choices: [] }) };
  };
  const client = new EmberClient({ transport, env: ENV, tracePath });
  const errors = [];
  for (let n = 0; n < 3; n++) errors.push(await intentar(() => client.chat(REQ)));
  console.log(JSON.stringify({ case: 'JZ2', calls, actual: actual.toFixed(6), recorded: readTotalUsd(tracePath), errors }));
  assert.ok(actual <= 8, 'sin usage real, la reserva maxima debe permanecer cobrada o bloquear nuevas llamadas');
  assert.equal(calls, 1);
  assert.ok(readTotalUsd(tracePath) >= actual - 1e-9);
});
