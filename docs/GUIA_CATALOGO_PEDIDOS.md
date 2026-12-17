# Guía: Catálogo, Carrito por WhatsApp y Pagos

> Borrador de la Fase 8 (documentación) — cubre todo lo construido en las
> Fases 2 a 4 y 7 del plan. Pensada para ti y para el dueño de cada
> negocio que use "Agent Free WhatsApp", no para desarrolladores (eso ya
> está en `docs/AI_WORKLOG.md`, `docs/TESTING.md` y `docs/ORDER_FLOW.md`).
> Falta confirmar: alcance exacto que querías para esta fase, y agregar
> capturas de pantalla una vez esté en tu repo.

## 1. ¿Qué hace el sistema por el cliente, de principio a fin?

1. **El cliente escribe por WhatsApp** ("hola", "catálogo", "quiero un producto", etc.)
2. **El bot responde con el catálogo**: puede mandar el link/QR de la
   página pública del catálogo, o buscar un producto puntual si el
   cliente lo nombra.
3. **El cliente arma su pedido dentro del mismo chat**: le dice al bot
   qué quiere y en qué cantidad; el bot va guardando un carrito interno
   (no visible para el cliente como un carrito de compras, pero el bot
   sabe en todo momento qué lleva el pedido).
4. **El cliente confirma el pedido.** En ese momento:
   - El pedido queda registrado en el pipeline de "Ventas" en la etapa
     "Nuevo pedido" → pasa automáticamente a "Confirmado".
   - Se reserva el stock de cada producto (si el producto controla
     inventario) — si ya no alcanza, el bot le avisa al cliente y le
     pide ajustar la cantidad, sin crear un pedido fantasma.
   - El cliente recibe automáticamente la política de envío/entrega
     configurada.
5. **El cliente manda el pago** (instrucciones que tú configuraste:
   Nequi, transferencia, lo que sea) y cuando ya pagó, le dice al bot
   "ya pagué" (o similar) adjuntando el comprobante.
6. **Un humano revisa el comprobante** en Acciones → "Pagos por
   revisar". Nunca lo aprueba el bot solo.
   - Si se **aprueba**: el pedido pasa a "Pedidos por despachar" y el
     cliente recibe un WhatsApp confirmando.
   - Si se **rechaza**: el cliente recibe un aviso para que mande un
     comprobante correcto; el pedido no se pierde.
7. **Tú marcas "en proceso"** cuando empiezas a preparar el pedido → el
   cliente recibe aviso.
8. **Tú marcas "despachado"** cuando sale el pedido → el cliente recibe
   aviso.
9. **Devoluciones**: si el cliente pide devolver algo, también queda
   registrado y, al aprobar o rechazar la devolución, el cliente recibe
   la respuesta automáticamente.

## 2. El catálogo virtual

- Cada negocio tiene una página pública de solo lectura:
  `https://agentfree.vercel.app/catalog/<ID de la cuenta>`
- Muestra foto, nombre, categoría, descripción, precio y disponibilidad
  de cada producto activo — **nunca** la cantidad exacta de stock (solo
  una etiqueta: disponible / stock bajo / agotado / por pedido).
- Tiene un **carrito de selección**: el visitante puede marcar cantidades
  y, al final, un botón que arma un mensaje de WhatsApp con el pedido y
  abre `wa.me` directo al número del negocio — el cliente solo tiene que
  darle "enviar". Nada se procesa automáticamente desde la página web;
  el pedido real siempre se confirma dentro de la conversación de
  WhatsApp.
- El bot también puede mandar este link (o un código QR) directamente en
  el chat cuando el cliente pide ver el catálogo.

## 3. El panel interno — qué hace cada sección

- **Catálogo** (`/catalog`): administrar productos — nombre, precio,
  categoría, SKU, foto, stock y umbral de stock bajo.
- **Pipelines**: el Kanban de pedidos (pipeline "Ventas"), para ver y
  mover pedidos manualmente si hace falta.
- **Acciones**: el lugar operativo del día a día —
  - "Pagos por revisar": aprobar o rechazar comprobantes.
  - "Pedidos por despachar": marcar en proceso / despachado.
  - Devoluciones pendientes.
- **Configuración → Deals**: ahí se escriben las instrucciones de pago
  que el bot repite textual al cliente (nunca inventa cuenta bancaria).

## 4. Reglas que nunca cambian (por diseño)

- El bot **nunca** confirma un pago por su cuenta — eso es siempre una
  acción humana en Acciones.
- El bot **nunca** muestra la cantidad exacta de stock al cliente, ni en
  el chat ni en el catálogo público.
- Un segundo comprobante no se acepta si ya hay uno pendiente de revisar
  para el mismo pedido (evita duplicados).
- Un mismo mensaje de WhatsApp reenviado por error nunca se procesa dos
  veces (protección a nivel de base de datos).

## 5. Lo que falta / limitaciones conocidas (honestidad primero)

- **Notificaciones automáticas (Fase 5) — no está completa.** Hoy el
  aviso al cliente solo se dispara desde botones específicos de Acciones
  (en proceso, despachado, pago aprobado/rechazado, devolución resuelta,
  política de envío). Si un pedido se mueve de otra forma — por ejemplo
  arrastrando la tarjeta en el Kanban de Pipelines directamente, o
  editando el pedido a mano — el cliente puede quedarse sin aviso.
  Recomendación: hasta que esto se cierre, mover pedidos siempre desde
  los botones de Acciones, no desde el Kanban.
- **Falla técnica de la IA sin aviso — corregido hoy.** Antes, si el
  proveedor de IA fallaba (cuota agotada, error de red, etc.), el
  cliente se quedaba sin respuesta y nadie se enteraba. Ahora el sistema
  pausa el bot en ese chat y te avisa por WhatsApp/push — pendiente de
  subir a producción.
- **Vencimiento de pedidos reservados**: si un cliente confirma un
  pedido y nunca paga, el stock queda reservado indefinidamente hasta
  que un humano lo cancele o apruebe el pago. No hay vencimiento
  automático todavía (se puede agregar después si hace falta).
- **Fase 6 del plan original**: no se sabe qué cubría — el documento
  original se perdió (se creó en un computador que ya está apagado/no
  tiene el archivo guardado en ningún otro lado conocido). Pendiente de
  tu decisión: reconstruirla desde cero o descartarla.

---
*Este documento es un borrador generado el 2026-11-30, sin acceso al
repositorio en este momento (el computador donde vive el código estaba
apagado). Falta integrarlo formalmente a `docs/` y revisar el tono/nivel
de detalle contigo antes de darlo por definitivo.*
