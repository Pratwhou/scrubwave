# scrubwave

**100% offline browser audio privacy workbench** — inspect hidden metadata tags inside voice memos and recordings, redact sensitive moments directly on the waveform, disguise speaker pitch locally, and export a clean 0-metadata PCM WAV.

- **Live Offline Web App:** https://pratwhou.github.io/scrubwave/ *(strict CSP `connect-src 'none'` — zero uploads)*
- **Zero runtime dependencies:** pure-JS binary parsers + Web Audio API.
- **License:** GNU AGPLv3

## Features

- **Binary Metadata X-Ray:**
  - `WAV`: `LIST/INFO` (`INAM`, `IART`, `ISFT`, `ICRD`, `ICMT`, `IENG`, `IPRD`, `IGNR`, `ICOP`) and Broadcast Wave `bext` chunks.
  - `MP3`: `ID3v2.3` / `ID3v2.4` text & `COMM` frames plus 128-byte `ID3v1` tail.
  - `M4A/MP4`: `moov`/`udta`/`meta`/`ilst` atoms (`©nam`, `©ART`, `©alb`, `©too`, `©day`, `©cmt`).
- **Waveform Redactor:** drag on the canvas (or use the keyboard-accessible start/end form) to apply **1 kHz bleep**, **mute**, or **reverse** with smooth fade ramps.
  Focus the waveform and use the arrow keys to move the playback cursor, then press Space to play or stop the scrubbed clip. Use **Undo last span**, Ctrl+Z, or ⌘Z to remove the most recent span.
- **Voice Disguise:** local pitch shift + spectral tilt filter + subtle dither floor.
- **Clean Export:** writes a minimal 44-byte RIFF/WAVE 16-bit PCM header and verifies `0` metadata tags remain.
- **1-Click Sample Clip:** test every feature immediately without uploading a file.

## Testing

```bash
npm test
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and open `good first issue` tickets.

## License

GNU AGPLv3 © 2026 Pratwhou — see [LICENSE](LICENSE).
