import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ArgumentosInvalidos, VerificacionFallida, cordobas, describirAccion, ejecutar } from '../src/ejecutores.js';
import { RutaEscrituraNoDisponible, TenantNoEsDemo, assertDemo, puertoSinRuta } from '../src/nortex-demo.js';
import { nortexFalso } from './fakes.js';

const ENV = {}; // sin NORTEX_DEMO_TENANT: se espera «Pulpería La Demo»

test('ejecutores: cordobas formatea con dos decimales', () => {
  assert.equal(cordobas(25), 'C$25.00');
  assert.equal(cordobas(1234.5), 'C$1,234.50');
});

test('agregar_producto: crea en el Demo y confirma releyendo', async () => {
  const nortex = nortexFalso();
  const r = await ejecutar('agregar_producto', { nombre: 'Gaseosa Roja 500ml', precio: 25, stock_inicial: 24 }, nortex, ENV);
  assert.deepEqual(nortex.escrituras, ['crearProducto']);
  assert.deepEqual(r.datos, { id: 'p1', nombre: 'Gaseosa Roja 500ml', precio: 25, stock: 24, unidad: 'unidad' });
  assert.equal(r.mensaje, 'Listo. Gaseosa Roja 500ml quedó a C$25.00 con 24 unidades (ID p1).');
});

test('agregar_producto: si la relectura no coincide, lanza VerificacionFallida', async () => {
  const nortex = nortexFalso();
  const real = nortex.leerProducto;
  nortex.leerProducto = async (id) => ({ ...(await real(id)), precio: 20 });
  await assert.rejects(
    ejecutar('agregar_producto', { nombre: 'Jabón', precio: 25, stock_inicial: 3 }, nortex, ENV),
    VerificacionFallida,
  );
});

test('agregar_producto: si el producto no aparece al releer, lanza VerificacionFallida', async () => {
  const nortex = nortexFalso();
  nortex.leerProducto = async () => null;
  await assert.rejects(ejecutar('agregar_producto', { nombre: 'Jabón', precio: 25, stock_inicial: 3 }, nortex, ENV), VerificacionFallida);
});

test('agregar_producto: si la relectura trae OTRO ID, lanza VerificacionFallida', async () => {
  const nortex = nortexFalso();
  const real = nortex.leerProducto;
  nortex.leerProducto = async (id) => ({ ...(await real(id)), id: 'otro' });
  await assert.rejects(ejecutar('agregar_producto', { nombre: 'Jabón', precio: 25, stock_inicial: 3 }, nortex, ENV), VerificacionFallida);
});

test('agregar_producto: no duplica un producto que ya existe con el mismo nombre', async () => {
  const nortex = nortexFalso({ productos: [{ id: 'p9', nombre: 'Jabón', precio: 18, stock: 4 }] });
  await assert.rejects(
    ejecutar('agregar_producto', { nombre: 'jabón', precio: 25, stock_inicial: 3 }, nortex, ENV),
    (err) => err instanceof ArgumentosInvalidos && /Ya existe Jabón \(ID p9/.test(err.message),
  );
  assert.deepEqual(nortex.escrituras, []);
});

test('agregar_producto: pasa costo y unidad, y habla en la unidad del producto', async () => {
  const nortex = nortexFalso();
  const r = await ejecutar('agregar_producto', { nombre: 'Arroz', precio: 18, stock_inicial: 20, costo: 15, unidad: 'libra' }, nortex, ENV);
  assert.equal(nortex.productos[0].costo, 15);
  assert.equal(r.mensaje, 'Listo. Arroz quedó a C$18.00 con 20 libras (ID p1).');
  assert.equal(
    describirAccion('agregar_producto', { nombre: 'Arroz', precio: 18, stock_inicial: 20, unidad: 'libra' }),
    'Voy a agregar Arroz a C$18.00 con 20 libras. ¿Confirma? (sí/no)',
  );
});

test('registrar_venta: si el stock no baja al releer, lanza VerificacionFallida', async () => {
  const nortex = nortexFalso({ productos: [{ id: 'p1', nombre: 'Jabón', precio: 18, stock: 4 }] });
  const real = nortex.registrarVenta;
  nortex.registrarVenta = async (d) => {
    const v = await real(d);
    nortex.productos[0].stock = 4; // la venta «quedó» pero el inventario no se movió
    return v;
  };
  await assert.rejects(
    ejecutar('registrar_venta', { items: [{ producto: 'Jabón', cantidad: 1 }], forma_pago: 'efectivo' }, nortex, ENV),
    VerificacionFallida,
  );
});

test('agregar_producto: argumentos inválidos no tocan Nortex', async () => {
  const nortex = nortexFalso();
  await assert.rejects(ejecutar('agregar_producto', { nombre: ' ', precio: 25, stock_inicial: 3 }, nortex, ENV), ArgumentosInvalidos);
  // Sin cantidad no se asume cero.
  await assert.rejects(ejecutar('agregar_producto', { nombre: 'Jabón', precio: 25 }, nortex, ENV), ArgumentosInvalidos);
  await assert.rejects(ejecutar('agregar_producto', { nombre: 'Jabón', precio: 0 }, nortex, ENV), ArgumentosInvalidos);
  await assert.rejects(ejecutar('agregar_producto', { nombre: 'Jabón', precio: '25' }, nortex, ENV), ArgumentosInvalidos);
  assert.deepEqual(nortex.escrituras, []);
});

test('registrar_venta: registra con número de factura y total al precio de lista', async () => {
  const nortex = nortexFalso();
  await ejecutar('agregar_producto', { nombre: 'Gaseosa Roja 500ml', precio: 25, stock_inicial: 24 }, nortex, ENV);
  const r = await ejecutar(
    'registrar_venta',
    { items: [{ producto: 'gaseosa roja 500ml', cantidad: 3 }], forma_pago: 'efectivo' },
    nortex,
    ENV,
  );
  assert.equal(r.datos.numeroFactura, 'F-0001');
  assert.equal(r.datos.total, 75);
  assert.equal(r.mensaje, 'Listo. Venta registrada: factura F-0001 por C$75.00.');
  assert.equal(nortex.productos[0].stock, 21);
});

test('registrar_venta: producto inexistente o sin existencias no registra nada', async () => {
  const nortex = nortexFalso();
  await ejecutar('agregar_producto', { nombre: 'Jabón', precio: 10, stock_inicial: 2 }, nortex, ENV);
  await assert.rejects(
    ejecutar('registrar_venta', { items: [{ producto: 'Pan', cantidad: 1 }], forma_pago: 'efectivo' }, nortex, ENV),
    ArgumentosInvalidos,
  );
  await assert.rejects(
    ejecutar('registrar_venta', { items: [{ producto: 'Jabón', cantidad: 3 }], forma_pago: 'efectivo' }, nortex, ENV),
    ArgumentosInvalidos,
  );
  assert.deepEqual(nortex.escrituras, ['crearProducto']);
});

test('registrar_venta: sin número de factura o con total distinto, lanza VerificacionFallida', async () => {
  const nortex = nortexFalso();
  await ejecutar('agregar_producto', { nombre: 'Jabón', precio: 10, stock_inicial: 5 }, nortex, ENV);
  const venta = { items: [{ producto: 'Jabón', cantidad: 2 }], forma_pago: 'efectivo' };
  nortex.registrarVenta = async () => ({ total: 20 });
  await assert.rejects(ejecutar('registrar_venta', venta, nortex, ENV), VerificacionFallida);
  nortex.registrarVenta = async () => ({ numeroFactura: 'F-9', total: 23 });
  await assert.rejects(ejecutar('registrar_venta', venta, nortex, ENV), VerificacionFallida);
});

test('anotar_fiado: anota y confirma releyendo', async () => {
  const nortex = nortexFalso();
  const r = await ejecutar('anotar_fiado', { cliente: 'Cliente Sintético Uno', monto: 150 }, nortex, ENV);
  assert.deepEqual(nortex.escrituras, ['anotarFiado']);
  assert.deepEqual(r.datos, { id: 'f1', cliente: 'Cliente Sintético Uno', monto: 150 });
  assert.equal(r.mensaje, 'Listo. Fiado de C$150.00 anotado a Cliente Sintético Uno.');
});

test('anotar_fiado: si la relectura no coincide, lanza VerificacionFallida', async () => {
  const nortex = nortexFalso();
  nortex.leerFiado = async () => ({ id: 'f1', cliente: 'Cliente Sintético Uno', monto: 15 });
  await assert.rejects(
    ejecutar('anotar_fiado', { cliente: 'Cliente Sintético Uno', monto: 150 }, nortex, ENV),
    VerificacionFallida,
  );
});

test('ventas_de_hoy: devuelve el total real, incluida la venta recién registrada', async () => {
  const nortex = nortexFalso({ ventasPrevias: [{ numeroFactura: 'F-0001', total: 110 }] });
  await ejecutar('agregar_producto', { nombre: 'Jabón', precio: 10, stock_inicial: 5 }, nortex, ENV);
  await ejecutar('registrar_venta', { items: [{ producto: 'Jabón', cantidad: 2 }], forma_pago: 'efectivo' }, nortex, ENV);
  const r = await ejecutar('ventas_de_hoy', {}, nortex, ENV);
  assert.deepEqual(r.datos, { total: 130, cantidad: 2 });
  assert.equal(r.mensaje, 'Hoy lleva C$130.00 en 2 ventas.');
});

test('candado Demo: un tenant que no es el Demo no recibe NINGUNA escritura', async () => {
  for (const nombre of ['Pulpería de un cliente real', 'Demo', null]) {
    const nortex = nortexFalso({ nombre });
    await assert.rejects(ejecutar('agregar_producto', { nombre: 'Jabón', precio: 10, stock_inicial: 3 }, nortex, ENV), TenantNoEsDemo);
    await assert.rejects(
      ejecutar('registrar_venta', { items: [{ producto: 'Jabón', cantidad: 1 }], forma_pago: 'efectivo' }, nortex, ENV),
      TenantNoEsDemo,
    );
    await assert.rejects(ejecutar('anotar_fiado', { cliente: 'X', monto: 5 }, nortex, ENV), TenantNoEsDemo);
    assert.deepEqual(nortex.escrituras, []);
  }
});

test('candado Demo: si identidad() falla, falla cerrado; el nombre esperado es configurable', async () => {
  const roto = nortexFalso();
  roto.identidad = async () => {
    throw new Error('sin red');
  };
  await assert.rejects(assertDemo(roto, ENV), TenantNoEsDemo);
  assert.equal(await assertDemo(nortexFalso({ nombre: 'Demo Dos' }), { NORTEX_DEMO_TENANT: 'demo dos' }), 'Demo Dos');
});

test('puerto sin ruta: toda operación falla cerrado con RutaEscrituraNoDisponible', async () => {
  const nortex = puertoSinRuta();
  await assert.rejects(nortex.crearProducto({}), RutaEscrituraNoDisponible);
  await assert.rejects(ejecutar('ventas_de_hoy', {}, nortex, ENV), RutaEscrituraNoDisponible);
  // En una escritura, el candado corta antes (no sabe quién es el tenant).
  await assert.rejects(ejecutar('anotar_fiado', { cliente: 'X', monto: 5 }, nortex, ENV), TenantNoEsDemo);
});

test('describirAccion: arma la pregunta de confirmación de cada acción', () => {
  assert.equal(
    describirAccion('agregar_producto', { nombre: 'Jabón', precio: 10, stock_inicial: 5 }),
    'Voy a agregar Jabón a C$10.00 con 5 unidades. ¿Confirma? (sí/no)',
  );
  assert.equal(
    describirAccion('registrar_venta', { items: [{ producto: 'Jabón', cantidad: 2 }] }),
    'Voy a registrar una venta de 2 Jabón, pago en efectivo. ¿Confirma? (sí/no)',
  );
  assert.equal(
    describirAccion('anotar_fiado', { cliente: 'Cliente Uno', monto: 150 }),
    'Voy a anotar un fiado de C$150.00 a Cliente Uno. ¿Confirma? (sí/no)',
  );
  assert.throws(() => describirAccion('configurar_negocio_alta', {}), ArgumentosInvalidos);
});
