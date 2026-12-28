// 시험용 인증서: 실행할 때마다 새로 만들어 저장소에 개인 키를 두지 않는다. 필요한 만큼만 DER로 적는다.
import { generateKeyPairSync, sign } from 'node:crypto';

const der = (tag, ...parts) => {
  const body = Buffer.concat(parts.map((part) => Buffer.from(part)));
  const size = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
};
const seq = (...parts) => der(0x30, ...parts);
const oid = (...bytes) => der(0x06, bytes);
const ECDSA_SHA256 = seq(oid(0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02));
const name = (text) => seq(der(0x31, seq(oid(0x55, 0x04, 0x03), der(0x0c, text))));
const time = (date) => der(0x18, `${date.toISOString().slice(0, 19).replace(/[-:T]/g, '')}Z`);
const DAY = 86400000;

function issue({
  subject, issuer, publicKey, signKey, extension, validTo = new Date(Date.now() + DAY),
}) {
  const body = seq(
    der(0xa0, der(0x02, [2])),
    der(0x02, [1 + Math.floor(Math.random() * 100)]),
    ECDSA_SHA256,
    name(issuer),
    seq(time(new Date(Date.now() - 30 * DAY)), time(validTo)),
    name(subject),
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, seq(extension)),
  );
  const cert = seq(body, ECDSA_SHA256, der(0x03, [0], sign('sha256', body, signKey)));
  return `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').replace(/.{64}/g, '$&\n')}\n-----END CERTIFICATE-----\n`;
}

// 인증 기관 하나. serverFor({ ip 또는 host, validTo })는 그 이름의 서버 인증서 { key, cert }를 만든다.
export function createCa(subject = 'Test CA') {
  const ca = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const basic = seq(oid(0x55, 0x1d, 0x13), der(0x01, [255]), der(0x04, seq(der(0x01, [255]))));
  return {
    cert: issue({
      subject, issuer: subject, publicKey: ca.publicKey, signKey: ca.privateKey, extension: basic,
    }),
    serverFor({ ip, host, validTo }) {
      const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const alt = ip ? der(0x87, ip.split('.').map(Number)) : der(0x82, host);
      return {
        key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
        cert: issue({
          subject: 'server', issuer: subject, publicKey, signKey: ca.privateKey, validTo, extension: seq(oid(0x55, 0x1d, 0x11), der(0x04, seq(alt))),
        }),
      };
    },
  };
}
