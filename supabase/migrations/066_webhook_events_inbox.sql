-- ============================================================
-- 066_webhook_events_inbox.sql — bandeja de entrada de webhooks de
-- WhatsApp: registro recuperable del payload crudo.
--
-- PROBLEMA (auditoria Fase 1, 2026-12-17): POST /api/whatsapp/webhook
-- responde 200 a Meta y procesa dentro de after(). Si el
-- procesamiento lanza, solo se hace console.error: Meta ya recibio el
-- 200 y NO reintenta, asi que el mensaje se perdia sin rastro.
--
-- SOLUCION MINIMA: antes de procesar, la ruta inserta el payload
-- (el cuerpo JSON que Meta firmo; los tokens/secretos viajan en
-- cabeceras y NO se guardan) en esta tabla con status 'pending', y al
-- terminar lo marca 'done', o 'failed' con last_error si lanzo. NO hay
-- reproceso automatico todavia: la fila queda para reprocesar a mano
-- (ver docs/WEBHOOK_INBOX.md).
--
-- Seguridad: el payload contiene telefonos, nombres y texto de
-- clientes. RLS habilitada SIN politicas + REVOKE a anon/authenticated:
-- solo service_role (la ruta del webhook) la lee o escribe.
--
-- Orden de despliegue: aplicar esta migracion ANTES de desplegar el
-- codigo que escribe en ella. (Si la tabla no existe, el codigo nuevo
-- sigue procesando el webhook igual — solo registra un aviso.)
--
-- Retencion: no se purga sola. Las filas 'done' se pueden borrar
-- periodicamente (p.ej. > 14 dias). Ver docs/WEBHOOK_INBOX.md.
--
-- Idempotente — seguro de correr varias veces.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.webhook_events_inbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'done', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);

-- Solo lo que requiere atencion (pending colgado / failed) se consulta;
-- indice parcial pequeno.
CREATE INDEX IF NOT EXISTS webhook_events_inbox_attention_idx
  ON public.webhook_events_inbox (received_at)
  WHERE status <> 'done';

ALTER TABLE public.webhook_events_inbox ENABLE ROW LEVEL SECURITY;

-- Sin politicas a proposito: ni anon ni authenticated acceden. El
-- service_role se salta RLS.
REVOKE ALL ON TABLE public.webhook_events_inbox FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.webhook_events_inbox TO service_role;

COMMENT ON TABLE public.webhook_events_inbox IS
  'Payload crudo de cada POST de webhook de WhatsApp (sin cabeceras ni tokens) con su resultado de procesamiento. Solo service_role. Ver docs/WEBHOOK_INBOX.md.';
