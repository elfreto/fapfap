# Site vitrine FapFap

Trois pages statiques (aucune compilation) : `index.html` (Accueil), `bonus.html` (`/bonus`) et `faq.html` (`/faq`, toutes les questions).
L'appli de jeu est sur https://jouer.fapfap.fr ; tous les boutons « Jouer » y mènent.

- Les pages sont générées par `python3 scripts/build-site.py` (en-tête, pied de page et textes au même endroit) : modifier le script puis relancer, et committer les `.html` produits.
- Styles communs (composants : boutons, cartes, titres de section, écrans de téléphone, FAQ…) dans `assets/site.css`, polices et images dans `assets/`. Polices hébergées ici (Inter, licence OFL dans `assets/fonts/`), aucun appel à un service tiers.
- Aucun cookie ; « Gérer les cookies » ouvre une fenêtre d'information (`assets/site.js`).
- `vercel.json` : adresses propres (`/bonus`), redirection vers l'appli des anciens liens (`/?t=CODE`, `/salon`, `/profil`, `/cgu`…), en-têtes de sécurité.

Mise en ligne : projet Vercel séparé, Root Directory = `site`, Framework = Other, sans commande de build. Domaines `fapfap.fr` et `www.fapfap.fr`.
Règles de contenu : aucune mention d'argent, de moyen de paiement ni de montant de bonus ; pas de CGU (réservées aux inscrits dans l'appli).
