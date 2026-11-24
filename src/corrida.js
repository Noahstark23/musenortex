// Cuerpo de la corrida de aceptación, separado del script para poder
// ejercitarlo con un Nortex falso (test/corrida.test.js). El script
// scripts/corrida-alta-demo.mjs solo arma la sesión real y escribe la evidencia.
//
// Pasos: foto -> «sí» -> relectura; texto dictado -> «sí» -> relectura;
// guía (caja si hace falta, producto, cantidad, «sí») -> relectura del
// inventario -> resumen del día -> bitácora de auditoría de Nortex.
// `evidencia.resultado` queda en COMPLETA solo si todos los chequeos dan ok;
// FALLIDA si alguno no coincide; INTERRUMPIDA si algo se cortó.

import { chequearAuditoria, chequearProductos, chequearVenta, veredicto } from './aceptacion.js';

/**
 * @param {object} o
 * @param {object} o.asistente  Asistente armado con el modelo (real o guion) y el puerto.
 * @param {object} o.nortex     Puerto (leerProducto, turnoActual, leerAuditoria).
 * @param {object} o.foto       { base64, mime }
 * @param {Array}  o.renglones  Lo que dice la factura: [{ nombre, cantidad, costo, precio }]
 * @param {object} o.voz        { frase, nombre, precio, stock }
 * @param {object} o.venta      { producto, cantidad }
 * @param {object} o.evidencia  Se completa en el lugar (pasos, chequeos, resultado).
 */
export async function correrAceptacion({ asistente, nortex, foto, renglones, voz, venta: pedido, evidencia, log = console.log }) {
  evidencia.pasos ??= [];
  const chequeos = {};
  evidencia.chequeos = chequeos;

  async function paso(nombre, entrada, hacer) {
    log(`\n=== ${nombre} ===\n> ${entrada}`);
    const r = await hacer();
    log(r.texto);
    evidencia.pasos.push({ paso: nombre, entrada, salida: r.texto, datos: r.datos ?? r.venta ?? null, resumen: r.resumen ?? null });
    return r;
  }

  async function releer(nombre, ids) {
    const filas = [];
    for (const id of ids) filas.push(await nortex.leerProducto(id));
    log(`\n--- Relectura independiente (${nombre}): GET /api/products?ids=… ---`);
    for (const p of filas) log(p ? `${p.id} | ${p.nombre} | precio ${p.precio} | costo ${p.costo} | stock ${p.stock} ${p.unidad}` : 'NO ENCONTRADO');
    evidencia.pasos.push({ paso: `relectura: ${nombre}`, productos: filas });
    return filas;
  }

  try {
    // 1) Alta por foto.
    await paso('1a. Foto de factura -> propuesta', `[foto ${foto.mime}, ${Buffer.from(foto.base64, 'base64').length} bytes]`, () => asistente.recibirFoto(foto));
    if (!asistente.pendiente) throw new Error('La propuesta no quedó pendiente de confirmación.');
    const alta = await paso('1b. Un toque: «sí»', 'sí', () => asistente.decir('sí'));
    const idsFoto = (alta.datos?.creados ?? []).map((c) => c.id);
    const relFoto = await releer('alta por foto', idsFoto);
    chequeos.altaFoto = chequearProductos(
      renglones.map((r) => ({ nombre: r.nombre, precio: r.precio, costo: r.costo, stock: r.cantidad })),
      relFoto,
    );

    // 2) Alta por voz / texto dictado.
    await paso('2a. Texto dictado -> propuesta', voz.frase, () => asistente.decir(voz.frase));
    const rVoz = await paso('2b. Un toque: «sí»', 'sí', () => asistente.decir('sí'));
    const idVoz = rVoz.datos?.id ?? null;
    const relVoz = await releer('alta por voz', idVoz ? [idVoz] : []);
    chequeos.altaVoz = chequearProductos([{ nombre: voz.nombre, precio: voz.precio, stock: voz.stock }], relVoz);

    // 3) Primera venta guiada.
    // Cajas que se abrieron en esta corrida: si Nortex no da el ID, va null y
    // la auditoría lo cuenta como faltante.
    const turnosAbiertos = [];
    if (asistente.guia?.paso === 'caja') {
      await paso('3·. Guía: efectivo inicial', '500', () => asistente.decir('500'));
      await paso('3·. Guía: confirma abrir caja', 'sí', () => asistente.decir('sí'));
      turnosAbiertos.push((await nortex.turnoActual())?.id ?? null);
    }
    const n = (asistente.guia?.opciones ?? []).findIndex((p) => p.nombre === pedido.producto) + 1;
    if (n < 1) throw new Error(`La guía no ofrece «${pedido.producto}».`);
    const stockAntes = relFoto.find((p) => p?.nombre === pedido.producto)?.stock;
    await paso('3a. Guía: elige producto', String(n), () => asistente.decir(String(n)));
    await paso('3b. Guía: cantidad', String(pedido.cantidad), () => asistente.decir(String(pedido.cantidad)));
    const rVenta = await paso('3c. Guía: confirma', 'sí', () => asistente.decir('sí'));
    if (rVenta.guia !== 'hecho') throw new Error(`La guía no cerró la venta (quedó en «${rVenta.guia}»).`);
    const [despues] = await releer('inventario después de la venta', rVenta.venta.items.map((i) => i.productoId));
    chequeos.venta = chequearVenta({ stockAntes, despues, cantidad: pedido.cantidad, venta: rVenta.venta });
    chequeos.resumen = { ok: !!rVenta.resumen && rVenta.resumen.cantidad > 0, resumen: rVenta.resumen ?? null };

    // 4) Auditoría: Nortex tiene que haber asentado cada escritura.
    const registros = await nortex.leerAuditoria();
    chequeos.auditoria = chequearAuditoria(registros, {
      productoIds: [...idsFoto, ...(idVoz ? [idVoz] : [])],
      // Se hizo una venta: su SALE_CREATED se exige siempre, haya ID o no.
      ventaIds: [rVenta.venta.id ?? null],
      turnoIds: turnosAbiertos,
    });
    log(`\n--- Auditoría (GET /api/audit-logs): ${chequeos.auditoria.encontrados.length} encontrados, ${chequeos.auditoria.faltan.length} faltan ---`);
    for (const e of chequeos.auditoria.encontrados) log(`${e.accion} ${e.id} -> registro ${e.registro} (${e.fecha})`);
    for (const f of chequeos.auditoria.faltan) log(`FALTA ${f.accion} ${f.id}`);

    const v = veredicto(chequeos);
    evidencia.resultado = v.resultado;
    if (v.resultado !== 'COMPLETA') {
      evidencia.fallidos = v.fallidos;
      log(`\nFALLIDA — no coinciden: ${v.fallidos.join(', ')}`);
    }
  } catch (err) {
    evidencia.resultado = 'INTERRUMPIDA';
    evidencia.error = { nombre: err.name, codigo: err.code ?? null, mensaje: err.message };
    log(`\nINTERRUMPIDA — ${err.name}: ${err.message}`);
  }
  return evidencia;
}
