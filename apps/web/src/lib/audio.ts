export interface VoicePrefs {
  voiceURI: string;
  rate: number;
}

const PREFS_KEY = "cm_voice_prefs";

export function loadVoicePrefs(): VoicePrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<VoicePrefs>;
      return {
        voiceURI: parsed.voiceURI ?? "",
        rate: typeof parsed.rate === "number" ? parsed.rate : 1.0,
      };
    }
  } catch {
    // ignore storage errors
  }
  return { voiceURI: "", rate: 1.0 };
}

export function saveVoicePrefs(prefs: VoicePrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

let audioCtx: AudioContext | null = null;
let wakeLockSentinel: WakeLockSentinel | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  return audioCtx;
}

export async function unlockAudioAndWakeLock(): Promise<boolean> {
  try {
    const ctx = getAudioContext();
    if (ctx && ctx.state === "suspended") {
      await ctx.resume();
    }
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    if ("wakeLock" in navigator) {
      try {
        wakeLockSentinel = await navigator.wakeLock.request("screen");
      } catch {
        // WakeLock optional on unsupported browsers
      }
    }
    playToneSequence([
      { freq: 587.33, dur: 0.09, delay: 0 },
      { freq: 880, dur: 0.14, delay: 0.1 },
    ]);
    return true;
  } catch {
    return false;
  }
}

export function releaseWakeLock(): void {
  void wakeLockSentinel?.release();
  wakeLockSentinel = null;
}

function playToneSequence(
  notes: Array<{ freq: number; dur: number; delay: number }>,
): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === "suspended") {
    void ctx.resume();
  }
  const start = ctx.currentTime;
  for (const n of notes) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(n.freq, start + n.delay);
    gain.gain.setValueAtTime(0.001, start + n.delay);
    gain.gain.exponentialRampToValueAtTime(0.28, start + n.delay + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, start + n.delay + n.dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start + n.delay);
    osc.stop(start + n.delay + n.dur + 0.02);
  }
}

export function playKitchenChime(): void {
  playToneSequence([
    { freq: 1046.5, dur: 0.16, delay: 0 },
    { freq: 1318.5, dur: 0.25, delay: 0.17 },
  ]);
}

export function playScannerDing(): void {
  playToneSequence([
    { freq: 1567.98, dur: 0.12, delay: 0 },
    { freq: 2093.0, dur: 0.22, delay: 0.12 },
  ]);
}

export function playCustomerReadyBell(): void {
  playToneSequence([
    { freq: 783.99, dur: 0.14, delay: 0 },
    { freq: 987.77, dur: 0.14, delay: 0.16 },
    { freq: 1174.66, dur: 0.3, delay: 0.32 },
  ]);
  if ("vibrate" in navigator) {
    navigator.vibrate([200, 100, 200, 100, 300]);
  }
}

export class SpeechQueue {
  private queue: string[] = [];
  private speaking = false;

  enqueue(text: string, prefs: VoicePrefs): void {
    this.queue.push(text);
    this.pump(prefs);
  }

  private pump(prefs: VoicePrefs): void {
    if (this.speaking || this.queue.length === 0) return;
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      this.queue = [];
      return;
    }

    const nextText = this.queue.shift()!;
    this.speaking = true;

    const utter = new SpeechSynthesisUtterance(nextText);
    utter.rate = Math.min(1.5, Math.max(0.7, prefs.rate));
    const voices = window.speechSynthesis.getVoices();
    if (prefs.voiceURI) {
      const match = voices.find((v) => v.voiceURI === prefs.voiceURI);
      if (match) utter.voice = match;
    }

    const done = () => {
      this.speaking = false;
      this.pump(prefs);
    };
    utter.onend = done;
    utter.onerror = done;

    window.speechSynthesis.speak(utter);
  }

  clear(): void {
    this.queue = [];
    this.speaking = false;
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }
}

export function testVoiceAnnouncement(prefs: VoicePrefs): void {
  if (!("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(
    "Allergy alert: dairy! New order 14, Table 2. Two Margherita Pizza.",
  );
  utter.rate = prefs.rate;
  const match = window.speechSynthesis
    .getVoices()
    .find((v) => v.voiceURI === prefs.voiceURI);
  if (match) utter.voice = match;
  window.speechSynthesis.speak(utter);
}
