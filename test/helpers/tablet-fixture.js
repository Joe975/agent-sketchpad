import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { createServer } from '../../server/app.js';
import { loadConfig } from '../../server/config.js';

export async function tabletFixture(t, options = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sketchpad-tls-'));
  const file = (name) => path.join(temp, name);
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const gitOpenSsl = 'C:/Program Files/Git/usr/bin/openssl.exe';
  const openssl = process.env.SKETCHPAD_OPENSSL || (fs.existsSync(gitOpenSsl) ? gitOpenSsl : 'openssl');
  const run = (...args) => execFileSync(openssl, args, { cwd: temp, stdio: 'pipe', windowsHide: true });
  fs.writeFileSync(file('ca.conf'), [
    '[req]', 'distinguished_name=dn', 'x509_extensions=ca', '[dn]', '[ca]',
    'basicConstraints=critical,CA:TRUE', 'keyUsage=critical,keyCertSign,cRLSign', 'subjectKeyIdentifier=hash', '',
  ].join('\n'));
  run('req', '-x509', '-nodes', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
    '-days', '1', '-subj', '/CN=Sketchpad test CA', '-keyout', 'ca.key', '-out', 'ca.pem',
    '-config', 'ca.conf');

  for (const [name, extensions] of [
    ['server', 'subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth'],
    ['tablet', 'extendedKeyUsage=clientAuth'],
    ['other', 'extendedKeyUsage=clientAuth'],
  ]) {
    fs.writeFileSync(file('extensions.conf'), `${extensions}\n`);
    run('req', '-new', '-nodes', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
      '-subj', `/CN=${name}`, '-keyout', `${name}.key`, '-out', `${name}.csr`);
    run('x509', '-req', '-days', '1', '-in', `${name}.csr`, '-CA', 'ca.pem', '-CAkey', 'ca.key',
      '-CAcreateserial', '-extfile', 'extensions.conf', '-out', `${name}.pem`);
  }

  const project = file('demo');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'STATUS.md'), '# Build status\n\nBench test passed.\n');
  fs.writeFileSync(path.join(project, 'TODO.md'), '# Backlog\n\n- [ ] Review the prototype\n');
  const git = (...args) => execFileSync('git', ['-C', project, ...args], { stdio: 'pipe', windowsHide: true });
  git('init');
  git('add', 'STATUS.md', 'TODO.md');
  git('-c', 'user.name=Sketchpad test', '-c', 'user.email=sketchpad@example.test', '-c', 'commit.gpgsign=false',
    'commit', '-m', 'Record the bench test');

  const reserve = net.createServer().listen(0, '127.0.0.1');
  await once(reserve, 'listening');
  const { port } = reserve.address();
  await new Promise((resolve) => reserve.close(resolve));
  const origin = `https://127.0.0.1:${port}`;
  const config = loadConfig({ file: null, overrides: {
    dataDir: file('data'),
    projectRoots: [],
    extraProjects: [{ name: 'demo', dir: project }],
    agents: { claude: { enabled: false }, codex: { enabled: false }, echo: { enabled: true } },
    machineName: 'Test PC',
    tabletTls: { origin, cert: file('server.pem'), key: file('server.key'), clientCa: file('ca.pem'), tabletCert: file('tablet.pem') },
  } });
  const ctx = createServer({
    config, hardwareStatus: async () => ({ latest: null, history: [], available: false, fresh: false }),
    subscriptionUsage: async () => [], ...options,
  });
  await Promise.all([
    once(ctx.approvalServer.listen(0, '127.0.0.1'), 'listening'),
    once(ctx.server.listen(port, '127.0.0.1'), 'listening'),
  ]);
  t.after(async () => {
    ctx.server.closeAllConnections();
    await new Promise((resolve) => ctx.shutdown(resolve));
  });
  return { ...ctx, origin, file, project };
}
