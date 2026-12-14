-- Correctif (14/12/2026) : en production, bonus_ledger.bonus_id pointait encore vers l'ancienne table
-- deposit_bonuses (restée d'une première version de la migration bonus) au lieu de bonuses :
-- « Accepter » un bonus échouait (erreur serveur, clé étrangère). On repointe la clé et on supprime l'ancienne table vide.

alter table public.bonus_ledger drop constraint if exists bonus_ledger_bonus_id_fkey;
alter table public.bonus_ledger
  add constraint bonus_ledger_bonus_id_fkey foreign key (bonus_id) references public.bonuses(id) on delete cascade;
drop table if exists public.deposit_bonuses;
