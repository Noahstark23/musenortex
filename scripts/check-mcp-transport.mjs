#!/usr/bin/env node
// Comprobación de transporte del MCP de Nortex.
//
// Hace UNA petición SIN header de autorización y reporta el código HTTP.
// Lo esperado es 401: el transporte llega y el endpoint exige auth.
// No usa credenciales, no gasta nada y no toca datos.

import { DEFAULT_MCP_URL, MCP_PROTOCOL_VERSION, buildRpcRequest } from '../src/mcp-client.js';

const EXPECTED_STATUS = 401;
const url = process.argv[2] ?? DEFAULT_MCP_URL;
const ts = new Date().toISOString();

const body = buildRpcRequest(
  'initialize',
  {
    protocolVersion: MCP_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'musenortex-transport-check', version: '0.1.0' },
  },
  1,
);

try {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      // Sin Authorization, a propósito.
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const ok = res.status === EXPECTED_STATUS;
  console.log(
    `EVIDENCIA mcp-transport: POST ${url} sin Authorization -> HTTP ${res.status} ` +
      `(esperado ${EXPECTED_STATUS}: ${ok ? 'OK' : 'NO COINCIDE'}) @ ${ts}`,
  );
  process.exitCode = ok ? 0 : 1;
} catch (err) {
  const cause = err?.cause?.code ?? err?.cause?.message ?? err?.message;
  console.log(`EVIDENCIA mcp-transport: POST ${url} sin Authorization -> SIN RESPUESTA HTTP (${cause}) @ ${ts}`);
  process.exitCode = 2;
}
