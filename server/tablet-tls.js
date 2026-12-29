import fs from 'node:fs';
import https from 'node:https';
import { X509Certificate, constants } from 'node:crypto';

export function createTabletTls(config) {
  const { cert, key, clientCa, tabletCert, origin } = config;
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin) {
    throw new Error('tabletTls.origin must be the exact HTTPS address of Sketchpad');
  }
  const devices = config.devices ?? [{ clientCa, tabletCert }];
  if (!Array.isArray(devices) || !devices.length) throw new Error('At least one enrolled device is required');
  const fingerprints = new Set(devices.map(device =>
    new X509Certificate(fs.readFileSync(device.tabletCert)).fingerprint256));
  const server = https.createServer({
    cert: fs.readFileSync(cert),
    key: fs.readFileSync(key),
    ca: devices.map(device => fs.readFileSync(device.clientCa)),
    requestCert: true,
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
    secureOptions: constants.SSL_OP_NO_TICKET,
  });
  server.on('resumeSession', (_id, callback) => callback(null, null));

  function allows(req, checkOrigin) {
    return req.socket.authorized &&
      fingerprints.has(req.socket.getPeerCertificate().fingerprint256) &&
      req.headers.host === url.host &&
      (!checkOrigin || req.headers.origin === origin);
  }

  return { server, allows };
}
