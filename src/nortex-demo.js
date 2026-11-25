// Puerto de Nortex para el asistente, con candado de tenant Demo.
//
// Los ejecutores (src/ejecutores.js) no hablan HTTP: hablan con un «puerto»,
// un objeto con estos métodos. Los tests usan uno falso en memoria.
//
//   identidad()                 -> { nombre }
//   crearProducto(datos)        -> { id }
//   buscarProducto(nombre)      -> { id, nombre, precio, stock } | null
//   cotizarVenta(items)         -> { id, lineas: [{ productoId, lineaId, precio, unidad, cantidad }] }
//                                  (obligatorio para vender: fija lo confirmado)
//   registrarVenta(datos)       -> { numeroFactura, total }
//   anotarFiado(datos)          -> { id }
//   leerFiado(id)               -> { id, cliente, monto } | null
//   ventasDeHoy()               -> { total, cantidad }
//
// RUTA REAL (2026-11-24): la API HTTP de Nortex con la sesión del tenant
// Demo. El adaptador vive en src/nortex-api.js y la sesión en
// src/demo-sesion.js. El conector MCP público sigue siendo de solo lectura.
// Métodos extra del adaptador real (opcionales en el puerto):
//   identidad()               -> { nombre, id }
//   leerProducto(id)          -> { id, nombre, precio, stock } | null
//   buscarParecidos(nombre)   -> [{ id, nombre, precio, stock }]
//   turnoActual()             -> { id, abiertoDesde } | null
//   abrirCaja(efectivo)       -> { id }
//   resumenDelDia()           -> { fecha, total, cantidad, ticketPromedio, ... }

export const DEMO_TENANT_ENV = 'NORTEX_DEMO_TENANT';
export const DEFAULT_DEMO_TENANT = 'Pulpería La Demo';
// Opcional: si está, el ID del tenant conectado también tiene que coincidir.
export const DEMO_TENANT_ID_ENV = 'NORTEX_DEMO_TENANT_ID';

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
  const idEsperado = env[DEMO_TENANT_ID_ENV];
  let nombre;
  let id;
  try {
    ({ nombre, id } = (await nortex.identidad()) ?? {});
  } catch (err) {
    // Sin sesión no hay escritura igual; se deja ver la causa exacta.
    if (err?.code === 'LOGIN_DEMO_FALLIDO' || err?.code === 'CREDENCIAL_DEMO_INVALIDA') throw err;
    nombre = undefined;
  }
  if (!nombre || normalizar(nombre) !== normalizar(esperado)) {
    throw new TenantNoEsDemo(nombre, esperado);
  }
  if (idEsperado && id !== idEsperado) {
    throw new TenantNoEsDemo(`${nombre} [id ${id ?? 'desconocido'}]`, `${esperado} [id ${idEsperado}]`);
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
    cotizarVenta: sinRuta('cotizarVenta'),
    registrarVenta: sinRuta('registrarVenta'),
    anotarFiado: sinRuta('anotarFiado'),
    leerFiado: sinRuta('leerFiado'),
    ventasDeHoy: sinRuta('ventasDeHoy'),
  };
}
