export function Rules({ onClose }: { onClose: () => void }) {
  return (
    <div className="modal" role="dialog" aria-label="Règles du jeu">
      <div className="modal-box rules">
        <div className="modal-head">
          <h2>Règles du jeu</h2>
          <button type="button" className="btn ghost" onClick={onClose}>
            Fermer
          </button>
        </div>
        <RulesBody />
      </div>
    </div>
  );
}

/** Page « Règle du jeu » (/regles), ouverte depuis l'accueil. */
export function RulesPage({ onBack, nav }: { onBack: () => void; nav: React.ReactNode }) {
  return (
    <main className="screen page-screen">
      <div className="tx-screen">
        <header className="tx-head page-head">
          <button type="button" className="tx-icon" aria-label="Retour" onClick={onBack}>
            ‹
          </button>
          <h1>Règle du jeu</h1>
        </header>
        <article className="tx-card rules rules-page">
          <RulesBody />
        </article>
      </div>
      {nav}
    </main>
  );
}

function RulesBody() {
  return (
    <>
        <h3>Le paquet</h3>
        <p>
          31 cartes : Tchaka ♣, Zing ♦ et Koubi ♥ de 3 à 10, Black ♠ de 3 à 9. Du plus faible au plus fort : 3, 4, 5, 6, 7,
          8, 9, 10. Tables de 2 à 4 joueurs.
        </p>
        <h3>La manche</h3>
        <ul>
          <li>
            Avant chaque manche, appuyez sur « Jouer » (ou « Manche suivante ») pour être prêt. La manche commence quand tous
            les joueurs sont prêts. 30 secondes après le premier joueur prêt, ceux qui n'ont pas appuyé passent la manche.
            Un joueur qui passe 3 manches de suite est retiré de la table au début de la 4e.
          </li>
          <li>Chaque joueur reçoit 5 cartes (3 puis 2) et joue une carte par pli, 5 plis en tout.</li>
          <li>On joue dans le sens inverse des aiguilles d'une montre : après vous, c'est au joueur à votre droite.</li>
          <li>Le meneur pose la carte de son choix : son enseigne est l'enseigne demandée.</li>
          <li>Si vous avez l'enseigne demandée, vous devez la jouer. Sinon, jouez n'importe quelle carte.</li>
          <li>La plus forte carte de l'enseigne demandée gagne le pli, et son joueur mène le pli suivant.</li>
          <li>Le gagnant du 5e pli gagne la manche. La manche suivante commence par le joueur à sa droite.</li>
          <li>Vous avez 60 secondes pour jouer, sinon vous êtes considéré comme ayant abandonné.</li>
        </ul>
        <h3>Gains</h3>
        <ul>
          <li>Victoire simple : chaque adversaire paie 1 × la mise.</li>
          <li>Korat (gagner le 5e pli avec un 3) : chaque adversaire paie 2 × la mise.</li>
          <li>Il faut au moins 2 × la mise pour jouer une manche.</li>
          <li>La plateforme prélève une commission de 10 % sur le gain du vainqueur (jamais sur sa mise, qui lui est rendue).</li>
        </ul>
        <h3>Victoires spéciales (dès la distribution, de la plus forte à la plus faible)</h3>
        <ol>
          <li>Brelan de 7 (trois 7) : simple</li>
          <li>Carré de 7 (les quatre 7) : Korat</li>
          <li>Total des 5 cartes = 16 : Korat</li>
          <li>Carré (quatre cartes de même valeur) : simple</li>
          <li>5 cartes de la même enseigne : simple</li>
          <li>Brelan de 3 : simple</li>
          <li>Total des 5 cartes entre 17 et 21 : simple</li>
        </ol>
        <p>À égalité, la plus petite somme gagne, puis le joueur servi en premier.</p>
        <h3>Abandon</h3>
        <ul>
          <li>
            Le bouton « Abandonner » est disponible après la distribution, jusqu'à ce que le vainqueur du 2e pli joue la
            première carte du 3e pli. Ensuite il disparaît : seul le délai de 60 s fait abandonner.
          </li>
          <li>Abandon avant le 3e pli : vous payez 1 × la mise au vainqueur, même s'il gagne par Korat.</li>
          <li>Abandon à partir du 3e pli (60 s écoulées) : 1 × la mise, ou 2 × si le vainqueur gagne par Korat.</li>
          <li>Vos cartes restantes sont retirées ; celles déjà posées restent visibles mais ne peuvent plus gagner.</li>
          <li>
            Si vous deviez mener, la main passe au joueur qui avait la plus haute carte de l'enseigne demandée au pli
            précédent (au 1er pli : au joueur suivant).
          </li>
          <li>
            S'il ne reste qu'un joueur, il gagne aussitôt : ceux qui ont abandonné avant le 3e pli paient 1 × la mise, ceux
            qui ont abandonné ensuite paient 2 × la mise.
          </li>
        </ul>
        <h3>Bonus</h3>
        <ul>
          <li>Premier dépôt (dès 500 Ꞙ) : bonus de 100 % du dépôt, jusqu'à 2 000 Ꞙ.</li>
          <li>Manches jouées avec de l'argent réel : 100 Ꞙ de bonus à 100 manches, 200 à 200, 500 à 500, 1 000 à 1 000.</li>
          <li>
            Victoires : statut Bronze à 50 (50 Ꞙ de bonus), Argent à 250 (250 Ꞙ), Or à 500 (500 Ꞙ), Diamant à 1 000 (1 000 Ꞙ), Platinum à 2 000
            (2 000 Ꞙ).
          </li>
          <li>Bonus de fidélité : dès 1 000 victoires, l'équipe peut te proposer 100 Ꞙ de bonus, au plus une fois par mois.</li>
          <li>Chaque bonus t'est proposé : tu l'acceptes ou tu le refuses. Plusieurs bonus peuvent être en cours en même temps.</li>
          <li>Le bonus est bloqué : il ne sert jamais à miser, même si ton argent réel ne suffit pas. Tes mises et tes gains sont toujours en argent réel.</li>
          <li>Quand le total de tes mises atteint 30 fois le bonus dans les 7 jours qui suivent l'acceptation (par exemple 60 000 Ꞙ pour un bonus de 2 000 Ꞙ), le montant exact du bonus passe en argent réel, jamais plus. Sinon il expire. Un retrait avant le déblocage annule les bonus bloqués.</li>
        </ul>
        <p className="muted">
          Détails dans les{" "}
          <a href="/cgu" target="_blank" rel="noopener">
            conditions générales d'utilisation
          </a>
          .
        </p>
    </>
  );
}
