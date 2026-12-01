/**
 * Effets sonores et vibreur de la table.
 *
 * Le bruit de carte (distribution et carte jouée) est le fichier fourni par LeCerf (assets/carte.mp3) ;
 * les autres sons sont synthétisés avec la Web Audio API. Tant que le fichier n'est pas chargé, un claquement synthétisé le remplace.
 * Les navigateurs bloquent le son tant que l'utilisateur n'a pas touché la page : le contexte audio
 * est créé et débloqué au premier toucher, clic ou touche du clavier.
 * Le vibreur passe par navigator.vibrate (Android notamment ; non pris en charge par Safari sur iPhone).
 */

import carteUrl from "./assets/carte.mp3";

const MUTE_KEY = "fapfap-muted";

let ctx: AudioContext | null = null;
let noise: AudioBuffer | null = null;
let carte: AudioBuffer | null = null;
let carteLoading = false;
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
}

function unlock() {
  try {
    if (!ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      ctx = new AC();
    }
    if (ctx.state === "suspended") void ctx.resume();
    loadCarte(ctx);
  } catch {
    ctx = null;
  }
}

if (typeof window !== "undefined") {
  for (const ev of ["pointerdown", "touchend", "keydown"]) window.addEventListener(ev, unlock, { capture: true, passive: true });
}

function loadCarte(ac: AudioContext) {
  if (carte || carteLoading) return;
  carteLoading = true;
  fetch(carteUrl)
    .then((r) => r.arrayBuffer())
    .then((data) => new Promise<AudioBuffer>((resolve, reject) => ac.decodeAudioData(data, resolve, reject)))
    .then((buf) => {
      carte = buf;
    })
    .catch(() => {
      carteLoading = false; // nouvel essai au prochain toucher
    });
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
  if (!carte) return snapAt(ac, t, gain);
  const src = ac.createBufferSource();
  src.buffer = carte;
  const g = ac.createGain();
  g.gain.value = gain;
  src.connect(g).connect(ac.destination);
  src.start(t);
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

/** Le croupier distribue : une rafale de cartes. */
export function playDeal(cards: number): void {
  const ac = audio();
  if (!ac) return;
  const n = Math.max(1, Math.min(cards, 20));
  const t0 = ac.currentTime + 0.02;
  // Une carte distribuée toutes les 0,12 s (le fichier dure environ 0,34 s : les sons se chevauchent comme une vraie donne).
  for (let i = 0; i < n; i++) cardAt(ac, t0 + i * 0.12 + Math.random() * 0.02, 0.75 + Math.random() * 0.25);
}

/** Victoire par Korat : coup de gong suivi d'une fanfare montante, avec vibreur. */
export function playKorat(): void {
  vibrate([300, 100, 300, 100, 600]);
  const ac = audio();
  if (!ac) return;
  const t0 = ac.currentTime + 0.02;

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
