-- Remise à zéro du prototype (LeCerf, 2026-12-08) : efface toutes les données de crédit et de jeu
-- de tous les joueurs, administrateurs compris, et remet chaque solde au crédit de départ (5 000).
-- Garde les comptes (pseudos, connexions, avatars, rôles admin) et les coordonnées de dépôt.
-- Irréversible.

begin;

update players set balance = 5000, table_id = null;  -- = STARTING_CREDITS

delete from round_history;      -- historique et « Revoir la manche »
delete from ledger;             -- journal : manches, commissions, bonus, recharges, dépôts, retraits
delete from transactions;       -- demandes de dépôt et de retrait
delete from game_tables;        -- tables (table_public suit en cascade)
delete from account_deletions;  -- soldes perdus des comptes supprimés

commit;

-- Vérification attendue : soldes = 5 000 par compte, le reste à 0.
select
  (select count(*) from players) as comptes,
  (select coalesce(sum(balance), 0) from players) as soldes,
  (select count(*) from ledger) as journal,
  (select count(*) from transactions) as transactions,
  (select count(*) from round_history) as manches,
  (select count(*) from game_tables) as tables;
