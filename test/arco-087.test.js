// Trabajo 087 — el arco completo: gasto, fiado real y resumen del día entero.
//
// Todo corre con el asistente y el adaptador REALES (src/asistente.js,
// src/ejecutores.js, src/nortex-api.js) sobre un Nortex HTTP falso que modela
// las rutas reales (test/fakes-087.js). Vara: lo guardado = lo confirmado,
// campo por campo; sin respaldo comprobable no hay escritura; nada se da por
// hecho sin releer; un fallo no se disfraza de «Listo».

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Asistente, HERRAMIENTAS_ACTIVAS } from '../src/asistente.js';
import * as ejecutores from '../src/ejecutores.js';
import { EmberClient } from '../src/ember-client.js';
import { puertoNortexApi } from '../src/nortex-api.js';
import { getTool } from '../src/tools.js';
import { emberConGuion } from './fakes.js';
import { AHORA_087, SESION_087, nortexHttp087 } from './fakes-087.js';
import { FAKE_KEY, tempTracePath } from './helpers.js';

// Por espacio de nombres: sobre un código sin `preparar` cada prueba falla por lo suyo, no el archivo entero.
const { ejecutar } = ejecutores;
const preparar = (...a) => ejecutores.preparar(...a);
const ENV = { NORTEX_DEMO_TENANT_ID: 't-demo' };
const JABON = { name: 'Jabón Azul', price: 35, stock: 12 };
const DONA_ANA = { name: 'Doña Ana', creditLimit: '500', currentDebt: '36' };

function armar(t, pasos, opciones = {}) {
  const h = nortexHttp087({ productos: [JABON], clientes: [DONA_ANA], ...opciones });
  const nortex = puertoNortexApi(SESION_087, { transport: h.transport, ahora: AHORA_087 });
  const { transport, calls } = emberConGuion(pasos);
  const ember = new EmberClient({ transport, env: { META_MODEL_API_KEY: FAKE_KEY }, tracePath: tempTracePath(t) });
  const asistente = new Asistente({ ember, nortex, env: ENV });
  return { h, nortex, asistente, calls };
}

const gasto = (args) => ({ tool: 'registrar_gasto', args });
const fiado = (args) => ({ tool: 'anotar_fiado', args });
const FIADO_ANA = { cliente: 'doña ana', items: [{ producto: 'Jabón Azul', cantidad: 2 }] };

// ── Herramientas ───────────────────────────────────────────────────────────

test('087 herramientas: el gasto existe como acción con confirmación y va entre las activas', () => {
  const g = getTool('registrar_gasto');
  assert.equal(g?.kind, 'action');
  assert.equal(g.requiresConfirmation, true);
  assert.equal(g.targetTenant, 'demo');
  assert.deepEqual(g.definition.function.parameters.required, ['concepto', 'monto']);
  assert.ok(HERRAMIENTAS_ACTIVAS.includes('registrar_gasto'));
  // El fiado ya no es un monto suelto: es cliente + productos (venta al crédito).
  assert.deepEqual(getTool('anotar_fiado').definition.function.parameters.required, ['cliente', 'items']);
});

// ── 1. Gasto ───────────────────────────────────────────────────────────────

test('087 gasto: propone con el efectivo de la caja, no escribe sin «sí» y guarda exactamente lo confirmado', async (t) => {
  const { h, asistente } = armar(t, [gasto({ concepto: 'hielo para las gaseosas', monto: 50 })]);
  let r = await asistente.decir('Gasté 50 córdobas en hielo para las gaseosas');
  assert.equal(r.texto, 'Voy a registrar un gasto de C$50.00 por «hielo para las gaseosas», pagado con el efectivo de la caja (hay C$500.00). ¿Confirma? (sí/no)');
  assert.deepEqual(r.pendiente, { nombre: 'registrar_gasto', args: { concepto: 'hielo para las gaseosas', monto: 50, efectivo: 500 } });
  assert.deepEqual(h.escrituras(), [], 'nada se escribe antes del sí');

  r = await asistente.decir('sí');
  assert.equal(r.texto, 'Listo. Gasto de C$50.00 por «hielo para las gaseosas» registrado (ID m1). En caja quedan C$450.00.');
  // Lo mandado a la ruta real, campo por campo.
  assert.deepEqual(h.escrituras().map((l) => [l.clave, l.body]), [
    ['POST /api/cash-movements', { type: 'OUT', amount: 50, currency: 'NIO', category: 'GASTO_OPERATIVO', description: 'hielo para las gaseosas' }],
  ]);
  // Lo guardado = lo confirmado, y quedó enlazado al gasto (Expense) y fuera de la caja.
  assert.deepEqual(r.datos, { id: 'm1', gastoId: 'e1', concepto: 'hielo para las gaseosas', monto: 50, turnoId: 's1', efectivoAntes: 500, efectivoDespues: 450 });
  assert.equal(h.movimientos.length, 1);
  assert.equal(h.gastos.length, 1);
  // La relectura pasó por el listado de movimientos y por el saldo, después de escribir.
  const claves = h.llamadas.map((l) => l.clave);
  const post = claves.indexOf('POST /api/cash-movements');
  assert.ok(claves.indexOf('GET /api/cash-movements', post) > post);
  assert.ok(claves.lastIndexOf('GET /api/cash-movements/balance') > post);
});

test('087 gasto: un «sí» repetido no registra el gasto dos veces', async (t) => {
  const { h, asistente } = armar(t, [gasto({ concepto: 'hielo', monto: 50 }), { content: '¿Sí qué?' }]);
  await asistente.decir('Gasté 50 en hielo');
  await asistente.decir('sí');
  await asistente.decir('sí');
  assert.equal(h.movimientos.length, 1);
});

test('087 gasto: «sí, pero …» y «no» no escriben nada', async (t) => {
  const { h, asistente } = armar(t, [gasto({ concepto: 'hielo', monto: 50 }), { content: 'Dígame el gasto de nuevo.' }, gasto({ concepto: 'hielo', monto: 50 })]);
  await asistente.decir('Gasté 50 en hielo');
  await asistente.decir('sí, pero fueron 60');
  await asistente.decir('Gasté 50 en hielo');
  const r = await asistente.decir('no');
  assert.match(r.texto, /Cancelado/);
  assert.deepEqual(h.escrituras(), []);
});

test('087 gasto: monto inválido (cero, negativo, texto, tres decimales, sin monto) no propone ni escribe', async (t) => {
  for (const monto of [0, -5, '50', 10.005, undefined, null, Number.NaN]) {
    const { h, asistente } = armar(t, [gasto({ concepto: 'hielo', monto })]);
    const r = await asistente.decir('Anotá un gasto de hielo');
    assert.match(r.texto, /«monto» debe ser/, `monto ${String(monto)}`);
    assert.equal(r.pendiente, undefined);
    assert.equal(asistente.pendiente, null);
    assert.deepEqual(h.escrituras(), []);
    // Un «sí» detrás tampoco escribe: no quedó nada pendiente.
    assert.equal(h.movimientos.length, 0);
  }
});

test('087 gasto: sin concepto no propone ni escribe', async (t) => {
  for (const concepto of ['', '   ', undefined, 7, 'x'.repeat(301)]) {
    const { h, asistente } = armar(t, [gasto({ concepto, monto: 50 })]);
    const r = await asistente.decir('Gasté 50');
    assert.match(r.texto, /concepto/);
    assert.equal(asistente.pendiente, null);
    assert.deepEqual(h.escrituras(), []);
  }
});

test('087 gasto: sin respaldo en caja no hay escritura (cerrada, ajena, no alcanza, saldo sin informar)', async (t) => {
  const casos = [
    [{ turno: null }, /La caja está cerrada/],
    [{ turno: { id: 's9', propio: false, fondo: 500 } }, /es de otro usuario/],
    [{ turno: { id: 's1', propio: true, fondo: 40 } }, /En caja hay C\$40\.00 y el gasto es de C\$50\.00: no alcanza/],
    [{ alterar: { 'GET /api/cash-movements/balance': (b) => ({ ...b, balance: null }) } }, /no informó cuánto efectivo hay en caja/],
    [{ alterar: { 'GET /api/cash-movements/balance': (b) => ({ ...b, balance: true }) } }, /no informó cuánto efectivo hay en caja/],
  ];
  for (const [opciones, mensaje] of casos) {
    const { h, asistente, nortex } = armar(t, [gasto({ concepto: 'hielo', monto: 50 })], opciones);
    const r = await asistente.decir('Gasté 50 en hielo');
    assert.match(r.texto, mensaje);
    assert.match(r.texto, /No registré el gasto\.$/);
    assert.equal(asistente.pendiente, null);
    // Y por el ejecutor directo (sin pasar por la propuesta) tampoco escribe.
    await assert.rejects(ejecutar('registrar_gasto', { concepto: 'hielo', monto: 50 }, nortex, ENV), { name: 'ArgumentosInvalidos' });
    assert.deepEqual(h.escrituras(), []);
  }
});

test('087 gasto: si la caja ya no alcanza al momento del «sí», no escribe', async (t) => {
  const { h, asistente } = armar(t, [gasto({ concepto: 'hielo', monto: 50 })]);
  await asistente.decir('Gasté 50 en hielo');
  h.turno().fondo = 10; // alguien sacó efectivo entre la propuesta y el sí
  const r = await asistente.decir('sí');
  assert.match(r.texto, /En caja hay C\$10\.00 y el gasto es de C\$50\.00: no alcanza\. No registré el gasto\./);
  assert.deepEqual(h.escrituras(), []);
});

test('087 gasto: ruta caída (503 o sin red) no dice «Listo», no reintenta y avisa que no sabe si quedó', async (t) => {
  for (const falla of [{ status: 503 }, { lanzar: 'fetch failed' }]) {
    const { h, asistente } = armar(t, [gasto({ concepto: 'hielo', monto: 50 })], { fallas: { 'POST /api/cash-movements': falla } });
    await asistente.decir('Gasté 50 en hielo');
    await assert.rejects(asistente.decir('sí'), (err) => {
      assert.equal(err.name, 'EscrituraSinConfirmar');
      assert.match(err.message, /No sé si quedó guardado: revise los movimientos de caja antes de repetirlo/);
      return true;
    });
    assert.equal(h.escrituras().length, 1, 'un solo intento, sin reintento');
    assert.equal(asistente.pendiente, null, 'no queda nada pendiente que un «sí» pueda repetir');
  }
});

test('087 gasto: un rechazo de Nortex (4xx) sube tal cual y no se guarda nada', async (t) => {
  const { h, asistente } = armar(t, [gasto({ concepto: 'hielo', monto: 50 })], { fallas: { 'POST /api/cash-movements': { status: 422, error: 'La categoría no está en la lista' } } });
  await asistente.decir('Gasté 50 en hielo');
  await assert.rejects(asistente.decir('sí'), (err) => err.name === 'NortexHttpError' && err.status === 422);
  assert.equal(h.movimientos.length, 0);
});

test('087 gasto: la caída de la lectura previa (saldo de caja) tampoco deja escribir', async (t) => {
  const { h, asistente } = armar(t, [gasto({ concepto: 'hielo', monto: 50 })], { fallas: { 'GET /api/cash-movements/balance': { status: 500 } } });
  await assert.rejects(asistente.decir('Gasté 50 en hielo'), { name: 'NortexHttpError' });
  assert.equal(asistente.pendiente, null);
  assert.deepEqual(h.escrituras(), []);
});

test('087 gasto: si lo releído no es lo confirmado (monto, concepto, sin Expense, anulado, ausente) lanza VerificacionFallida', async (t) => {
  const cambiar = (f) => ({ alterar: { 'GET /api/cash-movements': (lista) => lista.map((m) => (m.id === 'm1' ? f(m) : m)).filter(Boolean) } });
  const casos = [
    cambiar((m) => ({ ...m, amount: '5.00' })),
    cambiar((m) => ({ ...m, amount: null })),
    cambiar((m) => ({ ...m, description: 'otra cosa' })),
    cambiar((m) => ({ ...m, expenseId: null })),
    cambiar((m) => ({ ...m, isVoided: true })),
    cambiar((m) => ({ ...m, category: 'RETIRO_PERSONAL' })),
    cambiar((m) => ({ ...m, type: 'IN' })),
    cambiar(() => null),
    { alterar: { 'POST /api/cash-movements': () => ({}) } }, // Nortex no devuelve el ID
  ];
  for (const opciones of casos) {
    const { asistente } = armar(t, [gasto({ concepto: 'hielo', monto: 50 })], opciones);
    await asistente.decir('Gasté 50 en hielo');
    await assert.rejects(asistente.decir('sí'), (err) => ['VerificacionFallida', 'EscrituraSinConfirmar'].includes(err.name) && !/Listo/.test(err.message));
  }
});

test('087 gasto: si la caja no bajó por el monto del gasto, no dice «Listo»', async (t) => {
  let lecturas = 0;
  const { asistente } = armar(t, [gasto({ concepto: 'hielo', monto: 50 })], {
    // 1.ª propuesta, 2.ª antes de escribir; la 3.ª (después) sigue en 500.
    alterar: { 'GET /api/cash-movements/balance': (b) => ((lecturas += 1) >= 3 ? { ...b, balance: 500 } : b) },
  });
  await asistente.decir('Gasté 50 en hielo');
  await assert.rejects(asistente.decir('sí'), { name: 'VerificacionFallida', message: /la caja no bajó de C\$500\.00 a C\$450\.00/ });
});

test('087 gasto: candado Demo — un tenant que no es el Demo no recibe el gasto', async (t) => {
  for (const opciones of [{ negocio: 'Pulpería de un cliente real' }, { tenantId: 't-ajeno' }]) {
    const { h, nortex } = armar(t, [], opciones);
    await assert.rejects(ejecutar('registrar_gasto', { concepto: 'hielo', monto: 50 }, nortex, ENV), { name: 'TenantNoEsDemo' });
    assert.deepEqual(h.escrituras(), []);
  }
});

// ── 2. Fiado real (venta al crédito) ───────────────────────────────────────

test('087 fiado: propone con precio, total y deuda leídos de Nortex; con el «sí» guarda una venta CREDIT de ese cliente', async (t) => {
  const { h, asistente } = armar(t, [fiado(FIADO_ANA)]);
  let r = await asistente.decir('Fiale 2 jabones azules a doña Ana');
  assert.equal(r.texto, 'Voy a anotar un fiado a Doña Ana: 2 Jabón Azul a C$35.00. Son C$70.00 al crédito. Hoy debe C$36.00 y quedará debiendo C$106.00. ¿Confirma? (sí/no)');
  assert.deepEqual(r.pendiente.args, { cliente: 'Doña Ana', clienteId: 'c1', deuda: 36, items: [{ producto: 'Jabón Azul', cantidad: 2, productoId: 'p1', precio: 35, unidad: 'unidad' }] });
  assert.deepEqual(h.llamadas.filter((l) => l.metodo !== 'GET'), [], 'ni proforma ni venta antes del sí');

  r = await asistente.decir('sí');
  assert.equal(r.texto, 'Listo. Fiado anotado a Doña Ana: factura A-100 por C$70.00. Ahora debe C$106.00.');
  // Lo mandado a la ruta real: venta al crédito, con el cliente y la línea fijada por la proforma.
  assert.deepEqual(h.escrituras().map((l) => [l.clave, l.body]), [
    ['POST /api/sales', { items: [{ id: 'p1', quantity: 2, quotationItemId: 'q1-1' }], paymentMethod: 'CREDIT', customerId: 'c1' }],
  ]);
  // Lo guardado, releído: crédito pendiente por el total, del cliente, y su deuda subió 70.
  const v = h.ventas[0];
  assert.deepEqual([v.paymentMethod, v.status, v.total, v.balance, v.customerId], ['CREDIT', 'CREDIT_PENDING', '70.00', '70.00', 'c1']);
  assert.equal(h.cartera[0].currentDebt, '106');
  assert.equal(h.catalogo[0].stock, 10);
  assert.deepEqual(
    { id: r.datos.id, total: r.datos.total, saldo: r.datos.saldo, cliente: r.datos.cliente, deudaAntes: r.datos.deudaAntes, deudaDespues: r.datos.deudaDespues },
    { id: 'v1', total: 70, saldo: 70, cliente: { id: 'c1', nombre: 'Doña Ana' }, deudaAntes: 36, deudaDespues: 106 },
  );
  // Releyó la venta y el cliente DESPUÉS de escribir.
  const claves = h.llamadas.map((l) => l.clave);
  const post = claves.indexOf('POST /api/sales');
  assert.ok(claves.indexOf('GET /api/sales/search', post) > post);
  assert.ok(claves.indexOf('GET /api/customers', post) > post);
});

test('087 fiado: cliente inexistente — no propone, no cotiza, no escribe', async (t) => {
  const { h, asistente, nortex } = armar(t, [fiado({ ...FIADO_ANA, cliente: 'Don Nadie' })]);
  const r = await asistente.decir('Fiale 2 jabones a Don Nadie');
  assert.equal(r.texto, 'No encontré al cliente «Don Nadie» en Nortex. Para fiarle primero hay que crearlo en Clientes con su límite de crédito. No anoté el fiado.');
  assert.equal(asistente.pendiente, null);
  await assert.rejects(ejecutar('anotar_fiado', { ...FIADO_ANA, cliente: 'Don Nadie' }, nortex, ENV), { name: 'ArgumentosInvalidos' });
  assert.deepEqual(h.llamadas.filter((l) => l.metodo !== 'GET'), []);
  assert.equal(h.cartera.length, 1, 'tampoco inventa el cliente');
});

test('087 fiado: un nombre parecido no alcanza (búsqueda exacta), dos iguales es ambiguo, bloqueado no fía', async (t) => {
  const casos = [
    [{ clientes: [{ ...DONA_ANA, name: 'Doña Ana María' }] }, /No encontré al cliente «doña ana»/],
    [{ clientes: [DONA_ANA, { ...DONA_ANA, name: 'DOÑA ANA' }] }, /Hay 2 clientes llamados «doña ana»\. Dígame cuál/],
    [{ clientes: [{ ...DONA_ANA, isBlocked: true }] }, /Doña Ana está bloqueado para crédito/],
    [{ clientes: [{ ...DONA_ANA, currentDebt: null }] }, /no informó la deuda o el límite de crédito de Doña Ana/],
    [{ clientes: [{ ...DONA_ANA, creditLimit: undefined }] }, /no informó la deuda o el límite de crédito de Doña Ana/],
  ];
  for (const [opciones, mensaje] of casos) {
    const { h, asistente } = armar(t, [fiado(FIADO_ANA)], opciones);
    const r = await asistente.decir('Fiale 2 jabones a doña Ana');
    assert.match(r.texto, mensaje);
    assert.match(r.texto, /No anoté el fiado\.$/);
    assert.equal(asistente.pendiente, null);
    assert.deepEqual(h.llamadas.filter((l) => l.metodo !== 'GET'), []);
  }
});

test('087 fiado: sin crédito disponible no fía (límite cero o que no alcanza)', async (t) => {
  for (const [cliente, mensaje] of [
    [{ ...DONA_ANA, creditLimit: '0', currentDebt: '0' }, /le quedan C\$0\.00 de crédito \(límite C\$0\.00, debe C\$0\.00\) y este fiado es de C\$70\.00/],
    [{ ...DONA_ANA, creditLimit: '100', currentDebt: '36' }, /le quedan C\$64\.00 de crédito \(límite C\$100\.00, debe C\$36\.00\) y este fiado es de C\$70\.00/],
  ]) {
    const { h, asistente } = armar(t, [fiado(FIADO_ANA)], { clientes: [cliente] });
    const r = await asistente.decir('Fiale 2 jabones a doña Ana');
    assert.match(r.texto, mensaje);
    assert.deepEqual(h.llamadas.filter((l) => l.metodo !== 'GET'), []);
  }
});

test('087 fiado: monto/cantidad inválidos o sin producto no proponen ni escriben', async (t) => {
  for (const args of [
    { cliente: 'Doña Ana', monto: 50 }, // «fiale 50 córdobas»: sin producto no hay fiado en Nortex
    { cliente: 'Doña Ana', items: [] },
    { cliente: 'Doña Ana', items: [{ producto: 'Jabón Azul', cantidad: 0 }] },
    { cliente: 'Doña Ana', items: [{ producto: 'Jabón Azul', cantidad: -1 }] },
    { cliente: 'Doña Ana', items: [{ producto: 'Jabón Azul', cantidad: '2' }] },
    { cliente: '', items: [{ producto: 'Jabón Azul', cantidad: 2 }] },
  ]) {
    const { h, asistente } = armar(t, [fiado(args)]);
    const r = await asistente.decir('Fiale a doña Ana');
    assert.equal(asistente.pendiente, null, JSON.stringify(args));
    assert.doesNotMatch(r.texto, /Listo|¿Confirma/);
    assert.deepEqual(h.llamadas.filter((l) => l.metodo !== 'GET'), []);
  }
});

test('087 fiado: producto inexistente o sin existencia suficiente no fía', async (t) => {
  for (const [items, mensaje] of [
    [[{ producto: 'Jabón Verde', cantidad: 1 }], /No encontré el producto «Jabón Verde»\. No anoté el fiado\./],
    [[{ producto: 'Jabón Azul', cantidad: 13 }], /Solo hay 12 de Jabón Azul\. No anoté el fiado\./],
  ]) {
    const { h, asistente } = armar(t, [fiado({ cliente: 'Doña Ana', items })]);
    const r = await asistente.decir('Fiale a doña Ana');
    assert.match(r.texto, mensaje);
    assert.deepEqual(h.llamadas.filter((l) => l.metodo !== 'GET'), []);
  }
});

test('087 fiado: si la deuda o el precio cambian entre la propuesta y el «sí», no escribe y lo dice', async (t) => {
  let a = armar(t, [fiado(FIADO_ANA)]);
  await a.asistente.decir('Fiale 2 jabones a doña Ana');
  a.h.cartera[0].currentDebt = '80';
  let r = await a.asistente.decir('sí');
  assert.equal(r.texto, 'Doña Ana debía C$36.00 cuando se lo propuse y ahora debe C$80.00. No anoté el fiado.');
  assert.deepEqual(a.h.escrituras(), []);

  a = armar(t, [fiado(FIADO_ANA)]);
  await a.asistente.decir('Fiale 2 jabones a doña Ana');
  a.h.catalogo[0].price = 40;
  r = await a.asistente.decir('sí');
  assert.match(r.texto, /Jabón Azul cambió en Nortex desde que se lo propuse: el precio pasó de C\$35\.00 a C\$40\.00\. No anoté el fiado\./);
  assert.deepEqual(a.h.escrituras(), []);
  assert.equal(a.h.cartera[0].currentDebt, '36');
});

test('087 fiado: ruta caída al guardar (503 o sin red) no dice «Listo» ni reintenta', async (t) => {
  for (const falla of [{ status: 503 }, { lanzar: 'fetch failed' }]) {
    const { h, asistente } = armar(t, [fiado(FIADO_ANA)], { fallas: { 'POST /api/sales': falla } });
    await asistente.decir('Fiale 2 jabones a doña Ana');
    await assert.rejects(asistente.decir('sí'), (err) => err.name === 'EscrituraSinConfirmar' && /No sé si quedó guardado: revise la cuenta del cliente/.test(err.message));
    assert.equal(h.escrituras().length, 1);
    assert.equal(asistente.pendiente, null);
  }
});

test('087 fiado: ruta caída al leer el cliente no deja proponer; un rechazo de Nortex (402) no se disfraza', async (t) => {
  let a = armar(t, [fiado(FIADO_ANA)], { fallas: { 'GET /api/customers': { status: 500 } } });
  await assert.rejects(a.asistente.decir('Fiale 2 jabones a doña Ana'), { name: 'NortexHttpError' });
  assert.equal(a.asistente.pendiente, null);
  assert.deepEqual(a.h.llamadas.filter((l) => l.metodo !== 'GET'), []);

  a = armar(t, [fiado(FIADO_ANA)], { fallas: { 'POST /api/sales': { status: 402, error: 'Excede limite de credito. Disponible: C$0' } } });
  await a.asistente.decir('Fiale 2 jabones a doña Ana');
  await assert.rejects(a.asistente.decir('sí'), (err) => err.name === 'NortexHttpError' && err.status === 402 && /Excede limite de credito/.test(err.message));
  assert.equal(a.h.ventas.length, 0);
  assert.equal(a.h.cartera[0].currentDebt, '36');
});

test('087 fiado: si la venta releída no es el fiado confirmado, lanza VerificacionFallida', async (t) => {
  const venta = (f) => ({ alterar: { 'GET /api/sales/search': f } });
  const casos = [
    venta((v) => ({ ...v, paymentMethod: 'CASH' })),
    venta((v) => ({ ...v, status: 'COMPLETED' })),
    venta((v) => ({ ...v, balance: '0.00' })),
    venta((v) => ({ ...v, balance: null })),
    venta((v) => ({ ...v, total: '35.00' })),
    venta((v) => ({ ...v, customerId: 'c-otro', customer: { id: 'c-otro', name: 'Otro' } })),
    venta((v) => ({ ...v, items: v.items.map((l) => ({ ...l, quantity: '1' })) })),
    venta((v) => ({ ...v, items: v.items.map((l) => ({ ...l, priceAtSale: '30.00' })) })),
    venta((v) => ({ ...v, items: [] })),
    { fallas: { 'GET /api/sales/search': { status: 404 } } },
  ];
  for (const opciones of casos) {
    const { asistente } = armar(t, [fiado(FIADO_ANA)], opciones);
    await asistente.decir('Fiale 2 jabones a doña Ana');
    await assert.rejects(asistente.decir('sí'), { name: 'VerificacionFallida', message: /al releerlo del Demo no coincide/ });
  }
});

test('087 fiado: si la deuda del cliente no subió por el fiado, no dice «Listo»', async (t) => {
  let lecturas = 0;
  const { asistente } = armar(t, [fiado(FIADO_ANA)], {
    // 1.ª propuesta, 2.ª antes de escribir; la 3.ª (después) sigue en 36.
    alterar: { 'GET /api/customers': (c) => ((lecturas += 1) >= 3 ? { ...c, customers: c.customers.map((x) => ({ ...x, currentDebt: '36' })) } : c) },
  });
  await asistente.decir('Fiale 2 jabones a doña Ana');
  await assert.rejects(asistente.decir('sí'), { name: 'VerificacionFallida', message: /la deuda de Doña Ana no pasó de C\$36\.00 a C\$106\.00/ });
});

test('087 fiado: candado Demo y adaptador — otro tenant no recibe nada; «credito» sin cliente no sale a la red', async (t) => {
  for (const opciones of [{ negocio: 'Pulpería de un cliente real' }, { tenantId: 't-ajeno' }]) {
    const { h, nortex } = armar(t, [], opciones);
    await assert.rejects(ejecutar('anotar_fiado', FIADO_ANA, nortex, ENV), { name: 'TenantNoEsDemo' });
    assert.deepEqual(h.llamadas.filter((l) => l.metodo !== 'GET'), []);
  }
  const { h, nortex } = armar(t, []);
  await assert.rejects(nortex.registrarVenta({ items: [{ productoId: 'p1', cantidad: 1 }], formaPago: 'credito' }), { name: 'RutaEscrituraNoDisponible' });
  assert.deepEqual(h.llamadas, []);
});

test('087 fiado: preparar() solo lee', async (t) => {
  const { h, nortex } = armar(t, []);
  await preparar('anotar_fiado', FIADO_ANA, nortex);
  await preparar('registrar_gasto', { concepto: 'hielo', monto: 5 }, nortex);
  assert.ok(h.llamadas.length > 0);
  assert.ok(h.llamadas.every((l) => l.metodo === 'GET'));
});

// ── 3. Resumen completo del día ────────────────────────────────────────────

const PREVIAS = [{ total: '110.00' }, { total: '25.50' }];

test('087 resumen: trae ventas, gastos, fiado y caja de Nortex, y cuadra contra los registros (incluidos los efectos recién hechos)', async (t) => {
  const { h, asistente } = armar(t, [
    { tool: 'registrar_venta', args: { items: [{ producto: 'Jabón Azul', cantidad: 3 }], forma_pago: 'efectivo' } },
    gasto({ concepto: 'hielo', monto: 50 }),
    fiado(FIADO_ANA),
    { tool: 'ventas_de_hoy', args: {} },
  ], { ventasPrevias: PREVIAS });
  await asistente.decir('Vendí 3 jabones azules');
  await asistente.decir('sí');
  await asistente.decir('Gasté 50 en hielo');
  await asistente.decir('sí');
  await asistente.decir('Fiale 2 jabones a doña Ana');
  await asistente.decir('sí');
  const antes = h.llamadas.length;
  const r = await asistente.decir('¿Cómo me fue hoy?');
  assert.equal(r.herramienta, 'ventas_de_hoy');
  assert.equal(r.texto, [
    'Hoy lleva C$310.50 en 4 ventas.', // 110 + 25.50 + 105 + 70
    'Gastos de hoy: C$50.00 en 1 gasto.',
    'Fiado de hoy: C$70.00 en 1 fiado (ya contado en las ventas); de eso le deben todavía C$70.00.',
    'En total le deben C$70.00 en 1 fiado pendiente.',
    'En caja hay C$690.50 en efectivo.', // 500 + 110 + 25.50 + 105 − 50
    'Cuadra con los registros de Nortex: 4 ventas, 1 asiento de gasto y 1 fiado de hoy.',
  ].join('\n'));
  const d = r.datos;
  assert.deepEqual([d.total, d.cantidad, d.cuadra, d.fecha], [310.5, 4, true, '2026-11-27']);
  assert.deepEqual([d.gastos.total, d.gastos.cantidad, d.gastos.registros.map((g) => [g.id, g.monto, g.concepto])], [50, 1, [['m1', 50, 'hielo']]]);
  assert.deepEqual([d.fiado.total, d.fiado.cantidad, d.fiado.porCobrar, d.fiado.registros.map((f) => [f.id, f.total, f.cliente])], [70, 1, 70, [['v4', 70, 'Doña Ana']]]);
  assert.deepEqual(d.caja, { abierta: true, efectivo: 690.5, turnoId: 's1' });
  // Cada número sale de registros reales: la suma de las ventas una por una es el total.
  assert.equal(d.ventas.registros.reduce((s, v) => s + v.total, 0), 310.5);
  // Es una lectura: no escribe nada.
  assert.ok(h.llamadas.slice(antes).every((l) => l.metodo === 'GET'));
  assert.deepEqual(
    [...new Set(h.llamadas.slice(antes).map((l) => l.clave))].sort(),
    ['GET /api/cash-movements', 'GET /api/cash-movements/balance', 'GET /api/credits/debtors', 'GET /api/reports/expenses', 'GET /api/reports/sales', 'GET /api/reports/sales/transactions'],
  );
});

test('087 resumen: día sin movimientos — todo en cero, dicho como «ninguno», no como error', async (t) => {
  const { nortex } = armar(t, []);
  const r = await ejecutar('ventas_de_hoy', {}, nortex, ENV);
  assert.equal(r.mensaje, [
    'Hoy lleva C$0.00 en 0 ventas.',
    'Gastos de hoy: ninguno.',
    'Fiado de hoy: ninguno.',
    'Nadie le debe fiado.',
    'En caja hay C$500.00 en efectivo.',
    'Cuadra con los registros de Nortex: 0 ventas, 0 asientos de gasto y 0 fiados de hoy.',
  ].join('\n'));
});

test('087 resumen: lee todas las páginas de ventas del día antes de cuadrar', async (t) => {
  const { h, nortex } = armar(t, [], { ventasPrevias: Array.from({ length: 230 }, () => ({ total: '10.10' })) });
  const r = await ejecutar('ventas_de_hoy', {}, nortex, ENV);
  assert.equal(r.datos.ventas.registros.length, 230);
  assert.match(r.mensaje, /^Hoy lleva C\$2,323\.00 en 230 ventas\./);
  assert.deepEqual(h.llamadas.filter((l) => l.clave === 'GET /api/reports/sales/transactions').map((l) => new URL(`http://x${l.ruta}`).searchParams.get('page')), ['1', '2', '3']);
});

test('087 resumen: un gasto anulado hoy resta, igual que en el reporte de Nortex, y sigue cuadrando', async (t) => {
  const { h, nortex } = armar(t, []);
  await ejecutar('registrar_gasto', { concepto: 'hielo', monto: 50 }, nortex, ENV);
  await ejecutar('registrar_gasto', { concepto: 'bolsas', monto: 20 }, nortex, ENV);
  h.anularGasto('m1');
  const r = await ejecutar('ventas_de_hoy', {}, nortex, ENV);
  assert.match(r.mensaje, /Gastos de hoy: C\$20\.00 en 1 gasto \(ya restadas 1 anulación\)\./);
  assert.match(r.mensaje, /Cuadra con los registros de Nortex: 0 ventas, 3 asientos de gasto y 0 fiados de hoy\./);
  assert.deepEqual([r.datos.gastos.total, r.datos.gastos.cantidad, r.datos.gastos.asientos], [20, 1, 3]);
});

test('087 resumen: los gastos de otros rubros (nómina, compras) se dicen aparte como total de Nortex, sin darlos por verificados', async (t) => {
  const { h, nortex } = armar(t, []);
  await ejecutar('registrar_gasto', { concepto: 'hielo', monto: 50 }, nortex, ENV);
  h.alterar['GET /api/reports/expenses'] = (r) => ({ totalExpenses: 250, count: 2, byCategory: { ...r.byCategory, NOMINA: 200 } });
  const r = await ejecutar('ventas_de_hoy', {}, nortex, ENV);
  assert.match(r.mensaje, /Gastos de hoy: C\$50\.00 en 1 gasto de caja\.\nAdemás Nortex informa C\$200\.00 de NOMINA, que no puedo revisar registro por registro; con eso los gastos de hoy suman C\$250\.00\./);
  assert.deepEqual([r.datos.gastos.total, r.datos.gastos.deCaja, r.datos.gastos.otrosRubros], [250, 50, [{ rubro: 'NOMINA', total: 200 }]]);
  // Si los rubros no suman el total que informa el propio reporte, no hay resumen.
  h.alterar['GET /api/reports/expenses'] = (x) => ({ totalExpenses: 300, count: 2, byCategory: { ...x.byCategory, NOMINA: 200 } });
  await assert.rejects(ejecutar('ventas_de_hoy', {}, nortex, ENV), { name: 'VerificacionFallida', message: /total de gastos en centavos: Nortex informa 30000 y los registros dan 25000/ });
});

test('087 resumen: si un agregado no cuadra con sus registros, no hay resumen (ventas, gastos, fiado)', async (t) => {
  const casos = [
    [{ 'GET /api/reports/sales': (r) => ({ ...r, summary: { ...r.summary, grossSales: '999.00' } }) }, /ventas en centavos: Nortex informa 99900 y los registros dan 13550/],
    [{ 'GET /api/reports/sales': (r) => ({ ...r, summary: { ...r.summary, transactionCount: 5 } }) }, /cantidad de ventas: Nortex informa 5 y los registros dan 2/],
    [{ 'GET /api/reports/sales/transactions': (r) => ({ ...r, items: r.items.slice(1) }) }, /cantidad de ventas: Nortex informa 2 y los registros dan 1/],
    [{ 'GET /api/reports/expenses': (r) => ({ ...r, totalExpenses: 75 }) }, /total de gastos en centavos: Nortex informa 7500 y los registros dan 5000/],
    [{ 'GET /api/reports/expenses': (r) => ({ ...r, totalExpenses: 75, byCategory: { OPERATIONAL: 75 } }) }, /gastos de caja en centavos: Nortex informa 7500 y los registros dan 5000/],
    [{ 'GET /api/reports/expenses': (r) => ({ ...r, count: 2 }) }, /asientos de gasto: Nortex informa 2 y los registros dan 1/],
    [{ 'GET /api/cash-movements': () => [] }, /asientos de gasto: Nortex informa 1 y los registros dan 0/],
    [{ 'GET /api/reports/sales': (r) => ({ ...r, paymentMethods: [...r.paymentMethods, { method: 'CREDIT', label: 'Crédito', transactionCount: 1, grossSales: '70.00' }] }) }, /cantidad de fiados: Nortex informa 1 y los registros dan 0/],
  ];
  for (const [alterar, mensaje] of casos) {
    // El día real: dos ventas previas y un gasto de C$50. Recién después se altera lo que informa Nortex.
    const h2 = armar(t, [], { ventasPrevias: PREVIAS });
    await ejecutar('registrar_gasto', { concepto: 'hielo', monto: 50 }, h2.nortex, ENV);
    Object.assign(h2.h.alterar, alterar);
    await assert.rejects(ejecutar('ventas_de_hoy', {}, h2.nortex, ENV), (err) => {
      assert.equal(err.name, 'VerificacionFallida');
      assert.match(err.message, /no cuadra contra los registros de Nortex/);
      assert.match(err.message, mensaje);
      return true;
    });
  }
});

test('087 resumen: un número que falta no se inventa (total, gastos, saldo de caja, monto de una venta o de una deuda)', async (t) => {
  const casos = [
    [{ 'GET /api/reports/sales': (r) => ({ ...r, summary: { ...r.summary, grossSales: null } }) }, /no informó el total de hoy/],
    [{ 'GET /api/reports/sales': (r) => ({ ...r, summary: { ...r.summary, transactionCount: undefined } }) }, /no informó cuántas ventas lleva de hoy/],
    [{ 'GET /api/reports/expenses': () => ({}) }, /no informó los gastos de hoy/],
    [{ 'GET /api/reports/expenses': (r) => ({ ...r, totalExpenses: true }) }, /no informó los gastos de hoy/],
    [{ 'GET /api/reports/expenses': (r) => ({ ...r, byCategory: { NOMINA: null } }) }, /no informó el monto de un rubro de gastos/],
    [{ 'GET /api/cash-movements/balance': (b) => ({ ...b, balance: null }) }, /no informó el efectivo de la caja abierta/],
    [{ 'GET /api/reports/sales/transactions': (r) => ({ ...r, items: r.items.map((v) => ({ ...v, total: null })) }) }, /ventas de hoy sin total/],
    [{ 'GET /api/credits/debtors': () => [{ id: 'vx', customerName: 'X', total: 10, balance: null }] }, /deudas sin saldo/],
  ];
  for (const [alterar, mensaje] of casos) {
    const { nortex } = armar(t, [], { ventasPrevias: PREVIAS, alterar });
    await assert.rejects(ejecutar('ventas_de_hoy', {}, nortex, ENV), { name: 'VerificacionFallida', message: mensaje });
  }
});

test('087 resumen: ruta caída en cualquiera de sus lecturas — no hay resumen a medias', async (t) => {
  for (const clave of ['GET /api/reports/sales', 'GET /api/reports/sales/transactions', 'GET /api/reports/expenses', 'GET /api/cash-movements', 'GET /api/credits/debtors', 'GET /api/cash-movements/balance']) {
    const { asistente } = armar(t, [{ tool: 'ventas_de_hoy', args: {} }], { ventasPrevias: PREVIAS, fallas: { [clave]: { status: 500 } } });
    await assert.rejects(asistente.decir('¿Cómo me fue hoy?'), { name: 'NortexHttpError' }, clave);
  }
});

test('087 resumen: con la caja cerrada lo dice y no inventa efectivo', async (t) => {
  const { h, nortex } = armar(t, [], { ventasPrevias: PREVIAS });
  h.cerrarCaja();
  const r = await ejecutar('ventas_de_hoy', {}, nortex, ENV);
  assert.match(r.mensaje, /La caja está cerrada\./);
  assert.deepEqual(r.datos.caja, { abierta: false });
});

// ── El arco entero ─────────────────────────────────────────────────────────

test('087 arco: alta → venta → gasto → fiado → resumen, cada escritura con su «sí», y el resumen refleja los cuatro efectos', async (t) => {
  const { h, asistente, calls } = armar(t, [
    { tool: 'agregar_producto', args: { nombre: 'Café Molido 087', precio: 40, stock_inicial: 10 } },
    { tool: 'registrar_venta', args: { items: [{ producto: 'Café Molido 087', cantidad: 2 }], forma_pago: 'efectivo' } },
    gasto({ concepto: 'transporte de la mercadería', monto: 30 }),
    fiado({ cliente: 'Doña Ana', items: [{ producto: 'Café Molido 087', cantidad: 1 }] }),
    { tool: 'ventas_de_hoy', args: {} },
  ]);
  let r = await asistente.decir('Agregá Café Molido 087 a 40 córdobas, tengo 10');
  r = await asistente.decir('sí');
  assert.match(r.texto, /^Listo\. Café Molido 087 quedó a C\$40\.00 con 10 unidades/);
  r = await asistente.decir('después'); // la guía de primera venta queda para después
  await asistente.decir('Vendí 2 de Café Molido 087 en efectivo');
  r = await asistente.decir('sí');
  assert.equal(r.texto, 'Listo. Venta registrada: factura A-100 por C$80.00.');
  await asistente.decir('Gasté 30 córdobas en transporte de la mercadería');
  r = await asistente.decir('sí');
  assert.equal(r.texto, 'Listo. Gasto de C$30.00 por «transporte de la mercadería» registrado (ID m1). En caja quedan C$550.00.');
  await asistente.decir('Fiale 1 Café Molido 087 a Doña Ana');
  r = await asistente.decir('sí');
  assert.equal(r.texto, 'Listo. Fiado anotado a Doña Ana: factura A-101 por C$40.00. Ahora debe C$76.00.');
  r = await asistente.decir('Dame el resumen del día');
  assert.equal(r.texto, [
    'Hoy lleva C$120.00 en 2 ventas.',
    'Gastos de hoy: C$30.00 en 1 gasto.',
    'Fiado de hoy: C$40.00 en 1 fiado (ya contado en las ventas); de eso le deben todavía C$40.00.',
    'En total le deben C$40.00 en 1 fiado pendiente.',
    'En caja hay C$550.00 en efectivo.',
    'Cuadra con los registros de Nortex: 2 ventas, 1 asiento de gasto y 1 fiado de hoy.',
  ].join('\n'));
  assert.deepEqual(h.escrituras().map((l) => l.clave), ['POST /api/products', 'POST /api/sales', 'POST /api/cash-movements', 'POST /api/sales']);
  assert.equal(h.catalogo.find((p) => p.name === 'Café Molido 087').stock, 7);
  // Una llamada al modelo por comando; confirmar, ejecutar y releer no llaman al modelo.
  assert.equal(calls.length, 5);
});
