#!/usr/bin/env node
// Línea de comandos del asistente: una frase por línea (o por argumento).
//
//   node scripts/asistente.mjs "¿Cuánto vendí hoy?"
//   node scripts/asistente.mjs            # interactivo: escriba y Enter; «sí» confirma
//
// Códigos de salida: 0 ok · 2 falta configuración o ruta · 3 BLOQUEO de la
// Meta Model API (el error exacto se imprime) · 4 corte de presupuesto.

import { createInterface } from 'node:readline';

import { Asistente } from '../src/asistente.js';
import { EmberClient, EmberHttpError, MissingApiKey } from '../src/ember-client.js';
import { REGISTRO_GASTO_PATH, RESUMEN_GASTO_PATH, escribirResumenGasto } from '../src/gasto.js';
import { RutaEscrituraNoDisponible, TenantNoEsDemo, puertoSinRuta } from '../src/nortex-demo.js';

const ember = new EmberClient({ tracePath: REGISTRO_GASTO_PATH });
const refrescarResumen = () => escribirResumenGasto(REGISTRO_GASTO_PATH, RESUMEN_GASTO_PATH, ember.budgetCapUsd);

// Mientras no exista una ruta de escritura real contra el Demo, el puerto falla cerrado.
const asistente = new Asistente({ ember, nortex: puertoSinRuta(), alGastar: refrescarResumen });

async function atender(frase) {
  console.log(`> ${frase}`);
  try {
    const r = await asistente.decir(frase);
    console.log(r.texto);
    if (r.detenido) process.exitCode = 4;
    return !r.detenido;
  } catch (err) {
    if (err instanceof EmberHttpError) {
      console.error(`BLOCKED — la Meta Model API rechazó la llamada. Error exacto: ${err.message}`);
      process.exitCode = 3;
    } else if (err instanceof MissingApiKey || err instanceof RutaEscrituraNoDisponible || err instanceof TenantNoEsDemo) {
      console.error(`BLOCKED — ${err.message}`);
      process.exitCode = 2;
    } else {
      throw err;
    }
    return false;
  }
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
}
refrescarResumen();
