-- 14/12/2026 : bonus (premier dépôt, activité, victoires) et CGU (cahier des charges de LeCerf du 14/12/2026).
--
-- * Deux soldes : players.balance = argent réel (retirable), players.bonus_balance = bonus (jouable seulement).
-- * Bonus proposés, jamais crédités d'office : le joueur les accepte ou les refuse. Un seul bonus actif à la fois ;
--   les autres restent proposés. Un bonus accepté est valable 15 jours à partir de l'acceptation.
--   - premier dépôt validé (>= 500) : 100 % du dépôt, plafonné à 2 000 ;
--   - activité : 100, 200, 500, 1 000 de bonus à 100, 200, 500, 1 000 manches jouées avec de l'argent réel
--     (manche payante où une partie de la mise du joueur vient de son argent réel) ;
--   - victoires (manches payantes gagnées) : Bronze 50 → 50, Argent 250 → 250, Or 500 → 500,
--     Diamant 1 000 → 1 000, Platinum 2 000 → 2 000.
-- * Une mise puise d'abord dans l'argent réel. Gain net du vainqueur réparti au prorata de l'origine de sa mise
--   (part réelle arrondie à l'unité supérieure, en faveur du joueur). La répartition se fait ici, dans commit_table,
--   avec les soldes verrouillés : la fonction game n'a rien à calculer (et l'ancienne version reste compatible).
-- * Wagering (même règle pour tous les bonus) : chaque manche réglée ajoute la mise de la table au cumul ; à 30 × B₀ avant l'échéance,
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

-- Compteurs pour les bonus d'activité et de victoire (à partir de cette migration).
alter table public.players add column if not exists real_rounds integer not null default 0;
alter table public.players add column if not exists paid_wins integer not null default 0;

-- 2. Bonus : un de chaque sorte par joueur, proposé puis accepté ou refusé
create table if not exists public.bonuses (
  id bigserial primary key,
  player_id uuid references public.players(id) on delete set null,
  player_pseudo text,
  -- premier_depot | activite_100 … activite_1000 | victoire_bronze … victoire_platinum
  kind text not null,
  deposit_id bigint references public.transactions(id) on delete set null,
  initial integer not null check (initial > 0),
  wagered bigint not null default 0,
  target integer not null,
  expires_at timestamptz,
  status text not null default 'propose' check (status in ('propose','refuse','actif','converti','expire','annule')),
  converted integer,
  accepted_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (player_id, kind)
);
create unique index if not exists bonuses_un_actif on public.bonuses (player_id) where status = 'actif';
create index if not exists bonuses_actifs_idx on public.bonuses (expires_at) where status = 'actif';
alter table public.bonuses enable row level security;

-- Propose un bonus (sans effet si le joueur a déjà eu ce bonus).
create or replace function public.bonus_offer(p_player uuid, p_kind text, p_amount integer, p_deposit bigint default null) returns void
language sql
security invoker
set search_path = public
as $$
  insert into bonuses (player_id, kind, deposit_id, initial, target)
  values (p_player, p_kind, p_deposit, p_amount, 30 * p_amount)
  on conflict (player_id, kind) do nothing;
$$;
revoke all on function public.bonus_offer(uuid, text, integer, bigint) from public, anon, authenticated;

-- Mouvements du solde bonus (crédit, manches, conversion, expiration, annulation)
create table if not exists public.bonus_ledger (
  id bigserial primary key,
  bonus_id bigint not null references public.bonuses(id) on delete cascade,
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
  b bonuses;
  v_bonus integer;
  v_conv integer := 0;
begin
  select * into b from bonuses where id = p_bonus and status = 'actif' for update;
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
  update bonuses set status = p_status, converted = case when p_status = 'converti' then v_conv end, closed_at = now()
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
  for v_id in select id from bonuses where status = 'actif' and expires_at <= now() order by id loop
    perform bonus_close(v_id, 'expire');
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke all on function public.bonus_expire_due() from public, anon, authenticated;

-- Le joueur accepte un bonus proposé : crédité tout de suite, valable 15 jours. Un seul bonus actif à la fois.
create or replace function public.bonus_accept(p_player uuid, p_bonus bigint) returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  b bonuses;
  v_bonus integer;
begin
  perform 1 from players where id = p_player for update;
  perform bonus_expire_due();
  select * into b from bonuses where id = p_bonus and player_id = p_player for update;
  if b.id is null or b.status <> 'propose' then
    raise exception 'bonus_introuvable' using errcode = 'P0001';
  end if;
  if exists (select 1 from bonuses where player_id = p_player and status = 'actif') then
    raise exception 'bonus_deja_actif' using errcode = 'P0001';
  end if;
  update bonuses set status = 'actif', accepted_at = now(), expires_at = now() + interval '15 days', wagered = 0 where id = b.id;
  update players set bonus_balance = bonus_balance + b.initial where id = p_player returning bonus_balance into v_bonus;
  insert into bonus_ledger (bonus_id, player_id, amount, reason) values (b.id, p_player, b.initial, 'credit');
  return v_bonus;
end;
$$;
revoke all on function public.bonus_accept(uuid, bigint) from public, anon, authenticated;

create or replace function public.bonus_refuse(p_player uuid, p_bonus bigint) returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  update bonuses set status = 'refuse', closed_at = now() where id = p_bonus and player_id = p_player and status = 'propose';
  if not found then
    raise exception 'bonus_introuvable' using errcode = 'P0001';
  end if;
end;
$$;
revoke all on function public.bonus_refuse(uuid, bigint) from public, anon, authenticated;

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
  bon bonuses;
  v_n integer;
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

    -- Bonus d'activité : manches payantes jouées avec de l'argent réel (une partie de la mise vient du réel).
    if e->>'reason' = 'manche' and v_stake > 0 and v_r <> 0 then
      update players set real_rounds = real_rounds + 1 where id = v_player returning real_rounds into v_n;
      if v_n in (100, 200, 500, 1000) then
        perform bonus_offer(v_player, 'activite_' || v_n, v_n);
      end if;
    end if;
    -- Bonus de victoire : manches payantes gagnées (statuts Bronze, Argent, Or, Diamant, Platinum).
    if e->>'reason' = 'manche' and v_stake > 0 and v_amount > 0 then
      update players set paid_wins = paid_wins + 1 where id = v_player returning paid_wins into v_n;
      if v_n in (50, 250, 500, 1000, 2000) then
        perform bonus_offer(v_player,
          'victoire_' || case v_n when 50 then 'bronze' when 250 then 'argent' when 500 then 'or' when 1000 then 'diamant' else 'platinum' end,
          v_n);
      end if;
    end if;

    if e->>'reason' = 'manche' then
      select * into bon from bonuses where player_id = v_player and status = 'actif' for update;
      if bon.id is not null then
        -- Mises comptées : celles des manches réglées avant l'échéance (mise de la table, gagnée ou perdue).
        if v_stake > 0 and now() < bon.expires_at then
          update bonuses set wagered = wagered + v_stake where id = bon.id returning * into bon;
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

-- 5. Dépôt validé : crédit, puis bonus proposé si c'est le premier dépôt validé du joueur (>= 500).
create or replace function public.close_transaction(p_id bigint, p_status text, p_player uuid default null) returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_tx transactions;
  v_balance integer;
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
       and not exists (select 1 from transactions where player_id = v_tx.player_id and kind = 'depot' and status = 'validee' and id <> v_tx.id)
    then
      perform bonus_offer(v_tx.player_id, 'premier_depot', least(v_tx.amount, 2000), v_tx.id);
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

-- 6. Un retrait demandé pendant un bonus actif annule ce bonus (le joueur l'a confirmé à l'écran).
--    Les bonus seulement proposés restent proposés.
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
    select id into v_bid from bonuses where player_id = p_player and status = 'actif';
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

-- 8. Compte supprimé : les bonus gardent le pseudo (comptabilité).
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
  update bonuses set player_pseudo = v.pseudo where player_id = p_player;
  perform bonus_close(id, 'annule') from bonuses where player_id = p_player and status = 'actif';
  insert into account_deletions (player_id, pseudo, balance, deleted_by) values (v.id, v.pseudo, v.balance, p_by);
  delete from players where id = p_player;
  return jsonb_build_object('pseudo', v.pseudo, 'balance', v.balance, 'avatar', v.avatar, 'auth_user_id', v.auth_user_id);
end;
$$;
revoke all on function public.delete_player(uuid, uuid) from public, anon, authenticated;

-- 9. Bilan : totaux des bonus (tous types).
--   credite = bonus acceptés ; propose = en attente de réponse ; refuse = refusés ;
--   joue = bonus misé qui a fini en argent réel chez d'autres joueurs ou en commission
--          (somme des variations réelles des manches + commissions ; 0 sans bonus) ;
--   converti = bonus passé en argent réel par le wagering.
drop view if exists public.caisses_bonus_depot;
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
  (select coalesce(-sum(amount), 0) from bonus_ledger where reason = 'annulation') as annule;
revoke all on public.caisses_bonus_joueurs from anon, authenticated;
