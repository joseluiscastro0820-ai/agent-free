-- ============================================================
-- 068_chat_media_no_public_listing.sql — impide LISTAR el bucket chat-media
--
-- PROBLEMA (auditoria 2026-12-17): la politica SELECT de storage.objects
-- para chat-media era `bucket_id = 'chat-media'` para el rol public, asi
-- que cualquiera con la clave anon podia listar por la API de Storage los
-- archivos de TODAS las cuentas (nombres de ruta incluidos) y bajarlos.
--
-- SOLUCION: la politica pasa a rol `authenticated` y solo ve la carpeta
-- de la propia cuenta (mismo criterio que las politicas de subir/borrar).
-- El bucket sigue siendo publico (public = true), por lo que las URL
-- directas /storage/v1/object/public/chat-media/... siguen funcionando
-- sin depender de esta politica: Meta puede bajar las imagenes de salida
-- y el inbox sigue mostrandolas. Solo se pierde el LISTADO anonimo.
--
-- APLICADA A MANO desde el SQL Editor del panel de Supabase (el rol que
-- usa el MCP no es dueno de storage.objects y recibe 42501). El nombre de
-- la politica se deja como estaba ("Chat media is publicly readable"):
-- renombrarla tambien exige ser dueno de la tabla. Es cosmetico.
--
-- Verificado tras aplicar: listado anon => [], URL publica directa => 200.
--
-- Pendiente (fase aparte): bucket 100% privado con URLs firmadas, que
-- requiere cambiar compositor, lectura de medios, espejo de medios
-- entrantes y cabeceras de plantillas.
--
-- Revertir: ALTER POLICY "Chat media is publicly readable" ON
-- storage.objects TO public USING (bucket_id = 'chat-media');
-- ============================================================

ALTER POLICY "Chat media is publicly readable" ON storage.objects
  TO authenticated
  USING (
    bucket_id = 'chat-media'
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.user_id = auth.uid()
        AND ('account-' || p.account_id::text) = (storage.foldername(objects.name))[1]
    )
  );
