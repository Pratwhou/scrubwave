/**
 * Pure-JS PCM redaction, voice disguise, clean WAV encoder, and synthetic sample generator.
 * Zero runtime dependencies; works identically in Node.js and browsers.
 */

export function applyRedactions(samples, sampleRate, spans = []) {
  const out = Float32Array.from(samples);
  const fadeLen = Math.max(1, Math.min(256, Math.floor(sampleRate * 0.005)));

  for (const span of spans) {
    const startSec = Math.max(0, Number(span.startSec) || 0);
    const endSec = Math.max(startSec, Number(span.endSec) || 0);
    const mode = span.mode === 'mute' || span.mode === 'reverse' ? span.mode : 'bleep';

    const i0 = Math.max(0, Math.min(out.length, Math.floor(startSec * sampleRate)));
    const i1 = Math.max(i0, Math.min(out.length, Math.floor(endSec * sampleRate)));
    const len = i1 - i0;
    if (len <= 0) continue;

    if (mode === 'reverse') {
      const slice = out.slice(i0, i1);
      for (let k = 0; k < len; k++) {
        out[i0 + k] = slice[len - 1 - k];
      }
      continue;
    }

    for (let k = 0; k < len; k++) {
      let env = 1;
      if (k < fadeLen) env = k / fadeLen;
      else if (k > len - fadeLen) env = (len - k) / fadeLen;
      env = Math.max(0, Math.min(1, env));

      if (mode === 'mute') {
        out[i0 + k] = out[i0 + k] * (1 - env);
      } else {
        const tone = 0.42 * Math.sin((2 * Math.PI * 1000 * k) / sampleRate);
        out[i0 + k] = tone * env;
      }
    }
  }

  return out;
}

export function applyVoiceDisguise(samples, sampleRate, { semitones = -4, warmth = 0.35 } = {}) {
  const st = Math.max(-12, Math.min(12, Number(semitones) || 0));
  if (Math.abs(st) < 0.05) return Float32Array.from(samples);

  const ratio = Math.pow(2, st / 12);
  const outLen = Math.max(1, samples.length);
  const shifted = new Float32Array(outLen);

  // Linear-interpolated granular-style pitch shift keeping original clip duration
  const grain = Math.max(256, Math.floor(sampleRate * 0.04));
  for (let i = 0; i < outLen; i++) {
    const grainStart = Math.floor(i / grain) * grain;
    const localPos = i - grainStart;
    const srcIdx = grainStart + (localPos * ratio) % grain;
    const base = Math.floor(srcIdx);
    const frac = srcIdx - base;
    const s0 = samples[Math.min(outLen - 1, base)];
    const s1 = samples[Math.min(outLen - 1, base + 1)];
    const raw = s0 + (s1 - s0) * frac;

    // Gentle window at grain boundaries to prevent clicks
    const edge = Math.min(localPos, grain - 1 - localPos);
    const fade = edge < 32 ? edge / 32 : 1;
    shifted[i] = raw * fade;
  }

  // One-pole low-pass tilt filter to soften formant identity
  const alpha = Math.max(0.08, Math.min(0.95, 1 - Math.max(0, Math.min(0.85, warmth))));
  let prev = 0;
  for (let i = 0; i < outLen; i++) {
    prev = prev + alpha * (shifted[i] - prev);
    // Tiny deterministic hash dither floor to obscure silence fingerprints
    const noise = (((i * 1103515245 + 12345) >>> 16) % 1000 / 1000 - 0.5) * 0.002;
    shifted[i] = Math.max(-1, Math.min(1, prev + noise));
  }

  return shifted;
}

/**
 * Encode PCM float32 channel arrays into a minimal 44-byte header 16-bit WAV
 * with zero LIST/INFO, bext, or ID3 metadata chunks.
 */
export function encodeCleanWav(channels, sampleRate = 22050) {
  const numChannels = Math.max(1, channels.length);
  const frameCount = channels[0].length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = frameCount * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < frameCount; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const clamped = Math.max(-1, Math.min(1, channels[ch][i]));
      view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
      offset += 2;
    }
  }

  return new Uint8Array(buffer);
}

/**
 * Build a 2.8s synthetic voice-cadence WAV with embedded LIST/INFO tags
 * so users can test X-Ray + bleeping + clean export in 1 click.
 */
export function buildSampleTaggedWav(sampleRate = 22050) {
  const durationSec = 2.8;
  const len = Math.floor(sampleRate * durationSec);
  const pcm = new Float32Array(len);

  const syllables = [
    [0.12, 0.45, 195],
    [0.55, 0.92, 230],
    [1.05, 1.55, 175], // Ideal span to bleep ("secret detail")
    [1.70, 2.15, 215],
    [2.25, 2.65, 165],
  ];

  for (const [s0, s1, freq] of syllables) {
    const i0 = Math.floor(s0 * sampleRate);
    const i1 = Math.min(len, Math.floor(s1 * sampleRate));
    for (let i = i0; i < i1; i++) {
      const t = (i - i0) / sampleRate;
      const dur = (i1 - i0) / sampleRate;
      const env = Math.sin(Math.PI * Math.min(1, t / dur));
      const base =
        0.48 * Math.sin(2 * Math.PI * freq * t) +
        0.24 * Math.sin(2 * Math.PI * freq * 2 * t) +
        0.12 * Math.sin(2 * Math.PI * freq * 3 * t);
      pcm[i] = base * env * 0.65;
    }
  }

  const baseWav = encodeCleanWav([pcm], sampleRate);
  const enc = new TextEncoder();
  const entries = [
    ['INAM', 'Voice memo 042 — draft feedback'],
    ['IART', 'Pratik (@sample-mic)'],
    ['ISFT', 'PocketRecorder v4.2 (Pixel)'],
    ['ICRD', '2026-12-26'],
    ['ICMT', 'Contains internal phone number at 1.05s-1.55s'],
  ];

  const subChunks = entries.map(([id, val]) => {
    const raw = enc.encode(`${val}\0`);
    const pad = raw.length % 2;
    const chunk = new Uint8Array(8 + raw.length + pad);
    const v = new DataView(chunk.buffer);
    for (let i = 0; i < 4; i++) chunk[i] = id.charCodeAt(i);
    v.setUint32(4, raw.length, true);
    chunk.set(raw, 8);
    return chunk;
  });

  const infoLen = 4 + subChunks.reduce((a, b) => a + b.length, 0);
  const listChunk = new Uint8Array(8 + infoLen);
  const lv = new DataView(listChunk.buffer);
  listChunk.set(enc.encode('LIST'), 0);
  lv.setUint32(4, infoLen, true);
  listChunk.set(enc.encode('INFO'), 8);
  let pos = 12;
  for (const sc of subChunks) {
    listChunk.set(sc, pos);
    pos += sc.length;
  }

  const combined = new Uint8Array(baseWav.length + listChunk.length);
  combined.set(baseWav, 0);
  combined.set(listChunk, baseWav.length);
  new DataView(combined.buffer).setUint32(4, combined.length - 8, true);
  return combined;
}
