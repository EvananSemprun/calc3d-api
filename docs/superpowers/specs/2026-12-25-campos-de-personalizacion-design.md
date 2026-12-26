# Campos de personalización y foto por producto — diseño corto

Fecha: 2026-12-25. Pedido del dueño: hoy el cliente escribe todo en un solo cuadro; quiere
definir campos propios por producto, y decidir en cuáles se puede agregar una foto. Todo
desde la ficha de Calc3D. Plan aprobado por el dueño el mismo día.

## Datos
- `StoreProduct.customFields` (JSON, `[]`) y `customPhoto` (`true`). Migración aditiva:
  ninguna ficha cambia hasta que el dueño la configure.
- Un campo: `id` estable, nombre, tipo (texto, enlace, lista), máximo, opciones, ejemplo,
  obligatorio y `onlyFor {group, value}`.

## Enfoques
| | Enfoque | Por qué sí / no |
|---|---|---|
| ✅ | JSON en la ficha, validado con Zod | se lee y se guarda siempre entero, como `priceTiers` |
| ✗ | Tabla propia | un `join` más para algo que nunca se consulta suelto |
| ✗ | Usar los grupos de opciones | no admiten texto, y los colores multiplicarían la ficha |

## Reglas
- Con campos, el cuadro único y su obligatoriedad no cuentan (no se borran).
- «Solo para esta opción» guarda grupo y valor en texto. El panel sigue a la opción si se
  renombra; si se borra, no deja guardar. El servidor revisa el estado resultante.
- El servidor rechaza: obligatorio vacío, texto largo, opción fuera de lista, enlace que no
  es http(s), campo que no corresponde, nota en un producto con campos y foto apagada
  (al pedir la subida y al registrar el pedido).
- Cada dato es un solo renglón: sin saltos, nadie puede fingir otra línea del pedido.
- En el encargo que carga el dueño, lo que falta se avisa y no bloquea.

## Decisiones
- **La foto llega como enlace en el WhatsApp.** Antes se subía y su clave se perdía.
- **Los campos no cambian el precio.**
- **Dos unidades con los mismos datos son una línea**; el mensaje aclara que valen para todas.
- **Aparte, sin hacer:** la tienda calcula el precio por mayor por línea y el encargo suma
  las líneas del mismo producto. Con datos distintos por unidad, se nota más.
