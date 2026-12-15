-- Audit de sécurité du 15/12/2026 : droits minimaux pour les clés publiques (anon, authenticated).
-- Aujourd'hui la sécurité repose seulement sur la RLS (activée sans règle = tout refusé). On retire aussi
-- les droits SQL, pour qu'une table créée un jour sans RLS ne soit pas lisible par tout le monde.
-- La fonction game utilise la clé service_role : elle n'est pas concernée.

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from anon, authenticated, public;
-- La fonction game (service_role) garde tous ses droits.
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

-- Seule exception : la vue publique des tables (temps réel de l'écran de jeu).
grant select on public.table_public to anon, authenticated;

-- Tables, séquences et fonctions créées plus tard : aucun droit par défaut pour les clés publiques.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated, public;
