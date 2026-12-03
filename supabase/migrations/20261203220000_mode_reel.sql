-- Mode réel (LeCerf, 2026-12-03) : plus de crédits offerts à l'inscription.
-- Le serveur crée déjà les comptes avec 0 (STARTING_CREDITS) ; la valeur par défaut de la colonne suit.
alter table players alter column balance set default 0;
