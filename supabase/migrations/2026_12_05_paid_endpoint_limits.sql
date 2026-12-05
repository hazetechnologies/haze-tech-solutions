-- Durable limits for the public endpoints that spend money (OpenAI) or fire
-- automations: /api/generate-report and /api/chat (security findings F-0110,
-- F-0111). NOT applied automatically — run once in the Supabase SQL editor
-- BEFORE deploying the code that calls it (the endpoints fail closed without it).
--
-- 1. api_rate_hits + api_rate_limit_hit(): a sliding-window counter shared by
--    every public endpoint. One row per allowed hit; the check and the insert
--    run under one advisory lock per (bucket, subject), so concurrent requests
--    cannot all pass the check.
-- 2. lead_report_tokens: the one-time proof that the caller of
--    /api/generate-report is the browser that just submitted that lead.
--    /api/submit-lead stores the SHA-256 of a random token and returns the raw
--    token to that browser only; /api/generate-report consumes it once.
--
-- Both tables: RLS on with NO policies, so only the service role can touch them.

create table if not exists public.api_rate_hits (
  id bigint generated always as identity primary key,
  bucket text not null check (char_length(bucket) between 1 and 80),
  subject text not null check (char_length(subject) between 1 and 200),
  created_at timestamptz not null default now()
);
create index if not exists api_rate_hits_bucket_subject_created_idx
  on public.api_rate_hits (bucket, subject, created_at);
create index if not exists api_rate_hits_created_idx on public.api_rate_hits (created_at);

alter table public.api_rate_hits enable row level security;
revoke all on public.api_rate_hits from anon, authenticated;

-- Returns true and records a hit when fewer than p_limit hits exist for
-- (p_bucket, p_subject) in the last p_window_seconds; otherwise false and
-- records nothing. Windows are capped at 7 days (old rows are swept).
create or replace function public.api_rate_limit_hit(
  p_bucket text, p_subject text, p_limit int, p_window_seconds int
) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_used int;
begin
  if p_bucket is null or p_subject is null or p_limit is null or p_limit < 1
     or p_window_seconds is null or p_window_seconds < 1 or p_window_seconds > 604800 then
    raise exception 'api_rate_limit_hit: bad arguments';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('hts.rate:' || p_bucket || ':' || p_subject, 0));
  select count(*) into v_used from public.api_rate_hits
    where bucket = p_bucket and subject = p_subject
      and created_at > now() - make_interval(secs => p_window_seconds);
  if v_used >= p_limit then
    return false;
  end if;
  insert into public.api_rate_hits (bucket, subject) values (p_bucket, p_subject);
  -- Keep the table small: about 1 call in 100 sweeps rows older than the max window.
  if random() < 0.01 then
    delete from public.api_rate_hits where created_at < now() - interval '8 days';
  end if;
  return true;
end $$;
revoke all on function public.api_rate_limit_hit(text, text, int, int) from public, anon, authenticated;
grant execute on function public.api_rate_limit_hit(text, text, int, int) to service_role;

create table if not exists public.lead_report_tokens (
  lead_id uuid primary key references public.leads(id) on delete cascade,
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

alter table public.lead_report_tokens enable row level security;
revoke all on public.lead_report_tokens from anon, authenticated;
