// TOTP, base32, otpauth, migration export and the authenticator store: node --test app/test/authenticator.test.cjs
// The keychain is a Map double: no real item is ever written.
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../src/totp.js');
const A = require('../src/authenticator.js');
const V = require('../src/vpn.js');

const S1 = Buffer.from('12345678901234567890');
const S256 = Buffer.from('12345678901234567890123456789012');
const S512 = Buffer.from('1234567890123456789012345678901234567890123456789012345678901234');
const VECTORS = [[59, '94287082', '46119246', '90693936'], [1111111109, '07081804', '68084774', '25091201'], [1111111111, '14050471', '67062674', '99943326'],
  [1234567890, '89005924', '91819424', '93441116'], [2000000000, '69279037', '90698825', '38618901'], [20000000000, '65353130', '77737706', '47863826']];

test('RFC 6238 Appendix B vectors (SHA1, SHA256, SHA512, 8 digits)', () => {
  for (const [sec, a, b, c] of VECTORS) {
    assert.equal(T.totp(S1, { algorithm: 'SHA1', digits: 8, time: sec * 1000 }), a);
    assert.equal(T.totp(S256, { algorithm: 'SHA256', digits: 8, time: sec * 1000 }), b);
    assert.equal(T.totp(S512, { algorithm: 'SHA512', digits: 8, time: sec * 1000 }), c);
  }
  assert.equal(T.totp(S1, { time: 59000 }), '287082');   // 6 digits are the last 6 of the 8
  assert.equal(T.remaining(30, 59000), 1);
});

test('base32', () => {
  assert.equal(T.base32Decode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ').toString(), '12345678901234567890');
  assert.equal(T.base32Decode('gezd gnbv-GY3TQOJQ====').toString(), '1234567890');
  assert.equal(T.base32Encode(S1), 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.throws(() => T.base32Decode('GEZ1'), /base32/);
  assert.throws(() => T.base32Decode('  '), /empty/);
});

test('otpauth URI parsing', () => {
  const a = T.parseOtpauth('otpauth://totp/ACME%20Co:alice@example.com?secret=GEZDGNBVGY3TQOJQ&issuer=ACME%20Co&algorithm=SHA256&digits=8&period=60');
  assert.deepEqual([a.issuer, a.label, a.algorithm, a.digits, a.period], ['ACME Co', 'alice@example.com', 'SHA256', 8, 60]);
  assert.equal(a.secret.toString(), '1234567890');
  const b = T.parseOtpauth('otpauth://totp/Example:bob?secret=GEZDGNBV');
  assert.deepEqual([b.issuer, b.label, b.algorithm, b.digits, b.period], ['Example', 'bob', 'SHA1', 6, 30]);
  assert.throws(() => T.parseOtpauth('otpauth://hotp/x?secret=GEZDGNBV&counter=1'), /HOTP/);
  assert.throws(() => T.parseOtpauth('otpauth://totp/x?secret=GEZDGNBV&digits=7'), /digit/);
  assert.throws(() => T.parseOtpauth('https://example.com'), /otpauth/);
  assert.equal(T.parseInput('GEZD GNBV').accounts[0].secret.toString(), '12345');
});

// ---- a MigrationPayload built by hand (protobuf: field 1 repeated OtpParameters)
const varint = (n) => { const o = []; while (n > 127) { o.push((n & 127) | 128); n = Math.floor(n / 128); } o.push(n); return Buffer.from(o); };
const bytesField = (f, buf) => Buffer.concat([varint(f * 8 + 2), varint(buf.length), buf]);
const intField = (f, n) => Buffer.concat([varint(f * 8), varint(n)]);
const otp = ({ secret, name, issuer, algo, digits, type }) => bytesField(1, Buffer.concat([bytesField(1, secret), bytesField(2, Buffer.from(name)), bytesField(3, Buffer.from(issuer)), intField(4, algo), intField(5, digits), intField(6, type)]));
function migrationUri(list) {
  const payload = Buffer.concat([...list.map(otp), intField(2, 1), intField(3, 1), intField(4, 0), intField(5, 123456)]);
  return `otpauth-migration://offline?data=${encodeURIComponent(payload.toString('base64'))}`;
}

test('Google Authenticator migration export', () => {
  const uri = migrationUri([
    { secret: S1, name: 'ACME:alice', issuer: 'ACME', algo: 1, digits: 1, type: 2 },
    { secret: S256, name: 'bob', issuer: 'Bank', algo: 2, digits: 2, type: 2 },
    { secret: S1, name: 'counter', issuer: 'Old', algo: 1, digits: 1, type: 1 },
    { secret: S1, name: 'md5', issuer: 'Old', algo: 4, digits: 1, type: 2 },
  ]);
  const r = T.parseInput(uri);
  assert.equal(r.accounts.length, 2);
  assert.deepEqual([r.accounts[0].issuer, r.accounts[0].label, r.accounts[0].algorithm, r.accounts[0].digits], ['ACME', 'alice', 'SHA1', 6]);
  assert.deepEqual([r.accounts[1].issuer, r.accounts[1].label, r.accounts[1].algorithm, r.accounts[1].digits], ['Bank', 'bob', 'SHA256', 8]);
  assert.equal(r.accounts[0].secret.toString(), S1.toString());
  assert.equal(r.skipped.length, 2);
  assert.match(r.skipped[0], /HOTP/);
  assert.throws(() => T.parseMigration('otpauth-migration://offline?data=%FF%FF%FF'), /bad|no accounts/);
});

function setup(extra = {}) {
  const keychain = new Map();
  let meta = [];
  let n = 0;
  const auth = A.createAuthenticator({
    store: { save: (id, t) => { keychain.set(id, t); return true; }, load: (id) => keychain.get(id) || '', remove: (id) => keychain.delete(id) },
    getMeta: () => meta, setMeta: (m) => { meta = JSON.parse(JSON.stringify(m)); }, now: () => 59000, newId: () => `acc${++n}`, ...extra,
  });
  return { auth, keychain, meta: () => meta };
}

test('accounts: codes, linking to a VPN profile, codeFor, no secret in the settings JSON', async () => {
  const { auth, keychain, meta } = setup();
  const secretB32 = T.base32Encode(S1);
  assert.equal(auth.add(`otpauth://totp/ACME:alice?secret=${secretB32}&digits=8&issuer=ACME`).added, 1);
  assert.equal(auth.add(migrationUri([{ secret: S256, name: 'bob', issuer: 'Bank', algo: 2, digits: 2, type: 2 }])).added, 1);
  const rows = auth.list();
  assert.equal(rows[0].code, '94287082');
  assert.equal(rows[1].code, '46119246');
  assert.equal(rows[0].remaining, 1);
  auth.update('acc1', { vpnProfile: 'scutil:Work VPN' });
  auth.update('acc2', { vpnProfile: 'scutil:Work VPN' });   // a profile has one account: acc1 is unlinked
  assert.deepEqual(meta().map((m) => m.vpnProfile), ['', 'scutil:Work VPN']);
  assert.equal(await auth.codeFor('scutil:Work VPN'), '46119246');
  assert.equal(await auth.codeFor('scutil:Other'), null);
  const vpn = V.createVpn({ adapters: [], authenticator: auth });
  assert.equal(await vpn.codeFor({ id: 'scutil:Work VPN' }), '46119246');
  // the secret lives only in the keychain double
  const json = JSON.stringify(meta()) + JSON.stringify(rows);
  for (const s of [secretB32, T.base32Encode(S256), S1.toString(), 'secret']) assert.ok(!json.includes(s), 'no secret in settings or UI rows');
  assert.equal(keychain.size, 2);
  auth.remove('acc1');
  assert.equal(keychain.size, 1);
  assert.equal(meta().length, 1);
});

test('Touch ID gate and an unreadable key', async () => {
  let allow = false;
  const { auth, keychain } = setup({ verify: async () => allow });
  auth.add(`otpauth://totp/x?secret=${T.base32Encode(S1)}`);
  auth.update('acc1', { requireTouchId: true, vpnProfile: 'p' });
  assert.equal(auth.list()[0].code, null);
  await assert.rejects(auth.codeFor('p'), /not authorized/);
  allow = true;
  assert.equal(await auth.codeFor('p'), '287082');
  keychain.clear();
  await assert.rejects(auth.code('acc1'), /cannot be read/);
  assert.equal(A.normalizeMeta([{ id: 'a', secret: 'LEAK', issuer: 'i' }])[0].secret, undefined);
});

// QR import: a QR for a dummy otpauth URI (RFC test key) is rendered to a BGRA bitmap, decoded and parsed. No file is written.
test('QR image: decode a bitmap and parse the otpauth and migration payloads', () => {
  const QRC = require('qrcode');
  const { decodeQr, bgraToRgba } = require('../src/qr.js');
  const bitmap = (text) => {
    const qr = QRC.create(text, { errorCorrectionLevel: 'M' });
    const n = qr.modules.size, scale = 6, quiet = 4, w = (n + quiet * 2) * scale;
    const buf = Buffer.alloc(w * w * 4, 255);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      if (!qr.modules.get(x, y)) continue;
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
        const i = (((y + quiet) * scale + dy) * w + (x + quiet) * scale + dx) * 4;
        buf[i] = 0; buf[i + 1] = 0; buf[i + 2] = 0;
      }
    }
    return { data: buf, width: w, height: w, format: 'bgra' };
  };
  const secret = T.base32Encode(S1);
  const uri = `otpauth://totp/Example:alice@example.com?secret=${secret}&issuer=Example&digits=6&period=30`;
  const text = decodeQr(bitmap(uri));
  assert.equal(text, uri);
  const { accounts } = T.parseInput(text);
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].issuer, 'Example');
  assert.deepEqual(Buffer.from(accounts[0].secret), S1);
  // a QR carrying the bytes of an otpauth-migration link also round-trips through the same path
  const mig = migrationUri([{ secret: S1, name: 'b@example.com', issuer: 'Example', algo: 1, digits: 1, type: 2 }]);
  const t2 = decodeQr(bitmap(mig));
  assert.equal(t2, mig);
  assert.equal(T.parseInput(t2).accounts.length, 1);
  // no code in the image, and a bad bitmap
  assert.equal(decodeQr({ data: Buffer.alloc(40 * 40 * 4, 255), width: 40, height: 40 }), null);
  assert.throws(() => decodeQr({ data: Buffer.alloc(4), width: 40, height: 40 }), /unreadable/);
  assert.deepEqual([...bgraToRgba(Buffer.from([1, 2, 3, 4]))], [3, 2, 1, 4]);
});

test('Touch ID cannot be disabled without passing verify', async () => {
  let ok = false; const { auth } = setup({ verify: async () => ok });
  auth.add(`otpauth://totp/ACME:alice?secret=${T.base32Encode(S1)}`);
  const id = auth.list()[0].id;
  await auth.update(id, { requireTouchId: true });
  await assert.rejects(auth.update(id, { requireTouchId: false }), /not authorized/);
  assert.equal(auth.list()[0].requireTouchId, true);
  ok = true; await auth.update(id, { requireTouchId: false });
  assert.equal(auth.list()[0].requireTouchId, false);
});
