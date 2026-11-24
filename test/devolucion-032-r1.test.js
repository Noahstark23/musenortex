// Devolución del juez, ronda 1 del 032: una unidad que Nortex no informa en
// la relectura no puede contar como «unidad». Si el dueño confirmó una unidad
// y Nortex ya no la dice, es un dato que falta: se dice, no se da por bueno.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ejecutar } from '../src/ejecutores.js';
import { GuiaPrimeraVenta } from '../src/guia.js';
import { nortexFalso } from './fakes.js';

const AUSENTES = [null, undefined, ''];

for (const ausente of AUSENTES) {
  const etiqueta = JSON.stringify(ausente) ?? 'undefined';

  test(`X1 alta: unidad confirmada que falta en la relectura (${etiqueta}) -> VerificacionFallida, no «Listo»`, async () => {
    const nortex = nortexFalso();
    const leer = nortex.leerProducto;
    nortex.leerProducto = async (id) => ({ ...(await leer(id)), unidad: ausente });
    await assert.rejects(
      () => ejecutar('agregar_producto', { nombre: 'Jabón', precio: 18, stock_inicial: 20, costo: 15, unidad: 'unidad' }, nortex, {}),
      { name: 'VerificacionFallida' },
    );
  });

  test(`X2 guía: la unidad desaparece antes del «sí» (${etiqueta}) -> no cobra ni descuenta, y lo dice`, async () => {
    const nortex = nortexFalso({ productos: [{ id: 'p1', nombre: 'Jabón', precio: 18, stock: 10, unidad: 'unidad' }] });
    const g = new GuiaPrimeraVenta({ nortex, productos: [{ id: 'p1' }], env: {} });
    await g.iniciar();
    await g.responder('1');
    await g.responder('2');
    nortex.productos[0].unidad = ausente;
    const r = await g.responder('sí');
    assert.equal(nortex.ventas.length, 0, 'cobró sin poder comprobar la unidad confirmada');
    assert.equal(nortex.productos[0].stock, 10);
    assert.match(r.texto, /no informa la unidad/);
    assert.match(r.texto, /No registré la venta/);
  });

  test(`X3 ejecutor: venta con unidad confirmada «libra» y Nortex sin unidad (${etiqueta}) -> no escribe`, async () => {
    const nortex = nortexFalso({ productos: [{ id: 'p1', nombre: 'Frijol', precio: 26, stock: 10, unidad: ausente }] });
    await assert.rejects(
      () => ejecutar('registrar_venta', { items: [{ producto: 'Frijol', productoId: 'p1', cantidad: 2, precio: 26, unidad: 'libra' }] }, nortex, {}),
      { name: 'ArgumentosInvalidos', message: /no informa la unidad/ },
    );
    assert.equal(nortex.ventas.length, 0);
    assert.equal(nortex.productos[0].stock, 10);
  });
}

// Controles: lo que ya andaba sigue andando.

test('X control: producto sin unidad al proponer y sin unidad al «sí» se vende como se mostró', async () => {
  const nortex = nortexFalso({ productos: [{ id: 'p1', nombre: 'Jabón', precio: 18, stock: 10 }] });
  const g = new GuiaPrimeraVenta({ nortex, productos: [{ id: 'p1' }], env: {} });
  await g.iniciar();
  await g.responder('1');
  await g.responder('2');
  const r = await g.responder('sí');
  assert.equal(r.guia, 'hecho', r.texto);
  assert.equal(nortex.ventas[0].total, 36);
});

test('X control: producto sin unidad al proponer que pasa a «libra» antes del «sí» no se cobra sin otra confirmación', async () => {
  const nortex = nortexFalso({ productos: [{ id: 'p1', nombre: 'Frijol', precio: 26, stock: 10 }] });
  const g = new GuiaPrimeraVenta({ nortex, productos: [{ id: 'p1' }], env: {} });
  await g.iniciar();
  await g.responder('1');
  await g.responder('2');
  nortex.productos[0].unidad = 'libra';
  const r = await g.responder('sí');
  assert.equal(nortex.ventas.length, 0);
  assert.equal(g.paso, 'confirmar');
  assert.match(r.texto, /libra/);
});
