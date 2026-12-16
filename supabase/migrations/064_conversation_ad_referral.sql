-- Origen Click-to-WhatsApp: el primer mensaje de quien llega desde un anuncio
-- trae messages[].referral. Se guarda en la conversacion y como evento del hilo.
ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS ad_referral jsonb;

ALTER TABLE public.conversation_events
  DROP CONSTRAINT IF EXISTS conversation_events_type_check;
ALTER TABLE public.conversation_events
  ADD CONSTRAINT conversation_events_type_check
  CHECK (type IN ('stage_changed','deal_status','assigned','ai_paused',
                  'ai_resumed','ai_handoff','call','ad_referral'));

-- Un evento por mensaje de WhatsApp (Meta reintenta entregas).
CREATE UNIQUE INDEX IF NOT EXISTS conversation_events_ad_referral_msg_uidx
  ON public.conversation_events ((payload->>'message_id'))
  WHERE type = 'ad_referral';
