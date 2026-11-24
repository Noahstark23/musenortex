// Alta de productos con IA: foto de una factura de compra (o lista de precios)
// -> Muse Ember lee los renglones -> propuesta al dueño -> un «sí» -> cada
// producto se crea en el Demo y se relee por ID.
//
// Regla de confianza: el modelo SOLO transcribe lo que está impreso. No
// calcula márgenes ni inventa precios de venta: si la factura no trae el
// precio de venta de un producto, ese producto NO entra al alta y el
// asistente se lo pregunta al dueño. Lo mismo con la cantidad: si no se leyó,
// no se asume cero; se pregunta.

import { ArgumentosInvalidos, cordobas, ejecutar, plural } from './ejecutores.js';
import { assertDemo } from './nortex-demo.js';

export const MAX_PRODUCTOS_POR_FOTO = 30;
export const MAX_TOKENS_LECTURA = 1500;
export const MIME_ACEPTADOS = ['image/jpeg', 'image/png', 'image/webp'];

export const HERRAMIENTA_LECTURA = Object.freeze({
  type: 'function',
  function: {
    name: 'proponer_productos',
    description: 'Devuelve los productos leídos de la factura o lista, renglón por renglón, con los números tal como están impresos.',
    parameters: {
      type: 'object',
      properties: {
        productos: {
          type: 'array',
          maxItems: MAX_PRODUCTOS_POR_FOTO,
          items: {
            type: 'object',
            properties: {
              nombre: { type: 'string', description: 'Descripción del producto tal como está impresa.' },
              cantidad: { type: 'number', minimum: 0, description: 'Cantidad comprada (existencia que entra).' },
              unidad: { type: 'string', description: 'Unidad impresa (unidad, libra, caja…), si la hay.' },
              costo: { type: 'number', minimum: 0, description: 'Costo unitario de compra impreso.' },
              precio: { type: 'number', minimum: 0, description: 'Precio de VENTA unitario, solo si está impreso (P. venta, PVP, sugerido).' },
            },
            required: ['nombre'],
            additionalProperties: false,
          },
        },
      },
      required: ['productos'],
      additionalProperties: false,
    },
  },
});

export const PROMPT_LECTURA = [
  'Sos el asistente de un negocio que usa Nortex. Te mandan la foto de una factura de compra o una lista de precios.',
  'Leé cada renglón de producto y devolvelo con la herramienta proponer_productos.',
  'Copiá los números EXACTAMENTE como están impresos. No calcules, no redondees y no inventes nada.',
  '«costo» es el precio unitario de compra. «precio» es el precio de VENTA unitario y va SOLO si está impreso (columnas como P. venta, PVP o precio sugerido).',
  '«cantidad» es cuántas unidades entran. Si un dato no se lee con claridad, dejalo afuera de ese renglón.',
  'No incluyas subtotales, impuestos, descuentos ni totales: solo productos.',
].join('\n');

function numeroOpcional(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
}

/**
 * Llama a Ember con la imagen y devuelve los renglones crudos que propuso.
 * @param {object} ember  EmberClient (medido).
 * @param {object} foto   { base64, mime }
 */
export async function leerFoto(ember, { base64, mime }) {
  if (!MIME_ACEPTADOS.includes(mime)) throw new ArgumentosInvalidos(`No puedo leer imágenes ${mime}. Mándeme una foto JPG o PNG.`);
  if (typeof base64 !== 'string' || base64.length === 0) throw new ArgumentosInvalidos('La foto llegó vacía.');
  const { response } = await ember.chat({
    messages: [
      { role: 'system', content: PROMPT_LECTURA },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Foto de factura de compra para dar de alta productos.' },
          { type: 'image_url', image_url: { url: `data:${mime};base64,${base64}` } },
        ],
      },
    ],
    tools: [HERRAMIENTA_LECTURA],
    tool_choice: { type: 'function', function: { name: 'proponer_productos' } },
    max_tokens: MAX_TOKENS_LECTURA,
    temperature: 0,
  });
  const llamada = response?.choices?.[0]?.message?.tool_calls?.find((c) => c?.function?.name === 'proponer_productos');
  if (!llamada) return [];
  let args;
  try {
    const crudo = llamada.function.arguments;
    args = typeof crudo === 'string' ? JSON.parse(crudo || '{}') : (crudo ?? {});
  } catch {
    throw new ArgumentosInvalidos('No le entendí bien la factura. ¿Me manda otra foto, más derecha y con buena luz?');
  }
  return Array.isArray(args.productos) ? args.productos : [];
}

/**
 * Separa lo que se puede dar de alta (tiene nombre, precio de venta y
 * cantidad) de lo que hay que preguntar. No toca Nortex ni el modelo.
 * Cada incompleto lleva `faltan`: ['precio'], ['cantidad'] o los dos.
 */
export function prepararPropuesta(renglones) {
  const listos = [];
  const incompletos = [];
  const descartados = [];
  const vistos = new Set();
  for (const r of (renglones ?? []).slice(0, MAX_PRODUCTOS_POR_FOTO)) {
    const nombre = typeof r?.nombre === 'string' ? r.nombre.trim() : '';
    if (!nombre) {
      descartados.push({ renglon: r, motivo: 'sin nombre' });
      continue;
    }
    const clave = nombre.toLowerCase();
    if (vistos.has(clave)) {
      descartados.push({ renglon: r, motivo: 'repetido en la factura' });
      continue;
    }
    vistos.add(clave);
    const item = itemDeAlta({ nombre, precio: r.precio, cantidad: r.cantidad, costo: r.costo, unidad: r.unidad });
    if (item.faltan) incompletos.push(item);
    else listos.push(item);
  }
  return { listos, incompletos, descartados };
}

/**
 * Arma un producto para el alta con lo que se sabe. Lo que no se sabe NO se
 * rellena: queda en `faltan` para preguntárselo al dueño.
 */
export function itemDeAlta({ nombre, precio, cantidad, costo, unidad }) {
  const item = { nombre: String(nombre).trim() };
  const c = numeroOpcional(cantidad);
  if (c !== undefined) item.stock_inicial = c;
  if (numeroOpcional(costo) !== undefined) item.costo = costo;
  if (typeof unidad === 'string' && unidad.trim()) item.unidad = unidad.trim();
  const p = numeroOpcional(precio);
  if (p !== undefined && p > 0) item.precio = p;
  const faltan = [...(item.precio === undefined ? ['precio'] : []), ...(item.stock_inicial === undefined ? ['cantidad'] : [])];
  return faltan.length ? { ...item, faltan } : item;
}

function unidades(p, n) {
  return p.unidad ? plural(p.unidad, n) : n === 1 ? 'unidad' : 'unidades';
}

function linea(p, i) {
  const cant = p.stock_inicial === undefined ? 'sin cantidad' : `${p.stock_inicial} ${unidades(p, p.stock_inicial)}`;
  const costo = p.costo === undefined ? '' : ` (costo ${cordobas(p.costo)})`;
  const precio = p.precio === undefined ? 'sin precio de venta' : `a ${cordobas(p.precio)}`;
  return `${i + 1}) ${p.nombre}: ${cant}, ${precio}${costo}`;
}

/** La pregunta por el primer dato que le falta a un producto. */
export function preguntaDeAclaracion(item) {
  if (item.faltan?.[0] === 'precio') {
    return `¿A cuánto vende ${item.nombre}?${item.costo === undefined ? '' : ` (le costó ${cordobas(item.costo)})`} Dígame el precio, o «saltar».`;
  }
  return `¿Cuántas ${unidades(item, 2)} de ${item.nombre} entran? Dígame la cantidad, o «saltar».`;
}

/** Texto de la propuesta que ve el dueño antes de su «sí». */
export function describirPropuesta({ listos, incompletos = [] }, { encabezado } = {}) {
  if (listos.length === 0 && incompletos.length === 0) {
    return 'No encontré productos en la foto. ¿Me manda otra, más derecha y con buena luz?';
  }
  const partes = [];
  if (listos.length > 0) {
    partes.push(
      encabezado ?? `Encontré ${listos.length} ${listos.length === 1 ? 'producto' : 'productos'} para agregar:`,
      ...listos.map(linea),
    );
  }
  if (incompletos.length > 0) {
    const uno = incompletos.length === 1;
    partes.push(
      ...(partes.length ? [''] : []),
      `A ${uno ? 'este le falta' : 'estos les falta'} un dato, así que no ${uno ? 'lo agrego' : 'los agrego'} todavía. Se lo pregunto${listos.length > 0 ? ' después de su «sí»' : ''}:`,
      ...incompletos.map((p, i) => `- ${linea(p, i).replace(/^\d+\) /, '')}`),
    );
  }
  if (listos.length > 0) {
    partes.push('', `¿Agrego ${listos.length === 1 ? 'este producto' : `estos ${listos.length} productos`} con su existencia? (sí/no)`);
  }
  return partes.join('\n');
}

/**
 * Da de alta la lista confirmada. Cada producto pasa por el ejecutor de
 * agregar_producto (candado Demo + no duplicar + relectura por ID).
 * Un producto que falla no tapa a los demás: el resultado dice qué quedó y qué no.
 */
export async function ejecutarAlta(nortex, listos, env = process.env) {
  // Candado antes de la primera escritura: si no es el Demo, no se toca nada.
  await assertDemo(nortex, env);
  const creados = [];
  const omitidos = [];
  for (const p of listos) {
    try {
      const { datos } = await ejecutar('agregar_producto', p, nortex, env);
      creados.push(datos);
    } catch (err) {
      omitidos.push({ nombre: p.nombre, motivo: err.message, codigo: err.code ?? err.name });
    }
  }
  return { creados, omitidos };
}

export function describirResultadoAlta({ creados, omitidos }) {
  const partes = [];
  if (creados.length > 0) {
    partes.push(
      `Listo. Quedaron ${creados.length} ${creados.length === 1 ? 'producto registrado' : 'productos registrados'} en Nortex (lo releí para confirmar):`,
      ...creados.map(
        (c) => `- ${c.nombre}: ${cordobas(c.precio)}, ${c.stock} en existencia (ID ${c.id})`,
      ),
    );
  }
  if (omitidos.length > 0) {
    partes.push(
      creados.length > 0 ? '' : 'No registré ningún producto.',
      `No ${omitidos.length === 1 ? 'pude con este' : `pude con estos ${omitidos.length}`}:`,
      ...omitidos.map((o) => `- ${o.nombre}: ${o.motivo}`),
    );
  }
  return partes.join('\n');
}
