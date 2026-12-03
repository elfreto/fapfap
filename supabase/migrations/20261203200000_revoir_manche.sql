-- 03/12/2026 : revoir une manche terminée depuis l'historique.
-- Le serveur enregistre le déroulé de la manche (mains distribuées, plis carte par carte, abandons).
-- Les manches jouées avant ce changement n'ont pas de déroulé : elles ne peuvent pas être revues.

alter table public.round_history add column if not exists replay jsonb;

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
