-- View tokens for the free social audit (security finding F-0242).
-- NOT applied automatically — run once in the Supabase SQL editor BEFORE
-- deploying the code that uses it. Without this table /api/start-social-audit
-- fails closed (503, no paid run) and /api/social-audit-status refuses non-admins.
--
-- /api/start-social-audit stores the SHA-256 of a random token here and returns
-- the raw token only to the browser that started the audit;
-- /api/social-audit-status/:id requires it (X-Audit-Token header) or an admin
-- bearer. The token is reusable until it expires, because the results page polls.
--
-- Depends on 2026_12_05_paid_endpoint_limits.sql (api_rate_limit_hit), which
-- the start endpoint also uses for its per-IP / per-handle / site-wide caps.
--
-- RLS on with NO policies, so only the service role can touch it.

create table if not exists public.social_audit_view_tokens (
  audit_id uuid primary key references public.social_audits(id) on delete cascade,
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

alter table public.social_audit_view_tokens enable row level security;
revoke all on public.social_audit_view_tokens from anon, authenticated;
