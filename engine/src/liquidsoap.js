import { createConnection } from 'node:net';

const RESPONSE_END = '\r\nEND\r\n';
const MAX_RESPONSE_BYTES = 64 * 1024;

export function liqCommand(host, port, command, timeoutMs = 2000) {
  const controlHost = String(host || '').trim();
  const controlPort = Number(port);
  const controlCommand = String(command || '').trim();
  const controlTimeoutMs = Number(timeoutMs);
  if (!controlHost || controlHost.length > 253 || /[\r\n\0]/.test(controlHost)) {
    return Promise.reject(new Error('invalid Liquidsoap control host'));
  }
  if (!Number.isInteger(controlPort) || controlPort < 1 || controlPort > 65535) {
    return Promise.reject(new Error('invalid Liquidsoap control port'));
  }
  if (!controlCommand || controlCommand.length > 4096 || /[\r\n\0]/.test(controlCommand)) {
    return Promise.reject(new Error('invalid Liquidsoap control command'));
  }
  if (!Number.isFinite(controlTimeoutMs) || controlTimeoutMs < 1 || controlTimeoutMs > 30_000) {
    return Promise.reject(new Error('invalid Liquidsoap control timeout'));
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let response = '';
    const socket = createConnection({ host: controlHost, port: controlPort });
    const timer = setTimeout(() => finish(new Error('Liquidsoap control timeout')), controlTimeoutMs);

    function finish(error, body = '') {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(body);
    }

    socket.on('connect', () => {
      socket.write(`${controlCommand}\n`);
    });
    socket.on('data', (chunk) => {
      response += chunk.toString('utf8');
      if (Buffer.byteLength(response, 'utf8') > MAX_RESPONSE_BYTES) {
        finish(new Error('Liquidsoap control response too large'));
        return;
      }
      const endIndex = response.indexOf(RESPONSE_END);
      if (endIndex < 0) return;
      const body = response.slice(0, endIndex).trim();
      if (/^ERROR:/i.test(body)) finish(new Error('Liquidsoap control rejected the command'));
      else finish(null, body);
    });
    socket.on('error', () => finish(new Error('Liquidsoap control unavailable')));
    socket.on('close', () => finish(new Error('Liquidsoap control response incomplete')));
  });
}

export function dropLiveSource(config) {
  // station.liq creates the Harbor input with id="live". Liquidsoap exposes
  // "<id>.stop" to disconnect the active source client.
  return liqCommand(
    config.liquidsoapHost,
    config.liquidsoapTelnetPort,
    'live.stop',
    config.liquidsoapControlTimeoutMs
  );
}
