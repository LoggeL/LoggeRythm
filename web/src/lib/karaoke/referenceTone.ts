import { audioStrings } from "@/lib/karaoke/audioStrings";
import { AudioSession } from "@/lib/karaoke/micPitch";
import { midiToHz } from "@/lib/karaoke/scoring";

/** A short reference note on demand. No microphone or changes to the music queue. */
export async function playReferenceTone(midi: number, volume: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (!Number.isInteger(midi) || midi < 0 || midi > 127) {
    throw new RangeError(audioStrings.tone.invalidReference(midi));
  }
  if (!Number.isFinite(volume) || volume <= 0 || volume > 1) {
    throw new RangeError(audioStrings.tone.invalidReferenceVolume(volume));
  }
  if (typeof AudioContext === "undefined") {
    throw new Error(audioStrings.tone.referenceUnsupported);
  }

  const session = new AudioSession();
  const cancel = () => session.cancellation.abort(signal.reason);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const context = new AudioContext();
    session.ctx = context;
    if (context.state === "suspended") await session.waitFor(context.resume());
    signal.throwIfAborted();

    const oscillator = session.own(context.createOscillator());
    const gain = session.own(context.createGain());
    oscillator.type = "sine";
    oscillator.frequency.value = midiToHz(midi);
    oscillator.connect(gain);
    gain.connect(context.destination);

    const now = context.currentTime;
    const level = 0.13 * volume ** 2;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(level, now + 0.035);
    gain.gain.setValueAtTime(level, now + 0.78);
    gain.gain.linearRampToValueAtTime(0, now + 0.9);
    try {
      const ended = new Promise<void>((resolve) => { oscillator.onended = () => resolve(); });
      oscillator.start(now);
      oscillator.stop(now + 0.92);
      await session.waitFor(ended);
    } finally {
      oscillator.onended = null;
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    await session.release();
  }
}
