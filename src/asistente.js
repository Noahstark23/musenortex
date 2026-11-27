// El asistente: texto del dueño -> Muse Ember (con herramientas) -> Nortex Demo.
//
// - Una sola llamada al modelo por comando, para entender qué pide el dueño.
//   La respuesta sale del texto determinista del ejecutor.
// - Las acciones NO se ejecutan al vuelo: quedan pendientes hasta el «sí» del
//   dueño. Confirmar, ejecutar y releer no llaman al modelo.
// - Si el medidor llega al corte, el asistente se detiene y lo dice.
// - Un rechazo de la API (facturación incluida) NO se rodea: sube como
//   EmberHttpError con el error exacto para reportarlo como BLOQUEO.

import {
  describirPropuesta,
  describirResultadoAlta,
  ejecutarAlta,
  itemDeAlta,
  leerFoto,
  preguntaDeAclaracion,
  prepararPropuesta,
} from './alta-productos.js';
import { BudgetExceeded } from './budget.js';
import { empiezaConSi, esSi } from './confirmacion.js';
import { ArgumentosInvalidos, cordobas, describirAccion, ejecutar, preparar, soportada, validar } from './ejecutores.js';
import { GuiaPrimeraVenta } from './guia.js';
import { getTool } from './tools.js';

export const HERRAMIENTAS_ACTIVAS = ['agregar_producto', 'registrar_venta', 'registrar_gasto', 'anotar_fiado', 'ventas_de_hoy'];
// Muse Ember razona antes de responder y ese razonamiento sale del mismo
// max_tokens: con 300 gastó 298 en razonar y cortó sin tool_calls (corrida 086,
// 2026-11-27; medido: ~570 de razonamiento + ~125 de respuesta). El techo entra
// entero en la reserva del tope: 4000 tokens de salida son US$0,002 por llamada.
export const MAX_TOKENS_RESPUESTA = 4000;

export const SYSTEM_PROMPT = [
  'Sos el asistente de un negocio que usa Nortex. El dueño te habla y vos hacés el trabajo con las herramientas.',
  'Respondé siempre en español neutro, corto y claro, como se le habla al dueño de una pulpería. Una o dos frases.',
  'Si el dueño pide algo que una herramienta resuelve, llamá a esa herramienta con los datos que dijo. No inventes datos.',
  'Los precios y montos son en córdobas (C$). Si en una venta no dice la forma de pago, usá efectivo.',
  'Un gasto es plata que salió del negocio (luz, hielo, transporte): necesita el concepto y el monto. Un fiado es una venta al crédito: necesita el cliente y qué producto se llevó y cuánto.',
  'Si falta un dato obligatorio, pedilo en una sola pregunta corta. Si pide algo que no podés hacer, decilo.',
].join('\n');

// Sin \b: en JavaScript «í» no cuenta como letra para \b y «sí» no cerraría.
// Qué es un «sí» que autoriza está en src/confirmacion.js (lo comparte la guía).
const NO = /^(no|cancel[aá]|cancelar|mejor no|dej[aá]lo)(?![\p{L}\p{N}])/iu;
const SALTAR = /^(saltar|s[aá]ltelo|s[aá]ltalo|omitir|ese no|no s[eé]|no lo s[eé])(?![\p{L}\p{N}])/iu;

/** «35», «a 35», «C$35», «35 córdobas», «son 12» -> número; si no, null. */
export function leerCifra(frase) {
  const t = String(frase ?? '').trim().toLowerCase();
  const m = t.match(/^(?:(?:a|en|son|lo vendo a|la vendo a|los vendo a|las vendo a|entran|vinieron)\s+)?(?:c\$\s*)?(\d+(?:[.,]\d+)?)(?:\s*(?:c[oó]rdobas|pesos|unidades|libras|cajas|c\$))?\s*\.?$/u);
  return m ? Number(m[1].replace(',', '.')) : null;
}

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
    // Productos a los que les falta un dato (precio o cantidad): se preguntan
    // uno por uno, sin modelo, y nada se pierde entre pregunta y respuesta.
    this.aclaracion = null;
    // Productos ya creados que esperan a que termine la aclaración para arrancar la guía.
    this.creadosSinGuia = [];
    // Guía de la primera venta: arranca sola apenas termina un alta.
    this.guia = null;
  }

  /** Corre una llamada medida a Ember; si llega al corte, se detiene y lo dice. */
  async _medido(llamar) {
    try {
      const r = await llamar();
      this.alGastar();
      return { r };
    } catch (err) {
      if (err instanceof BudgetExceeded) {
        this.detenido = true;
        return {
          corte: {
            texto: `Llegué al tope de gasto (US$${err.capUsd.toFixed(2)}). Me detengo acá y no hago más llamadas.`,
            detenido: true,
          },
        };
      }
      throw err;
    }
  }

  /**
   * Recibe la foto de una factura de compra o lista de precios y devuelve la
   * propuesta de alta. Nada se escribe hasta el «sí» del dueño.
   * @param {{base64: string, mime: string}} foto
   */
  async recibirFoto(foto) {
    this.pendiente = null;
    this.aclaracion = null;
    let renglones;
    try {
      const { r, corte } = await this._medido(() => leerFoto(this.ember, foto));
      if (corte) return corte;
      renglones = r;
    } catch (err) {
      if (err instanceof ArgumentosInvalidos) return { texto: err.message };
      throw err;
    }
    const propuesta = prepararPropuesta(renglones);
    let texto = describirPropuesta(propuesta);
    this.aclaracion = propuesta.incompletos.length ? { cola: propuesta.incompletos.map((p) => ({ ...p, faltan: [...p.faltan] })), hechos: [], saltados: [] } : null;
    if (propuesta.listos.length === 0) {
      // No hay nada que confirmar todavía: se pregunta ya lo que falta.
      if (this.aclaracion) texto = `${texto}\n\n${preguntaDeAclaracion(this.aclaracion.cola[0])}`;
      return { texto, propuesta, ...(this.aclaracion ? { aclaracion: true } : {}) };
    }
    this.pendiente = { nombre: 'alta_lote', args: { listos: propuesta.listos } };
    return { texto, propuesta, pendiente: { nombre: 'alta_lote', args: { listos: propuesta.listos } } };
  }

  /**
   * Responde una pregunta de aclaración (precio o cantidad de un producto).
   * Devuelve null si la frase no es una respuesta: la aclaración sigue en pie.
   */
  async _responderAclaracion(frase) {
    const a = this.aclaracion;
    const item = a.cola[0];
    let nota = '';
    if (SALTAR.test(frase) || NO.test(frase)) {
      a.saltados.push(a.cola.shift());
      nota = `No agregué ${item.nombre}.`;
    } else {
      const n = leerCifra(frase);
      if (n === null) {
        // «sí» no es una cifra: se repite la pregunta en vez de mandarlo al modelo.
        if (empiezaConSi(frase)) return { texto: `Necesito el número. ${preguntaDeAclaracion(item)}`, aclaracion: true };
        return null;
      }
      const campo = item.faltan[0];
      if (campo === 'precio' && !(n > 0)) return { texto: `El precio tiene que ser mayor que cero. ${preguntaDeAclaracion(item)}` };
      if (campo === 'precio') item.precio = n;
      else item.stock_inicial = n;
      item.faltan.shift();
      if (item.faltan.length === 0) {
        const { faltan: _f, ...listo } = item;
        a.hechos.push(listo);
        a.cola.shift();
      }
    }
    if (a.cola.length > 0) return { texto: [nota, preguntaDeAclaracion(a.cola[0])].filter(Boolean).join('\n'), aclaracion: true };

    // Terminó la aclaración: lo completo se propone para un «sí»; nada se escribe sin él.
    this.aclaracion = null;
    if (a.hechos.length === 0) {
      const g = await this._guiarTrasAlta([]);
      return { texto: [nota || 'No agregué ninguno de esos.', ...(g ? ['', g.texto] : [])].join('\n'), ...(g ? { guia: g.guia } : {}) };
    }
    this.pendiente = { nombre: 'alta_lote', args: { listos: a.hechos } };
    const texto = [nota, describirPropuesta({ listos: a.hechos }, { encabezado: 'Con eso queda así:' })].filter(Boolean).join('\n');
    return { texto, pendiente: { nombre: 'alta_lote', args: { listos: a.hechos } } };
  }

  /** Arranca la guía (o la retoma con los productos nuevos) después de un alta. */
  async _guiarTrasAlta(nuevos) {
    // Mientras quede algo por aclarar, la guía espera: primero termina el alta.
    if (this.aclaracion) {
      this.creadosSinGuia.push(...nuevos);
      return null;
    }
    const creados = [...this.creadosSinGuia, ...nuevos];
    this.creadosSinGuia = [];
    if (creados.length === 0) return null;
    if (!this.guia) {
      this.guia = new GuiaPrimeraVenta({ nortex: this.nortex, productos: creados, env: this.env });
      return this.guia.iniciar();
    }
    this.guia.agregarProductos(creados);
    if (this.guia.terminada || this.guia.paso === 'pausa') return null;
    return this.guia.retomar();
  }

  /** Recibe una frase del dueño y devuelve `{ texto, ... }`. */
  async decir(entrada) {
    const frase = String(entrada ?? '').trim();
    if (frase === '') return { texto: 'No le escuché. ¿Me lo repite?' };

    if (this.pendiente) {
      // Solo un «sí» limpio ejecuta lo pendiente; «sí, pero …» es una
      // corrección y cae abajo: se descarta lo pendiente y se vuelve a proponer.
      if (esSi(frase)) return this._confirmar();
      if (NO.test(frase)) {
        this.pendiente = null;
        const g = await this._guiarTrasAlta([]);
        return { texto: ['Cancelado. No hice ningún cambio.', ...(g ? ['', g.texto] : [])].join('\n'), ...(g ? { guia: g.guia } : {}) };
      }
      // Cualquier otra cosa descarta la acción pendiente: nada se escribe sin un «sí» claro.
      // Si el dueño se adelantó a contestar lo que falta, lo listo de la foto no
      // se pierde: se vuelve a proponer junto con lo aclarado.
      if (this.pendiente.nombre === 'alta_lote' && this.aclaracion) this.aclaracion.hechos.unshift(...this.pendiente.args.listos);
      this.pendiente = null;
    }

    // Una cifra mientras falta un precio o una cantidad es la respuesta: no va al modelo.
    if (this.aclaracion) {
      const a = await this._responderAclaracion(frase);
      if (a) return a;
    }

    // La guía de la primera venta contesta sus propios pasos sin llamar al modelo.
    if (this.guia) {
      const g = await this.guia.responder(frase);
      if (g) return g;
    }

    const { r: llamada0, corte } = await this._medido(() =>
      this.ember.chat({
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: frase },
        ],
        tools: HERRAMIENTAS_ACTIVAS.map((n) => getTool(n).definition),
        max_tokens: MAX_TOKENS_RESPUESTA,
        temperature: 0,
      }),
    );
    if (corte) return corte;
    const respuesta = llamada0.response;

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
      if (nombre === 'agregar_producto') return await this._proponerAltaDictada(args);
      if (herramienta.requiresConfirmation) {
        // Lo que se propone ya trae lo leído de Nortex (efectivo en caja;
        // cliente, precios y deuda del fiado): eso es lo que el «sí» confirma.
        const limpio = await preparar(nombre, args, this.nortex);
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

  /** Alta dictada: si falta precio o cantidad, se pregunta; si está todo, se propone para un «sí». */
  async _proponerAltaDictada(args) {
    if (typeof args?.nombre !== 'string' || !args.nombre.trim()) throw new ArgumentosInvalidos('¿Cómo se llama el producto?');
    const item = itemDeAlta({ nombre: args.nombre, precio: args.precio, cantidad: args.stock_inicial, costo: args.costo, unidad: args.unidad });
    let aviso = '';
    if (typeof this.nortex.buscarParecidos === 'function') {
      // Antes del «sí», avisar si ya hay algo parecido: el dueño decide, el asistente no adivina.
      const parecidos = await this.nortex.buscarParecidos(item.nombre);
      if (parecidos.length > 0) {
        const lista = parecidos.map((p) => `${p.nombre} (${cordobas(p.precio)}, hay ${p.stock})`).join('; ');
        aviso = `Ojo: ya tiene ${lista}. Si es otro producto, siga.\n`;
      }
    }
    if (item.faltan) {
      this.aclaracion = { cola: [item], hechos: [], saltados: [] };
      return { texto: `${aviso}Para agregar ${item.nombre} me falta un dato. ${preguntaDeAclaracion(item)}`, aclaracion: true };
    }
    const limpio = validar('agregar_producto', item);
    this.pendiente = { nombre: 'agregar_producto', args: limpio };
    return { texto: `${aviso}${describirAccion('agregar_producto', limpio)}`, pendiente: { nombre: 'agregar_producto', args: limpio } };
  }

  async _confirmar() {
    const { nombre, args } = this.pendiente;
    this.pendiente = null;
    try {
      if (nombre === 'alta_lote') {
        const resultado = await ejecutarAlta(this.nortex, args.listos, this.env);
        const g = await this._guiarTrasAlta(resultado.creados);
        const sigue = this.aclaracion ? preguntaDeAclaracion(this.aclaracion.cola[0]) : null;
        const texto = [describirResultadoAlta(resultado), ...(sigue ? ['', sigue] : []), ...(g ? ['', g.texto] : [])].join('\n');
        return { texto, herramienta: 'alta_lote', datos: resultado, ...(g ? { guia: g.guia } : {}) };
      }
      const { datos, mensaje } = await ejecutar(nombre, args, this.nortex, this.env);
      if (nombre === 'agregar_producto') {
        const g = await this._guiarTrasAlta([datos]);
        if (g) return { texto: `${mensaje}\n\n${g.texto}`, herramienta: nombre, datos, guia: g.guia };
      }
      return { texto: mensaje, herramienta: nombre, datos };
    } catch (err) {
      if (err instanceof ArgumentosInvalidos) return { texto: err.message };
      throw err;
    }
  }
}
