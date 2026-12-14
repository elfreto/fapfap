-- 14/12/2026 : bonus de premier dépôt et CGU (cahier des charges de LeCerf du 14/12/2026).
--
-- * Deux soldes : players.balance = argent réel (retirable), players.bonus_balance = bonus (jouable seulement).
-- * Premier dépôt validé (>= 500) : bonus de 100 %, plafonné à 2 000, valable 15 jours à partir de la validation.
-- * Une mise puise d'abord dans l'argent réel. Gain net du vainqueur réparti au prorata de l'origine de sa mise
--   (part réelle arrondie à l'unité supérieure, en faveur du joueur). La répartition se fait ici, dans commit_table,
--   avec les soldes verrouillés : la fonction game n'a rien à calculer (et l'ancienne version reste compatible).
-- * Wagering : chaque manche réglée ajoute la mise de la table au cumul ; à 30 × B₀ avant l'échéance,
--   le solde bonus passe en argent réel, plafonné à 10 × B₀ (journal : reason 'bonus_converti').
-- * Échéance dépassée ou retrait demandé avant la conversion : le solde bonus passe à 0.
-- * CGU : version acceptée par le joueur, exigée avant un dépôt (contrôle dans la fonction game).
--
-- Ꞙ entiers (LeCerf, 14/12/2026). À coller dans l'éditeur SQL AVANT de redéployer la fonction game.

-- 1. Soldes et CGU
alter table public.players add column if not exists bonus_balance integer not null default 0;
alter table public.players drop constraint if exists players_bonus_balance_check;
alter table public.players add constraint players_bonus_balance_check check (bonus_balance >= 0);
alter table public.players add column if not exists cgu_version text;
alter table public.players add column if not exists cgu_accepted_at timestamptz;

-- Part bonus d'un mouvement du journal (la colonne amount reste l'argent réel).
alter table public.ledger add column if not exists bonus integer not null default 0;
alter table public.ledger drop constraint if exists ledger_reason_check;
alter table public.ledger add constraint ledger_reason_check
  check (reason in ('manche','commission','recharge','depot','retrait','retrait_rendu','bonus','bonus_converti'));

-- 2. Bonus de premier dépôt : un seul par joueur
create table if not exists public.deposit_bonuses (
  id bigserial primary key,
  player_id uuid unique references public.players(id) on delete set null,
  player_pseudo text,
  deposit_id bigint references public.transactions(id) on delete set null,
  initial integer not null check (initial > 0),
  wagered bigint not null default 0,
  target integer not null,
  expires_at timestamptz not null,
  status text not null default 'actif' check (status in ('actif','converti','expire','annule')),
  converted integer,
  closed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists deposit_bonuses_actifs_idx on public.deposit_bonuses (expires_at) where status = 'actif';
alter table public.deposit_bonuses enable row level security;

-- Mouvements du solde bonus (crédit, manches, conversion, expiration, annulation)
create table if not exists public.bonus_ledger (
  id bigserial primary key,
  bonus_id bigint not null references public.deposit_bonuses(id) on delete cascade,
  player_id uuid references public.players(id) on delete set null,
  table_id text references public.game_tables(id) on delete set null,
  round_no integer,
  amount integer not null,
  -- Mise comptée pour le wagering (manches seulement)
  wager integer not null default 0,
  reason text not null check (reason in ('credit','manche','conversion','expiration','annulation')),
  created_at timestamptz not null default now()
);
create index if not exists bonus_ledger_player_idx on public.bonus_ledger (player_id, id desc);
alter table public.bonus_ledger enable row level security;

-- 3. Clôture d'un bonus actif (verrou sur le joueur pris par l'appelant)
create or replace function public.bonus_close(p_bonus bigint, p_status text) returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  b deposit_bonuses;
  v_bonus integer;
  v_conv integer := 0;
begin
  select * into b from deposit_bonuses where id = p_bonus and status = 'actif' for update;
  if b.id is null then return 0; end if;
  select bonus_balance into v_bonus from players where id = b.player_id for update;
  v_bonus := coalesce(v_bonus, 0);
  if p_status = 'converti' then
    v_conv := least(v_bonus, 10 * b.initial);
    update players set balance = balance + v_conv, bonus_balance = 0 where id = b.player_id;
    if v_conv > 0 then
      insert into ledger (player_id, amount, reason) values (b.player_id, v_conv, 'bonus_converti');
    end if;
    insert into bonus_ledger (bonus_id, player_id, amount, reason) values (b.id, b.player_id, -v_bonus, 'conversion');
  elsif p_status in ('expire','annule') then
    update players set bonus_balance = 0 where id = b.player_id;
    insert into bonus_ledger (bonus_id, player_id, amount, reason)
    values (b.id, b.player_id, -v_bonus, case when p_status = 'expire' then 'expiration' else 'annulation' end);
  else
    raise exception 'statut_invalide' using errcode = 'P0001';
  end if;
  update deposit_bonuses set status = p_status, converted = case when p_status = 'converti' then v_conv end, closed_at = now()
   where id = b.id;
  return v_conv;
end;
$$;
revoke all on function public.bonus_close(bigint, text) from public, anon, authenticated;

-- Expire les bonus dont l'échéance est passée (appelée après chaque manche et par la fonction game).
create or replace function public.bonus_expire_due() returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_id bigint;
  n integer := 0;
begin
  for v_id in select id from deposit_bonuses where status = 'actif' and expires_at <= now() order by id loop
    perform bonus_close(v_id, 'expire');
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke all on function public.bonus_expire_due() from public, anon, authenticated;

-- 4. Règlement d'une manche avec les deux soldes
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
  v_stake integer;
  e jsonb;
  v_player uuid;
  v_amount integer;
  v_real integer;
  v_bonus integer;
  v_r integer;
  v_b integer;
  bon deposit_bonuses;
begin
  update game_tables
     set seats = p_seats, status = p_status, round_no = p_round_no, first_player = p_first_player,
         state = p_state, version = version + 1, updated_at = now()
   where id = p_id and version = p_version
  returning version, stake into v_new, v_stake;
  if v_new is null then
    raise exception 'version_conflict' using errcode = 'P0001';
  end if;

  update players set table_id = null where table_id = p_id and not (id = any(p_seats));
  update players set table_id = p_id where id = any(p_seats);

  for e in select * from jsonb_array_elements(p_ledger) loop
    v_player := nullif(e->>'player_id','')::uuid;
    v_amount := (e->>'amount')::integer;
    if v_player is null then
      insert into ledger (table_id, round_no, player_id, amount, reason) values (p_id, p_round_no, null, v_amount, e->>'reason');
      continue;
    end if;
    v_r := v_amount;
    v_b := 0;
    if e->>'reason' = 'manche' then
      select balance, bonus_balance into v_real, v_bonus from players where id = v_player for update;
      if v_amount < 0 then
        -- Paiement : l'argent réel d'abord, puis le bonus.
        v_b := least(greatest(-v_amount - greatest(v_real, 0), 0), v_bonus);
        v_r := v_amount + v_b;
        v_b := -v_b;
      elsif v_amount > 0 and v_stake > 0 then
        -- Gain net au prorata de l'origine de la mise ; part réelle arrondie au-dessus (en faveur du joueur).
        v_r := ceil(v_amount::numeric * least(v_stake, greatest(v_real, 0)) / v_stake)::integer;
        v_b := v_amount - v_r;
      end if;
    end if;
    insert into ledger (table_id, round_no, player_id, amount, bonus, reason)
    values (p_id, p_round_no, v_player, v_r, v_b, e->>'reason');
    update players set balance = balance + v_r, bonus_balance = bonus_balance + v_b where id = v_player;

    if e->>'reason' = 'manche' then
      select * into bon from deposit_bonuses where player_id = v_player and status = 'actif' for update;
      if bon.id is not null then
        -- Mises comptées : celles des manches réglées avant l'échéance (mise de la table, gagnée ou perdue).
        if v_stake > 0 and now() < bon.expires_at then
          update deposit_bonuses set wagered = wagered + v_stake where id = bon.id returning * into bon;
        end if;
        insert into bonus_ledger (bonus_id, player_id, table_id, round_no, amount, wager, reason)
        values (bon.id, v_player, p_id, p_round_no, v_b, case when v_stake > 0 and now() < bon.expires_at then v_stake else 0 end, 'manche');
        if bon.wagered >= bon.target and now() < bon.expires_at then
          perform bonus_close(bon.id, 'converti');
        end if;
      end if;
    end if;
  end loop;

  -- Échéances passées : la manche est réglée d'abord, l'expiration s'applique ensuite.
  perform bonus_expire_due();

  if p_history is not null then
    insert into round_history (table_id, round_no, stake, player_ids, players, winner, reason, payout, special, commission, replay)
    values (
      p_id, p_round_no, (p_history->>'stake')::integer,
      array(select (x->>'id')::uuid from jsonb_array_elements(p_history->'players') x),
      p_history->'players',
      nullif(p_history->>'winner','')::uuid,
      p_history->>'reason', p_history->>'payout', p_history->>'special',
      coalesce((p_history->>'commission')::integer, 0),
      p_history->'replay'
    );
  end if;

  insert into table_public (id, data, version, updated_at) values (p_id, p_public, v_new, now())
  on conflict (id) do update set data = excluded.data, version = excluded.version, updated_at = now();
  return v_new;
end;
$$;
revoke all on function public.commit_table(text,integer,uuid[],text,integer,uuid,jsonb,jsonb,jsonb,jsonb) from public, anon, authenticated;

-- 5. Dépôt validé : crédit, puis bonus si c'est le premier dépôt validé du joueur (>= 500).
create or replace function public.close_transaction(p_id bigint, p_status text, p_player uuid default null) returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_tx transactions;
  v_balance integer;
  v_bonus integer;
  v_bid bigint;
begin
  if p_status not in ('validee','refusee','annulee') then
    raise exception 'statut_invalide' using errcode = 'P0001';
  end if;
  update transactions set status = p_status, processed_at = now()
   where id = p_id and status = 'en_attente' and (p_player is null or player_id = p_player)
  returning * into v_tx;
  if v_tx.id is null then
    raise exception 'demande_introuvable' using errcode = 'P0001';
  end if;
  if v_tx.kind = 'depot' and p_status = 'validee' then
    update players set balance = balance + v_tx.amount where id = v_tx.player_id returning balance into v_balance;
    insert into ledger (player_id, amount, reason) values (v_tx.player_id, v_tx.amount, 'depot');
    if v_tx.player_id is not null
       and v_tx.amount >= 500
       and not exists (select 1 from deposit_bonuses where player_id = v_tx.player_id)
       and not exists (select 1 from transactions where player_id = v_tx.player_id and kind = 'depot' and status = 'validee' and id <> v_tx.id)
    then
      v_bonus := least(v_tx.amount, 2000);
      insert into deposit_bonuses (player_id, deposit_id, initial, target, expires_at)
      values (v_tx.player_id, v_tx.id, v_bonus, 30 * v_bonus, now() + interval '15 days')
      returning id into v_bid;
      update players set bonus_balance = bonus_balance + v_bonus where id = v_tx.player_id;
      insert into bonus_ledger (bonus_id, player_id, amount, reason) values (v_bid, v_tx.player_id, v_bonus, 'credit');
    end if;
  elsif v_tx.kind = 'retrait' and p_status <> 'validee' then
    update players set balance = balance + v_tx.amount where id = v_tx.player_id returning balance into v_balance;
    insert into ledger (player_id, amount, reason) values (v_tx.player_id, v_tx.amount, 'retrait_rendu');
  else
    select balance into v_balance from players where id = v_tx.player_id;
  end if;
  return v_balance;
end;
$$;
revoke all on function public.close_transaction(bigint, text, uuid) from public, anon, authenticated;

-- 6. Un retrait demandé pendant un bonus actif annule le bonus (le joueur l'a confirmé à l'écran).
create or replace function public.request_transaction(
  p_player uuid, p_kind text, p_method text, p_amount integer, p_reference text, p_account text, p_max_pending integer,
  p_fee integer default 0
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_balance integer;
  v_tx transactions;
  v_fee integer := case when p_kind = 'retrait' then greatest(coalesce(p_fee, 0), 0) else 0 end;
  v_total integer := p_amount + v_fee;
  v_bid bigint;
begin
  perform 1 from players where id = p_player for update;
  if (select count(*) from transactions where player_id = p_player and status = 'en_attente') >= p_max_pending then
    raise exception 'trop_de_demandes' using errcode = 'P0001';
  end if;
  if p_kind = 'depot' and exists (
    select 1 from transactions
     where kind = 'depot' and status <> 'annulee'
       and lower(regexp_replace(reference, '\s', '', 'g')) = lower(regexp_replace(p_reference, '\s', '', 'g'))
  ) then
    raise exception 'reference_deja_utilisee' using errcode = 'P0001';
  end if;
  if p_kind = 'retrait' then
    update players set balance = balance - v_total
     where id = p_player and balance >= v_total and table_id is null
    returning balance into v_balance;
    if v_balance is null then
      raise exception 'solde_insuffisant' using errcode = 'P0001';
    end if;
    insert into ledger (player_id, amount, reason) values (p_player, -v_total, 'retrait');
    select id into v_bid from deposit_bonuses where player_id = p_player and status = 'actif';
    if v_bid is not null then
      perform bonus_close(v_bid, 'annule');
    end if;
  else
    select balance into v_balance from players where id = p_player;
  end if;
  begin
    insert into transactions (player_id, kind, method, amount, fee, reference, account)
    values (p_player, p_kind, p_method, v_total, v_fee, p_reference, p_account)
    returning * into v_tx;
  exception when unique_violation then
    raise exception 'reference_deja_utilisee' using errcode = 'P0001';
  end;
  return jsonb_build_object('balance', v_balance, 'transaction', to_jsonb(v_tx));
end;
$$;
revoke all on function public.request_transaction(uuid, text, text, integer, text, text, integer, integer) from public, anon, authenticated;

-- 7. Statistiques du Profil : gains et pertes réels + bonus.
create or replace function public.player_stats(p_player uuid)
returns json
language sql
stable
set search_path = public
as $$
  select json_build_object(
    'rounds', count(*),
    'wins', count(*) filter (where amount + bonus > 0),
    'gained', coalesce(sum(amount + bonus) filter (where amount + bonus > 0), 0),
    'lost', coalesce(-sum(amount + bonus) filter (where amount + bonus < 0), 0)
  )
  from ledger
  where player_id = p_player and reason = 'manche';
$$;
revoke all on function public.player_stats(uuid) from public, anon, authenticated;

-- 8. Compte supprimé : le bonus garde le pseudo (comptabilité).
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
  update deposit_bonuses set player_pseudo = v.pseudo where player_id = p_player;
  perform bonus_close(id, 'annule') from deposit_bonuses where player_id = p_player and status = 'actif';
  insert into account_deletions (player_id, pseudo, balance, deleted_by) values (v.id, v.pseudo, v.balance, p_by);
  delete from players where id = p_player;
  return jsonb_build_object('pseudo', v.pseudo, 'balance', v.balance, 'avatar', v.avatar, 'auth_user_id', v.auth_user_id);
end;
$$;
revoke all on function public.delete_player(uuid, uuid) from public, anon, authenticated;

-- 9. Bilan : totaux du bonus de premier dépôt.
--   joue = bonus misé qui a fini en argent réel chez d'autres joueurs ou en commission
--          (somme des variations réelles des manches + commissions ; 0 sans bonus) ;
--   converti = bonus passé en argent réel par le wagering.
create or replace view public.caisses_bonus_depot with (security_invoker = true) as
select
  (select coalesce(sum(initial), 0) from deposit_bonuses) as credite,
  (select count(*) from deposit_bonuses) as nombre,
  (select coalesce(sum(bonus_balance), 0) from players) as en_cours,
  (select coalesce(sum(amount), 0) from ledger where reason = 'bonus_converti') as converti,
  (select coalesce(sum(amount), 0) from ledger where reason in ('manche', 'commission')) as joue,
  (select coalesce(-sum(amount), 0) from bonus_ledger where reason = 'expiration') as expire,
  (select coalesce(-sum(amount), 0) from bonus_ledger where reason = 'annulation') as annule;
revoke all on public.caisses_bonus_depot from anon, authenticated;
