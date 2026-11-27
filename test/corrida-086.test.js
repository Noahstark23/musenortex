// Defectos destapados por la corrida viva 086 contra Muse Ember (2026-11-27).
//
// D1: el ID de modelo por defecto no existe en el proveedor (HTTP 404
//     model_not_found); GET /v1/models lista «muse-ember-1.0».
// D2: muse-ember-1.0 razona antes de responder y el razonamiento sale del
//     mismo max_tokens. Medido en vivo con la petición del asistente: con
//     techo 300 gastó 298 en razonar y cortó (finish_reason «length», sin
//     tool_calls); con techo amplio usó 572 de razonamiento + 125 de respuesta.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Asistente } from '../src/asistente.js';
import { DEFAULT_MODEL, EmberClient } from '../src/ember-client.js';
import { nortexFalso } from './fakes.js';
import { FAKE_KEY, tempTracePath } from './helpers.js';

// Lo medido en la corrida viva (sonda-techo, techo 4000).
const RAZONAMIENTO = 572;
const RESPUESTA = 125;

/** Modelo que razona: si el techo no cubre razonamiento + respuesta, corta sin tool_calls. */
function emberQueRazona(paso) {
  const calls = [];
  const transport = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    const alcanza = body.max_tokens >= RAZONAMIENTO + RESPUESTA;
    const payload = alcanza
      ? {
          model: body.model,
          choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: paso.tool, arguments: JSON.stringify(paso.args) } }] } }],
          usage: { prompt_tokens: 1347, completion_tokens: RAZONAMIENTO + RESPUESTA, completion_tokens_details: { reasoning_tokens: RAZONAMIENTO } },
        }
      : {
          model: body.model,
          choices: [{ index: 0, finish_reason: 'length', message: { role: 'assistant', content: null, refusal: null } }],
          usage: { prompt_tokens: 1347, completion_tokens: body.max_tokens, completion_tokens_details: { reasoning_tokens: Math.max(0, body.max_tokens - 2) } },
        };
    return { ok: true, status: 200, headers: new Headers(), json: async () => payload, text: async () => JSON.stringify(payload) };
  };
  return { transport, calls };
}

test('086 D1: el modelo por defecto es un ID que el proveedor lista (muse-ember-1.0)', () => {
  assert.equal(DEFAULT_MODEL, 'muse-ember-1.0');
});

test('086 D2: el techo de salida deja lugar al razonamiento del modelo y la frase llega a propuesta', async (t) => {
  const { transport, calls } = emberQueRazona({ tool: 'agregar_producto', args: { nombre: 'Jabón Azul 086-1127', precio: 35.0, stock_inicial: 12.0 } });
  const ember = new EmberClient({ transport, env: { META_MODEL_API_KEY: FAKE_KEY }, tracePath: tempTracePath(t) });
  const asistente = new Asistente({ ember, nortex: nortexFalso(), env: {} });

  const r = await asistente.decir('Agregame un producto nuevo: Jabón Azul 086-1127, a 35 córdobas, y tengo 12 unidades');

  assert.equal(calls.length, 1);
  assert.equal(r.texto, 'Voy a agregar Jabón Azul 086-1127 a C$35.00 con 12 unidades. ¿Confirma? (sí/no)');
  assert.deepEqual(r.pendiente, { nombre: 'agregar_producto', args: { nombre: 'Jabón Azul 086-1127', precio: 35, stock_inicial: 12 } });
});
