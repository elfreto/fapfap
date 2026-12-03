-- 03/12/2026 : liste des joueurs (en ligne / hors ligne), bonus de l'administrateur,
-- historique des manches (numérotées) pour chaque joueur et pour l'administrateur.

-- Dernier passage du joueur sur le serveur (mis à jour au plus une fois par minute).
-- En ligne = vu dans les 3 dernières minutes.
alter table public.players add column if not exists last_seen timestamptz;

-- Bonus crédités par l'administrateur (100 ou 200), avec l'administrateur qui l'a donné.
alter table public.ledger drop constraint if exists ledger_reason_check;
alter table public.ledger add constraint ledger_reason_check
  check (reason in ('manche','commission','recharge','depot','retrait','retrait_rendu','bonus'));
alter table public.ledger add column if not exists admin_id uuid references public.players(id) on delete set null;

create or replace function public.admin_bonus(p_player uuid, p_amount integer, p_admin uuid) returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_balance integer;
begin
  if p_amount not in (100, 200) then
    raise exception 'bonus_invalide' using errcode = 'P0001';
  end if;
  update players set balance = balance + p_amount where id = p_player returning balance into v_balance;
  if v_balance is null then
    raise exception 'joueur_introuvable' using errcode = 'P0001';
  end if;
  insert into ledger (player_id, amount, reason, admin_id) values (p_player, p_amount, 'bonus', p_admin);
  return v_balance;
end;
$$;
revoke all on function public.admin_bonus(uuid, integer, uuid) from public, anon, authenticated;

-- Historique des manches : gardé même après la suppression des tables fermées (pas de clé étrangère).
create table if not exists public.round_history (
  id bigserial primary key,
  table_id text not null,
  round_no integer not null,
  stake integer,
  player_ids uuid[] not null,
  -- [{ "id": uuid, "pseudo": text, "net": entier }] dans l'ordre de jeu
  players jsonb not null,
  winner uuid,
  -- fifth_trick | special | last_standing (null pour les manches reprises de l'ancien journal)
  reason text,
  -- simple | korat
  payout text,
  special text,
  commission integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists round_history_players_idx on public.round_history using gin (player_ids);
create index if not exists round_history_created_idx on public.round_history (created_at desc, id desc);
alter table public.round_history enable row level security;

-- commit_table enregistre aussi la manche terminée dans l'historique (même transaction).
-- p_history a une valeur par défaut : l'ancienne version du serveur de jeu continue de fonctionner.
drop function if exists public.commit_table(text,integer,uuid[],text,integer,uuid,jsonb,jsonb,jsonb);
create or replace function public.commit_table(
  p_id text,
  p_version integer,
  p_seats uuid[],
  p_status text,
  p_round_no integer,
  p_first_player uuid,
  p_state jsonb,
  p_public jsonb,
  p_ledger jsonb default '[]'::jsonb,
  p_history jsonb default null
) returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_new integer;
  e jsonb;
begin
  update game_tables
     set seats = p_seats, status = p_status, round_no = p_round_no, first_player = p_first_player,
         state = p_state, version = version + 1, updated_at = now()
   where id = p_id and version = p_version
  returning version into v_new;
  if v_new is null then
    raise exception 'version_conflict' using errcode = 'P0001';
  end if;

  update players set table_id = null where table_id = p_id and not (id = any(p_seats));
  update players set table_id = p_id where id = any(p_seats);

  for e in select * from jsonb_array_elements(p_ledger) loop
    insert into ledger (table_id, round_no, player_id, amount, reason)
    values (p_id, p_round_no, nullif(e->>'player_id','')::uuid, (e->>'amount')::integer, e->>'reason');
    if nullif(e->>'player_id','') is not null then
      update players set balance = balance + (e->>'amount')::integer where id = (e->>'player_id')::uuid;
    end if;
  end loop;

  if p_history is not null then
    insert into round_history (table_id, round_no, stake, player_ids, players, winner, reason, payout, special, commission)
    values (
      p_id, p_round_no, (p_history->>'stake')::integer,
      array(select (x->>'id')::uuid from jsonb_array_elements(p_history->'players') x),
      p_history->'players',
      nullif(p_history->>'winner','')::uuid,
      p_history->>'reason', p_history->>'payout', p_history->>'special',
      coalesce((p_history->>'commission')::integer, 0)
    );
  end if;

  insert into table_public (id, data, version, updated_at) values (p_id, p_public, v_new, now())
  on conflict (id) do update set data = excluded.data, version = excluded.version, updated_at = now();
  return v_new;
end;
$$;
revoke all on function public.commit_table(text,integer,uuid[],text,integer,uuid,jsonb,jsonb,jsonb,jsonb) from public, anon, authenticated;

-- Reprise des manches déjà jouées depuis le journal des crédits
-- (les lignes d'une même manche ont été écrites dans la même transaction : même created_at).
insert into public.round_history (table_id, round_no, stake, player_ids, players, winner, payout, commission, created_at)
select
  coalesce(m.table_id, '?'),
  coalesce(m.round_no, 0),
  t.stake,
  m.ids,
  m.players,
  m.winner,
  null,
  coalesce((select c.amount from public.ledger c
             where c.reason = 'commission' and c.created_at = m.created_at
               and c.table_id is not distinct from m.table_id and c.round_no is not distinct from m.round_no
             limit 1), 0),
  m.created_at
from (
  select l.table_id, l.round_no, l.created_at,
         array_agg(l.player_id order by l.amount desc) as ids,
         jsonb_agg(jsonb_build_object('id', l.player_id, 'pseudo', coalesce(p.pseudo, '?'), 'net', l.amount) order by l.amount desc) as players,
         (array_agg(l.player_id order by l.amount desc))[1] as winner
    from public.ledger l
    left join public.players p on p.id = l.player_id
   where l.reason = 'manche' and l.player_id is not null
   group by l.table_id, l.round_no, l.created_at
) m
left join public.game_tables t on t.id = m.table_id
where not exists (select 1 from public.round_history h where h.created_at = m.created_at and h.table_id = coalesce(m.table_id, '?'));
