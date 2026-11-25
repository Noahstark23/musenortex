// Cliente JSON-RPC 2.0 para el MCP público de Nortex (plataforma previa).
//
// El token se lee SOLO de la variable de entorno NORTEX_MCP_TOKEN.
// En este archivo va únicamente el NOMBRE de la variable, nunca un token.

import { TOOLS } from './tools.js';

/**
 * Por este cliente solo pasan LECTURAS. Las escrituras van únicamente por
 * src/ejecutores.js, con el candado de tenant Demo y el «sí» del dueño.
 */
const LECTURAS = new Set(TOOLS.filter((t) => t.kind === 'read').map((t) => t.name));

export class AccionPorMcp extends Error {
  constructor(nombre) {
    super(`«${nombre}» no es una lectura: el cliente MCP no manda acciones. Las escrituras pasan por el asistente (candado Demo + «sí»). No se llamó al MCP.`);
    this.name = 'AccionPorMcp';
    this.code = 'ACCION_POR_MCP';
  }
}

export const DEFAULT_MCP_URL = 'https://mcp.somosnortex.com/mcp';
export const MCP_TOKEN_ENV = 'NORTEX_MCP_TOKEN';
export const MCP_PROTOCOL_VERSION = '2025-06-18';

export class MissingMcpToken extends Error {
  constructor() {
    super(`Falta la variable de entorno ${MCP_TOKEN_ENV}. La llamada al MCP de Nortex NO se intentó.`);
    this.name = 'MissingMcpToken';
    this.code = 'MISSING_MCP_TOKEN';
  }
}

export class McpHttpError extends Error {
  constructor(status) {
    super(`El MCP de Nortex respondió HTTP ${status}`);
    this.name = 'McpHttpError';
    this.code = 'MCP_HTTP_ERROR';
    this.status = status;
  }
}

export class McpRpcError extends Error {
  constructor(error) {
    super(`Error JSON-RPC del MCP (${error?.code}): ${error?.message}`);
    this.name = 'McpRpcError';
    this.code = 'MCP_RPC_ERROR';
    this.rpcCode = error?.code;
    this.data = error?.data;
  }
}

/** Arma el sobre JSON-RPC 2.0. Sin `id` es una notificación. */
export function buildRpcRequest(method, params, id) {
  const msg = { jsonrpc: '2.0', method };
  if (id !== undefined) msg.id = id;
  if (params !== undefined) msg.params = params;
  return msg;
}

/** Extrae los mensajes JSON-RPC de un cuerpo SSE (líneas `data:`). */
export function parseSseMessages(text) {
  const messages = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data) continue;
    try {
      messages.push(JSON.parse(data));
    } catch {
      // evento que no es JSON: se ignora
    }
  }
  return messages;
}

export class McpClient {
  /**
   * @param {object} [opts]
   * @param {string}   [opts.url]        Default: https://mcp.somosnortex.com/mcp
   * @param {Function} [opts.transport]  Compatible con fetch(url, init). Default: fetch real.
   * @param {object}   [opts.env]        Default: process.env
   */
  constructor(opts = {}) {
    this.env = opts.env ?? process.env;
    this.url = opts.url ?? DEFAULT_MCP_URL;
    this.transport = opts.transport ?? ((url, init) => globalThis.fetch(url, init));
    this.sessionId = null;
    this._nextId = 1;
  }

  _headers() {
    const token = this.env[MCP_TOKEN_ENV];
    if (!token) throw new MissingMcpToken();
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`,
    };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    return headers;
  }

  async _post(message) {
    // Falla cerrado, en el ÚNICO paso a la red (request, notify o lo que se
    // agregue): una herramienta que no está declarada como lectura no sale.
    if (message?.method === 'tools/call' && !LECTURAS.has(message.params?.name)) throw new AccionPorMcp(message.params?.name);
    const headers = this._headers(); // lanza antes de tocar la red si falta el token
    const res = await this.transport(this.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(message),
    });
    if (!res.ok) throw new McpHttpError(res.status);
    const sid = res.headers?.get?.('mcp-session-id');
    if (sid) this.sessionId = sid;
    return res;
  }

  /** Llamada JSON-RPC con respuesta. Devuelve `result` o lanza McpRpcError. */
  async request(method, params) {
    const id = this._nextId++;
    const res = await this._post(buildRpcRequest(method, params, id));
    const contentType = res.headers?.get?.('content-type') ?? '';
    let reply;
    if (contentType.includes('text/event-stream')) {
      reply = parseSseMessages(await res.text()).find((m) => m?.id === id);
    } else {
      reply = await res.json();
    }
    if (!reply) throw new McpRpcError({ code: -32000, message: `sin respuesta para la petición ${id}` });
    if (reply.error) throw new McpRpcError(reply.error);
    return reply.result;
  }

  /** Notificación JSON-RPC (sin respuesta). */
  async notify(method, params) {
    await this._post(buildRpcRequest(method, params));
  }

  async initialize(clientInfo = { name: 'musenortex', version: '0.1.0' }) {
    const result = await this.request('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo,
    });
    await this.notify('notifications/initialized');
    return result;
  }

  listTools() {
    return this.request('tools/list', {});
  }

  callTool(name, args = {}) {
    return this.request('tools/call', { name, arguments: args });
  }
}

export function createMcpClient(opts) {
  return new McpClient(opts);
}
