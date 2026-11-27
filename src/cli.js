// Línea de comandos del asistente, conectada al tenant Demo REAL.
//
// - El puerto de Nortex es la API con la sesión del Demo (src/demo-sesion.js
//   + src/nortex-api.js). La sesión se abre recién cuando el asistente
//   necesita Nortex, una sola vez: si el login falla, no se reintenta.
// - Toda escritura sigue pasando por el candado Demo de los ejecutores y por
//   el «sí» del dueño.
// - «foto <ruta>» manda la foto de una factura; cualquier otra línea es lo
//   que el dueño dice (o dicta).

import { readFileSync } from 'node:fs';
import { extname } from 'node:path';

import { CredencialDemoInvalida, LoginDemoFallido, abrirSesionDemo } from './demo-sesion.js';
import { EmberHttpError, MissingApiKey } from './ember-client.js';
import { VerificacionFallida } from './ejecutores.js';
import { NortexHttpError, puertoNortexApi } from './nortex-api.js';
import { RutaEscrituraNoDisponible, TenantNoEsDemo } from './nortex-demo.js';

const METODOS = [
  'identidad',
  'crearProducto',
  'leerProducto',
  'buscarProducto',
  'buscarParecidos',
  'turnoActual',
  'abrirCaja',
  'cotizarVenta',
  'registrarVenta',
  'resumenDelDia',
  'ventasDeHoy',
  'buscarCliente',
  'leerCliente',
  'leerVenta',
  'saldoCaja',
  'registrarGasto',
  'leerGasto',
  'diaCompleto',
  'leerAuditoria',
];

/**
 * Puerto de Nortex que abre la sesión del Demo en el primer uso. El intento
 * de login se memoriza: si falló, todos los métodos fallan con el mismo error
 * sin volver a intentar (la cuenta del Demo se bloquea con reintentos).
 */
export function puertoDemoPerezoso({ env = process.env, transport = globalThis.fetch, abrir = abrirSesionDemo, alLlamar } = {}) {
  let listo = null;
  const asegurar = () => {
    listo ??= abrir({ env, transport }).then((sesion) => puertoNortexApi(sesion, { transport, ...(alLlamar ? { alLlamar } : {}) }));
    return listo;
  };
  const puerto = {};
  for (const m of METODOS) puerto[m] = async (...a) => (await asegurar())[m](...a);
  return puerto;
}

const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const FOTO = /^\/?foto\s+(.+)$/i;

/**
 * Atiende una línea. Devuelve { salida: string[], errores: string[], exitCode?, seguir }.
 * Códigos: 1 error al escribir o verificar en Nortex · 2 falta configuración,
 * credencial o no es el Demo · 3 BLOQUEO de la Meta Model API · 4 corte de presupuesto.
 */
export async function atenderLinea(asistente, linea, { leerArchivo = readFileSync } = {}) {
  const salida = [`> ${linea}`];
  const errores = [];
  try {
    let r;
    const foto = linea.trim().match(FOTO);
    if (foto) {
      const ruta = foto[1].trim();
      const mime = MIME[extname(ruta).toLowerCase()];
      if (!mime) return { salida: [...salida, 'Mándeme la foto en JPG, PNG o WEBP.'], errores, seguir: true };
      let bytes;
      try {
        bytes = leerArchivo(ruta);
      } catch {
        return { salida: [...salida, `No encontré la foto en ${ruta}.`], errores, seguir: true };
      }
      r = await asistente.recibirFoto({ base64: Buffer.from(bytes).toString('base64'), mime });
    } else {
      r = await asistente.decir(linea);
    }
    salida.push(r.texto);
    if (r.detenido) return { salida, errores, exitCode: 4, seguir: false };
    return { salida, errores, seguir: true };
  } catch (err) {
    if (err instanceof EmberHttpError) {
      errores.push(`BLOCKED — la Meta Model API rechazó la llamada. Error exacto: ${err.message}`);
      return { salida, errores, exitCode: 3, seguir: false };
    }
    if (
      err instanceof MissingApiKey ||
      err instanceof RutaEscrituraNoDisponible ||
      err instanceof TenantNoEsDemo ||
      err instanceof CredencialDemoInvalida ||
      err instanceof LoginDemoFallido
    ) {
      errores.push(`BLOCKED — ${err.message}`);
      return { salida, errores, exitCode: 2, seguir: false };
    }
    if (err instanceof NortexHttpError || err instanceof VerificacionFallida) {
      errores.push(`ERROR — ${err.message}`);
      return { salida, errores, exitCode: 1, seguir: false };
    }
    throw err;
  }
}
