import fs from 'node:fs';
import path from 'node:path';
import { isIP } from 'node:net';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { ROOT } from '../server/config.js';

const origin = process.argv[2];
const url = new URL(origin);
if (url.origin !== origin || url.protocol !== 'https:' || isIP(url.hostname) !== 4) {
  throw new Error('Pass the exact HTTPS origin using this PC’s LAN IPv4 address and the Sketchpad port, for example https://192.0.2.10:8830');
}
const gitOpenSsl = 'C:/Program Files/Git/usr/bin/openssl.exe';
const openssl = process.env.SKETCHPAD_OPENSSL || (fs.existsSync(gitOpenSsl) ? gitOpenSsl : 'openssl');
const data = path.join(ROOT, 'data');
fs.mkdirSync(data, { recursive: true });
const out = fs.mkdtempSync(path.join(data, 'tablet-enrollment-'));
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
  makeCa('server-ca', 'Sketchpad Site CA');
  makeCa('tablet-ca', 'Sketchpad Tablet Client CA');
  makeLeaf('server', 'Sketchpad Server', 'server-ca', ['extendedKeyUsage=serverAuth', `subjectAltName=IP:${url.hostname}`]);
  makeLeaf('tablet', 'Sketchpad Tablet', 'tablet-ca', ['extendedKeyUsage=clientAuth']);
  run('verify', '-purpose', 'sslserver', '-verify_ip', url.hostname, '-CAfile', 'server-ca.pem', 'server.pem');
  run('verify', '-purpose', 'sslclient', '-CAfile', 'tablet-ca.pem', 'tablet.pem');
  run('x509', '-in', 'server-ca.pem', '-outform', 'DER', '-out', 'Sketchpad-site-ca.cer');
  write('import-password.txt', randomBytes(6).toString('hex') + '\n');
  run('pkcs12', '-export', '-in', 'tablet.pem', '-inkey', 'tablet.key', '-certfile', 'tablet-ca.pem',
    '-name', 'Sketchpad tablet', '-keypbe', 'AES-256-CBC', '-certpbe', 'AES-256-CBC', '-macalg', 'sha256',
    '-passout', 'file:import-password.txt', '-out', 'Sketchpad-tablet.p12');
  write('tablet-config.json', JSON.stringify({
    origin, cert: file('server.pem'), key: file('server.key'), clientCa: file('tablet-ca.pem'), tabletCert: file('tablet.pem'),
  }, null, 2) + '\n');
  console.log(out);
} finally {
  for (const name of ['ca.cnf', 'server-ca.key', 'tablet-ca.key', 'tablet.key', 'server.csr', 'tablet.csr', 'server.cnf', 'tablet.cnf']) {
    fs.rmSync(file(name), { force: true });
  }
}
