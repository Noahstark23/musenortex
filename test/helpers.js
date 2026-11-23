// Utilidades de test. Los archivos temporales viven DENTRO del repo
// (test/.tmp/, ignorado por git) y se borran al terminar cada test.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TMP_ROOT = join(dirname(fileURLToPath(import.meta.url)), '.tmp');

/** Crea un directorio temporal y devuelve una ruta de traza dentro de él. */
export function tempTracePath(t) {
  mkdirSync(TMP_ROOT, { recursive: true });
  const dir = mkdtempSync(join(TMP_ROOT, 'trace-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'nested', 'usage.jsonl');
}

/** Llave falsa de test: no es una credencial real. */
export const FAKE_KEY = 'llave-falsa-de-test';

/**
 * Transporte falso compatible con fetch. Registra cada llamada y responde
 * con un chat completion de uso fijo.
 */
export function fakeTransport({ promptTokens = 1000, completionTokens = 1000, status = 200, omitUsage = false } = {}) {
  const calls = [];
  const transport = async (url, init) => {
    calls.push({ url, init });
    const payload = {
      id: `fake-${calls.length}`,
      model: 'muse-ember',
      choices: [{ index: 0, message: { role: 'assistant', content: 'Listo.' }, finish_reason: 'stop' }],
    };
    if (!omitUsage) {
      payload.usage = {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      };
    }
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    };
  };
  return { transport, calls };
}
