// Retain a short history *behind* the delayed broadcast cursor. A new listener
// gets the same sort of decoder/buffer priming burst that Icecast provides,
// without ever exposing audio ahead of the configured delay.
export const STABLE_STARTUP_BYTES = 128 * 1024;
export const STABLE_CLIENT_MAX_PENDING_BYTES = 256 * 1024;

function mp3FrameLength(bytes, offset) {
  if (offset + 4 > bytes.length || bytes[offset] !== 0xff || (bytes[offset + 1] & 0xe0) !== 0xe0) return 0;
  const version = (bytes[offset + 1] >> 3) & 3;
  const layer = (bytes[offset + 1] >> 1) & 3;
  const bitrateIndex = bytes[offset + 2] >> 4;
  const rateIndex = (bytes[offset + 2] >> 2) & 3;
  if (version === 1 || layer !== 1 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return 0;
  const bitrates = version === 3
    ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
    : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
  const rate = [44100, 48000, 32000][rateIndex] / (version === 3 ? 1 : version === 2 ? 2 : 4);
  return Math.floor((version === 3 ? 144000 : 72000) * bitrates[bitrateIndex] / rate) + ((bytes[offset + 2] >> 1) & 1);
}

export function mp3FrameStart(bytes) {
  for (let offset = 0; offset + 4 < bytes.length; offset++) {
    const length = mp3FrameLength(bytes, offset);
    if (length && mp3FrameLength(bytes, offset + length)) return offset;
  }
  return -1;
}

export class StableRelayBuffer {
  constructor({ delayMs, maxBytes, historyMs = 10_000, startupBytes = STABLE_STARTUP_BYTES }) {
    this.delayMs = delayMs;
    this.maxBytes = maxBytes;
    this.historyMs = historyMs;
    this.startupBytes = startupBytes;
    this.reset();
  }

  reset() {
    this.items = [];
    this.bytes = 0;
    this.nextSequence = 1;
    this.releasedSequence = 0;
  }

  push(chunk, now) {
    const copy = Buffer.from(chunk);
    this.items.push({ chunk: copy, ts: now, sequence: this.nextSequence++ });
    this.bytes += copy.length;
    this.prune(now);
  }

  prune(now) {
    const cutoff = now - this.delayMs - this.historyMs;
    while (this.items.length && (this.items[0].ts < cutoff || this.bytes > this.maxBytes)) {
      this.bytes -= this.items.shift().chunk.length;
    }
  }

  release(now) {
    const released = [];
    for (const item of this.items) {
      if (item.ts > now - this.delayMs) break;
      if (item.sequence <= this.releasedSequence) continue;
      released.push(item.chunk);
      this.releasedSequence = item.sequence;
    }
    this.prune(now);
    return released;
  }

  startupBurst(now) {
    this.prune(now);
    const chunks = [];
    let bytes = 0;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const item = this.items[i];
      if (item.sequence > this.releasedSequence || item.ts > now - this.delayMs) continue;
      const remaining = this.startupBytes - bytes;
      const chunk = item.chunk.subarray(Math.max(0, item.chunk.length - remaining));
      chunks.push(chunk);
      bytes += chunk.length;
      if (bytes >= this.startupBytes) break;
    }
    const burst = Buffer.concat(chunks.reverse(), bytes);
    const offset = mp3FrameStart(burst);
    return offset < 0 ? Buffer.alloc(0) : burst.subarray(offset);
  }
}

export function writeStableClient(client, chunk) {
  if (client.destroyed || client.writableEnded) return false;
  if (client.writableLength + chunk.length > STABLE_CLIENT_MAX_PENDING_BYTES) {
    client.destroy();
    return false;
  }
  try {
    client.write(chunk);
    return true;
  } catch {
    client.destroy();
    return false;
  }
}

export function validStableUpstream(statusCode, headers = {}) {
  return statusCode === 200 && /^audio\/mpeg(?:\s*;|$)/i.test(String(headers['content-type'] || ''))
    && !headers['icy-metaint'];
}
