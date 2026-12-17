-- ============================================================
-- 065_harden_security_definer_rpcs.sql — cierra el acceso anonimo a
-- las funciones SECURITY DEFINER del esquema public.
--
-- PROBLEMA (auditoria Fase 1, 2026-12-17, confirmado en la base real):
-- Postgres concede EXECUTE a PUBLIC por defecto a toda funcion nueva y
-- Supabase ademas concede EXECUTE a anon/authenticated/service_role
-- (default privileges). Resultado: cualquiera con la clave publica
-- (anon) podia llamar por /rest/v1/rpc/<nombre> a funciones que
-- corren con permisos de `postgres` y se saltan RLS — p.ej.
-- merge_duplicate_contacts() (borra contactos de TODAS las cuentas),
-- reserve_stock_for_deal() (descuenta stock ajeno),
-- record_webhook_failure() (desactiva webhooks ajenos),
-- assign_order_code() (quema el contador de pedidos).
-- Revocar solo a `authenticated` NO basta: PUBLIC conserva EXECUTE y
-- anon hereda de PUBLIC. Por eso se revoca de PUBLIC, anon y
-- authenticated de forma explicita y luego se concede solo lo
-- necesario.
--
-- DECISION POR FUNCION (la columna "Cliente" es quien la llama hoy):
--
--   Funcion                          Cliente que la llama             Decision
--   -------------------------------  -------------------------------  ---------------------------
--   _bcast_bump                      solo triggers (SECURITY DEFINER) service_role
--   recompute_broadcast_counts       sin llamadas en src (red de      service_role
--                                    seguridad manual / triggers)
--   adjust_product_stock             solo otras funciones/triggers    service_role
--   adjust_stock_for_deal            solo triggers de stock (053)     service_role
--   claim_ai_reply_slot              src/lib/ai/auto-reply.ts         service_role
--                                    (supabaseAdmin, webhook)
--   record_webhook_failure           src/lib/webhooks/deliver.ts      service_role
--                                    (cliente service-role)
--   reserve_stock_for_deal           src/lib/deals/conversation-cart  service_role + idempotente
--                                    (confirm_order, IA, admin)
--   assign_order_code                src/lib/deals/order-code.ts, solo service_role + chequeo
--                                    con supabaseAdmin (IA y push)    interno defensivo (agent+)
--   merge_duplicate_contacts         solo migraciones 022 (one-shot)  service_role
--   merge_duplicate_conversations    solo migraciones 036 (one-shot)  service_role
--   set_member_role                  /api/account/members/[userId]    authenticated (ya valida
--                                    (sesion del usuario)             auth.uid() + admin/owner)
--   remove_account_member            idem                             authenticated (idem)
--   transfer_account_ownership       /api/account/transfer-ownership  authenticated (ya valida
--                                    (sesion del usuario)             auth.uid() + owner)
--   redeem_invitation                /api/invitations/[token]/redeem  authenticated (ya valida
--                                    (sesion del usuario)             auth.uid())
--   touch_presence                   presence-heartbeat.tsx           authenticated (ya valida
--                                    (navegador, sesion)              auth.uid())
--
-- DELIBERADAMENTE SIN CAMBIOS: get_public_catalog (catalogo publico,
-- disenado para anon), peek_invitation (preview de la invitacion
-- antes de iniciar sesion), is_account_member (la usan las politicas
-- RLS; devuelve false sin auth.uid()), y las funciones trigger
-- (handle_*, log_*, notify_*, broadcast_recipient_aggregate_trigger):
-- Postgres solo comprueba EXECUTE al CREAR el trigger, no al
-- dispararlo, y llamarlas por RPC falla ("trigger functions can only
-- be called as triggers").
--
-- Los triggers y las funciones que llaman a otras (p.ej.
-- handle_deal_status_stock_change -> adjust_stock_for_deal ->
-- adjust_product_stock) son SECURITY DEFINER propiedad de postgres,
-- asi que siguen funcionando aunque anon/authenticated ya no tengan
-- EXECUTE sobre las funciones internas.
--
-- ADEMAS:
-- 1. adjust_product_stock / adjust_stock_for_deal existian en la base
--    real pero NO en ninguna migracion (deriva). Se versionan aqui con
--    la definicion real (leida con pg_get_functiondef) para que un
--    `supabase db reset` produzca el mismo esquema.
-- 2. reserve_stock_for_deal ahora es IDEMPOTENTE: bloquea la fila del
--    deal (FOR UPDATE) y si deals.stock_applied ya es true retorna sin
--    descontar. Antes, dos confirm_order simultaneos o un reintento
--    descontaban el stock dos veces. Tambien recorre los items en
--    orden de product_id para evitar deadlocks entre pedidos.
-- 3. assign_order_code: ademas del GRANT solo a service_role, la
--    funcion exige is_account_member(cuenta del deal, 'agent') salvo
--    service_role / postgres (defensa en profundidad por si alguien
--    amplia el GRANT mas adelante).
--
-- ORDEN DE DESPLIEGUE: aplicar esta migracion ANTES de desplegar el
-- codigo nuevo. El codigo actual sigue funcionando con la migracion ya
-- aplicada (todos los llamadores usan service_role o sesion de usuario
-- autenticado).
--
-- Idempotente — seguro de correr varias veces (CREATE OR REPLACE +
-- REVOKE/GRANT).
-- ============================================================

-- ------------------------------------------------------------
-- 1. Funciones que se redefinen
-- ------------------------------------------------------------

-- Cliente: triggers de stock (SECURITY DEFINER). Definicion real de la base.
CREATE OR REPLACE FUNCTION public.adjust_product_stock(
  p_product_id UUID,
  p_quantity INTEGER,
  p_sign INTEGER
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
begin
  if p_product_id is null then
    return;
  end if;
  update public.products
  set stock_quantity = greatest(stock_quantity + (p_sign * p_quantity), 0)
  where id = p_product_id and track_stock = true;
end;
$function$;

-- Cliente: triggers de stock (SECURITY DEFINER). Definicion real de la base.
CREATE OR REPLACE FUNCTION public.adjust_stock_for_deal(
  p_deal_id UUID,
  p_sign INTEGER
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  item record;
begin
  for item in select product_id, quantity from public.deal_items where deal_id = p_deal_id loop
    perform public.adjust_product_stock(item.product_id, item.quantity, p_sign);
  end loop;
end;
$function$;

-- Cliente: confirm_order (IA, service-role). Idempotente.
CREATE OR REPLACE FUNCTION public.reserve_stock_for_deal(p_deal_id UUID)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  item record;
  v_updated integer;
  v_applied boolean;
begin
  -- Serializa llamadas concurrentes para el MISMO deal y hace la
  -- funcion idempotente: si el stock ya esta descontado, no hace nada.
  select stock_applied into v_applied
  from public.deals
  where id = p_deal_id
  for update;

  if not found or v_applied then
    return;
  end if;

  for item in
    select di.product_id, di.quantity, p.name as product_name, p.track_stock
    from public.deal_items di
    join public.products p on p.id = di.product_id
    where di.deal_id = p_deal_id
    order by di.product_id
  loop
    if item.track_stock then
      update public.products
      set stock_quantity = stock_quantity - item.quantity
      where id = item.product_id and stock_quantity >= item.quantity;
      get diagnostics v_updated = row_count;
      if v_updated = 0 then
        raise exception 'out_of_stock:%', item.product_name;
      end if;
    end if;
  end loop;

  update public.deals set stock_applied = true where id = p_deal_id;
end;
$function$;

-- Cliente: ensureOrderCode (IA y push, ambos con supabaseAdmin).
CREATE OR REPLACE FUNCTION public.assign_order_code(p_deal_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_code TEXT;
  v_account_id UUID;
BEGIN
  SELECT order_code, account_id INTO v_code, v_account_id
  FROM deals
  WHERE id = p_deal_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- Defensa en profundidad: el GRANT ya limita esto a service_role,
  -- pero si alguien lo amplia, un usuario solo puede asignar codigo a
  -- pedidos de su propia cuenta (rol agent o superior). session_user
  -- cubre el SQL editor / migraciones (postgres), que no traen JWT.
  IF NOT (
    COALESCE(auth.role(), '') = 'service_role'
    OR session_user IN ('postgres', 'supabase_admin')
    OR public.is_account_member(v_account_id, 'agent') IS TRUE
  ) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  IF v_code IS NOT NULL THEN
    RETURN v_code;
  END IF;

  UPDATE deals
  SET order_code = 'AF-' || lpad(nextval('deal_order_code_seq')::text, 4, '0')
  WHERE id = p_deal_id AND order_code IS NULL
  RETURNING order_code INTO v_code;

  RETURN v_code;
END;
$function$;

-- ------------------------------------------------------------
-- 2. Solo service_role (codigo servidor / triggers / mantenimiento)
-- ------------------------------------------------------------

-- Cliente: triggers de broadcast_recipients.
REVOKE ALL ON FUNCTION public._bcast_bump(UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._bcast_bump(UUID, TEXT, INTEGER) TO service_role;

-- Cliente: red de seguridad manual (sin llamadas en src).
REVOKE ALL ON FUNCTION public.recompute_broadcast_counts(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recompute_broadcast_counts(UUID) TO service_role;

-- Cliente: triggers de stock.
REVOKE ALL ON FUNCTION public.adjust_product_stock(UUID, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.adjust_product_stock(UUID, INTEGER, INTEGER) TO service_role;

-- Cliente: triggers de stock.
REVOKE ALL ON FUNCTION public.adjust_stock_for_deal(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.adjust_stock_for_deal(UUID, INTEGER) TO service_role;

-- Cliente: src/lib/ai/auto-reply.ts (supabaseAdmin).
REVOKE ALL ON FUNCTION public.claim_ai_reply_slot(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_ai_reply_slot(UUID, INTEGER) TO service_role;

-- Cliente: src/lib/webhooks/deliver.ts (service-role).
REVOKE ALL ON FUNCTION public.record_webhook_failure(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_webhook_failure(UUID, INTEGER) TO service_role;

-- Cliente: src/lib/deals/conversation-cart.ts (supabaseAdmin).
REVOKE ALL ON FUNCTION public.reserve_stock_for_deal(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_stock_for_deal(UUID) TO service_role;

-- Cliente: src/lib/deals/order-code.ts (supabaseAdmin).
REVOKE ALL ON FUNCTION public.assign_order_code(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assign_order_code(UUID) TO service_role;

-- Cliente: ninguno en runtime (migraciones 022 / 036, ejecutadas como postgres).
REVOKE ALL ON FUNCTION public.merge_duplicate_contacts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merge_duplicate_contacts() TO service_role;

REVOKE ALL ON FUNCTION public.merge_duplicate_conversations() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merge_duplicate_conversations() TO service_role;

-- ------------------------------------------------------------
-- 3. Usadas por usuarios autenticados (ya validan auth.uid() por
--    dentro): solo se les quita anon / PUBLIC.
-- ------------------------------------------------------------

-- Cliente: /api/account/members/[userId] (sesion del usuario).
REVOKE ALL ON FUNCTION public.set_member_role(UUID, account_role_enum) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_member_role(UUID, account_role_enum) TO authenticated, service_role;

-- Cliente: /api/account/members/[userId] (sesion del usuario).
REVOKE ALL ON FUNCTION public.remove_account_member(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_account_member(UUID) TO authenticated, service_role;

-- Cliente: /api/account/transfer-ownership (sesion del usuario).
REVOKE ALL ON FUNCTION public.transfer_account_ownership(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transfer_account_ownership(UUID) TO authenticated, service_role;

-- Cliente: /api/invitations/[token]/redeem (sesion del usuario).
REVOKE ALL ON FUNCTION public.redeem_invitation(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.redeem_invitation(TEXT) TO authenticated, service_role;

-- Cliente: presence-heartbeat.tsx (navegador, sesion del usuario).
REVOKE ALL ON FUNCTION public.touch_presence(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.touch_presence(TEXT) TO authenticated, service_role;
