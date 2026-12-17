# AI Worklog — wacrm

Registro breve de decisiones, estado y pendientes reales. No copiar conversaciones completas; mantener solo lo vigente.

## Estado actual (2026-11-19)
- Compositor del Inbox (`src/components/inbox/message-composer.tsx`) rediseñado: la barra de texto ahora ocupa fila completa, los iconos de adjuntar/+ pasaron a una fila propia debajo, y se quitó el texto de ayuda ("Abre + y elige...") que estorbaba en móvil. Commit `28e3499` en `main`, desplegado a producción en Vercel (dominio `agentfree.vercel.app`).
- Se entregó un tutorial en PDF (Pipelines, Plantillas, Automatizaciones) generado con una cuenta de demostración ("Panadería La Espiga"), sin tocar datos reales.
- Se instaló el `CLAUDE.md` global de Innova App Studio en `~/.claude/CLAUDE.md` y se actualizó el `CLAUDE.md` local de este repo siguiendo la plantilla del Innova Dev Kit.

## Decisiones confirmadas
- Los pushes a GitHub y despliegues se hacen desde la máquina de Jose (el entorno de nube no tiene credenciales de push a este repo).
- Vercel despliega automáticamente a producción al hacer push a `main`.
- Existe una cuenta de demostración separada para tutoriales/capturas; nunca usar datos reales de clientes en ese contexto.
- El disco C: de la máquina de Jose llegó a quedarse sin espacio libre (2026-11-29); se liberaron ~4 GB borrando solo cachés regenerables (npm, Gradle, Edge, Windows Update). Vale la pena vigilar el espacio en disco periódicamente.

## Pendientes reales
- Replicar el `CLAUDE.md` local (misma plantilla del Dev Kit de Innova App Studio) en el repositorio de Servi POS — su carpeta no está conectada en esta sesión de trabajo, falta confirmar carpeta/alcance con Jose.
- El Innova Dev Kit completo (instalador, hooks, skills, subagentes) no se ha implementado como herramienta automatizada; por ahora solo se instalaron el `CLAUDE.md` global y el local de este repo, siguiendo las reglas que describe el kit.

## Próximo paso
Confirmar con Jose si quiere avanzar con el resto de fases del Dev Kit (hooks de calidad, skills, etc.) para wacrm, y resolver el alcance de Servi POS.


## Estado actual (2026-11-29) — Catálogo de Agent Bot: foto de producto
- Se confirmó por auditoría que "Agent Bot" no es un proyecto aparte: es el módulo de ventas/IA ya existente dentro de este mismo repo (wacrm, marca "Agent Free WhatsApp"). El catálogo de Agent Bot es independiente del inventario de Servi POS (dos proyectos Supabase distintos: `qaxiljvzappotizoasdj` aquí, `gvkhyzjrekhnzjqshhgp` en Servi POS) — solo se reutiliza el mismo patrón de diseño (bucket de storage con RLS por cuenta, como en la migración 023), nunca datos compartidos ni sincronización en vivo entre los dos.
- Catálogo del CRM completado a nivel "profesional": ya tenía descripción, precio, categoría, SKU, stock y umbral de stock bajo; se agregó la foto del producto (lo único que faltaba): columna `products.image_url` + bucket `product-images` (migración `049_product_images.sql`, pendiente de aplicar — lectura/escritura pública limitada a 5 MB, solo imágenes, mismo patrón RLS por cuenta que las migraciones 016/020/023). En `catalog/page.tsx`: miniatura en la tabla, selector de foto en el formulario (agregar/cambiar/quitar, con validación de tamaño y manejo de error de subida). Claves de i18n completadas en `es.json` y `en.json`.
- Verificado: `npx tsc --noEmit` compiló limpio (0 errores) después de corregir un error real que yo mismo introduje (el `Button` de este proyecto no soporta `asChild`/Slot; se corrigió con un `input` oculto + `ref` en vez de anidar el input dentro de un Label). JSON de ambos archivos de mensajes validado. **No se terminó de correr `npm run build` completo** (se interrumpió a mitad de ejecución) — pendiente de confirmar que el build de producción también pasa limpio antes de desplegar.
- Se detectó una sesión local de Claude Code corriendo en paralelo sobre este mismo repo (varios procesos `claude`/`node` activos) tocando archivos relacionados (i18n, la misma migración 049). Se usó `edit_block` (falla si el contenido no coincide exactamente) en vez de sobrescritura ciega para evitar pisar ese trabajo.

## Pendiente real (agregado 2026-11-29)
- Aplicar la migración `049_product_images.sql` (actualmente solo existe en archivo, no aplicada al proyecto Supabase de wacrm).
- Terminar de verificar con `npm run build` completo antes de dar por cerrada la función de foto.
- Cambio de dominio de negocio pedido por Jose: la cuenta de demostración debe dejar de ser "Panadería La Espiga" y pasar a ser una tienda de electrónica (bafles, diademas, cargadores, etc.). Aún no implementado — requiere un script de seed/datos de ejemplo, ya que el MCP de Supabase de esta sesión de nube está registrado en modo solo-lectura (no puede escribir directamente a la base de datos real).

## Carrito conversacional / checkout de IA (2026-11-29)

Implementado el equivalente a `create_order`/checkout de la Fase 2-3 del
plan: 4 tools nuevas de IA que permiten al bot armar un pedido completo
dentro de la conversación de WhatsApp, sin intervención humana hasta el
momento del pago.

**Qué se construyó:**
- `add_to_cart`, `remove_from_cart`, `view_cart`, `confirm_order` en
  `src/lib/ai/tools.ts`, implementadas en `src/lib/deals/conversation-cart.ts`.
- Estado del carrito = un `deal` "borrador" por conversación
  (`account_id + contact_id + conversation_id + source='ai_cart'`,
  `order_code IS NULL`), para que sobreviva entre mensajes separados de
  WhatsApp (cada uno es una llamada distinta a `generateReply`).
- `src/lib/deals/orders-pipeline.ts`: busca un stage llamado "Nuevo pedido"
  en cualquier pipeline existente de la cuenta (así reutiliza el pipeline
  "Ventas" ya armado a mano en la demo); si no existe, crea automáticamente
  un pipeline "Pedidos" con 6 stages estándar. Idempotente.
- Migración `050_deal_source.sql`: columna `deals.source` (nullable) para
  distinguir un pedido creado por la IA de uno creado por un humano vía
  `DealForm`.
- Precios respetan los descuentos por volumen existentes
  (`volume_discounts`, mejor regla por cantidad de la línea).
- `confirm_order` asigna el `order_code` con la RPC `assign_order_code` ya
  existente, pero el `deal` NUNCA se marca "ganado" ni se toca ningún campo
  de pago — cumple la regla no negociable: solo un humano confirma el pago.

**Bug real detectado y corregido:** `deals.user_id` es `NOT NULL` y mi
primer intento del insert del carrito no lo seteaba (lo había pasado por
alto pese a haber revisado el esquema de `deals` antes). Lo detecté con
una prueba SQL en vivo del insert exacto contra la base real (no solo con
`tsc`/build), que devolvió `ERROR 23502: null value in column "user_id"`.
Arreglado atribuyendo el deal a `accounts.owner_user_id` (no hay sesión de
usuario humano cuando el pedido lo crea la IA).

**Verificación realizada:**
- `tsc --noEmit`: 0 errores.
- `npm run lint`: 0 errores (64 warnings preexistentes, no relacionados).
- `npm run build` completo (producción): compiló, 62 rutas, `BUILD_ID` fresco.
- Prueba SQL en vivo contra la base real de Supabase: insert de carrito +
  `assign_order_code` ejecutados manualmente, confirmando que todo el flujo
  funciona de punta a punta (se generó y luego se borró un pedido de
  prueba, código AF-0003).

**También se recreó `.env.local`** (había desaparecido del todo en
`E:\InnovaApp\wacrm`, bloqueando cualquier `npm run build`): valores
públicos de Supabase reales, `ENCRYPTION_KEY` nueva generada
criptográficamente (solo para desarrollo local), y `SUPABASE_SERVICE_ROLE_KEY`
/ `META_APP_SECRET` como placeholders — Jose debe completarlos a mano desde
el dashboard de Supabase y Meta for Developers para que el servidor de
desarrollo local funcione con todas las rutas.

**Pendiente (Fase 2/3 del plan):** catálogo virtual navegable (página/PDF),
envío del QR/link del catálogo por WhatsApp, y conectar este carrito con el
resto del flujo de 22 pasos. Fase 4 (pagos) no ha comenzado.

## Catálogo virtual público + envío de QR/link por WhatsApp (2026-11-29)

Siguiente pendiente real de la Fase 3 del plan: que el cliente pueda ver
todo el catálogo de una vez (no solo lo que `check_product` encuentra por
nombre) y que el bot se lo pueda enviar como link/QR por WhatsApp.

**Qué se construyó:**
- Migración `051_public_catalog.sql`: función `get_public_catalog(p_account_id)`,
  `SECURITY DEFINER` (mismo patrón que `peek_invitation` de la 019), para
  que un visitante anónimo pueda leer el catálogo sin que RLS se lo bloquee.
  Nunca devuelve `stock_quantity` exacto — solo una etiqueta derivada
  (`in_stock`/`low_stock`/`out_of_stock`/`made_to_order`), igual que ya
  muestra el catálogo del panel.
- `src/app/api/catalog/[accountId]/route.ts`: endpoint público (sin login),
  con rate-limit por IP (`RATE_LIMITS.catalogView`, 60/min), que llama a
  esa RPC.
- `src/app/catalog/[accountId]/page.tsx` + `layout.tsx`: página pública de
  solo lectura (sin carrito — el carrito real sigue siendo la conversación
  de WhatsApp) con foto, categoría, descripción, precio y disponibilidad.
  Mismo patrón que `/join/[token]` (página cliente + endpoint "peek").
- Nueva tool de IA `send_catalog` en `src/lib/ai/tools.ts`: arma el link
  `${NEXT_PUBLIC_SITE_URL}/catalog/<accountId>`, genera un QR vía
  api.qrserver.com (sin agregar ninguna dependencia npm nueva) y lo envía
  como imagen directo en la conversación con `sendMessageToConversation`.

**Hallazgo real (no relacionado a este código, pero lo bloqueaba en
producción):** `NEXT_PUBLIC_SITE_URL` no estaba configurada en las
variables de entorno de producción de Vercel (solo existía en el
`.env.local` local) — sin ella, el link que arma `send_catalog` habría
salido vacío en producción. Con tu autorización explícita, la agregué en
Vercel (`https://agentfree.vercel.app`, producción + preview). Solo
tendrá efecto en el próximo deploy.

**Verificación realizada:**
- RPC `get_public_catalog` probada en vivo contra la base real (cuenta
  "TecnoHogar Electrónica") — devuelve los 6 productos activos con la
  etiqueta de disponibilidad correcta para cada uno.
- `tsc --noEmit`: 0 errores.
- `npm run lint`: 0 errores, mismas 64 warnings preexistentes.
- `npm run build` completo: 62/62 páginas generadas, `/catalog/[accountId]`
  y `/api/catalog/[accountId]` quedaron registradas como rutas dinámicas.

**Pendiente:** conectar este catálogo + `send_catalog` con el resto del
flujo de 22 pasos del documento original; Fase 4 (pagos) no ha comenzado.

## Fase 4 — Pagos: instrucciones, comprobante y confirmación humana (2026-11-29)

La regla no negociable del documento original: el bot NUNCA confirma un
pago por su cuenta. Todo lo construido aquí está diseñado para que sea
imposible, no solo improbable, que la IA marque un pedido como pagado —
esa capacidad ni siquiera existe en las tools de la IA; solo existe como
una acción humana en Acciones.

**Qué se construyó:**
- Migración `052_payments.sql`: columna `accounts.payment_instructions`
  (texto libre, admin-editable) y tabla nueva `payment_proofs` (mismo
  shape que `returns`: `status` pending/approved/rejected,
  `reviewed_by`/`reviewed_at`, RLS vía `is_account_member(...)` igual que
  el resto del esquema). Las 4 políticas RLS tuvieron que aplicarse a mano
  en el SQL Editor de Supabase — mismo límite ya conocido del conector MCP
  con `CREATE POLICY`/`DELETE` (ver nota técnica de sesiones anteriores).
- Nueva tool de IA `send_payment_instructions`: repite **textual** lo que
  el admin haya puesto en `accounts.payment_instructions`, junto al total
  real del pedido — nunca inventa cuenta bancaria/Nequi/lo que sea; si el
  campo está vacío, responde que un humano se encargará en vez de adivinar.
- Nueva tool de IA `submit_payment_proof`: cuando el cliente dice "ya
  pagué", crea una fila `pending` en `payment_proofs`, enganchando
  automáticamente la imagen entrante más reciente de la conversación como
  comprobante (igual que `create-pending-return.ts`, ver
  `src/lib/payments/create-pending-payment-proof.ts`). Dispara alerta
  admin + push (best-effort, nunca bloquea) hacia `/actions`.
- Campo "Instrucciones de pago" en Configuración → Deals
  (`deals-settings.tsx`): carga/guarda directo contra
  `accounts.payment_instructions`, fuera de `useAuth()` a propósito (solo
  lo necesitan Ajustes y esa tool de IA).
- Nueva sección "Pagos por revisar" en Acciones (`actions/page.tsx`):
  lista `payment_proofs` pendientes con contacto, pedido, nota del cliente
  y link al comprobante. **Aprobar es la única acción de toda la app que
  pone `deals.status = 'won'`** — y gracias a un hallazgo arquitectónico
  clave de esta fase, ese mismo status es el que la sección preexistente
  "Pedidos por despachar" ya usaba como filtro, así que un pedido
  aprobado cae ahí automáticamente sin tocar nada más. Rechazar solo
  marca el comprobante como rechazado y deja el pedido intacto para que
  el cliente reenvíe uno mejor. Ambas acciones avisan al cliente por
  WhatsApp (`notifyOrderStatus`, mismo mecanismo que "en proceso"/
  "despachado").

**Verificación realizada:**
- Las 4 políticas RLS de `payment_proofs` confirmadas en vivo vía
  `pg_policy` después de que corrieras el script manual.
- `tsc --noEmit`: 0 errores.
- `npm run lint`: 0 errores (se corrigió un error real de
  `react/no-unescaped-entities` en el render de la nota del cliente,
  detectado por este mismo lint) — mismas 64 warnings preexistentes.
- `npm run build` completo: 62/62 páginas generadas sin errores nuevos
  (el `ENVIRONMENT_FALLBACK` en `dashboard-shell.tsx` sigue siendo el
  mismo problema preexistente y no bloqueante de siempre).
- Prueba en vivo contra la base real: insertar un `payment_proofs` de
  prueba, aprobarlo (poniendo `deals.status='won'`) y confirmar que el
  pedido efectivamente cumple el filtro de "Pedidos por despachar"
  (`status='won' AND dispatched_at IS NULL`). Fila de prueba limpiada
  después (con un DELETE manual tuyo, por el mismo límite del conector).

**Pendiente:** notificaciones automáticas de cada cambio de estado más
allá de pago/despacho (Fase 5), conectar catálogo+carrito+pagos como un
flujo único de punta a punta, y Fase 8 (documentación) sigue sin
empezar.

## Fase 7 — Validación (2026-11-29)

El documento original de "30 escenarios obligatorios" no estaba
disponible en esta sesión (se buscó en `docs/` y en el historial de la
conversación sin encontrarlo — aparentemente se entregó en una sesión
anterior que ya no está accesible). Con tu autorización explícita, se
diseñó un set propio de 33 escenarios (más de los 30 mínimos) cubriendo
las 5 categorías pedidas, documentado completo en `docs/TESTING.md`.

Metodología: cada escenario queda marcado con exactamente una de tres
etiquetas honestas — nunca se afirma "funciona" sin haberlo
comprobado:
- ✅ **Verificado en vivo** — ejecutado de verdad contra la base real.
- 🔍 **Verificado por código/esquema** — se leyó el código fuente o la
  definición en la base (función, trigger, política RLS) que decide el
  comportamiento, pero no se ejecutó en esta sesión.
- ⚠️ **Requiere prueba manual** — no se puede verificar desde aquí (se
  explica el motivo en cada caso, p. ej. el acceso de este sesión a la
  base usa el rol de servicio que se salta RLS, así que no sirve para
  probar aislamiento entre cuentas; o no hay un servidor desplegado
  para probar carga/rate-limit real).

Resultado: 8 escenarios verificados en vivo, 23 verificados por
código/esquema, 2 que requieren prueba manual tuya, y **1 hallazgo real
sin resolver**:

**Hallazgo — condición de carrera en el stock.** Se rastreó la cadena
completa de triggers de Postgres que descuenta inventario
(`deals_stock_on_status_change` → `handle_deal_status_stock_change()` →
`adjust_stock_for_deal()` → `adjust_product_stock()`, leída función por
función con `pg_get_functiondef`). El stock de un producto **no** se
descuenta al agregarlo al carrito ni al confirmar el pedido — se
descuenta únicamente en el momento en que un humano aprueba el
comprobante de pago desde Acciones (Fase 4). El trigger nunca deja el
stock en negativo (usa `GREATEST(stock + ajuste, 0)`), pero no hay
ningún bloqueo que impida que dos clientes reserven casi al mismo
tiempo la última unidad de un producto antes de que cualquiera de los
dos pague — ambos pedidos pueden llegar a "confirmado" aunque solo
había una unidad real. No se tocó nada de esto: es un cambio de regla
de negocio de inventario y, siguiendo tu instrucción de no alterar
reglas de negocio sin revisar los efectos primero, quedó documentado en
`docs/TESTING.md` (escenario 20) pendiente de tu decisión.

También se confirmaron en código, sin necesidad de corregir nada,
varias protecciones que ya existían y eran mejores de lo que se había
asumido al diseñar los escenarios: `submit_payment_proof` ya rechaza un
segundo comprobante si hay uno pendiente para el mismo pedido; el
webhook de WhatsApp tiene un índice único (`idx_messages_...`) que
evita procesar dos veces un mismo mensaje reenviado por Meta (issue
#367); y cada tool de la IA está aislada en su propio try/catch, así
que un fallo de una no puede tumbar la conversación completa.

**Pendiente:** Fase 5 (notificaciones automáticas) y Fase 8
(documentación) — ver abajo la Fase 3 (flujo punta a punta), ya
completada.

## Condición de carrera de stock — resuelta (2026-11-29, migración 053)

Tu decisión sobre el hallazgo de arriba: descontar el stock al
terminar de agendar el pedido (`confirm_order`), no al aprobar el
pago.

**Qué cambió:**
- `deals.stock_applied` (boolean nuevo) — registra si el stock de ESE
  pedido está descontado del inventario ahora mismo.
- `reserve_stock_for_deal(deal_id)` (función nueva) — llamada desde
  `confirm_order` (`src/lib/deals/conversation-cart.ts`) justo antes
  de asignar el `order_code`. Descuenta, de forma atómica y
  todo-o-nada, el stock de cada item con `track_stock=true` del
  carrito. Si algún producto ya no tiene suficiente, aborta la
  función completa (nada queda parcialmente descontado) y
  `confirm_order` le dice al cliente que ajuste la cantidad y vuelva a
  confirmar — sin asignarle `order_code` al pedido fallido.
- `handle_deal_status_stock_change` y `handle_deal_delete_stock_restore`
  (los triggers que ya existían) se generalizaron para usar
  `stock_applied` en vez de asumir "solo los pedidos 'won' tienen
  stock descontado": no descuentan dos veces si ya estaba reservado
  al confirmar, y sí restauran el stock en cualquier cancelación
  (`cancel_order`, que solo pone `status='lost'`, no necesitó ningún
  cambio de código) o borrado de pedido.

**Verificado en vivo** contra la base real, con un producto y dos
pedidos de prueba (limpiados después): reservar 3 de 5 unidades bajó
el stock a 2; un segundo pedido pidiendo 5 cuando solo quedaban 2
falló limpio sin descontar nada; cancelar el primer pedido devolvió el
stock a 5 automáticamente; y el camino legado (un pedido marcado
"won" directo, sin pasar por `confirm_order`) sigue descontando igual
que antes, sin duplicar. También pasaron `tsc --noEmit`, `npm run
lint` (0 errores, mismas 64 warnings de siempre) y `npm run build`
(62/62 páginas).

**Deliberadamente sin cambiar:** no hay vencimiento automático para un
pedido confirmado pero nunca pagado — el stock queda reservado hasta
que un humano lo cancele o apruebe el pago. Si en la práctica
aparecen pedidos fantasma acumulando reservas, se puede agregar un
job de expiración después.

## Fase 3 — Flujo punta a punta conectado (2026-11-29)

El documento original de "22 pasos" referenciado como pendiente no
estaba en ningún lado del repo (se buscó explícitamente). Con tu
autorización ("conectá vos el flujo"), se reconstruyó el ciclo
completo leyendo el código real y se documentó en
`docs/ORDER_FLOW.md`: descubrimiento → carrito → confirmación → pago
→ preparación/despacho → post-venta. De ahí salieron dos huecos
reales de conexión, ambos corregidos, y uno detectado y dejado para
tu decisión.

**1. El aviso de política de envío nunca llegaba a un pedido creado
por la IA — corregido.** La etapa del pipeline marcada
`send_dispatch_terms` (en tu cuenta real: "Confirmado", dentro del
pipeline "Ventas") solo se disparaba cuando un humano movía la
tarjeta en el kanban o guardaba el formulario a mano.
`confirm_order` nunca cambiaba la etapa del pedido — se quedaba para
siempre en "Nuevo pedido", así que ningún pedido real creado por el
bot disparaba jamás ese aviso. Ahora `confirm_order` mueve el pedido
a esa etapa y dispara el aviso una sola vez, reusando la misma
lógica de elegibilidad que ya usaba el camino manual
(`checkDispatchTermsEligible` en `src/lib/deals/dispatch-terms.ts`),
pero enviando el mensaje directo vía `sendMessageToConversation` (el
mismo núcleo que ya usa `send_catalog`) en vez de la ruta HTTP
autenticada, que no funciona desde código de servidor sin sesión
humana.

**2. Las devoluciones aprobadas/rechazadas no avisaban al cliente —
corregido.** `reviewPayment`, `markInProcess` y `markDispatched` (en
Acciones) ya notificaban al cliente al cambiar de estado;
`reviewReturn` era la única excepción — el cliente nunca se enteraba
del resultado de su propia solicitud de devolución. Ahora llama al
mismo `notifyOrderStatus` que las otras, con el código de pedido
cuando está disponible.

**3. El catálogo público no tiene forma de volver a WhatsApp —
detectado, NO corregido.** `/catalog/[accountId]` es de solo lectura
por diseño, pero no tiene ningún link de vuelta al negocio.
Arreglarlo bien requeriría guardar un número de WhatsApp público
nuevo (`whatsapp_config` solo tiene el `phone_number_id` interno de
Meta y el access token, ninguno mostrable) — es una funcionalidad
nueva, no una conexión de algo que ya existe, así que quedó como
hallazgo para tu decisión en vez de un arreglo a medias.

**4. El tope de 3 pasos de herramientas por respuesta
(`MAX_TOOL_STEPS` en `generate.ts`) — verificado, no es un bug.** Es
una salvaguarda deliberada y documentada en el propio código; ante el
límite cede a un humano (`handoff`) en vez de fallar o dejar un
pedido a medias.

**Verificado:** `tsc --noEmit`, `npm run lint` (0 errores) y `npm run
build` (62/62 páginas) limpios después de ambos arreglos.
**No verificado con un envío real de WhatsApp** — ni el aviso de
política de envío ni la notificación de devolución se probaron
disparando un mensaje real a un contacto, para no mandar un mensaje
real sin autorización. El próximo pedido/devolución real será la
primera prueba en vivo; si preferís una prueba controlada con un
contacto de prueba antes, se puede hacer.


## Sesión 2026-11-30 — prueba real, bug de silencio total, Fase 5/6/8

**Diagnóstico de "el bot no contesta" (reporte real de Jose, prueba en
vivo):** tres causas distintas confirmadas, no una sola:
1. Un Flow viejo ("Catálogo por WhatsApp") con contenido fijo de
   pastelería interceptaba el mensaje antes que la IA — puesto en
   `draft`.
2. La clave de Gemini está en el plan gratis de Google AI Studio (20
   solicitudes/día, no tiene relación con una suscripción personal
   "Plus"/Gemini Advanced — son dos facturaciones de Google distintas).
   Confirmado con el log exacto de Vercel en el momento de la prueba de
   Jose (03:05:45 UTC): `Quota exceeded... Free Tier`. Pendiente decisión
   de Jose: activar facturación (depósito mínimo $5 USD) o cambiar de
   proveedor.
3. **Corregido:** cuando el despacho de la IA fallaba de verdad (no el
   modelo negándose a responder, sino un error real: clave inválida,
   cuota agotada, red caída), el sistema solo lo registraba en el log del
   servidor — el cliente se quedaba sin respuesta y Jose nunca se
   enteraba. Ahora `dispatchInboundToAiReply` (`src/lib/ai/auto-reply.ts`)
   también pausa el bot en ese chat y avisa al dueño por WhatsApp/push,
   igual que ya hacía el camino de "modelo se niega a responder".

**Catálogo público → WhatsApp: hallazgo de la sesión anterior, resuelto.**
El carrito + botón "Enviar pedido por WhatsApp" agregado el 2026-11-29
(migración `054_catalog_cart_whatsapp_number.sql`, columna
`whatsapp_config.display_phone_number`) ya cierra el hallazgo que quedó
pendiente en la Fase 3 ("el catálogo no tiene forma de volver a
WhatsApp"). Confirmado en vivo: `get_public_catalog` devuelve
`whatsapp_number` real.

**Fase 5 (notificaciones automáticas) — investigado, no implementado.**
Revisados los triggers de Postgres de `deals`, `returns`,
`payment_proofs` y `conversations`: ninguno envía notificaciones por
WhatsApp — todo el aviso al cliente vive en código de aplicación,
enganchado a acciones puntuales (`confirm_order`, marcar en proceso,
marcar despachado, aprobar/rechazar pago, revisar devolución). Hallazgo
real: cualquier cambio de estado que NO pase por esos caminos
específicos — mover la tarjeta a mano en el Kanban de Pipelines,
editar el pedido directo desde el formulario, o cancelar manualmente —
no le avisa nada al cliente hoy. Falta confirmar con el código de esas
pantallas (Kanban, formulario de deal) si hay algún otro hueco; no se
implementó ningún cambio todavía, queda como el alcance real de la
Fase 5.

**Fase 6 — perdida, sin reconstruir.** El documento original de las 8
fases no está en el repo (igual que los "30 escenarios" y los "22
pasos" de sesiones anteriores) y Jose confirmó que lo creó en un
archivo local de su computador que ya no tiene guardado en ningún lado
accesible. No se sabe qué cubría. Pendiente de decisión de Jose:
reconstruirla desde cero o descartarla del plan.

**Fase 8 (documentación) — primer borrador entregado.** Nuevo archivo
`docs/GUIA_CATALOGO_PEDIDOS.md`: guía operativa para el dueño del
negocio (no para desarrolladores) del flujo completo cliente →
catálogo → carrito → pago → despacho, el panel interno, las reglas
fijas del sistema, y las limitaciones conocidas (Fase 5 incompleta,
Fase 6 perdida). Pendiente de que Jose lo revise y ajuste tono/alcance
antes de darlo por definitivo.

**Verificado:** `tsc --noEmit` y `npm run lint` limpios (0 errores,
mismas 64 warnings preexistentes) después del cambio en
`auto-reply.ts`.


## Sesión 2026-11-30 (continuación) — plan original recuperado, Fase 5 cerrada, Fase 8 real

Jose compartió el artifact original del plan de 8 fases (se creía perdido —
vivía en Claude, no en su PC apagado). Esto reveló que la reconstrucción
hecha más temprano hoy desde `AI_WORKLOG.md` tenía los nombres/alcance de
fases distintos al plan real. Con el documento real en mano:

- **Fase 1 (Auditoría):** casi completa. Jose confirmó las 2 preguntas
  pendientes: (a) alcance "cuenta" = single-tenant por ahora (el esquema
  soporta multi-tenant pero no se usa), (b) sí quiere integración con
  Google Calendar real (OAuth), pero el alcance exacto de qué se agenda
  todavía no quedó definido — ver `docs/ORDER_MANAGEMENT.md` y
  `docs/OWNER_ACTIONS.md`.
- **Fase 5 (Entrega/logística — notificaciones automáticas):** cerrada hoy.
  Se confirmó que no hay triggers de base de datos para avisos al cliente
  (consulta directa a `pg_trigger`/`pg_get_triggerdef` sobre
  `deals`/`returns`/`payment_proofs`) y se revisó cada lugar donde
  `deals.status` puede cambiar. El único gap real encontrado:
  `handleStatusChange` en `src/components/pipelines/deal-form.tsx` (botones
  "Marcar ganado/perdido") nunca avisaba al cliente — corregido, ahora
  notifica por WhatsApp igual que `reviewPayment`/`markInProcess`/
  `markDispatched`/`reviewReturn`. Se confirmó que mover una tarjeta en el
  Kanban de Pipelines NO es un gap (solo cambia `stage_id`, nunca
  `status`/`in_process_at`/`dispatched_at`). `tsc --noEmit` y `npm run lint`
  limpios (0 errores, mismas 64 advertencias preexistentes); `npm run build`
  completo verificado en la máquina de Jose: compiló las 62 rutas sin
  errores (incluido `/reset-password`, que en el entorno de nube siempre
  fallaba solo por falta de `.env.local` real). Detalle en `docs/ORDER_FLOW.md`
  hallazgo 5.
- **Fase 8 (Documentación):** los documentos reales que pedía el plan
  original — no el borrador genérico de la sesión anterior — ya están
  escritos y en el repo: `docs/SALES_FLOW.md`, `docs/PAYMENTS.md`,
  `docs/ORDER_MANAGEMENT.md`, `docs/ARCHITECTURE.md`, `OWNER_ACTIONS.md`
  (`docs/TESTING.md` ya existía). `CLAUDE.md` también se actualizó con una
  sección nueva "Agent Bot" (regla de pago no negociable, independencia del
  catálogo vs. Servi POS, dónde viven las notificaciones). El borrador
  anterior (`docs/GUIA_CATALOGO_PEDIDOS.md`) se mantiene como complemento en
  lenguaje no técnico para Jose, no reemplaza estos documentos técnicos.
- **Artifact del plan de trabajo** (`https://claude.ai/artifact/5cQFH92U6At2X8KZRXTqhA`)
  actualizado para reflejar todo lo anterior.
- **Pendiente real, no resuelto:** alcance exacto de la integración con
  Google Calendar (qué se agenda — entregas, citas, o algo distinto);
  requiere además que Jose configure credenciales OAuth de Google en Google
  Cloud Console antes de poder construir nada. Fase 6 del documento original
  (más allá de integraciones ya cubiertas) sigue sin aparecer en ningún
  lado — Jose no tiene otra copia.


## Tablero automático + Pedidos (2026-12-17)
- Migraciones **065** (endurecer RPCs SECURITY DEFINER), **066** (bandeja de eventos de webhook, `docs/WEBHOOK_INBOX.md`) y **067** (vista `conversation_board` + tabla `conversation_appointments`) aplicadas en Supabase por la sesión coordinadora (autorizado por Jose). Código sin commitear al cierre de esta ronda.
- Se quitó el kanban manual: `/pipelines` ahora hace `permanentRedirect("/orders")`. Nuevo `/board` (4 columnas automáticas, "Ver cerradas", tiempo real vía `use-board.ts`, estados de carga/vacío/error) y nuevo `/orders` (lista de deals del pipeline "Pedidos" con desplegable de etapa). Sidebar: "Pipelines" → "Tablero" + "Pedidos". El código de deals/stock/pagos/Acciones no se tocó.
- Lógica compartida: `src/lib/deals/move-stage.ts` (`moveDealToStage`, extraída tal cual del antiguo `handleDealMoved`: UPDATE `stage_id` + `maybeSendDispatchTerms`), `findOrdersPipeline` en `orders-pipeline.ts` (`ensureOrdersStage` ahora la reutiliza, mismo comportamiento), `src/lib/board/cards.ts` (agrupado puro) y `details.ts` (vista previa del último mensaje).
- Inbox: sección "Agenda" en el panel de contacto (`schedule-appointment.tsx`): agendar (POST `/api/appointments`) y cancelar cita futura (PATCH). La conversación pasa sola a Agendada/vuelve por la vista SQL.
- `middleware.ts`: se agregaron a las rutas protegidas `/board`, `/orders`, `/actions`, `/billing`, `/returns`, `/notifications`, `/flows`, `/agents` (no `/catalog`: `/catalog/[accountId]` es público).
- i18n: namespaces nuevos `Board`, `Orders` y claves `Inbox.sidebar.schedule*`, `Sidebar.board/orders`, `Header.board/orders` en es/en/ko.
- Verificado: `npx tsc --noEmit` limpio; ESLint sobre los archivos tocados 0 errores; `npx vitest run` 107 archivos / 1070 tests pasan; `next dev` (puerto 3100) sin errores de consola y `/board` y `/orders` sin sesión redirigen a `/login`.
- **No verificado:** render autenticado de `/board`, `/orders` y del diálogo Agendar (la sesión de Playwright no tiene login de la app; no se ingresaron contraseñas), ni el cambio de etapa real con envío de WhatsApp. `npm run build` completo no se corrió en esta ronda.
- Pendientes: probar con sesión real (columnas, tiempo real, agendar/cancelar, cambio de etapa); decidir si se borran los componentes del kanban sin uso (`pipeline-board.tsx`, `deal-card.tsx`, `pipeline-settings.tsx`, `pipeline-analytics.tsx`) y las claves i18n `Pipelines.page.*` huérfanas; el aviso de WhatsApp al marcar pagado/cancelado sigue solo en `deal-form.tsx` y Acciones.


## Panel de contacto (Ficha + Notas) y tools de agenda de la IA (2026-12-17)
- Inbox, `contact-sidebar.tsx`: nueva seccion **Ficha** (`contact-ficha-card.tsx`, helper puro `src/lib/inbox/ficha.ts`): lista solo-lectura de los campos personalizados del contacto que tienen valor (etiqueta = `field_name`), con estados cargando/vacio/error+reintentar y cliente de usuario (RLS). Se relee al cambiar el `last_message_at` de la conversacion (prop `refreshKey` desde `inbox/page.tsx`) y al volver a la pestana; `contact_custom_values` NO esta en la publicacion realtime y no se creo infraestructura nueva. Enlace "Editar" (solo con permiso de enviar) a `/contacts?contact=<id>`: `contacts/page.tsx` ahora abre la ficha completa si trae ese parametro.
- Notas: `contact-note-input.tsx` guarda el borrador por contacto en localStorage mientras se escribe (reusa `readDraft/writeDraft` de `src/lib/inbox/drafts.ts` con `noteDraftKey`), lo restaura al volver y lo borra solo si la nota se guardo; leyenda "Solo la ve tu equipo; el cliente nunca". Modelo de datos (`contact_notes`) sin cambios; ahora hay aviso si falla el guardado.
- `schedule-appointment.tsx` (Agenda del panel): suscripcion realtime a `conversation_appointments` de la conversacion, para que una cita creada por la IA aparezca sola.
- IA: tools `schedule_appointment` y `cancel_appointment` (`src/lib/ai/tools.ts` + `src/lib/ai/appointment-tools.ts`). Inserta en `conversation_appointments` con `source='ai'`; hora futura obligatoria, hora local interpretada en `America/Bogota` (`accounts` no tiene zona horaria; parseo en `src/lib/time/zoned.ts`), duracion 30 min por defecto (5-240), idempotente por `starts_at`, maximo 3 citas futuras activas por conversacion, Google Calendar best effort. `conversationId` viene de `ToolContext`. `cancel_appointment` solo cancela citas `source='ai'` (no las del equipo ni las de pedidos) y no borra el evento de Google Calendar (igual que el PATCH manual). La IA solo agenda: no toca `deals.status` ni las reglas de `cancel_order`. `buildSystemPrompt` ahora recibe `now` y da la fecha/hora actual de Bogota para resolver "manana".
- i18n es/en/ko: `Inbox.sidebar.ficha*`, `noteLegend`, `noteAutosave`, `noteSaveFailed`, `addNote`. No hay migracion nueva.
- Pendiente: probar con sesion real (render de Ficha/Notas, IA agendando de verdad y viendo la tarjeta pasar a Agendada); decidir si se quiere borrar el evento de Google Calendar al cancelar; una zona horaria por cuenta cuando exista una cuenta fuera de Colombia.

## WhatsApp robusto, Fase 2 (2026-12-17)
- **Reproceso automatico de la bandeja** (`webhook_events_inbox`): `processWebhook` se extrajo tal cual de `webhook/route.ts` a `src/lib/whatsapp/process-webhook.ts` (route.ts solo puede exportar handlers) con `opts.replay`. Nuevo `src/lib/whatsapp/webhook-reprocess.ts` + ruta `GET|POST /api/whatsapp/webhook/reprocess` (secreto `x-cron-secret`=`AUTOMATION_CRON_SECRET`, o `Authorization: Bearer` con ese o `CRON_SECRET`): filas `failed`/`pending` de mas de 5 min con `attempts < 5`, max 10 por corrida, reclamo por compare-and-swap en `attempts`. **No se registro en `vercel.json`** (ningun cron del repo esta ahi: los otros dos se llaman con pinger externo; Hobby solo permite 1 vez al dia). Idempotencia analizada y documentada en `docs/WEBHOOK_INBOX.md`: el mensaje entrante ya se deduplica por el upsert unico `(conversation_id, message_id)`, asi que reprocesar nunca duplica IA/flows/automatizaciones/webhooks; consecuencia: si la corrida original guardo el mensaje y murio despues, esos efectos NO se recuperan (decision segura). Estados de entrega ahora son forward-only en `messages` (antes cualquier estado pisaba) y el replay no reenvia `message.status_updated`.
- **Errores de Meta en estados de entrega**: `errors[0]` de un status `failed` se guarda en `messages.error_code` / `error_message` (migracion `069_message_delivery_errors.sql`, NO aplicada; el codigo tolera su ausencia: reintenta el UPDATE sin esas columnas) y en `broadcast_recipients.error_message` (columna existente). Mapa de codigos verificado contra la pagina oficial de Meta en `src/lib/whatsapp/meta-errors.ts` + `Inbox.metaErrors` (es/en/ko); la burbuja fallida lo muestra (`FailureReason` en `message-bubble.tsx`; el comparador del `memo` de `MessageRow` compara por referencia del mensaje, no se toco).
- **Ventana de 24 h en servidor**: `sendMessageToConversation` (core de `/api/whatsapp/send`, `/api/v1/messages` y envios internos) rechaza todo salvo plantillas con `SendMessageError('outside_24h_window', ..., 409)` si el ultimo mensaje entrante tiene >= 24 h o no hay ninguno (regla compartida con la UI en `src/lib/whatsapp/session-window.ts`; falla abierto si la consulta falla). `/api/whatsapp/send` devuelve ahora `{ error, code }`; el hilo del inbox traduce `outside_24h_window` y marca la burbuja con 131047.
- **Token vencido (Meta 190)**: `MetaApiError` (status/code/retryAfter) y `src/lib/whatsapp/token-health.server.ts` (solo servidor): en el primer 190 marca `whatsapp_config.status='disconnected'` + `last_registration_error` (columnas existentes, sin migracion) y avisa con push nativo (`sendAccountPush`); un solo aviso porque el UPDATE es condicional a `status='connected'`; guardar el config de nuevo (que verifica el token) lo re-arma. Enganchado en las rutas servidor que llaman al core de envio (`/api/whatsapp/send`, `/api/v1/messages`, `notify-deal-won`; el core solo propaga `SendMessageError.metaError` porque es alcanzable desde el navegador y NO puede importar push/firebase-admin) y en `flows/meta-send.ts` y `automations/meta-send.ts`. NO enganchado: el envio del link de catalogo en `ai/tools.ts` (archivo ajeno, error tragado) y `dispatch-terms` (cliente). NO enganchado: difusiones (`broadcast-core.ts`, el plan no lleva `accountId`) ni la sincronizacion de plantillas.
- **Reintentos con backoff** en `meta-api.ts` solo para envios de mensajes y solo ante 429/5xx explicitos (2 reintentos, jitter, `Retry-After` hasta 8 s); nunca red/timeout ni 4xx.
- **No se hizo (a proposito):** difusiones que se cortan a 60 s, STOP/opt-out y Embedded Signup (cambios grandes, fuera de alcance); aviso dentro de la app (banner) de WhatsApp desconectado: la tabla `notifications` solo admite el tipo `conversation_assigned`.
- Pendiente: aplicar `069` antes de desplegar; programar el pinger de `/api/whatsapp/webhook/reprocess`; probar con trafico real de Meta (un `failed` real con `errors`, un 190 real, el reproceso contra filas reales).
