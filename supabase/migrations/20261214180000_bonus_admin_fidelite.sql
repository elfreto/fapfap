-- Bonus admin de fidélité (LeCerf, 14/12/2026) : le bouton « Bonus +100 » ne crédite plus d'argent réel.
-- Il propose au joueur un bonus de 100 Ꞙ traité comme tous les autres (accepter / refuser, wagering 30 ×,
-- conversion plafonnée à 10 ×, 15 jours, annulé par un retrait), seulement si le joueur a au moins
-- 1 000 victoires, et une seule fois par mois civil (heure du Cameroun) : type « admin_AAAA-MM ».

alter table public.bonuses add column if not exists admin_id uuid references public.players(id) on delete set null;

-- Renvoie le solde réel du joueur (inchangé), comme l'ancienne version.
create or replace function public.admin_bonus(p_player uuid, p_amount integer, p_admin uuid) returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  p players;
  v_kind text := 'admin_' || to_char(now() at time zone 'Africa/Douala', 'YYYY-MM');
begin
  if p_amount <> 100 then
    raise exception 'bonus_invalide' using errcode = 'P0001';
  end if;
  select * into p from players where id = p_player for update;
  if p.id is null then
    raise exception 'joueur_introuvable' using errcode = 'P0001';
  end if;
  if coalesce(p.paid_wins, 0) < 1000 then
    raise exception 'victoires_insuffisantes' using errcode = 'P0001';
  end if;
  if exists (select 1 from bonuses where player_id = p_player and kind = v_kind) then
    raise exception 'deja_ce_mois' using errcode = 'P0001';
  end if;
  perform bonus_offer(p_player, v_kind, p_amount);
  update bonuses set admin_id = p_admin where player_id = p_player and kind = v_kind;
  return p.balance;
end;
$$;
revoke all on function public.admin_bonus(uuid, integer, uuid) from public, anon, authenticated;

-- Solde de départ = 0 (le serveur l'écrit déjà à l'inscription ; la valeur par défaut était 10 000).
alter table public.players alter column balance set default 0;
