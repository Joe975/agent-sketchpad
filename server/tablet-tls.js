import fs from 'node:fs';
import https from 'node:https';
import { X509Certificate, constants } from 'node:crypto';

export function createTabletTls(config) {
  const { cert, key, clientCa, tabletCert, origin } = config;
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin) {
    throw new Error('tabletTls.origin must be the exact HTTPS address of Sketchpad');
  }
  const fingerprint = new X509Certificate(fs.readFileSync(tabletCert)).fingerprint256;
  const server = https.createServer({
    cert: fs.readFileSync(cert),
    key: fs.readFileSync(key),
    ca: fs.readFileSync(clientCa),
    requestCert: true,
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
    secureOptions: constants.SSL_OP_NO_TICKET,
  });
  server.on('resumeSession', (_id, callback) => callback(null, null));

  function allows(req, checkOrigin) {
    return req.socket.authorized &&
      req.socket.getPeerCertificate().fingerprint256 === fingerprint &&
      req.headers.host === url.host &&
      (!checkOrigin || req.headers.origin === origin);
  }

  return { server, allows };
}
