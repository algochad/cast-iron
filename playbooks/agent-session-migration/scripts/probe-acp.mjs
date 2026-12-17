import { spawn } from 'node:child_process';
const dataDir = process.argv[2]; const sessionId = process.argv[3]; const cwd = process.argv[4] || process.cwd();
const proc = spawn('mcode', ['acp'], { stdio: ['pipe','pipe','pipe'], env: { ...process.env, MINIMAX_DATA_DIR: dataDir } });
let buf = ''; const pending = new Map(); let idc = 0; const notifications = [];
proc.stdout.on('data', (d) => { buf += d.toString(); let i;
  while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0,i).trim(); buf = buf.slice(i+1); if (!line) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else notifications.push(m); } });
proc.stderr.on('data', (d) => process.stderr.write('[err] ' + d.toString().slice(0,200)));
function call(method, params) { const id = ++idc; return new Promise((res) => { pending.set(id, res);
  proc.stdin.write(JSON.stringify({ jsonrpc:'2.0', id, method, params }) + '\n');
  setTimeout(() => { if (pending.has(id)) { pending.delete(id); res({error:{message:'timeout'} }); } }, 30000); }); }

const init = await call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: async()=>({}), writeTextFile: async()=>({}) } } });
const ext = init.result?._meta?.['minimax-code/extensions']?.methods || [];
console.log('EXT METHODS:', JSON.stringify(ext));
console.log('SESSION CAPS:', JSON.stringify(init.result?.agentCapabilities?.sessionCapabilities));

const load = await call('session/load', { sessionId, cwd, mcpServers: [] });
console.log('\nSESSION/LOAD:', JSON.stringify(load).slice(0, 1200));
await new Promise(r => setTimeout(r, 3000));
const byType = {}; const samples = [];
for (const n of notifications) {
  const u = n.params?.update; const t = u?.sessionUpdate || n.method;
  byType[t] = (byType[t] || 0) + 1;
  if (samples.length < 6) {
    const c = u?.content?.map?.(x => x.text).filter(Boolean).join(' ') || u?.text || '';
    if (c) samples.push({ type: t, text: c.replace(/\s+/g,' ').slice(0, 120) });
  }
}
console.log('\nNOTIFICATIONS:', notifications.length, JSON.stringify(byType));
console.log('SAMPLES:', JSON.stringify(samples, null, 1).slice(0, 1200));
proc.kill('SIGTERM'); process.exit(0);
