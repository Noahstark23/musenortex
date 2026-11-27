// Adaptador HTTP de Nortex y sesión del Demo, con transporte falso: qué se
// manda, qué se lee y que la credencial no se filtre.

import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { LoginDemoFallido, abrirSesionDemo, leerCredenciales, parsearCredenciales } from '../src/demo-sesion.js';
import { ejecutar } from '../src/ejecutores.js';
import { describirResumen } from '../src/guia.js';
import { NortexHttpError, claveNombre, fechaNegocio, puertoNortexApi } from '../src/nortex-api.js';

const TMP = join(dirname(fileURLToPath(import.meta.url)), '.tmp');
const SESION = { base: 'https://nortex.test', token: 'tok-falso' };

const CREDS = `Cuentas demo
----
Cuenta 1 (BLOQUEADA 1h):
  Negocio: Pulpería La Demo
  Email:   vieja@ejemplo.test
  Clave:   clave-vieja

Cuenta 2 (ACTIVA - usar esta):
  Negocio: Pulpería La Demo
  Email:   activa@ejemplo.test
  Clave:   clave-secreta-de-test

Login: https://ejemplo.test/login
`;

/** Nortex HTTP falso con un catálogo en memoria. */
function nortexHttp({ negocio = 'Pulpería La Demo', productos = [] } = {}) {
  const llamadas = [];
  const catalogo = productos.map((p) => ({ ...p }));
  const ventas = [];
  const fotos = [];
  const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const transport = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    llamadas.push({ metodo: init.method ?? 'GET', ruta: u.pathname + u.search, body, auth: init.headers?.Authorization });
    if (init.headers?.Authorization !== `Bearer ${SESION.token}`) return json(401, { error: 'sin token' });
    const ruta = u.pathname;
    if (ruta === '/api/tenant/info') return json(200, { id: 't1', businessName: negocio });
    if (ruta === '/api/products' && init.method === 'POST') {
      if (catalogo.some((p) => p.sku === body.sku)) return json(400, { error: 'SKU duplicado' });
      const p = { id: `c${catalogo.length + 1}`, name: body.name, sku: body.sku, price: body.price, cost: body.cost ?? 0, stock: body.stock, unit: body.unit ?? 'unidad' };
      catalogo.push(p);
      return json(200, p);
    }
    if (ruta === '/api/products') {
      const ids = u.searchParams.get('ids');
      const search = u.searchParams.get('search');
      if (ids) return json(200, catalogo.filter((p) => ids.split(',').includes(p.id)));
      if (search) return json(200, catalogo.filter((p) => claveNombre(p.name).includes(claveNombre(search))));
      return json(200, catalogo);
    }
    if (ruta === '/api/shifts/current') return json(200, { id: 's1', status: 'OPEN', startTime: '2026-09-22T18:53:37.553Z' });
    if (ruta === '/api/quotations' && init.method === 'POST') {
      // Proforma: foto del precio y la unidad del producto al cotizar.
      const items = body.items.map((it, k) => {
        const p = catalogo.find((x) => x.id === it.id);
        return { id: p.id, productId: p.id, quotationItemId: `qi${fotos.length + k + 1}`, unitPriceExact: Number(p.price).toFixed(4), unit: p.unit ?? 'unidad', quantityExact: String(it.quantity) };
      });
      fotos.push(...items);
      return json(200, { id: `q${fotos.length}`, status: 'SENT', items });
    }
    if (ruta === '/api/sales' && init.method === 'POST') {
      let total = 0;
      for (const it of body.items) {
        const p = catalogo.find((x) => x.id === it.id);
        const foto = fotos.find((f) => f.quotationItemId === it.quotationItemId);
        p.stock -= it.quantity;
        total += (foto ? Number(foto.unitPriceExact) : p.price) * it.quantity;
      }
      const v = { id: `v${ventas.length + 1}`, invoiceNumber: 100 + ventas.length, invoiceSeries: null, total: total.toFixed(4), status: 'COMPLETED' };
      ventas.push(v);
      return json(200, v);
    }
    if (ruta === '/api/reports/sales') {
      return json(200, {
        summary: { grossSales: '125.00', netSales: '108.70', transactionCount: 5, averageTicket: '25.00' },
        paymentMethods: [{ method: 'CASH', label: 'Efectivo', transactionCount: 5 }],
        // Como el Nortex real: la lista NO viene ordenada por ventas.
        products: [
          { productId: 'a', productName: 'C397-098364', quantityNet: '1', displayUnit: 'unidad', netSales: '25.00' },
          { productId: 'b', productName: 'Pan (bolsa)', quantityNet: '1', displayUnit: 'unidad', netSales: '25.00' },
          { productId: 'c', productName: 'Sal (bolsa)', quantityNet: '1', displayUnit: 'unidad', netSales: '8.00' },
          { productId: 'x', productName: 'Frijol negro (libra)', quantityNet: '3', displayUnit: 'libra', netSales: '78.00' },
        ],
      });
    }
    return json(404, { error: 'no existe' });
  };
  return { transport, llamadas, catalogo };
}

test('nortex-api: crearProducto manda nombre, SKU propio, precio, costo, existencia y unidad', async () => {
  const h = nortexHttp();
  const n = puertoNortexApi(SESION, { transport: h.transport });
  const { id } = await n.crearProducto({ nombre: 'Frijol negro (libra)', precio: 26, costo: 21, stock_inicial: 25, unidad: 'libra' });
  assert.equal(id, 'c1');
  const post = h.llamadas.find((l) => l.metodo === 'POST');
  assert.equal(post.ruta, '/api/products');
  assert.match(post.body.sku, /^MN-[0-9A-F]{10}$/);
  assert.deepEqual({ ...post.body, sku: undefined }, { name: 'Frijol negro (libra)', sku: undefined, price: 26, stock: 25, cost: 21, unit: 'libra' });
  assert.equal(post.auth, 'Bearer tok-falso');
});

test('nortex-api: leerProducto relee por ID y mapea los campos de Nortex', async () => {
  const h = nortexHttp({ productos: [{ id: 'k9', name: 'Pan', sku: 'X', price: 25, cost: 20, stock: 21, unit: 'unidad' }] });
  const n = puertoNortexApi(SESION, { transport: h.transport });
  assert.deepEqual(await n.leerProducto('k9'), { id: 'k9', nombre: 'Pan', precio: 25, costo: 20, stock: 21, unidad: 'unidad', sku: 'X' });
  assert.equal(h.llamadas[0].ruta, '/api/products?ids=k9');
  assert.equal(await n.leerProducto('nada'), null);
});

test('nortex-api: buscarProducto es por nombre exacto (sin tildes/mayúsculas) y marca ambigüedad', async () => {
  const h = nortexHttp({
    productos: [
      { id: 'a', name: 'Arroz (libra)', price: 18, stock: 92 },
      { id: 'b', name: 'Arroz', price: 17, stock: 5 },
      { id: 'c', name: 'Jabón', price: 18, stock: 1 },
      { id: 'd', name: 'JABON', price: 19, stock: 2 },
    ],
  });
  const n = puertoNortexApi(SESION, { transport: h.transport });
  assert.equal((await n.buscarProducto('arroz')).id, 'b');
  assert.equal(await n.buscarProducto('Arroz precocido'), null);
  const amb = await n.buscarProducto('Jabón');
  assert.deepEqual(amb.ambiguo.map((p) => p.id), ['c', 'd']); // Jabón y JABON son el mismo nombre
  assert.deepEqual((await n.buscarParecidos('arroz precocido')).map((p) => p.nombre), ['Arroz (libra)', 'Arroz']);
});

test('nortex-api: registrarVenta NO manda precio (lo pone Nortex) y devuelve factura y total de Nortex', async () => {
  const h = nortexHttp({ productos: [{ id: 'k1', name: 'Pan', price: 25, stock: 10 }] });
  const n = puertoNortexApi(SESION, { transport: h.transport });
  const v = await n.registrarVenta({ items: [{ productoId: 'k1', nombre: 'Pan', cantidad: 2, precioUnitario: 999 }], formaPago: 'efectivo' });
  const post = h.llamadas.find((l) => l.ruta === '/api/sales');
  assert.deepEqual(post.body, { items: [{ id: 'k1', quantity: 2 }], paymentMethod: 'CASH' });
  assert.deepEqual(v, { id: 'v1', numeroFactura: '100', total: 50, estado: 'COMPLETED' });
});

test('nortex-api: resumenDelDia pide el día de Managua y devuelve los números del reporte', async () => {
  const h = nortexHttp();
  const ahora = () => new Date('2026-11-25T03:00:00Z'); // 21:00 del 24 en Managua
  const n = puertoNortexApi(SESION, { transport: h.transport, ahora });
  const r = await n.resumenDelDia();
  assert.equal(h.llamadas[0].ruta, '/api/reports/sales?startDate=2026-11-24&endDate=2026-11-24');
  assert.deepEqual(r, {
    fecha: '2026-11-24',
    total: 125,
    neto: 108.7,
    cantidad: 5,
    ticketPromedio: 25,
    formasPago: [{ forma: 'Efectivo', ventas: 5 }],
    masVendidos: [
      { nombre: 'Frijol negro (libra)', cantidad: 3, unidad: 'libra', ventas: 78 },
      { nombre: 'C397-098364', cantidad: 1, unidad: 'unidad', ventas: 25 },
      { nombre: 'Pan (bolsa)', cantidad: 1, unidad: 'unidad', ventas: 25 },
    ],
  });
  assert.match(describirResumen(r), /Lo que más vendió: Frijol negro \(libra\) \(3 libras, C\$78\.00\); C397-098364 \(1 unidad, C\$25\.00\); Pan \(bolsa\) \(1 unidad, C\$25\.00\)\./);
  assert.equal(fechaNegocio(new Date('2026-11-24T05:59:00Z')), '2026-11-23');
});

test('nortex-api: un error HTTP sube con el código y el mensaje del servidor, sin el token', async () => {
  const n = puertoNortexApi({ ...SESION, token: 'otro' }, { transport: nortexHttp().transport });
  await assert.rejects(n.identidad(), (err) => err instanceof NortexHttpError && err.status === 401 && !err.message.includes('otro'));
});

test('nortex-api: el fiado sin cliente falla cerrado sin salir a la red (087: la ruta real es la venta CREDIT con cliente)', async () => {
  const h = nortexHttp();
  const n = puertoNortexApi(SESION, { transport: h.transport });
  await assert.rejects(n.registrarVenta({ items: [{ productoId: 'p1', cantidad: 1 }], formaPago: 'credito' }), { name: 'RutaEscrituraNoDisponible' });
  assert.deepEqual(h.llamadas, []);
  assert.equal(n.anotarFiado, undefined, 'ya no existe el método de fiado simulado');
});

test('nortex-api + ejecutores: agregar y vender de punta a punta sobre HTTP falso, con relectura', async () => {
  const h = nortexHttp();
  const n = puertoNortexApi(SESION, { transport: h.transport });
  const alta = await ejecutar('agregar_producto', { nombre: 'Atún en agua 140 g', precio: 50, costo: 41, stock_inicial: 12 }, n, {});
  assert.equal(alta.datos.id, 'c1');
  assert.equal(alta.datos.stock, 12);
  const venta = await ejecutar('registrar_venta', { items: [{ producto: 'Atún en agua 140 g', productoId: 'c1', cantidad: 2 }], forma_pago: 'efectivo' }, n, {});
  assert.equal(venta.datos.numeroFactura, '100');
  assert.equal(venta.datos.total, 100);
  assert.deepEqual(venta.datos.existencias, [{ productoId: 'c1', nombre: 'Atún en agua 140 g', stock: 10 }]);
});

test('nortex-api + candado: si la sesión es de otro negocio, no se manda ningún POST', async () => {
  const h = nortexHttp({ negocio: 'Farmacia de un cliente' });
  const n = puertoNortexApi(SESION, { transport: h.transport });
  await assert.rejects(ejecutar('agregar_producto', { nombre: 'X', precio: 5, stock_inicial: 1 }, n, {}), { name: 'TenantNoEsDemo' });
  assert.equal(h.llamadas.filter((l) => l.metodo !== 'GET').length, 0);
});

test('demo-sesion: toma la cuenta ACTIVA del archivo', () => {
  assert.deepEqual(parsearCredenciales(CREDS), { negocio: 'Pulpería La Demo', email: 'activa@ejemplo.test', clave: 'clave-secreta-de-test' });
  assert.throws(() => parsearCredenciales('Cuenta 1:\n  Email: a\n'), (e) => e.name === 'CredencialDemoInvalida' && !e.message.includes('a\n'));
});

test('demo-sesion: el archivo tiene que ser 600; si no, falla cerrado sin leerlo', (t) => {
  mkdirSync(TMP, { recursive: true });
  const dir = mkdtempSync(join(TMP, 'creds-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ruta = join(dir, 'creds.txt');
  writeFileSync(ruta, CREDS);
  chmodSync(ruta, 0o644);
  assert.throws(() => leerCredenciales({ NORTEX_DEMO_CREDS: ruta }), (e) => e.name === 'CredencialDemoInvalida' && /600/.test(e.message));
  chmodSync(ruta, 0o600);
  assert.equal(leerCredenciales({ NORTEX_DEMO_CREDS: ruta }).email, 'activa@ejemplo.test');
});

test('demo-sesion: un login rechazado NO se reintenta y el error no lleva la clave', async () => {
  let llamadas = 0;
  let enviado;
  const transport = async (_url, init) => {
    llamadas += 1;
    enviado = JSON.parse(init.body);
    return { ok: false, status: 401, json: async () => ({ error: 'Credenciales incorrectas' }) };
  };
  const cred = parsearCredenciales(CREDS);
  await assert.rejects(
    abrirSesionDemo({ env: { NORTEX_API_BASE: 'https://nortex.test' }, transport, credenciales: cred }),
    (e) => e instanceof LoginDemoFallido && e.status === 401 && !e.message.includes(cred.clave) && !e.message.includes(cred.email),
  );
  assert.equal(llamadas, 1);
  assert.deepEqual(enviado, { email: 'activa@ejemplo.test', password: 'clave-secreta-de-test' });
});

test('demo-sesion: login aceptado devuelve token y negocio de Nortex', async () => {
  const transport = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ token: 'jwt', user: { role: 'ADMIN' }, tenant: { id: 't1', businessName: 'Pulpería La Demo' } }),
  });
  const s = await abrirSesionDemo({ env: {}, transport, credenciales: parsearCredenciales(CREDS) });
  assert.deepEqual(s, { base: 'https://somosnortex.com', token: 'jwt', negocio: 'Pulpería La Demo', tenantId: 't1', rol: 'ADMIN', negocioEsperado: 'Pulpería La Demo' });
});
