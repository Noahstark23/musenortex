// Presupuesto y traza de uso de Muse Ember.
//
// El acumulado se deriva SIEMPRE de la traza en disco (suma de `cost_usd`),
// así el tope sobrevive reinicios del proceso.
//
// Para que las sumas sean exactas se trabaja en enteros: la unidad interna es
// 1e-7 USD (una décima de micro-dólar), que es justo lo que cuesta un token de
// entrada. Un token de salida cuesta 5 unidades.

import { accessSync, appendFileSync, constants, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Tarifas oficiales de la guía del evento (USD por millón de tokens). */
export const PRICE_IN_PER_MTOK_USD = 0.1;
export const PRICE_OUT_PER_MTOK_USD = 0.5;

export const DEFAULT_BUDGET_CAP_USD = 8.0;
export const DEFAULT_TRACE_PATH = './trace/usage.jsonl';

const UNITS_PER_USD = 1e7; // 1 unidad = 1e-7 USD
const UNITS_PER_TOKEN_IN = 1;
const UNITS_PER_TOKEN_OUT = 5;

export class BudgetExceeded extends Error {
  constructor(totalUsd, capUsd) {
    super(
      `Presupuesto de Ember agotado: acumulado US$${totalUsd.toFixed(6)} ≥ tope US$${capUsd.toFixed(2)}. ` +
        'La llamada NO se hizo.',
    );
    this.name = 'BudgetExceeded';
    this.code = 'BUDGET_EXCEEDED';
    this.totalUsd = totalUsd;
    this.capUsd = capUsd;
  }
}

export class TraceCorrupt extends Error {
  constructor(tracePath, lineNumber, reason) {
    super(
      `Traza de uso ilegible en ${tracePath}, línea ${lineNumber}: ${reason}. ` +
        'Sin traza confiable no se puede garantizar el tope: se bloquean las llamadas hasta repararla.',
    );
    this.name = 'TraceCorrupt';
    this.code = 'TRACE_CORRUPT';
    this.tracePath = tracePath;
    this.lineNumber = lineNumber;
  }
}

/**
 * El candado de la traza está tomado: otra llamada sobre esta misma traza
 * está en curso (otro proceso), o una anterior se hizo y no quedó anotada.
 */
export class TrazaOcupada extends Error {
  constructor(rutaCandado) {
    super(
      `La traza de gasto está ocupada (${rutaCandado}): otra llamada a Ember sobre esta traza está en curso, ` +
        'o una anterior se hizo y NO quedó anotada. La llamada NO se hizo. Si no hay otra en curso, anote ese gasto en la traza y borre el candado.',
    );
    this.name = 'TrazaOcupada';
    this.code = 'TRAZA_OCUPADA';
    this.rutaCandado = rutaCandado;
  }
}

/**
 * Toma el candado de la traza (`<traza>.lock`, creado en exclusiva: vale entre
 * procesos). Mientras esté tomado nadie más mide ni gasta contra esta traza.
 * Devuelve la función que lo suelta; quien lo toma lo suelta SOLO cuando lo
 * gastado quedó anotado o se sabe que no hubo gasto.
 */
export function tomarCandado(tracePath) {
  const ruta = `${tracePath}.lock`;
  try {
    writeFileSync(ruta, `${process.pid} ${new Date().toISOString()}\n`, { flag: 'wx' });
  } catch (err) {
    if (err.code === 'EEXIST') throw new TrazaOcupada(ruta);
    throw err;
  }
  return () => rmSync(ruta, { force: true });
}

function assertTokenCount(name, value) {
  if (!Number.isInteger(value) || value < 0) {
    throw new TypeError(`${name} debe ser un entero ≥ 0 (recibido: ${value})`);
  }
}

/** Costo en unidades enteras de 1e-7 USD. */
export function costUnits(tokensIn, tokensOut) {
  assertTokenCount('tokens_in', tokensIn);
  assertTokenCount('tokens_out', tokensOut);
  return tokensIn * UNITS_PER_TOKEN_IN + tokensOut * UNITS_PER_TOKEN_OUT;
}

export function unitsToUsd(units) {
  return units / UNITS_PER_USD;
}

export function usdToUnits(usd) {
  return Math.round(usd * UNITS_PER_USD);
}

/** cost_usd = tokens_in/1e6 * 0.10 + tokens_out/1e6 * 0.50 */
export function computeCostUsd(tokensIn, tokensOut) {
  return unitsToUsd(costUnits(tokensIn, tokensOut));
}

/**
 * Lo más que puede costar una llamada, en unidades: la entrada acotada por los
 * bytes UTF-8 del cuerpo (supuesto: un token de entrada nunca ocupa menos de
 * un byte del cuerpo JSON) y la salida por `max_tokens`.
 */
export function reservaUnits(cuerpo, maxTokens) {
  return costUnits(Buffer.byteLength(JSON.stringify(cuerpo), 'utf8'), maxTokens);
}

/** Techo que ninguna configuración puede subir: pasarse de US$10 descalifica. */
export const MAX_BUDGET_CAP_USD = 8.0;

/**
 * Tope en USD: argumento explícito > env EMBER_BUDGET_CAP_USD > 8.00.
 * Se puede BAJAR, nunca subir por encima de US$8. Un valor inválido o mayor
 * lanza error (nunca se cae en «sin tope» ni en un tope más alto).
 */
export function resolveBudgetCapUsd(explicit, env = process.env) {
  const raw = explicit ?? env.EMBER_BUDGET_CAP_USD;
  if (raw === undefined || raw === null || raw === '') return DEFAULT_BUDGET_CAP_USD;
  const cap = Number(raw);
  if (!Number.isFinite(cap) || cap < 0) {
    throw new TypeError(`EMBER_BUDGET_CAP_USD inválido: ${raw}`);
  }
  if (cap > MAX_BUDGET_CAP_USD) {
    throw new TypeError(`EMBER_BUDGET_CAP_USD=${raw} supera el máximo de US$${MAX_BUDGET_CAP_USD.toFixed(2)}: no se puede subir.`);
  }
  return cap;
}

export function resolveTracePath(explicit, env = process.env) {
  return explicit ?? (env.EMBER_TRACE_PATH || DEFAULT_TRACE_PATH);
}

/** Lee todas las líneas de la traza. Si el archivo no existe, devuelve []. */
export function readTrace(tracePath) {
  if (!existsSync(tracePath)) return [];
  const entries = [];
  const lines = readFileSync(tracePath, 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (line.trim() === '') return;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      throw new TraceCorrupt(tracePath, i + 1, 'no es JSON válido');
    }
    if (!entry || typeof entry.cost_usd !== 'number' || !Number.isFinite(entry.cost_usd) || entry.cost_usd < 0) {
      throw new TraceCorrupt(tracePath, i + 1, 'falta un cost_usd numérico ≥ 0');
    }
    entries.push(entry);
  });
  return entries;
}

/** Acumulado gastado según la traza en disco, en unidades enteras. */
export function readTotalUnits(tracePath) {
  return readTrace(tracePath).reduce((sum, e) => sum + usdToUnits(e.cost_usd), 0);
}

/** Acumulado gastado según la traza en disco, en USD. */
export function readTotalUsd(tracePath) {
  return unitsToUsd(readTotalUnits(tracePath));
}

/**
 * Lanza BudgetExceeded si el acumulado en disco ya alcanzó el tope, o si
 * sumándole lo PEOR que puede costar la próxima llamada (`reserva`, en
 * unidades) lo pasaría. Devuelve el acumulado (USD) si todavía hay margen.
 */
export function assertWithinBudget(tracePath, capUsd, reserva = 0) {
  const totalUnits = readTotalUnits(tracePath);
  if (totalUnits >= usdToUnits(capUsd) || totalUnits + reserva > usdToUnits(capUsd)) {
    throw new BudgetExceeded(unitsToUsd(totalUnits), capUsd);
  }
  return unitsToUsd(totalUnits);
}

/**
 * Comprueba, sin agregar líneas, que la traza se puede escribir: crea su
 * carpeta si falta y verifica permiso de escritura sobre el archivo (o sobre
 * la carpeta, si el archivo todavía no existe). Lanza si no.
 */
export function asegurarTrazaEscribible(tracePath) {
  const dir = dirname(tracePath);
  mkdirSync(dir, { recursive: true });
  accessSync(existsSync(tracePath) ? tracePath : dir, constants.W_OK);
}

/**
 * Agrega UNA línea JSON a la traza y devuelve la entrada escrita.
 * `total_usd` es el acumulado en disco tras esta llamada.
 */
export function appendUsage(tracePath, { promptSummary, model, tokensIn, tokensOut, now = new Date(), extra = {} }) {
  const units = costUnits(tokensIn, tokensOut);
  const totalUnits = readTotalUnits(tracePath) + units;
  const entry = {
    ts: now.toISOString(),
    prompt_summary: promptSummary,
    model,
    tokens_in: tokensIn,
    tokens_out: tokensOut,
    cost_usd: unitsToUsd(units),
    total_usd: unitsToUsd(totalUnits),
    ...extra,
  };
  mkdirSync(dirname(tracePath), { recursive: true });
  appendFileSync(tracePath, JSON.stringify(entry) + '\n', 'utf8');
  return entry;
}
