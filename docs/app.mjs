import {
  applyRedactions,
  applyVoiceDisguise,
  buildSampleTaggedWav,
  encodeCleanWav,
} from './src/audioCore.mjs';
import { parseAudioMetadata } from './src/metadata.mjs';

const canvas = document.getElementById('wave-canvas');
const ctx = canvas.getContext('2d');
const clipStatus = document.getElementById('clip-status');
const metaSummary = document.getElementById('meta-summary');
const metaBody = document.getElementById('meta-body');
const spansList = document.getElementById('spans-list');
const undoSpanBtn = document.getElementById('undo-span');
const waveCursor = document.getElementById('wave-cursor');
const playOrigBtn = document.getElementById('play-orig');
const playCleanBtn = document.getElementById('play-clean');
const stopBtn = document.getElementById('stop-audio');
const downloadBtn = document.getElementById('download-wav');
const disguiseOn = document.getElementById('disguise-on');
const semitonesEl = document.getElementById('semitones');
const semiVal = document.getElementById('semi-val');

let audioCtx = null;
let activeSource = null;
let currentSamples = null;
let currentRate = 22050;
let currentName = 'sample.wav';
let spans = [];
let dragStartSec = null;
let dragCurrSec = null;
let cursorSec = 0;

function setTheme(next) {
  if (next === 'light' || next === 'dark') {
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('scrubwave-theme', next); } catch {}
  } else {
    delete document.documentElement.dataset.theme;
    try { localStorage.removeItem('scrubwave-theme'); } catch {}
  }
  drawWave();
}

try {
  const saved = localStorage.getItem('scrubwave-theme');
  if (saved === 'light' || saved === 'dark') setTheme(saved);
} catch {}

document.getElementById('theme-toggle').addEventListener('click', () => {
  const cur = document.documentElement.dataset.theme;
  const sysDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  setTheme(cur === 'dark' || (!cur && sysDark) ? 'light' : 'dark');
});

function getAudioCtx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  return audioCtx;
}

function stopPlayback() {
  if (activeSource) {
    try { activeSource.stop(); } catch {}
    activeSource = null;
  }
}

function buildProcessedSamples() {
  if (!currentSamples) return null;
  let processed = applyRedactions(currentSamples, currentRate, spans);
  if (disguiseOn.checked) {
    processed = applyVoiceDisguise(processed, currentRate, { semitones: Number(semitonesEl.value) });
  }
  return processed;
}

function drawWave() {
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const isDark =
    document.documentElement.dataset.theme === 'dark' ||
    (!document.documentElement.dataset.theme && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const barColor = isDark ? '#efebe2' : '#161614';
  const accentFill = isDark ? 'rgba(235, 91, 52, 0.28)' : 'rgba(200, 67, 32, 0.22)';
  const accentLine = isDark ? '#eb5b34' : '#c84320';

  if (!currentSamples) {
    ctx.fillStyle = isDark ? '#a9a296' : '#525049';
    ctx.font = '14px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('Load a clip above to render waveform and drag redaction spans', w / 2, h / 2 + 5);
    return;
  }

  const duration = currentSamples.length / currentRate;

  // Highlight saved redaction spans
  for (const s of spans) {
    const x0 = (s.startSec / duration) * w;
    const x1 = (s.endSec / duration) * w;
    ctx.fillStyle = accentFill;
    ctx.fillRect(x0, 0, Math.max(2, x1 - x0), h);
    ctx.strokeStyle = accentLine;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x0, 0, Math.max(2, x1 - x0), h);
  }

  // Highlight active drag span
  if (dragStartSec !== null && dragCurrSec !== null) {
    const a = Math.min(dragStartSec, dragCurrSec);
    const b = Math.max(dragStartSec, dragCurrSec);
    ctx.fillStyle = 'rgba(200, 67, 32, 0.16)';
    ctx.fillRect((a / duration) * w, 0, Math.max(2, ((b - a) / duration) * w), h);
  }

  // Draw waveform peaks
  const step = Math.max(1, Math.floor(currentSamples.length / w));
  const mid = h / 2;
  ctx.fillStyle = barColor;
  for (let x = 0; x < w; x++) {
    let min = 1;
    let max = -1;
    const base = x * step;
    for (let j = 0; j < step && base + j < currentSamples.length; j++) {
      const v = currentSamples[base + j];
      if (v < min) min = v;
      if (v > max) max = v;
    }
    const y0 = mid + min * (h * 0.44);
    const y1 = mid + max * (h * 0.44);
    ctx.fillRect(x, y0, 1, Math.max(1, y1 - y0));
  }

  const cursorX = Math.min(w - 2, (cursorSec / duration) * w);
  ctx.fillStyle = accentLine;
  ctx.fillRect(cursorX, 0, 2, h);
}

function renderSpans() {
  undoSpanBtn.disabled = spans.length === 0;
  spansList.replaceChildren(
    ...spans.map((s, idx) => {
      const li = document.createElement('li');
      li.className = 'span-chip';
      const label = document.createElement('span');
      label.textContent = `${s.mode.toUpperCase()} ${s.startSec.toFixed(2)}s–${s.endSec.toFixed(2)}s`;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.textContent = '×';
      rm.setAttribute('aria-label', `Remove ${s.mode} span ${s.startSec.toFixed(2)} to ${s.endSec.toFixed(2)} seconds`);
      rm.addEventListener('click', () => {
        spans.splice(idx, 1);
        renderSpans();
        drawWave();
      });
      li.append(label, rm);
      return li;
    })
  );
}

function undoLastSpan() {
  if (!spans.length) return;
  spans.pop();
  renderSpans();
  drawWave();
}

undoSpanBtn.addEventListener('click', undoLastSpan);

function renderMetadata(meta) {
  metaSummary.textContent = `${meta.format} · ${meta.tagCount} TAG${meta.tagCount === 1 ? '' : 'S'}`;
  if (meta.tags.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 4;
    td.className = 'empty-cell';
    td.textContent = `No embedded metadata tags detected (${meta.format}).`;
    tr.appendChild(td);
    metaBody.replaceChildren(tr);
    return;
  }

  metaBody.replaceChildren(
    ...meta.tags.map((t) => {
      const tr = document.createElement('tr');
      const c1 = document.createElement('td');
      c1.textContent = t.source;
      const c2 = document.createElement('td');
      c2.textContent = `${t.label} (${t.key})`;
      const c3 = document.createElement('td');
      const badge = document.createElement('span');
      badge.className = `risk-pill risk-${t.severity}`;
      badge.textContent = t.severity;
      c3.appendChild(badge);
      const c4 = document.createElement('td');
      c4.textContent = t.value;
      tr.append(c1, c2, c3, c4);
      return tr;
    })
  );
}

async function loadArrayBuffer(bytes, fileName, defaultSpans = []) {
  stopPlayback();
  const meta = parseAudioMetadata(bytes);
  renderMetadata(meta);

  const ac = getAudioCtx();
  const copy = bytes.slice().buffer;
  const decoded = await ac.decodeAudioData(copy);
  currentRate = decoded.sampleRate;
  currentSamples = Float32Array.from(decoded.getChannelData(0));
  currentName = fileName;
  spans = defaultSpans;
  cursorSec = 0;
  waveCursor.textContent = 'Cursor: 0.00 s';
  canvas.tabIndex = 0;

  playOrigBtn.disabled = false;
  playCleanBtn.disabled = false;
  stopBtn.disabled = false;
  downloadBtn.disabled = false;

  clipStatus.textContent = `Loaded "${fileName}" (${(bytes.length / 1024).toFixed(1)} KB, ${decoded.duration.toFixed(2)}s, ${meta.tagCount} hidden tag(s) detected).`;
  renderSpans();
  drawWave();
}

document.getElementById('load-sample').addEventListener('click', async () => {
  const wav = buildSampleTaggedWav(22050);
  await loadArrayBuffer(wav, 'voice-memo-sample.wav', [{ startSec: 1.05, endSec: 1.55, mode: 'bleep' }]);
});

document.getElementById('audio-file').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    await loadArrayBuffer(buf, file.name, []);
  } catch (err) {
    clipStatus.textContent = `Could not decode audio: ${err.message}`;
  }
});

function playBuffer(samples) {
  stopPlayback();
  const ac = getAudioCtx();
  const buffer = ac.createBuffer(1, samples.length, currentRate);
  buffer.copyToChannel(samples, 0);
  const src = ac.createBufferSource();
  src.buffer = buffer;
  src.connect(ac.destination);
  activeSource = src;
  src.addEventListener('ended', () => {
    if (activeSource === src) activeSource = null;
  });
  const lastSampleSec = (samples.length - 1) / currentRate;
  src.start(0, Math.min(cursorSec, lastSampleSec));
}

playOrigBtn.addEventListener('click', () => { if (currentSamples) playBuffer(currentSamples); });
function playScrubbed() {
  const out = buildProcessedSamples();
  if (out) playBuffer(out);
}
playCleanBtn.addEventListener('click', playScrubbed);
stopBtn.addEventListener('click', stopPlayback);

canvas.addEventListener('keydown', (event) => {
  if (!currentSamples || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  const duration = currentSamples.length / currentRate;
  const delta = event.key === 'ArrowLeft' ? -0.1 : 0.1;
  cursorSec = Math.max(0, Math.min(duration, cursorSec + delta));
  waveCursor.textContent = `Cursor: ${cursorSec.toFixed(2)} s`;
  drawWave();
});

document.addEventListener('keydown', (event) => {
  if (!currentSamples || event.defaultPrevented || event.isComposing || event.altKey) return;
  const target = event.target;
  if (!(target instanceof Element) || target.closest('input, select, textarea, [contenteditable]')) return;
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
    if (spans.length === 0) return;
    event.preventDefault();
    if (!event.repeat) undoLastSpan();
  } else if (event.key === ' ' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
    if (target.closest('button, a')) return;
    event.preventDefault();
    if (event.repeat) return;
    if (activeSource) stopPlayback();
    else playScrubbed();
  }
});

downloadBtn.addEventListener('click', () => {
  const out = buildProcessedSamples();
  if (!out) return;
  const cleanBytes = encodeCleanWav([out], currentRate);
  const verified = parseAudioMetadata(cleanBytes);
  const blob = new Blob([cleanBytes], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = currentName.replace(/\.[^.]+$/, '') + '-scrubbed.wav';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  clipStatus.textContent = `Exported clean WAV (${(cleanBytes.length / 1024).toFixed(1)} KB, verified ${verified.tagCount} metadata tags remaining).`;
});

semitonesEl.addEventListener('input', () => { semiVal.textContent = semitonesEl.value; });

document.getElementById('span-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!currentSamples) return;
  const duration = currentSamples.length / currentRate;
  const s = Math.max(0, Math.min(duration, Number(document.getElementById('span-start').value)));
  const en = Math.max(s + 0.05, Math.min(duration, Number(document.getElementById('span-end').value)));
  const mode = document.getElementById('span-mode').value;
  spans.push({ startSec: s, endSec: en, mode });
  renderSpans();
  drawWave();
});

function secFromPointer(e) {
  const rect = canvas.getBoundingClientRect();
  const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  return pct * (currentSamples.length / currentRate);
}

canvas.addEventListener('pointerdown', (e) => {
  if (!currentSamples) return;
  canvas.setPointerCapture(e.pointerId);
  dragStartSec = secFromPointer(e);
  dragCurrSec = dragStartSec;
});
canvas.addEventListener('pointermove', (e) => {
  if (dragStartSec === null || !currentSamples) return;
  dragCurrSec = secFromPointer(e);
  drawWave();
});
canvas.addEventListener('pointerup', () => {
  if (dragStartSec === null || dragCurrSec === null) return;
  const a = Math.min(dragStartSec, dragCurrSec);
  const b = Math.max(dragStartSec, dragCurrSec);
  if (b - a >= 0.05) {
    spans.push({ startSec: a, endSec: b, mode: document.getElementById('span-mode').value });
    renderSpans();
  }
  dragStartSec = null;
  dragCurrSec = null;
  drawWave();
});

drawWave();
