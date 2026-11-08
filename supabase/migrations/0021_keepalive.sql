-- Phase 21: anti-pausa do Supabase (plano gratuito pausa após 7 dias sem
-- atividade no banco). Função mínima, sem acesso a dados, que o cron diário
-- e monitores externos chamam com a chave pública para gerar atividade
-- real no Postgres, mesmo que CRON_SECRET/service_role não estejam
-- configurados.

create function public.keepalive()
returns timestamptz
language sql
stable
as $$
  select now();
$$;

grant execute on function public.keepalive() to anon, authenticated;
