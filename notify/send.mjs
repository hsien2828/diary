// 時間到了就傳一則通知到手機。由糰糰日記自動放進私人空間 tuantuan-notify，這裡沒有信的內容。
//   phone.json          手機的通知地址和簽名用的鑰匙（糰糰寫的）
//   due/<時間>-<編號>    空檔案，檔名就是要提醒的時間
import crypto from 'node:crypto';
import fs from 'node:fs';

const APP = 'https://hsien2828.github.io/diary/';
const EMPTY = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391'; // 空檔案的 git 編號
const b64 = x => Buffer.from(x).toString('base64url');
const un64 = x => Buffer.from(x, 'base64url');

// 內容加密（RFC 8291），只有這支手機打得開
export function encrypt(text, keys, salt = crypto.randomBytes(16), priv = null) {
  const ecdh = crypto.createECDH('prime256v1');
  if (priv) ecdh.setPrivateKey(priv); else ecdh.generateKeys();
  const mine = ecdh.getPublicKey(), phone = un64(keys.p256dh);
  const hkdf = (key, salt, info, n) => Buffer.from(crypto.hkdfSync('sha256', key, salt, info, n));
  const ikm = hkdf(ecdh.computeSecret(phone), un64(keys.auth), Buffer.concat([Buffer.from('WebPush: info\0'), phone, mine]), 32);
  const c = crypto.createCipheriv('aes-128-gcm', hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([mine.length]), mine, c.update(text), c.update(Buffer.from([2])), c.final(), c.getAuthTag()]);
}

// 證明是同一個寄件人（VAPID，RFC 8292）
export function sign(endpoint, vapid) {
  const body = b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' })) + '.' +
    b64(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: APP }));
  const key = crypto.createPrivateKey({ key: vapid.jwk, format: 'jwk' });
  return `vapid t=${body}.${b64(crypto.sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' }))}, k=${vapid.pub}`;
}

export async function push(phone, title, body) {
  const message = { web_push: 8030, notification: { title, body, lang: 'zh-Hant', navigate: APP + '#tree', silent: false } };
  const r = await fetch(phone.sub.endpoint, {
    method: 'POST',
    headers: { Authorization: sign(phone.sub.endpoint, phone.vapid), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high' },
    body: encrypt(JSON.stringify(message), phone.sub.keys),
  });
  if (!r.ok) throw new Error(`通知沒有送出：${r.status} ${(await r.text()).slice(0, 200)}`);
}

async function main() {
  if (!fs.existsSync('phone.json')) return console.log('還沒有設定手機');
  const phone = JSON.parse(fs.readFileSync('phone.json', 'utf8'));
  if (process.env.GITHUB_EVENT_NAME === 'push' && phone.test) await push(phone, '通知設定好了', '小樹洞的回信時間到了，就會像這樣告訴你。');

  const names = fs.existsSync('due') ? fs.readdirSync('due').filter(n => /^\d{13}-\w+$/.test(n)) : [];
  const ready = names.filter(n => Number(n.slice(0, 13)) <= Date.now());
  console.log(`還有 ${names.length} 個提醒，${ready.length} 個到時間`);
  if (!ready.length) return;
  await push(phone, '可以收回信了', '你寄給小樹洞的信，回信時間到了。');
  for (const n of ready) {
    const r = await fetch(`${process.env.GITHUB_API_URL}/repos/${process.env.GITHUB_REPOSITORY}/contents/due/${n}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${process.env.GH_TOKEN}`, Accept: 'application/vnd.github+json' },
      body: JSON.stringify({ message: '提醒過了', sha: EMPTY }),
    });
    if (!r.ok && r.status !== 404) throw new Error(`提醒沒有清掉：${r.status}`);
  }
}

if (process.argv[1]?.endsWith('send.mjs')) await main();
