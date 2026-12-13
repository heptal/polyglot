// Normalize browser recordings for models that need WAV or linear16 input.
export async function normalizeAudio(url) {
  const audio = await (await fetch(url)).arrayBuffer();
  const context = new OfflineAudioContext(1, 1, 16000);
  const source = await context.decodeAudioData(audio);
  const renderer = new OfflineAudioContext(1, source.length, 16000);
  const node = renderer.createBufferSource();
  node.buffer = source;
  node.connect(renderer.destination);
  node.start();
  const samples = (await renderer.startRendering()).getChannelData(0);
  const data = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const tag = (offset, s) =>
    [...s].forEach((c, i) => data.setUint8(offset + i, c.charCodeAt(0)));
  tag(0, "RIFF");
  data.setUint32(4, data.byteLength - 8, true);
  tag(8, "WAVEfmt ");
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, 16000, true);
  data.setUint32(28, 32000, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  tag(36, "data");
  data.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) =>
    data.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 32767, true),
  );
  return new Blob([data], { type: "audio/wav" });
}
