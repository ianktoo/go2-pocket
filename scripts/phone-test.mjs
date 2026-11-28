#!/usr/bin/env node
// Test the app on a real Android phone against the simulator running on this computer.
// Works on Windows, macOS and Linux, over USB or wireless adb. No firewall changes needed:
// `adb reverse` makes the phone's localhost:5186 / :8399 point back at this computer.
//
//   npm run phone                         use the one connected device
//   npm run phone -- --connect 10.0.0.69:41267     wireless adb: connect first
//   npm run phone -- --serial 10.0.0.69:41267      pick a device when several are attached
//   npm run phone -- --stop                        remove the port forwards
//   npm run phone -- --lan                         just print the LAN URLs (needs lan-access script)
//
// Start the simulator and the app first (see docs/ai-control.md): MuJoCo on :8399, `npm run dev` on :5186.
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {homedir, networkInterfaces, platform} from 'node:os';
import {join} from 'node:path';

const args = process.argv.slice(2);
const flag = n => args.includes(`--${n}`);
const opt = n => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const APP_PORT = Number(opt('app-port') ?? 5186), SIM_PORT = Number(opt('sim-port') ?? 8399);
const URL_PATH = opt('path') ?? '/?preview=1';

function findAdb() {
  if (process.env.ADB) return process.env.ADB;
  const exe = platform() === 'win32' ? 'adb.exe' : 'adb';
  const probe = spawnSync(exe, ['version'], {encoding: 'utf8'});
  if (!probe.error && probe.status === 0) return exe;
  const roots = [process.env.ANDROID_SDK_ROOT, process.env.ANDROID_HOME,
    platform() === 'win32' ? join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk')
      : platform() === 'darwin' ? join(homedir(), 'Library', 'Android', 'sdk') : join(homedir(), 'Android', 'Sdk')].filter(Boolean);
  for (const r of roots) { const p = join(r, 'platform-tools', exe); if (existsSync(p)) return p; }
  return null;
}
const adbPath = findAdb();
if (!adbPath) {
  console.error('adb not found. Install Android platform-tools (https://developer.android.com/tools/releases/platform-tools),\n' +
    'or set the ADB environment variable to the adb executable.');
  process.exit(1);
}
const adb = (a, o = {}) => spawnSync(adbPath, a, {encoding: 'utf8', ...o});

if (opt('connect')) {
  const r = adb(['connect', opt('connect')]);
  console.log((r.stdout || r.stderr).trim());
}

const list = adb(['devices']).stdout.split('\n').slice(1).map(l => l.trim().split(/\s+/)).filter(p => p[0] && p[1] === 'device').map(p => p[0]);
const serial = opt('serial') ?? (list.length === 1 ? list[0] : undefined);
if (!serial) {
  console.error(list.length ? `Several devices attached: ${list.join(', ')}. Pick one with --serial <id>.` :
    'No phone found. For wireless adb: phone Settings > Developer options > Wireless debugging, then\n' +
    '  adb pair <ip:pairing-port>     (once)\n  npm run phone -- --connect <ip:port>');
  process.exit(1);
}
const dev = a => adb(['-s', serial, ...a]);
const model = dev(['shell', 'getprop', 'ro.product.model']).stdout.trim();
console.log(`Phone: ${model || serial} (${serial})`);

function lanUrls() {
  const out = [];
  for (const [name, addrs] of Object.entries(networkInterfaces())) for (const a of addrs ?? []) {
    if (a.family === 'IPv4' && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) out.push({name, ip: a.address});
  }
  return out;
}

if (flag('stop')) {
  for (const p of [APP_PORT, SIM_PORT]) dev(['reverse', '--remove', `tcp:${p}`]);
  console.log('Port forwards removed.'); process.exit(0);
}
if (flag('lan')) {
  console.log('LAN URLs (start the dev server with `npm run dev:lan` and allow it through the firewall: see docs/ai-control.md):');
  for (const {name, ip} of lanUrls()) console.log(`  http://${ip}:${APP_PORT}${URL_PATH}    (${name})`);
  console.log('Note: over plain http on a LAN address Chrome blocks the microphone, so voice will not work there. Prefer `adb reverse`.');
  process.exit(0);
}

async function up(url) { try { const r = await fetch(url, {signal: AbortSignal.timeout(2500)}); return r.ok; } catch { return false; } }
const appUp = await up(`http://127.0.0.1:${APP_PORT}/`);
const simUp = await up(`http://127.0.0.1:${SIM_PORT}/pose`);
console.log(`App dev server  :${APP_PORT}  ${appUp ? 'running' : 'NOT running -> start it:  npm run dev'}`);
console.log(`Simulator       :${SIM_PORT}  ${simUp ? 'running' : 'NOT running -> start it (docs/ai-control.md, "Setting up MuJoCo"), or: npm run sim:mock'}`);

for (const p of [APP_PORT, SIM_PORT]) {
  const r = dev(['reverse', `tcp:${p}`, `tcp:${p}`]);
  if (r.status !== 0) { console.error(`adb reverse tcp:${p} failed: ${(r.stderr || r.stdout).trim()}`); process.exit(1); }
}
console.log(`Forwarded: phone localhost:${APP_PORT} -> this computer :${APP_PORT}, and :${SIM_PORT} -> :${SIM_PORT}`);

if (!flag('no-launch')) {
  const url = `http://localhost:${APP_PORT}${URL_PATH}`;
  let r = dev(['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', url, '-p', 'com.android.chrome']);
  if (r.status !== 0 || /Error|does not exist/i.test(r.stdout + r.stderr)) r = dev(['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', url]);
  console.log(r.status === 0 ? `Opened ${url} on the phone.` : `Could not open the browser (${(r.stderr || r.stdout).trim()}). Open ${url} on the phone yourself.`);
}
console.log('\nOn the phone: Home -> AI companion -> Simulator. In Chrome, "localhost" counts as a secure page, so the microphone works.');
console.log('Undo the forwards any time with:  npm run phone -- --stop');
