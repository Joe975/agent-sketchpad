import fs from 'node:fs';
import path from 'node:path';
import { isIP } from 'node:net';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { ROOT } from '../server/config.js';
import { findOpenSsl } from '../server/openssl.js';

const phone = process.argv[3] === '--phone';
const device = phone ? 'phone' : 'tablet';
const origin = process.argv[2];
const url = new URL(origin);
if (url.origin !== origin || url.protocol !== 'https:' || isIP(url.hostname) !== 4) {
  throw new Error('Pass the exact HTTPS origin using this PC’s LAN IPv4 address and the Sketchpad port, for example https://192.0.2.10:8830');
}
const openssl = findOpenSsl();
const data = path.join(ROOT, 'data');
fs.mkdirSync(data, { recursive: true });
const out = fs.mkdtempSync(path.join(data, device + '-enrollment-'));
const file = (name) => path.join(out, name);
const run = (...args) => execFileSync(openssl, args, { cwd: out, stdio: 'pipe', windowsHide: true });
const write = (name, content) => fs.writeFileSync(file(name), content, { mode: 0o600, flag: 'wx' });

function makeCa(name, subject) {
  run('req', '-x509', '-nodes', '-newkey', 'rsa:2048', '-days', '397', '-config', 'ca.cnf',
    '-subj', `/CN=${subject}`, '-keyout', `${name}.key`, '-out', `${name}.pem`);
}

function makeLeaf(name, subject, ca, extensions) {
  write(`${name}.cnf`, [
    'basicConstraints=critical,CA:FALSE', 'keyUsage=critical,digitalSignature',
    'subjectKeyIdentifier=hash', 'authorityKeyIdentifier=keyid', ...extensions, '',
  ].join('\n'));
  run('req', '-new', '-nodes', '-newkey', 'rsa:2048', '-config', 'ca.cnf',
    '-subj', `/CN=${subject}`, '-keyout', `${name}.key`, '-out', `${name}.csr`);
  run('x509', '-req', '-days', '365', '-in', `${name}.csr`, '-CA', `${ca}.pem`, '-CAkey', `${ca}.key`,
    '-set_serial', `0x01${randomBytes(16).toString('hex')}`, '-extfile', `${name}.cnf`, '-out', `${name}.pem`);
}

try {
  write('ca.cnf', [
    '[req]', 'distinguished_name=dn', 'x509_extensions=ca', '[dn]', '[ca]',
    'basicConstraints=critical,CA:TRUE,pathlen:0', 'keyUsage=critical,keyCertSign,cRLSign', 'subjectKeyIdentifier=hash', '',
  ].join('\n'));
  if (!phone) {
    makeCa('server-ca', 'Sketchpad Site CA');
    makeLeaf('server', 'Sketchpad Server', 'server-ca', ['extendedKeyUsage=serverAuth', `subjectAltName=IP:${url.hostname}`]);
    run('verify', '-purpose', 'sslserver', '-verify_ip', url.hostname, '-CAfile', 'server-ca.pem', 'server.pem');
    run('x509', '-in', 'server-ca.pem', '-outform', 'DER', '-out', 'Sketchpad-site-ca.cer');
  }
  makeCa('tablet-ca', phone ? 'Sketchpad Phone Client CA' : 'Sketchpad Tablet Client CA');
  makeLeaf('tablet', phone ? 'Sketchpad Android Phone' : 'Sketchpad Tablet', 'tablet-ca', ['extendedKeyUsage=clientAuth']);
  run('verify', '-purpose', 'sslclient', '-CAfile', 'tablet-ca.pem', 'tablet.pem');
  write('import-password.txt', randomBytes(10).toString('hex') + '\n');
  run('pkcs12', '-export', '-in', 'tablet.pem', '-inkey', 'tablet.key', '-certfile', 'tablet-ca.pem',
    '-name', 'Sketchpad ' + device, '-keypbe', 'AES-256-CBC', '-certpbe', 'AES-256-CBC', '-macalg', 'sha256',
    '-passout', 'file:import-password.txt', '-out', 'Sketchpad-' + device + '.p12');
  write(device + '-config.json', JSON.stringify({
    ...(!phone && { origin, cert: file('server.pem'), key: file('server.key') }),
    clientCa: file('tablet-ca.pem'), tabletCert: file('tablet.pem'),
  }, null, 2) + '\n');
  console.log(out);
} finally {
  for (const name of ['ca.cnf', 'server-ca.key', 'tablet-ca.key', 'tablet.key', 'server.csr', 'tablet.csr', 'server.cnf', 'tablet.cnf']) {
    fs.rmSync(file(name), { force: true });
  }
}
