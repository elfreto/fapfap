-- Notifications des admins (15/12/2026) : appareils abonnés aux notifications de dépôt et de retrait.
-- Lue et écrite seulement par la fonction game (service_role) ; RLS activée sans règle = refusé aux clés publiques.
create table if not exists public.push_subscriptions (
  endpoint text primary key,
  player_id uuid not null references public.players (id) on delete cascade,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
create index if not exists push_subscriptions_player_idx on public.push_subscriptions (player_id);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;
grant all on public.push_subscriptions to service_role;
