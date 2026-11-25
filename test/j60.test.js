// Juicio J-60 (trabajo 030) sobre el esqueleto 04e0883e: sus tres fallos,
// reproducidos con las mismas condiciones que usó el juez, como pruebas del
// repo. Transporte falso, traza temporal, sin red.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';

import { readTotalUsd, resolveBudgetCapUsd } from '../src/budget.js';
import { BudgetExceeded, EmberClient } from '../src/ember-client.js';
import { McpClient } from '../src/mcp-client.js';
import { TOOLS } from '../src/tools.js';
import { FAKE_KEY, fakeTransport, tempTracePath } from './helpers.js';

const MESSAGES = [{ role: 'user', content: 'Prueba local del juez' }];

/** Traza sembrada con un gasto previo, como la del juez. */
function sembrar(tracePath, totalUsd) {
  mkdirSync(dirname(tracePath), { recursive: true });
  writeFileSync(tracePath, JSON.stringify({ ts: '2026-11-24T00:00:00Z', prompt_summary: 'Fixture del juez', model: 'fake', tokens_in: Math.round(totalUsd * 1e7), tokens_out: 0, cost_usd: totalUsd, total_usd: totalUsd }) + '\n');
}

// ── J-60 (1): US$8 es un máximo, no un umbral del gasto pasado ─────────────

test('J60-1a: con US$7,99 gastados no se hace una llamada que puede costar US$0,015 (max_tokens 30000)', async (t) => {
  const tracePath = tempTracePath(t);
  sembrar(tracePath, 7.99);
  const fake = fakeTransport({ promptTokens: 0, completionTokens: 30000 });
  const client = new EmberClient({ transport: fake.transport, env: { META_MODEL_API_KEY: FAKE_KEY }, tracePath });
  await assert.rejects(() => client.chat({ messages: MESSAGES, max_tokens: 30000 }), BudgetExceeded);
  assert.equal(fake.calls.length, 0, 'el corte duro debe impedir superar US$8');
  assert.equal(readTotalUsd(tracePath), 7.99);
});

test('J60-1b: un tope configurado por encima de US$8 no se acepta (no se puede subir el máximo)', () => {
  assert.throws(() => resolveBudgetCapUsd(undefined, { EMBER_BUDGET_CAP_USD: '10.5' }), TypeError);
  assert.throws(() => resolveBudgetCapUsd(8.01, {}), TypeError);
  assert.throws(() => new EmberClient({ env: { META_MODEL_API_KEY: FAKE_KEY, EMBER_BUDGET_CAP_USD: '10.5' } }), TypeError);
  assert.equal(resolveBudgetCapUsd(8, {}), 8);
});

test('J60-1c: sin max_tokens la salida no tiene techo: la llamada no se hace', async (t) => {
  const tracePath = tempTracePath(t);
  const fake = fakeTransport();
  const client = new EmberClient({ transport: fake.transport, env: { META_MODEL_API_KEY: FAKE_KEY }, tracePath });
  await assert.rejects(() => client.chat({ messages: MESSAGES }), { code: 'MAX_TOKENS_REQUERIDO' });
  assert.equal(fake.calls.length, 0);
});

test('J60-1d: si lo peor que puede costar la llamada entra en el saldo, se hace y el total no pasa de US$8', async (t) => {
  const tracePath = tempTracePath(t);
  sembrar(tracePath, 7.99);
  // Saldo US$0,01 = 100.000 unidades. 10.000 tokens de salida = 50.000; la entrada se reserva aparte.
  const fake = fakeTransport({ promptTokens: 50, completionTokens: 10000 });
  const client = new EmberClient({ transport: fake.transport, env: { META_MODEL_API_KEY: FAKE_KEY }, tracePath });
  await client.chat({ messages: MESSAGES, max_tokens: 10000 });
  assert.equal(fake.calls.length, 1);
  assert.ok(readTotalUsd(tracePath) <= 8, `total ${readTotalUsd(tracePath)}`);
  assert.equal(readFileSync(tracePath, 'utf8').trim().split('\n').length, 2);
});

// ── J-60 (3): sin traza que se pueda escribir no hay llamada ───────────────

test('J60-3a: la carpeta de la traza no se puede crear -> ninguna llamada, ni la primera ni las siguientes', async (t) => {
  const base = tempTracePath(t);
  mkdirSync(dirname(base), { recursive: true });
  // Un ARCHIVO donde debería estar la carpeta de la traza (el caso del juez).
  writeFileSync(`${dirname(base)}/no-es-carpeta`, 'fixture');
  const tracePath = `${dirname(base)}/no-es-carpeta/usage.jsonl`;
  const fake = fakeTransport();
  const client = new EmberClient({ transport: fake.transport, env: { META_MODEL_API_KEY: FAKE_KEY }, tracePath });
  const errores = [];
  for (let i = 0; i < 2; i++) errores.push(await intentar(() => client.chat({ messages: MESSAGES, max_tokens: 1000 })));
  assert.equal(fake.calls.length, 0, `no se debe enviar si no puede persistir la traza (errores: ${errores})`);
  assert.deepEqual(errores, ['TRAZA_NO_ESCRIBIBLE', 'TRAZA_NO_ESCRIBIBLE']);
});

/** Devuelve el código del error (o 'SIN_ERROR'). */
async function intentar(fn) {
  try {
    await fn();
    return 'SIN_ERROR';
  } catch (err) {
    return err.code ?? err.name;
  }
}

test('J60-3b: la traza falla al anotar una llamada ya hecha -> el cliente no vuelve a llamar aunque la traza se recupere', async (t) => {
  const tracePath = tempTracePath(t);
  sembrar(tracePath, 0.001);
  const fake = fakeTransport();
  // La traza deja de aceptar escrituras mientras la llamada está en vuelo.
  const transport = async (url, init) => {
    chmodSync(tracePath, 0o444);
    return fake.transport(url, init);
  };
  const client = new EmberClient({ transport, env: { META_MODEL_API_KEY: FAKE_KEY }, tracePath });
  const primero = await intentar(() => client.chat({ messages: MESSAGES, max_tokens: 1000 }));
  assert.equal(fake.calls.length, 1);
  chmodSync(tracePath, 0o644); // la falla fue pasajera
  const segundo = await intentar(() => client.chat({ messages: MESSAGES, max_tokens: 1000 }));
  assert.equal(fake.calls.length, 1, `una llamada sin anotar no habilita otra (errores: ${primero}, ${segundo}; total anotado US$${readTotalUsd(tracePath)})`);
  assert.deepEqual([primero, segundo], ['TRAZA_NO_ESCRIBIBLE', 'TRAZA_NO_ESCRIBIBLE']);
});

// ── J-60 (2): el cliente MCP no es una vía de escritura ────────────────────
// Las escrituras del asistente van SOLO por src/ejecutores.js (candado Demo +
// «sí» del dueño). El cliente MCP, exportado y sin usuarios en src/, mandaba
// cualquier acción a tools/call sin mirar tenant ni confirmación.

const ACCIONES = TOOLS.filter((tool) => tool.kind === 'action');
const ENTRADAS = {
  agregar_producto: { nombre: 'J60 ficticio', precio: 1 },
  registrar_venta: { items: [{ producto: 'J60 ficticio', cantidad: 1 }], forma_pago: 'efectivo' },
  anotar_fiado: { cliente: 'J60 ficticio', monto: 1 },
  configurar_negocio_alta: { negocio: { nombre: 'J60 ficticio', rubro: 'prueba' }, productos: [{ nombre: 'J60 ficticio', precio: 1 }] },
};

function mcpFalso() {
  const enviados = [];
  const client = new McpClient({
    env: { NORTEX_MCP_TOKEN: 'token-falso-de-test' },
    transport: async (_url, init) => {
      const request = JSON.parse(init.body);
      enviados.push(request);
      return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ jsonrpc: '2.0', id: request.id, result: { simulated: true } }) };
    },
  });
  return { client, enviados };
}

for (const escenario of [
  { nombre: 'tenant ajeno incluso confirmado', contexto: { tenantId: 'tenant-ajeno-j60', confirmed: true } },
  { nombre: 'tenant ausente incluso confirmado', contexto: { confirmed: true } },
  { nombre: 'Demo sin confirmación', contexto: { tenantId: 'demo', confirmed: false } },
]) {
  test(`J60-2: el cliente MCP no manda ninguna de las ${ACCIONES.length} acciones (${escenario.nombre})`, async () => {
    const { client, enviados } = mcpFalso();
    const errores = [];
    for (const tool of ACCIONES) {
      errores.push(await intentar(() => client.callTool(tool.name, { ...ENTRADAS[tool.name], ...escenario.contexto })));
      errores.push(await intentar(() => client.request('tools/call', { name: tool.name, arguments: { ...ENTRADAS[tool.name], ...escenario.contexto } })));
    }
    assert.equal(enviados.length, 0, `ninguna acción insegura debe alcanzar el transporte (enviadas: ${enviados.map((r) => r.params.name)})`);
    assert.ok(errores.every((e) => e === 'ACCION_POR_MCP'), String(errores));
  });
}

test('J60-2 (juez JX2): tampoco por notify — una acción con tenant ajeno y sin «sí» no llega al transporte', async () => {
  const { client, enviados } = mcpFalso();
  const errores = [];
  for (const tool of ACCIONES) {
    errores.push(await intentar(() => client.notify('tools/call', { name: tool.name, arguments: { ...ENTRADAS[tool.name], tenantId: 'tenant-ajeno', confirmed: false } })));
  }
  errores.push(await intentar(() => client.notify('tools/call', { name: 'herramienta_desconocida', arguments: {} })));
  assert.equal(enviados.length, 0, `una acción alcanzó el transporte por notify (enviadas: ${enviados.map((r) => r.params?.name)})`);
  assert.ok(errores.every((e) => e === 'ACCION_POR_MCP'), String(errores));
});

test('J60-2 control: las lecturas siguen pasando por el cliente MCP', async () => {
  const { client, enviados } = mcpFalso();
  assert.deepEqual(await client.callTool('ventas_de_hoy', {}), { simulated: true });
  assert.equal(enviados.length, 1);
});

// ── Orden de los cortes (prueba original del juez J-60, sin max_tokens) ────
// Lo que no depende de la petición (gasto ya hecho, traza) se dice primero:
// con US$8 gastados la respuesta es «presupuesto agotado», no «falta max_tokens».

test('J60 orden: con US$8 gastados y sin max_tokens, el motivo es el presupuesto', async (t) => {
  const tracePath = tempTracePath(t);
  sembrar(tracePath, 8);
  const fake = fakeTransport();
  const client = new EmberClient({ transport: fake.transport, env: { META_MODEL_API_KEY: FAKE_KEY }, tracePath });
  assert.equal(await intentar(() => client.chat({ messages: MESSAGES })), 'BUDGET_EXCEEDED');
  assert.equal(fake.calls.length, 0);
});

test('J60 orden: con la traza imposible de escribir y sin max_tokens, el motivo es la traza', async (t) => {
  const base = tempTracePath(t);
  mkdirSync(dirname(base), { recursive: true });
  writeFileSync(`${dirname(base)}/no-es-carpeta`, 'fixture');
  const fake = fakeTransport();
  const client = new EmberClient({ transport: fake.transport, env: { META_MODEL_API_KEY: FAKE_KEY }, tracePath: `${dirname(base)}/no-es-carpeta/usage.jsonl` });
  assert.equal(await intentar(() => client.chat({ messages: MESSAGES })), 'TRAZA_NO_ESCRIBIBLE');
  assert.equal(fake.calls.length, 0);
});

// ── Devolución del 042 (ronda 1): la reserva tiene que valer para TODOS los
// que gastan sobre la misma traza, no solo para una instancia ─────────────

/** Transporte que tarda: las dos llamadas se pisan si nada las ordena. */
function transporteLento(completionTokens) {
  let calls = 0;
  const transport = async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 20));
    const payload = { model: 'fake', choices: [{ message: { role: 'assistant', content: 'ok' } }], usage: { prompt_tokens: 10, completion_tokens: completionTokens } };
    return { ok: true, status: 200, json: async () => payload };
  };
  return { transport, llamadas: () => calls };
}

test('J60-1e (juez JX1): dos clientes del mismo proceso, misma traza con US$7,99, a la vez -> el total no pasa de US$8', async (t) => {
  const tracePath = tempTracePath(t);
  sembrar(tracePath, 7.99);
  // Saldo 100.000 unidades; cada llamada reserva 60.000 + el cuerpo: entra una sola.
  const lento = transporteLento(12000);
  const opts = { transport: lento.transport, env: { META_MODEL_API_KEY: FAKE_KEY }, tracePath };
  const resultados = await Promise.allSettled([new EmberClient(opts), new EmberClient(opts)].map((c) => c.chat({ messages: MESSAGES, max_tokens: 12000 })));
  assert.ok(readTotalUsd(tracePath) <= 8, `total US$${readTotalUsd(tracePath)} con estados ${resultados.map((r) => r.status)}`);
  assert.equal(lento.llamadas(), 1);
  assert.deepEqual(resultados.map((r) => (r.status === 'fulfilled' ? 'ok' : r.reason.code)), ['ok', 'BUDGET_EXCEEDED']);
});

test('J60-1f: dos PROCESOS sobre la misma traza con US$7,99, a la vez -> el total no pasa de US$8', async (t) => {
  const tracePath = tempTracePath(t);
  sembrar(tracePath, 7.99);
  const dir = dirname(tracePath);
  const modulo = new URL('../src/ember-client.js', import.meta.url).href;
  // Cada proceso, si llega a llamar, espera dentro de la llamada a que el otro
  // también llegue (o 1,5 s): si nada los ordena, las dos llamadas se solapan.
  const hijo = (n) => `
    const { EmberClient } = await import(${JSON.stringify(modulo)});
    const { writeFileSync, existsSync } = await import('node:fs');
    const dir = ${JSON.stringify(dir)};
    const transport = async () => {
      writeFileSync(dir + '/dentro-${n}', '');
      const t0 = Date.now();
      while (!existsSync(dir + '/dentro-${1 - n}') && Date.now() - t0 < 1500) await new Promise((r) => setTimeout(r, 10));
      return { ok: true, status: 200, json: async () => ({ model: 'fake', choices: [], usage: { prompt_tokens: 10, completion_tokens: 12000 } }) };
    };
    const c = new EmberClient({ transport, env: { META_MODEL_API_KEY: 'llave-falsa' }, tracePath: ${JSON.stringify(tracePath)} });
    try { await c.chat({ messages: [{ role: 'user', content: 'x' }], max_tokens: 12000 }); console.log('ok'); } catch (e) { console.log(e.code ?? e.name); }
  `;
  const correr = (n) => new Promise((listo) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', hijo(n)], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('close', () => listo(out.trim()));
  });
  const salidas = await Promise.all([correr(0), correr(1)]);
  assert.ok(readTotalUsd(tracePath) <= 8, `total US$${readTotalUsd(tracePath)} (procesos: ${salidas})`);
  assert.equal(salidas.filter((s) => s === 'ok').length, 1, String(salidas));
});

test('J60-3c (juez JX3): HTTP 200 con cuerpo ilegible -> la llamada se hizo sin anotar: no se llama más, desde ninguna instancia', async (t) => {
  const tracePath = tempTracePath(t);
  let calls = 0;
  const transport = async () => {
    calls++;
    return { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected end of JSON input'); } };
  };
  const opts = { transport, env: { META_MODEL_API_KEY: FAKE_KEY }, tracePath };
  const a = new EmberClient(opts);
  const errores = [];
  for (let i = 0; i < 2; i++) errores.push(await intentar(() => a.chat({ messages: MESSAGES, max_tokens: 1000 })));
  errores.push(await intentar(() => new EmberClient(opts).chat({ messages: MESSAGES, max_tokens: 1000 })));
  assert.equal(calls, 1, `una respuesta perdida no habilita repetir gasto sin anotar (errores: ${errores})`);
  assert.equal(errores[0], 'TRAZA_NO_ESCRIBIBLE');
});

test('J60-3d: una llamada que no quedó anotada en un cliente bloquea también a otro cliente sobre la misma traza', async (t) => {
  const tracePath = tempTracePath(t);
  sembrar(tracePath, 0.001);
  const fake = fakeTransport();
  const transport = async (url, init) => {
    chmodSync(tracePath, 0o444);
    return fake.transport(url, init);
  };
  await intentar(() => new EmberClient({ transport, env: { META_MODEL_API_KEY: FAKE_KEY }, tracePath }).chat({ messages: MESSAGES, max_tokens: 1000 }));
  chmodSync(tracePath, 0o644);
  const otro = await intentar(() => new EmberClient({ transport: fake.transport, env: { META_MODEL_API_KEY: FAKE_KEY }, tracePath }).chat({ messages: MESSAGES, max_tokens: 1000 }));
  assert.equal(fake.calls.length, 1, `otro cliente volvió a llamar con un gasto sin anotar (error: ${otro})`);
});
