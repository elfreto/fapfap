-- Points mineurs de l'audit de sécurité du 2026-12-15.

-- 1. table_public est lisible par tous (temps réel) : elle ne garde plus qu'un signal de changement.
--    La fonction game n'y écrit plus que { id } ; on vide ici ce qui y était déjà (pseudos, soldes, cartes jouées…).
update public.table_public set data = jsonb_build_object('id', id);

-- 4. Extension http inutilisée (elle permettait à la base d'appeler Internet).
drop extension if exists http;
