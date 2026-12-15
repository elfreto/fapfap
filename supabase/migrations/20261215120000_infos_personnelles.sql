-- Informations personnelles du Profil (LeCerf, 15/12/2026) : nom et prénom, date de naissance,
-- téléphone (+237 suivi de 9 chiffres), e-mail. Facultatives, contrôlées par la fonction game.
alter table public.players add column if not exists full_name text check (full_name is null or char_length(full_name) between 3 and 80);
alter table public.players add column if not exists birth_date date;
alter table public.players add column if not exists phone text check (phone is null or phone ~ '^\+237[0-9]{9}$');
alter table public.players add column if not exists email text check (email is null or char_length(email) <= 254);
