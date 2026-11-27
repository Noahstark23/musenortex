import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as toolsModule from '../src/tools.js';
import { TOOLS, getTool, requiresConfirmation, toolDefinitions } from '../src/tools.js';

const READS = ['ventas_de_hoy', 'stock_bajo', 'productos_top'];
const ACTIONS = ['agregar_producto', 'registrar_venta', 'registrar_gasto', 'anotar_fiado', 'configurar_negocio_alta'];

test('herramientas: el registro expone exactamente las 7 del brief más el gasto del 087', () => {
  assert.equal(Array.isArray(TOOLS), true);
  assert.deepEqual(TOOLS.map((t) => t.name).sort(), [...READS, ...ACTIONS].sort());
});

test('herramientas: se pueden buscar por nombre', () => {
  for (const name of [...READS, ...ACTIONS]) assert.equal(getTool(name)?.name, name);
  assert.equal(getTool('no_existe'), undefined);
  assert.throws(() => requiresConfirmation('no_existe'));
});

test('herramientas: las lecturas son read y no piden confirmación', () => {
  for (const name of READS) {
    const tool = getTool(name);
    assert.equal(tool.kind, 'read');
    assert.equal(tool.requiresConfirmation, false);
    assert.equal('targetTenant' in tool, false);
  }
});

test('herramientas: las acciones piden confirmación y apuntan solo al tenant Demo', () => {
  for (const name of ACTIONS) {
    const tool = getTool(name);
    assert.equal(tool.kind, 'action');
    assert.equal(tool.requiresConfirmation, true);
    assert.equal(tool.targetTenant, 'demo');
    assert.equal(requiresConfirmation(name), true);
  }
});

test('herramientas: cada definición tiene formato de función con JSON Schema', () => {
  const defs = toolDefinitions();
  assert.equal(defs.length, 8);
  for (const tool of TOOLS) {
    const def = tool.definition;
    assert.equal(def.type, 'function');
    assert.equal(def.function.name, tool.name);
    assert.ok(def.function.description.length > 20, `${tool.name}: descripción`);
    assert.equal(def.function.parameters.type, 'object');
    assert.equal(typeof def.function.parameters.properties, 'object');
    for (const required of def.function.parameters.required ?? []) {
      assert.ok(required in def.function.parameters.properties, `${tool.name}: required «${required}» existe`);
    }
    // Serializable tal cual para el campo `tools` de chat completions.
    assert.deepEqual(JSON.parse(JSON.stringify(def)), def);
  }
});

test('herramientas: el alta asistida lleva datos del negocio + primeros productos', () => {
  const params = getTool('configurar_negocio_alta').definition.function.parameters;
  assert.deepEqual(params.required, ['negocio', 'productos']);
  assert.equal(params.properties.negocio.type, 'object');
  assert.equal(params.properties.productos.type, 'array');
  assert.deepEqual(params.properties.productos.items.required, ['nombre', 'precio']);
});

test('herramientas: solo esquemas — ningún ejecutor en el esqueleto', () => {
  for (const tool of TOOLS) {
    for (const value of Object.values(tool)) assert.notEqual(typeof value, 'function');
  }
  assert.deepEqual(Object.keys(toolsModule).sort(), ['TOOLS', 'getTool', 'requiresConfirmation', 'toolDefinitions']);
});
