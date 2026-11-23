import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';

import {
  BudgetExceeded,
  DEFAULT_BUDGET_CAP_USD,
  TraceCorrupt,
  appendUsage,
  assertWithinBudget,
  computeCostUsd,
  readTotalUsd,
  readTrace,
  resolveBudgetCapUsd,
} from '../src/budget.js';
import { tempTracePath } from './helpers.js';

// ── Matemática de costo ────────────────────────────────────────────────────

test('costo: 1.000.000 de tokens de entrada = US$0,10 exactos', () => {
  assert.equal(computeCostUsd(1_000_000, 0), 0.1);
});

test('costo: 1.000.000 de tokens de salida = US$0,50 exactos', () => {
  assert.equal(computeCostUsd(0, 1_000_000), 0.5);
});

test('costo: mezcla entrada/salida', () => {
  assert.equal(computeCostUsd(1_000_000, 1_000_000), 0.6);
  // 2.000 entrada + 500 salida = 0,0002 + 0,00025 = 0,00045
  assert.equal(computeCostUsd(2_000, 500), 0.00045);
  // 1 token de entrada = 1e-7; 1 token de salida = 5e-7
  assert.equal(computeCostUsd(1, 0), 1e-7);
  assert.equal(computeCostUsd(0, 1), 5e-7);
  assert.equal(computeCostUsd(0, 0), 0);
});

test('costo: gastar el tope entero equivale a 80 M de tokens de entrada', () => {
  assert.equal(computeCostUsd(80_000_000, 0), 8);
});

test('costo: rechaza conteos de tokens inválidos', () => {
  assert.throws(() => computeCostUsd(-1, 0), TypeError);
  assert.throws(() => computeCostUsd(1.5, 0), TypeError);
  assert.throws(() => computeCostUsd(0, Number.NaN), TypeError);
  assert.throws(() => computeCostUsd(undefined, 0), TypeError);
});

// ── Tope configurable ──────────────────────────────────────────────────────

test('tope: default US$8,00 y override por env EMBER_BUDGET_CAP_USD', () => {
  assert.equal(DEFAULT_BUDGET_CAP_USD, 8);
  assert.equal(resolveBudgetCapUsd(undefined, {}), 8);
  assert.equal(resolveBudgetCapUsd(undefined, { EMBER_BUDGET_CAP_USD: '0.5' }), 0.5);
  assert.equal(resolveBudgetCapUsd(2, { EMBER_BUDGET_CAP_USD: '0.5' }), 2);
});

test('tope: un valor inválido lanza error en vez de quedar sin tope', () => {
  assert.throws(() => resolveBudgetCapUsd(undefined, { EMBER_BUDGET_CAP_USD: 'ocho' }), TypeError);
  assert.throws(() => resolveBudgetCapUsd(-1, {}), TypeError);
});

// ── Escritor de la traza ───────────────────────────────────────────────────

test('traza: agrega líneas JSON válidas con todos los campos', (t) => {
  const tracePath = tempTracePath(t);
  assert.equal(existsSync(tracePath), false);

  const now = new Date('2026-11-23T15:00:00.000Z');
  const entry = appendUsage(tracePath, {
    promptSummary: 'agregá 12 gaseosas a 25 córdobas',
    model: 'muse-ember',
    tokensIn: 2_000,
    tokensOut: 500,
    now,
  });

  const lines = readFileSync(tracePath, 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 1);
  const parsed = JSON.parse(lines[0]);
  assert.deepEqual(parsed, entry);
  assert.deepEqual(parsed, {
    ts: '2026-11-23T15:00:00.000Z',
    prompt_summary: 'agregá 12 gaseosas a 25 córdobas',
    model: 'muse-ember',
    tokens_in: 2_000,
    tokens_out: 500,
    cost_usd: 0.00045,
    total_usd: 0.00045,
  });
});

test('traza: total_usd acumula llamada a llamada', (t) => {
  const tracePath = tempTracePath(t);
  const base = { promptSummary: 'x', model: 'muse-ember' };

  const a = appendUsage(tracePath, { ...base, tokensIn: 1_000_000, tokensOut: 0 }); // 0,10
  const b = appendUsage(tracePath, { ...base, tokensIn: 0, tokensOut: 1_000_000 }); // 0,50
  const c = appendUsage(tracePath, { ...base, tokensIn: 1_000_000, tokensOut: 1_000_000 }); // 0,60

  assert.equal(a.total_usd, 0.1);
  assert.equal(b.total_usd, 0.6);
  assert.equal(c.total_usd, 1.2);

  const entries = readTrace(tracePath);
  assert.equal(entries.length, 3);
  assert.deepEqual(
    entries.map((e) => e.total_usd),
    [0.1, 0.6, 1.2],
  );
});

test('traza: el total persiste — releer desde disco reproduce el acumulado', (t) => {
  const tracePath = tempTracePath(t);
  const base = { promptSummary: 'x', model: 'muse-ember' };
  let last;
  for (let i = 0; i < 10; i++) {
    last = appendUsage(tracePath, { ...base, tokensIn: 333, tokensOut: 77 });
  }
  // 10 × (333 × 1e-7 + 77 × 5e-7) = 10 × 0,0000718 = 0,000718
  assert.equal(readTotalUsd(tracePath), 0.000718);
  assert.equal(last.total_usd, 0.000718);
  // El total sale de sumar cost_usd de las líneas en disco, no de memoria.
  const sum = readTrace(tracePath).reduce((s, e) => s + Math.round(e.cost_usd * 1e7), 0) / 1e7;
  assert.equal(sum, 0.000718);
});

test('traza: sin archivo, el acumulado es 0', (t) => {
  assert.equal(readTotalUsd(tempTracePath(t)), 0);
});

test('traza: una línea corrupta bloquea (falla cerrado) en vez de subcontar', (t) => {
  const tracePath = tempTracePath(t);
  appendUsage(tracePath, { promptSummary: 'x', model: 'muse-ember', tokensIn: 10, tokensOut: 10 });
  appendFileSync(tracePath, '{esto no es json\n');
  assert.throws(() => readTotalUsd(tracePath), TraceCorrupt);
  assert.throws(() => assertWithinBudget(tracePath, 8), TraceCorrupt);
});

test('traza: una línea sin cost_usd numérico también bloquea', (t) => {
  const tracePath = tempTracePath(t);
  mkdirSync(dirname(tracePath), { recursive: true });
  appendFileSync(tracePath, JSON.stringify({ ts: 'x', cost_usd: 'gratis' }) + '\n');
  assert.throws(() => readTotalUsd(tracePath), TraceCorrupt);
});

// ── Verificación del tope ──────────────────────────────────────────────────

test('tope: assertWithinBudget deja pasar por debajo y corta en ≥ tope', (t) => {
  const tracePath = tempTracePath(t);
  assert.equal(assertWithinBudget(tracePath, 0.2), 0);

  appendUsage(tracePath, { promptSummary: 'x', model: 'm', tokensIn: 1_000_000, tokensOut: 0 }); // 0,10
  assert.equal(assertWithinBudget(tracePath, 0.2), 0.1);

  appendUsage(tracePath, { promptSummary: 'x', model: 'm', tokensIn: 1_000_000, tokensOut: 0 }); // 0,20 = tope
  assert.throws(
    () => assertWithinBudget(tracePath, 0.2),
    (err) => err instanceof BudgetExceeded && err.code === 'BUDGET_EXCEEDED' && err.totalUsd === 0.2 && err.capUsd === 0.2,
  );
});
