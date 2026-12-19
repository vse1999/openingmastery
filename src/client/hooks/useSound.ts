import { useCallback } from 'react';
import { useSettings } from './useSettings';

export type SoundKind = 'move' | 'capture' | 'check' | 'wrong' | 'complete';

let sharedAudioCtx: AudioContext | null = null;

function playTone(ctx: AudioContext, kind: SoundKind) {
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.onended = () => {
    osc.disconnect();
    gain.disconnect();
  };

  if (kind === 'move') {
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(110, now + 0.06);
    gain.gain.setValueAtTime(0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    osc.start(now);
    osc.stop(now + 0.07);
  } else if (kind === 'capture') {
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(300, now);
    osc.frequency.exponentialRampToValueAtTime(90, now + 0.09);
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.start(now);
    osc.stop(now + 0.09);
  } else if (kind === 'check') {
    osc.type = 'sine';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(420, now + 0.14);
    gain.gain.setValueAtTime(0.15, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    osc.start(now);
    osc.stop(now + 0.14);
  } else if (kind === 'wrong') {
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(150, now);
    osc.frequency.setValueAtTime(120, now + 0.08);
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.start(now);
    osc.stop(now + 0.18);
  } else if (kind === 'complete') {
    osc.type = 'sine';
    osc.frequency.setValueAtTime(440, now);
    osc.frequency.setValueAtTime(554.37, now + 0.08);
    osc.frequency.setValueAtTime(659.25, now + 0.16);
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    osc.start(now);
    osc.stop(now + 0.3);
  }
}

function triggerHaptic(kind: SoundKind) {
  try {
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
    if (kind === 'capture' || kind === 'check') {
      navigator.vibrate(10);
    } else if (kind === 'wrong') {
      navigator.vibrate([20, 30, 20]);
    } else if (kind === 'complete') {
      navigator.vibrate([15, 40, 25]);
    }
  } catch {
    // Ignore vibration errors
  }
}

export function useSound() {
  const { settings } = useSettings();

  const play = useCallback(
    (kind: SoundKind) => {
      if (settings.hapticsEnabled) {
        triggerHaptic(kind);
      }
      if (!settings.soundEnabled) return;
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        if (!sharedAudioCtx) {
          sharedAudioCtx = new AudioCtx();
        }
        const ctx = sharedAudioCtx;
        if (ctx.state === 'suspended') {
          void ctx
            .resume()
            .then(() => {
              if (ctx.state === 'running') playTone(ctx, kind);
            })
            .catch(() => {});
          return;
        }
        playTone(ctx, kind);
      } catch {
        // Ignore audio errors when autoplay is blocked
      }
    },
    [settings.soundEnabled, settings.hapticsEnabled],
  );

  return { play };
}
