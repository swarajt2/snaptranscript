import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const C = createRequire(import.meta.url)('./extension/lib/core.js');
let pass = 0, fail = 0;
const t = async (n, f) => { try { await f(); pass++; console.log('ok   ' + n); } catch (e) { fail++; console.log('FAIL ' + n + '\n  ' + e.message); } };

const XML1 = `<?xml version="1.0"?><transcript><text start="0.5" dur="2.1">Hello &amp; welcome</text><text start="2.6" dur="3">it&#39;s a &quot;test&quot;</text><text start="6" dur="1"> </text></transcript>`;
const XML3 = `<timedtext format="3"><body><p t="1000" d="2000">Hi <s>there</s></p><p t="3500" d="1500">second&#10;line</p></body></timedtext>`;
const J3 = { events: [{ tStartMs: 0, dDurationMs: 1500, segs: [{ utf8: 'Hello ' }, { utf8: 'world' }] }, { tStartMs: 1500 }, { tStartMs: 3723000, dDurationMs: 2000, segs: [{ utf8: 'late\nline' }] }] };
const meta = { videoId: 'abc123', title: 'My: "Video"', channel: 'Chan', lang: 'en', exportedAt: '2026-01-01T00:00:00Z' };

await t('XML (transcript) parsing + entities', () => {
  const s = C.parseCaptionXml(XML1);
  assert.equal(s.length, 2); assert.equal(s[0].text, 'Hello & welcome'); assert.equal(s[0].start, 0.5);
  assert.equal(s[1].text, `it's a "test"`);
});
await t('XML srv3 (<p t d>) parsing', () => {
  const s = C.parseCaptionXml(XML3);
  assert.deepEqual(s.map((x) => [x.start, x.dur, x.text]), [[1, 2, 'Hi there'], [3.5, 1.5, 'second line']]);
});
await t('JSON3 parsing', () => {
  const s = C.parseCaptionJson3(J3);
  assert.equal(s.length, 2); assert.equal(s[0].text, 'Hello world'); assert.equal(s[1].start, 3723); assert.equal(s[1].text, 'late line');
  assert.deepEqual(C.parseCaptionJson3('not json'), []);
});
await t('clock parse & format', () => {
  assert.equal(C.parseClock('1:23'), 83); assert.equal(C.parseClock('1:02:03'), 3723); assert.equal(C.parseClock('x'), null);
  assert.equal(C.fmtClock(83), '1:23'); assert.equal(C.fmtClock(3723), '1:02:03');
  assert.equal(C.fmtSrtTime(3723.5), '01:02:03,500');
});
await t('player response + tracks extraction from HTML', () => {
  const pr = { videoDetails: { videoId: 'abc123', title: 'T {x}', author: 'A' }, captions: { playerCaptionsTracklistRenderer: { captionTracks: [
    { baseUrl: 'https://www.youtube.com/api/timedtext?v=abc123&lang=en', languageCode: 'en', name: { simpleText: 'English' } },
    { baseUrl: 'https://www.youtube.com/api/timedtext?v=abc123&lang=de', languageCode: 'de', kind: 'asr', name: { runs: [{ text: 'German (auto-generated)' }] } }] } } };
  const html = `<script>var a=1;var ytInitialPlayerResponse = ${JSON.stringify(pr)};var b="}";</script>`;
  const got = C.parsePlayerResponseFromHtml(html);
  assert.equal(got.videoDetails.title, 'T {x}');
  const tr = C.extractTracks(got);
  assert.equal(tr.length, 2); assert.equal(tr[1].auto, true); assert.equal(tr[1].name, 'German (auto-generated)');
  assert.equal(C.extractVideoMeta(got).channel, 'A');
});
const segs = C.parseCaptionJson3(J3);
await t('Clean text', () => assert.equal(C.toCleanText([{ text: 'a' }, { text: 'a' }, { text: 'b' }]), 'a b'));
await t('Timestamped markdown (free)', () => {
  assert.equal(C.toTimestampedMarkdown(segs, { title: 'X' }), '# X\n\n**[0:00]** Hello world\n**[1:02:03]** late line\n');
});
await t('Pro Markdown: YAML frontmatter + clickable timestamps', () => {
  const md = C.toProMarkdown(segs, meta);
  assert.ok(md.startsWith('---\ntitle: "My: \\"Video\\""\nchannel: "Chan"\nurl: "https://www.youtube.com/watch?v=abc123"'));
  assert.ok(md.includes('segments: 2\n') && md.includes('\n---\n\n# My: "Video"'));
  assert.ok(md.includes('[1:02:03](https://www.youtube.com/watch?v=abc123&t=3723s) late line'));
});
await t('SRT formatting', () => {
  const srt = C.toSRT([{ start: 0, dur: 5, text: 'one' }, { start: 2, dur: 1, text: 'two' }]);
  assert.equal(srt, '1\n00:00:00,000 --> 00:00:02,000\none\n\n2\n00:00:02,000 --> 00:00:03,000\ntwo\n');
});
await t('Filter, filename, AI prompt', () => {
  assert.equal(C.filterSegments(segs, 'LATE').length, 1); assert.equal(C.filterSegments(segs, '').length, 2);
  assert.equal(C.safeFilename('a/b:c*?', 'srt'), 'abc.srt');
  const p = C.toAiPrompt(segs, meta); assert.ok(p.includes('Title: My: "Video"') && p.includes('[0:00] Hello world') && p.includes('TL;DR'));
});

// ---- license ----
const b64u = (b) => Buffer.from(b).toString('base64url');
function sign(priv, payload, prefix = 'ST1') {
  const p = b64u(JSON.stringify(payload));
  const sig = crypto.sign('sha256', Buffer.from(`${prefix}.${p}`), { key: priv, dsaEncoding: 'ieee-p1363' });
  return `${prefix}.${p}.${b64u(sig)}`;
}
const tmp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const tmpJwk = tmp.publicKey.export({ format: 'jwk' });
await t('offline key: valid / tampered / expired / bad format (throwaway key)', async () => {
  const k = sign(tmp.privateKey, { plan: 'pro', email: 'a@b.c' });
  assert.equal((await C.verifyOfflineKey(k, tmpJwk)).valid, true);
  assert.equal((await C.verifyOfflineKey(k.replace(/\.[^.]+\./, '.' + b64u('{"plan":"pro","x":1}') + '.'), tmpJwk)).reason, 'bad_signature');
  assert.equal((await C.verifyOfflineKey(sign(tmp.privateKey, { exp: Date.now() - 1000 }), tmpJwk)).reason, 'expired');
  assert.equal((await C.verifyOfflineKey('PD1.a.b', tmpJwk)).reason, 'invalid_format');
  assert.equal((await C.verifyOfflineKey('', tmpJwk)).valid, false);
});
await t('embedded production pubkey matches /root/.agy-secrets pubkey; rejects foreign signatures', async () => {
  const p = '/root/.agy-secrets/promptdock_p256_pub.jwk.json';
  if (fs.existsSync(p)) { const j = JSON.parse(fs.readFileSync(p, 'utf8')); assert.deepEqual({ x: j.x, y: j.y, crv: j.crv }, { x: C.LICENSE_PUB_JWK.x, y: C.LICENSE_PUB_JWK.y, crv: 'P-256' }); }
  assert.equal((await C.verifyOfflineKey(sign(tmp.privateKey, { plan: 'pro' }))).reason, 'bad_signature');
});
await t('production-signed key verifies (if private key available locally)', async () => {
  const pem = '/root/.agy-secrets/promptdock_p256_priv.pem';
  if (!fs.existsSync(pem)) return;
  const k = sign(crypto.createPrivateKey(fs.readFileSync(pem)), { plan: 'pro', email: 'test@example.com' });
  const r = await C.activateLicense(k);
  assert.equal(r.valid, true); assert.equal(r.mode, 'offline');
});
await t('Dodo activation (mocked fetch): success / failure / network error / empty', async () => {
  let called;
  const ok = async (u, o) => { called = { u, o }; return { ok: true, json: async () => ({ id: 'lki_1', customer_email: 'x@y.z' }) }; };
  const r = await C.activateLicense('DODO-KEY-123', ok);
  assert.equal(r.valid, true); assert.equal(r.mode, 'dodo'); assert.equal(called.u, 'https://live.dodopayments.com/licenses/activate');
  assert.equal(JSON.parse(called.o.body).license_key, 'DODO-KEY-123');
  const bad = async () => ({ ok: false, status: 403, json: async () => ({ message: 'limit reached' }) });
  assert.deepEqual(await C.activateLicense('K', bad), { valid: false, plan: 'free', reason: 'limit reached' });
  assert.equal((await C.activateLicense('K', async () => { throw new Error('x'); })).reason, 'network_error');
  assert.equal((await C.activateLicense('  ')).reason, 'empty');
});
await t('manifest: minimal permissions, description <=132, gecko settings', () => {
  const m = JSON.parse(fs.readFileSync(new URL('./extension/manifest.json', import.meta.url)));
  assert.deepEqual(m.permissions, ['storage']);
  assert.deepEqual(m.host_permissions, ['https://www.youtube.com/*', 'https://live.dodopayments.com/*']);
  assert.ok(m.description.length <= 132, 'desc ' + m.description.length);
  assert.equal(m.browser_specific_settings.gecko.id, 'snaptranscript@swarajt2.github.io');
  assert.deepEqual(m.browser_specific_settings.gecko.data_collection_permissions.required, ['none']);
  for (const f of Object.values(m.icons)) assert.ok(fs.existsSync(new URL('./extension/' + f, import.meta.url)));
});
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
