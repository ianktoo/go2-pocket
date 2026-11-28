export interface NativeRoute { url: string; headers: Record<string, string> }

/** Resolve only known proxy routes. Never forward proxy credentials to arbitrary hosts. */
export function nativeRoute(path: string, rawHeaders: Headers): NativeRoute | null {
  const headers = Object.fromEntries(rawHeaders.entries());
  if (path.startsWith('/robot-api/')) {
    const host = headers['x-robot-host'] || '';
    if (!/^(?:\d{1,3}\.){3}\d{1,3}:(9991|8081)$/.test(host)) {
      throw new Error('Enter a valid robot IPv4 address using port 9991 or 8081.');
    }
    if (host.split(':')[0].split('.').some(v => Number(v) > 255)) throw new Error('Invalid IP address.');
    delete headers['x-robot-host'];
    return { url: `http://${host}${path.slice('/robot-api'.length)}`, headers };
  }
  if (path.startsWith('/unitree-api/')) {
    const host = headers['x-unitree-region'] === 'cn' ? 'robot-api.unitree.com' : 'global-robot-api.unitree.com';
    delete headers['x-unitree-region'];
    delete headers.cookie;
    headers['User-Agent'] = 'okhttp/4.11.0';
    headers['Accept-Encoding'] = 'identity';
    return { url: `https://${host}${path.slice('/unitree-api'.length)}`, headers };
  }
  if (path.startsWith('/sim/')) {
    // The simulator (MuJoCo-Go2 service) on this phone via `adb reverse`, or on the local network.
    const host = headers['x-sim-host'] || '127.0.0.1:8399';
    if (!isSimHost(host)) throw new Error('The simulator must be on this phone (localhost) or on your local network, on a port above 1023.');
    delete headers['x-sim-host'];
    return { url: `http://${host}${path.slice('/sim'.length)}`, headers };
  }
  return null;
}

/** localhost, or a private-network IPv4 address, with a port above 1023. Nothing on the public internet. */
export function isSimHost(host: string): boolean {
  const m = /^(localhost|(?:\d{1,3}\.){3}\d{1,3}):(\d{4,5})$/.exec(host);
  if (!m) return false;
  const port = Number(m[2]);
  if (port < 1024 || port > 65535) return false;
  if (m[1] === 'localhost') return true;
  const o = m[1].split('.').map(Number);
  if (o.some(n => n > 255)) return false;
  return o[0] === 127 || o[0] === 10 || (o[0] === 192 && o[1] === 168) || (o[0] === 172 && o[1] >= 16 && o[1] <= 31);
}
