-- ============================================================
-- 067_conversation_board.sql — Tablero automático de conversaciones
--
-- Reemplaza el pipeline manual (arrastrar tarjetas) por un tablero donde
-- cada CONVERSACIÓN cae sola en una columna:
--   waiting      Sin contestar   (el último mensaje es del cliente)
--   answered     Contestada      (el último mensaje es del bot o de un agente)
--   scheduled    Agendada        (hay una cita futura no cancelada)
--   needs_human  Requiere humano (la IA hizo traspaso / está apagada y
--                                 ningún humano ha respondido después)
--   closed       Cerrada         (conversations.status = 'closed'; el
--                                 tablero la oculta por defecto)
--
-- El estado NO se guarda: se DERIVA al leer (vista `conversation_board`),
-- así nunca se desincroniza y no necesita cron ni triggers.
--
-- Contenido:
--   1. Tabla `conversation_appointments` (citas ligadas a una conversación).
--   2. Vista `conversation_board` (security_invoker → respeta el RLS de
--      conversations / messages / conversation_events / appointments).
--
-- Las reglas de la vista están duplicadas, a propósito, en
-- src/lib/board/board-state.ts (`computeBoardState`). Si cambias una,
-- cambia la otra y sus pruebas.
--
-- Prioridad de reglas (la primera que aplica gana):
--   0. status = 'closed'                               → closed
--   1. IA apagada y ningún mensaje de agente humano
--      posterior al traspaso/pausa                     → needs_human
--   2. Último mensaje del cliente                      → waiting
--   3. Cita futura (starts_at > now(), status scheduled)→ scheduled
--   4. Cualquier otro caso (último mensaje saliente,
--      o conversación sin mensajes)                    → answered
--
-- Cómo se define "IA apagada" (ai_off) — verificado contra migraciones
-- 029/033/059/062 y el código (auto-reply.ts, api/whatsapp/send):
--   * `ai_handoff_summary` no vacío: la IA hizo traspaso. Se limpia al
--     reactivar la IA desde el banner del inbox.
--   * `ai_autoreply_disabled = true` y la pausa NO vencida
--     (`ai_paused_until` NULL = sin vencimiento, o en el futuro). Si la
--     pausa venció, el bot retoma en el siguiente mensaje entrante y por
--     eso ya no cuenta como apagada.
--   OJO: /api/whatsapp/send también pone ai_autoreply_disabled=true cuando
--   un humano responde desde el inbox; por eso la regla exige además que
--   NO haya mensaje de agente posterior al traspaso.
--
-- "Mensaje humano posterior" = mensaje con sender_type = 'agent' (los
-- mensajes del bot/Flows/IA son 'bot'; el cliente es 'customer') cuyo
-- created_at es mayor que el momento de referencia `ref_at`:
--   ref_at = max sobre conversation_events de
--              · 'ai_handoff' → created_at
--              · 'ai_paused'  → created_at - 60 s
--   El margen de 60 s existe porque al responder un humano primero se
--   guarda el mensaje y milisegundos después el trigger de 059 registra
--   'ai_paused'; sin margen ese mismo mensaje parecería anterior a la
--   pausa. Si no hay eventos (conversaciones previas a la migración 059,
--   o traspaso con el mismo texto que el anterior) ref_at es NULL y
--   cualquier mensaje de agente cuenta como posterior (no se queda en
--   needs_human para siempre).
--   LIMITACIÓN: si el resumen de traspaso es idéntico al anterior no se
--   crea evento nuevo (trigger con IS DISTINCT FROM) y ref_at queda en el
--   traspaso previo; el resumen lo genera el LLM y casi nunca se repite.
--
-- Idempotente — seguro de correr varias veces.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Citas ligadas a una conversación
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.conversation_appointments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id  uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  contact_id       uuid REFERENCES public.contacts(id) ON DELETE SET NULL,
  title            text,
  starts_at        timestamptz NOT NULL,
  ends_at          timestamptz,
  source           text NOT NULL DEFAULT 'manual'
                     CHECK (source IN ('manual', 'ai', 'order')),
  google_event_id  text,
  status           text NOT NULL DEFAULT 'scheduled'
                     CHECK (status IN ('scheduled', 'done', 'cancelled')),
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.conversation_appointments IS
  'Citas/entregas ligadas a una conversación. Una cita con status=scheduled y starts_at futuro mueve la conversación a "Agendada" en la vista conversation_board. source: manual (agente), ai (futuro, herramienta de IA), order (fecha de entrega de un pedido).';

CREATE INDEX IF NOT EXISTS conversation_appointments_conv_starts_idx
  ON public.conversation_appointments (conversation_id, starts_at);

CREATE INDEX IF NOT EXISTS conversation_appointments_account_scheduled_idx
  ON public.conversation_appointments (account_id, starts_at)
  WHERE status = 'scheduled';

ALTER TABLE public.conversation_appointments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS conversation_appointments_select ON public.conversation_appointments;
CREATE POLICY conversation_appointments_select ON public.conversation_appointments
  FOR SELECT TO authenticated
  USING (public.is_account_member(account_id));

DROP POLICY IF EXISTS conversation_appointments_insert ON public.conversation_appointments;
CREATE POLICY conversation_appointments_insert ON public.conversation_appointments
  FOR INSERT TO authenticated
  WITH CHECK (public.is_account_member(account_id, 'agent'::account_role_enum));

DROP POLICY IF EXISTS conversation_appointments_update ON public.conversation_appointments;
CREATE POLICY conversation_appointments_update ON public.conversation_appointments
  FOR UPDATE TO authenticated
  USING (public.is_account_member(account_id, 'agent'::account_role_enum))
  WITH CHECK (public.is_account_member(account_id, 'agent'::account_role_enum));

DROP POLICY IF EXISTS conversation_appointments_delete ON public.conversation_appointments;
CREATE POLICY conversation_appointments_delete ON public.conversation_appointments
  FOR DELETE TO authenticated
  USING (public.is_account_member(account_id, 'agent'::account_role_enum));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.conversation_appointments TO authenticated;

-- Tiempo real: el tablero se refresca al crear/cancelar una cita.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'conversation_appointments'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.conversation_appointments;
  END IF;
END $$;

-- ------------------------------------------------------------
-- 2. Vista del tablero (estado derivado, solo lectura)
-- ------------------------------------------------------------
CREATE OR REPLACE VIEW public.conversation_board
WITH (security_invoker = true) AS
SELECT
  d.conversation_id,
  d.account_id,
  d.contact_id,
  d.status,
  CASE
    WHEN d.status = 'closed'                                    THEN 'closed'
    WHEN d.ai_off AND NOT d.human_replied_after_handoff         THEN 'needs_human'
    WHEN d.last_message_sender_type = 'customer'                THEN 'waiting'
    WHEN d.next_appointment_at IS NOT NULL                      THEN 'scheduled'
    ELSE 'answered'
  END AS board_state,
  d.last_message_at,
  d.last_message_sender_type,
  d.last_inbound_at,
  d.last_agent_at,
  d.next_appointment_at,
  d.ai_handoff_summary,
  d.assigned_to,
  d.unread_count
FROM (
  SELECT
    c.id                                   AS conversation_id,
    c.account_id,
    c.contact_id,
    c.status,
    COALESCE(c.last_message_at, lm.created_at) AS last_message_at,
    lm.sender_type                         AS last_message_sender_type,
    li.created_at                          AS last_inbound_at,
    la.created_at                          AS last_agent_at,
    ap.next_appointment_at,
    c.ai_handoff_summary,
    c.assigned_agent_id                    AS assigned_to,
    COALESCE(c.unread_count, 0)            AS unread_count,
    -- IA apagada: traspaso vigente, o pausada y la pausa no ha vencido.
    (
      COALESCE(c.ai_handoff_summary, '') <> ''
      OR (
        c.ai_autoreply_disabled
        AND (c.ai_paused_until IS NULL OR c.ai_paused_until > now())
      )
    )                                      AS ai_off,
    -- ¿Algún mensaje de agente humano posterior al traspaso/pausa?
    (
      la.created_at IS NOT NULL
      AND (ev.ref_at IS NULL OR la.created_at > ev.ref_at)
    )                                      AS human_replied_after_handoff
  FROM public.conversations c
  LEFT JOIN LATERAL (
    SELECT m.sender_type, m.created_at
      FROM public.messages m
     WHERE m.conversation_id = c.id
     ORDER BY m.created_at DESC, m.id DESC
     LIMIT 1
  ) lm ON true
  LEFT JOIN LATERAL (
    SELECT m.created_at
      FROM public.messages m
     WHERE m.conversation_id = c.id AND m.sender_type = 'customer'
     ORDER BY m.created_at DESC
     LIMIT 1
  ) li ON true
  LEFT JOIN LATERAL (
    SELECT m.created_at
      FROM public.messages m
     WHERE m.conversation_id = c.id AND m.sender_type = 'agent'
     ORDER BY m.created_at DESC
     LIMIT 1
  ) la ON true
  LEFT JOIN LATERAL (
    SELECT max(
             CASE e.type
               WHEN 'ai_handoff' THEN e.created_at
               ELSE e.created_at - interval '60 seconds'
             END
           ) AS ref_at
      FROM public.conversation_events e
     WHERE e.conversation_id = c.id
       AND e.type IN ('ai_handoff', 'ai_paused')
  ) ev ON true
  LEFT JOIN LATERAL (
    SELECT min(a.starts_at) AS next_appointment_at
      FROM public.conversation_appointments a
     WHERE a.conversation_id = c.id
       AND a.status = 'scheduled'
       AND a.starts_at > now()
  ) ap ON true
) d;

COMMENT ON VIEW public.conversation_board IS
  'Estado derivado de cada conversación para el tablero automático (waiting/answered/scheduled/needs_human/closed). Ver comentarios de 067_conversation_board.sql y src/lib/board/board-state.ts.';

GRANT SELECT ON public.conversation_board TO authenticated;
