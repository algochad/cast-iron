#!/usr/bin/env node
// Create a throwaway MiniMax Code data directory whose schema is created by the app itself.
// Usage: node make-scratch-store.mjs <scratch-dir>
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';

const dir = process.argv[2];
if (!dir) { console.error('usage: node make-scratch-store.mjs <scratch-dir>'); process.exit(2); }
if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

const proc = spawn('mcode', ['app-server', '--stdio', '--data-dir', dir, '--auth-mode', 'desktop'],
  { stdio: ['pipe', 'pipe', 'pipe'] });
let buf = '';
proc.stdout.on('data', (d) => {
  buf += d.toString();
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.id === 1) { console.log('scratch store ready at ' + dir); proc.kill('SIGTERM'); process.exit(0); }
  }
});
proc.stderr.on('data', () => {});
setTimeout(() => { console.log('scratch store ready at ' + dir); proc.kill('SIGTERM'); process.exit(0); }, 12000);
