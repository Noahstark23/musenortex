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
 * La escritura se mandó y Nortex no contestó bien (5xx o se cayó la red): no
 * se sabe si quedó guardada. No se reintenta sola: repetirla podría duplicarla.
 */
export class EscrituraSinConfirmar extends VerificacionFallida {
  constructor(mensaje, causa) {
    super(mensaje);
    this.name = 'EscrituraSinConfirmar';
    this.code = 'ESCRITURA_SIN_CONFIRMAR';
    this.causa = causa;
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

/** Un monto de dinero dictado: mayor que cero y con centavos enteros (Nortex rechaza más de 2 decimales). */
function dinero(valor, campo) {
  const n = numero(valor, campo, { positivo: true });
  if (Math.abs(Math.round(n * 100) - n * 100) > 1e-6 || n > 99999999.99) {
    throw new ArgumentosInvalidos(`«${campo}» debe ser un monto en córdobas con hasta 2 decimales.`);
  }
  return n;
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
function compararConConfirmado(item, producto, noHice = 'No registré la venta.') {
  const cambios = [];
  if (item.precio !== undefined && !iguales(producto.precio, item.precio)) {
    cambios.push(`el precio pasó de ${cordobas(item.precio)} a ${cordobas(producto.precio)}`);
  }
  if (item.unidad !== undefined) {
    const confirmada = unidadNortex(item.unidad);
    const leida = unidadNortex(producto.unidad);
    if (confirmada !== null && leida === null) {
      throw new ArgumentosInvalidos(
        `Usted confirmó ${producto.nombre} por «${confirmada}», pero Nortex ya no informa la unidad. No puedo comprobar lo que confirmó. ${noHice}`,
      );
    }
    if (confirmada !== leida) {
      cambios.push(`la unidad pasó de ${confirmada === null ? 'ninguna' : `«${confirmada}»`} a «${leida}»`);
    }
  }
  if (cambios.length > 0) {
    throw new PropuestaVencida(`${producto.nombre} cambió en Nortex desde que se lo propuse: ${cambios.join(' y ')}. ${noHice}`, producto);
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
      items: a.items.map(itemVendido),
      forma_pago: a.forma_pago ?? 'efectivo',
    };
  },
  // Gasto del negocio: sale del efectivo de la caja (así lo registra Nortex).
  registrar_gasto: (a) => {
    const concepto = texto(a.concepto, 'concepto');
    if (concepto.length > 300) throw new ArgumentosInvalidos('El concepto del gasto es muy largo (máximo 300 letras).');
    return {
      concepto,
      monto: dinero(a.monto, 'monto'),
      // Efectivo que se le mostró al dueño al proponer (solo informativo).
      ...(hayNumero(a.efectivo) ? { efectivo: Number(a.efectivo) } : {}),
    };
  },
  // Fiado: una venta al crédito a un cliente que ya existe en Nortex.
  anotar_fiado: (a) => {
    if (!Array.isArray(a.items) || a.items.length === 0) {
      throw new ArgumentosInvalidos('Para anotar un fiado necesito saber qué producto se llevó y cuánto.');
    }
    return {
      cliente: texto(a.cliente, 'cliente'),
      items: a.items.map(itemVendido),
      // Lo que el dueño vio al confirmar: quién es el cliente y cuánto debía.
      ...(typeof a.clienteId === 'string' && a.clienteId ? { clienteId: a.clienteId } : {}),
      ...(a.deuda === undefined || a.deuda === null ? {} : { deuda: numero(a.deuda, 'deuda') }),
    };
  },
};

function itemVendido(i) {
  return ({
        producto: texto(i?.producto, 'producto'),
        cantidad: numero(i?.cantidad, 'cantidad', { positivo: true }),
        ...(typeof i?.productoId === 'string' && i.productoId ? { productoId: i.productoId } : {}),
        // Términos que el dueño vio y confirmó (la guía los muestra): si
        // Nortex ya no los tiene, no se escribe.
        ...(i?.precio === undefined || i?.precio === null ? {} : { precio: numero(i.precio, 'precio', { positivo: true }) }),
        // `unidad: null` = se confirmó un producto que Nortex mostraba sin unidad.
        ...(typeof i?.unidad === 'string' && i.unidad.trim() ? { unidad: i.unidad.trim() } : i?.unidad === null ? { unidad: null } : {}),
  });
}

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
    case 'registrar_gasto':
      return `Voy a registrar un gasto de ${cordobas(a.monto)} por «${a.concepto}», pagado con el efectivo de la caja${a.efectivo === undefined ? '' : ` (hay ${cordobas(a.efectivo)})`}. ¿Confirma? (sí/no)`;
    case 'anotar_fiado': {
      // El total solo se dice si cada línea trae el precio que se leyó de Nortex.
      const conPrecio = a.items.every((i) => i.precio !== undefined);
      const detalle = a.items.map((i) => `${i.cantidad} ${i.producto}${i.precio === undefined ? '' : ` a ${cordobas(i.precio)}`}`).join(', ');
      const total = a.items.reduce((t, i) => t + i.cantidad * (i.precio ?? 0), 0);
      const cuenta = conPrecio ? ` Son ${cordobas(total)} al crédito.` : '';
      const deuda = conPrecio && a.deuda !== undefined ? ` Hoy debe ${cordobas(a.deuda)} y quedará debiendo ${cordobas(a.deuda + total)}.` : '';
      return `Voy a anotar un fiado a ${a.cliente}: ${detalle}.${cuenta}${deuda} ¿Confirma? (sí/no)`;
    }
    default:
      throw new ArgumentosInvalidos(`«${nombre}» no es una acción.`);
  }
}

// ── Ejecución ──────────────────────────────────────────────────────────────

const EJECUTAR = {
  async ventas_de_hoy(nortex) {
    // Con la ruta real el resumen es el día entero (ventas, gastos, fiado y
    // caja), cuadrado contra los registros uno por uno.
    if (typeof nortex.diaCompleto === 'function') return resumenDelDia(await nortex.diaCompleto());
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
    const { venta, items, existencias } = await vender(nortex, a, { formaPago: a.forma_pago });
    return {
      datos: { id: venta.id ?? null, numeroFactura: venta.numeroFactura, total: venta.total, items, existencias },
      mensaje: `Listo. Venta registrada: factura ${venta.numeroFactura} por ${cordobas(venta.total)}.`,
    };
  },

  async registrar_gasto(nortex, a, env) {
    await assertDemo(nortex, env);
    exigirRuta(nortex, 'registrar_gasto', ['saldoCaja', 'registrarGasto', 'leerGasto']);
    // Respaldo: el gasto sale de la caja, así que tiene que haber con qué.
    const antes = await cajaParaGasto(nortex, a.monto);
    let creado;
    try {
      creado = await nortex.registrarGasto({ concepto: a.concepto, monto: a.monto });
    } catch (err) {
      // 4xx = Nortex lo rechazó y no guardó nada: sube tal cual. Cualquier otra
      // cosa (5xx, red caída) deja la duda: no se reintenta.
      if (err?.status >= 400 && err?.status < 500) throw err;
      throw new EscrituraSinConfirmar(
        `Mandé el gasto de ${cordobas(a.monto)} por «${a.concepto}», pero Nortex no contestó bien (${err?.message ?? 'sin detalle'}). No sé si quedó guardado: revise los movimientos de caja antes de repetirlo.`,
        err,
      );
    }
    const leido = creado?.id === undefined || creado?.id === null ? null : await nortex.leerGasto(creado.id);
    if (
      !leido ||
      leido.id !== creado.id ||
      leido.tipo !== 'OUT' ||
      leido.categoria !== 'GASTO_OPERATIVO' ||
      leido.moneda !== 'NIO' ||
      leido.anulado !== false ||
      !iguales(leido.monto, a.monto) ||
      String(leido.concepto ?? '').trim() !== a.concepto ||
      // Sin el Expense enlazado el gasto no entra al reporte de gastos de Nortex.
      !leido.gastoId
    ) {
      throw new VerificacionFallida(
        `Mandé a registrar el gasto de ${cordobas(a.monto)} por «${a.concepto}», pero al releerlo del Demo no coincide (leído: ${JSON.stringify(leido)}).`,
      );
    }
    const despues = await nortex.saldoCaja();
    if (!iguales(despues?.efectivo, antes.efectivo - a.monto)) {
      throw new VerificacionFallida(
        `El gasto quedó (ID ${leido.id}), pero la caja no bajó de ${cordobas(antes.efectivo)} a ${cordobas(antes.efectivo - a.monto)} (leído: ${despues?.efectivo}).`,
      );
    }
    return {
      datos: { id: leido.id, gastoId: leido.gastoId, concepto: leido.concepto, monto: leido.monto, turnoId: leido.turnoId, efectivoAntes: antes.efectivo, efectivoDespues: despues.efectivo },
      mensaje: `Listo. Gasto de ${cordobas(leido.monto)} por «${leido.concepto}» registrado (ID ${leido.id}). En caja quedan ${cordobas(despues.efectivo)}.`,
    };
  },

  async anotar_fiado(nortex, a, env) {
    await assertDemo(nortex, env);
    exigirRuta(nortex, 'anotar_fiado', ['buscarCliente', 'leerCliente', 'leerVenta', 'leerProducto', 'cotizarVenta']);
    const noHice = 'No anoté el fiado.';
    const cliente = await clienteParaFiado(nortex, a);
    // Lo que el dueño confirmó incluye cuánto debía el cliente: si cambió, se vuelve a proponer.
    if (a.deuda !== undefined && !iguales(cliente.deuda, a.deuda)) {
      throw new PropuestaVencida(
        `${cliente.nombre} debía ${cordobas(a.deuda)} cuando se lo propuse y ahora debe ${cordobas(cliente.deuda)}. ${noHice}`,
        cliente,
      );
    }
    const { venta, items, existencias, esperado } = await vender(nortex, a, {
      formaPago: 'credito',
      clienteId: cliente.id,
      noHice,
      antesDeEscribir: ({ esperado: total }) => creditoAlcanza(cliente, total, noHice),
      sinConfirmar: (err) => new EscrituraSinConfirmar(
        `Mandé el fiado de ${cliente.nombre}, pero Nortex no contestó bien (${err?.message ?? 'sin detalle'}). No sé si quedó guardado: revise la cuenta del cliente antes de repetirlo.`,
        err,
      ),
    });
    // Relectura 1: la venta guardada es al crédito, de este cliente, por lo confirmado y con todo el saldo pendiente.
    const leida = venta.id ? await nortex.leerVenta(venta.id) : null;
    const lineasOk = !!leida && leida.lineas.length === items.length && items.every((i) =>
      leida.lineas.some((l) => l.productoId === i.productoId && iguales(l.cantidad, i.cantidad) && iguales(l.precio, i.precioUnitario)));
    if (
      !leida ||
      leida.formaPago !== 'CREDIT' ||
      leida.clienteId !== cliente.id ||
      leida.estado !== 'CREDIT_PENDING' ||
      !iguales(leida.total, esperado) ||
      !iguales(leida.saldo, esperado) ||
      !lineasOk
    ) {
      throw new VerificacionFallida(
        `Mandé el fiado de ${cliente.nombre} (factura ${venta.numeroFactura}), pero al releerlo del Demo no coincide (leído: ${JSON.stringify(leida)}).`,
      );
    }
    // Relectura 2: la deuda del cliente subió exactamente por el fiado.
    const despues = await nortex.leerCliente(cliente.id, cliente.nombre);
    if (!despues || !iguales(despues.deuda, cliente.deuda + esperado)) {
      throw new VerificacionFallida(
        `El fiado quedó (factura ${venta.numeroFactura}), pero la deuda de ${cliente.nombre} no pasó de ${cordobas(cliente.deuda)} a ${cordobas(cliente.deuda + esperado)} (leído: ${despues?.deuda}).`,
      );
    }
    return {
      datos: {
        id: leida.id,
        numeroFactura: venta.numeroFactura,
        total: leida.total,
        saldo: leida.saldo,
        vence: leida.vence,
        cliente: { id: cliente.id, nombre: cliente.nombre },
        deudaAntes: cliente.deuda,
        deudaDespues: despues.deuda,
        items,
        existencias,
      },
      mensaje: `Listo. Fiado anotado a ${cliente.nombre}: factura ${venta.numeroFactura} por ${cordobas(leida.total)}. Ahora debe ${cordobas(despues.deuda)}.`,
    };
  },
};

// ── Resumen del día: los agregados de Nortex contra los registros del día ──

const centavos = (n) => Math.round(Number(n) * 100);
const cuantos = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

/**
 * Arma el resumen del día y lo CUADRA: cada agregado que informa Nortex tiene
 * que salir de sumar sus registros del día. Si algo no cuadra o falta un
 * número, no hay resumen: VerificacionFallida con los dos números a la vista.
 */
export function resumenDelDia(dia) {
  const v = dia?.ventas ?? {};
  if (!hayNumero(v.total) || !hayNumero(v.cantidad)) {
    throw new VerificacionFallida(
      `Nortex no informó ${hayNumero(v.total) ? 'cuántas ventas lleva' : 'el total'} de hoy. No le doy un número inventado; revíselo en Nortex.`,
    );
  }
  const g = dia.gastos ?? {};
  if (!hayNumero(g.total) || !hayNumero(g.cantidad)) {
    throw new VerificacionFallida('Nortex no informó los gastos de hoy. No le doy un resumen a medias; revíselo en Nortex.');
  }
  const descuadres = [];
  const comparar = (que, informado, sumado) => {
    if (informado !== sumado) descuadres.push(`${que}: Nortex informa ${informado} y los registros dan ${sumado}`);
  };

  // Ventas: el reporte contra las ventas una por una.
  const ventas = Array.isArray(v.registros) ? v.registros : [];
  if (ventas.some((r) => !hayNumero(r.total))) throw new VerificacionFallida('Hay ventas de hoy sin total en Nortex: no puedo cuadrar el resumen.');
  const sumaVentas = ventas.reduce((t, r) => t + centavos(r.total), 0);
  comparar('cantidad de ventas', Number(v.cantidad), ventas.length);
  comparar('ventas en centavos', centavos(v.total), sumaVentas);
  if (hayNumero(v.registrosInformados)) comparar('ventas listadas', Number(v.registrosInformados), ventas.length);

  // Fiado del día: las ventas al crédito de hoy contra la línea de crédito del reporte.
  const fiados = ventas.filter((r) => r.metodo === 'CREDIT');
  const sumaFiado = fiados.reduce((t, r) => t + centavos(r.total), 0);
  const lineaCredito = (Array.isArray(v.porForma) ? v.porForma : []).filter((m) => m.metodo === 'CREDIT');
  if (lineaCredito.some((m) => !hayNumero(m.total) || !hayNumero(m.ventas))) {
    throw new VerificacionFallida('Nortex no informó el total de las ventas al crédito de hoy: no puedo cuadrar el fiado.');
  }
  comparar('cantidad de fiados', lineaCredito.reduce((t, m) => t + Number(m.ventas), 0), fiados.length);
  comparar('fiado en centavos', lineaCredito.reduce((t, m) => t + centavos(m.total), 0), sumaFiado);
  // Lo que todavía se debe (toda la cartera) y cuánto de eso es de hoy.
  const pendientes = Array.isArray(dia.fiado?.pendientes) ? dia.fiado.pendientes : [];
  if (pendientes.some((d) => !hayNumero(d.saldo))) throw new VerificacionFallida('Hay deudas sin saldo en Nortex: no puedo decirle cuánto le deben.');
  const porCobrar = pendientes.reduce((t, d) => t + centavos(d.saldo), 0);
  const pendienteDeHoy = fiados.reduce((t, f) => t + centavos(pendientes.find((d) => d.ventaId === f.id)?.saldo ?? 0), 0);

  // Gastos: el reporte contra los movimientos de gasto. Una anulación de hoy
  // resta (Nortex asienta un gasto compensatorio en negativo y lo cuenta).
  const movs = Array.isArray(g.registros) ? g.registros : [];
  const deHoy = movs.filter((m) => m.dia === dia.fecha);
  const anuladosHoy = movs.filter((m) => m.anulado && m.diaAnulacion === dia.fecha);
  if ([...deHoy, ...anuladosHoy].some((m) => !hayNumero(m.monto))) throw new VerificacionFallida('Hay gastos de hoy sin monto en Nortex: no puedo cuadrar el resumen.');
  const sumaGastos = deHoy.reduce((t, m) => t + centavos(m.monto), 0) - anuladosHoy.reduce((t, m) => t + centavos(m.monto), 0);
  // El reporte agrupa por rubro: los gastos de caja (OPERATIONAL) se cuadran
  // contra sus movimientos; los demás rubros (nómina, compras) Nortex los da
  // solo como total y así se dicen, sin hacerlos pasar por verificados.
  const rubros = Array.isArray(g.porRubro) ? g.porRubro : [];
  if (rubros.some((r) => !hayNumero(r.total))) throw new VerificacionFallida('Nortex no informó el monto de un rubro de gastos de hoy. No le doy un resumen a medias.');
  const deCaja = rubros.filter((r) => r.rubro === 'OPERATIONAL').reduce((t, r) => t + centavos(r.total), 0);
  const otros = rubros.filter((r) => r.rubro !== 'OPERATIONAL' && centavos(r.total) !== 0);
  comparar('total de gastos en centavos', centavos(g.total), rubros.reduce((t, r) => t + centavos(r.total), 0));
  comparar('gastos de caja en centavos', deCaja, sumaGastos);
  // La cantidad viene sin abrir por rubro: solo se puede cuadrar si todo es de caja.
  if (rubros.every((r) => r.rubro === 'OPERATIONAL')) comparar('asientos de gasto', Number(g.cantidad), deHoy.length + anuladosHoy.length);

  if (descuadres.length > 0) {
    throw new VerificacionFallida(`El resumen de hoy no cuadra contra los registros de Nortex (${descuadres.join('; ')}). No le doy un número que no puedo respaldar; revíselo en Nortex.`);
  }

  const caja = dia.caja ?? {};
  if (caja.hayTurno && !hayNumero(caja.efectivo)) throw new VerificacionFallida('Nortex no informó el efectivo de la caja abierta. No le doy un resumen a medias.');
  const gastosVigentes = deHoy.filter((m) => !m.anulado).length;
  const datos = {
    fecha: dia.fecha,
    // Compatibles con el resumen de solo ventas.
    total: v.total,
    cantidad: v.cantidad,
    ventas: { total: Number(v.total), cantidad: Number(v.cantidad), registros: ventas },
    gastos: { total: Number(g.total), deCaja: deCaja / 100, cantidad: gastosVigentes, asientos: Number(g.cantidad), registros: deHoy, anuladosHoy, otrosRubros: otros.map((r) => ({ rubro: r.rubro, total: Number(r.total) })) },
    fiado: { total: sumaFiado / 100, cantidad: fiados.length, pendienteDeHoy: pendienteDeHoy / 100, registros: fiados, porCobrar: porCobrar / 100, deudasAbiertas: pendientes.length },
    caja: caja.hayTurno ? { abierta: true, efectivo: Number(caja.efectivo), turnoId: caja.turnoId ?? null } : { abierta: false },
    cuadra: true,
  };
  const lineas = [
    `Hoy lleva ${cordobas(v.total)} en ${v.cantidad} ${Number(v.cantidad) === 1 ? 'venta' : 'ventas'}.`,
    Number(g.cantidad) === 0
      ? 'Gastos de hoy: ninguno.'
      : `Gastos de hoy: ${cordobas(deCaja / 100)} en ${cuantos(gastosVigentes, 'gasto', 'gastos')}${otros.length ? ' de caja' : ''}${anuladosHoy.length ? ` (ya restadas ${cuantos(anuladosHoy.length, 'anulación', 'anulaciones')})` : ''}.`,
    ...(otros.length
      ? [`Además Nortex informa ${otros.map((r) => `${cordobas(r.total)} de ${r.rubro}`).join(' y ')}, que no puedo revisar registro por registro; con eso los gastos de hoy suman ${cordobas(g.total)}.`]
      : []),
    fiados.length === 0
      ? 'Fiado de hoy: ninguno.'
      : `Fiado de hoy: ${cordobas(datos.fiado.total)} en ${cuantos(fiados.length, 'fiado', 'fiados')} (ya contado en las ventas); de eso le deben todavía ${cordobas(datos.fiado.pendienteDeHoy)}.`,
    pendientes.length === 0 ? 'Nadie le debe fiado.' : `En total le deben ${cordobas(datos.fiado.porCobrar)} en ${cuantos(pendientes.length, 'fiado pendiente', 'fiados pendientes')}.`,
    caja.hayTurno ? `En caja hay ${cordobas(caja.efectivo)} en efectivo.` : 'La caja está cerrada.',
    `Cuadra con los registros de Nortex: ${cuantos(ventas.length, 'venta', 'ventas')}, ${cuantos(deHoy.length + anuladosHoy.length, 'asiento de gasto', 'asientos de gasto')} y ${cuantos(fiados.length, 'fiado', 'fiados')} de hoy.`,
  ];
  return { datos, mensaje: lineas.join('\n') };
}

// ── Respaldo de gasto y fiado: lecturas que tienen que dar ANTES de escribir ──

function exigirRuta(nortex, operacion, metodos) {
  const falta = metodos.find((m) => typeof nortex[m] !== 'function');
  if (falta) throw new RutaEscrituraNoDisponible(`${operacion} sin «${falta}» en el puerto`);
}

/** La caja abierta a nombre del usuario y con efectivo comprobado para cubrir el gasto. */
async function cajaParaGasto(nortex, monto) {
  const noHice = 'No registré el gasto.';
  const caja = await nortex.saldoCaja();
  if (!caja?.hayTurno) throw new ArgumentosInvalidos(`La caja está cerrada y el gasto sale del efectivo de la caja. Ábrala primero. ${noHice}`);
  if (!caja.turnoPropio) throw new ArgumentosInvalidos(`La caja abierta es de otro usuario: Nortex no deja sacar efectivo de una caja ajena. ${noHice}`);
  if (!hayNumero(caja.efectivo)) throw new ArgumentosInvalidos(`Nortex no informó cuánto efectivo hay en caja: no puedo comprobar que alcance. ${noHice}`);
  if (Number(caja.efectivo) < monto) {
    throw new ArgumentosInvalidos(`En caja hay ${cordobas(caja.efectivo)} y el gasto es de ${cordobas(monto)}: no alcanza. ${noHice}`);
  }
  return { ...caja, efectivo: Number(caja.efectivo) };
}

/** El cliente del fiado: tiene que existir en Nortex, ser uno solo, no estar bloqueado y traer deuda y límite. */
async function clienteParaFiado(nortex, a) {
  const noHice = 'No anoté el fiado.';
  const c = a.clienteId ? await nortex.leerCliente(a.clienteId, a.cliente) : await nortex.buscarCliente(a.cliente);
  if (!c) {
    throw new ArgumentosInvalidos(`No encontré al cliente «${a.cliente}» en Nortex. Para fiarle primero hay que crearlo en Clientes con su límite de crédito. ${noHice}`);
  }
  if (c.ambiguo) throw new ArgumentosInvalidos(`Hay ${c.ambiguo.length} clientes llamados «${a.cliente}». Dígame cuál. ${noHice}`);
  if (c.bloqueado) throw new ArgumentosInvalidos(`${c.nombre} está bloqueado para crédito en Nortex. ${noHice}`);
  if (!hayNumero(c.deuda) || !hayNumero(c.limite)) {
    throw new ArgumentosInvalidos(`Nortex no informó la deuda o el límite de crédito de ${c.nombre}: no puedo comprobar que le alcance. ${noHice}`);
  }
  return { ...c, deuda: Number(c.deuda), limite: Number(c.limite) };
}

function creditoAlcanza(cliente, total, noHice) {
  const disponible = Math.max(0, cliente.limite - cliente.deuda);
  if (cliente.deuda + total > cliente.limite + 0.005) {
    throw new ArgumentosInvalidos(
      `A ${cliente.nombre} le quedan ${cordobas(disponible)} de crédito (límite ${cordobas(cliente.limite)}, debe ${cordobas(cliente.deuda)}) y este fiado es de ${cordobas(total)}. ${noHice}`,
    );
  }
}

/** Producto de una línea, releído de Nortex, con las mismas compuertas que la venta. */
async function productoDeLinea(nortex, item, noHice) {
  const producto = item.productoId && typeof nortex.leerProducto === 'function'
    ? await nortex.leerProducto(item.productoId)
    : await nortex.buscarProducto(item.producto);
  if (!producto) throw new ArgumentosInvalidos(`No encontré el producto «${item.producto}». ${noHice}`);
  if (producto.ambiguo) throw new ArgumentosInvalidos(`Hay ${producto.ambiguo.length} productos llamados «${item.producto}». Dígame cuál. ${noHice}`);
  if (!hayNumero(producto.stock)) throw new ArgumentosInvalidos(`Nortex no informó la existencia de ${producto.nombre}: no puedo comprobar que alcance. ${noHice}`);
  if (Number(producto.stock) < item.cantidad) throw new ArgumentosInvalidos(`Solo hay ${producto.stock} de ${producto.nombre}. ${noHice}`);
  if (!hayNumero(producto.precio)) throw new ArgumentosInvalidos(`Nortex no informó el precio de ${producto.nombre}. ${noHice}`);
  return producto;
}

// ── Preparación (solo lecturas): lo que se le muestra al dueño para el «sí» ──

const PREPARAR = {
  async registrar_gasto(nortex, a) {
    exigirRuta(nortex, 'registrar_gasto', ['saldoCaja', 'registrarGasto', 'leerGasto']);
    const caja = await cajaParaGasto(nortex, a.monto);
    return { ...a, efectivo: caja.efectivo };
  },
  async anotar_fiado(nortex, a) {
    exigirRuta(nortex, 'anotar_fiado', ['buscarCliente', 'leerCliente', 'leerVenta', 'leerProducto', 'cotizarVenta']);
    const noHice = 'No anoté el fiado.';
    const cliente = await clienteParaFiado(nortex, a);
    const items = [];
    for (const item of a.items) {
      const p = await productoDeLinea(nortex, item, noHice);
      items.push({ producto: p.nombre, cantidad: item.cantidad, productoId: p.id, precio: Number(p.precio), unidad: unidadNortex(p.unidad) });
    }
    creditoAlcanza(cliente, items.reduce((t, i) => t + i.cantidad * i.precio, 0), noHice);
    return { cliente: cliente.nombre, clienteId: cliente.id, deuda: cliente.deuda, items };
  },
};

/**
 * Completa una acción con lo que hay que LEER de Nortex para proponerla
 * (efectivo en caja; cliente, precios y deuda del fiado). No escribe nada.
 * Devuelve los argumentos que el dueño va a confirmar.
 */
export async function preparar(nombre, args, nortex) {
  const limpio = validar(nombre, args);
  return PREPARAR[nombre] ? validar(nombre, await PREPARAR[nombre](nortex, limpio)) : limpio;
}

async function vender(nortex, a, { formaPago, clienteId, noHice = 'No registré la venta.', antesDeEscribir, sinConfirmar } = {}) {
  const items = [];
  const releidos = [];
  for (const item of a.items) {
    const producto = item.productoId && typeof nortex.leerProducto === 'function'
      ? await nortex.leerProducto(item.productoId)
      : await nortex.buscarProducto(item.producto);
    if (!producto) throw new ArgumentosInvalidos(`No encontré el producto «${item.producto}». ${noHice}`);
    if (producto.ambiguo) {
      throw new ArgumentosInvalidos(`Hay ${producto.ambiguo.length} productos llamados «${item.producto}». Dígame cuál. ${noHice}`);
    }
    // Sin existencia comprobable no se vende a ciegas: Number(undefined) es
    // NaN y NaN < cantidad es falso, así que hay que pararlo explícitamente.
    if (!hayNumero(producto.stock)) {
      throw new ArgumentosInvalidos(
        `Nortex no informó la existencia de ${producto.nombre}: no puedo comprobar que alcance. ${noHice}`,
      );
    }
    if (Number(producto.stock) < item.cantidad) {
      throw new ArgumentosInvalidos(
        `Solo hay ${producto.stock} de ${producto.nombre}. ${noHice}`,
      );
    }
    // Se cobra exactamente lo confirmado: si el precio o la unidad cambiaron
    // desde la propuesta, se para acá, antes de cualquier escritura.
    compararConConfirmado(item, producto, noHice);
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
      throw new ArgumentosInvalidos(`Nortex no fijó ${i.cantidad} de ${i.nombre} para la venta. ${noHice}`);
    }
    const confirmado = a.items[k];
    const releido = releidos[k];
    // Unidad vacía se muestra «unidades» y Nortex la fija como 'unidad'.
    const unidadConfirmada = confirmado.unidad === undefined ? releido.unidad : confirmado.unidad;
    compararConConfirmado(
      { precio: confirmado.precio ?? releido.precio, unidad: unidadNortex(unidadConfirmada) ?? 'unidad' },
      { ...releido, precio: linea.precio, unidad: unidadNortex(linea.unidad) ?? 'unidad' },
      noHice,
    );
    i.lineaId = linea.lineaId;
    i.precioUnitario = linea.precio;
  }
  const esperado = items.reduce((s, i) => s + i.cantidad * i.precioUnitario, 0);
  // Última parada antes de escribir (el fiado comprueba acá el crédito con el total ya fijado).
  if (antesDeEscribir) await antesDeEscribir({ esperado, items });
  let venta;
  try {
    venta = await nortex.registrarVenta({ items, formaPago, ...(clienteId ? { clienteId } : {}) });
  } catch (err) {
    // Un 4xx de Nortex a la venta es un rechazo: no se guardó nada. Si fue
    // porque el producto cambió justo antes de guardar, se vuelve a proponer
    // con el dato nuevo a la vista.
    if (err?.status >= 400 && err?.status < 500 && typeof nortex.leerProducto === 'function') {
      for (const [k, i] of items.entries()) {
        const ahora = await nortex.leerProducto(i.productoId);
        if (ahora) compararConConfirmado(a.items[k], ahora, noHice);
      }
    }
    if (sinConfirmar && !(err?.status >= 400 && err?.status < 500)) throw sinConfirmar(err);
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
  return { venta, items, existencias, esperado };
}


/**
 * Ejecuta una herramienta contra el puerto de Nortex.
 * @returns {Promise<{datos: object, mensaje: string}>}
 */
export async function ejecutar(nombre, args, nortex, env = process.env) {
  const limpio = validar(nombre, args);
  return EJECUTAR[nombre](nortex, limpio, env);
}
