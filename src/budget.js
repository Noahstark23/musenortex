// Presupuesto y traza de uso de Muse Ember.
//
// El acumulado se deriva SIEMPRE del disco: la suma de `cost_usd` de la traza
// más las reservas abiertas del diario `<traza>.reservas.jsonl`. Así el tope
// sobrevive reinicios y respuestas perdidas.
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

/** Lo anotado en la traza, sin reservas, en unidades enteras. */
function unidadesAnotadas(tracePath) {
  return readTrace(tracePath).reduce((sum, e) => sum + usdToUnits(e.cost_usd), 0);
}

// ── Reservas durables (juez JZ1) ───────────────────────────────────────────
// Antes de cada llamada se anota en `<traza>.reservas.jsonl` una reserva con el
// id de la llamada y lo PEOR que puede costar. La reserva cuenta como gastada
// hasta que una línea posterior con el mismo id la cierre:
//   - `cobrada`: el gasto real ya está en la traza;
//   - `sin_respuesta`: se envió y el resultado no volvió; la traza lleva la
//     reserva entera como gasto (contabilidad pesimista);
//   - `liberada`: el proveedor la rechazó sin procesarla (HTTP 4xx).
// Una reserva que nadie cerró (corte de luz, proceso muerto) sigue contando.
// El diario es de solo agregar; un id que ya figura no se vuelve a enviar.

export const ESTADOS_DE_CIERRE = ['cobrada', 'sin_respuesta', 'liberada'];

export function rutaReservas(tracePath) {
  return `${tracePath}.reservas.jsonl`;
}

/** Lee el diario de reservas. Si no existe, []. Si está ilegible, bloquea (TraceCorrupt). */
export function readReservas(tracePath) {
  const ruta = rutaReservas(tracePath);
  if (!existsSync(ruta)) return [];
  const lineas = [];
  readFileSync(ruta, 'utf8').split('\n').forEach((line, i) => {
    if (line.trim() === '') return;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      throw new TraceCorrupt(ruta, i + 1, 'no es JSON válido');
    }
    const estadoOk = e?.estado === 'reservada' || ESTADOS_DE_CIERRE.includes(e?.estado);
    if (!e || typeof e.call_id !== 'string' || e.call_id === '' || !estadoOk) {
      throw new TraceCorrupt(ruta, i + 1, 'falta call_id o un estado conocido');
    }
    if (e.estado === 'reservada' && (!Number.isInteger(e.reserva_units) || e.reserva_units < 0)) {
      throw new TraceCorrupt(ruta, i + 1, 'falta un reserva_units entero ≥ 0');
    }
    lineas.push(e);
  });
  return lineas;
}

/** Estado actual de un id de llamada en el diario (`null` si nunca se reservó). */
export function estadoDeLlamada(tracePath, callId) {
  let estado = null;
  for (const e of readReservas(tracePath)) if (e.call_id === callId) estado = e.estado;
  return estado;
}

/** Reservas tomadas y todavía sin cerrar: cuentan como gastadas. */
export function reservasAbiertas(tracePath) {
  const abiertas = new Map();
  for (const e of readReservas(tracePath)) {
    if (e.estado === 'reservada') abiertas.set(e.call_id, e);
    else abiertas.delete(e.call_id);
  }
  return [...abiertas.values()];
}

function agregarAlDiario(tracePath, linea) {
  mkdirSync(dirname(tracePath), { recursive: true });
  appendFileSync(rutaReservas(tracePath), JSON.stringify(linea) + '\n', 'utf8');
  return linea;
}

/**
 * Anota la reserva de una llamada ANTES de enviarla. Lanza si el id ya figura
 * en el diario: un id se reserva (y se envía) una sola vez.
 */
export function reservar(tracePath, { callId, reservaUnits: units, tokensInMax, tokensOutMax, promptSummary, model, now = new Date() }) {
  if (estadoDeLlamada(tracePath, callId) !== null) throw new Error(`La llamada ${callId} ya tiene reserva`);
  return agregarAlDiario(tracePath, {
    ts: now.toISOString(),
    call_id: callId,
    estado: 'reservada',
    reserva_units: units,
    reserva_usd: unitsToUsd(units),
    tokens_in_max: tokensInMax,
    tokens_out_max: tokensOutMax,
    model,
    prompt_summary: promptSummary,
  });
}

/** Cierra la reserva de una llamada con uno de ESTADOS_DE_CIERRE. */
export function cerrarReserva(tracePath, callId, estado, { now = new Date(), ...extra } = {}) {
  if (!ESTADOS_DE_CIERRE.includes(estado)) throw new TypeError(`Estado de cierre desconocido: ${estado}`);
  return agregarAlDiario(tracePath, { ts: now.toISOString(), call_id: callId, estado, ...extra });
}

/**
 * Acumulado gastado, en unidades enteras: lo anotado en la traza MÁS las
 * reservas abiertas (llamadas en vuelo o cuyo final nadie anotó). `sinContar`
 * excluye la reserva de un id (el de la llamada que se está por anotar).
 */
export function readTotalUnits(tracePath, { sinContar } = {}) {
  const reservado = reservasAbiertas(tracePath).reduce((sum, r) => sum + (r.call_id === sinContar ? 0 : r.reserva_units), 0);
  return unidadesAnotadas(tracePath) + reservado;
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
  const diario = rutaReservas(tracePath);
  accessSync(existsSync(diario) ? diario : dir, constants.W_OK);
}

/**
 * Agrega UNA línea JSON a la traza y devuelve la entrada escrita.
 * `total_usd` es el acumulado en disco tras esta llamada (incluye las reservas
 * abiertas de OTRAS llamadas).
 */
export function appendUsage(tracePath, { promptSummary, model, tokensIn, tokensOut, now = new Date(), extra = {}, callId }) {
  const units = costUnits(tokensIn, tokensOut);
  // La reserva de ESTA llamada se reemplaza por su costo: no se cuenta dos veces.
  const totalUnits = readTotalUnits(tracePath, { sinContar: callId }) + units;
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
