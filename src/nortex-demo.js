// Puerto de Nortex para el asistente, con candado de tenant Demo.
//
// Los ejecutores (src/ejecutores.js) no hablan HTTP: hablan con un «puerto»,
// un objeto con estos métodos. Los tests usan uno falso en memoria.
//
//   identidad()                 -> { nombre }
//   crearProducto(datos)        -> { id }
//   buscarProducto(nombre)      -> { id, nombre, precio, stock } | null
//   registrarVenta(datos)       -> { numeroFactura, total }
//   anotarFiado(datos)          -> { id }
//   leerFiado(id)               -> { id, cliente, monto } | null
//   ventasDeHoy()               -> { total, cantidad }
//
// ESTADO DE LA RUTA REAL (2026-11-23): el conector MCP público de Nortex
// (repo `nortex-mcp`, src/tools.ts y src/nortexApi.ts) solo expone lecturas:
// no tiene ninguna herramienta que cree productos, ventas ni fiados. Por eso
// este archivo NO trae un adaptador de escritura contra el Demo: no hay una
// ruta de escritura verificada que reusar y no se inventa una. El puerto real
// se enchufa acá cuando Stark indique la ruta.

export const DEMO_TENANT_ENV = 'NORTEX_DEMO_TENANT';
export const DEFAULT_DEMO_TENANT = 'Demo MCP Nortex';

export class TenantNoEsDemo extends Error {
  constructor(nombre, esperado) {
    super(
      `El negocio conectado («${nombre ?? 'desconocido'}») no es el tenant Demo esperado («${esperado}»). ` +
        'No se escribió nada.',
    );
    this.name = 'TenantNoEsDemo';
    this.code = 'TENANT_NO_ES_DEMO';
  }
}

export class RutaEscrituraNoDisponible extends Error {
  constructor(operacion) {
    super(
      `No hay ruta de escritura contra el Demo para «${operacion}»: el conector MCP de Nortex es de solo lectura. ` +
        'No se escribió nada.',
    );
    this.name = 'RutaEscrituraNoDisponible';
    this.code = 'RUTA_ESCRITURA_NO_DISPONIBLE';
  }
}

function normalizar(texto) {
  return String(texto ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase();
}

/**
 * Candado: lanza TenantNoEsDemo si el negocio conectado no es exactamente el
 * Demo esperado. Se llama antes de CADA escritura. Falla cerrado: si el
 * puerto no sabe decir quién es, no se escribe.
 */
export async function assertDemo(nortex, env = process.env) {
  const esperado = env[DEMO_TENANT_ENV] || DEFAULT_DEMO_TENANT;
  let nombre;
  try {
    nombre = (await nortex.identidad())?.nombre;
  } catch {
    nombre = undefined;
  }
  if (!nombre || normalizar(nombre) !== normalizar(esperado)) {
    throw new TenantNoEsDemo(nombre, esperado);
  }
  return nombre;
}

/**
 * Puerto que falla cerrado en todo: es el que usa la línea de comandos
 * mientras no exista la ruta real. Deja el error exacto a la vista en vez de
 * simular una escritura.
 */
export function puertoSinRuta() {
  const sinRuta = (operacion) => async () => {
    throw new RutaEscrituraNoDisponible(operacion);
  };
  return {
    identidad: sinRuta('identidad'),
    crearProducto: sinRuta('crearProducto'),
    buscarProducto: sinRuta('buscarProducto'),
    registrarVenta: sinRuta('registrarVenta'),
    anotarFiado: sinRuta('anotarFiado'),
    leerFiado: sinRuta('leerFiado'),
    ventasDeHoy: sinRuta('ventasDeHoy'),
  };
}
