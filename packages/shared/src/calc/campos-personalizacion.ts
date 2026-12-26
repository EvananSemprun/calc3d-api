import { StoreCustomFieldSchema, type StoreCustomField } from '../schemas/store';

/**
 * Campos de personalización de una ficha (2026-12-25). Reglas puras: qué campos cuentan,
 * cuáles se piden según lo elegido y si lo escrito vale. Las usan el servidor y el panel.
 *
 * ⚠️ La tienda no consume `shared`: tiene su copia en `calc3d-landing/src/lib/campos.ts`.
 * Al tocar una regla acá, tocarla allá. El servidor es el que decide.
 */

/** Un dato ya escrito, como se guarda y se lee: «Inicial izquierda: Y». */
export interface DatoDePersonalizacion {
  campo: string;
  valor: string;
}

/** Tope de un enlace: los de canciones llevan parámetros largos, pero no infinitos. */
export const LARGO_DE_ENLACE = 500;

/**
 * Un renglón limpio: sin saltos ni caracteres invisibles. Con un salto, el cliente podría
 * escribir algo que en el pedido se lee como otro dato («Pagado: sí»).
 */
export function limpiarDato(crudo: string): string {
  return crudo
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .replace(/\p{C}/gu, '')
    .trim();
}

/** El enlace completo, o `null` si no sirve. Acepta «open.spotify.com/…» sin https. */
export function enlaceValido(texto: string): string | null {
  if (!texto || /\s/.test(texto)) return null;
  const conEsquema = /^https?:\/\//i.test(texto) ? texto : `https://${texto}`;
  // Sitio con punto y sin usuario: «https://banco.com@malo.com» abre malo.com.
  if (!/^https?:\/\/[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+(:\d+)?([/?#]|$)/iu.test(conEsquema)) return null;
  return conEsquema.length <= LARGO_DE_ENLACE ? conEsquema : null;
}

/** Los campos que la ficha pide. Sin `custom` no hay ninguno; lo mal guardado se descarta. */
export function camposPublicables(p: { custom: boolean; customFields?: unknown }): StoreCustomField[] {
  if (!p.custom || !Array.isArray(p.customFields)) return [];
  return p.customFields.flatMap((c) => {
    const r = StoreCustomFieldSchema.safeParse(c);
    return r.success ? [r.data] : [];
  });
}

export function tieneCampos(p: { custom: boolean; customFields?: unknown }): boolean {
  return camposPublicables(p).length > 0;
}

/** ¿Este campo se pide con lo que está elegido? */
export function campoAplica(c: StoreCustomField, opciones: Record<string, string | undefined>): boolean {
  return !c.onlyFor || opciones[c.onlyFor.group] === c.onlyFor.value;
}

function revisarUno(c: StoreCustomField, crudo: string | undefined): { valor: string; error?: string } {
  const valor = limpiarDato(crudo ?? '');
  if (!valor) return { valor, error: c.required ? `Falta «${c.label}»` : undefined };
  if (c.type === 'LIST') {
    return c.options.includes(valor) ? { valor } : { valor, error: `Elige «${c.label}» de la lista` };
  }
  if (c.type === 'LINK') {
    const enlace = enlaceValido(valor);
    return enlace ? { valor: enlace } : { valor, error: `«${c.label}» tiene que ser un enlace completo` };
  }
  const maximo = c.maxLength ?? 0;
  return [...valor].length <= maximo
    ? { valor }
    : { valor, error: `«${c.label}» admite hasta ${maximo} ${maximo === 1 ? 'carácter' : 'caracteres'}` };
}

/**
 * Revisa lo escrito contra los campos de la ficha. `errores` va por id de campo; `datos`
 * trae solo lo válido, en el orden de la ficha. Un id que no se pide también es un error:
 * el endpoint es público y nadie más mira esos datos antes de que lleguen a la bandeja.
 */
export function revisarCampos(
  campos: StoreCustomField[],
  opciones: Record<string, string | undefined>,
  valores: Record<string, string | undefined>,
): { errores: Record<string, string>; datos: DatoDePersonalizacion[] } {
  const errores: Record<string, string> = {};
  const datos: DatoDePersonalizacion[] = [];
  const pedidos = campos.filter((c) => campoAplica(c, opciones));
  for (const c of pedidos) {
    const { valor, error } = revisarUno(c, valores[c.id]);
    if (error) errores[c.id] = error;
    else if (valor) datos.push({ campo: c.label, valor });
  }
  const ids = new Set(pedidos.map((c) => c.id));
  for (const [id, valor] of Object.entries(valores)) {
    if (!ids.has(id) && valor) errores[id] = 'Hay un dato que este producto no pide';
  }
  return { errores, datos };
}

/** Nombres de los campos que dependen de una opción que la ficha ya no tiene. */
export function camposConOpcionPerdida(
  campos: StoreCustomField[],
  grupos: { name: string; options: { value: string }[] }[],
): string[] {
  return campos
    .filter(
      (c) =>
        c.onlyFor &&
        !grupos.some(
          (g) => g.name === c.onlyFor?.group && g.options.some((o) => o.value === c.onlyFor?.value),
        ),
    )
    .map((c) => c.label);
}
