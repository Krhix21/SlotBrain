-- ============================================================
-- Migración v13: fuera Google Calendar
--
-- SlotBrain ya no usa Google Calendar: la agenda propia (tabla
-- `citas` + `bloqueos` + horario) es la única fuente de verdad.
--
-- 1) trabajadores.refresh_token: credencial OAuth de Google de cada
--    profesional. Ya nadie la lee; guardarla es solo riesgo.
-- 2) citas.evento_google_id: id del evento espejo en Google. Ya no
--    se crea ni se borra ningún evento.
--
-- `trabajadores.correo` se conserva: es un dato de contacto que el
-- panel sigue mostrando.
--
-- Aplicar DESPUÉS de desplegar el código que ya no usa estas columnas.
-- Idempotente. Borra datos: NO aplicar sin backup.
-- ============================================================

-- Backup mínimo de lo que se borra, solo si las columnas existen (en una
-- base creada con el supabase-schema.sql actual ya no están).
DO $$
BEGIN
    CREATE TABLE IF NOT EXISTS public._bak_google_v13 (
        tipo TEXT, id UUID, valor TEXT
    );

    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name = 'trabajadores'
                 AND column_name = 'refresh_token') THEN
        INSERT INTO public._bak_google_v13 (tipo, id, valor)
        SELECT 'trabajador', id, refresh_token
        FROM public.trabajadores WHERE refresh_token IS NOT NULL;
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name = 'citas'
                 AND column_name = 'evento_google_id') THEN
        INSERT INTO public._bak_google_v13 (tipo, id, valor)
        SELECT 'cita', id, evento_google_id
        FROM public.citas WHERE evento_google_id IS NOT NULL;
    END IF;
END $$;

ALTER TABLE public.trabajadores DROP COLUMN IF EXISTS refresh_token;
ALTER TABLE public.citas        DROP COLUMN IF EXISTS evento_google_id;

-- Cuando ya no haga falta, borra el backup (contiene tokens de Google):
--   DROP TABLE public._bak_google_v13;
