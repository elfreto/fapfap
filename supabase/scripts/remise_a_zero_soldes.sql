-- Remise à zéro des soldes (LeCerf, 14/12/2026) : solde de départ = 0 pour tout le monde.
-- Efface toutes les données d'argent et de jeu de tous les joueurs, administrateurs compris :
-- soldes réels et bonus à 0, compteurs de manches et de victoires à 0, bonus, journal, transactions,
-- manches et tables supprimés. Garde les comptes (pseudos, connexions, avatars, rôles admin, CGU acceptées)
-- et les coordonnées de dépôt. Irréversible.

begin;

update players set balance = 0, bonus_balance = 0, real_rounds = 0, paid_wins = 0, table_id = null;

delete from bonuses;            -- bonus proposés, en cours, convertis… (bonus_ledger suit en cascade)
delete from round_history;      -- historique et « Revoir la manche »
delete from ledger;             -- journal : manches, commissions, bonus, recharges, dépôts, retraits
delete from transactions;       -- demandes de dépôt et de retrait
delete from game_tables;        -- tables (table_public suit en cascade)
delete from account_deletions;  -- soldes perdus des comptes supprimés

commit;

-- Vérification attendue : tout à 0 sauf le nombre de comptes.
select
  (select count(*) from players) as comptes,
  (select coalesce(sum(balance), 0) from players) as soldes,
  (select coalesce(sum(bonus_balance), 0) from players) as bonus,
  (select count(*) from bonuses) as bonus_proposes,
  (select count(*) from ledger) as journal,
  (select count(*) from transactions) as transactions,
  (select count(*) from round_history) as manches,
  (select count(*) from game_tables) as tables;
