// Devolución del juez del 032 (bloqueantes A y B), reproducciones Y1, Y2 e Y4
// convertidas en pruebas del repo, tal como el juez las corrió: guía de la
// primera venta contra el adaptador HTTP real (src/nortex-api.js) con un
// Nortex HTTP falso, o contra el puerto en memoria.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { GuiaPrimeraVenta } from '../src/guia.js';
import { puertoNortexApi } from '../src/nortex-api.js';
import { nortexFalso, nortexHttpConLogin } from './fakes.js';

// ── Bloqueante B — sin existencia comprobable no hay venta ─────────────────

test('Y4: la relectura previa a vender no trae la existencia -> no escribe y dice el motivo', async () => {
  const n = nortexFalso({ productos: [{ id: 'p1', nombre: 'Jabón', precio: 18, stock: 10, unidad: 'unidad' }] });
  const g = new GuiaPrimeraVenta({ nortex: n, productos: [{ id: 'p1' }], env: {} });
  await g.iniciar();
  await g.responder('1');
  await g.responder('2');
  const leer = n.leerProducto;
  n.leerProducto = async (id) => ({ ...(await leer(id)), stock: undefined });
  const r = await g.responder('sí');
  assert.equal(n.ventas.length, 0, 'Escribió aunque no pudo leer la existencia antes de vender');
  assert.deepEqual(n.escrituras, []);
  assert.equal(n.productos[0].stock, 10);
  assert.doesNotMatch(r.texto, /NaN|undefined|null/, 'un dato que falta se dice, no se muestra crudo');
  assert.match(r.texto, /no inform[oó] la existencia/i);
  assert.match(r.texto, /No registré la venta/);
  assert.notEqual(g.paso, 'revisar', 'no se escribió nada: no hay venta que revisar');
});

for (const ausente of [null, '', 'diez']) {
  test(`Y4 variante: existencia ${JSON.stringify(ausente)} en la relectura previa -> no escribe`, async () => {
    const n = nortexFalso({ productos: [{ id: 'p1', nombre: 'Jabón', precio: 18, stock: 10, unidad: 'unidad' }] });
    const g = new GuiaPrimeraVenta({ nortex: n, productos: [{ id: 'p1' }], env: {} });
    await g.iniciar();
    await g.responder('1');
    await g.responder('2');
    n.productos[0].stock = ausente;
    const r = await g.responder('sí');
    assert.equal(n.ventas.length, 0);
    assert.deepEqual(n.escrituras, []);
    assert.match(r.texto, /No registré la venta/);
  });
}
