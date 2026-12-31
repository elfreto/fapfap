/**
 * Décor du Nouvel An : « Bonne et Heureuse Année 2027 » gravé dans les quatre coins du feutre et une guirlande
 * lumineuse sur le rebord en noyer. Visible du 31 décembre 2026 au 31 janvier 2027 (heure locale du joueur),
 * puis disparaît d'elle-même.
 */
export function isNewYear2027(now: Date = new Date()): boolean {
  // Du 31 décembre 2026 (mise en ligne demandée tout de suite) au 31 janvier 2027 inclus.
  const fromNewYearsEve = now.getFullYear() === 2026 && now.getMonth() === 11 && now.getDate() === 31;
  return fromNewYearsEve || (now.getFullYear() === 2027 && now.getMonth() === 0);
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

/** Vœux gravés dans les quatre coins du feutre, chacun tourné vers son coin, à lire dans le sens des aiguilles d'une montre. */
const CORNERS = [
  ["tl", "Bonne et"],
  ["tr", "Heureuse"],
  ["br", "Année"],
  ["bl", "2027"],
] as const;

export function NewYearGreeting() {
  return (
    <div className="ny-corners" aria-label="Bonne et Heureuse Année 2027">
      {CORNERS.map(([corner, word]) => (
        <span key={corner} className={`ny-engraved ny-${corner}`} aria-hidden="true">{word}</span>
      ))}
    </div>
  );
}
