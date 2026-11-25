// Adaptador real del puerto de Nortex: la API HTTP de Nortex con la sesión del
// tenant Demo (ver src/demo-sesion.js). Implementa el contrato de
// src/nortex-demo.js más las lecturas que necesitan el alta y la guía.
//
// Regla de confianza: este adaptador NO calcula nada. Precio, existencia,
// total de la venta, número de factura y resumen del día salen tal cual de lo
// que responde Nortex. Lo único que arma acá es el SKU interno del producto
// nuevo (Nortex lo exige y el dueño no lo dicta).

import { randomBytes } from 'node:crypto';

import { hayNumero } from './ejecutores.js';
import { RutaEscrituraNoDisponible } from './nortex-demo.js';

export const ZONA_NEGOCIO = 'America/Managua';

export class NortexHttpError extends Error {
  constructor(metodo, ruta, status, detalle) {
    super(`Nortex respondió HTTP ${status} a ${metodo} ${ruta}: ${detalle}`);
    this.name = 'NortexHttpError';
    this.code = 'NORTEX_HTTP_ERROR';
    this.status = status;
  }
}

const FORMA_PAGO = { efectivo: 'CASH', tarjeta: 'CARD', transferencia: 'TRANSFER' };

/** El número que informó Nortex, o null si lo que vino no es un número (ver hayNumero). */
function num(v) {
  return hayNumero(v) ? Number(v) : null;
}

/** Normaliza para comparar nombres: sin tildes, sin mayúsculas, espacios simples. */
export function claveNombre(texto) {
  return String(texto ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Fecha AAAA-MM-DD del negocio (Managua) para un instante dado. */
export function fechaNegocio(ahora = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONA_NEGOCIO, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ahora);
}

function producto(p) {
  return {
    id: p.id,
    nombre: p.name,
    precio: num(p.price),
    costo: num(p.cost),
    stock: num(p.stock),
    unidad: p.unit ?? null,
    sku: p.sku ?? null,
  };
}

function nuevoSku() {
  return `MN-${randomBytes(5).toString('hex').toUpperCase()}`;
}

/**
 * @param {object}   sesion            { base, token } de abrirSesionDemo().
 * @param {object}   [opts]
 * @param {Function} [opts.transport]  Compatible con fetch. Default: fetch real.
 * @param {Function} [opts.ahora]      Reloj inyectable.
 * @param {Function} [opts.alLlamar]   Se llama con { metodo, ruta, status } tras cada llamada (bitácora de evidencia).
 */
export function puertoNortexApi(sesion, { transport = globalThis.fetch, ahora = () => new Date(), alLlamar = () => {} } = {}) {
  const base = String(sesion.base).replace(/\/+$/, '');

  async function pedir(metodo, ruta, cuerpo) {
    const res = await transport(`${base}${ruta}`, {
      method: metodo,
      headers: {
        Authorization: `Bearer ${sesion.token}`,
        ...(cuerpo === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(cuerpo === undefined ? {} : { body: JSON.stringify(cuerpo) }),
    });
    let datos = null;
    try {
      datos = await res.json();
    } catch {
      datos = null;
    }
    alLlamar({ metodo, ruta, status: res.status });
    if (!res.ok) {
      throw new NortexHttpError(metodo, ruta, res.status, String(datos?.error ?? 'sin detalle').slice(0, 200));
    }
    return datos;
  }

  const puerto = {
    async identidad() {
      const t = await pedir('GET', '/api/tenant/info');
      return { nombre: t?.businessName ?? null, id: t?.id ?? null };
    },

    async crearProducto({ nombre, precio, costo, stock_inicial, unidad }) {
      const cuerpo = {
        name: nombre,
        sku: nuevoSku(),
        price: precio,
        stock: stock_inicial ?? 0,
        ...(costo === undefined || costo === null ? {} : { cost: costo }),
        ...(unidad ? { unit: unidad } : {}),
      };
      const creado = await pedir('POST', '/api/products', cuerpo);
      const id = creado?.id ?? creado?.product?.id;
      if (!id) throw new NortexHttpError('POST', '/api/products', 200, 'la respuesta no trae el ID del producto');
      return { id };
    },

    /** Relectura por ID: la prueba de que el producto existe con esos datos. */
    async leerProducto(id) {
      const lista = await pedir('GET', `/api/products?ids=${encodeURIComponent(id)}`);
      const p = (Array.isArray(lista) ? lista : (lista?.products ?? [])).find((x) => x.id === id);
      return p ? producto(p) : null;
    },

    /** Búsqueda por nombre EXACTO (sin tildes ni mayúsculas). Si hay más de uno, devuelve todos en `.todos`. */
    async buscarProducto(nombre) {
      const lista = await pedir('GET', `/api/products?search=${encodeURIComponent(String(nombre).trim())}`);
      const exactos = (Array.isArray(lista) ? lista : []).filter((p) => claveNombre(p.name) === claveNombre(nombre));
      if (exactos.length === 0) return null;
      const primero = producto(exactos[0]);
      return exactos.length === 1 ? primero : { ...primero, ambiguo: exactos.map(producto) };
    },

    /** Productos cuyo nombre contiene la primera palabra significativa (para avisar de posibles duplicados). */
    async buscarParecidos(nombre) {
      const palabra = claveNombre(nombre).split(' ').find((w) => w.length >= 3);
      if (!palabra) return [];
      const lista = await pedir('GET', `/api/products?search=${encodeURIComponent(palabra)}`);
      return (Array.isArray(lista) ? lista : [])
        .filter((p) => claveNombre(p.name).includes(palabra) && claveNombre(p.name) !== claveNombre(nombre))
        .slice(0, 3)
        .map(producto);
    },

    async turnoActual() {
      let t;
      try {
        t = await pedir('GET', '/api/shifts/current');
      } catch (err) {
        if (err instanceof NortexHttpError && err.status === 404) return null;
        throw err;
      }
      if (!t?.id || t.status !== 'OPEN') return null;
      return { id: t.id, abiertoDesde: t.startTime ?? null };
    },

    async abrirCaja(efectivoInicial) {
      const t = await pedir('POST', '/api/shifts/open', { initialCash: efectivoInicial });
      const id = t?.id ?? t?.shift?.id;
      return { id: id ?? null };
    },

    /**
     * Proforma de Nortex (POST /api/quotations): fija en el servidor el precio,
     * la unidad y la cantidad de cada línea tal como están AHORA en el
     * producto. No mueve dinero ni stock; vence a los 10 minutos si no se
     * vende. Devuelve la foto tal cual la informa Nortex.
     */
    async cotizarVenta(items) {
      const q = await pedir('POST', '/api/quotations', {
        customerName: 'Consumidor final',
        items: items.map((i) => ({ id: i.productoId, quantity: i.cantidad })),
        expiresAt: new Date(ahora().getTime() + 10 * 60 * 1000).toISOString(),
      });
      return {
        id: q?.id ?? null,
        lineas: (Array.isArray(q?.items) ? q.items : []).map((l) => ({
          productoId: l.productId ?? l.id,
          lineaId: l.quotationItemId ?? null,
          precio: num(l.unitPriceExact ?? l.price),
          unidad: l.unit ?? null,
          cantidad: num(l.quantityExact ?? l.quantity),
        })),
      };
    },

    async registrarVenta({ items, formaPago }) {
      const metodo = FORMA_PAGO[formaPago];
      if (!metodo) throw new RutaEscrituraNoDisponible(`registrarVenta con forma de pago «${formaPago}»`);
      const venta = await pedir('POST', '/api/sales', {
        // El precio NO se manda: Nortex lo resuelve e ignora el del cliente.
        // Con `quotationItemId` lo resuelve desde la proforma (cotizarVenta):
        // cobra el precio y la unidad fijados ahí, exige la cantidad cotizada y
        // consume la proforma en la misma transacción.
        items: items.map((i) => ({
          id: i.productoId,
          quantity: i.cantidad,
          ...(i.lineaId ? { quotationItemId: i.lineaId } : {}),
        })),
        paymentMethod: metodo,
      });
      const v = venta?.sale ?? venta;
      return {
        id: v?.id ?? null,
        numeroFactura: v?.invoiceNumber === null || v?.invoiceNumber === undefined
          ? (v?.id ?? null)
          : `${v.invoiceSeries ? `${v.invoiceSeries}-` : ''}${v.invoiceNumber}`,
        total: num(v?.total),
        estado: v?.status ?? null,
      };
    },

    /** Reporte de ventas del día del negocio, tal cual lo calcula Nortex. */
    async resumenDelDia() {
      const hoy = fechaNegocio(ahora());
      const r = await pedir('GET', `/api/reports/sales?startDate=${hoy}&endDate=${hoy}`);
      const s = r?.summary ?? {};
      return {
        fecha: hoy,
        total: num(s.grossSales),
        neto: num(s.netSales),
        cantidad: num(s.transactionCount),
        ticketPromedio: num(s.averageTicket),
        formasPago: (r?.paymentMethods ?? []).map((m) => ({ forma: m.label ?? m.method, ventas: num(m.transactionCount) })),
        // Nortex no entrega esta lista ordenada: se ORDENA por las ventas netas
        // que informa el propio reporte (no se suma ni se calcula nada).
        masVendidos: (r?.products ?? [])
          .map((p, i) => ({ p, i, ventas: num(p.netSales ?? p.grossSales) ?? 0 }))
          .sort((a, b) => b.ventas - a.ventas || a.i - b.i)
          .slice(0, 3)
          .map(({ p }) => ({
            nombre: p.productName ?? p.name,
            cantidad: num(p.quantityNet ?? p.quantity ?? p.quantitySold),
            unidad: p.displayUnit ?? p.unit ?? null,
            ventas: num(p.netSales ?? p.grossSales),
          })),
      };
    },

    /**
     * Bitácora de auditoría del negocio (las últimas 50 entradas, como las da
     * Nortex). `detalles` es el JSON que guardó Nortex, parseado si se puede.
     */
    async leerAuditoria() {
      const lista = await pedir('GET', '/api/audit-logs');
      return (Array.isArray(lista) ? lista : []).map((l) => {
        let detalles = l.details ?? null;
        try {
          detalles = typeof l.details === 'string' ? JSON.parse(l.details) : l.details;
        } catch {
          detalles = l.details;
        }
        return { id: l.id, accion: l.action, detalles, fecha: l.createdAt ?? null, usuario: l.userId ?? null };
      });
    },

    async ventasDeHoy() {
      const r = await puerto.resumenDelDia();
      return { total: r.total, cantidad: r.cantidad };
    },

    // Fiados: fuera de este encargo. Fallan cerrado en vez de simular.
    async anotarFiado() {
      throw new RutaEscrituraNoDisponible('anotarFiado');
    },
    async leerFiado() {
      throw new RutaEscrituraNoDisponible('leerFiado');
    },
  };
  return puerto;
}
