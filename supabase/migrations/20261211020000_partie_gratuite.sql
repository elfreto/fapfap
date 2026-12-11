-- Partie gratuite (LeCerf, 11/12/2026) : mise 0, sans caisse Korat ; personne ne gagne ni ne perd de crédits.
alter table public.game_tables drop constraint if exists game_tables_stake_check;
alter table public.game_tables
  add constraint game_tables_stake_check check (stake in (0,25,50,100,200,300,400,500,1000,2000,5000,10000));
