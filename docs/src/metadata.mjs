/**
 * Pure-JS binary audio container metadata parser (WAV, MP3, MP4/M4A, FLAC).
 * Zero runtime dependencies; works in both Node.js and browsers.
 */

const asciiDecoder = new TextDecoder('latin1');
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });
const utf16Decoder = new TextDecoder('utf-16le', { fatal: false });

const WAV_INFO_LABELS = {
  INAM: ['Title', 'low'],
  IART: ['Artist / Speaker', 'high'],
  ISFT: ['Recording Software', 'medium'],
  ICRD: ['Creation Date', 'high'],
  ICMT: ['Comment / Notes', 'high'],
  IENG: ['Engineer', 'medium'],
  IPRD: ['Product / Project', 'low'],
  IGNR: ['Genre', 'low'],
  ICOP: ['Copyright', 'low'],
};

const ID3_LABELS = {
  TIT2: ['Title', 'low'],
  TPE1: ['Artist / Speaker', 'high'],
  TPE2: ['Album Artist', 'high'],
  TALB: ['Album / Context', 'low'],
  TSSE: ['Encoder Software', 'medium'],
  TENC: ['Encoded By', 'medium'],
  TDRC: ['Recording Timestamp', 'high'],
  TYER: ['Year', 'medium'],
  COMM: ['Comment / Notes', 'high'],
};

const MP4_ATOM_LABELS = {
  '\u00A9nam': ['Title', 'low'],
  '\u00A9ART': ['Artist / Speaker', 'high'],
  '\u00A9alb': ['Album / Context', 'low'],
  '\u00A9too': ['Encoder Software', 'medium'],
  '\u00A9day': ['Creation Date', 'high'],
  '\u00A9cmt': ['Comment / Notes', 'high'],
};

const FLAC_COMMENT_LABELS = {
  TITLE: ['Title', 'low'],
  ARTIST: ['Artist / Speaker', 'high'],
  ALBUMARTIST: ['Album Artist', 'high'],
  ALBUM: ['Album / Context', 'low'],
  DATE: ['Creation Date', 'high'],
  COMMENT: ['Comment / Notes', 'high'],
  DESCRIPTION: ['Description', 'high'],
  ENCODER: ['Encoder Software', 'medium'],
  PERFORMER: ['Performer', 'high'],
  CONTACT: ['Contact', 'high'],
  LOCATION: ['Recording Location', 'high'],
  GENRE: ['Genre', 'low'],
  COPYRIGHT: ['Copyright', 'low'],
};

function readAscii(bytes, start, len) {
  if (start < 0 || start + len > bytes.length) return '';
  return asciiDecoder.decode(bytes.subarray(start, start + len));
}

function cleanText(raw) {
  return String(raw || '').replace(/\0+$/g, '').replace(/\0/g, ' ').trim();
}

function decodeId3Text(slice) {
  if (!slice.length) return '';
  const enc = slice[0];
  const body = slice.subarray(1);
  if (enc === 1 || enc === 2) {
    if (body.length >= 2 && body[0] === 0xfe && body[1] === 0xff) {
      const be = new Uint8Array(body.length - 2);
      for (let i = 2; i + 1 < body.length; i += 2) {
        be[i - 2] = body[i + 1];
        be[i - 1] = body[i];
      }
      return cleanText(utf16Decoder.decode(be));
    }
    const offset = body.length >= 2 && body[0] === 0xff && body[1] === 0xfe ? 2 : 0;
    return cleanText(utf16Decoder.decode(body.subarray(offset)));
  }
  if (enc === 3) return cleanText(utf8Decoder.decode(body));
  return cleanText(asciiDecoder.decode(body));
}

function readSynchsafe(bytes, offset) {
  return (
    ((bytes[offset] & 0x7f) << 21) |
    ((bytes[offset + 1] & 0x7f) << 14) |
    ((bytes[offset + 2] & 0x7f) << 7) |
    (bytes[offset + 3] & 0x7f)
  );
}

function parseWavMetadata(bytes) {
  const tags = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;

  while (offset + 8 <= bytes.length) {
    const chunkId = readAscii(bytes, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    const dataEnd = Math.min(bytes.length, dataStart + chunkSize);

    if (chunkId === 'LIST' && dataStart + 4 <= dataEnd) {
      const listType = readAscii(bytes, dataStart, 4);
      if (listType === 'INFO') {
        let sub = dataStart + 4;
        while (sub + 8 <= dataEnd) {
          const subId = readAscii(bytes, sub, 4);
          const subSize = view.getUint32(sub + 4, true);
          const valStart = sub + 8;
          const valEnd = Math.min(dataEnd, valStart + subSize);
          const value = cleanText(utf8Decoder.decode(bytes.subarray(valStart, valEnd)));
          if (value) {
            const [label, severity] = WAV_INFO_LABELS[subId] || [subId, 'medium'];
            tags.push({ source: 'WAV LIST/INFO', key: subId, label, value, severity });
          }
          sub = valStart + subSize + (subSize % 2);
        }
      }
    } else if (chunkId === 'bext' && dataStart + 348 <= dataEnd) {
      const fields = [
        ['description', 'BWF Description', 0, 256, 'high'],
        ['originator', 'BWF Originator', 256, 32, 'high'],
        ['originatorRef', 'BWF Ref', 288, 32, 'medium'],
        ['origDate', 'BWF Date', 320, 10, 'high'],
        ['origTime', 'BWF Time', 330, 8, 'high'],
      ];
      for (const [key, label, rel, len, severity] of fields) {
        const value = cleanText(asciiDecoder.decode(bytes.subarray(dataStart + rel, dataStart + rel + len)));
        if (value) tags.push({ source: 'WAV bext', key, label, value, severity });
      }
    }

    offset = dataStart + chunkSize + (chunkSize % 2);
  }

  return tags;
}

function parseMp3Metadata(bytes) {
  const tags = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // ID3v2 header
  if (bytes.length >= 10 && readAscii(bytes, 0, 3) === 'ID3') {
    const major = bytes[3];
    const tagSize = readSynchsafe(bytes, 6);
    const limit = Math.min(bytes.length, 10 + tagSize);
    let pos = 10;

    while (pos + 10 <= limit) {
      const frameId = readAscii(bytes, pos, 4);
      if (!/^[A-Z0-9]{4}$/.test(frameId)) break;
      const frameSize = major === 4 ? readSynchsafe(bytes, pos + 4) : view.getUint32(pos + 4, false);
      if (frameSize <= 0 || pos + 10 + frameSize > limit) break;
      const payload = bytes.subarray(pos + 10, pos + 10 + frameSize);

      if (frameId === 'COMM' && payload.length > 4) {
        const enc = payload[0];
        let body = payload.subarray(4); // skip encoding + 3-byte lang
        const nullIdx = enc === 1 || enc === 2
          ? body.findIndex((b, idx) => idx % 2 === 0 && b === 0 && body[idx + 1] === 0)
          : body.indexOf(0);
        if (nullIdx >= 0) {
          body = body.subarray(nullIdx + (enc === 1 || enc === 2 ? 2 : 1));
        }
        const value = decodeId3Text(Uint8Array.of(enc, ...body));
        if (value) {
          const [label, severity] = ID3_LABELS.COMM;
          tags.push({ source: `ID3v2.${major}`, key: frameId, label, value, severity });
        }
      } else if (frameId.startsWith('T')) {
        const value = decodeId3Text(payload);
        if (value) {
          const [label, severity] = ID3_LABELS[frameId] || [frameId, 'medium'];
          tags.push({ source: `ID3v2.${major}`, key: frameId, label, value, severity });
        }
      }

      pos += 10 + frameSize;
    }
  }

  // ID3v1 tail (last 128 bytes)
  if (bytes.length >= 128) {
    const start = bytes.length - 128;
    if (readAscii(bytes, start, 3) === 'TAG') {
      const fields = [
        ['title', 'Title', 3, 30, 'low'],
        ['artist', 'Artist / Speaker', 33, 30, 'high'],
        ['album', 'Album', 63, 30, 'low'],
        ['year', 'Year', 93, 4, 'medium'],
        ['comment', 'Comment', 97, 28, 'high'],
      ];
      for (const [key, label, rel, len, severity] of fields) {
        const value = cleanText(readAscii(bytes, start + rel, len));
        if (value) tags.push({ source: 'ID3v1', key, label, value, severity });
      }
    }
  }

  return tags;
}

function parseMp4Ilst(bytes, start, end, tags) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = start;
  while (pos + 8 <= end) {
    const size = view.getUint32(pos, false);
    const type = readAscii(bytes, pos + 4, 4);
    if (size < 8 || pos + size > end) break;

    if (['moov', 'udta', 'ilst'].includes(type)) {
      parseMp4Ilst(bytes, pos + 8, pos + size, tags);
    } else if (type === 'meta') {
      // FullBox header: 4 bytes version+flags
      parseMp4Ilst(bytes, pos + 12, pos + size, tags);
    } else if (MP4_ATOM_LABELS[type]) {
      let inner = pos + 8;
      while (inner + 16 <= pos + size) {
        const dSize = view.getUint32(inner, false);
        const dType = readAscii(bytes, inner + 4, 4);
        if (dSize < 16 || inner + dSize > pos + size) break;
        if (dType === 'data') {
          const text = cleanText(utf8Decoder.decode(bytes.subarray(inner + 16, inner + dSize)));
          if (text) {
            const [label, severity] = MP4_ATOM_LABELS[type];
            tags.push({ source: 'MP4/M4A ilst', key: type.replace('\u00A9', '©'), label, value: text, severity });
          }
        }
        inner += dSize;
      }
    }
    pos += size;
  }
}

// RFC 9639 §§8.1, 8.6 and 8.8. Each reader is confined to one metadata block.
function flacReader(bytes, start, end, littleEndian) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = start;
  return {
    get remaining() { return end - pos; },
    uint32() {
      if (end - pos < 4) return null;
      const value = view.getUint32(pos, littleEndian);
      pos += 4;
      return value;
    },
    take(length) {
      if (length === null || length > end - pos) return null;
      const value = bytes.subarray(pos, pos + length);
      pos += length;
      return value;
    },
  };
}

function parseFlacComments(bytes, start, end, tags) {
  const reader = flacReader(bytes, start, end, true);
  const vendorBytes = reader.take(reader.uint32());
  if (!vendorBytes) return;
  const count = reader.uint32();
  if (count === null) return;
  const vendor = cleanText(utf8Decoder.decode(vendorBytes));
  if (vendor) {
    tags.push({ source: 'FLAC VORBIS_COMMENT', key: 'VENDOR',
      label: 'Encoder Software', value: vendor, severity: 'medium' });
  }
  // Each entry needs at least a four-byte length, even an empty entry.
  const limit = Math.min(count, Math.floor(reader.remaining / 4));
  for (let i = 0; i < limit && reader.remaining >= 4; i++) {
    const entry = reader.take(reader.uint32());
    if (!entry) break;
    const text = utf8Decoder.decode(entry);
    const equals = text.indexOf('=');
    if (equals <= 0) continue;
    const name = text.slice(0, equals);
    if (!/^[\x20-\x3c\x3e-\x7e]+$/.test(name)) continue;
    const key = name.toUpperCase();
    const value = cleanText(text.slice(equals + 1));
    if (!value) continue;
    const [label, severity] = FLAC_COMMENT_LABELS[key] || [key, 'medium'];
    tags.push({ source: 'FLAC VORBIS_COMMENT', key, label, value, severity });
  }
}

function parseFlacPicture(bytes, start, end, tags) {
  const reader = flacReader(bytes, start, end, false);
  const type = reader.uint32();
  const mimeBytes = reader.take(reader.uint32());
  if (type === null || !mimeBytes) return;
  const descriptionBytes = reader.take(reader.uint32());
  if (!descriptionBytes) return;
  const width = reader.uint32();
  const height = reader.uint32();
  const depth = reader.uint32();
  const colors = reader.uint32();
  const size = reader.uint32();
  if ([width, height, depth, colors, size].some((n) => n === null) ||
      size !== reader.remaining) return;

  const mime = cleanText(asciiDecoder.decode(mimeBytes));
  const description = cleanText(utf8Decoder.decode(descriptionBytes));
  // Only describe the metadata. Never decode a picture or read/follow its URI.
  const kind = mime === '-->' ? 'Linked picture (not opened)' : 'Embedded picture';
  const value = `${kind}; type ${type}; ${mime || 'unknown media type'}; ${width}×${height}; ${depth}-bit; ${colors} colors; ${size} bytes` +
    (description ? `; ${description}` : '');
  tags.push({ source: 'FLAC PICTURE', key: 'PICTURE', label: 'Picture',
    value, severity: 'high' });
}

function parseFlacMetadata(bytes) {
  const tags = [];
  let pos = 4;
  while (pos + 4 <= bytes.length) {
    const last = (bytes[pos] & 0x80) !== 0;
    const type = bytes[pos] & 0x7f;
    const size = (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3];
    const start = pos + 4;
    const end = start + size;
    if (end > bytes.length) break;
    if (type === 4) parseFlacComments(bytes, start, end, tags);
    else if (type === 6) parseFlacPicture(bytes, start, end, tags);
    if (last) break;
    pos = end;
  }
  return tags;
}

export function detectContainer(bytes) {
  if (bytes.length >= 4 && readAscii(bytes, 0, 4) === 'fLaC') {
    return 'FLAC';
  }
  if (bytes.length >= 12 && readAscii(bytes, 0, 4) === 'RIFF' && readAscii(bytes, 8, 4) === 'WAVE') {
    return 'WAV';
  }
  if (bytes.length >= 10 && readAscii(bytes, 0, 3) === 'ID3') {
    return 'MP3';
  }
  if (bytes.length >= 12 && readAscii(bytes, 4, 4) === 'ftyp') {
    return 'M4A/MP4';
  }
  if (bytes.length >= 128 && readAscii(bytes, bytes.length - 128, 3) === 'TAG') {
    return 'MP3';
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
    return 'MP3';
  }
  return 'UNKNOWN';
}

export function parseAudioMetadata(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const format = detectContainer(bytes);
  let tags = [];

  if (format === 'WAV') tags = parseWavMetadata(bytes);
  else if (format === 'MP3') tags = parseMp3Metadata(bytes);
  else if (format === 'M4A/MP4') parseMp4Ilst(bytes, 0, bytes.length, tags);
  else if (format === 'FLAC') tags = parseFlacMetadata(bytes);

  const highCount = tags.filter((t) => t.severity === 'high').length;
  return {
    format,
    byteLength: bytes.length,
    tagCount: tags.length,
    highRiskCount: highCount,
    tags,
  };
}
