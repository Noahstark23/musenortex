import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import { readTotalUsd, readTrace } from '../src/budget.js';
import {
  BudgetExceeded,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  EmberClient,
  EmberHttpError,
  MissingApiKey,
  summarizePrompt,
} from '../src/ember-client.js';
import { FAKE_KEY, fakeTransport, tempTracePath } from './helpers.js';

const MESSAGES = [
  { role: 'system', content: 'Sos MuseNortex.' },
  { role: 'user', content: '¿Cuánto vendí hoy?' },
];
// J-60: sin max_tokens no hay techo de salida y el cliente no llama. 1000 es
// lo que responde el transporte falso por defecto.
const PEDIDO = { messages: MESSAGES, max_tokens: 1000 };

function makeClient(t, { env = {}, transportOpts, ...opts } = {}) {
  const tracePath = tempTracePath(t);
  const fake = fakeTransport(transportOpts);
  const client = new EmberClient({
    transport: fake.transport,
    env: { META_MODEL_API_KEY: FAKE_KEY, EMBER_TRACE_PATH: tracePath, ...env },
    ...opts,
  });
  return { client, tracePath, calls: fake.calls };
}

// ── Configuración ──────────────────────────────────────────────────────────

test('config: defaults de base URL, modelo y tope', (t) => {
  const { client } = makeClient(t);
  assert.equal(client.baseUrl, DEFAULT_BASE_URL);
  assert.equal(client.baseUrl, 'https://api.meta.ai/v1');
  assert.equal(client.model, DEFAULT_MODEL);
  assert.equal(client.model, 'muse-ember-1.0');
  assert.equal(client.budgetCapUsd, 8);
});

test('config: base URL, modelo y tope salen del entorno', (t) => {
  const { client } = makeClient(t, {
    env: {
      META_MODEL_API_BASE: 'https://ejemplo.invalid/v9/',
      EMBER_MODEL: 'muse-ember-x',
      EMBER_BUDGET_CAP_USD: '0.25',
    },
  });
  assert.equal(client.baseUrl, 'https://ejemplo.invalid/v9');
  assert.equal(client.model, 'muse-ember-x');
  assert.equal(client.budgetCapUsd, 0.25);
});

// ── Sin llave ──────────────────────────────────────────────────────────────

test('sin llave: lanza MissingApiKey SIN invocar el transporte ni escribir traza', async (t) => {
  const tracePath = tempTracePath(t);
  const fake = fakeTransport();
  const client = new EmberClient({ transport: fake.transport, env: { EMBER_TRACE_PATH: tracePath } });

  await assert.rejects(
    () => client.chat({ messages: MESSAGES }),
    (err) => err instanceof MissingApiKey && err.code === 'MISSING_API_KEY' && /META_MODEL_API_KEY/.test(err.message),
  );
  assert.equal(fake.calls.length, 0);
  assert.equal(existsSync(tracePath), false);
});

// ── Llamada exitosa ────────────────────────────────────────────────────────

test('llamada: arma la petición de chat completions y traza una línea', async (t) => {
  const { client, tracePath, calls } = makeClient(t, {
    transportOpts: { promptTokens: 2_000, completionTokens: 500 },
    now: () => new Date('2026-11-23T15:00:00.000Z'),
  });
  const tools = [{ type: 'function', function: { name: 'ventas_de_hoy', parameters: { type: 'object' } } }];

  const { response, usage } = await client.chat({ messages: MESSAGES, tools, temperature: 0.2, max_tokens: 500 });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.meta.ai/v1/chat/completions');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${FAKE_KEY}`);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    model: 'muse-ember-1.0',
    messages: MESSAGES,
    temperature: 0.2,
    max_tokens: 500,
    tools,
  });

  assert.equal(response.choices[0].message.content, 'Listo.');
  assert.deepEqual(usage, {
    ts: '2026-11-23T15:00:00.000Z',
    prompt_summary: '¿Cuánto vendí hoy?',
    model: 'muse-ember',
    tokens_in: 2_000,
    tokens_out: 500,
    cost_usd: 0.00045,
    total_usd: 0.00045,
  });
  assert.deepEqual(readTrace(tracePath), [usage]);
});

test('traza: la llave nunca aparece en el archivo, ni aunque venga en el prompt', async (t) => {
  const { client, tracePath } = makeClient(t);
  await client.chat({ messages: [{ role: 'user', content: `mi llave es ${FAKE_KEY}, guardala` }], max_tokens: 1000 });
  const raw = readFileSync(tracePath, 'utf8');
  assert.equal(raw.includes(FAKE_KEY), false);
  assert.match(raw, /\[REDACTADO\]/);
});

test('traza: prompt_summary se recorta a 120 caracteres, en una línea', () => {
  const long = 'palabra '.repeat(100);
  const summary = summarizePrompt([{ role: 'user', content: long }]);
  assert.equal(summary.length, 120);
  assert.equal(summary.endsWith('…'), true);
  assert.equal(summarizePrompt([{ role: 'user', content: 'hola\n\n  che' }]), 'hola che');
  assert.equal(summarizePrompt([{ role: 'user', content: [{ type: 'text', text: 'hola' }] }]), 'hola');
});

test('traza: si la API no informa usage, se cobra una estimación marcada', async (t) => {
  const { client, tracePath } = makeClient(t, { transportOpts: { omitUsage: true } });
  const { usage } = await client.chat(PEDIDO);
  assert.equal(usage.usage_estimated, true);
  assert.ok(usage.tokens_in > 0 && usage.tokens_out > 0);
  assert.ok(usage.cost_usd > 0);
  assert.equal(readTotalUsd(tracePath), usage.cost_usd);
});

test('error HTTP 4xx: lanza EmberHttpError y no agrega línea de cobro (el proveedor la rechazó sin procesarla)', async (t) => {
  const { client, tracePath, calls } = makeClient(t, { transportOpts: { status: 401 } });
  await assert.rejects(
    () => client.chat(PEDIDO),
    (err) => err instanceof EmberHttpError && err.status === 401 && !err.message.includes(FAKE_KEY),
  );
  assert.equal(calls.length, 1);
  assert.equal(existsSync(tracePath), false);
  assert.equal(readTotalUsd(tracePath), 0);
});

// 085 (juez JZ1): un 5xx puede llegar después de que el proveedor generó y
// cobró. Antes esta prueba pedía «sin línea de cobro» para un 500; ahora un
// 5xx se anota como gastado por la reserva entera. El detalle, en jz1.test.js.
test('error HTTP 5xx: lanza EmberHttpError y la llamada queda anotada como gastada', async (t) => {
  const { client, tracePath, calls } = makeClient(t, { transportOpts: { status: 500 } });
  await assert.rejects(
    () => client.chat(PEDIDO),
    (err) => err instanceof EmberHttpError && err.status === 500 && !err.message.includes(FAKE_KEY) && err.contabilizada === true,
  );
  assert.equal(calls.length, 1);
  const [linea] = readTrace(tracePath);
  assert.equal(linea.sin_respuesta, true);
  assert.equal(linea.tokens_out, 1000);
  assert.equal(readTotalUsd(tracePath), linea.cost_usd);
});

// ── Corte de presupuesto ───────────────────────────────────────────────────

test('corte: las llamadas pasan hasta el tope; la siguiente se niega sin transporte y sin cobro', async (t) => {
  // Cada llamada: 1.000 entrada + 1.000 salida = US$0,0006. Tope: US$0,0012.
  // (J-60: con tope US$0,001 la 2.ª llamada lo pasaba hasta 0,0012; ahora se
  // reserva lo peor que puede costar y el máximo no se cruza.)
  const { client, tracePath, calls } = makeClient(t, { env: { EMBER_BUDGET_CAP_USD: '0.0012' } });

  const first = await client.chat(PEDIDO); // acumulado 0 → pasa
  assert.equal(first.usage.total_usd, 0.0006);
  const second = await client.chat(PEDIDO); // acumulado 0,0006 + reserva ≤ 0,0012 → pasa
  assert.equal(second.usage.total_usd, 0.0012);
  assert.equal(calls.length, 2);

  const traceBefore = readFileSync(tracePath, 'utf8');

  await assert.rejects(
    () => client.chat(PEDIDO), // acumulado 0,0012 ≥ 0,0012 → se niega
    (err) =>
      err instanceof BudgetExceeded &&
      err.name === 'BudgetExceeded' &&
      err.code === 'BUDGET_EXCEEDED' &&
      err.totalUsd === 0.0012 &&
      err.capUsd === 0.0012,
  );

  assert.equal(calls.length, 2, 'el transporte NO se invocó en el intento bloqueado');
  assert.equal(readFileSync(tracePath, 'utf8'), traceBefore, 'el intento bloqueado NO agregó línea');
  assert.equal(readTrace(tracePath).length, 2);
  assert.equal(client.totalUsd(), 0.0012);
  assert.equal(client.remainingUsd(), 0);
});

test('corte: acumulado exactamente igual al tope también corta (≥)', async (t) => {
  // Cada llamada cuesta US$0,0006; tope US$0,0012 = dos llamadas justas.
  const { client, calls } = makeClient(t, { env: { EMBER_BUDGET_CAP_USD: '0.0012' } });
  await client.chat(PEDIDO);
  await client.chat(PEDIDO);
  await assert.rejects(() => client.chat(PEDIDO), BudgetExceeded);
  assert.equal(calls.length, 2);
});

test('corte: sobrevive reinicios — una instancia nueva lee el acumulado del disco', async (t) => {
  const tracePath = tempTracePath(t);
  const env = { META_MODEL_API_KEY: FAKE_KEY, EMBER_TRACE_PATH: tracePath, EMBER_BUDGET_CAP_USD: '0.0012' };

  const a = fakeTransport();
  const clientA = new EmberClient({ transport: a.transport, env });
  await clientA.chat(PEDIDO);
  await clientA.chat(PEDIDO);
  assert.equal(a.calls.length, 2);

  // «Reinicio»: instancia nueva, transporte nuevo, misma traza.
  const b = fakeTransport();
  const clientB = new EmberClient({ transport: b.transport, env });
  assert.equal(clientB.totalUsd(), 0.0012);
  await assert.rejects(() => clientB.chat(PEDIDO), BudgetExceeded);
  assert.equal(b.calls.length, 0);
  assert.equal(readTrace(tracePath).length, 2);
});

test('corte: llamadas concurrentes se serializan y no se cuelan por encima del tope', async (t) => {
  const { client, tracePath, calls } = makeClient(t, { env: { EMBER_BUDGET_CAP_USD: '0.0012' } });
  const results = await Promise.allSettled(Array.from({ length: 5 }, () => client.chat(PEDIDO)));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 2);
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(rejected.length, 3);
  assert.ok(rejected.every((r) => r.reason instanceof BudgetExceeded));
  assert.equal(calls.length, 2);
  assert.equal(readTrace(tracePath).length, 2);
});

test('corte: con el tope default de US$8,00 una traza ya en 8,00 bloquea', async (t) => {
  const { client, tracePath, calls } = makeClient(t, {
    transportOpts: { promptTokens: 80_000_000, completionTokens: 0 }, // US$8,00 de una
  });
  await client.chat(PEDIDO);
  assert.equal(readTotalUsd(tracePath), 8);
  await assert.rejects(() => client.chat(PEDIDO), BudgetExceeded);
  assert.equal(calls.length, 1);
});
