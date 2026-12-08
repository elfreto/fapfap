-- Remise à zéro pour le lancement en argent réel (à coller UNE fois dans l'éditeur SQL Supabase, le jour J).
-- Efface tout ce qui vient des tests : manches, historique, journal des crédits, dépôts/retraits, tables.
-- Garde les comptes (pseudos, mots de passe, avatars, admin) avec le crédit de départ (200).
-- Irréversible : faire une sauvegarde avant (Database › Backups, offre Pro), ou exporter les tables.

begin;

update players set balance = 200, table_id = null;  -- = STARTING_CREDITS

delete from round_history;
delete from ledger;
delete from transactions;
delete from game_tables;   -- supprime aussi table_public (cascade)
delete from rate_limits;

-- Facultatif : supprimer aussi les comptes de test, sauf l'administrateur.
-- delete from players where not is_admin;

commit;

-- Vérification attendue : soldes = 200 × nombre de comptes, le reste à 0.
select
  (select coalesce(sum(balance), 0) from players) as soldes,
  (select count(*) from ledger) as journal,
  (select count(*) from transactions) as transactions,
  (select count(*) from round_history) as manches,
  (select count(*) from game_tables) as tables;
