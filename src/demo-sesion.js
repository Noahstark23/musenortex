// Sesión contra la API de Nortex con la cuenta del tenant Demo.
//
// - La credencial vive FUERA del repo, en un archivo de texto con permisos
//   600 (default: ~/.local/state/casa/musenortex-demo-creds.txt, o la ruta en
//   NORTEX_DEMO_CREDS). Se lee acá y se usa solo para el login: nunca se
//   imprime, nunca se escribe a disco y no aparece en ningún mensaje de error.
// - Un solo login por proceso. Si el login falla NO se reintenta: la cuenta 1
//   del Demo ya quedó bloqueada una vez por intentos repetidos.
// - Lo que sale de acá es un token de sesión en memoria y el nombre del
//   negocio que devolvió Nortex, para el candado de tenant Demo.

import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const CREDS_ENV = 'NORTEX_DEMO_CREDS';
export const API_BASE_ENV = 'NORTEX_API_BASE';
export const DEFAULT_API_BASE = 'https://somosnortex.com';
export const DEFAULT_CREDS_PATH = join(homedir(), '.local', 'state', 'casa', 'musenortex-demo-creds.txt');

export class CredencialDemoInvalida extends Error {
  constructor(motivo) {
    super(`No pude usar la credencial del Demo: ${motivo}. No se intentó ningún login.`);
    this.name = 'CredencialDemoInvalida';
    this.code = 'CREDENCIAL_DEMO_INVALIDA';
  }
}

export class LoginDemoFallido extends Error {
  constructor(status, detalle) {
    super(`Nortex rechazó el login del Demo (HTTP ${status}): ${detalle}. No se reintenta.`);
    this.name = 'LoginDemoFallido';
    this.code = 'LOGIN_DEMO_FALLIDO';
    this.status = status;
  }
}

/**
 * Lee la cuenta ACTIVA del archivo de credenciales. Formato (texto libre):
 *
 *   Cuenta 2 (ACTIVA - usar esta):
 *     Negocio: ...
 *     Email:   ...
 *     Clave:   ...
 *
 * Devuelve { negocio, email, clave }. Los valores nunca se incluyen en errores.
 */
export function parsearCredenciales(texto) {
  const bloques = String(texto ?? '').split(/\n(?=\S)/);
  const activo = bloques.find((b) => /^Cuenta\b[^\n]*\bACTIVA\b/i.test(b));
  if (!activo) throw new CredencialDemoInvalida('no hay una cuenta marcada ACTIVA');
  const campo = (nombre) => {
    const m = activo.match(new RegExp(`^\\s*${nombre}\\s*:\\s*(.+?)\\s*$`, 'im'));
    return m ? m[1] : undefined;
  };
  const negocio = campo('Negocio');
  const email = campo('Email');
  const clave = campo('Clave');
  if (!negocio || !email || !clave) throw new CredencialDemoInvalida('a la cuenta ACTIVA le falta Negocio, Email o Clave');
  return { negocio, email, clave };
}

export function leerCredenciales(env = process.env) {
  const ruta = env[CREDS_ENV] || DEFAULT_CREDS_PATH;
  let st;
  try {
    st = statSync(ruta);
  } catch {
    throw new CredencialDemoInvalida(`no existe el archivo (${ruta})`);
  }
  // Falla cerrado si el archivo quedó legible por otros.
  if ((st.mode & 0o077) !== 0) throw new CredencialDemoInvalida(`el archivo no tiene permisos 600 (${ruta})`);
  return parsearCredenciales(readFileSync(ruta, 'utf8'));
}

/**
 * Hace UN login y devuelve { token, negocio, tenantId, rol }.
 * `transport` es compatible con fetch (los tests usan uno falso).
 */
export async function abrirSesionDemo({ env = process.env, transport = globalThis.fetch, credenciales } = {}) {
  const base = (env[API_BASE_ENV] || DEFAULT_API_BASE).replace(/\/+$/, '');
  const cred = credenciales ?? leerCredenciales(env);
  const res = await transport(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: cred.email, password: cred.clave }),
  });
  let cuerpo = {};
  try {
    cuerpo = await res.json();
  } catch {
    cuerpo = {};
  }
  if (!res.ok || typeof cuerpo?.token !== 'string') {
    // Solo el mensaje de error del servidor; jamás el cuerpo enviado.
    throw new LoginDemoFallido(res.status, String(cuerpo?.error ?? 'sin token en la respuesta').slice(0, 200));
  }
  return {
    base,
    token: cuerpo.token,
    negocio: cuerpo.tenant?.businessName ?? null,
    tenantId: cuerpo.tenant?.id ?? null,
    rol: cuerpo.user?.role ?? null,
    negocioEsperado: cred.negocio,
  };
}
