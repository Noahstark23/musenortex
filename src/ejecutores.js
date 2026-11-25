// Ejecutores de las herramientas del asistente contra un puerto de Nortex.
//
// Reglas:
// - Toda escritura pasa primero por el candado de tenant Demo.
// - Toda escritura se confirma RELEYENDO desde Nortex; si la relectura no
//   coincide, el ejecutor lanza VerificacionFallida en vez de decir «listo».
// - Las respuestas son deterministas, en español neutro y cortas: confirmar y
//   ejecutar no gastan una sola llamada al modelo.

import { RutaEscrituraNoDisponible, assertDemo } from './nortex-demo.js';

export class ArgumentosInvalidos extends Error {
  constructor(mensaje) {
    super(mensaje);
    this.name = 'ArgumentosInvalidos';
    this.code = 'ARGUMENTOS_INVALIDOS';
  }
}

/**
 * Lo que el dueño confirmó ya no es lo que Nortex tiene (precio o unidad
 * cambiaron entre la propuesta y el «sí»). Salta ANTES de escribir: no se
 * registró nada y hay que volver a proponer. `actual` es el producto releído.
 */
export class PropuestaVencida extends ArgumentosInvalidos {
  constructor(mensaje, actual) {
    super(mensaje);
    this.name = 'PropuestaVencida';
    this.code = 'PROPUESTA_VENCIDA';
    this.actual = actual;
  }
}

export class VerificacionFallida extends Error {
  constructor(mensaje) {
    super(mensaje);
    this.name = 'VerificacionFallida';
    this.code = 'VERIFICACION_FALLIDA';
  }
}

/**
 * Un número que Nortex no dio (null, vacío) no es cero: no es igual a nada.
 * Solo vale un número finito o un decimal escrito como texto («18.00», como
 * manda Nortex los Decimal). Number() no sirve de filtro: Number(true) es 1,
 * Number([10]) es 10 y Number('0x0A') es 10.
 */
export function hayNumero(v) {
  if (typeof v === 'number') return Number.isFinite(v);
  return typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(v);
}

/** C$1,234.50. Un monto que falta NO se escribe como C$0.00: es un error. */
export function cordobas(monto) {
  if (!hayNumero(monto)) {
    throw new VerificacionFallida(`Falta un monto (llegó ${JSON.stringify(monto ?? null)}): no lo muestro como cero.`);
  }
  return `C$${Number(monto).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function texto(valor, campo) {
  if (typeof valor !== 'string' || valor.trim() === '') {
    throw new ArgumentosInvalidos(`Falta «${campo}».`);
  }
  return valor.trim();
}

function numero(valor, campo, { positivo = false } = {}) {
  if (typeof valor !== 'number' || !Number.isFinite(valor) || valor < 0 || (positivo && valor === 0)) {
    throw new ArgumentosInvalidos(`«${campo}» debe ser un número ${positivo ? 'mayor que cero' : 'válido'}.`);
  }
  return valor;
}

function iguales(a, b) {
  return hayNumero(a) && hayNumero(b) && Math.abs(Number(a) - Number(b)) < 0.005;
}

/** «libra» -> «libras» cuando la cantidad no es 1. Solo para el texto al dueño. */
export function plural(unidad, cantidad) {
  const u = String(unidad ?? '').trim();
  if (Number(cantidad) === 1 || u === '' || /s$/i.test(u)) return u;
  return /[aeiouáéíóú]$/i.test(u) ? `${u}s` : `${u}es`;
}

function mismoNombre(a, b) {
  const n = (s) => String(s ?? '').trim().toLowerCase();
  return n(a) === n(b);
}

/**
 * Unidad tal como la informa Nortex, normalizada; `null` si no la informó.
 * Una unidad que falta no se rellena con «unidad»: es un dato que falta.
 */
export function unidadNortex(u) {
  const t = String(u ?? '').trim().toLowerCase();
  return t === '' ? null : t;
}

/**
 * Compara lo que el dueño confirmó (precio, unidad) con el producto releído
 * de Nortex. Si algo cambió, lanza PropuestaVencida: no se escribe y hay que
 * volver a proponer.
 */
function compararConConfirmado(item, producto) {
  const cambios = [];
  if (item.precio !== undefined && !iguales(producto.precio, item.precio)) {
    cambios.push(`el precio pasó de ${cordobas(item.precio)} a ${cordobas(producto.precio)}`);
  }
  if (item.unidad !== undefined) {
    const confirmada = unidadNortex(item.unidad);
    const leida = unidadNortex(producto.unidad);
    if (confirmada !== null && leida === null) {
      throw new ArgumentosInvalidos(
        `Usted confirmó ${producto.nombre} por «${confirmada}», pero Nortex ya no informa la unidad. No puedo comprobar lo que confirmó. No registré la venta.`,
      );
    }
    if (confirmada !== leida) {
      cambios.push(`la unidad pasó de ${confirmada === null ? 'ninguna' : `«${confirmada}»`} a «${leida}»`);
    }
  }
  if (cambios.length > 0) {
    throw new PropuestaVencida(`${producto.nombre} cambió en Nortex desde que se lo propuse: ${cambios.join(' y ')}. No registré la venta.`, producto);
  }
}

// ── Validación (sin tocar Nortex): se corre al proponer y al ejecutar ──────

const VALIDAR = {
  ventas_de_hoy: () => ({}),
  agregar_producto: (a) => ({
    nombre: texto(a.nombre, 'nombre'),
    precio: numero(a.precio, 'precio', { positivo: true }),
    // Sin cantidad no se asume cero: el asistente la pregunta antes de llegar acá.
    stock_inicial: numero(a.stock_inicial, 'unidades'),
    ...(a.costo === undefined || a.costo === null ? {} : { costo: numero(a.costo, 'costo') }),
    ...(typeof a.unidad === 'string' && a.unidad.trim() ? { unidad: a.unidad.trim() } : {}),
  }),
  registrar_venta: (a) => {
    if (!Array.isArray(a.items) || a.items.length === 0) throw new ArgumentosInvalidos('Falta qué se vendió.');
    return {
      items: a.items.map((i) => ({
        producto: texto(i?.producto, 'producto'),
        cantidad: numero(i?.cantidad, 'cantidad', { positivo: true }),
        ...(typeof i?.productoId === 'string' && i.productoId ? { productoId: i.productoId } : {}),
        // Términos que el dueño vio y confirmó (la guía los muestra): si
        // Nortex ya no los tiene, no se escribe.
        ...(i?.precio === undefined || i?.precio === null ? {} : { precio: numero(i.precio, 'precio', { positivo: true }) }),
        // `unidad: null` = se confirmó un producto que Nortex mostraba sin unidad.
        ...(typeof i?.unidad === 'string' && i.unidad.trim() ? { unidad: i.unidad.trim() } : i?.unidad === null ? { unidad: null } : {}),
      })),
      forma_pago: a.forma_pago ?? 'efectivo',
    };
  },
  anotar_fiado: (a) => ({
    cliente: texto(a.cliente, 'cliente'),
    monto: numero(a.monto, 'monto', { positivo: true }),
    ...(a.concepto ? { concepto: String(a.concepto) } : {}),
  }),
};

export function soportada(nombre) {
  return Object.hasOwn(VALIDAR, nombre);
}

export function validar(nombre, args) {
  if (!soportada(nombre)) throw new ArgumentosInvalidos(`Todavía no sé hacer «${nombre}».`);
  return VALIDAR[nombre](args ?? {});
}

/** Pregunta de confirmación que se le muestra al dueño antes de escribir. */
export function describirAccion(nombre, args) {
  const a = validar(nombre, args);
  switch (nombre) {
    case 'agregar_producto':
      return `Voy a agregar ${a.nombre} a ${cordobas(a.precio)} con ${a.stock_inicial} ${a.unidad ? plural(a.unidad, a.stock_inicial) : 'unidades'}. ¿Confirma? (sí/no)`;
    case 'registrar_venta': {
      const detalle = a.items.map((i) => `${i.cantidad} ${i.producto}`).join(', ');
      return `Voy a registrar una venta de ${detalle}, pago en ${a.forma_pago}. ¿Confirma? (sí/no)`;
    }
    case 'anotar_fiado':
      return `Voy a anotar un fiado de ${cordobas(a.monto)} a ${a.cliente}. ¿Confirma? (sí/no)`;
    default:
      throw new ArgumentosInvalidos(`«${nombre}» no es una acción.`);
  }
}

// ── Ejecución ──────────────────────────────────────────────────────────────

const EJECUTAR = {
  async ventas_de_hoy(nortex) {
    const v = await nortex.ventasDeHoy();
    if (!hayNumero(v?.total) || !hayNumero(v?.cantidad)) {
      throw new VerificacionFallida(
        `Nortex no informó ${hayNumero(v?.total) ? 'cuántas ventas lleva' : 'el total'} de hoy. No le doy un número inventado; revíselo en Nortex.`,
      );
    }
    const datos = { total: v.total, cantidad: v.cantidad };
    return {
      datos,
      mensaje: `Hoy lleva ${cordobas(v.total)} en ${v.cantidad} ${v.cantidad === 1 ? 'venta' : 'ventas'}.`,
    };
  },

  async agregar_producto(nortex, a, env) {
    await assertDemo(nortex, env);
    // No duplicar: si ya existe con ese nombre exacto, no se crea otro.
    const previo = await nortex.buscarProducto(a.nombre);
    if (previo) {
      throw new ArgumentosInvalidos(
        `Ya existe ${previo.nombre} (ID ${previo.id}, ${cordobas(previo.precio)}, ${previo.stock} en existencia). No lo dupliqué.`,
      );
    }
    const creado = await nortex.crearProducto({
      nombre: a.nombre,
      precio: a.precio,
      stock_inicial: a.stock_inicial,
      costo: a.costo,
      unidad: a.unidad,
    });
    // Relectura: por ID si el puerto sabe; si no, por nombre exacto.
    const leido =
      creado?.id !== undefined && typeof nortex.leerProducto === 'function'
        ? await nortex.leerProducto(creado.id)
        : await nortex.buscarProducto(a.nombre);
    if (
      !leido ||
      (creado?.id !== undefined && leido.id !== creado.id) ||
      !mismoNombre(leido.nombre, a.nombre) ||
      !iguales(leido.precio, a.precio) ||
      !iguales(leido.stock, a.stock_inicial) ||
      // Todo lo que el dueño confirmó se relee: costo y unidad también.
      (a.costo !== undefined && !iguales(leido.costo, a.costo)) ||
      (a.unidad !== undefined && unidadNortex(leido.unidad) !== unidadNortex(a.unidad))
    ) {
      throw new VerificacionFallida(
        `Mandé a crear ${a.nombre}, pero al releerlo del Demo no coincide (leído: ${JSON.stringify(leido)}).`,
      );
    }
    const unidad = leido.unidad && leido.unidad !== 'unidad' ? plural(leido.unidad, leido.stock) : 'unidades';
    return {
      datos: { id: leido.id ?? creado?.id, nombre: leido.nombre, precio: leido.precio, stock: leido.stock, unidad: leido.unidad ?? null },
      mensaje: `Listo. ${leido.nombre} quedó a ${cordobas(leido.precio)} con ${leido.stock} ${unidad} (ID ${leido.id ?? creado?.id}).`,
    };
  },

  async registrar_venta(nortex, a, env) {
    await assertDemo(nortex, env);
    const items = [];
    const releidos = [];
    for (const item of a.items) {
      const producto = item.productoId && typeof nortex.leerProducto === 'function'
        ? await nortex.leerProducto(item.productoId)
        : await nortex.buscarProducto(item.producto);
      if (!producto) throw new ArgumentosInvalidos(`No encontré el producto «${item.producto}». No registré la venta.`);
      if (producto.ambiguo) {
        throw new ArgumentosInvalidos(`Hay ${producto.ambiguo.length} productos llamados «${item.producto}». Dígame cuál. No registré la venta.`);
      }
      // Sin existencia comprobable no se vende a ciegas: Number(undefined) es
      // NaN y NaN < cantidad es falso, así que hay que pararlo explícitamente.
      if (!hayNumero(producto.stock)) {
        throw new ArgumentosInvalidos(
          `Nortex no informó la existencia de ${producto.nombre}: no puedo comprobar que alcance. No registré la venta.`,
        );
      }
      if (Number(producto.stock) < item.cantidad) {
        throw new ArgumentosInvalidos(
          `Solo hay ${producto.stock} de ${producto.nombre}. No registré la venta.`,
        );
      }
      // Se cobra exactamente lo confirmado: si el precio o la unidad cambiaron
      // desde la propuesta, se para acá, antes de cualquier escritura.
      compararConConfirmado(item, producto);
      releidos.push(producto);
      items.push({
        productoId: producto.id,
        nombre: producto.nombre,
        cantidad: item.cantidad,
        precioUnitario: producto.precio,
        stockAntes: Number(producto.stock),
      });
    }
    // Lo confirmado se FIJA en Nortex antes de vender: la proforma congela el
    // precio y la unidad de cada línea, y la venta que la consume cobra esa
    // foto aunque el producto cambie después (Nortex, saleItemMeasurementService
    // líneas cotizadas). Si la foto no es lo confirmado, no se vende.
    if (typeof nortex.cotizarVenta !== 'function') {
      throw new RutaEscrituraNoDisponible('registrar_venta sin proforma que fije el precio y la unidad confirmados');
    }
    const cotizacion = await nortex.cotizarVenta(items.map((i) => ({ productoId: i.productoId, cantidad: i.cantidad })));
    for (const [k, i] of items.entries()) {
      const linea = cotizacion?.lineas?.find((l) => l.productoId === i.productoId);
      if (!linea?.lineaId || !iguales(linea.cantidad, i.cantidad)) {
        throw new ArgumentosInvalidos(`Nortex no fijó ${i.cantidad} de ${i.nombre} para la venta. No registré la venta.`);
      }
      const confirmado = a.items[k];
      const releido = releidos[k];
      // Unidad vacía se muestra «unidades» y Nortex la fija como 'unidad'.
      const unidadConfirmada = confirmado.unidad === undefined ? releido.unidad : confirmado.unidad;
      compararConConfirmado(
        { precio: confirmado.precio ?? releido.precio, unidad: unidadNortex(unidadConfirmada) ?? 'unidad' },
        { ...releido, precio: linea.precio, unidad: unidadNortex(linea.unidad) ?? 'unidad' },
      );
      i.lineaId = linea.lineaId;
      i.precioUnitario = linea.precio;
    }
    const esperado = items.reduce((s, i) => s + i.cantidad * i.precioUnitario, 0);
    let venta;
    try {
      venta = await nortex.registrarVenta({ items, formaPago: a.forma_pago });
    } catch (err) {
      // Un 4xx de Nortex a la venta es un rechazo: no se guardó nada. Si fue
      // porque el producto cambió justo antes de guardar, se vuelve a proponer
      // con el dato nuevo a la vista.
      if (err?.status >= 400 && err?.status < 500 && typeof nortex.leerProducto === 'function') {
        for (const [k, i] of items.entries()) {
          const ahora = await nortex.leerProducto(i.productoId);
          if (ahora) compararConConfirmado(a.items[k], ahora);
        }
      }
      throw err;
    }
    if (!venta?.numeroFactura) {
      throw new VerificacionFallida('Nortex no devolvió número de factura para la venta.');
    }
    if (!iguales(venta.total, esperado)) {
      throw new VerificacionFallida(
        `La factura ${venta.numeroFactura} salió por ${cordobas(venta.total)} y esperaba ${cordobas(esperado)}.`,
      );
    }
    // Relectura del inventario: cada producto vendido tiene que haber bajado.
    const existencias = [];
    if (typeof nortex.leerProducto === 'function') {
      for (const i of items) {
        const despues = await nortex.leerProducto(i.productoId);
        if (!despues || !iguales(despues.stock, i.stockAntes - i.cantidad)) {
          throw new VerificacionFallida(
            `La factura ${venta.numeroFactura} quedó, pero ${i.nombre} no bajó de ${i.stockAntes} a ${i.stockAntes - i.cantidad} (leído: ${despues?.stock}).`,
          );
        }
        existencias.push({ productoId: i.productoId, nombre: despues.nombre, stock: despues.stock });
      }
    }
    return {
      datos: { id: venta.id ?? null, numeroFactura: venta.numeroFactura, total: venta.total, items, existencias },
      mensaje: `Listo. Venta registrada: factura ${venta.numeroFactura} por ${cordobas(venta.total)}.`,
    };
  },

  async anotar_fiado(nortex, a, env) {
    await assertDemo(nortex, env);
    const creado = await nortex.anotarFiado({ cliente: a.cliente, monto: a.monto, concepto: a.concepto });
    const leido = creado?.id === undefined ? null : await nortex.leerFiado(creado.id);
    if (!leido || !mismoNombre(leido.cliente, a.cliente) || !iguales(leido.monto, a.monto)) {
      throw new VerificacionFallida(
        `Mandé a anotar el fiado de ${a.cliente}, pero al releerlo del Demo no coincide (leído: ${JSON.stringify(leido)}).`,
      );
    }
    return {
      datos: { id: leido.id ?? creado.id, cliente: leido.cliente, monto: leido.monto },
      mensaje: `Listo. Fiado de ${cordobas(leido.monto)} anotado a ${leido.cliente}.`,
    };
  },
};

/**
 * Ejecuta una herramienta contra el puerto de Nortex.
 * @returns {Promise<{datos: object, mensaje: string}>}
 */
export async function ejecutar(nombre, args, nortex, env = process.env) {
  const limpio = validar(nombre, args);
  return EJECUTAR[nombre](nortex, limpio, env);
}
