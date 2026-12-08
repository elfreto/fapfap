-- Totaux « Bonus » de la page admin : crédits de départ, bonus donnés par les admins, recharges gratuites.
-- Les crédits de départ ne sont pas dans le journal : solde = crédits de départ + somme du journal du joueur,
-- donc crédits de départ = somme des soldes - somme du journal des joueurs existants.
create or replace view public.caisses_bonus with (security_invoker = true) as
select
  (select coalesce(sum(p.balance), 0) from players p)
    - (select coalesce(sum(l.amount), 0) from ledger l join players p on p.id = l.player_id) as credits_depart,
  (select coalesce(sum(amount), 0) from ledger where reason = 'bonus') as bonus,
  (select coalesce(sum(amount), 0) from ledger where reason = 'recharge') as recharges;
revoke all on public.caisses_bonus from anon, authenticated;
