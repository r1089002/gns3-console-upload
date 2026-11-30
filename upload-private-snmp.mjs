import {describeSNMP, validSNMPCredential} from './upload-core.mjs?v=20261130-snmp-1';

const normalizeName = name => name.toUpperCase() === 'R-CHI' ? 'R-CHI1' : name.toUpperCase();

export function boundSNMPCredentials(payload, device, hostname) {
  if (!payload || payload.id !== device.id || payload.name !== device.name ||
      typeof hostname !== 'string' || normalizeName(hostname) !== normalizeName(device.name) ||
      !validSNMPCredential(payload.auth) || !validSNMPCredential(payload.priv)) return null;
  return {auth:payload.auth, priv:payload.priv};
}

export function maskedSNMPPreview(source) {
  return (source && describeSNMP(source)?.lines.join('\n')) || '';
}

export async function createSNMPEnvelope() {
  const algorithm = {name:'RSA-OAEP', hash:'SHA-256', modulusLength:3072,
    publicExponent:new Uint8Array([1, 0, 1])};
  const keys = await crypto.subtle.generateKey(algorithm, false, ['encrypt', 'decrypt']);
  const spki = await crypto.subtle.exportKey('spki', keys.publicKey);
  return {
    key:btoa(String.fromCharCode(...new Uint8Array(spki))),
    async open(sealed) {
      if (typeof sealed !== 'string' || !/^[a-z0-9+/]{512}$/i.test(sealed)) return null;
      const bytes = Uint8Array.from(atob(sealed), character => character.charCodeAt(0));
      const decrypted = await crypto.subtle.decrypt({name:algorithm.name}, keys.privateKey, bytes);
      return JSON.parse(new TextDecoder().decode(decrypted));
    },
  };
}
