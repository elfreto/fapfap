/**
 * Effets sonores et vibreur de la table.
 *
 * Les sons de la distribution (assets/distribution.mp3), de la carte jouée (assets/carte.mp3) et de la victoire
 * (assets/victoire.mp3), de la défaite (assets/defaite.mp3) et du Korat (assets/korat.mp3) sont les fichiers fournis par LeCerf ;
 * les autres sons sont synthétisés avec la Web Audio API. Tant qu'un fichier n'est pas chargé, des claquements synthétisés le remplacent.
 * Les navigateurs bloquent le son tant que l'utilisateur n'a pas touché la page : le contexte audio
 * est créé et débloqué au premier toucher, clic ou touche du clavier.
 * Le vibreur passe par navigator.vibrate (Android notamment ; non pris en charge par Safari sur iPhone).
 */

import carteUrl from "./assets/carte.mp3";
import distributionUrl from "./assets/distribution.mp3";
import victoireUrl from "./assets/victoire.mp3";
import defaiteUrl from "./assets/defaite.mp3";
import koratUrl from "./assets/korat.mp3";
import musiqueUrl from "./assets/musique.mp3";

const MUTE_KEY = "fapfap-muted";

let ctx: AudioContext | null = null;
let noise: AudioBuffer | null = null;
/** Fichiers sons décodés, par adresse. */
const buffers = new Map<string, AudioBuffer>();
const loading = new Set<string>();
let muted = readMuted();

function readMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    return false;
  }
}

export function isMuted(): boolean {
  return muted;
}

export function setMuted(value: boolean): void {
  muted = value;
  try {
    localStorage.setItem(MUTE_KEY, value ? "1" : "0");
  } catch {
    /* stockage indisponible : le choix vaut pour la session */
  }
  if (value) navigator.vibrate?.(0);
  syncMusic();
}

function unlock() {
  try {
    if (!ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      ctx = new AC();
    }
    if (ctx.state === "suspended") void ctx.resume();
    for (const url of [carteUrl, distributionUrl, victoireUrl, defaiteUrl, koratUrl]) load(ctx, url);
  } catch {
    ctx = null;
  }
  unlockMusic();
}

/* Musique de fond : élément <audio> en boucle (pas de décodage complet en mémoire, utile pour un long morceau). */
const MUSIC_VOLUME = 0.25;
let music: HTMLAudioElement | null = null;
let musicWanted = false;
let musicUnlocked = false;

function musicElement(): HTMLAudioElement | null {
  if (!music) {
    music = new Audio(musiqueUrl);
    music.loop = true;
    music.preload = "auto";
    music.volume = MUSIC_VOLUME;
  }
  return music;
}

/**
 * À chaque toucher, clic ou touche : relance la musique si elle devrait jouer et ne joue pas.
 * Les navigateurs refusent la lecture hors d'un geste de l'utilisateur (et certains événements, comme
 * pointerdown au doigt, ne comptent pas) : en cas de refus, on réessaie simplement au geste suivant.
 * Si la musique n'est pas encore voulue, une lecture muette puis une pause l'autorisent pour plus tard (Safari sur iPhone).
 */
function unlockMusic() {
  const el = musicElement();
  if (!el) return;
  if (musicWanted && !muted) {
    if (el.paused) el.play().then(() => (musicUnlocked = true), () => undefined);
    return;
  }
  if (musicUnlocked) return;
  el.muted = true;
  el.play()
    .then(() => {
      musicUnlocked = true;
      el.muted = false;
      syncMusic();
    })
    .catch(() => {
      el.muted = false;
    });
}

/** Applique l'état voulu ; si le navigateur refuse la lecture, le prochain geste la relancera. */
function syncMusic() {
  const el = musicElement();
  if (!el) return;
  if (musicWanted && !muted) {
    if (el.paused) el.play().catch(() => undefined);
  } else if (!el.paused) el.pause();
}

/** Musique de fond à la table : true la lance (en boucle), false l'arrête. */
export function setMusic(on: boolean): void {
  musicWanted = on;
  syncMusic();
}

if (typeof window !== "undefined") {
  for (const ev of ["pointerdown", "pointerup", "touchend", "click", "keydown"]) window.addEventListener(ev, unlock, { capture: true, passive: true });
}

function load(ac: AudioContext, url: string) {
  if (buffers.has(url) || loading.has(url)) return;
  loading.add(url);
  fetch(url)
    .then((r) => r.arrayBuffer())
    .then((data) => new Promise<AudioBuffer>((resolve, reject) => ac.decodeAudioData(data, resolve, reject)))
    .then((buf) => {
      buffers.set(url, buf);
    })
    .catch(() => {
      loading.delete(url); // nouvel essai au prochain toucher
    });
}

/** Joue un fichier décodé ; renvoie false s'il n'est pas encore chargé. */
function playBuffer(ac: AudioContext, url: string, t: number, gain = 1): boolean {
  const buf = buffers.get(url);
  if (!buf) return false;
  const src = ac.createBufferSource();
  src.buffer = buf;
  const g = ac.createGain();
  g.gain.value = gain;
  src.connect(g).connect(ac.destination);
  src.start(t);
  return true;
}

/** Contexte audio prêt à jouer, ou null (son coupé, pas encore débloqué, non pris en charge). */
function audio(): AudioContext | null {
  if (muted || !ctx || ctx.state !== "running") return null;
  return ctx;
}

function noiseBuffer(ac: AudioContext): AudioBuffer {
  if (noise && noise.sampleRate === ac.sampleRate) return noise;
  const len = Math.floor(ac.sampleRate * 0.25);
  noise = ac.createBuffer(1, len, ac.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  return noise;
}

function vibrate(pattern: number | number[]) {
  if (muted) return;
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* non pris en charge */
  }
}

/** Bruit d'une carte : le fichier fourni s'il est chargé, sinon le claquement synthétisé. */
function cardAt(ac: AudioContext, t: number, gain = 1) {
  if (!playBuffer(ac, carteUrl, t, gain)) snapAt(ac, t, gain);
}

/** Claquement d'une carte posée sur le feutre (bruit filtré très court + petit choc grave). */
function snapAt(ac: AudioContext, t: number, gain = 1) {
  const src = ac.createBufferSource();
  src.buffer = noiseBuffer(ac);
  src.playbackRate.value = 0.9 + Math.random() * 0.3;
  const band = ac.createBiquadFilter();
  band.type = "bandpass";
  band.frequency.value = 2200 + Math.random() * 1200;
  band.Q.value = 0.8;
  const env = ac.createGain();
  env.gain.setValueAtTime(0.0001, t);
  env.gain.exponentialRampToValueAtTime(0.9 * gain, t + 0.004);
  env.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
  src.connect(band).connect(env).connect(ac.destination);
  src.start(t);
  src.stop(t + 0.1);

  const thud = ac.createOscillator();
  thud.type = "sine";
  thud.frequency.setValueAtTime(190, t);
  thud.frequency.exponentialRampToValueAtTime(70, t + 0.05);
  const tg = ac.createGain();
  tg.gain.setValueAtTime(0.0001, t);
  tg.gain.exponentialRampToValueAtTime(0.35 * gain, t + 0.003);
  tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
  thud.connect(tg).connect(ac.destination);
  thud.start(t);
  thud.stop(t + 0.08);
}

/** Une carte jouée. */
export function playCard(): void {
  const ac = audio();
  if (!ac) return;
  cardAt(ac, ac.currentTime + 0.01);
}

/** Le croupier distribue : le son de distribution fourni (environ 4,6 s), sinon une rafale de claquements. */
export function playDeal(cards: number): void {
  const ac = audio();
  if (!ac) return;
  if (playBuffer(ac, distributionUrl, ac.currentTime + 0.02)) return;
  const n = Math.max(1, Math.min(cards, 20));
  const t0 = ac.currentTime + 0.02;
  for (let i = 0; i < n; i++) snapAt(ac, t0 + i * 0.12 + Math.random() * 0.02, 0.75 + Math.random() * 0.25);
}

/** Victoire par Korat : la fanfare fournie (environ 3,9 s), sinon gong + fanfare synthétisés ; avec vibreur. */
export function playKorat(): void {
  vibrate([300, 100, 300, 100, 600]);
  const ac = audio();
  if (!ac) return;
  const t0 = ac.currentTime + 0.02;
  if (playBuffer(ac, koratUrl, t0)) return;

  // Gong : partiels inharmoniques à longue décroissance.
  for (const [f, g] of [[110, 0.5], [164, 0.3], [231, 0.22], [347, 0.12]] as const) {
    const o = ac.createOscillator();
    o.type = "sine";
    o.frequency.value = f;
    const e = ac.createGain();
    e.gain.setValueAtTime(0.0001, t0);
    e.gain.exponentialRampToValueAtTime(g, t0 + 0.01);
    e.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.8);
    o.connect(e).connect(ac.destination);
    o.start(t0);
    o.stop(t0 + 1.9);
  }

  // Fanfare : arpège majeur puis accord tenu.
  const notes = [523.25, 659.25, 783.99, 1046.5];
  notes.forEach((f, i) => {
    const t = t0 + 0.15 + i * 0.12;
    const last = i === notes.length - 1;
    const dur = last ? 0.9 : 0.2;
    for (const type of ["square", "sawtooth"] as const) {
      const o = ac.createOscillator();
      o.type = type;
      o.frequency.value = type === "square" ? f : f * 1.003;
      const lp = ac.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 3000;
      const e = ac.createGain();
      e.gain.setValueAtTime(0.0001, t);
      e.gain.exponentialRampToValueAtTime(0.09, t + 0.02);
      e.gain.setValueAtTime(0.09, t + dur * 0.6);
      e.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(lp).connect(e).connect(ac.destination);
      o.start(t);
      o.stop(t + dur + 0.05);
    }
  });
}

/** Plus que 30 secondes pour jouer : double bip et vibreur. */
export function playTimeWarning(): void {
  vibrate([200, 120, 200]);
  const ac = audio();
  if (!ac) return;
  const t0 = ac.currentTime + 0.02;
  for (const dt of [0, 0.22]) {
    const o = ac.createOscillator();
    o.type = "square";
    o.frequency.value = 1000;
    const e = ac.createGain();
    const t = t0 + dt;
    e.gain.setValueAtTime(0.0001, t);
    e.gain.exponentialRampToValueAtTime(0.15, t + 0.005);
    e.gain.setValueAtTime(0.15, t + 0.12);
    e.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
    o.connect(e).connect(ac.destination);
    o.start(t);
    o.stop(t + 0.17);
  }
}

/** Victoire de la manche (chez le gagnant) : le son fourni. */
export function playVictory(): void {
  const ac = audio();
  if (ac) playBuffer(ac, victoireUrl, ac.currentTime + 0.02);
}

/** Défaite de la manche (chez chaque perdant) : le son fourni. */
export function playDefeat(): void {
  const ac = audio();
  if (ac) playBuffer(ac, defaiteUrl, ac.currentTime + 0.02);
}
