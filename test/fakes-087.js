// Nortex HTTP falso para el 087: modela las rutas REALES que usan el gasto, el
// fiado y el resumen completo, con los mismos rechazos que el servidor
// (server.ts /api/cash-movements, salesService CREDIT, /api/reports/*).
// Se usa con el adaptador real (src/nortex-api.js): lo que se prueba es qué
// se manda, qué se relee y que nada se dé por hecho sin releer.
//
// `fallas`: { 'POST /api/sales': { status: 503 } | { lanzar: 'sin red' } } hace
// fallar esa ruta. `alterar`: { 'GET /api/cash-movements': (cuerpo) => otro }
// cambia lo que responde (para probar que la relectura se da cuenta).

const DIA = '2026-11-27';
const AHORA = '2026-11-27T18:00:00.000Z'; // mediodía en Managua

export const SESION_087 = { base: 'https://nortex.test', token: 'tok-087' };
export const AHORA_087 = () => new Date(AHORA);

export function nortexHttp087({
  negocio = 'Pulpería La Demo',
  tenantId = 't-demo',
  productos = [],
  clientes = [],
  turno = { id: 's1', propio: true, fondo: 500 },
  ventasPrevias = [],
  fallas = {},
  alterar = {},
} = {}) {
  const llamadas = [];
  const catalogo = productos.map((p, k) => ({ id: `p${k + 1}`, unit: 'unidad', cost: 0, ...p }));
  const cartera = clientes.map((c, k) => ({ id: `c${k + 1}`, creditLimit: '0', currentDebt: '0', isBlocked: false, ...c }));
  const ventas = ventasPrevias.map((v, k) => ({ id: `v0${k + 1}`, invoiceNumber: 50 + k, invoiceSeries: 'A', status: 'COMPLETED', paymentMethod: 'CASH', balance: '0', customerId: null, createdAt: AHORA, lineas: [], ...v }));
  const cotizaciones = [];
  const movimientos = [];
  const gastos = []; // tabla Expense: { id, amount, createdAt }
  let reloj = 0;
  const ahora = () => new Date(Date.parse(AHORA) + (reloj += 1) * 1000).toISOString();
  const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const norm = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const dinero = (n) => Number(n).toFixed(2);
  const efectivo = () => {
    const cash = ventas.filter((v) => v.paymentMethod === 'CASH' && v.status !== 'VOIDED' && v.shiftId === turno?.id).reduce((s, v) => s + Number(v.total), 0);
    const ins = movimientos.filter((m) => !m.isVoided && m.type === 'IN').reduce((s, m) => s + Number(m.amount), 0);
    const outs = movimientos.filter((m) => !m.isVoided && m.type === 'OUT').reduce((s, m) => s + Number(m.amount), 0);
    return Math.round((Number(turno.fondo ?? 0) + cash + ins - outs) * 100) / 100;
  };
  for (const v of ventas) v.shiftId ??= turno?.id ?? null;

  const atender = (metodo, u, body) => {
    const ruta = u.pathname;
    if (ruta === '/api/tenant/info') return json(200, { id: tenantId, businessName: negocio });

    // ── Productos ──
    if (ruta === '/api/products' && metodo === 'POST') {
      const p = { id: `p${catalogo.length + 1}`, name: body.name, sku: body.sku, price: body.price, cost: body.cost ?? 0, stock: body.stock, unit: body.unit ?? 'unidad' };
      catalogo.push(p);
      return json(200, p);
    }
    if (ruta === '/api/products') {
      const ids = u.searchParams.get('ids');
      const search = u.searchParams.get('search');
      if (ids) return json(200, catalogo.filter((p) => ids.split(',').includes(p.id)));
      return json(200, catalogo.filter((p) => !search || norm(p.name).includes(norm(search))));
    }

    // ── Clientes (GET /api/customers?search=, con o sin página) ──
    if (ruta === '/api/customers' && metodo === 'GET') {
      const search = u.searchParams.get('search');
      const lista = cartera.filter((c) => !search || norm(c.name).includes(norm(search))).map((c) => ({ ...c }));
      return u.searchParams.has('page') ? json(200, { customers: lista, total: lista.length, page: 1, pageSize: 100 }) : json(200, lista);
    }

    // ── Proformas ──
    if (ruta === '/api/quotations' && metodo === 'POST') {
      const qid = `q${cotizaciones.length + 1}`;
      const items = [];
      for (const [k, it] of body.items.entries()) {
        const p = catalogo.find((x) => x.id === it.id);
        if (!p) return json(404, { error: 'Producto no encontrado', code: 'PRODUCT_NOT_FOUND' });
        items.push({ qiid: `${qid}-${k + 1}`, productId: p.id, price: Number(p.price), quantity: Number(it.quantity), unit: String(p.unit ?? '').trim() || 'unidad' });
      }
      cotizaciones.push({ id: qid, status: 'SENT', items });
      return json(200, { id: qid, status: 'SENT', items: items.map((l) => ({ id: l.productId, productId: l.productId, quotationItemId: l.qiid, price: l.price, unitPriceExact: l.price.toFixed(4), quantity: l.quantity, quantityExact: String(l.quantity), unit: l.unit })) });
    }

    // ── Ventas: contado y crédito (salesService.ts) ──
    if (ruta === '/api/sales' && metodo === 'POST') {
      if (!turno?.propio) return json(409, { error: 'CAJA CERRADA', code: 'NO_SHIFT' });
      const q = cotizaciones.find((c) => c.items.some((l) => l.qiid === body.items[0]?.quotationItemId));
      if (!q || q.status !== 'SENT' || q.items.length !== body.items.length) return json(409, { error: 'La cotización ya fue procesada o está vencida', code: 'QUOTATION_INVALID' });
      const cliente = body.customerId ? cartera.find((c) => c.id === body.customerId) : null;
      if (body.customerId && !cliente) return json(404, { error: 'Cliente no encontrado', code: 'CUSTOMER_NOT_FOUND' });
      const lineas = [];
      let total = 0;
      for (const it of body.items) {
        const l = q.items.find((x) => x.qiid === it.quotationItemId);
        if (!l || l.productId !== it.id || Number(it.quantity) !== l.quantity) return json(409, { error: 'La línea cotizada no coincide', code: 'QUOTATION_INVALID' });
        if (catalogo.find((p) => p.id === it.id).stock < l.quantity) return json(409, { error: 'Stock insuficiente', code: 'INSUFFICIENT_STOCK' });
        total += l.price * l.quantity;
        lineas.push({ id: `${q.id}-l${lineas.length + 1}`, productId: l.productId, quantity: String(l.quantity), priceAtSale: dinero(l.price), unitAtSale: l.unit });
      }
      let status = 'COMPLETED';
      let balance = 0;
      let dueDate = null;
      if (body.paymentMethod === 'CREDIT') {
        if (!cliente) return json(400, { error: 'Las ventas a credito requieren cliente', code: 'CUSTOMER_REQUIRED' });
        if (cliente.isBlocked) return json(403, { error: 'Cliente bloqueado por morosidad', code: 'CUSTOMER_BLOCKED' });
        const disponible = Math.max(0, Number(cliente.creditLimit) - Number(cliente.currentDebt));
        if (Number(cliente.currentDebt) + total > Number(cliente.creditLimit)) return json(402, { error: `Excede limite de credito. Disponible: C$${disponible}`, code: 'CREDIT_LIMIT_EXCEEDED' });
        status = 'CREDIT_PENDING';
        balance = total;
        dueDate = '2026-12-27T18:00:00.000Z';
        cliente.currentDebt = String(Number(cliente.currentDebt) + total);
      }
      for (const l of lineas) catalogo.find((p) => p.id === l.productId).stock -= Number(l.quantity);
      q.status = 'CONVERTED';
      const v = { id: `v${ventas.length + 1}`, invoiceNumber: 100 + ventas.length, invoiceSeries: 'A', total: dinero(total), status, paymentMethod: body.paymentMethod, balance: dinero(balance), customerId: cliente?.id ?? null, dueDate, shiftId: turno.id, createdAt: ahora(), lineas };
      ventas.push(v);
      const { lineas: _l, ...sale } = v;
      return json(200, { sale, idempotentReplay: false });
    }
    if (ruta === '/api/sales/search') {
      const v = ventas.find((x) => x.id.startsWith(u.searchParams.get('q') ?? '\u0000'));
      if (!v) return json(404, { error: 'Venta no encontrada' });
      const { lineas, ...sale } = v;
      const c = cartera.find((x) => x.id === v.customerId);
      return json(200, { ...sale, customer: c ? { id: c.id, name: c.name } : null, items: lineas });
    }

    // ── Caja y gastos (server.ts /api/cash-movements) ──
    if (ruta === '/api/cash-movements/balance') {
      if (!turno) return json(200, { balance: 0, balanceUsd: 0, hasOpenShift: false, shiftId: null, esTurnoPropio: false, turnoDe: null });
      return json(200, { balance: efectivo(), balanceUsd: 0, hasOpenShift: true, shiftId: turno.id, esTurnoPropio: turno.propio, turnoDe: turno.propio ? null : 'Otro' });
    }
    if (ruta === '/api/cash-movements' && metodo === 'POST') {
      const centavos = Math.round(Number(body.amount) * 100);
      if (!['IN', 'OUT'].includes(body.type) || typeof body.amount !== 'number' || !(body.amount > 0) || Math.abs(centavos - body.amount * 100) > 1e-6 || !body.category) {
        return json(400, { error: 'Datos inválidos' });
      }
      if (body.currency !== 'NIO') return json(409, { error: 'Solo córdobas', code: 'CASH_MOVEMENT_USD_UNSUPPORTED' });
      if (!(body.type === 'OUT' && ['GASTO_OPERATIVO', 'RETIRO_PERSONAL', 'CAMBIO', 'AJUSTE'].includes(body.category))) {
        return json(422, { error: `La categoría "${body.category}" no está en la lista de movimientos de caja.`, code: 'CASH_MOVEMENT_CATEGORY_UNMAPPED' });
      }
      if (turno && !turno.propio) return json(409, { error: 'No tenés una caja abierta a tu nombre.', code: 'SHIFT_REQUIRED' });
      if (!turno) return json(400, { error: 'No hay caja abierta. Abrí una caja primero.' });
      if (body.amount > efectivo()) return json(400, { error: `Saldo insuficiente. Efectivo disponible: C$${dinero(efectivo())}` });
      const creado = ahora();
      let expenseId = null;
      if (body.category === 'GASTO_OPERATIVO') {
        expenseId = `e${gastos.length + 1}`;
        gastos.push({ id: expenseId, amount: body.amount, createdAt: creado });
      }
      const m = { id: `m${movimientos.length + 1}`, tenantId, shiftId: turno.id, type: body.type, amount: dinero(body.amount), currency: 'NIO', category: body.category, description: String(body.description ?? '').trim(), expenseId, isVoided: false, voidedAt: null, createdAt: creado };
      movimientos.push(m);
      return json(200, { ...m });
    }
    if (ruta === '/api/cash-movements') {
      if (!turno) return json(200, []);
      return json(200, [
        ...movimientos.map((m) => ({ ...m, origen: 'MOVIMIENTO' })),
        ...ventas.filter((v) => v.paymentMethod === 'CASH' && v.shiftId === turno.id).map((v) => ({ id: `venta:${v.id}`, saleId: v.id, shiftId: turno.id, type: 'IN', amount: Number(v.total), currency: 'NIO', category: 'VENTA_EFECTIVO', description: `Venta #${v.invoiceNumber}`, isVoided: false, createdAt: v.createdAt, origen: 'VENTA' })),
      ]);
    }

    // ── Reportes del día ──
    const delDia = ventas.filter((v) => v.status !== 'VOIDED');
    if (ruta === '/api/reports/sales/transactions') {
      const page = Number(u.searchParams.get('page') ?? 1);
      const pageSize = Number(u.searchParams.get('pageSize') ?? 50);
      if (pageSize > 100) return json(400, { error: 'pageSize inválido' });
      const items = delDia.slice((page - 1) * pageSize, page * pageSize).map((v) => ({ id: v.id, invoice: `${v.invoiceSeries}-${String(v.invoiceNumber).padStart(6, '0')}`, createdAt: v.createdAt, businessDate: DIA, customer: { id: v.customerId, name: cartera.find((c) => c.id === v.customerId)?.name ?? 'Cliente General' }, paymentMethod: v.paymentMethod, total: v.total, status: v.status }));
      return json(200, { page, pageSize, total: delDia.length, totalPages: Math.ceil(delDia.length / pageSize), items });
    }
    if (ruta === '/api/reports/sales') {
      const total = delDia.reduce((s, v) => s + Number(v.total), 0);
      const metodos = [...new Set(delDia.map((v) => v.paymentMethod))];
      return json(200, {
        summary: { grossSales: dinero(total), netSales: dinero(total), transactionCount: delDia.length, averageTicket: delDia.length ? dinero(total / delDia.length) : '0.00' },
        paymentMethods: metodos.map((m) => ({ method: m, label: { CASH: 'Efectivo', CREDIT: 'Crédito' }[m] ?? m, transactionCount: delDia.filter((v) => v.paymentMethod === m).length, grossSales: dinero(delDia.filter((v) => v.paymentMethod === m).reduce((s, v) => s + Number(v.total), 0)) })),
        products: [],
      });
    }
    if (ruta === '/api/reports/expenses') {
      const total = gastos.reduce((s, g) => s + Number(g.amount), 0);
      return json(200, { totalExpenses: Math.round(total * 100) / 100, count: gastos.length, byCategory: gastos.length ? { OPERATIONAL: total } : {} });
    }
    if (ruta === '/api/credits/debtors') {
      return json(200, ventas.filter((v) => v.paymentMethod === 'CREDIT' && Number(v.balance) > 0).map((v) => ({ id: v.id, customerName: cartera.find((c) => c.id === v.customerId)?.name ?? 'Cliente General', date: v.createdAt, dueDate: v.dueDate, total: Number(v.total), balance: Number(v.balance), status: 'CREDIT_PENDING', payments: [] })));
    }
    return json(404, { error: 'no existe' });
  };

  const transport = async (url, init = {}) => {
    const u = new URL(url);
    const metodo = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    const clave = `${metodo} ${u.pathname}`;
    llamadas.push({ metodo, ruta: u.pathname + u.search, clave, body });
    if (init.headers?.Authorization !== `Bearer ${SESION_087.token}`) return json(401, { error: 'sin token' });
    const falla = fallas[clave];
    if (falla?.lanzar) throw new TypeError(falla.lanzar);
    if (falla?.status) return json(falla.status, { error: falla.error ?? 'Error interno' });
    const res = atender(metodo, u, body);
    if (!alterar[clave] || !res.ok) return res;
    const cuerpo = alterar[clave](await res.json());
    return json(200, cuerpo);
  };

  /** Anula un gasto como Nortex: marca el movimiento y asienta un Expense compensatorio en negativo. */
  const anularGasto = (id) => {
    const m = movimientos.find((x) => x.id === id);
    m.isVoided = true;
    m.voidedAt = ahora();
    gastos.push({ id: `e${gastos.length + 1}`, amount: -Number(m.amount), createdAt: m.voidedAt });
  };

  const escrituras = () => llamadas.filter((l) => l.metodo !== 'GET' && l.clave !== 'POST /api/quotations');
  return { transport, llamadas, escrituras, catalogo, cartera, ventas, movimientos, gastos, cotizaciones, fallas, alterar, anularGasto, efectivo, turno: () => turno, cerrarCaja: () => { turno = null; } };
}
