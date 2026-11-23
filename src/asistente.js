// El asistente: texto del dueño -> Muse Ember (con herramientas) -> Nortex Demo.
//
// - Una sola llamada al modelo por comando, para entender qué pide el dueño.
//   La respuesta sale del texto determinista del ejecutor.
// - Las acciones NO se ejecutan al vuelo: quedan pendientes hasta el «sí» del
//   dueño. Confirmar, ejecutar y releer no llaman al modelo.
// - Si el medidor llega al corte, el asistente se detiene y lo dice.
// - Un rechazo de la API (facturación incluida) NO se rodea: sube como
//   EmberHttpError con el error exacto para reportarlo como BLOQUEO.

import { BudgetExceeded } from './budget.js';
import { ArgumentosInvalidos, describirAccion, ejecutar, soportada, validar } from './ejecutores.js';
import { getTool } from './tools.js';

export const HERRAMIENTAS_ACTIVAS = ['agregar_producto', 'registrar_venta', 'anotar_fiado', 'ventas_de_hoy'];
export const MAX_TOKENS_RESPUESTA = 300;

export const SYSTEM_PROMPT = [
  'Sos el asistente de un negocio que usa Nortex. El dueño te habla y vos hacés el trabajo con las herramientas.',
  'Respondé siempre en español neutro, corto y claro, como se le habla al dueño de una pulpería. Una o dos frases.',
  'Si el dueño pide algo que una herramienta resuelve, llamá a esa herramienta con los datos que dijo. No inventes datos.',
  'Los precios y montos son en córdobas (C$). Si en una venta no dice la forma de pago, usá efectivo.',
  'Si falta un dato obligatorio, pedilo en una sola pregunta corta. Si pide algo que no podés hacer, decilo.',
].join('\n');

// Sin \b: en JavaScript «í» no cuenta como letra para \b y «sí» no cerraría.
const SI = /^(s[ií]|dale|confirmo|confirmado|ok|okay|correcto|hacelo|hazlo|adelante)(?![\p{L}\p{N}])/iu;
const NO = /^(no|cancel[aá]|cancelar|mejor no|dej[aá]lo)(?![\p{L}\p{N}])/iu;

export class Asistente {
  /**
   * @param {object}   opts
   * @param {object}   opts.ember       Cliente medido (EmberClient).
   * @param {object}   opts.nortex      Puerto de Nortex (ver src/nortex-demo.js).
   * @param {object}   [opts.env]       Entorno para el candado de tenant Demo.
   * @param {Function} [opts.alGastar]  Se llama tras cada llamada medida (p. ej. regenerar el resumen de gasto).
   */
  constructor({ ember, nortex, env = process.env, alGastar = () => {} }) {
    this.ember = ember;
    this.nortex = nortex;
    this.env = env;
    this.alGastar = alGastar;
    this.pendiente = null;
    this.detenido = false;
  }

  /** Recibe una frase del dueño y devuelve `{ texto, ... }`. */
  async decir(entrada) {
    const frase = String(entrada ?? '').trim();
    if (frase === '') return { texto: 'No le escuché. ¿Me lo repite?' };

    if (this.pendiente) {
      if (SI.test(frase)) return this._confirmar();
      if (NO.test(frase)) {
        this.pendiente = null;
        return { texto: 'Cancelado. No hice ningún cambio.' };
      }
      // Cualquier otra cosa descarta la acción pendiente: nada se escribe sin un «sí» claro.
      this.pendiente = null;
    }

    let respuesta;
    try {
      ({ response: respuesta } = await this.ember.chat({
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: frase },
        ],
        tools: HERRAMIENTAS_ACTIVAS.map((n) => getTool(n).definition),
        max_tokens: MAX_TOKENS_RESPUESTA,
        temperature: 0,
      }));
      this.alGastar();
    } catch (err) {
      if (err instanceof BudgetExceeded) {
        this.detenido = true;
        return {
          texto: `Llegué al tope de gasto (US$${err.capUsd.toFixed(2)}). Me detengo acá y no hago más llamadas.`,
          detenido: true,
        };
      }
      throw err;
    }

    const mensaje = respuesta?.choices?.[0]?.message ?? {};
    const llamada = mensaje.tool_calls?.[0];
    if (!llamada) {
      return { texto: String(mensaje.content ?? '').trim() || 'No le entendí. ¿Me lo dice de otra forma?' };
    }

    const nombre = llamada.function?.name;
    let args;
    try {
      const crudo = llamada.function?.arguments;
      args = typeof crudo === 'string' ? JSON.parse(crudo || '{}') : (crudo ?? {});
    } catch {
      return { texto: 'No le entendí bien los datos. ¿Me lo repite?' };
    }

    const herramienta = getTool(nombre);
    if (!herramienta || !HERRAMIENTAS_ACTIVAS.includes(nombre) || !soportada(nombre)) {
      return { texto: 'Eso todavía no lo sé hacer.' };
    }

    try {
      if (herramienta.requiresConfirmation) {
        const limpio = validar(nombre, args);
        this.pendiente = { nombre, args: limpio };
        return { texto: describirAccion(nombre, limpio), pendiente: { nombre, args: limpio } };
      }
      const { datos, mensaje: texto } = await ejecutar(nombre, args, this.nortex, this.env);
      return { texto, herramienta: nombre, datos };
    } catch (err) {
      if (err instanceof ArgumentosInvalidos) return { texto: err.message };
      throw err;
    }
  }

  async _confirmar() {
    const { nombre, args } = this.pendiente;
    this.pendiente = null;
    try {
      const { datos, mensaje } = await ejecutar(nombre, args, this.nortex, this.env);
      return { texto: mensaje, herramienta: nombre, datos };
    } catch (err) {
      if (err instanceof ArgumentosInvalidos) return { texto: err.message };
      throw err;
    }
  }
}
