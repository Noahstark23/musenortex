// Herramientas del asistente MuseNortex.
//
// Acá van solo los ESQUEMAS; los ejecutores viven en src/ejecutores.js.
// Cada herramienta lleva su definición en formato de funciones para chat
// completions más los metadatos de la casa:
//   kind                 'read' | 'action'
//   requiresConfirmation las acciones siempre piden el «sí» del dueño
//   targetTenant         las acciones apuntan SOLO al tenant Demo

const PERIODO = {
  type: 'string',
  enum: ['hoy', 'semana', 'mes'],
  description: 'Período a consultar.',
};

const PRODUCTO_NUEVO = {
  type: 'object',
  properties: {
    nombre: { type: 'string', description: 'Nombre del producto tal como lo dijo el dueño.' },
    precio: { type: 'number', minimum: 0, description: 'Precio de venta unitario en córdobas.' },
    costo: { type: 'number', minimum: 0, description: 'Costo unitario en córdobas, si el dueño lo dijo.' },
    stock_inicial: { type: 'number', minimum: 0, description: 'Existencias iniciales.' },
    unidad: { type: 'string', description: 'Unidad de medida (unidad, libra, litro, caja…).' },
    categoria: { type: 'string', description: 'Categoría del producto, si aplica.' },
  },
  required: ['nombre', 'precio'],
  additionalProperties: false,
};

function read(name, description, parameters) {
  return {
    name,
    kind: 'read',
    requiresConfirmation: false,
    definition: { type: 'function', function: { name, description, parameters } },
  };
}

function action(name, description, parameters) {
  return {
    name,
    kind: 'action',
    requiresConfirmation: true,
    targetTenant: 'demo',
    definition: { type: 'function', function: { name, description, parameters } },
  };
}

export const TOOLS = Object.freeze([
  // ── Lecturas ────────────────────────────────────────────────────────────
  read('ventas_de_hoy', 'Resumen completo del día del negocio: cuánto vendió y en cuántas ventas, los gastos, el fiado (ventas al crédito y cuánto le deben) y el efectivo que hay en caja. Usala para «cuánto vendí», «cómo me fue hoy» o «dame el resumen del día».', {
    type: 'object',
    properties: {
      incluir_detalle: {
        type: 'boolean',
        description: 'Si es true, incluye el listado de ventas una por una.',
      },
    },
    additionalProperties: false,
  }),
  read('stock_bajo', 'Lista los productos con existencias bajas o agotadas, para saber qué hay que reponer.', {
    type: 'object',
    properties: {
      umbral: {
        type: 'number',
        minimum: 0,
        description: 'Cantidad a partir de la cual se considera stock bajo. Si se omite, usa el mínimo de cada producto.',
      },
      limite: { type: 'integer', minimum: 1, maximum: 50, description: 'Máximo de productos a devolver.' },
    },
    additionalProperties: false,
  }),
  read('productos_top', 'Devuelve los productos más vendidos del negocio en un período.', {
    type: 'object',
    properties: {
      periodo: PERIODO,
      limite: { type: 'integer', minimum: 1, maximum: 20, description: 'Cuántos productos devolver.' },
    },
    additionalProperties: false,
  }),

  // ── Acciones (con confirmación, solo tenant Demo) ───────────────────────
  action(
    'agregar_producto',
    'Agrega un producto nuevo al inventario del negocio. Requiere que el dueño confirme antes de ejecutarse.',
    PRODUCTO_NUEVO,
  ),
  action(
    'registrar_venta',
    'Registra una venta con sus productos y forma de pago. Requiere que el dueño confirme antes de ejecutarse.',
    {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          minItems: 1,
          description: 'Productos vendidos.',
          items: {
            type: 'object',
            properties: {
              producto: { type: 'string', description: 'Nombre del producto vendido.' },
              cantidad: { type: 'number', exclusiveMinimum: 0, description: 'Cantidad vendida.' },
              precio_unitario: {
                type: 'number',
                minimum: 0,
                description: 'Precio unitario en córdobas, solo si difiere del precio de lista.',
              },
            },
            required: ['producto', 'cantidad'],
            additionalProperties: false,
          },
        },
        forma_pago: {
          type: 'string',
          enum: ['efectivo', 'tarjeta', 'transferencia'],
          description: 'Forma de pago de la venta.',
        },
        cliente: { type: 'string', description: 'Nombre del cliente, si el dueño lo mencionó.' },
      },
      required: ['items', 'forma_pago'],
      additionalProperties: false,
    },
  ),
  action(
    'registrar_gasto',
    'Registra un gasto del negocio pagado con el efectivo de la caja (luz, agua, hielo, transporte, bolsas…). No es para pagarle a un proveedor una factura de compra. Requiere que el dueño confirme antes de ejecutarse.',
    {
      type: 'object',
      properties: {
        concepto: { type: 'string', description: 'En qué se gastó, con las palabras del dueño.' },
        monto: { type: 'number', exclusiveMinimum: 0, description: 'Monto del gasto en córdobas.' },
      },
      required: ['concepto', 'monto'],
      additionalProperties: false,
    },
  ),
  action(
    'anotar_fiado',
    'Anota un fiado: una venta al crédito de productos del inventario a un cliente que ya existe en Nortex. El monto lo pone Nortex con el precio de cada producto; se suma a la deuda del cliente. Requiere que el dueño confirme antes de ejecutarse.',
    {
      type: 'object',
      properties: {
        cliente: { type: 'string', description: 'Nombre del cliente que se lleva el fiado, tal como lo dijo el dueño.' },
        items: {
          type: 'array',
          minItems: 1,
          description: 'Productos que se llevó fiados.',
          items: {
            type: 'object',
            properties: {
              producto: { type: 'string', description: 'Nombre del producto.' },
              cantidad: { type: 'number', exclusiveMinimum: 0, description: 'Cantidad que se llevó.' },
            },
            required: ['producto', 'cantidad'],
            additionalProperties: false,
          },
        },
      },
      required: ['cliente', 'items'],
      additionalProperties: false,
    },
  ),
  action(
    'configurar_negocio_alta',
    'Alta asistida: configura el negocio recién registrado con sus datos y carga los primeros productos dictados por el dueño, para dejarlo listo para vender. Requiere que el dueño confirme antes de ejecutarse.',
    {
      type: 'object',
      properties: {
        negocio: {
          type: 'object',
          description: 'Datos del negocio.',
          properties: {
            nombre: { type: 'string', description: 'Nombre comercial del negocio.' },
            rubro: { type: 'string', description: 'Tipo de negocio (pulpería, ferretería, farmacia, comedor…).' },
            ruc: { type: 'string', description: 'Número RUC, si el dueño lo tiene a mano.' },
            telefono: { type: 'string', description: 'Teléfono de contacto.' },
            direccion: { type: 'string', description: 'Dirección del negocio.' },
            moneda: { type: 'string', enum: ['NIO', 'USD'], description: 'Moneda principal.' },
          },
          required: ['nombre', 'rubro'],
          additionalProperties: false,
        },
        productos: {
          type: 'array',
          minItems: 1,
          description: 'Primeros productos dictados por el dueño.',
          items: PRODUCTO_NUEVO,
        },
      },
      required: ['negocio', 'productos'],
      additionalProperties: false,
    },
  ),
]);

const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** Busca una herramienta por nombre. Devuelve undefined si no existe. */
export function getTool(name) {
  return BY_NAME.get(name);
}

/** Definiciones listas para el campo `tools` de chat completions. */
export function toolDefinitions() {
  return TOOLS.map((t) => t.definition);
}

export function requiresConfirmation(name) {
  const tool = getTool(name);
  if (!tool) throw new Error(`Herramienta desconocida: ${name}`);
  return tool.requiresConfirmation;
}
