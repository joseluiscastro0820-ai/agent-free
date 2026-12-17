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

- **Regla no negociable:** ningún tool de IA (`src/lib/ai/tools.ts`, `src/lib/deals/conversation-cart.ts`) escribe jamás `deals.status`. Solo un humano marca un pedido como pagado (`status='won'`) — aprobando un comprobante desde Acciones, o cambiando el estado a mano desde el formulario del pipeline (`src/components/pipelines/deal-form.tsx`). Revisar esto antes de tocar cualquier tool de pedidos/pagos.
- El catálogo de Agent Bot (`products`, `/catalog/[accountId]`) es independiente del inventario de Servi POS — son dos proyectos Supabase distintos, sin sincronización de datos. No asumir que un cambio en uno afecta al otro.
- Toda notificación al cliente por WhatsApp sobre su pedido (confirmado, en proceso, despachado, pago aprobado/rechazado, devolución resuelta) es responsabilidad de quien escribe el cambio de estado — no existen triggers de base de datos que lo hagan solo (confirmado por código, ver `docs/SALES_FLOW.md`). Si agregas un lugar nuevo donde se pueda cambiar `deals.status`/`in_process_at`/`dispatched_at`, agrega también el aviso al cliente ahí mismo, reusando el patrón `fetch("/api/whatsapp/send", ...)` ya usado en `src/app/(dashboard)/actions/page.tsx` y `src/components/pipelines/deal-form.tsx`.
- Cuenta de pruebas real de Agent Bot: "TecnoHogar Electrónica" (`account_id 79749f01-9f61-499b-938e-718d3780bef6`) — distinta de la demo de pastelería mencionada arriba.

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
