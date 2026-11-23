// Registro de gasto de la Meta Model API, dentro del repo.
//
// - `registro-gasto.jsonl`: la traza cruda. Una línea por llamada, escrita por
//   el cliente medido (src/ember-client.js). De ahí sale el acumulado y el corte.
// - `registro-gasto.md`: resumen legible, regenerado desde la traza.
//
// Las rutas se resuelven contra la raíz del repo (no contra el directorio de
// trabajo), para que no existan dos registros según desde dónde se corra.

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_BUDGET_CAP_USD, readTrace, unitsToUsd, usdToUnits } from './budget.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const REGISTRO_GASTO_PATH = join(REPO_ROOT, 'registro-gasto.jsonl');
export const RESUMEN_GASTO_PATH = join(REPO_ROOT, 'registro-gasto.md');

function usd(n) {
  return `US$${n.toFixed(6)}`;
}

function celda(texto) {
  return String(texto ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ');
}

/** Arma el resumen legible (Markdown) a partir de las líneas de la traza. */
export function renderResumenGasto(entries, capUsd = DEFAULT_BUDGET_CAP_USD) {
  const totalUnits = entries.reduce((s, e) => s + usdToUnits(e.cost_usd), 0);
  const total = unitsToUsd(totalUnits);
  const tokensIn = entries.reduce((s, e) => s + (e.tokens_in ?? 0), 0);
  const tokensOut = entries.reduce((s, e) => s + (e.tokens_out ?? 0), 0);
  const restante = Math.max(0, capUsd - total);

  const lines = [
    '# Registro de gasto — Meta Model API',
    '',
    'Generado desde `registro-gasto.jsonl` (una línea por llamada). No editar a mano.',
    '',
    `- Llamadas registradas: **${entries.length}**`,
    `- Tokens de entrada / salida: **${tokensIn}** / **${tokensOut}**`,
    `- Gasto acumulado: **${usd(total)}**`,
    `- Corte: **US$${capUsd.toFixed(2)}** · margen restante: **${usd(restante)}**`,
    `- Estado: **${total >= capUsd ? 'CORTE ALCANZADO: el asistente se detiene' : 'dentro del presupuesto'}**`,
    '',
  ];

  if (entries.length === 0) {
    lines.push('Todavía no se hizo ninguna llamada a la Meta Model API.', '');
    return lines.join('\n');
  }

  lines.push(
    '| # | Hora (UTC) | Modelo | Prompt resumido | Tokens entrada | Tokens salida | Costo | Acumulado |',
    '| ---: | --- | --- | --- | ---: | ---: | ---: | ---: |',
  );
  entries.forEach((e, i) => {
    const estimado = e.usage_estimated ? ' (estimado)' : '';
    lines.push(
      `| ${i + 1} | ${celda(e.ts)} | ${celda(e.model)} | ${celda(e.prompt_summary)} | ${e.tokens_in} | ${e.tokens_out} | ${usd(e.cost_usd)}${estimado} | ${usd(e.total_usd)} |`,
    );
  });
  lines.push('');
  return lines.join('\n');
}

/** Regenera el resumen legible desde la traza en disco. Devuelve el texto escrito. */
export function escribirResumenGasto(
  tracePath = REGISTRO_GASTO_PATH,
  resumenPath = RESUMEN_GASTO_PATH,
  capUsd = DEFAULT_BUDGET_CAP_USD,
) {
  const texto = renderResumenGasto(readTrace(tracePath), capUsd);
  writeFileSync(resumenPath, texto, 'utf8');
  return texto;
}
