import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hostname } from 'node:os';
import { isIP } from 'node:net';

export const COOKIE = 'sp_auth';
const PIN_TTL_MS = 10 * 60 * 1000;
const PIN_MAX_ATTEMPTS = 5;

function address(value = '') {
  return value.toLowerCase().replace(/^\[|\]$/g, '').replace(/^::ffff:/, '');
}

const loopback = (value) => value === '::1' || (isIP(value) === 4 && value.startsWith('127.'));

/** Same-PC connections use their real socket addresses, including the PC's LAN URL. */
export function isLocalBrowser(req) {
  const remote = address(req.socket.remoteAddress);
  const local = address(req.socket.localAddress);
  if (!remote || (!loopback(remote) && remote !== local)) return false;
  try {
    const host = new URL(`http://${req.headers.host}`).hostname;
    const name = hostname().toLowerCase();
    if (!['localhost', name, `${name}.local`, local].includes(address(host)) && !loopback(address(host))) return false;
    if (req.headers.origin && new URL(req.headers.origin).host.toLowerCase() !== req.headers.host.toLowerCase()) return false;
    const site = req.headers['sec-fetch-site'];
    return !site || site === 'same-origin' || site === 'none';
  } catch {
    return false;
  }
}

/** Compare secrets in constant time. */
export function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const value = part.slice(i + 1).trim();
    // Browsers share cookies between every port on this host, so another app's cookie can be malformed.
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(value);
    } catch {
      out[part.slice(0, i).trim()] = value;
    }
  }
  return out;
}

/**
 * One long-lived device token, stored in data/auth.json. A tablet gets it as a
 * cookie by entering a 6-digit PIN shown on the PC (or by opening the pairing URL).
 * The PIN lives in the same file so `npm run pin` can issue one to a running server.
 */
export class Auth {
  constructor(dataDir, { now = () => Date.now() } = {}) {
    this.file = path.join(dataDir, 'auth.json');
    this.now = now;
    fs.mkdirSync(dataDir, { recursive: true });
    const state = this.#read();
    if (!state.token) {
      state.token = crypto.randomBytes(24).toString('hex');
      this.#write(state);
    }
    this.token = state.token;
  }

  #read() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return {};
    }
  }

  #write(state) {
    fs.writeFileSync(this.file, JSON.stringify(state, null, 2));
  }

  newPin() {
    const pin = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    const state = this.#read();
    state.pin = { value: pin, expiresAt: this.now() + PIN_TTL_MS, attempts: 0 };
    this.#write(state);
    return pin;
  }

  /** Returns the device token for a correct, unexpired PIN, else null. Burns the PIN on success or too many misses. */
  tryPin(pin) {
    const state = this.#read();
    const p = state.pin;
    if (!p || this.now() > p.expiresAt) return null;
    if (safeEqual(String(pin).trim(), p.value)) {
      delete state.pin;
      this.#write(state);
      return this.token;
    }
    p.attempts += 1;
    if (p.attempts >= PIN_MAX_ATTEMPTS) delete state.pin;
    this.#write(state);
    return null;
  }

  checkToken(token) {
    return typeof token === 'string' && token.length > 0 && safeEqual(token, this.token);
  }

  /** Cookie or `Authorization: Bearer <token>`. */
  checkRequest(req) {
    const cookie = parseCookies(req.headers.cookie)[COOKIE];
    if (cookie && this.checkToken(cookie)) return true;
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    return Boolean(m && this.checkToken(m[1]));
  }

  cookieHeader() {
    return `${COOKIE}=${this.token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 365}`;
  }
}
