#!/usr/bin/env node
// Línea de comandos del asistente contra el tenant Demo de Nortex.
//
//   node scripts/asistente.mjs "¿Cuánto vendí hoy?"
//   node scripts/asistente.mjs            # interactivo: escriba y Enter; «sí» confirma
//   > foto /ruta/factura.jpg              # alta por foto de una factura de compra
//
// Nortex: la API con la sesión del Demo (credencial fuera del repo, nunca se
// imprime). Cada escritura pide «sí» y pasa por el candado Demo
// (NORTEX_DEMO_TENANT_ID para fijar también el ID del tenant).
// Códigos de salida: 0 ok · 1 error al escribir/verificar en Nortex · 2 falta
// configuración, credencial o no es el Demo · 3 BLOQUEO de la Meta Model API
// (el error exacto se imprime) · 4 corte de presupuesto.

import { createInterface } from 'node:readline';

import { Asistente } from '../src/asistente.js';
import { atenderLinea, puertoDemoPerezoso } from '../src/cli.js';
import { EmberClient } from '../src/ember-client.js';
import { REGISTRO_GASTO_PATH, RESUMEN_GASTO_PATH, escribirResumenGasto } from '../src/gasto.js';

const ember = new EmberClient({ tracePath: REGISTRO_GASTO_PATH });
const refrescarResumen = () => escribirResumenGasto(REGISTRO_GASTO_PATH, RESUMEN_GASTO_PATH, ember.budgetCapUsd);
const asistente = new Asistente({ ember, nortex: puertoDemoPerezoso({ env: process.env }), alGastar: refrescarResumen });

async function atender(frase) {
  const r = await atenderLinea(asistente, frase);
  for (const l of r.salida) console.log(l);
  for (const l of r.errores) console.error(l);
  if (r.exitCode !== undefined) process.exitCode = r.exitCode;
  return r.seguir;
}

const frases = process.argv.slice(2);
if (frases.length > 0) {
  for (const frase of frases) {
    if (!(await atender(frase))) break;
  }
} else {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const linea of rl) {
    if (linea.trim() === '') continue;
    if (!(await atender(linea))) break;
  }
  rl.close();
}
refrescarResumen();
