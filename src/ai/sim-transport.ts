/**
 * How the app reaches the simulator service.
 *
 *  - In a browser (dev server): the configured address is used as is; `/sim` is forwarded by the dev server.
 *  - In the installed phone app: requests to `/sim/...` go through the app's native HTTP bridge (see
 *    src/mobile/platform.ts and routes.ts), which is not subject to CORS or mixed-content rules. The
 *    simulator's host is passed in a header. With nothing configured it is `127.0.0.1:8399`, which
 *    `adb reverse` (npm run phone) points back at the laptop.
 */

export interface SimTransport { baseUrl: string; headers: Record<string, string> }

// A literal address, not "localhost": on the phone the name lookup for localhost can fail even though the link works.
export const NATIVE_DEFAULT_HOST = '127.0.0.1:8399';

export function resolveSim(configured: string, isNative: boolean): SimTransport {
  if (!isNative) return { baseUrl: configured, headers: {} };
  if (/^https?:\/\//i.test(configured)) {
    try { return { baseUrl: '/sim', headers: { 'x-sim-host': new URL(configured).host } }; } catch { /* fall through to the default */ }
  }
  return { baseUrl: '/sim', headers: { 'x-sim-host': NATIVE_DEFAULT_HOST } };
}
