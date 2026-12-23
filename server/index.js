import os from 'node:os';
import path from 'node:path';
import { loadConfig, ROOT } from './config.js';
import { Auth } from './auth.js';
import { createServer } from './app.js';
import { listenProblem, startupWarnings } from './startup.js';

// Home LANs are usually 192.168.x; 172.16-31.x is often a WSL/Docker virtual adapter the tablet can't reach.
const lanRank = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : 2);

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  }
  return out.sort((a, b) => lanRank(a) - lanRank(b));
}

function stop(message) {
  console.error(message);
  process.exit(1);
}

let config;
try {
  config = loadConfig();
} catch (error) {
  stop(error.message);
}

if (process.argv[2] === 'pin') {
  if (config.tabletTls != null) stop('Tablet certificate mode is enabled. PIN pairing is disabled.');
  // Issue a fresh pairing PIN for the running server (it reads data/auth.json on each try).
  const pin = new Auth(config.dataDir).newPin();
  console.log(`Pairing PIN: ${pin} (valid 10 minutes)`);
  process.exit(0);
}

const { server, approvalServer, auth, shutdown } = createServer({ config });
if (approvalServer !== server) {
  await new Promise((resolve, reject) => {
    approvalServer.once('error', reject);
    approvalServer.listen(0, '127.0.0.1', resolve);
  });
}
for (const warning of startupWarnings(config, { webDist: path.join(ROOT, 'web', 'dist') })) console.warn(`Warning: ${warning}`);
server.once('error', (error) => stop(listenProblem(error, config)));
server.listen(config.port, config.host, () => {
  if (!auth) {
    console.log(`Sketchpad is listening at ${config.tabletTls.origin} with tablet certificate authentication.`);
    return;
  }
  const pin = auth.newPin();
  const hosts = [os.hostname(), ...lanAddresses()];
  console.log(`Sketchpad listening on port ${config.port}`);
  for (const h of hosts) console.log(`  http://${h}:${config.port}`);
  console.log(`\nPair a tablet: open one of the addresses above and enter PIN ${pin} (valid 10 minutes).`);
  console.log('New PIN later: npm run pin');
});

const exit = () => shutdown(() => process.exit(0));
process.on('SIGINT', exit);
process.on('SIGTERM', exit);
