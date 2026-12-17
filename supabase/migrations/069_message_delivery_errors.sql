-- ============================================================
-- 069_message_delivery_errors.sql - motivo del fallo de entrega de un
-- mensaje saliente (Fase 2 "WhatsApp robusto", 2026-12-17).
--
-- PROBLEMA: cuando Meta avisa por webhook que un mensaje fallo
-- (statuses[].status = 'failed'), el payload trae `errors` con un codigo
-- y un texto (p. ej. 131047 = pasaron mas de 24 h). Hasta ahora el
-- webhook solo guardaba status = 'failed' y descartaba el motivo, asi que
-- el agente veia una X roja sin saber por que.
--
-- SOLUCION MINIMA: dos columnas nullable en public.messages:
--   error_code    integer - codigo de Meta (errors[0].code)
--   error_message text    - texto de Meta (message/title + details), <= 500
-- La bandeja (message-bubble.tsx) traduce el codigo con
-- src/lib/whatsapp/meta-errors.ts y muestra el motivo en la burbuja.
--
-- Compatibilidad / orden de despliegue: aplicar esta migracion ANTES de
-- desplegar el codigo. Si el codigo se despliega primero NO se rompe nada:
-- el webhook detecta la columna inexistente (42703 / PGRST204), reintenta
-- el UPDATE sin los campos de error y deja un console.warn. Solo se
-- pierde el motivo de los fallos ocurridos en ese intervalo.
--
-- No hay cambios de RLS: las columnas heredan las politicas existentes de
-- messages. Sin indices (no se filtra por ellas).
--
-- Idempotente - seguro de correr varias veces.
-- ============================================================

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS error_code integer,
  ADD COLUMN IF NOT EXISTS error_message text;

COMMENT ON COLUMN public.messages.error_code IS
  'Codigo de error de Meta (statuses[].errors[0].code) cuando el mensaje saliente fallo. Ver src/lib/whatsapp/meta-errors.ts.';
COMMENT ON COLUMN public.messages.error_message IS
  'Texto de error de Meta (message/title + details, max 500) cuando el mensaje saliente fallo.';
