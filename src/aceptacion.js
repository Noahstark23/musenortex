// Chequeos de la corrida de aceptación (scripts/corrida-alta-demo.mjs).
//
// Funciones puras: comparan lo esperado con lo que se RELEYÓ de Nortex. La
// corrida solo puede terminar COMPLETA si todos los chequeos dan ok; un
// número que no coincide la deja FALLIDA con salida distinta de cero.

function igual(a, b) {
  return a !== null && a !== undefined && b !== null && b !== undefined && Math.abs(Number(a) - Number(b)) < 0.005;
}

/**
 * @param {Array} esperados [{ nombre, precio, costo?, stock }]
 * @param {Array} leidos    Relectura por ID (puede traer null si un ID no apareció).
 */
export function chequearProductos(esperados, leidos) {
  const filas = esperados.map((e) => {
    const p = leidos.find((x) => x && x.nombre === e.nombre) ?? null;
    const ok =
      !!p &&
      igual(p.precio, e.precio) &&
      igual(p.stock, e.stock) &&
      (e.costo === undefined || igual(p.costo, e.costo));
    return { nombre: e.nombre, esperado: e, leido: p ? { id: p.id, precio: p.precio, costo: p.costo, stock: p.stock } : null, ok };
  });
  const huerfanos = leidos.filter((x) => !x).length;
  const ok = filas.length > 0 && filas.every((f) => f.ok) && huerfanos === 0 && leidos.length === esperados.length;
  return { ok, filas, idsSinRelectura: huerfanos, leidos: leidos.length, esperados: esperados.length };
}

/** La venta tiene factura y el stock del producto bajó exactamente la cantidad vendida. */
export function chequearVenta({ stockAntes, despues, cantidad, venta }) {
  const esperado = Number(stockAntes) - Number(cantidad);
  const ok = !!venta?.numeroFactura && !!despues && igual(despues.stock, esperado);
  return { ok, factura: venta?.numeroFactura ?? null, total: venta?.total ?? null, stockAntes, stockEsperado: esperado, stockLeido: despues?.stock ?? null };
}

/**
 * El resumen del día tiene que traer total y cantidad (un dato que falta no es
 * cero) y tiene que incluir la venta recién hecha: al menos una venta y un
 * total no menor que el de esa factura.
 */
export function chequearResumen(resumen, venta) {
  const hay = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
  const faltan = ['total', 'cantidad'].filter((k) => !hay(resumen?.[k]));
  const ok =
    !!resumen &&
    faltan.length === 0 &&
    Number(resumen.cantidad) >= 1 &&
    hay(venta?.total) &&
    Number(resumen.total) + 0.005 >= Number(venta.total);
  return { ok, faltan, resumen: resumen ?? null };
}

/**
 * Busca en la bitácora de Nortex un PRODUCT_CREATED por cada producto, un
 * SALE_CREATED por cada venta y un SHIFT_OPENED por cada caja abierta.
 *
 * Cada escritura que se hizo se pasa en su lista AUNQUE Nortex no haya
 * devuelto su ID (va como null): un ID que falta no se puede auditar, así que
 * cuenta como faltante, nunca se salta.
 */
export function chequearAuditoria(registros, { productoIds = [], ventaIds = [], turnoIds = [] } = {}) {
  const de = (accion, campo, id) =>
    registros.find((r) => r.accion === accion && (r.detalles?.[campo] === id || r.detalles?.after?.[campo] === id)) ?? null;
  const buscar = (accion, campo, ids) =>
    ids.map((id) => ({ accion, id: id ?? null, r: id === null || id === undefined || id === '' ? null : de(accion, campo, id) }));
  const buscados = [
    ...buscar('PRODUCT_CREATED', 'productId', productoIds),
    ...buscar('SALE_CREATED', 'saleId', ventaIds),
    ...buscar('SHIFT_OPENED', 'shiftId', turnoIds),
  ];
  const encontrados = buscados.filter((b) => b.r).map((b) => ({ accion: b.accion, id: b.id, registro: b.r.id, fecha: b.r.fecha, usuario: b.r.usuario }));
  const faltan = buscados
    .filter((b) => !b.r)
    .map((b) => ({ accion: b.accion, id: b.id, ...(b.id === null ? { motivo: 'Nortex no devolvió el ID: no se puede auditar' } : {}) }));
  return { ok: buscados.length > 0 && faltan.length === 0, encontrados, faltan };
}

/** COMPLETA solo si hay chequeos y todos dieron ok. */
export function veredicto(chequeos) {
  const lista = Object.entries(chequeos);
  const fallidos = lista.filter(([, c]) => !c?.ok).map(([k]) => k);
  return { resultado: lista.length > 0 && fallidos.length === 0 ? 'COMPLETA' : 'FALLIDA', fallidos };
}
