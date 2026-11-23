import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_MCP_URL,
  McpClient,
  McpHttpError,
  McpRpcError,
  MissingMcpToken,
  buildRpcRequest,
  parseSseMessages,
} from '../src/mcp-client.js';

const FAKE_TOKEN = 'token-falso-de-test';

function fakeMcpTransport(handler) {
  const calls = [];
  const transport = async (url, init) => {
    calls.push({ url, init });
    const request = JSON.parse(init.body);
    const { status = 200, contentType = 'application/json', body, sessionId } = handler(request);
    const headers = new Headers({ 'content-type': contentType });
    if (sessionId) headers.set('mcp-session-id', sessionId);
    const text = typeof body === 'string' ? body : JSON.stringify(body ?? {});
    return {
      ok: status >= 200 && status < 300,
      status,
      headers,
      json: async () => JSON.parse(text),
      text: async () => text,
    };
  };
  return { transport, calls };
}

test('mcp: sin NORTEX_MCP_TOKEN lanza MissingMcpToken SIN invocar el transporte', async () => {
  const fake = fakeMcpTransport(() => ({}));
  const client = new McpClient({ transport: fake.transport, env: {} });
  await assert.rejects(
    () => client.listTools(),
    (err) => err instanceof MissingMcpToken && /NORTEX_MCP_TOKEN/.test(err.message),
  );
  assert.equal(fake.calls.length, 0);
});

test('mcp: arma el sobre JSON-RPC y manda Authorization: Bearer <token>', async () => {
  const fake = fakeMcpTransport((req) => ({ body: { jsonrpc: '2.0', id: req.id, result: { tools: [] } } }));
  const client = new McpClient({ transport: fake.transport, env: { NORTEX_MCP_TOKEN: FAKE_TOKEN } });

  const result = await client.listTools();

  assert.deepEqual(result, { tools: [] });
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].url, DEFAULT_MCP_URL);
  assert.equal(fake.calls[0].url, 'https://mcp.somosnortex.com/mcp');
  assert.equal(fake.calls[0].init.method, 'POST');
  assert.equal(fake.calls[0].init.headers.Authorization, `Bearer ${FAKE_TOKEN}`);
  assert.deepEqual(JSON.parse(fake.calls[0].init.body), { jsonrpc: '2.0', method: 'tools/list', id: 1, params: {} });
});

test('mcp: initialize guarda la sesión y manda la notificación initialized', async () => {
  const fake = fakeMcpTransport((req) =>
    req.method === 'initialize'
      ? { sessionId: 'sesion-1', body: { jsonrpc: '2.0', id: req.id, result: { serverInfo: { name: 'nortex' } } } }
      : { status: 202 },
  );
  const client = new McpClient({ transport: fake.transport, env: { NORTEX_MCP_TOKEN: FAKE_TOKEN } });

  const result = await client.initialize();

  assert.deepEqual(result, { serverInfo: { name: 'nortex' } });
  assert.equal(client.sessionId, 'sesion-1');
  assert.equal(fake.calls.length, 2);
  const notification = JSON.parse(fake.calls[1].init.body);
  assert.equal(notification.method, 'notifications/initialized');
  assert.equal('id' in notification, false);
  assert.equal(fake.calls[1].init.headers['Mcp-Session-Id'], 'sesion-1');
});

test('mcp: entiende respuestas SSE (text/event-stream)', async () => {
  const fake = fakeMcpTransport((req) => ({
    contentType: 'text/event-stream',
    body: `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { ok: true } })}\n\n`,
  }));
  const client = new McpClient({ transport: fake.transport, env: { NORTEX_MCP_TOKEN: FAKE_TOKEN } });
  assert.deepEqual(await client.callTool('ventas_de_hoy', {}), { ok: true });
  assert.deepEqual(JSON.parse(fake.calls[0].init.body).params, { name: 'ventas_de_hoy', arguments: {} });
});

test('mcp: HTTP no-2xx lanza McpHttpError; error JSON-RPC lanza McpRpcError', async () => {
  const env = { NORTEX_MCP_TOKEN: FAKE_TOKEN };
  const http = fakeMcpTransport(() => ({ status: 401 }));
  await assert.rejects(
    () => new McpClient({ transport: http.transport, env }).listTools(),
    (err) => err instanceof McpHttpError && err.status === 401 && !err.message.includes(FAKE_TOKEN),
  );
  const rpc = fakeMcpTransport((req) => ({
    body: { jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'Method not found' } },
  }));
  await assert.rejects(
    () => new McpClient({ transport: rpc.transport, env }).request('nada'),
    (err) => err instanceof McpRpcError && err.rpcCode === -32601,
  );
});

test('mcp: helpers buildRpcRequest y parseSseMessages', () => {
  assert.deepEqual(buildRpcRequest('ping'), { jsonrpc: '2.0', method: 'ping' });
  assert.deepEqual(buildRpcRequest('ping', { a: 1 }, 7), { jsonrpc: '2.0', method: 'ping', id: 7, params: { a: 1 } });
  assert.deepEqual(parseSseMessages('data: {"id":1}\n\n: comentario\n\ndata: no-json\n\ndata: {"id":2}\n\n'), [
    { id: 1 },
    { id: 2 },
  ]);
});
