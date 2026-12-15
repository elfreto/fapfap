#!/usr/bin/env python3
"""Génère les pages du site vitrine (site/*.html) à partir d'un en-tête et d'un pied de page communs.

Usage : python3 scripts/build-site.py   (puis committer les fichiers site/*.html produits).
Les textes des pages sont ici ; les styles sont dans site/assets/site.css.
"""
import hashlib
import re
from pathlib import Path

SITE = Path(__file__).resolve().parent.parent / "site"
PLAY = "https://jouer.fapfap.fr"

ICONS = {
    "user": '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
    "table": '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M8 12h8M12 8v8"/>',
    "trophy": '<path d="M7 4h10v4a5 5 0 0 1-10 0z"/><path d="M12 13v4M8 21h8M7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3"/>',
    "gift": '<rect x="3" y="8" width="18" height="13" rx="2"/><path d="M3 12h18M12 8v13M12 8c-2-4-6-4-6-1.5S9 8 12 8zm0 0c2-4 6-4 6-1.5S15 8 12 8z"/>',
    "layers": '<path d="M12 3 2 8l10 5 10-5-10-5z"/><path d="m2 13 10 5 10-5M2 17.5 12 22l10-4.5"/>',
    "calendar": '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/><path d="m10 15 1.5 1.5L15 13"/>',
    "phone": '<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M11 18h2"/>',
    "medal": '<circle cx="12" cy="15" r="6"/><path d="M8.5 10 6 2h4l2 5 2-5h4l-2.5 8"/><path d="m12 12 1 2 2 .3-1.5 1.4.4 2.1-1.9-1-1.9 1 .4-2.1L9 14.3l2-.3z"/>',
}


def icon(name: str) -> str:
    return (
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" '
        f'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{ICONS[name]}</svg>'
    )


def page(slug: str, title: str, desc: str, body: str) -> str:
    canon = "https://fapfap.fr/" + ("" if slug == "index" else slug)
    nav = "\n".join(
        f'<a href="{href}"{" aria-current=\"page\"" if s == slug else ""}>{label}</a>'
        for s, href, label in (("index", "/", "Accueil"), ("bonus", "/bonus", "Bonus"), ("faq", "/faq", "FAQ"))
    )
    return f"""<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<meta name="description" content="{desc}">
<link rel="canonical" href="{canon}">
<meta name="theme-color" content="#0a0607">
<meta property="og:type" content="website">
<meta property="og:locale" content="fr_FR">
<meta property="og:site_name" content="FapFap">
<meta property="og:title" content="{title}">
<meta property="og:description" content="{desc}">
<meta property="og:url" content="{canon}">
<meta property="og:image" content="https://fapfap.fr/assets/img/og.jpg">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" type="image/png" sizes="32x32" href="/assets/img/favicon-32.png">
<link rel="apple-touch-icon" href="/assets/img/apple-touch-icon.png">
<link rel="preload" href="/assets/fonts/inter-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/site.css">
<script src="/assets/site.js" defer></script>
</head>
<body>
<a class="skip" href="#contenu">Aller au contenu</a>

<header class="site-header">
<div class="container">
<a class="brand" href="/"><img src="/assets/img/logo.webp" alt="" width="44" height="44">FAP FAP</a>
<nav class="nav" aria-label="Menu principal">
{nav}
</nav>
<a class="btn btn--primary btn--sm" href="{PLAY}">Jouer maintenant</a>
</div>
</header>

<main id="contenu">
{body.strip()}
</main>

<footer class="site-footer">
<div class="container">
<div>
<a class="brand" href="/"><img src="/assets/img/logo.webp" alt="" width="36" height="36" loading="lazy">FAP FAP</a>
<p style="margin-top: 10px">Le jeu de cartes emblématique camerounais, en ligne.</p>
</div>
<ul class="footer-links" aria-label="Liens du pied de page">
<li><a href="/">Accueil</a></li>
<li><a href="/bonus">Bonus</a></li>
<li><a href="/faq">FAQ</a></li>
<li><a href="{PLAY}/confidentialite">Confidentialité</a></li>
<li><a href="mailto:support@fapfap.fr">support@fapfap.fr</a></li>
<li><a href="#cookies" data-cookies>Gérer les cookies</a></li>
</ul>
<p class="footer-legal">© 2026 FapFap. Tous droits réservés.</p>
</div>
</footer>

<dialog id="cookies" aria-labelledby="cookies-titre">
<h2 id="cookies-titre">Gérer les cookies</h2>
<p>Ce site n'utilise aucun cookie publicitaire ni de mesure d'audience. Il ne dépose aucun cookie sur ton appareil : il n'y a donc rien à accepter ni à refuser.</p>
<p>L'application de jeu, sur jouer.fapfap.fr, garde seulement ta session de connexion sur ton appareil, pour que tu restes connecté.</p>
<form method="dialog"><button class="btn btn--primary" type="submit">J'ai compris</button></form>
</dialog>
</body>
</html>
"""


def cta(title: str, text: str, logo: bool = False) -> str:
    img = '<img src="/assets/img/logo.webp" alt="" width="128" height="128" loading="lazy">\n' if logo else ""
    return f"""<section class="section">
<div class="container cta">
{img}<h2 class="title">{title}</h2>
{f'<p class="lead">{text}</p>' + chr(10) if text else ""}<a class="btn btn--primary btn--lg" href="{PLAY}">Jouer maintenant</a>
</div>
</section>"""


def card(icon_name: str, title: str, text: str, extra: str = "") -> str:
    return f"""<article class="card">
<span class="card__icon">{icon(icon_name)}</span>
<h3>{title}</h3>
<p>{text}</p>{extra}
</article>"""


# ---------- Questions (page FAQ) ----------
FAQ_JEU = [
    ("Faut-il télécharger une application ?", "Non. FapFap se joue dans le navigateur de ton téléphone ou de ton ordinateur. Tu peux l'ajouter à ton écran d'accueil."),
    ("Comment jouer avec mes amis ?", "Crée une table privée et partage le lien à tes amis, ou rejoins une table privée grâce au lien ou au code de la table."),
    ("Puis-je jouer sans miser ?", "Oui, choisis la mise « Gratuite ». Les conditions des éventuelles mises et bonus sont indiquées dans l'application. Connecte-toi et consulte-les à tout moment."),
    ("Où sont les règles du jeu ?", "Dans l'appli, page « Règle du jeu », et à tout moment à table via le bouton Options."),
]
FAQ_BONUS = [
    ("Le bonus est-il ajouté automatiquement ?", "Non, il t'est proposé dans l'appli. Tu choisis de l'accepter ou de le refuser."),
    ("Puis-je retirer mon bonus tout de suite ?", "Non. Il est bloqué jusqu'à ce que tu joues 30 manches, misées à au moins 10 % du bonus, dans les 7 jours qui suivent son acceptation ; il passe alors en argent réel."),
    ("Que se passe-t-il si je fais un retrait ?", "Les bonus pas encore convertis sont annulés."),
    ("Les parties gratuites comptent-elles ?", "Non. Les paliers d'activité ne comptent pas les manches jouées gratuitement."),
]


def faq_list(items) -> str:
    return "\n".join(f"<details><summary>{q}</summary><p>{a}</p></details>" for q, a in items)


SUITS = ('<span class="suit suit--black" aria-hidden="true">♠</span> <span class="suit suit--red" aria-hidden="true">♥</span>',
         '<span class="suit suit--black" aria-hidden="true">♣</span> <span class="suit suit--red" aria-hidden="true">♦</span>')

INDEX = f"""
<section class="hero">
<div class="hero__decor" aria-hidden="true"><span>♠</span><span>♥</span></div>
<div class="container hero__grid">
<div class="hero__text">
<p class="hero__suits">{SUITS[0]} Le jeu de cartes emblématique camerounais {SUITS[1]}</p>
<h1>Ta table de FapFap <span class="accent">t'attend.</span></h1>
<p class="lead">La distance n'est plus un obstacle. Joue au FapFap avec tes amis ou des joueurs de tout le pays, sur ton téléphone ou sur ton ordinateur. Gagne la manche au cinquième pli, et mieux encore avec un Korat.</p>
<div class="btn-row">
<a class="btn btn--primary btn--lg" href="{PLAY}">Entrer dans la partie</a>
<a class="btn btn--ghost btn--lg" href="/bonus">Voir les bonus</a>
</div>
</div>
<div class="hero__visual phone-glow">
<span class="chip chip--a" aria-hidden="true">♠</span>
<div class="phone phone--hero"><img src="/assets/img/table.webp" width="810" height="1440" fetchpriority="high" alt="Une partie gratuite de FapFap en cours à quatre joueurs"></div>
<span class="chip chip--b" aria-hidden="true">♥</span>
</div>
</div>
</section>

<section class="stats" aria-label="Le jeu en chiffres">
<div class="container">
<div class="stat"><b>31</b><span>cartes</span></div>
<div class="stat"><b>5</b><span>plis par manche</span></div>
<div class="stat"><b>2 à 4</b><span>joueurs par table</span></div>
<div class="stat"><b>60 s</b><span>par tour</span></div>
</div>
</section>

<section class="section">
<div class="container">
<div class="head">
<p class="kicker">01 · Comment ça marche</p>
<h2 class="title">Trois étapes, et tu es à table.</h2>
</div>
<div class="grid grid--3">
{card("user", "1. Connecte-toi", "Un clic avec ton compte Google, ou crée ton compte avec un pseudo. Choisis ton avatar.")}
{card("table", "2. Choisis ta table", "Clique sur JOUER, ensuite choisis ou crée une table de 2 à 4 joueurs, avec la mise de ton choix ou en partie gratuite. Table publique ou privée entre amis.")}
{card("trophy", "3. Gagne la manche", "Remporte le dernier pli et gagne la manche. Avec un Korat, c'est encore mieux.")}
</div>
</div>
</section>

<section class="section section--tight">
<div class="container split">
<div class="split__text">
<p class="kicker">02 · L'appli</p>
<h2 class="title">Une vraie table de jeu, partout avec toi.</h2>
<p class="lead">Cartes triées automatiquement, sons et vibreur, revoir une manche coup par coup, historique de tes parties. Si un joueur quitte la table, la partie continue avec les autres joueurs.</p>
<ul class="suit-list">
<li><span class="suit suit--red" aria-hidden="true">♦</span>Mode portrait et paysage</li>
<li><span class="suit suit--black" aria-hidden="true">♠</span>Tables privées pour jouer entre amis</li>
<li><span class="suit suit--red" aria-hidden="true">♥</span>Victoires spéciales : trois 7, Korat, total 16…</li>
</ul>
</div>
<div class="phones">
<div class="phone"><img src="/assets/img/connexion.webp" width="810" height="1440" loading="lazy" alt="Page de connexion de l'appli FapFap"></div>
<div class="phone"><img src="/assets/img/accueil.webp" width="810" height="1440" loading="lazy" alt="Page d'accueil de l'appli FapFap, solde à 0"></div>
</div>
</div>
</section>

<section class="section section--tight">
<div class="container">
<div class="promo">
<div class="promo__text">
<p class="kicker">03 · Bonus</p>
<p>De nombreux bonus t'attendent pour tes premiers pas, à chaque palier de manches, à chaque statut de victoire, et chaque mois pour les plus fidèles.</p>
</div>
<a class="btn btn--primary btn--lg" href="/bonus">Découvrir les bonus</a>
</div>
</div>
</section>

<section class="section section--tight">
<div class="container">
<article class="card" style="flex-direction: row; flex-wrap: wrap; align-items: center; gap: 24px">
<span class="card__icon">{icon("phone")}</span>
<div style="display: grid; gap: 8px; flex: 1 1 420px">
<p class="kicker">04 · Installer</p>
<h3 class="title title--sm">Pas d'appli à télécharger</h3>
<p>Ouvre jouer.fapfap.fr dans ton navigateur, puis « Ajouter à l'écran d'accueil ». L'icône FapFap s'installe comme une appli, sur iPhone comme sur Android.</p>
</div>
</article>
</div>
</section>

{cta("La table est ouverte.", "Le prochain pli, c'est le tien.", logo=True)}
"""

TIERS = [("bronze", "Bronze", "50"), ("argent", "Argent", "250"), ("or", "Or", "500"), ("diamant", "Diamant", "1 000"), ("platinum", "Platinum", "2 000")]
TIERS_HTML = "\n".join(
    f'<div class="tier tier--{k}">{icon("medal")}<b>{name}</b><span>{n} victoires</span></div>' for k, name, n in TIERS
)

BONUS = f"""
<section class="page-hero">
<div class="container">
<p class="crumbs"><a href="/">Accueil</a> / Bonus</p>
<h1 class="display">Plus tu joues,<br><span class="accent">plus tu es récompensé.</span></h1>
<p class="lead">Bonus de bienvenue, bonus d'activité, statuts de victoire et bonus de fidélité. Chaque bonus t'est proposé dans l'appli : tu l'acceptes ou tu le refuses.</p>
<a class="btn btn--primary btn--lg" href="{PLAY}">Voir mes bonus dans l'appli</a>
</div>
</section>

<section class="section section--tight">
<div class="container grid grid--4">
<article class="card card--hot">
<div class="card__top"><span class="card__icon">{icon("gift")}</span><span class="card__num">01 · BIENVENUE</span></div>
<p>Tous les nouveaux joueurs peuvent activer l'offre unique de bienvenue. Les détails sont indiqués dans l'application.</p>
</article>
<article class="card">
<div class="card__top"><span class="card__icon">{icon("layers")}</span><span class="card__num">02 · ACTIVITÉ</span></div>
<h3>Les paliers de manches suivants donnent droit à des bonus</h3>
<ul class="pills"><li>100 manches</li><li>200 manches</li><li>500 manches</li><li>1 000 manches</li></ul>
</article>
<article class="card">
<div class="card__top"><span class="card__icon">{icon("trophy")}</span><span class="card__num">03 · VICTOIRES</span></div>
<h3>Statuts de joueur</h3>
<p>Bronze, Argent, Or, Diamant, Platinum : à chaque statut atteint, reçois un bonus égal à ton nombre de victoires.</p>
</article>
<article class="card">
<div class="card__top"><span class="card__icon">{icon("calendar")}</span><span class="card__num">04 · FIDÉLITÉ</span></div>
<h3>Chaque mois</h3>
<p>Dès 1 000 victoires, l'équipe peut te proposer un bonus, au plus une fois par mois.</p>
</article>
</div>
</section>

<section class="section section--tight">
<div class="container">
<div class="head">
<p class="kicker">Les statuts</p>
<h2 class="title">Grimpe les marches.</h2>
</div>
<div class="tiers">
{TIERS_HTML}
</div>
</div>
</section>

<section class="section section--tight">
<div class="container">
<div class="head">
<h2 class="kicker">Comment ça marche</h2>
</div>
<div class="grid grid--4">
<article class="card"><span class="step">1</span><h3>Accepte le bonus</h3><p>Il s'affiche dans l'appli. Accepte-le ou refuse-le. Plusieurs bonus peuvent être en cours en même temps.</p></article>
<article class="card"><span class="step">2</span><h3>Il reste bloqué</h3><p>Le bonus ne sert pas à miser et ne se retire pas. Tes mises sont toujours en argent réel.</p></article>
<article class="card"><span class="step">3</span><h3>Joue 30 manches</h3><p>30 manches en 7 jours, misées à au moins 10 % du bonus. Sinon le bonus expire.</p></article>
<article class="card"><span class="step">4</span><h3>Il devient réel</h3><p>Tout le bonus passe en argent réel et peut être retiré.</p></article>
</div>
<p class="center muted" style="margin-top: 32px">Une question sur les bonus ? <a href="/faq">Consulte la FAQ</a>.</p>
</div>
</section>

{cta("Ton bonus t'attend à table.", "")}
"""

FAQ = f"""
<section class="page-hero">
<div class="container">
<p class="crumbs"><a href="/">Accueil</a> / FAQ</p>
<h1 class="display">Questions <span class="accent">fréquentes</span></h1>
<p class="lead">Tout savoir avant de jouer, et sur les bonus.</p>
</div>
</section>

<section class="section section--tight" style="padding-top: 8px">
<div class="container">
<div class="faq-group"><h2 class="kicker">Le jeu</h2></div>
<div class="faq">
{faq_list(FAQ_JEU)}
</div>
<div class="faq-group" style="margin-top: 56px"><h2 class="kicker">Les bonus</h2></div>
<div class="faq">
{faq_list(FAQ_BONUS)}
</div>
</div>
</section>

<section class="section">
<div class="container cta">
<h2 class="title">Une autre question ?</h2>
<p class="lead">Écris-nous à <a href="mailto:support@fapfap.fr">support@fapfap.fr</a>.</p>
<a class="btn btn--primary btn--lg" href="{PLAY}">Jouer maintenant</a>
</div>
</section>
"""

PAGES = {
    "index": ("FapFap · Le jeu de cartes emblématique camerounais, en ligne",
              "Joue au FapFap avec tes amis ou des joueurs de tout le pays, sur ton téléphone ou ton ordinateur, sans rien télécharger.", INDEX),
    "bonus": ("Bonus FapFap · Plus tu joues, plus tu es récompensé",
              "Bonus de bienvenue, bonus d'activité, statuts de victoire et bonus de fidélité : découvre les bonus FapFap.", BONUS),
    "faq": ("FAQ FapFap · Questions fréquentes",
            "Toutes les réponses aux questions sur FapFap : jouer sans télécharger, jouer entre amis, parties gratuites, règles et bonus.", FAQ),
}

def versioned(html: str) -> str:
    """Ajoute ?v=<empreinte du fichier> aux fichiers locaux de /assets (CSS, JS, images).

    Les fichiers de /assets sont gardés 7 jours en cache par le navigateur : sans ce numéro, un visiteur
    revenu après une mise à jour gardait l'ancien site.css avec les nouvelles pages (affichage cassé).
    """

    def add(m: re.Match) -> str:
        path = m.group(2)
        f = SITE / path.lstrip("/")
        if not f.is_file():
            return m.group(0)
        v = hashlib.sha256(f.read_bytes()).hexdigest()[:10]
        return f'{m.group(1)}="{path}?v={v}"'

    return re.sub(r'\b(src|href)="(/assets/(?!fonts/)[^"?#]+)"', add, html)


if __name__ == "__main__":
    for slug, (title, desc, body) in PAGES.items():
        (SITE / f"{slug}.html").write_text(versioned(page(slug, title, desc, body)), encoding="utf-8")
        print("écrit", f"site/{slug}.html")
