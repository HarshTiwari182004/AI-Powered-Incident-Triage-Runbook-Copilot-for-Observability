import { spawn } from 'node:child_process';

const server = spawn(process.execPath, ['server/index.js'], {
  stdio: 'inherit',
  env: { ...process.env, NODE_ENV: 'development' },
});

const client = spawn(process.execPath, ['client/node_modules/vite/bin/vite.js', 'client'], {
  stdio: 'inherit',
});

function shutdown() {
  server.kill();
  client.kill();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
server.on('exit', (code) => {
  if (code !== 0 && code !== null) process.exit(code);
});
client.on('exit', (code) => {
  if (code !== 0 && code !== null) process.exit(code);
});
