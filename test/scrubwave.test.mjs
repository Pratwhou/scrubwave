import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyRedactions,
  applyVoiceDisguise,
  buildSampleTaggedWav,
  encodeCleanWav,
} from '../docs/src/audioCore.mjs';
import { parseAudioMetadata } from '../docs/src/metadata.mjs';

function makeMp3WithId3v2AndV1() {
  const enc = new TextEncoder();
  const frame = (id, text) => {
    const body = Uint8Array.of(3, ...enc.encode(text));
    const buf = new Uint8Array(10 + body.length);
    buf.set(enc.encode(id), 0);
    new DataView(buf.buffer).setUint32(4, body.length, false);
    buf.set(body, 10);
    return buf;
  };
  const f1 = frame('TPE1', 'Alice Speaker');
  const f2 = frame('TSSE', 'Lavf60.16.100');
  const tagBodyLen = f1.length + f2.length;
  const header = new Uint8Array(10);
  header.set(enc.encode('ID3'), 0);
  header[3] = 3; // ID3v2.3
  header[6] = (tagBodyLen >> 21) & 0x7f;
  header[7] = (tagBodyLen >> 14) & 0x7f;
  header[8] = (tagBodyLen >> 7) & 0x7f;
  header[9] = tagBodyLen & 0x7f;

  const v1 = new Uint8Array(128);
  v1.set(enc.encode('TAG'), 0);
  v1.set(enc.encode('Legacy Note'), 97);

  const out = new Uint8Array(header.length + tagBodyLen + 16 + v1.length);
  out.set(header, 0);
  out.set(f1, 10);
  out.set(f2, 10 + f1.length);
  out.set(v1, out.length - 128);
  return out;
}

function makeWavWithBext() {
  const base = encodeCleanWav([new Float32Array(256)], 8000);
  const bext = new Uint8Array(8 + 348);
  const dv = new DataView(bext.buffer);
  bext.set(new TextEncoder().encode('bext'), 0);
  dv.setUint32(4, 348, true);
  bext.set(new TextEncoder().encode('Field recorder clip'), 8);
  bext.set(new TextEncoder().encode('RecorderUnit-9'), 8 + 256);
  bext.set(new TextEncoder().encode('2026-12-26'), 8 + 320);

  const combined = new Uint8Array(base.length + bext.length);
  combined.set(base, 0);
  combined.set(bext, base.length);
  new DataView(combined.buffer).setUint32(4, combined.length - 8, true);
  return combined;
}

function makeBox(type, payload) {
  const out = new Uint8Array(8 + payload.length);
  new DataView(out.buffer).setUint32(0, out.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

function makeM4aSample() {
  const ftyp = makeBox('ftyp', new TextEncoder().encode('M4A \0\0\0\0'));
  const dataPayload = new Uint8Array(8 + 11);
  dataPayload.set(new TextEncoder().encode('Studio MicX'), 8);
  const dataBox = makeBox('data', dataPayload);
  const artBox = makeBox('\u00A9ART', dataBox);
  const ilst = makeBox('ilst', artBox);
  const metaBody = new Uint8Array(4 + ilst.length);
  metaBody.set(ilst, 4);
  const meta = makeBox('meta', metaBody);
  const udta = makeBox('udta', meta);
  const moov = makeBox('moov', udta);
  const out = new Uint8Array(ftyp.length + moov.length);
  out.set(ftyp, 0);
  out.set(moov, ftyp.length);
  return out;
}

// Metadata-only fixtures: no decodable audio frames or image content.
const flacText = (text) => new TextEncoder().encode(text);

function joinBytes(...parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function flacUint32(value, littleEndian = false) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, littleEndian);
  return bytes;
}

function flacString(text, littleEndian = false) {
  const bytes = flacText(text);
  return joinBytes(flacUint32(bytes.length, littleEndian), bytes);
}

function flacComments(vendor, entries) {
  return joinBytes(flacString(vendor, true), flacUint32(entries.length, true),
    ...entries.map((entry) => flacString(entry, true)));
}

function flacPicture(type, mime, description, data, width = 0, height = 0, depth = 0) {
  return joinBytes(flacUint32(type), flacString(mime), flacString(description),
    flacUint32(width), flacUint32(height), flacUint32(depth), flacUint32(0),
    flacUint32(data.length), data);
}

function flacBlock(type, data, last = false) {
  return joinBytes(Uint8Array.of(type | (last ? 0x80 : 0),
    (data.length >>> 16) & 0xff, (data.length >>> 8) & 0xff, data.length & 0xff), data);
}

function flacFile(...blocks) {
  return joinBytes(flacText('fLaC'), flacBlock(0, new Uint8Array(34)), ...blocks);
}

describe('scrubwave metadata & DSP', () => {
  it('round-trips sample tagged WAV metadata and strips to 0 tags on clean export', () => {
    const tagged = buildSampleTaggedWav(16000);
    const before = parseAudioMetadata(tagged);
    assert.equal(before.format, 'WAV');
    assert.ok(before.tagCount >= 5);
    assert.ok(before.tags.some((t) => t.key === 'IART'));
    assert.ok(before.tags.some((t) => t.key === 'ISFT'));

    const clean = encodeCleanWav([new Float32Array(1600)], 16000);
    const after = parseAudioMetadata(clean);
    assert.equal(after.format, 'WAV');
    assert.equal(after.tagCount, 0);
  });

  it('parses WAV Broadcast Wave bext chunks', () => {
    const meta = parseAudioMetadata(makeWavWithBext());
    assert.equal(meta.format, 'WAV');
    assert.ok(meta.tags.some((t) => t.key === 'originator' && t.value === 'RecorderUnit-9'));
    assert.ok(meta.tags.some((t) => t.key === 'origDate' && t.value === '2026-12-26'));
  });

  it('parses MP3 ID3v2 and ID3v1 tags', () => {
    const meta = parseAudioMetadata(makeMp3WithId3v2AndV1());
    assert.equal(meta.format, 'MP3');
    assert.ok(meta.tags.some((t) => t.key === 'TPE1' && t.value === 'Alice Speaker'));
    assert.ok(meta.tags.some((t) => t.key === 'TSSE' && t.value === 'Lavf60.16.100'));
    assert.ok(meta.tags.some((t) => t.source === 'ID3v1' && t.value === 'Legacy Note'));
  });

  it('parses MP4/M4A ilst metadata atoms', () => {
    const meta = parseAudioMetadata(makeM4aSample());
    assert.equal(meta.format, 'M4A/MP4');
    assert.ok(meta.tags.some((t) => t.key === '©ART' && t.value === 'Studio MicX'));
  });

  it('reads native FLAC Vorbis fields, UTF-8, vendor, mixed case and duplicate keys', () => {
    const meta = parseAudioMetadata(flacFile(flacBlock(4, flacComments('Synthetic encoder', [
      'title=Demo=Example', 'aRtIsT=가상 화자', 'ARTIST=Second', 'COMMENT=Fictional note',
      'CUSTOM=synthetic', 'cUsToM~=tilde', 'no-separator', '=empty-name', 'DATE=',
    ]), true)));
    assert.equal(meta.format, 'FLAC');
    assert.equal(meta.tagCount, 7);
    assert.equal(meta.highRiskCount, 3);
    assert.deepEqual(meta.tags.map(({ source, key, value, severity }) => [source, key, value, severity]), [
      ['FLAC VORBIS_COMMENT', 'VENDOR', 'Synthetic encoder', 'medium'],
      ['FLAC VORBIS_COMMENT', 'TITLE', 'Demo=Example', 'low'],
      ['FLAC VORBIS_COMMENT', 'ARTIST', '가상 화자', 'high'],
      ['FLAC VORBIS_COMMENT', 'ARTIST', 'Second', 'high'],
      ['FLAC VORBIS_COMMENT', 'COMMENT', 'Fictional note', 'high'],
      ['FLAC VORBIS_COMMENT', 'CUSTOM', 'synthetic', 'medium'],
      ['FLAC VORBIS_COMMENT', 'CUSTOM~', 'tilde', 'medium'],
    ]);
  });

  it('reports embedded and linked FLAC pictures as text only', () => {
    const meta = parseAudioMetadata(flacFile(
      flacBlock(6, flacPicture(3, 'image/png', 'Synthetic 😀', Uint8Array.of(1, 2, 3), 16, 32, 24)),
      flacBlock(6, flacPicture(4, '-->', 'Linked', flacText('https://example.invalid/picture')), true),
    ));
    assert.equal(meta.tagCount, 2);
    assert.equal(meta.highRiskCount, 2);
    assert.deepEqual(meta.tags.map(({ source, key, label, severity }) => [source, key, label, severity]), [
      ['FLAC PICTURE', 'PICTURE', 'Picture', 'high'],
      ['FLAC PICTURE', 'PICTURE', 'Picture', 'high'],
    ]);
    assert.equal(meta.tags[0].value, 'Embedded picture; type 3; image/png; 16×32; 24-bit; 0 colors; 3 bytes; Synthetic 😀');
    assert.equal(meta.tags[1].value, 'Linked picture (not opened); type 4; -->; 0×0; 0-bit; 0 colors; 31 bytes; Linked');
    assert.ok(!JSON.stringify(meta).includes('example.invalid'));
  });

  it('honors FLAC subarray offsets, unknown blocks and the last metadata flag', () => {
    const data = flacFile(flacBlock(7, new Uint8Array(66000)),
      flacBlock(1, new Uint8Array(0)),
      flacBlock(4, flacComments('', ['TITLE=Kept']), true),
      flacBlock(4, flacComments('', ['TITLE=Not metadata after last'])));
    const wrapped = joinBytes(Uint8Array.of(9, 9, 9), data, Uint8Array.of(8));
    const meta = parseAudioMetadata(wrapped.subarray(3, 3 + data.length));
    assert.equal(meta.format, 'FLAC');
    assert.equal(meta.byteLength, data.length);
    assert.deepEqual(meta.tags.map((tag) => tag.value), ['Kept']);
  });

  it('keeps valid FLAC comments when later counts or lengths are malformed', () => {
    const broken = joinBytes(flacString('', true), flacUint32(0xffffffff, true),
      flacString('', true), flacString('TITLE=Kept', true), flacUint32(0xffffffff, true));
    const meta = parseAudioMetadata(flacFile(
      flacBlock(4, broken),
      flacBlock(4, flacComments('', ['ARTIST=Next block']), true)));
    assert.deepEqual(meta.tags.map((tag) => tag.value), ['Kept', 'Next block']);
  });

  it('does not read a truncated FLAC block or malformed picture beyond its declared bounds', () => {
    const brokenPicture = flacPicture(3, 'image/png', 'Truncated', Uint8Array.of(1));
    // The declared picture payload is larger than the complete block.
    const sizeOffset = brokenPicture.length - 1 - 4;
    new DataView(brokenPicture.buffer).setUint32(sizeOffset, 999, false);
    const brokenVendor = joinBytes(flacUint32(100, true), Uint8Array.of(1));
    const meta = parseAudioMetadata(flacFile(
      flacBlock(4, flacComments('', ['TITLE=Kept'])),
      flacBlock(6, brokenPicture), flacBlock(4, brokenVendor),
      Uint8Array.of(0x84, 0, 0, 100, 1)));
    assert.equal(meta.format, 'FLAC');
    assert.deepEqual(meta.tags.map((tag) => tag.value), ['Kept']);
  });

  it('handles an empty input and incomplete FLAC metadata header without throwing', () => {
    assert.equal(parseAudioMetadata(new Uint8Array(0)).format, 'UNKNOWN');
    const header = parseAudioMetadata(joinBytes(flacText('fLaC'), Uint8Array.of(0x84, 0)));
    assert.equal(header.format, 'FLAC');
    assert.equal(header.tagCount, 0);
  });

  it('applies bleep, mute, and reverse redactions accurately', () => {
    const sr = 1000;
    const input = Float32Array.from({ length: 1000 }, (_, i) => i / 1000);
    const muted = applyRedactions(input, sr, [{ startSec: 0.2, endSec: 0.4, mode: 'mute' }]);
    assert.equal(muted[300], 0);
    assert.ok(muted[100] > 0.05);

    const bleeped = applyRedactions(input, sr, [{ startSec: 0.2, endSec: 0.4, mode: 'bleep' }]);
    assert.notEqual(bleeped[301], input[301]);

    const rev = applyRedactions(input, sr, [{ startSec: 0.1, endSec: 0.2, mode: 'reverse' }]);
    assert.equal(rev[100], input[199]);
  });

  it('applies local voice disguise without NaN or clipping', () => {
    const sr = 16000;
    const sig = Float32Array.from({ length: sr }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 220 * i) / sr));
    const disguised = applyVoiceDisguise(sig, sr, { semitones: -5 });
    assert.equal(disguised.length, sig.length);
    let maxAbs = 0;
    for (const v of disguised) {
      assert.equal(Number.isFinite(v), true);
      if (Math.abs(v) > maxAbs) maxAbs = Math.abs(v);
    }
    assert.ok(maxAbs > 0.1 && maxAbs <= 1);
  });
});
