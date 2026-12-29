-- Bonus quotidien de 1 % (LeCerf, 29/12/2026) :
-- - chaque jour à minuit (heure du joueur), 1 % de ses gains de la journée écoulée lui est proposé ;
-- - gains = ce que le joueur a reçu sur ses manches payantes gagnées, commission déduite (mise rendue non comprise),
--   additionnés sur la journée puis arrondis au Ꞙ inférieur (rien en dessous de 1 Ꞙ) ;
-- - c'est de l'argent réel, sans condition de déblocage : s'il l'accepte, il est crédité tout de suite sur son solde ;
--   s'il le refuse, rien n'est versé ;
-- - même durée de validité que les autres bonus (LeCerf, 29/12/2026) : 7 jours pour l'accepter, sinon l'offre expire ;
-- - l'argent est pris sur les commissions : il entre dans le Rakeback du Bilan.
--
-- Fuseau du joueur : envoyé par son navigateur (players.timezone). Les journées comptées se suivent sans se chevaucher
-- (players.daily_bonus_until = fin de la dernière journée comptée) : changer de fuseau ne peut faire compter
-- un gain qu'une seule fois. Les gains d'avant la mise en service ne comptent pas.

alter table public.players add column if not exists timezone text not null default 'Africa/Douala';
alter table public.players add column if not exists daily_bonus_until timestamptz not null default now();

alter table public.ledger drop constraint if exists ledger_reason_check;
alter table public.ledger add constraint ledger_reason_check check (reason = any (array[
  'manche','commission','recharge','depot','retrait','retrait_rendu','bonus','bonus_converti','bonus_quotidien'
]));

-- Recherche des gains d'un joueur sur une période.
create index if not exists ledger_player_created_idx on public.ledger (player_id, created_at) where reason = 'manche' and amount > 0;

-- Offres de bonus quotidien non acceptées dans les 7 jours : expirées (rien n'est versé).
create or replace function public.daily_bonus_expire() returns integer
language sql
security invoker
set search_path = public
as $$
  with e as (
    update bonuses set status = 'expire', closed_at = now()
     where status = 'propose' and kind like 'quotidien\_%' and expires_at <= now()
    returning 1
  )
  select count(*)::integer from e;
$$;
revoke all on function public.daily_bonus_expire() from public, anon, authenticated;

-- Propose les bonus quotidiens des journées terminées depuis la dernière fois (une offre par journée avec des gains).
-- p_tz : fuseau envoyé par le navigateur (ignoré s'il est inconnu). Renvoie le nombre d'offres créées.
create or replace function public.daily_bonus_offer(p_player uuid, p_tz text default null) returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_tz text;
  v_from timestamptz;
  v_until timestamptz;
  v_n integer := 0;
  d record;
begin
  select timezone, daily_bonus_until into v_tz, v_from from players where id = p_player for update;
  if not found then return 0; end if;
  perform daily_bonus_expire();
  if p_tz is not null and p_tz <> v_tz and length(p_tz) <= 64 and exists (select 1 from pg_timezone_names where name = p_tz) then
    v_tz := p_tz;
    update players set timezone = v_tz where id = p_player;
  end if;
  -- Dernier minuit passé, heure du joueur.
  v_until := date_trunc('day', now() at time zone v_tz) at time zone v_tz;
  if v_until <= v_from then return 0; end if;
  for d in
    select (created_at at time zone v_tz)::date as jour, sum(amount)::bigint as gains
      from ledger
     where player_id = p_player and reason = 'manche' and amount > 0
       and created_at >= v_from and created_at < v_until
     group by 1 order by 1
  loop
    if d.gains / 100 >= 1 then
      insert into bonuses (player_id, kind, initial, target, expires_at)
      values (p_player, 'quotidien_' || to_char(d.jour, 'YYYY-MM-DD'), (d.gains / 100)::integer, 0, now() + interval '7 days')
      -- Même date déjà proposée (après un changement de fuseau) : les montants s'additionnent tant qu'elle n'est pas acceptée.
      on conflict (player_id, kind) do update set initial = bonuses.initial + excluded.initial where bonuses.status = 'propose';
      v_n := v_n + 1;
    end if;
  end loop;
  update players set daily_bonus_until = v_until where id = p_player;
  return v_n;
end;
$$;
revoke all on function public.daily_bonus_offer(uuid, text) from public, anon, authenticated;

-- Acceptation : le bonus quotidien est versé tout de suite en argent réel ; les autres restent bloqués (inchangé).
create or replace function public.bonus_accept(p_player uuid, p_bonus bigint) returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  b bonuses;
  v_bonus integer;
begin
  perform bonus_expire_due();
  perform daily_bonus_expire();
  select * into b from bonuses where id = p_bonus and player_id = p_player for update;
  if b.id is null or b.status <> 'propose' then
    raise exception 'bonus_introuvable' using errcode = 'P0001';
  end if;
  if b.kind like 'quotidien\_%' then
    update bonuses set status = 'converti', accepted_at = now(), closed_at = now(), converted = b.initial, balance = 0, wagered = 0, target = 0
     where id = b.id;
    update players set balance = balance + b.initial where id = p_player returning bonus_balance into v_bonus;
    insert into ledger (player_id, amount, reason) values (p_player, b.initial, 'bonus_quotidien');
    return v_bonus;
  end if;
  update bonuses set status = 'actif', accepted_at = now(), expires_at = now() + interval '7 days', wagered = 0, target = 30 * b.initial, balance = b.initial where id = b.id;
  update players set bonus_balance = bonus_balance + b.initial where id = p_player returning bonus_balance into v_bonus;
  insert into bonus_ledger (bonus_id, player_id, amount, reason) values (b.id, p_player, b.initial, 'credit');
  return v_bonus;
end;
$$;
revoke all on function public.bonus_accept(uuid, bigint) from public, anon, authenticated;

-- Bilan : bonus quotidiens versés (colonne ajoutée à la fin de la vue).
create or replace view public.caisses_bonus_joueurs with (security_invoker = true) as
select
  (select coalesce(sum(initial), 0) from bonuses where accepted_at is not null) as credite,
  (select count(*) from bonuses where accepted_at is not null) as nombre,
  (select coalesce(sum(initial), 0) from bonuses where status = 'propose') as propose,
  (select coalesce(sum(initial), 0) from bonuses where status = 'refuse') as refuse,
  (select coalesce(sum(bonus_balance), 0) from players) as en_cours,
  (select coalesce(sum(amount), 0) from ledger where reason = 'bonus_converti') as converti,
  (select coalesce(sum(amount), 0) from ledger where reason in ('manche', 'commission')) as joue,
  (select coalesce(-sum(amount), 0) from bonus_ledger where reason = 'expiration') as expire,
  (select coalesce(-sum(amount), 0) from bonus_ledger where reason = 'annulation') as annule,
  (select coalesce(sum(amount), 0) from ledger where reason = 'bonus_quotidien') as quotidien;
revoke all on public.caisses_bonus_joueurs from anon, authenticated;
