// Dobles de prueba de la ruta de escritura: un Nortex Demo en memoria y un
// transporte falso de Ember que responde con llamadas a herramientas.

/** Puerto de Nortex en memoria. Registra cada escritura en `escrituras`. */
export function nortexFalso({ nombre = 'Pulpería La Demo', id = 't-demo', ventasPrevias = [], cajaAbierta = true, productos: iniciales = [] } = {}) {
  const productos = iniciales.map((p) => ({ ...p }));
  let turno = cajaAbierta ? { id: 's1', abiertoDesde: '2026-11-24T12:00:00.000Z' } : null;
  const fiados = [];
  const ventas = [...ventasPrevias];
  const escrituras = [];
  const mismo = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
  return {
    productos,
    fiados,
    ventas,
    escrituras,
    async identidad() {
      return { nombre, id };
    },
    async crearProducto({ nombre: n, precio, stock_inicial, costo, unidad }) {
      escrituras.push('crearProducto');
      const p = { id: `p${productos.length + 1}`, nombre: n, precio, stock: stock_inicial ?? 0, costo: costo ?? null, unidad: unidad ?? 'unidad' };
      productos.push(p);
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
