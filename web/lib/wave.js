// Peaks of a WAV (16 bit PCM, mono) for the wave of a voice sample: n values from 0 to 1, the loudest sample of each slice.
export function peaks(buffer, n) {
  const view = new DataView(buffer);
  let at = 12; // after "RIFF....WAVE"; walk the chunks to "data"
  while (at + 8 <= view.byteLength && view.getUint32(at) !== 0x64617461) at += 8 + view.getUint32(at + 4, true);
  const start = at + 8 <= view.byteLength ? at + 8 : view.byteLength;
  const count = Math.floor((view.byteLength - start) / 2);
  const out = new Array(n).fill(0);
  for (let i = 0; i < count; i++) {
    const b = Math.floor((i * n) / count);
    out[b] = Math.max(out[b], Math.abs(view.getInt16(start + i * 2, true)) / 32768);
  }
  return out;
}
