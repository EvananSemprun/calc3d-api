# Personalización obligatoria por producto — diseño corto

Fecha: 2026-12-25. Pedido del dueño: «Nuestro Infinito» se podía pedir con el cuadro de
personalización vacío. Tiene que poder marcarse por producto desde la ficha de Calc3D.
Plan aprobado por el dueño el mismo día.

## Cómo se decidía antes
No había dato: la tienda lo deducía de la etiqueta de las opciones («7 nombres»), ver
`calc3d-landing/src/lib/restricciones.ts`. El servidor no validaba nada.

## Enfoques
| | Enfoque | Por qué sí / no |
|---|---|---|
| ✅ | Casilla + texto de ayuda en la ficha | se marca sin tocar código; el ejemplo no queda escrito a mano |
| ✗ | Solo la casilla, con el ejemplo por slug en la tienda | cada producto nuevo pediría un cambio de código |
| ✗ | Por categoría | en una misma categoría conviven obligatorios y opcionales |

## Diseño
- `StoreProduct.customRequired` (false) y `customHint` (null). Migración aditiva.
- Regla única en `shared`: `exigePersonalizacion` = `custom && customRequired`.
- Servidor: `POST /public/store/orders` responde 400 si falta la nota (vacía o espacios).
- Tienda: aviso junto al cuadro al intentar agregar, y el cajón no deja mandar el pedido.
- Panel: al armar un encargo avisa, no bloquea (igual que una opción sin elegir).

## Decisiones
- **Una foto no reemplaza lo escrito.**
- **La migración no marca ningún producto**: «Nuestro Infinito» lo marca el dueño en el panel.
- **Árbol con nombres no se toca**: sigue con su regla propia, que manda sobre la casilla.
  Si se le marca, el servidor también le exige la nota y la pantalla no cambia.
