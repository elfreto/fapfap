/**
 * Décor du Nouvel An : « Bonne et Heureuse Année 2027 » imprimé en or sur le feutre et une guirlande
 * lumineuse sur le rebord en noyer. Visible tout le mois de janvier 2027 (heure locale du joueur),
 * puis disparaît d'elle-même.
 */
export function isNewYear2027(now: Date = new Date()): boolean {
  return now.getFullYear() === 2027 && now.getMonth() === 0;
}

/** Positions des ampoules le long du rebord (en %), en laissant libre le milieu de chaque côté (badges des joueurs). */
const ALONG = [8, 15, 22, 29, 36, 43, 57, 64, 71, 78, 85, 92];
const COLORS = ["gold", "red", "white"] as const;

export function NewYearGarland() {
  const bulbs: Array<{ side: "top" | "bottom" | "left" | "right"; at: number }> = [];
  for (const side of ["top", "right", "bottom", "left"] as const) for (const at of ALONG) bulbs.push({ side, at });
  return (
    <div className="ny-garland" aria-hidden="true">
      {bulbs.map(({ side, at }, i) => (
        <span
          key={i}
          className={`ny-bulb ny-${side} ny-${COLORS[i % COLORS.length]}`}
          style={{ ["--at" as string]: `${at}%`, animationDelay: `${((i * 7) % 12) * 0.25}s` }}
        />
      ))}
    </div>
  );
}

export function NewYearGreeting() {
  return (
    <div className="ny-greeting" aria-label="Bonne et Heureuse Année 2027">
      <span className="ny-line">
        <span>Bonne et Heureuse</span> <span>Année</span>
      </span>
      <span className="ny-year">2027</span>
    </div>
  );
}
