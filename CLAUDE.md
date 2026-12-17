@AGENTS.md

# wacrm (Agent Free WhatsApp)

## Objetivo
CRM para WhatsApp Business: bandeja de entrada de conversaciones, pipelines de negocios (deals/CRM), plantillas de mensajes de WhatsApp, automatizaciones, catálogo de productos y mensajes interactivos. Pensado para que agentes humanos atiendan clientes reales por WhatsApp dentro de una sola app.

## Stack verificado
- Next.js (versión con cambios respecto al Next.js "de serie" — ver AGENTS.md: revisar `node_modules/next/dist/docs/` antes de usar una API que no se reconozca).
- TypeScript, Tailwind CSS.
- Supabase (Postgres + Auth + Storage) como backend — proyecto con migraciones en `supabase/migrations/`.
- next-intl para i18n (`messages/es.json`, `en.json`, `ko.json`).
- Vitest para pruebas, ESLint + Prettier para formato/análisis.
- Capacitor (`@capacitor/android`) — la app también empaqueta una versión Android (ver carpeta `android/`).
- Despliegue en Vercel (proyecto `agent-free`, dominio de producción `agentfree.vercel.app`), con deploy automático al hacer push a `main` en GitHub (`joseluiscastro0820-ai/agent-free`). Renombrado desde `wacrm` (2026-12-17): el repo upstream `ArnasDon/wacrm`, los alias antiguos de Vercel (`wacrm-innovap-app.vercel.app` = callback del webhook de Meta) y los nombres internos funcionales (prefijo de API key `wacrm_live_`, cabecera `X-Wacrm-Signature`, claves de localStorage `wacrm:*`/`wacrm-locale`) NO se renombran a propósito.

## Arquitectura
- `src/app/` — rutas de Next.js (App Router).
- `src/components/` — componentes de UI, incluido `src/components/inbox/message-composer.tsx` (compositor de mensajes del inbox).
- `src/hooks/`, `src/lib/`, `src/types/`, `src/i18n/`.
- `supabase/migrations/` — esquema de base de datos; `supabase/ci/`.
- `android/` — proyecto Capacitor para la app Android.

## Comandos comprobados
- Instalar: `npm install`
- Ejecutar (dev): `npm run dev`
- Formatear: `npm run format` (o `npm run format:check` solo para verificar)
- Analizar: `npm run lint` (eslint) / `npm run typecheck` (`tsc --noEmit`)
- Probar: `npm test` (vitest run)
- Compilar: `npm run build` — en el entorno de nube de Claude esto falla solo en el prerender estático de `/reset-password` por falta de variables reales de Supabase (`.env.local` real); no es un problema del código. En la máquina de Jose (con `.env.local` real) es la build autoritativa.

## Reglas específicas
- Push a GitHub y despliegues a producción: hacerlos desde la máquina de Jose (con credenciales propias), nunca intentar `git push` desde un entorno de nube sin esas credenciales.
- No enviar mensajes reales de WhatsApp ni activar automatizaciones externas sin autorización explícita de Jose.
- Proteger tokens, claves de WhatsApp Business API y datos de conversaciones reales; nunca incluirlos en código, logs o capturas.
- Existe una cuenta de demostración (negocio ficticio "Panadería La Espiga") usada para generar tutoriales y capturas — nunca mezclar esos datos de prueba con la cuenta real de Jose, ni usar datos reales de clientes para demos o tutoriales.
- Cambios de layout/UI deben verificarse visualmente (capturas o mockup estático) cuando no se pueda probar en una conversación real.

## Agent Bot (ventas, pedidos y pagos automatizados por WhatsApp)
Vive dentro de este mismo repo — no es un proyecto aparte. Detalle técnico completo en `docs/SALES_FLOW.md`, `docs/PAYMENTS.md`, `docs/ORDER_MANAGEMENT.md` y `docs/ARCHITECTURE.md`; qué debe hacer Jose manualmente en `docs/OWNER_ACTIONS.md`.

- **Regla no negociable:** ningún tool de IA (`src/lib/ai/tools.ts`, `src/lib/deals/conversation-cart.ts`) escribe jamás `deals.status='won'`. Solo un humano marca un pedido como pagado — aprobando un comprobante desde Acciones, o cambiando el estado a mano desde el formulario del pedido (`src/components/pipelines/deal-form.tsx`, abierto desde `/orders`). Única excepción que escribe `status`: `cancel_order` (→ `'lost'`), con el guard descrito en la sección de Pedidos más abajo. Revisar esto antes de tocar cualquier tool de pedidos/pagos.
- El catálogo de Agent Bot (`products`, `/catalog/[accountId]`) es independiente del inventario de Servi POS — son dos proyectos Supabase distintos, sin sincronización de datos. No asumir que un cambio en uno afecta al otro.
- Toda notificación al cliente por WhatsApp sobre su pedido (confirmado, en proceso, despachado, pago aprobado/rechazado, devolución resuelta) es responsabilidad de quien escribe el cambio de estado — no existen triggers de base de datos que lo hagan solo (confirmado por código, ver `docs/SALES_FLOW.md`). Si agregas un lugar nuevo donde se pueda cambiar `deals.status`/`in_process_at`/`dispatched_at`, agrega también el aviso al cliente ahí mismo, reusando el patrón `fetch("/api/whatsapp/send", ...)` ya usado en `src/app/(dashboard)/actions/page.tsx` y `src/components/pipelines/deal-form.tsx`.
- Cuenta de pruebas real de Agent Bot: "TecnoHogar Electrónica" (`account_id 79749f01-9f61-499b-938e-718d3780bef6`) — distinta de la demo de pastelería mencionada arriba.

## Navegación: Tablero automático + Pedidos (reemplaza al kanban de Pipelines)
- **Ya no hay pipeline manual ni arrastrar tarjetas.** El menú lateral tiene "Tablero" (`/board`) y "Pedidos" (`/orders`); `/pipelines` solo hace `permanentRedirect("/orders")`. El código de deals/stock/pagos/Acciones NO se borró: los componentes de `src/components/pipelines/` siguen existiendo (`DealForm` se reutiliza en Pedidos; `pipeline-board.tsx` y similares quedaron sin uso).
- **Tablero (`/board`, `src/components/board/board-view.tsx`)**: 4 columnas automáticas — Sin contestar (`waiting`), Contestada (`answered`), Agendada (`scheduled`), Requiere humano (`needs_human`); `closed` se oculta salvo el interruptor "Ver cerradas". El estado lo calcula la vista SQL `conversation_board` (migración 067, `security_invoker`); la misma regla está espejada en `src/lib/board/board-state.ts` (si cambias una, cambia la otra y sus pruebas). Lectura/tiempo real: `src/lib/board/queries.ts` + `src/hooks/use-board.ts` (debounce 500 ms sobre `conversations`, `messages` y `conversation_appointments`). Agrupado puro y pruebas en `src/lib/board/cards.ts`. Clic en tarjeta → `/inbox?c=<conversation_id>`.
- **Citas**: tabla `conversation_appointments` (migración 067) y `POST/PATCH /api/appointments` (rol mínimo agent). El diálogo "Agendar" vive en la sección Agenda del panel de contacto del inbox (`src/components/inbox/schedule-appointment.tsx`); una cita futura `scheduled` mueve sola la conversación a Agendada y cancelarla la devuelve a su estado normal.
- **Pedidos (`/orders`, `src/components/orders/orders-view.tsx`)**: lista simple de los deals del pipeline "Pedidos" (se localiza con `findOrdersPipeline` de `src/lib/deals/orders-pipeline.ts`: el pipeline que tiene una etapa "Nuevo pedido"; la página solo lee, nunca crea el pipeline — lo crea `ensureOrdersStage` cuando la IA registra el primer pedido). El desplegable de etapa usa `moveDealToStage` (`src/lib/deals/move-stage.ts`): UPDATE de `stage_id` + `maybeSendDispatchTerms` (aviso de condiciones por WhatsApp, una sola vez). Es la misma lógica que tenía el kanban; no toca `status`, `in_process_at` ni `dispatched_at` (esos siguen en Acciones y en `deal-form.tsx` con sus avisos al cliente).
- **Regla de la IA con pedidos**: la IA puede cancelar un pedido abierto solo si NO está despachado y NO tiene un comprobante de pago pendiente/aprobado (guard en `src/lib/ai/tools.ts`, `cancel_order`), pero jamás escribe `deals.status='won'`. Marcar pagado/cancelado desde la UI lo hace una persona (DealForm o aprobando comprobantes en Acciones).
- `src/middleware.ts` ahora protege también `/board`, `/orders`, `/actions`, `/billing`, `/returns`, `/notifications`, `/flows`, `/agents`. `/catalog` queda fuera a propósito (`/catalog/[accountId]` es público).

## Bandeja: origen de anuncio y vista previa traducida
- Migración `supabase/migrations/064_conversation_ad_referral.sql` (columna `conversations.ad_referral jsonb` + tipo de evento `ad_referral` + índice único por `payload->>'message_id'`). **Aplicarla en Supabase antes de desplegar**; sin ella el webhook solo registra un log (`[referral] ...`) y sigue procesando el mensaje.
- Click-to-WhatsApp: el webhook guarda `messages[].referral` con `recordAdReferral` (best effort, nunca lanza) usando el helper puro `src/lib/whatsapp/ad-referral.ts` (solo URLs https, textos truncados). Se muestra en `contact-sidebar.tsx` (tarjeta) y como evento en `thread-annotations.tsx`.
- La vista previa de la lista traduce al renderizar los literales `[audio]`, `[image]`… con `src/lib/inbox/preview-label.ts` y el namespace i18n `Inbox.preview` (no se migran datos; el webhook sigue guardando `[tipo]`).

## Bandeja: rendimiento (render y carga)
- Filas memoizadas: `message-row.tsx` (`areMessageRowPropsEqual`), `ConversationItem` memo en `conversation-list.tsx`, `message-bubble.tsx` y `thread-annotations.tsx` con `React.memo`. `handleSelectConversation` es estable (usa `activeConvIdRef`).
- Realtime: `src/lib/inbox/patch-conversation.ts` (`patchConversationById`) actualiza solo la conversación afectada y devuelve el mismo array si no hay cambios.
- Carga de la lista en dos fases (primeras 50 filas y luego la lista completa con `.order("id")` como desempate); el deep-link `?c=` espera a que la lista esté completa.
- Pendiente a propósito: paginación real por keyset, filtros en servidor y virtualización (solo hace falta con >1000 conversaciones).

## Estado y continuidad
Consultar `docs/AI_WORKLOG.md`.
