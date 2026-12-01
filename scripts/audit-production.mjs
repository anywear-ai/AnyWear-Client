import { spawnSync } from 'node:child_process';

// Production dependencies are audited at low severity on every run. Fix a
// reported advisory by updating the dependency; do not add a suppression here.
const isWindows = process.platform === 'win32';
const command = isWindows ? (process.env.ComSpec ?? 'cmd.exe') : 'pnpm';
const args = isWindows
  ? ['/d', '/s', '/c', 'pnpm audit --prod --audit-level low']
  : ['audit', '--prod', '--audit-level', 'low'];
const result = spawnSync(command, args, { stdio: 'inherit' });

if (result.error) {
  console.error('Unable to run pnpm audit:', result.error.message);
  process.exit(1);
}

process.exit(result.status ?? 1);
