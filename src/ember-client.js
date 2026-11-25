// Cliente medido de Muse Ember (chat completions, Meta Model API).
//
// - La llave sale SOLO de la variable de entorno META_MODEL_API_KEY.
// - Antes de cada llamada se verifica el tope contra la traza en disco.
// - Cada llamada exitosa agrega una línea a la traza con su costo.
// - El transporte es inyectable: los tests usan uno falso.

import {
  appendUsage,
  asegurarTrazaEscribible,
  assertWithinBudget,
  readTotalUsd,
  reservaUnits,
  resolveBudgetCapUsd,
  resolveTracePath,
  tomarCandado,
} from './budget.js';
import { resolve } from 'node:path';

export { BudgetExceeded, TraceCorrupt, TrazaOcupada } from './budget.js';

// Una cola por traza (ruta absoluta) para TODO el proceso: dos clientes sobre
// la misma traza miden y gastan de a uno, y el segundo ve el cobro del primero.
// Entre procesos ordena el candado de la traza (budget.js, tomarCandado).
const COLAS = new Map();

export const DEFAULT_BASE_URL = 'https://api.meta.ai/v1';
export const DEFAULT_MODEL = 'muse-ember';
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

/** Estimación conservadora (≈3 caracteres por token) si la API no informa `usage`. */
function estimateTokens(text) {
  return Math.ceil(text.length / 3);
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

  async _chat({ messages, tools, model, ...extra } = {}) {
    if (!Array.isArray(messages) || messages.length === 0) {
      throw new TypeError('chat() necesita un arreglo `messages` no vacío');
    }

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
      // 4) Corte duro: el acumulado sale de la traza en disco. Primero lo ya
      //    gastado; después se le suma lo PEOR que puede costar esta llamada
      //    (que por eso necesita max_tokens) y, si no entra, no se llama.
      assertWithinBudget(this.tracePath, this.budgetCapUsd);
      const usedModel = model ?? this.model;
      const body = { model: usedModel, messages, ...extra };
      if (tools?.length) body.tools = tools;
      if (!Number.isInteger(body.max_tokens) || body.max_tokens <= 0) throw new MaxTokensRequerido(body.max_tokens);
      assertWithinBudget(this.tracePath, this.budgetCapUsd, reservaUnits(body, body.max_tokens));

      // 5) Llamada.
      const res = await this.transport(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        let snippet = '';
        try {
          snippet = redact((await res.text()).slice(0, 300), apiKey);
        } catch {
          // sin cuerpo legible
        }
        throw new EmberHttpError(res.status, snippet);
      }

      // Un 200 que no se puede leer es una llamada hecha cuyo uso no se conoce.
      let response;
      try {
        response = await res.json();
      } catch (err) {
        throw hechaSinAnotar(err);
      }

      // 6) Traza: una línea por llamada exitosa.
      const reported = response?.usage;
      const hasUsage = Number.isInteger(reported?.prompt_tokens) && Number.isInteger(reported?.completion_tokens);
      const tokensIn = hasUsage ? reported.prompt_tokens : estimateTokens(JSON.stringify(body));
      const tokensOut = hasUsage
        ? reported.completion_tokens
        : estimateTokens(JSON.stringify(response?.choices ?? response ?? ''));

      let usage;
      try {
        usage = appendUsage(this.tracePath, {
          promptSummary: summarizePrompt(messages, apiKey),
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

      return { response, usage };
    } finally {
      if (!sinAnotar) soltar();
    }
  }
}

export function createEmberClient(opts) {
  return new EmberClient(opts);
}
