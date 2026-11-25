// Dobles de prueba de la ruta de escritura: un Nortex Demo en memoria y un
// transporte falso de Ember que responde con llamadas a herramientas.

/** Puerto de Nortex en memoria. Registra cada escritura en `escrituras`. */
export function nortexFalso({ nombre = 'Pulpería La Demo', id = 't-demo', ventasPrevias = [], cajaAbierta = true, productos: iniciales = [] } = {}) {
  const productos = iniciales.map((p) => ({ ...p }));
  let turno = cajaAbierta ? { id: 's1', abiertoDesde: '2026-11-24T12:00:00.000Z' } : null;
  const fiados = [];
  const ventas = [...ventasPrevias];
  const escrituras = [];
  // Bitácora de auditoría como la de Nortex: una entrada por escritura.
  const auditoria = [];
  const auditar = (accion, detalles) => auditoria.unshift({ id: `a${auditoria.length + 1}`, accion, detalles, fecha: '2026-11-24T20:00:00.000Z', usuario: 'u-demo' });
  const mismo = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
  return {
    productos,
    fiados,
    ventas,
    escrituras,
    auditoria,
    async leerAuditoria() {
      return auditoria.map((a) => ({ ...a }));
    },
    async identidad() {
      return { nombre, id };
    },
    async crearProducto({ nombre: n, precio, stock_inicial, costo, unidad }) {
      escrituras.push('crearProducto');
      const p = { id: `p${productos.length + 1}`, nombre: n, precio, stock: stock_inicial ?? 0, costo: costo ?? null, unidad: unidad ?? 'unidad' };
      productos.push(p);
      auditar('PRODUCT_CREATED', { productId: p.id, after: { name: n, stock: p.stock } });
      return { id: p.id };
    },
    async leerProducto(pid) {
      const p = productos.find((x) => x.id === pid);
      return p ? { ...p } : null;
    },
    async buscarProducto(n) {
      const p = productos.find((x) => mismo(x.nombre, n));
      return p ? { ...p } : null;
    },
    async buscarParecidos(n) {
      const palabra = n.trim().toLowerCase().split(/\s+/).find((w) => w.length >= 3) ?? '';
      return productos.filter((x) => x.nombre.toLowerCase().includes(palabra) && !mismo(x.nombre, n)).map((x) => ({ ...x }));
    },
    async turnoActual() {
      return turno ? { ...turno } : null;
    },
    async abrirCaja(efectivo) {
      escrituras.push('abrirCaja');
      turno = { id: 's2', abiertoDesde: '2026-11-24T13:00:00.000Z', efectivo };
      auditar('SHIFT_OPENED', { before: null, after: { shiftId: 's2', initialCash: String(efectivo) } });
      return { id: turno.id };
    },
    async resumenDelDia() {
      const total = ventas.reduce((s, v) => s + v.total, 0);
      return {
        fecha: '2026-11-24',
        total,
        neto: total,
        cantidad: ventas.length,
        ticketPromedio: ventas.length ? total / ventas.length : 0,
        formasPago: ventas.length ? [{ forma: 'Efectivo', ventas: ventas.length }] : [],
        masVendidos: [],
      };
    },
    async registrarVenta({ items }) {
      escrituras.push('registrarVenta');
      let total = 0;
      for (const i of items) {
        productos.find((p) => p.id === i.productoId).stock -= i.cantidad;
        total += i.cantidad * i.precioUnitario;
      }
      const venta = { id: `v${ventas.length + 1}`, numeroFactura: `F-${String(ventas.length + 1).padStart(4, '0')}`, total };
      ventas.push(venta);
      auditar('SALE_CREATED', { saleId: venta.id, total: total.toFixed(2) });
      return { ...venta };
    },
    async anotarFiado({ cliente, monto }) {
      escrituras.push('anotarFiado');
      const f = { id: `f${fiados.length + 1}`, cliente, monto };
      fiados.push(f);
      return { id: f.id };
    },
    async leerFiado(id) {
      const f = fiados.find((x) => x.id === id);
      return f ? { ...f } : null;
    },
    async ventasDeHoy() {
      return { total: ventas.reduce((s, v) => s + v.total, 0), cantidad: ventas.length };
    },
  };
}

/**
 * Transporte falso de Ember con guion: cada llamada consume el siguiente paso.
 * Un paso es `{ tool: nombre, args }`, `{ content: 'texto' }` o `{ status, body }`.
 */
export function emberConGuion(pasos, { promptTokens = 400, completionTokens = 40 } = {}) {
  const calls = [];
  const cola = [...pasos];
  const transport = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    const paso = cola.shift();
    if (!paso) throw new Error('emberConGuion: llamada de más, sin paso en el guion');
    if (paso.status) {
      return { ok: false, status: paso.status, headers: new Headers(), text: async () => paso.body ?? '' };
    }
    const message = paso.tool
      ? {
          role: 'assistant',
          content: null,
          tool_calls: [
            { id: `call_${calls.length}`, type: 'function', function: { name: paso.tool, arguments: JSON.stringify(paso.args ?? {}) } },
          ],
        }
      : { role: 'assistant', content: paso.content };
    const payload = {
      model: 'muse-ember',
      choices: [{ index: 0, message, finish_reason: paso.tool ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens },
    };
    return { ok: true, status: 200, headers: new Headers(), json: async () => payload, text: async () => JSON.stringify(payload) };
  };
  return { transport, calls };
}

/**
 * Nortex HTTP falso CON login, para probar la línea de comandos con la sesión
 * real del Demo (src/demo-sesion.js + src/nortex-api.js) sin red.
 */
export function nortexHttpConLogin({ negocio = 'Pulpería La Demo', tenantId = 't-demo', loginStatus = 200, cajaAbierta = true } = {}) {
  const TOKEN = 'tok-cli-falso';
  const llamadas = [];
  const catalogo = [];
  const ventas = [];
  let turno = cajaAbierta ? { id: 's1', status: 'OPEN', startTime: '2026-09-22T18:53:37.553Z' } : null;
  const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const norm = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const transport = async (url, init = {}) => {
    const u = new URL(url);
    const metodo = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    llamadas.push({ metodo, ruta: u.pathname + u.search });
    if (u.pathname === '/api/auth/login') {
      if (loginStatus !== 200) return json(loginStatus, { error: 'Credenciales inválidas' });
      return json(200, { token: TOKEN, tenant: { id: tenantId, businessName: negocio }, user: { role: 'ADMIN' } });
    }
    if (init.headers?.Authorization !== `Bearer ${TOKEN}`) return json(401, { error: 'sin token' });
    const ruta = u.pathname;
    if (ruta === '/api/tenant/info') return json(200, { id: tenantId, businessName: negocio });
    if (ruta === '/api/products' && metodo === 'POST') {
      const p = { id: `c${catalogo.length + 1}`, name: body.name, sku: body.sku, price: body.price, cost: body.cost ?? 0, stock: body.stock, unit: body.unit ?? 'unidad' };
      catalogo.push(p);
      return json(200, p);
    }
    if (ruta === '/api/products') {
      const ids = u.searchParams.get('ids');
      const search = u.searchParams.get('search');
      if (ids) return json(200, catalogo.filter((p) => ids.split(',').includes(p.id)));
      if (search) return json(200, catalogo.filter((p) => norm(p.name).includes(norm(search))));
      return json(200, catalogo);
    }
    if (ruta === '/api/shifts/current') return turno ? json(200, turno) : json(404, { error: 'sin turno' });
    if (ruta === '/api/shifts/open' && metodo === 'POST') {
      turno = { id: 's2', status: 'OPEN', startTime: '2026-11-24T13:00:00.000Z' };
      return json(200, turno);
    }
    if (ruta === '/api/sales' && metodo === 'POST') {
      // Como Nortex (saleItemMeasurementService.ts, directQuantity, dentro de la
      // transacción de la venta): si la línea trae `presentation`, su unidad
      // tiene que dar la misma cantidad en la unidad del producto; si no, HTTP
      // 400 y no se escribe nada. Este falso solo modela unidades idénticas
      // (sin tabla de conversión): cualquier otra unidad se rechaza.
      for (const it of body.items) {
        const p = catalogo.find((x) => x.id === it.id);
        if (it.presentation && (norm(it.presentation.unit).trim() !== norm(p.unit).trim() || Number(it.presentation.quantity) !== Number(it.quantity))) {
          return json(400, { error: `La presentacion de ${p.name} no coincide con la cantidad base enviada`, code: 'INVALID_INPUT' });
        }
      }
      let total = 0;
      for (const it of body.items) {
        const p = catalogo.find((x) => x.id === it.id);
        p.stock -= it.quantity;
        total += p.price * it.quantity;
      }
      const v = { id: `v${ventas.length + 1}`, invoiceNumber: 100 + ventas.length, invoiceSeries: 'A', total: total.toFixed(2), status: 'COMPLETED' };
      ventas.push(v);
      return json(200, v);
    }
    if (ruta === '/api/reports/sales') {
      const total = ventas.reduce((s, v) => s + Number(v.total), 0);
      return json(200, { summary: { grossSales: total.toFixed(2), netSales: total.toFixed(2), transactionCount: ventas.length, averageTicket: ventas.length ? (total / ventas.length).toFixed(2) : null }, paymentMethods: [], products: [] });
    }
    return json(404, { error: 'no existe' });
  };
  return { transport, llamadas, catalogo, ventas };
}
