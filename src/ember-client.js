// Cliente medido de Muse Ember (chat completions, Meta Model API).
//
// - La llave sale SOLO de la variable de entorno META_MODEL_API_KEY.
// - Antes de cada llamada se verifica el tope contra la traza en disco y se
//   anota una reserva durable con el id de la llamada (lo peor que puede costar).
// - Cada llamada exitosa agrega una línea a la traza con su costo. Una llamada
//   enviada cuyo resultado no vuelve se anota como gastada por la reserva entera.
// - El transporte es inyectable: los tests usan uno falso.

import {
  appendUsage,
  asegurarTrazaEscribible,
  assertWithinBudget,
  cerrarReserva,
  estadoDeLlamada,
  readTotalUsd,
  reservar,
  reservaUnits,
  resolveBudgetCapUsd,
  resolveTracePath,
  tomarCandado,
} from './budget.js';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

export { BudgetExceeded, TraceCorrupt, TrazaOcupada } from './budget.js';

// Una cola por traza (ruta absoluta) para TODO el proceso: dos clientes sobre
// la misma traza miden y gastan de a uno, y el segundo ve el cobro del primero.
// Entre procesos ordena el candado de la traza (budget.js, tomarCandado).
const COLAS = new Map();

export const DEFAULT_BASE_URL = 'https://api.meta.ai/v1';
// ID que lista GET /v1/models (verificado en vivo el 2026-11-27; «muse-ember» a secas da 404).
export const DEFAULT_MODEL = 'muse-ember-1.0';
export const API_KEY_ENV = 'META_MODEL_API_KEY';
const PROMPT_SUMMARY_MAX = 120;

export class MissingApiKey extends Error {
  constructor() {
    super(`Falta la variable de entorno ${API_KEY_ENV}. La llamada a Ember NO se intentó.`);
    this.name = 'MissingApiKey';
    this.code = 'MISSING_API_KEY';
  }
}

/** Sin max_tokens la salida no tiene techo y el tope no se puede garantizar. */
export class MaxTokensRequerido extends Error {
  constructor(valor) {
    super(`La llamada a Ember necesita max_tokens (entero > 0; llegó ${JSON.stringify(valor ?? null)}): sin techo de salida no se garantiza el tope. La llamada NO se hizo.`);
    this.name = 'MaxTokensRequerido';
    this.code = 'MAX_TOKENS_REQUERIDO';
  }
}

/** La traza no acepta escrituras: sin anotar el gasto no se llama. */
export class TrazaNoEscribible extends Error {
  constructor(tracePath, causa, { llamadaHecha = false, anterior = false } = {}) {
    const motivo = `${causa?.code ?? causa?.name ?? 'error'}: ${causa?.message ?? causa}`;
    super(
      anterior
        ? `Una llamada anterior a Ember se hizo y NO quedó anotada en ${tracePath} (${motivo}). No hago más llamadas: el corte de gasto ya no sabe cuánto se gastó. Anote ese gasto y reinicie.`
        : llamadaHecha
          ? `La llamada a Ember se hizo pero NO quedó anotada en ${tracePath} (${motivo}). No hago más llamadas: anote ese gasto y reinicie.`
          : `No puedo escribir la traza de gasto en ${tracePath} (${motivo}). La llamada a Ember NO se hizo.`,
    );
    this.name = 'TrazaNoEscribible';
    this.code = 'TRAZA_NO_ESCRIBIBLE';
    this.llamadaHecha = llamadaHecha;
    this.cause = causa;
  }
}

/**
 * El id de llamada ya se usó: esa llamada ya se reservó (y, salvo rechazo
 * previo, se envió). No se reenvía: el mismo id no se cobra dos veces.
 */
export class LlamadaRepetida extends Error {
  constructor(callId, estado) {
    const que = {
      cobrada: 'ya se hizo y su gasto está anotado',
      sin_respuesta: 'ya se envió, su resultado no volvió y quedó anotada como gastada',
      reservada: 'ya tiene una reserva abierta (está en vuelo o su final no se anotó) que cuenta como gastada',
      liberada: 'ya se intentó y el proveedor la rechazó',
    }[estado] ?? `ya figura como ${estado}`;
    super(`La llamada ${callId} ${que}. NO se reenvía ni se cobra otra vez; un reintento es una llamada nueva, con otro id.`);
    this.name = 'LlamadaRepetida';
    this.code = 'LLAMADA_REPETIDA';
    this.callId = callId;
    this.estado = estado;
  }
}

/** Qué pasó con la reserva cuando la llamada falló después de enviarse. */
function marcarGasto(err, callId, reservaUsd, anotada) {
  try {
    err.callId = callId;
    err.contabilizada = true;
    err.reservaUsd = reservaUsd;
    err.anotadaEnTraza = anotada;
  } catch {
    // un error congelado no se puede marcar; el gasto igual quedó contado
  }
  return err;
}

export class EmberHttpError extends Error {
  constructor(status, bodySnippet) {
    super(`Ember respondió HTTP ${status}: ${bodySnippet}`);
    this.name = 'EmberHttpError';
    this.code = 'EMBER_HTTP_ERROR';
    this.status = status;
  }
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : (part?.text ?? ''))).join(' ');
  }
  return '';
}

/** Borra cualquier aparición de un secreto dentro de un texto. */
function redact(text, secret) {
  return secret ? text.split(secret).join('[REDACTADO]') : text;
}

/**
 * Resumen corto del prompt para la traza: el último mensaje del usuario
 * (o el último mensaje, si no hay de usuario), en una línea, máx. 120 caracteres.
 */
export function summarizePrompt(messages, secret) {
  const list = Array.isArray(messages) ? messages : [];
  const last = [...list].reverse().find((m) => m?.role === 'user') ?? list[list.length - 1];
  const flat = redact(textOf(last?.content), secret).replace(/\s+/g, ' ').trim();
  return flat.length > PROMPT_SUMMARY_MAX ? flat.slice(0, PROMPT_SUMMARY_MAX - 1) + '…' : flat;
}

export class EmberClient {
  /**
   * @param {object} [opts]
   * @param {Function} [opts.transport]  Función compatible con fetch(url, init). Default: fetch real.
   * @param {object}   [opts.env]        Entorno de donde leer la configuración. Default: process.env.
   * @param {string}   [opts.baseUrl]    Sobrescribe META_MODEL_API_BASE.
   * @param {string}   [opts.model]      Sobrescribe EMBER_MODEL.
   * @param {string}   [opts.tracePath]  Sobrescribe EMBER_TRACE_PATH.
   * @param {number}   [opts.budgetCapUsd] Sobrescribe EMBER_BUDGET_CAP_USD.
   * @param {Function} [opts.now]        Reloj inyectable (devuelve Date).
   */
  constructor(opts = {}) {
    this.env = opts.env ?? process.env;
    this.transport = opts.transport ?? ((url, init) => globalThis.fetch(url, init));
    this.baseUrl = (opts.baseUrl ?? (this.env.META_MODEL_API_BASE || DEFAULT_BASE_URL)).replace(/\/+$/, '');
    this.model = opts.model ?? (this.env.EMBER_MODEL || DEFAULT_MODEL);
    this.tracePath = resolveTracePath(opts.tracePath, this.env);
    this.budgetCapUsd = resolveBudgetCapUsd(opts.budgetCapUsd, this.env);
    this.now = opts.now ?? (() => new Date());
    // Error de la llamada que se hizo y no quedó anotada (bloquea las siguientes).
    this._sinAnotar = null;
  }

  /** Acumulado gastado según la traza en disco (USD). */
  totalUsd() {
    return readTotalUsd(this.tracePath);
  }

  /** Margen restante hasta el tope (USD, nunca negativo). */
  remainingUsd() {
    return Math.max(0, this.budgetCapUsd - this.totalUsd());
  }

  /**
   * Chat completion medida. Las llamadas sobre una misma traza (de esta o de
   * otra instancia) se ejecutan en serie, para que la verificación del tope
   * vea siempre el cobro anterior.
   *
   * @param {object} req
   * @param {Array}  req.messages
   * @param {Array}  [req.tools]
   * @param {number} req.max_tokens  Obligatorio: techo de salida; entra en la reserva del tope.
   * @param {string} [req.call_id]   Id de la llamada (default: uno nuevo). No viaja al proveedor.
   *   Un id ya usado sobre esta traza lanza LlamadaRepetida sin llamar ni cobrar.
   * @param {object} [req.extra]  Otros campos del cuerpo (temperature, tool_choice…).
   * @returns {Promise<{response: object, usage: object}>} respuesta cruda + línea de traza escrita.
   */
  chat(req) {
    const clave = resolve(this.tracePath);
    const run = (COLAS.get(clave) ?? Promise.resolve()).then(() => this._chat(req));
    const cola = run.catch(() => {});
    COLAS.set(clave, cola);
    cola.then(() => {
      if (COLAS.get(clave) === cola) COLAS.delete(clave);
    });
    return run;
  }

  async _chat({ messages, tools, model, call_id: callIdPedido, ...extra } = {}) {
    if (!Array.isArray(messages) || messages.length === 0) {
      throw new TypeError('chat() necesita un arreglo `messages` no vacío');
    }
    if (callIdPedido !== undefined && (typeof callIdPedido !== 'string' || callIdPedido.trim() === '')) {
      throw new TypeError('call_id debe ser un texto no vacío');
    }
    const callId = callIdPedido ?? randomUUID();

    // 1) Sin llave no se intenta nada.
    const apiKey = this.env[API_KEY_ENV];
    if (!apiKey) throw new MissingApiKey();

    // 2) Sin traza donde anotar no se llama: una llamada sin anotar es gasto
    //    que el corte no ve. Y si una llamada anterior quedó sin anotar, esta
    //    instancia ya no llama más (el corte ya no sabe cuánto se gastó).
    if (this._sinAnotar) throw new TrazaNoEscribible(this.tracePath, this._sinAnotar, { anterior: true });
    try {
      asegurarTrazaEscribible(this.tracePath);
    } catch (err) {
      throw new TrazaNoEscribible(this.tracePath, err);
    }

    // 3) Candado de la traza: desde acá hasta anotar, nadie más (otra
    //    instancia, otro proceso) mide ni gasta contra esta traza. Se suelta
    //    al terminar, SALVO que una llamada hecha haya quedado sin anotar:
    //    entonces queda tomado y frena a todos hasta que se anote ese gasto.
    let soltar;
    try {
      soltar = tomarCandado(this.tracePath);
    } catch (err) {
      if (err.code === 'TRAZA_OCUPADA') throw err;
      throw new TrazaNoEscribible(this.tracePath, err);
    }
    let sinAnotar = false;
    const hechaSinAnotar = (err) => {
      this._sinAnotar = err;
      sinAnotar = true;
      return new TrazaNoEscribible(this.tracePath, err, { llamadaHecha: true });
    };
    try {
      // 4) Un id ya usado no se reenvía: el mismo id no se cobra dos veces.
      const estadoPrevio = estadoDeLlamada(this.tracePath, callId);
      if (estadoPrevio !== null) throw new LlamadaRepetida(callId, estadoPrevio);

      // 5) Corte duro: el acumulado sale del disco (traza + reservas abiertas).
      //    Primero lo ya gastado; después se le suma lo PEOR que puede costar
      //    esta llamada (que por eso necesita max_tokens) y, si no entra, no
      //    se llama.
      assertWithinBudget(this.tracePath, this.budgetCapUsd);
      const usedModel = model ?? this.model;
      const body = { model: usedModel, messages, ...extra };
      if (tools?.length) body.tools = tools;
      if (!Number.isInteger(body.max_tokens) || body.max_tokens <= 0) throw new MaxTokensRequerido(body.max_tokens);
      const cuerpo = JSON.stringify(body);
      const tokensInMax = Buffer.byteLength(cuerpo, 'utf8');
      const reserva = reservaUnits(body, body.max_tokens);
      assertWithinBudget(this.tracePath, this.budgetCapUsd, reserva);

      // 6) Reserva durable, ANTES de enviar (juez JZ1): desde acá esta llamada
      //    cuenta como gastada por lo peor que puede costar, para esta y para
      //    cualquier otra instancia, hasta que se anote cómo terminó.
      const promptSummary = summarizePrompt(messages, apiKey);
      try {
        reservar(this.tracePath, { callId, reservaUnits: reserva, tokensInMax, tokensOutMax: body.max_tokens, promptSummary, model: usedModel, now: this.now() });
      } catch (err) {
        throw new TrazaNoEscribible(this.tracePath, err);
      }
      const reservaUsd = reserva / 1e7;
      // Se envió y no se sabe cuánto costó: la reserva entera pasa a la traza
      // como gasto. Si ni eso se puede anotar, la reserva queda abierta en el
      // diario y sigue contando: nunca se libera en silencio.
      const anotarSinRespuesta = (motivo) => {
        try {
          appendUsage(this.tracePath, {
            promptSummary,
            model: usedModel,
            tokensIn: tokensInMax,
            tokensOut: body.max_tokens,
            now: this.now(),
            extra: { usage_estimated: true, sin_respuesta: true, call_id: callId, motivo: redact(String(motivo), apiKey).slice(0, 200) },
            callId,
          });
          cerrarReserva(this.tracePath, callId, 'sin_respuesta', { now: this.now() });
          return true;
        } catch {
          return false;
        }
      };

      // 7) Llamada.
      let res;
      try {
        res = await this.transport(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: cuerpo,
        });
      } catch (err) {
        // El transporte falló: no se puede saber si el proveedor llegó a
        // procesarla (y cobrarla). Se contabiliza como gastada.
        const motivo = `transporte: ${err?.name ?? 'error'}: ${err?.message ?? err}${err?.cause?.code ? ` (${err.cause.code})` : ''}`;
        throw marcarGasto(err, callId, reservaUsd, anotarSinRespuesta(motivo));
      }

      if (!res.ok) {
        let snippet = '';
        try {
          snippet = redact((await res.text()).slice(0, 300), apiKey);
        } catch {
          // sin cuerpo legible
        }
        const httpError = new EmberHttpError(res.status, snippet);
        if (res.status >= 400 && res.status < 500) {
          // Rechazo explícito del proveedor (llave, formato, límite): no la
          // procesó. La reserva se libera, y queda escrito que se liberó.
          try {
            cerrarReserva(this.tracePath, callId, 'liberada', { now: this.now(), http_status: res.status });
          } catch {
            // no se pudo anotar la liberación: la reserva sigue contando
          }
          httpError.callId = callId;
          throw httpError;
        }
        // 5xx u otro estado: pudo haberse procesado antes de fallar. Gastada.
        throw marcarGasto(httpError, callId, reservaUsd, anotarSinRespuesta(`HTTP ${res.status}`));
      }

      // Un 200 que no se puede leer es una llamada hecha cuyo uso no se conoce.
      let response;
      try {
        response = await res.json();
      } catch (err) {
        throw hechaSinAnotar(err);
      }

      // 8) Traza: una línea por llamada exitosa. Sin `usage` del proveedor no
      //    se sabe cuánto costó: se cobra la reserva entera (juez JZ2), nunca
      //    una estimación menor que devuelva saldo que pudo haberse gastado.
      const reported = response?.usage;
      const hasUsage = Number.isInteger(reported?.prompt_tokens) && reported.prompt_tokens >= 0
        && Number.isInteger(reported?.completion_tokens) && reported.completion_tokens >= 0;
      const tokensIn = hasUsage ? reported.prompt_tokens : tokensInMax;
      const tokensOut = hasUsage ? reported.completion_tokens : body.max_tokens;

      let usage;
      try {
        usage = appendUsage(this.tracePath, {
          callId,
          promptSummary,
          model: response?.model ?? usedModel,
          tokensIn,
          tokensOut,
          now: this.now(),
          // Si la API no informó `usage`, se cobra una estimación y se marca.
          extra: hasUsage ? {} : { usage_estimated: true },
        });
      } catch (err) {
        throw hechaSinAnotar(err);
      }
      try {
        cerrarReserva(this.tracePath, callId, 'cobrada', { now: this.now(), cost_usd: usage.cost_usd });
      } catch {
        // El gasto real ya está en la traza; sin cierre, la reserva además
        // sigue contando (de más, nunca de menos).
      }

      return { response, usage, callId };
    } finally {
      if (!sinAnotar) soltar();
    }
  }
}

export function createEmberClient(opts) {
  return new EmberClient(opts);
}
