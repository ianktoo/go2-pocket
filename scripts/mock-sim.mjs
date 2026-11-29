// A tiny stand-in for the MuJoCo-Go2 simulator service, for developing and testing the
// app's AI bridge on machines where MuJoCo cannot run (or when you just want it quick).
// Speaks the same small protocol: GET /cmd?stand|sit|stop|vx=&vy=&wz=, GET /pose, GET /state,
// and a top-down page at / so you can watch the dog move.
//
//   npm run sim:mock            (port 8399, same as the real service)
//   PORT=8400 node scripts/mock-sim.mjs
import http from 'node:http';

const port = Number(process.env.PORT ?? 8399);
const sim = {x: 0, y: 0, yaw: 0, vx: 0, vy: 0, wz: 0, posture: 'standing', cmds: 0};
const clamp = (v, lim) => Math.max(-lim, Math.min(lim, Number.isFinite(v) ? v : 0));
let last = Date.now();
setInterval(() => {
  const now = Date.now(); const dt = (now - last) / 1000; last = now;
  if (sim.posture !== 'standing') { sim.vx = 0; sim.vy = 0; sim.wz = 0; return; }
  sim.x += (Math.cos(sim.yaw) * sim.vx - Math.sin(sim.yaw) * sim.vy) * dt;
  sim.y += (Math.sin(sim.yaw) * sim.vx + Math.cos(sim.yaw) * sim.vy) * dt;
  sim.yaw += sim.wz * dt;
}, 20);

const PAGE = `<!doctype html><meta charset="utf-8"><title>Mock Go2 simulator</title>
<style>body{margin:0;background:#10151b;color:#cfd8e3;font:13px system-ui}canvas{display:block;width:100vw;height:100vh}#h{position:fixed;left:8px;top:6px}</style>
<div id="h"></div><canvas id="c"></canvas>
<script>
const c=document.getElementById('c'),g=c.getContext('2d'),h=document.getElementById('h');
function fit(){c.width=innerWidth;c.height=innerHeight}fit();addEventListener('resize',fit);
let s={x:0,y:0,yaw:0,posture:'standing'},trail=[];
async function poll(){try{s=await (await fetch('state')).json();trail.push([s.x,s.y]);if(trail.length>300)trail.shift()}catch{}setTimeout(poll,80)}poll();
function draw(){g.fillStyle='#10151b';g.fillRect(0,0,c.width,c.height);const k=Math.min(c.width,c.height)/6,ox=c.width/2,oy=c.height/2;
g.strokeStyle='#1f2a36';for(let i=-6;i<=6;i++){g.beginPath();g.moveTo(ox+i*k,0);g.lineTo(ox+i*k,c.height);g.moveTo(0,oy+i*k);g.lineTo(c.width,oy+i*k);g.stroke()}
g.strokeStyle='#3b6ea5';g.beginPath();trail.forEach(([x,y],i)=>{const px=ox+(x-s.x)*k*0+x*k,py=oy-y*k;i?g.lineTo(px,py):g.moveTo(px,py)});g.stroke();
g.save();g.translate(ox+s.x*k,oy-s.y*k);g.rotate(-s.yaw);g.fillStyle=s.posture==='standing'?'#ffb74d':'#7ddc8a';g.fillRect(-18,-10,36,20);g.fillStyle='#fff';g.beginPath();g.moveTo(26,0);g.lineTo(12,-8);g.lineTo(12,8);g.fill();g.restore();
h.textContent='mock sim  x='+s.x.toFixed(2)+' y='+s.y.toFixed(2)+' yaw='+(s.yaw*57.3).toFixed(0)+'deg  '+s.posture;requestAnimationFrame(draw)}draw();
</script>`;

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = o => { res.setHeader('content-type', 'application/json'); res.setHeader('cache-control', 'no-store'); res.end(JSON.stringify(o)); };
  if (u.pathname === '/' || u.pathname === '/split') { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(PAGE); return; }
  if (u.pathname === '/pose') { json({x: sim.x, y: sim.y, yaw: sim.yaw}); return; }
  if (u.pathname === '/state') { json({x: sim.x, y: sim.y, yaw: sim.yaw, vx: sim.vx, wz: sim.wz, posture: sim.posture}); return; }
  if (u.pathname === '/cmd') {
    const q = u.searchParams; sim.cmds++;
    if (q.has('stop')) { sim.vx = 0; sim.vy = 0; sim.wz = 0; }
    else if (q.has('stand')) sim.posture = 'standing';
    else if (q.has('sit')) { sim.posture = 'sitting'; sim.vx = 0; sim.vy = 0; sim.wz = 0; }
    else if (q.has('reset')) { Object.assign(sim, {x: 0, y: 0, yaw: 0, vx: 0, vy: 0, wz: 0, posture: 'standing'}); }
    else { sim.vx = clamp(Number(q.get('vx') ?? 0), 1.5); sim.vy = clamp(Number(q.get('vy') ?? 0), 1); sim.wz = clamp(Number(q.get('wz') ?? 0), 2); }
    res.setHeader('content-type', 'text/plain'); res.end('ok'); return;
  }
  res.statusCode = 404; res.end('not found');
});
server.listen(port, '127.0.0.1', () => console.log(`mock Go2 simulator on http://127.0.0.1:${port}`));
