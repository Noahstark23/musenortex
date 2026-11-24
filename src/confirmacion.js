// Qué cuenta como «sí» del dueño. Lo usan la guía y el asistente: un mismo
// criterio para toda escritura.
//
// Regla: se ejecuta exactamente lo que el dueño confirmó. Un «sí» autoriza
// solo si es un sí LIMPIO («sí», «dale», «sí, por favor», «ok.»). Si después
// del sí viene algo más («sí, pero solo una», «dale, a 25», «sí 3»), es una
// CORRECCIÓN: no se escribe nada y se vuelve a proponer.

// Sin \b: en JavaScript «í» no cuenta como letra para \b y «sí» no cerraría.
const AFIRMA = String.raw`(?:s[ií]|dale|confirmo|confirmado|ok|okay|correcto|hacelo|hazlo|adelante)`;
// Lo que puede acompañar a un sí sin cambiar lo propuesto.
const CORTESIA = String.raw`(?:s[ií]|dale|confirmo|confirmado|ok|okay|correcto|adelante|por favor|gracias|de una|est[aá] bien|as[ií] est[aá] bien|tal cual)`;

const EMPIEZA_CON_SI = new RegExp(String.raw`^${AFIRMA}(?![\p{L}\p{N}])`, 'iu');
const SI_LIMPIO = new RegExp(String.raw`^${AFIRMA}(?:[\s,.;:!¡]+${CORTESIA})*[\s.!¡]*$`, 'iu');

const limpiar = (frase) => String(frase ?? '').trim();

/** ¿La frase arranca con un sí? (incluye «sí, pero …»). Para detectar, nunca para autorizar. */
export function empiezaConSi(frase) {
  return EMPIEZA_CON_SI.test(limpiar(frase));
}

/** ¿Es un sí limpio, que autoriza exactamente lo propuesto? */
export function esSi(frase) {
  return SI_LIMPIO.test(limpiar(frase));
}

/**
 * Si la frase es un «sí, pero …» devuelve la corrección sin el sí ni el
 * «pero» («sí, pero solo una» -> «una»); si no es una corrección, null.
 */
export function correccion(frase) {
  const f = limpiar(frase);
  if (!empiezaConSi(f) || esSi(f)) return null;
  return f
    .replace(EMPIEZA_CON_SI, '')
    .replace(/^[\s,.;:!¡]+/u, '')
    .replace(/^(?:pero|mejor|aunque|m[aá]s bien)(?![\p{L}\p{N}])[\s,]*/iu, '')
    .replace(/^(?:solo|s[oó]lo|nom[aá]s|nada m[aá]s)(?![\p{L}\p{N}])\s*/iu, '')
    .trim();
}
