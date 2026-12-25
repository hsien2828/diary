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

const MIN = 60000;
const LOOK = 330 * MIN;   // 最多提早這麼久醒來等（GitHub 一次最多跑六小時）
const FREE = 1800;        // 私人空間每月免費 2000 分鐘，留一點不要用完
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function api(path, opt = {}) {
  for (let i = 1; ; i++) {
    const r = await fetch(`${process.env.GITHUB_API_URL}/repos/${process.env.GITHUB_REPOSITORY}${path}`, {
      ...opt, headers: { Authorization: `Bearer ${process.env.GH_TOKEN}`, Accept: 'application/vnd.github+json' },
    }).catch(() => null);
    if (r && r.status < 500) return r;
    if (i === 4) throw new Error(`連不到 GitHub：${r?.status ?? '沒有回應'}`);
    await sleep(i * 5000);
  }
}
async function get(path) {
  const r = await api(path);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub 沒有回應：${r.status} ${path.split('?')[0]}`);
  return r.json();
}

// 這個月用掉幾分鐘。排隊的時間不算，所以比較久的那幾次要看真正開始跑的時間
async function used(now = Date.now()) {
  const from = new Date(now).toISOString().slice(0, 8) + '01';
  const span = (a, b) => Math.ceil((Date.parse(b) - Date.parse(a)) / MIN);
  let sum = 0;
  for (let page = 1; page <= 20; page++) {
    const runs = (await get(`/actions/runs?created=%3E%3D${from}&per_page=100&page=${page}`))?.workflow_runs || [];
    for (const r of runs) {
      if (r.status !== 'completed') continue;
      const n = Math.max(1, span(r.run_started_at, r.updated_at));
      if (n <= 3) { sum += n; continue; }
      for (const j of (await get(`/actions/runs/${r.id}/jobs`))?.jobs || []) if (j.started_at && j.completed_at && j.runner_id) sum += Math.max(1, span(j.started_at, j.completed_at));
    }
    if (runs.length < 100) break;
  }
  return sum;
}

const reminders = async () => ((await get('/contents/due')) || []).map(f => f.name).filter(n => /^\d{13}-\w+$/.test(n)).sort();
const at = n => Number(n.slice(0, 13));

async function sendReady(names) {
  const file = await get('/contents/phone.json');   // 等的時候手機可能換了地址，所以傳之前再看一次
  if (!file) return;
  await push(JSON.parse(Buffer.from(file.content, 'base64').toString('utf8')), '可以收回信了', '你寄給小樹洞的信，回信時間到了。');
  for (const n of names) {
    const r = await api('/contents/due/' + n, { method: 'DELETE', body: JSON.stringify({ message: '提醒過了', sha: EMPTY }) });
    if (!r.ok && r.status !== 404) throw new Error(`提醒沒有清掉：${r.status}`);
  }
}

async function main() {
  if (!fs.existsSync('phone.json')) return console.log('還沒有設定手機');
  if (process.env.GITHUB_EVENT_NAME === 'push') {
    const phone = JSON.parse(fs.readFileSync('phone.json', 'utf8'));
    if (phone.test) await push(phone, '通知設定好了', '小樹洞的回信時間到了，就會像這樣告訴你。');
    return;
  }
  const start = Date.now();
  const told = new Set();   // 清單可能慢一點才更新，傳過的不要再傳
  let left = null;
  for (;;) {
    const names = (await reminders()).filter(n => !told.has(n)), ready = names.filter(n => at(n) <= Date.now());
    console.log(`還有 ${names.length} 個提醒，${ready.length} 個到時間`);
    if (ready.length) { await sendReady(ready); ready.forEach(n => told.add(n)); continue; }
    if (!names.length) return;
    const wait = at(names[0]) - Date.now();
    if (at(names[0]) - start > LOOK) return console.log('下一個還很久，下次再看');
    left ??= FREE - await used().catch(e => (console.log(e.message), FREE + 1));
    if ((at(names[0]) - start) / MIN > left) return console.log('這個月的免費時間快用完了，不等');
    console.log(`等 ${Math.ceil(wait / MIN)} 分鐘`);
    await sleep(Math.max(wait, 0) + 1000);
  }
}

if (process.argv[1]?.endsWith('send.mjs')) await main();
