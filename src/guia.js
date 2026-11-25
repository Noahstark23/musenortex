// «El asistente enseña»: apenas termina el alta, guía al dueño a registrar su
// PRIMERA VENTA paso a paso y al cerrar le muestra el resumen del día.
//
// - No llama al modelo: el dueño responde con un toque (un número, «sí», «no»).
// - No calcula nada: precio, existencia, total, número de factura y resumen
//   salen de Nortex (relectura y reporte del día).
// - La venta pasa por el ejecutor de registrar_venta: candado Demo, relectura
//   del inventario y verificación del total.
// - Abrir la caja también es una escritura: pide el «sí» del dueño y pasa por
//   el candado Demo antes del POST.
// - Una escritura en curso bloquea la guía ('abriendo' / 'registrando'): un
//   segundo «sí» que llega mientras tanto no escribe otra vez. Si la venta se
//   mandó y algo falló después (relectura, red), la guía queda en 'revisar' y
//   NUNCA la vuelve a registrar sola: puede que ya esté en Nortex.

import { ArgumentosInvalidos, PropuestaVencida, cordobas, ejecutar, hayNumero, plural, unidadNortex } from './ejecutores.js';
import { correccion, empiezaConSi, esSi } from './confirmacion.js';
import { TenantNoEsDemo, assertDemo } from './nortex-demo.js';

const PALABRAS = { uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10 };
const NO = /^(no|cancel[aá]|cancelar|mejor no)(?![\p{L}\p{N}])/iu;
const SALIR = /^(salir|despu[eé]s|luego|m[aá]s tarde|ahora no)(?![\p{L}\p{N}])/iu;

/** «3», «el 3», «tres», «2,5» -> número; si no, null. */
export function leerNumero(frase) {
  const t = String(frase ?? '').trim().toLowerCase().replace(/^(el|la|los|las|son|con|vend[ií])\s+/, '');
  const m = t.match(/^(\d+(?:[.,]\d+)?)(?![\p{L}\p{N}])/u);
  if (m) return Number(m[1].replace(',', '.'));
  const w = t.match(/^\p{L}+/u)?.[0];
  return w && Object.hasOwn(PALABRAS, w) ? PALABRAS[w] : null;
}

function unidadDe(p, cantidad) {
  return p.unidad && p.unidad !== 'unidad' ? plural(p.unidad, cantidad) : cantidad === 1 ? 'unidad' : 'unidades';
}

export class GuiaPrimeraVenta {
  /**
   * @param {object} opts
   * @param {object} opts.nortex      Puerto de Nortex (con leerProducto, turnoActual, abrirCaja, resumenDelDia).
   * @param {Array}  opts.productos   [{ id, nombre }] recién dados de alta.
   * @param {object} [opts.env]
   */
  constructor({ nortex, productos = [], env = process.env }) {
    this.nortex = nortex;
    this.env = env;
    this.ids = [];
    this.agregarProductos(productos);
    this.paso = 'inicio';
    this.opciones = [];
    this.elegido = null;
    this.cantidad = null;
    // Lo que se le mostró al dueño para su «sí» (lo arma _proponer).
    this.propuesta = null;
    this.efectivo = null;
    this.venta = null;
  }

  get terminada() {
    return this.paso === 'hecho';
  }

  agregarProductos(productos) {
    for (const p of productos) if (p?.id && !this.ids.includes(p.id)) this.ids.push(p.id);
  }

  async iniciar() {
    const encabezado = 'Ahora le enseño a vender: registremos juntos su primera venta, en 3 pasos.';
    const turno = await this.nortex.turnoActual();
    if (!turno) {
      this.paso = 'caja';
      return {
        texto: `${encabezado}\nPaso 1 de 3 — abrir la caja. ¿Con cuánto efectivo empieza hoy? (por ejemplo: 500)`,
        guia: this.paso,
      };
    }
    const siguiente = await this._pedirProducto();
    return { texto: `${encabezado}\nPaso 1 de 3 — la caja: ya está abierta, así que este paso ya está.\n${siguiente}`, guia: this.paso };
  }

  /** Vuelve a mostrar el paso en curso (p. ej. después de agregar otro producto). */
  async retomar() {
    if (this.paso === 'pausa') this.paso = this.pasoPrevio ?? 'inicio';
    if (this.paso === 'inicio') return this.iniciar();
    if (this.paso === 'producto' || this.paso === 'cantidad' || this.paso === 'confirmar') {
      return { texto: `Sigamos con su primera venta.\n${await this._pedirProducto()}`, guia: this.paso };
    }
    if (this.paso === 'caja' || this.paso === 'caja_confirmar') {
      this.paso = 'caja';
      return { texto: 'Sigamos con su primera venta. ¿Con cuánto efectivo abre la caja?', guia: this.paso };
    }
    return null;
  }

  /**
   * Responde una frase si es una respuesta de la guía; si no, devuelve null
   * para que el asistente la atienda normalmente.
   */
  async responder(frase) {
    const f = String(frase ?? '').trim();
    if (this.paso === 'hecho' || this.paso === 'inicio') return null;
    if (this.paso === 'abriendo' || this.paso === 'registrando') {
      return { texto: 'Un momento: estoy guardando en Nortex. No lo repito.', guia: this.paso };
    }
    if (this.paso === 'revisar') {
      if (!empiezaConSi(f)) return null;
      return {
        texto: 'No repito la venta: puede que ya haya quedado registrada. Revise las ventas de hoy en Nortex antes de volver a cobrarla.',
        guia: this.paso,
      };
    }
    if (SALIR.test(f) && this.paso !== 'pausa') {
      this.pasoPrevio = this.paso;
      this.paso = 'pausa';
      return { texto: 'Está bien, lo dejamos para después. Cuando quiera, diga «primera venta» y seguimos.', guia: this.paso };
    }
    if (this.paso === 'pausa') {
      return /primera venta/i.test(f) ? this.retomar() : null;
    }

    if (this.paso === 'caja') {
      const efectivo = leerNumero(f);
      if (efectivo === null || efectivo < 0) return null;
      this.efectivo = efectivo;
      this.paso = 'caja_confirmar';
      return { texto: `Voy a abrir la caja con ${cordobas(efectivo)}. ¿Confirma? (sí/no)`, guia: this.paso };
    }

    if (this.paso === 'caja_confirmar') {
      if (NO.test(f)) {
        this.efectivo = null;
        this.paso = 'caja';
        return { texto: 'No abrí la caja. ¿Con cuánto efectivo empieza hoy?', guia: this.paso };
      }
      // «sí, pero con 300»: corrección, se vuelve a proponer; abrir la caja
      // también es una escritura y solo la autoriza un «sí» limpio.
      const cambio = correccion(f);
      if (cambio !== null) {
        const efectivo = leerNumero(cambio);
        if (efectivo !== null && efectivo >= 0) {
          this.efectivo = efectivo;
          return { texto: `Entendido, no abrí la caja todavía. Voy a abrirla con ${cordobas(efectivo)}. ¿Confirma? (sí/no)`, guia: this.paso };
        }
        return {
          texto: `No abrí la caja: me dijo «sí» con un cambio («${cambio}») que no entendí. Dígame «sí» para abrirla con ${cordobas(this.efectivo)}, «no» para cancelar, o el monto correcto.`,
          guia: this.paso,
        };
      }
      if (!esSi(f)) return null;
      return this._abrirCaja();
    }

    if (this.paso === 'producto') {
      const n = leerNumero(f);
      if (n === null || !Number.isInteger(n)) return null;
      const p = this.opciones[n - 1];
      if (!p) return { texto: `Toque un número del 1 al ${this.opciones.length}.`, guia: this.paso };
      if (!(Number(p.stock) > 0)) return { texto: `${p.nombre} no tiene existencia. Elija otro número.`, guia: this.paso };
      this.elegido = p;
      this.paso = 'cantidad';
      return { texto: `¿Cuántas ${unidadDe(p, 2)} de ${p.nombre} vendió? (hay ${p.stock})`, guia: this.paso };
    }

    if (this.paso === 'cantidad') {
      const n = leerNumero(f);
      if (n === null) return null;
      if (!(n > 0)) return { texto: 'La cantidad tiene que ser mayor que cero.', guia: this.paso };
      this.cantidad = n;
      return { texto: this._proponer(), guia: this.paso };
    }

    if (this.paso === 'confirmar') {
      if (NO.test(f)) {
        this.elegido = null;
        this.cantidad = null;
        this.propuesta = null;
        return { texto: `Cancelado, no registré nada.\n${await this._pedirProducto()}`, guia: this.paso };
      }
      // «sí, pero solo una»: es una corrección. No se registra; se vuelve a
      // proponer con el cambio y se pide otro «sí».
      const cambio = correccion(f);
      if (cambio !== null) {
        const n = leerNumero(cambio);
        if (n !== null && n > 0) {
          this.cantidad = n;
          return { texto: `Entendido, no registré nada todavía.\n${this._proponer()}`, guia: this.paso };
        }
        return {
          texto: `No registré nada: me dijo «sí» con un cambio («${cambio}») que no entendí. Dígame «sí» para registrarla tal cual, «no» para cancelar, o la cantidad correcta.`,
          guia: this.paso,
        };
      }
      if (!esSi(f)) return null;
      return this._registrar();
    }
    return null;
  }

  /**
   * Arma la propuesta y fija lo que el dueño va a confirmar: producto, precio,
   * unidad y cantidad. El «sí» autoriza ESO y nada más (ver _registrar).
   */
  _proponer() {
    const p = this.elegido;
    const n = this.cantidad;
    this.propuesta = { productoId: p.id, nombre: p.nombre, precio: p.precio, unidad: unidadNortex(p.unidad), cantidad: n };
    this.paso = 'confirmar';
    return (
      `Paso 3 de 3 — confirmar. Voy a registrar: ${n} ${unidadDe(p, n)} de ${p.nombre} a ${cordobas(p.precio)} cada una, pago en efectivo. ` +
      'El total lo calcula Nortex al guardar. ¿Confirma? (sí/no)'
    );
  }

  async _pedirProducto() {
    // Precio y existencia vienen de Nortex en este momento, no de memoria.
    const leidos = [];
    for (const id of this.ids) {
      const p = await this.nortex.leerProducto(id);
      if (p) leidos.push(p);
    }
    this.opciones = leidos;
    this.paso = 'producto';
    if (leidos.length === 0) {
      return 'No encuentro productos suyos para vender. Agregue uno y seguimos.';
    }
    return [
      'Paso 2 de 3 — qué vendió. Toque el número del producto:',
      ...leidos.map((p, i) => `${i + 1}) ${p.nombre} — ${cordobas(p.precio)} (${hayNumero(p.stock) ? `hay ${p.stock}` : 'Nortex no informa la existencia'})`),
    ].join('\n');
  }

  async _abrirCaja() {
    // Síncrono antes del primer await: un segundo «sí» concurrente ve 'abriendo'.
    this.paso = 'abriendo';
    const efectivo = this.efectivo;
    try {
      await assertDemo(this.nortex, this.env);
      // Si ya hay una caja abierta (otra pestaña, otro intento), no se abre otra.
      if (!(await this.nortex.turnoActual())) await this.nortex.abrirCaja(efectivo);
      const turno = await this.nortex.turnoActual();
      if (!turno) {
        this.paso = 'caja';
        return { texto: 'Mandé a abrir la caja pero Nortex no la muestra abierta. No sigo hasta que esté abierta. ¿Con cuánto efectivo la abro?', guia: this.paso };
      }
    } catch (err) {
      // Nada quedó a medias que se pueda duplicar: el próximo intento vuelve a
      // mirar si la caja ya está abierta antes de abrir.
      this.paso = err instanceof TenantNoEsDemo ? 'caja_confirmar' : 'caja';
      throw err;
    }
    this.efectivo = null;
    return { texto: `Caja abierta con ${cordobas(efectivo)}. Paso 1 listo.\n${await this._pedirProducto()}`, guia: this.paso };
  }

  async _registrar() {
    // Síncrono antes del primer await: un segundo «sí» concurrente ve 'registrando'.
    this.paso = 'registrando';
    const p = this.elegido;
    // Se manda exactamente lo propuesto; el ejecutor lo compara con Nortex antes de escribir.
    const c = this.propuesta;
    let r;
    try {
      r = await ejecutar(
        'registrar_venta',
        { items: [{ producto: c.nombre, productoId: c.productoId, cantidad: c.cantidad, precio: c.precio, unidad: c.unidad }], forma_pago: 'efectivo' },
        this.nortex,
        this.env,
      );
    } catch (err) {
      // Cambió el precio o la unidad desde la propuesta: no se escribió nada.
      // Se vuelve a proponer con lo que Nortex tiene ahora y se pide otro «sí».
      if (err instanceof PropuestaVencida) {
        this.elegido = err.actual;
        return { texto: `${err.message}
${this._proponer()}`, guia: this.paso };
      }
      // ArgumentosInvalidos y el candado saltan ANTES de mandar la venta.
      if (err instanceof ArgumentosInvalidos) {
        this.paso = 'producto';
        return { texto: `${err.message}\n${await this._pedirProducto()}`, guia: this.paso };
      }
      if (err instanceof TenantNoEsDemo) {
        this.paso = 'confirmar';
        throw err;
      }
      // Cualquier otra falla pudo ocurrir con la venta ya guardada: no se repite.
      this.paso = 'revisar';
      this.elegido = null;
      this.cantidad = null;
      this.propuesta = null;
      return {
        texto: `${err.message}\nNo vuelvo a registrar esta venta por mi cuenta, así no se cobra dos veces. Revise las ventas de hoy en Nortex.`,
        guia: this.paso,
        error: { nombre: err.name, codigo: err.code ?? null, mensaje: err.message },
      };
    }
    this.venta = r.datos;
    this.paso = 'hecho';
    const queda = r.datos.existencias?.find((e) => e.productoId === p.id);
    const resumen = await this.nortex.resumenDelDia();
    return {
      texto: [
        `¡Primera venta hecha! Factura ${r.datos.numeroFactura} por ${cordobas(r.datos.total)}.` +
          (queda ? ` A ${queda.nombre} le quedan ${queda.stock}.` : ''),
        '',
        describirResumen(resumen),
        '',
        `De ahora en adelante, para vender solo dígame, por ejemplo: «vendí 2 de ${p.nombre}».`,
      ].join('\n'),
      guia: this.paso,
      venta: r.datos,
      resumen,
    };
  }
}

/** Resumen del día en lenguaje simple. Todos los números son los del reporte de Nortex. */
export function describirResumen(r) {
  // Un dato que Nortex no informó se dice que falta: nunca se pone un cero.
  if (!r) return 'No pude leer el resumen del día en Nortex. Revíselo ahí.';
  if (hayNumero(r.cantidad) && Number(r.cantidad) === 0) return 'Hoy todavía no hay ventas registradas.';
  const total = hayNumero(r.total) ? `lleva ${cordobas(r.total)} vendidos` : 'Nortex no informó el total vendido';
  const cuantas = hayNumero(r.cantidad)
    ? `en ${r.cantidad} ${Number(r.cantidad) === 1 ? 'venta' : 'ventas'}`
    : '(Nortex no informó cuántas ventas lleva)';
  const partes = [`Así va su día (${r.fecha}): ${total} ${cuantas}.`];
  if (hayNumero(r.ticketPromedio)) {
    partes.push(`Cada cliente le compró en promedio ${cordobas(r.ticketPromedio)}.`);
  } else {
    partes.push('Nortex no informó el promedio por cliente.');
  }
  if (r.formasPago?.length) {
    partes.push(`Cobró: ${r.formasPago.map((f) => `${f.forma} (${f.ventas})`).join(', ')}.`);
  }
  if (r.masVendidos?.length) {
    const item = (m) => {
      const cant = m.cantidad === null || m.cantidad === undefined ? null : `${m.cantidad}${m.unidad ? ` ${plural(m.unidad, m.cantidad)}` : ''}`;
      const plata = hayNumero(m.ventas) ? cordobas(m.ventas) : null;
      const detalle = [cant, plata].filter(Boolean).join(', ');
      return detalle ? `${m.nombre} (${detalle})` : m.nombre;
    };
    partes.push(`Lo que más vendió: ${r.masVendidos.map(item).join('; ')}.`);
  }
  return partes.join(' ');
}
