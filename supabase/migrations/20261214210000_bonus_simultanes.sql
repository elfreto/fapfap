-- Plusieurs bonus actifs en même temps (LeCerf, 14/12/2026) : plus de règle « un seul bonus à la fois ».
-- Chaque bonus a son propre solde (bonuses.balance) ; players.bonus_balance reste la somme des bonus actifs.
-- - Mise : l'argent réel d'abord, puis les bonus, l'échéance la plus proche d'abord.
-- - Gain : la part bonus revient aux bonus qui ont financé la mise, au prorata.
-- - Wagering : chaque manche réglée compte la mise de la table pour chaque bonus actif.
-- - Conversion (30 × B0, plafond 10 × B0), expiration (15 jours) : bonus par bonus.
-- - Un retrait annule tous les bonus en cours.

alter table public.bonuses add column if not exists balance integer not null default 0;
-- Reprise : jusqu'ici un seul bonus actif par joueur, qui portait tout le solde bonus.
update public.bonuses b set balance = p.bonus_balance
  from public.players p
 where b.player_id = p.id and b.status = 'actif' and b.balance = 0;

drop index if exists public.bonuses_un_actif;

create or replace function public.bonus_close(p_bonus bigint, p_status text) returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  b bonuses;
  v_bal integer;
  v_conv integer := 0;
begin
  select * into b from bonuses where id = p_bonus and status = 'actif' for update;
  if b.id is null then return 0; end if;
  perform 1 from players where id = b.player_id for update;
  v_bal := greatest(coalesce(b.balance, 0), 0);
  if p_status = 'converti' then
    v_conv := least(v_bal, 10 * b.initial);
    update players set balance = balance + v_conv, bonus_balance = greatest(bonus_balance - v_bal, 0) where id = b.player_id;
    if v_conv > 0 then
      insert into ledger (player_id, amount, reason) values (b.player_id, v_conv, 'bonus_converti');
    end if;
    insert into bonus_ledger (bonus_id, player_id, amount, reason) values (b.id, b.player_id, -v_bal, 'conversion');
  elsif p_status in ('expire','annule') then
    update players set bonus_balance = greatest(bonus_balance - v_bal, 0) where id = b.player_id;
    insert into bonus_ledger (bonus_id, player_id, amount, reason)
    values (b.id, b.player_id, -v_bal, case when p_status = 'expire' then 'expiration' else 'annulation' end);
  else
    raise exception 'statut_invalide' using errcode = 'P0001';
  end if;
  update bonuses set status = p_status, balance = 0, converted = case when p_status = 'converti' then v_conv end, closed_at = now()
   where id = b.id;
  return v_conv;
end;
$$;
revoke all on function public.bonus_close(bigint, text) from public, anon, authenticated;

-- Le joueur accepte un bonus proposé : crédité tout de suite, valable 15 jours, même si d'autres sont en cours.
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
  select * into b from bonuses where id = p_bonus and player_id = p_player for update;
  if b.id is null or b.status <> 'propose' then
    raise exception 'bonus_introuvable' using errcode = 'P0001';
  end if;
  update bonuses set status = 'actif', accepted_at = now(), expires_at = now() + interval '15 days', wagered = 0, balance = b.initial where id = b.id;
  update players set bonus_balance = bonus_balance + b.initial where id = p_player returning bonus_balance into v_bonus;
  insert into bonus_ledger (bonus_id, player_id, amount, reason) values (b.id, p_player, b.initial, 'credit');
  return v_bonus;
end;
$$;
revoke all on function public.bonus_accept(uuid, bigint) from public, anon, authenticated;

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
  v_left integer;
  v_part integer;
  v_contrib integer;
  v_total integer;
  v_done integer;
  v_shares jsonb;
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

    -- Répartition de la part bonus entre les bonus actifs (plusieurs possibles, LeCerf 14/12/2026).
    -- Ordre : l'échéance la plus proche d'abord. Perte : puisée dans cet ordre. Gain : réparti entre les bonus
    -- qui ont financé la mise, au prorata de leur part (le reste d'arrondi au premier).
    v_shares := '{}'::jsonb;
    if e->>'reason' = 'manche' and v_b < 0 then
      v_left := -v_b;
      for bon in select * from bonuses where player_id = v_player and status = 'actif' order by expires_at, id for update loop
        exit when v_left <= 0;
        v_part := least(bon.balance, v_left);
        if v_part > 0 then
          update bonuses set balance = balance - v_part where id = bon.id;
          v_shares := v_shares || jsonb_build_object(bon.id::text, -v_part);
          v_left := v_left - v_part;
        end if;
      end loop;
    elsif e->>'reason' = 'manche' and v_b > 0 then
      -- Part de la mise financée par le bonus (avant la manche).
      v_left := greatest(v_stake - greatest(v_real, 0), 0);
      v_total := 0;
      for bon in select * from bonuses where player_id = v_player and status = 'actif' order by expires_at, id for update loop
        v_contrib := least(bon.balance, v_left);
        v_left := v_left - v_contrib;
        v_shares := v_shares || jsonb_build_object(bon.id::text, v_contrib);
        v_total := v_total + v_contrib;
      end loop;
      v_done := 0;
      for bon in select * from bonuses where player_id = v_player and status = 'actif' order by expires_at, id loop
        if v_total > 0 then
          v_part := floor(v_b::numeric * (v_shares->>bon.id::text)::integer / v_total)::integer;
        else
          v_part := 0;
        end if;
        v_shares := v_shares || jsonb_build_object(bon.id::text, v_part);
        v_done := v_done + v_part;
      end loop;
      -- Reste d'arrondi (ou tout le gain si aucune part) au premier bonus.
      select * into bon from bonuses where player_id = v_player and status = 'actif' order by expires_at, id limit 1;
      if bon.id is not null then
        v_shares := v_shares || jsonb_build_object(bon.id::text, coalesce((v_shares->>bon.id::text)::integer, 0) + v_b - v_done);
      end if;
      for bon in select * from bonuses where player_id = v_player and status = 'actif' loop
        update bonuses set balance = balance + coalesce((v_shares->>bon.id::text)::integer, 0) where id = bon.id;
      end loop;
    end if;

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
      -- Chaque bonus actif compte la mise de la table (manche réglée avant son échéance) ; conversions bonus par bonus.
      for bon in select * from bonuses where player_id = v_player and status = 'actif' order by expires_at, id for update loop
        if v_stake > 0 and now() < bon.expires_at then
          update bonuses set wagered = wagered + v_stake where id = bon.id returning * into bon;
        end if;
        insert into bonus_ledger (bonus_id, player_id, table_id, round_no, amount, wager, reason)
        values (bon.id, v_player, p_id, p_round_no, coalesce((v_shares->>bon.id::text)::integer, 0),
                case when v_stake > 0 and now() < bon.expires_at then v_stake else 0 end, 'manche');
        if bon.wagered >= bon.target and now() < bon.expires_at then
          perform bonus_close(bon.id, 'converti');
        end if;
      end loop;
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
    -- Annule tous les bonus en cours.
    for v_bid in select id from bonuses where player_id = p_player and status = 'actif' order by id loop
      perform bonus_close(v_bid, 'annule');
    end loop;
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
