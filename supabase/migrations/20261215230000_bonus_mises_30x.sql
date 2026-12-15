-- Déblocage du bonus par les mises (LeCerf, 15/12/2026, remplace « 30 manches misées à au moins 10 % du bonus ») :
-- - le bonus B0 reste bloqué (jamais misé, jamais retirable) ;
-- - il passe en argent réel quand le joueur a misé au total 30 × B0 (somme des mises des manches payantes réglées,
--   gagnées ou perdues) dans les 7 jours qui suivent l'acceptation ; sinon il expire (passe à 0) ;
-- - le montant converti est exactement B0, jamais plus (plafond 1 × B0) ;
-- - un retrait avant le déblocage annule les bonus bloqués (inchangé).
-- bonuses.wagered = somme des mises comptées, bonuses.target = 30 × initial.

-- Objectif en mises pour les bonus proposés ou en cours.
update public.bonuses set target = 30 * initial where status = 'propose';

-- Bonus en cours : on recompte les mises des manches déjà comptées (avec la mise de la table pour chaque manche).
with m as (
  select l.bonus_id, sum(coalesce(h.stake, 0)) as mises
    from public.bonus_ledger l
    join public.bonuses b on b.id = l.bonus_id and b.status = 'actif'
    left join lateral (
      select r.stake from public.round_history r
       where r.table_id = l.table_id and r.round_no = l.round_no
       order by r.id desc limit 1
    ) h on true
   where l.reason = 'manche'
   group by l.bonus_id
)
update public.bonuses b
   set wagered = least(coalesce(m.mises, 0), 30 * b.initial - 1),
       target = 30 * b.initial
  from (select id from public.bonuses where status = 'actif') a
  left join m on m.bonus_id = a.id
 where b.id = a.id;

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

-- Acceptation : bonus bloqué crédité, 7 jours pour miser 30 × le bonus.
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
  update bonuses set status = 'actif', accepted_at = now(), expires_at = now() + interval '7 days', wagered = 0, target = 30 * b.initial, balance = b.initial where id = b.id;
  update players set bonus_balance = bonus_balance + b.initial where id = p_player returning bonus_balance into v_bonus;
  insert into bonus_ledger (bonus_id, player_id, amount, reason) values (b.id, p_player, b.initial, 'credit');
  return v_bonus;
end;
$$;
revoke all on function public.bonus_accept(uuid, bigint) from public, anon, authenticated;

-- Déblocage : le montant exact du bonus passe en argent réel, plafonné à 1 × B0.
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
    v_conv := least(v_bal, b.initial);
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
    -- Bonus bloqué : tout le mouvement de la manche est en argent réel (CHECK balance >= 0 garde-fou).
    perform 1 from players where id = v_player for update;
    insert into ledger (table_id, round_no, player_id, amount, bonus, reason)
    values (p_id, p_round_no, v_player, v_amount, 0, e->>'reason');
    update players set balance = balance + v_amount where id = v_player;

    -- Bonus d'activité : manches payantes jouées.
    if e->>'reason' = 'manche' and v_stake > 0 and v_amount <> 0 then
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

    -- Déblocage (LeCerf, 15/12/2026) : la mise de chaque manche payante réglée avant l'échéance s'ajoute
    -- aux mises de chaque bonus bloqué ; à 30 × le bonus, le bonus passe en argent réel.
    if e->>'reason' = 'manche' and v_stake > 0 then
      for bon in select * from bonuses where player_id = v_player and status = 'actif' order by expires_at, id for update loop
        if now() < bon.expires_at then
          update bonuses set wagered = wagered + v_stake where id = bon.id returning * into bon;
          insert into bonus_ledger (bonus_id, player_id, table_id, round_no, amount, wager, reason)
          values (bon.id, v_player, p_id, p_round_no, 0, v_stake, 'manche');
          if bon.wagered >= bon.target then
            perform bonus_close(bon.id, 'converti');
          end if;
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
