-- Création d'une table publique : on assoit d'abord le joueur à une table publique ouverte
-- de même mise et même nombre de places qui a une place libre ; sinon (si demandé) on crée la table.
-- Tout se fait dans une seule transaction, sous un verrou par (mise, places) : deux joueurs qui créent
-- en même temps la même table se retrouvent à la même table au lieu d'en ouvrir deux.
create or replace function public.seat_or_create_table(
  p_player uuid,
  p_stake integer,
  p_capacity integer,
  p_create boolean,
  p_code text
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_id text;
begin
  perform pg_advisory_xact_lock(hashtext('fapfap_table:' || p_stake || ':' || p_capacity));

  -- Priorité : table en attente, puis la plus remplie (la manche part plus vite), puis la plus ancienne.
  -- Les tables dont aucun joueur assis n'a donné signe de vie depuis 3 minutes sont ignorées.
  select g.id into v_id
    from game_tables g
   where status <> 'closed'
     and not is_private
     and stake = p_stake
     and capacity = p_capacity
     and cardinality(seats) between 1 and capacity - 1
     and not (p_player = any(seats))
     and exists (select 1 from players pl where pl.id = any(g.seats) and pl.last_seen > now() - interval '3 minutes')
   order by (status = 'waiting') desc, cardinality(seats) desc, created_at
   limit 1
   for update of g;

  if v_id is not null then
    update game_tables
       set seats = seats || p_player,
           first_player = coalesce(first_player, p_player),
           version = version + 1,
           updated_at = now()
     where id = v_id;
    update players set table_id = v_id where id = p_player;
    return jsonb_build_object('id', v_id, 'created', false);
  end if;

  if not p_create then
    return null;
  end if;

  insert into game_tables (id, stake, capacity, seats, status, is_private, password_hash, created_by, first_player)
  values (p_code, p_stake, p_capacity, array[p_player], 'waiting', false, null, p_player, p_player);
  update players set table_id = p_code where id = p_player;
  return jsonb_build_object('id', p_code, 'created', true);
end;
$$;

revoke all on function public.seat_or_create_table(uuid,integer,integer,boolean,text) from public, anon, authenticated;

-- Recherche rapide des tables publiques ouvertes par mise et nombre de places.
create index if not exists game_tables_match_idx on public.game_tables (stake, capacity) where status <> 'closed' and not is_private;
