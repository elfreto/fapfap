-- 05/12/2026 (demande de LeCerf) :
-- 1. Administrateur principal et administrateurs secondaires. Seul le principal nomme ou retire les admins
--    et voit / modifie les coordonnées de dépôt (onglet Coordonnées).
-- 2. Un refus de transaction porte une raison, visible par le joueur dans son historique.
-- 3. Suppression d'un compte (par un admin ou par le joueur lui-même), sans perdre la trace des transactions.

-- 1. Administrateur principal : le joueur « Boss » (compte de LeCerf).
alter table public.players add column if not exists is_super_admin boolean not null default false;
update public.players set is_super_admin = true, is_admin = true where pseudo = 'Boss' and is_admin;
alter table public.players drop constraint if exists players_super_admin_is_admin;
alter table public.players add constraint players_super_admin_is_admin check (not is_super_admin or is_admin);

-- 2. Raison du refus.
alter table public.transactions add column if not exists refuse_reason text;
alter table public.transactions drop constraint if exists transactions_refuse_reason_len;
alter table public.transactions add constraint transactions_refuse_reason_len
  check (refuse_reason is null or char_length(refuse_reason) between 3 and 200);

drop function if exists public.admin_close_transaction(bigint, text, uuid);
create or replace function public.admin_close_transaction(p_id bigint, p_status text, p_admin uuid, p_reason text default null) returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_balance integer;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if p_status not in ('validee','refusee') then
    raise exception 'statut_invalide' using errcode = 'P0001';
  end if;
  if p_status = 'refusee' and (v_reason is null or char_length(v_reason) < 3) then
    raise exception 'raison_obligatoire' using errcode = 'P0001';
  end if;
  v_balance := close_transaction(p_id, p_status);
  update transactions
     set processed_by = p_admin,
         refuse_reason = case when p_status = 'refusee' then left(v_reason, 200) end
   where id = p_id;
  return v_balance;
end;
$$;
revoke all on function public.admin_close_transaction(bigint, text, uuid, text) from public, anon, authenticated;

-- 3. Les transactions d'un compte supprimé sont gardées (comptabilité) : le lien vers le joueur est retiré,
--    son pseudo est recopié.
alter table public.transactions add column if not exists player_pseudo text;
alter table public.transactions alter column player_id drop not null;
alter table public.transactions drop constraint if exists transactions_player_id_fkey;
alter table public.transactions add constraint transactions_player_id_fkey
  foreign key (player_id) references public.players(id) on delete set null;

-- Trace des comptes supprimés (solde perdu, par qui).
create table if not exists public.account_deletions (
  id bigserial primary key,
  player_id uuid not null,
  pseudo text not null,
  balance integer not null,
  -- null : le joueur a supprimé son propre compte
  deleted_by uuid references public.players(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.account_deletions enable row level security;

-- Suppression d'un compte. Refusée pour un administrateur, un joueur assis à une table,
-- engagé dans une manche non terminée (même après l'avoir quittée) ou avec une demande en attente.
create or replace function public.delete_player(p_player uuid, p_by uuid default null) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v players;
begin
  select * into v from players where id = p_player for update;
  if v.id is null then
    raise exception 'joueur_introuvable' using errcode = 'P0001';
  end if;
  if v.is_admin then
    raise exception 'joueur_admin' using errcode = 'P0001';
  end if;
  if v.table_id is not null then
    raise exception 'joueur_a_table' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from game_tables
     where status = 'playing'
       and (state->'round'->'players') ? p_player::text
       and coalesce(state->'round'->'result', 'null'::jsonb) = 'null'::jsonb
  ) then
    raise exception 'manche_en_cours' using errcode = 'P0001';
  end if;
  if exists (select 1 from transactions where player_id = p_player and status = 'en_attente') then
    raise exception 'demandes_en_attente' using errcode = 'P0001';
  end if;
  update transactions set player_pseudo = v.pseudo where player_id = p_player;
  insert into account_deletions (player_id, pseudo, balance, deleted_by) values (v.id, v.pseudo, v.balance, p_by);
  delete from players where id = p_player;
  return jsonb_build_object('pseudo', v.pseudo, 'balance', v.balance, 'avatar', v.avatar, 'auth_user_id', v.auth_user_id);
end;
$$;
revoke all on function public.delete_player(uuid, uuid) from public, anon, authenticated;

-- La vue de secours garde les demandes des comptes supprimés.
create or replace view public.demandes_en_attente with (security_invoker = true) as
select t.id, t.created_at, coalesce(p.pseudo, t.player_pseudo) as pseudo, t.kind, t.method, t.amount, t.reference, t.account
  from transactions t left join players p on p.id = t.player_id
 where t.status = 'en_attente'
 order by t.created_at;
revoke all on public.demandes_en_attente from anon, authenticated;
