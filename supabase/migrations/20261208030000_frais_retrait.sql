-- 08/12/2026 : frais de retrait (LeCerf). Le joueur est débité du montant demandé + les frais ;
-- transactions.amount = total débité, transactions.fee = frais inclus (montant à envoyer = amount - fee).
-- Un refus ou une annulation rend le total (close_transaction rend déjà transactions.amount).
alter table public.transactions add column if not exists fee integer not null default 0 check (fee >= 0);

drop function if exists public.request_transaction(uuid, text, text, integer, text, text, integer);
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
