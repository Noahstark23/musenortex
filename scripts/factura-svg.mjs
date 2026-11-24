#!/usr/bin/env node
// Dibuja la factura sintética (fixtures/factura-sintetica.json) como SVG, para
// convertirla en la «foto» del alta.
//
//   node scripts/factura-svg.mjs > /tmp/factura.svg
//   qlmanage -t -s 1100 -o /tmp /tmp/factura.svg   # macOS: SVG -> PNG

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const f = JSON.parse(readFileSync(join(raiz, 'fixtures', 'factura-sintetica.json'), 'utf8'));

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const c$ = (n) => `C$ ${Number(n).toFixed(2)}`;

const ancho = 1100;
const filaAlto = 44;
const y0 = 250;
const alto = ancho; // cuadrada: qlmanage recorta a cuadrado
const col = { cant: 40, und: 120, desc: 220, costo: 560, pvp: 725, importe: 1065 };

const filas = f.renglones
  .map((r, i) => {
    const y = y0 + filaAlto * (i + 1);
    return [
      `<text x="${col.cant}" y="${y}">${r.cantidad}</text>`,
      `<text x="${col.und}" y="${y}">${esc(r.unidad)}</text>`,
      `<text x="${col.desc}" y="${y}">${esc(r.nombre)}</text>`,
      `<text x="${col.costo}" y="${y}">${c$(r.costo)}</text>`,
      `<text x="${col.pvp}" y="${y}">${c$(r.precio)}</text>`,
      `<text x="${col.importe}" y="${y}" text-anchor="end">${c$(r.cantidad * r.costo)}</text>`,
    ].join('');
  })
  .join('\n');

process.stdout.write(`<svg xmlns="http://www.w3.org/2000/svg" width="${ancho}" height="${alto}" viewBox="0 0 ${ancho} ${alto}">
<rect width="100%" height="100%" fill="#fbfaf5"/>
<g font-family="Helvetica, Arial, sans-serif" font-size="22" fill="#1d1d1d">
<text x="40" y="70" font-size="34" font-weight="bold">${esc(f.proveedor)}</text>
<text x="40" y="110">FACTURA DE COMPRA N.º ${esc(f.numero)} · Fecha ${esc(f.fecha)}</text>
<text x="40" y="150" font-size="18" fill="#666">Documento sintético para pruebas. Sin validez fiscal.</text>
<g font-weight="bold">
<text x="${col.cant}" y="${y0}">Cant.</text><text x="${col.und}" y="${y0}">Unidad</text><text x="${col.desc}" y="${y0}">Descripción</text>
<text x="${col.costo}" y="${y0}">Costo unit.</text><text x="${col.pvp}" y="${y0}">P. venta sug.</text><text x="${col.importe}" y="${y0}" text-anchor="end">Importe</text>
</g>
<line x1="30" y1="${y0 + 12}" x2="${ancho - 30}" y2="${y0 + 12}" stroke="#1d1d1d"/>
${filas}
</g>
</svg>
`);
