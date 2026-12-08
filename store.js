/* زكاتي — تخزين مشفّر في المتصفح (PBKDF2 + AES-GCM). */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Store = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const KEY = 'zakati.data';
  const ITER = 200000;
  const enc = new TextEncoder(), dec = new TextDecoder();
  const b64 = u8 => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const subtle = () => globalThis.crypto.subtle;

  let session = null; // {pin, salt}

  async function deriveKey(pin, salt) {
    const base = await subtle().importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
    return subtle().deriveKey({ name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function seal(obj, pin, salt) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(pin, salt);
    const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj))));
    return { app: 'zakati', v: 1, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
  }
  async function open(box, pin) {
    try {
      const key = await deriveKey(pin, unb64(box.salt));
      const pt = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.ct));
      return JSON.parse(dec.decode(pt));
    } catch (e) { throw new Error('BAD_PIN'); }
  }

  const hasData = () => !!localStorage.getItem(KEY);

  async function create(pin, state) {
    session = { pin, salt: crypto.getRandomValues(new Uint8Array(16)) };
    await save(state);
  }
  async function unlock(pin) {
    const raw = localStorage.getItem(KEY);
    if (!raw) throw new Error('NO_DATA');
    let box;
    try { box = JSON.parse(raw); } catch (e) { throw new Error('CORRUPT'); }
    const state = await open(box, pin);
    session = { pin, salt: unb64(box.salt) };
    return state;
  }
  async function save(state) {
    if (!session) throw new Error('LOCKED');
    const box = await seal(state, session.pin, session.salt);
    localStorage.setItem(KEY, JSON.stringify(box));
  }
  async function changePin(newPin) {
    if (!session) throw new Error('LOCKED');
    const state = await open(JSON.parse(localStorage.getItem(KEY)), session.pin);
    session = { pin: newPin, salt: crypto.getRandomValues(new Uint8Array(16)) };
    await save(state);
  }
  async function backupText(state, encrypted) {
    if (!encrypted) return JSON.stringify({ app: 'zakati', v: 1, plain: true, state }, null, 1);
    if (!session) throw new Error('LOCKED');
    return JSON.stringify(await seal(state, session.pin, crypto.getRandomValues(new Uint8Array(16))));
  }
  async function readBackup(text, pin) {
    let o;
    try { o = JSON.parse(text); } catch (e) { throw new Error('NOT_BACKUP'); }
    if (!o || o.app !== 'zakati') throw new Error('NOT_BACKUP');
    if (o.plain) return o.state;
    return open(o, pin ?? (session && session.pin));
  }
  const lock = () => { session = null; };
  const wipe = () => { localStorage.removeItem(KEY); session = null; };
  const pref = (k, v) => v === undefined ? localStorage.getItem('zakati.' + k) : localStorage.setItem('zakati.' + k, v);

  return { hasData, create, unlock, save, changePin, backupText, readBackup, lock, wipe, pref };
});
