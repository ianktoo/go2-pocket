# AI control and show mode

Type what you want ("walk forward then sit"), see the plan, tap Run, and the dog does it.
A language model turns your words into a short plan; a safety gate checks it; a sequencer runs it
and watches the dog. Works against the real Go2 or the MuJoCo simulator.

Status: built and unit/browser tested. **Not yet tested on the real dog, real MuJoCo, a real LLM key, or the Pixel.**

## Where it lives in the app
**Home -> "AI companion" card**, or **More -> AI companion**. It is a normal page that follows the app theme
(light/dark). It works without a robot connected (simulator only). The page has: Real dog / Simulator toggle,
a **3D view** of the simulator, desk mode, STOP, a text box, a **Talk** button and wake word, plan preview,
show routines, and Settings (AI provider and key).

## Safety (what protects you)
- The AI never sends raw commands. It picks from 11 skills: `stand sit lie_down hello stretch heart dance_1 dance_2 walk turn wait`.
  No flips, jumps, pounce, handstand, rage, or the "greet" (1029) that made the dog fall.
- Limits: 8 steps, walk 0.2-2 m (4 m total), turn 15-180 degrees (360 total), dance only as the last step.
- The dog stands up first when it is sitting, lying, or unknown.
- Walks/turns are measured on odometry, with a timeout, a "dog is not moving" check, and a wrong-way-turn check.
- Aborts on: lost connection, e-stop, body tilt over about 34 degrees, battery under 15%.
- **STOP**: red bar at the top of the page; a floating STOP while any plan runs (on any screen); **Esc**; and the
  spoken word **"stop"** (matched on the phone, never sent to the AI). Also stops when the app goes to the
  background, you leave the page, or you touch the joysticks / action bar.
  STOP sends zero velocity + StopMove (it does not damp the motors; the app's red e-stop still does that).
- Plans are previewed and need a tap on Run (auto-run is off by default).

## Desk mode (ON by default)
A checkbox at the top of the panel: "Desk mode: stay in place". While on, walking, turning and dancing are refused
for both typed requests and routines (Cat Walk and Curtain Call are greyed out); the AI is also told to decline them.
Use it when greeting people. **Untick it to test walking, Cat Walk or dances** (in the simulator or an open space).
It is remembered between launches.

## Quick test with no hardware
```
cd go2-pocket
npm install
npm run check:ai          # 73 unit tests, no network or keys needed
npm run sim:mock          # terminal 1: stand-in simulator on http://127.0.0.1:8399  (skip if you run real MuJoCo)
npm run dev               # terminal 2: the app on http://127.0.0.1:5186
```
Open `http://127.0.0.1:5186/?preview=1` in Chrome/Edge. For a phone-shaped view use device emulation (F12, then
Ctrl+Shift+M, landscape, touch); on a desktop the page otherwise shows an "iPhone preview" frame.

1. Home -> **AI companion**. Tap **Simulator**: the chip says "Simulator connected".
2. Tap **3D view**: the real Go2 model in a 3D floor. Drag = orbit, two fingers or right-drag = pan, pinch/wheel = zoom,
   **Follow** locks the camera to the dog. Left stick = walk, right stick = turn. **Stand / Sit / Reset** buttons.
   **Tap the floor**: the dog turns and walks there (safety-checked, max 4 m per tap). **STOP** halts everything.
3. Back on the page: untick **Desk mode**, press **Cat Walk**, then **Run**. Press **STOP** mid-way.
4. Settings -> pick a provider, paste a key (and model), **Save**, **Test**. Then type "walk forward then sit".
5. "do a backflip" must be refused. Esc, the floating STOP and saying "stop" must all halt the dog.
6. With the simulator selected, the app's own **Drive** screen joysticks and action bar (Stand/Sit) also drive the
   simulator instead of the real dog. Switch back to **Real dog** to drive the robot again.

## Setting up MuJoCo (the real simulator)
The simulator is the sibling project `MuJoCo-Go2` (`..\MuJoCo-Go2`). The app talks to it over
HTTP on port 8399; the dev server forwards `/sim` there, so nothing else is needed.

**One-time setup** (needs Python 3.11 or newer):
```
cd ..\MuJoCo-Go2
python -m venv .venv
.venv\Scripts\activate                 # macOS/Linux: source .venv/bin/activate
pip install -e ".[lab,dev]"
python -c "import mujoco; print(mujoco.__version__)"      # must print a version (4.0.1 here)
```
(This laptop already has `.venv` with MuJoCo 4.0.1, so you can skip straight to running it.)

**Run it** (leave this terminal open):
```
cd ..\MuJoCo-Go2
.venv\Scripts\python.exe -m go2.service --port 8399 --width 1280 --height 720 --fps 20
```
The defaults are 640x360 at 12 fps, which looks like a 240p video; the flags above give a sharp 720p picture.
Open the viewer at `http://127.0.0.1:8399/?fps=20` (wide windows show the picture on the left and the controls on the
right; narrow panes keep one column). `go2/web.py` was edited for this layout (uncommitted, in MuJoCo-Go2).
**Check it** in a browser or terminal:
- `http://127.0.0.1:8399/` is MuJoCo's own viewer (rendered chase camera, drivable).
- `curl http://127.0.0.1:8399/pose` returns `{"x":0.0,"y":0.0,"yaw":0.0}`.
- `curl "http://127.0.0.1:8399/cmd?stand=1"`, then `"...?vx=0.3"`, then `"...?stop=1"` moves and stops the dog.
Then run `npm run dev` and use the AI page's **Simulator** target. Do not run `npm run sim:mock` at the same time
(same port). Other port: `--port 8400` and set `GO2_SIM_URL=http://127.0.0.1:8400` before `npm run dev`, or change
"Simulator address" in the AI settings.

**What MuJoCo does and does not do here:** it has stand, sit, walk and turn, pose, camera and LiDAR. It has **no
tricks** (hello, heart, stretch, dance): those steps are logged as "pretending" and just wait. Lie down is
approximated as sit. Speeds: forward up to 1.0 m/s, turn up to 1.5 rad/s; the AI uses small fractions of that.

**Troubleshooting**
- *"Simulator not running"* chip: start the service (above); check `curl .../pose`; make sure port 8399 is free
  (`netstat -ano | findstr 8399`).
- *`OSError: [WinError 4551] An Application Control policy has blocked this file`* on `import mujoco`: Windows
  Application Control is blocking MuJoCo's DLL. This happened once on this laptop and later cleared. It is a
  security policy, so do not work around it; ask whoever manages the laptop to allow it, or run the simulator in
  WSL (an Ubuntu distro is installed: `wsl -d Ubuntu`, then the Linux steps above) or Docker Desktop, and point
  `GO2_SIM_URL` at it (`http://localhost:8399` works from Windows for WSL2).
- *3D view is empty or dog missing*: wait a second for `Go2.glb` to load; check the browser console.
- *Dog walks the wrong way*: the stick-to-turn sign is verified against MuJoCo (right stick = clockwise).

## Voice
- **Talk** button: tap, speak one request, it is sent like typed text. Needs Chrome or Edge (browser speech
  recognition), internet, and microphone permission.
- **Wake word** (off by default; quiet rooms only): tick it, then say "Hey Go" or "Hi five" followed by your request
  ("Hey Go make a heart"), or say the wake phrase, then the request within 7 seconds.
- Saying **"stop"** always stops the dog immediately, with no AI involved.
- In **desk mode**, plans that came from voice run immediately (nothing walks). With desk mode off, voice plans are
  previewed and need a tap on Run.
- The phone speaks the dog's reply out loud (can be turned off in Settings); the microphone ignores it while it speaks.
- **Installed Android app:** Talk works through the phone's own speech recogniser (the app asks for the microphone the first time). The wake word is not offered there: the phone's recogniser ends after every phrase and would beep between them. Speaking through the dog's own speaker is not built yet.

## With the real dog (do this in an open space, nobody near, first)
1. Connect to the dog as usual in the app, then AI -> **Real dog**. Chip shows "Dog connected - NN%".
2. Start with **Say Hi** or **Cat Stretch** (no walking). Then a short walk: "walk forward half a meter".
3. **Check turn direction**: "turn left 45 degrees". It must turn left. If it goes the wrong way the app stops it
   ("turning the wrong way"); then tell me and I will flip the sign (`src/ai/sequencer.ts`, `turn()`).
4. Check walk distance is about right (it stops on odometry, but speed is an assumption: `MOTION` in `src/ai/skills.ts`).
5. Dance runs about 25 s (estimate). Keep the dog away from people and edges.
Notes: a gamepad or Bluetooth remote selected as the input source overrides the AI's walking (it will fail safe with
"not moving"). The motion mode (`mcf`/`ai`) may change which tricks exist.

## Providers
Settings -> Provider. Anthropic uses the official SDK (default model `claude-haiku-5-5`). Everything else goes
through the OpenAI-compatible route: OpenAI, Google Gemini, OpenRouter, or a local server (Ollama/LM Studio).
You enter the model name for non-Anthropic providers. A local server must be reachable from the phone by LAN address
(not "localhost") and, on Android, over HTTPS or with cleartext allowed. The key is stored only on the device
(localStorage, like the robot AES keys) and redacted from exported logs. Moving it to Keystore/Keychain is a follow-up.

## Where the code is
```
src/ai/skills.ts          allowlist, limits, validator (the safety gate)
src/ai/sequencer.ts       runs plans, watches the dog, STOP
src/ai/planner.ts         prompt + provider call + retry on rejected plans
src/ai/llm/               provider-agnostic: anthropic.ts, openai-compat.ts, index.ts (presets)
src/ai/routines.ts        the six show routines (no AI)
src/ai/pocket-adapter.ts  real dog;  src/ai/sim-adapter.ts  simulator
src/ui/components/ai-panel.ts   the AI page;  src/ui/components/sim-view.ts  3D simulator view
src/ai/voice.ts           tap-to-talk, wake word, spoken stop
App (src/ui/app.ts): route 'ai' -> showAiScreen(); aiPortDeps()/aiInterrupt/aiStickHook/aiSportHook
scripts/check-ai.mjs      tests;  scripts/mock-sim.mjs  stand-in simulator;  vite.config.ts  /sim proxy
```

## Not built yet
Speaking through the dog's own speaker, listening through the dog's microphone, native (Android) speech input,
secure key storage (Keystore/Keychain), cloud TTS such as ElevenLabs, and teleporting the dog to a chosen spot in
MuJoCo (tap-to-go walks it there instead; MuJoCo-Go2 was not modified).

## Files changed in existing code
`src/ui/app.ts` (route 'ai', hooks, sport-state capture), `src/mobile/home.ts` (card + row + icon), `vite.config.ts` (/sim proxy),
`package.json` (adds `@anthropic-ai/sdk`, scripts `sim:mock`, `check:ai`, and check-ai in `check`).
Nothing is committed.

## Update: how the pieces fit now
- **AI companion card (Home / More)** is a settings page: Brain (provider, model, key), Control (use the simulator, desk
  mode, ask before moving), Voice (tap to talk, wake word, speak replies), and **3D graphics**. **Ask Go something**
  opens the screen where you type, talk and run show routines.
- **The simulator is an option on the Drive screen**: tap **Sim** (or turn on "Use the simulator" in settings, or
  "Drive the simulator" on Home when no robot is connected). Drive then shows the simulator's 3D world; the Drive
  joysticks, Stand/Lie down, STOP and the e-stop control the simulator, never the real dog, until you turn Sim off.
  Extra buttons while Sim is on: **Lidar** (rays and hit points drawn in the 3D world), **View** (chase / top / free),
  **Auto-map**, **Reset**. (A Bluetooth remote selected as input still drives the real robot.)
- **Worlds** (MuJoCo side, choose when starting the service): `--world lobby | stage | course | junkyard | arena`.
  `python -m go2.service --port 8399 --width 1280 --height 720 --fps 20 --world lobby`. The app draws the same world
  from the service's `/world` endpoint.
- **Auto-map** (simulator only): the dog explores the room by itself with its LiDAR, building an occupancy map
  (mini-map on the Drive screen). It plans paths through known open floor and keeps 0.4 m from anything solid; it
  stays inside the world's walls, stops by itself when nothing reachable is left or after 150 s, and a touch on the
  stick, STOP or the Auto-map button cancels it. Measured in the lobby: 94% explored in 30 s, never closer than
  0.30 m to any solid. On the real dog this is NOT built: it needs reliable self-localisation (the robot's own
  mapping lives in the Maps screen).
- **3D graphics** (settings page): Auto / Low / Medium / High, plus shadows, reflections, smooth edges, distance
  haze, 60 vs 30 fps, resolution (Light / Normal / Sharp) and a frame-rate readout. Changes apply live except smooth
  edges (next time a 3D view opens). Auto picks from the device's cores and memory.
- **Test on a real phone** (no firewall changes): start the simulator and `npm run dev`, then `npm run phone`
  (optionally `-- --connect <ip:port>` for wireless adb). It forwards the ports with `adb reverse` and opens
  `http://localhost:5186` in Chrome on the phone, where the mic works. `npm run phone -- --stop` removes it. For
  LAN access instead: `npm run dev:lan` plus `scripts/lan-access.ps1 enable` (Windows, Administrator) or
  `scripts/lan-access.sh enable` (Linux/macOS); `disable` removes the rule. Plain http on a LAN address blocks the mic.

## Update: the installed phone app, setup guide, Scene button, Maps
- **Installed app + simulator (no CORS or firewall work):** the app's own native HTTP bridge talks to the simulator
  (`/sim/...` in `src/mobile/routes.ts`). With `npm run phone` running, the app reaches the simulator at
  `127.0.0.1:8399` on the phone (`adb reverse`). It only talks to this phone or a private network address on a port
  above 1023, never the public internet. To use a simulator on another computer instead, type its address
  (for example `http://192.168.1.20:8399`) in AI settings > Simulator address. Voice and the simulator's camera picture
  are not available in the installed app; the 3D view, Drive, auto-map and Scene all are.
- **Start-the-simulator guide:** choosing the Simulator (Drive's Sim button, the settings switch, Home's "Drive the
  simulator", or opening the app with Simulator saved) shows a sheet when nothing answers: the commands to run on the
  computer (Windows or Mac/Linux, with Copy buttons), then **OK, I started it**. The app checks the connection and says
  plainly whether it worked, or lists what to check.
- **Change scene:** a **Scene** button on Drive (with Sim on), on the simulator Maps page, and in the workspace lists
  Classic arena, Check-in lobby, Theatre stage, Obstacle course and CATS junkyard. The simulator swaps the world while
  running (`/world/load?name=...`; the dog starts again at the origin).
- **Maps screen with the Simulator selected** shows a large map the dog builds by itself (Start / Stop), the world name,
  and Change scene. "Use the robot's own maps" switches back to the robot's Maps.

## Safety checklist (in the app)
AI companion > **Safety checklist** (also a status line at the top of the Ask screen). Thirteen items in three groups:
- **Checked by the app, live:** connected to the dog, dog and phone batteries at least 30%, red e-stop released, Desk mode
  on, Ask before moving on, wake word off. Each shows a green tick or a red ! with what to fix.
- **You tick after doing them:** clear flat space, tested the red e-stop, tested STOP, checked turning, someone watching
  the dog, tested the connection at the venue, backup (official Unitree app) ready.
- Ticks last 12 hours, then start over. **Reset checklist** clears them.
- If you press Run on the **real dog** with the checklist unfinished, the app lists what is open and asks: Open the
  checklist, Run anyway, or Cancel. The simulator never asks.

## How to send a voice command
**To the simulator (phone app or Chrome, laptop running the simulator):**
1. Start the simulator and link the phone (the app's start guide shows the commands; `npm run phone`).
2. Open AI companion > **Ask Go something**. Tap **Simulator** (or use the Sim switch on Drive).
3. Tap **Talk** and say a request: "walk forward then sit", "make a heart", "turn left 90 degrees". Plans from voice
   run straight away in Desk mode (nothing walks); otherwise you get the plan to check and tap Run.
4. Say **"stop"** at any time, or press STOP.
**To the real dog:** the same, with **Real dog** selected and the dog connected. Finish the safety checklist first
(the app asks if you have not). Keep Desk mode on at the desk: it refuses walking, turning and dancing, so voice can
only trigger greetings. In Chrome on a laptop the wake word ("Hey Go" / "Hi five") also works, in quiet rooms only.
Typing and the show routines work with no internet; spoken requests and typed requests that go to the AI need internet
and your API key (AI settings > Brain).
