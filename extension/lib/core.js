/**
 * SnapTranscript core: caption parsing, formatting (TXT / Markdown / SRT), AI prompt,
 * and Pro license logic (Dodo live activation + offline ECDSA P-256 verification).
 * Pure functions, 100% local. Works in browsers and Node (tests).
 */
(function (global) {
  const LICENSE_PUB_JWK = {
    kty: "EC",
    crv: "P-256",
    x: "2_wjS62oWTCgNRIPuLOxA-OGiGqdQLa7fR7oulcgGc8",
    y: "6oobv41zGkBZiHrQQT0Yo9qU_7VPM28ZoJTQcEDX0Vw",
  };
  const DODO_API_BASE = "https://live.dodopayments.com";
  const PRO_CHECKOUT_URL = "https://swarajt2.github.io/snaptranscript/#pricing";
  const KEY_PREFIX = "ST1";

  // ---------- parsing ----------
  const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  function decodeEntities(s) {
    return String(s == null ? "" : s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === "#") {
        const cp = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        try { return String.fromCodePoint(cp); } catch { return m; }
      }
      const v = NAMED[e.toLowerCase()];
      return v !== undefined ? v : m;
    });
  }

  function cleanSegText(s) {
    return decodeEntities(String(s).replace(/<[^>]+>/g, ""))
      .replace(/\u200b/g, "")
      .replace(/\s*\n\s*/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim();
  }

  function attr(str, name) {
    const m = new RegExp(`\\b${name}="([^"]*)"`).exec(str);
    return m ? m[1] : null;
  }

  /** Parse YouTube timedtext XML: <transcript><text start dur>..</text> or srv3 <timedtext><body><p t d>..</p> */
  function parseCaptionXml(xml) {
    const out = [];
    const src = String(xml || "");
    let m;
    if (/<p\s[^>]*\bt="/.test(src)) {
      const re = /<p\s([^>]*)>([\s\S]*?)<\/p>/g;
      while ((m = re.exec(src)) !== null) {
        const t = attr(m[1], "t");
        if (t === null) continue;
        const d = attr(m[1], "d");
        const text = cleanSegText(m[2]);
        if (text) out.push({ start: Number(t) / 1000, dur: d ? Number(d) / 1000 : 0, text });
      }
    } else {
      const re = /<text\s([^>]*)>([\s\S]*?)<\/text>/g;
      while ((m = re.exec(src)) !== null) {
        const s = attr(m[1], "start");
        if (s === null) continue;
        const d = attr(m[1], "dur");
        const text = cleanSegText(m[2]);
        if (text) out.push({ start: Number(s), dur: d ? Number(d) : 0, text });
      }
    }
    return normalizeSegments(out);
  }

  /** Parse YouTube json3 caption format. */
  function parseCaptionJson3(input) {
    let data = input;
    if (typeof input === "string") {
      try { data = JSON.parse(input); } catch { return []; }
    }
    const out = [];
    for (const ev of (data && data.events) || []) {
      if (!ev.segs) continue;
      const text = cleanSegText(ev.segs.map((s) => s.utf8 || "").join(""));
      if (!text) continue;
      out.push({ start: (ev.tStartMs || 0) / 1000, dur: (ev.dDurationMs || 0) / 1000, text });
    }
    return normalizeSegments(out);
  }

  /** Parse "1:23" / "01:02:03" timestamps (DOM transcript panel). */
  function parseClock(str) {
    const parts = String(str || "").trim().split(":").map(Number);
    if (!parts.length || parts.some((n) => !Number.isFinite(n))) return null;
    return parts.reduce((acc, n) => acc * 60 + n, 0);
  }

  function normalizeSegments(segs) {
    const sorted = segs.slice().sort((a, b) => a.start - b.start);
    // fill missing durations from next start
    for (let i = 0; i < sorted.length; i++) {
      if (!sorted[i].dur && sorted[i + 1]) sorted[i].dur = Math.max(0, sorted[i + 1].start - sorted[i].start);
      if (!sorted[i].dur) sorted[i].dur = 2;
    }
    return sorted;
  }

  /** Pick caption tracks from a ytInitialPlayerResponse-like object. */
  function extractTracks(playerResponse) {
    const list =
      (playerResponse &&
        playerResponse.captions &&
        playerResponse.captions.playerCaptionsTracklistRenderer &&
        playerResponse.captions.playerCaptionsTracklistRenderer.captionTracks) ||
      [];
    return list
      .filter((t) => t && t.baseUrl)
      .map((t) => ({
        url: t.baseUrl,
        lang: t.languageCode || "und",
        name: (t.name && (t.name.simpleText || (t.name.runs || []).map((r) => r.text).join(""))) || t.languageCode || "Captions",
        auto: t.kind === "asr",
      }));
  }

  function extractVideoMeta(playerResponse) {
    const v = (playerResponse && playerResponse.videoDetails) || {};
    return {
      videoId: v.videoId || "",
      title: v.title || "",
      channel: v.author || "",
      lengthSeconds: Number(v.lengthSeconds || 0),
    };
  }

  /** Pull the ytInitialPlayerResponse JSON object out of raw HTML / script text. */
  function parsePlayerResponseFromHtml(html) {
    const src = String(html || "");
    const marker = "ytInitialPlayerResponse";
    let idx = src.indexOf(marker);
    while (idx !== -1) {
      const eq = src.indexOf("=", idx);
      const brace = eq === -1 ? -1 : src.indexOf("{", eq);
      if (brace !== -1 && brace - eq < 6) {
        let depth = 0, inStr = false, esc = false;
        for (let i = brace; i < src.length; i++) {
          const c = src[i];
          if (inStr) {
            if (esc) esc = false;
            else if (c === "\\") esc = true;
            else if (c === '"') inStr = false;
          } else if (c === '"') inStr = true;
          else if (c === "{") depth++;
          else if (c === "}") {
            depth--;
            if (depth === 0) {
              try { return JSON.parse(src.slice(brace, i + 1)); } catch { break; }
            }
          }
        }
      }
      idx = src.indexOf(marker, idx + marker.length);
    }
    return null;
  }

  // ---------- formatting ----------
  const pad = (n, w = 2) => String(n).padStart(w, "0");

  function fmtClock(sec) {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
  }

  function fmtSrtTime(sec) {
    const total = Math.max(0, Math.round(sec * 1000));
    const h = Math.floor(total / 3600000), m = Math.floor((total % 3600000) / 60000);
    const s = Math.floor((total % 60000) / 1000), ms = total % 1000;
    return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
  }

  function filterSegments(segs, query) {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return segs;
    return segs.filter((s) => s.text.toLowerCase().includes(q));
  }

  function videoUrl(videoId, sec) {
    const base = `https://www.youtube.com/watch?v=${videoId}`;
    return sec === undefined ? base : `${base}&t=${Math.floor(sec)}s`;
  }

  function toCleanText(segs) {
    // join into paragraphs of ~6 segments for readability, de-duplicating consecutive repeats
    const lines = [];
    let prev = "";
    for (const s of segs) {
      if (s.text === prev) continue;
      lines.push(s.text);
      prev = s.text;
    }
    return lines.join(" ").replace(/\s{2,}/g, " ").trim();
  }

  function toTimestampedMarkdown(segs, meta) {
    const head = meta && meta.title ? `# ${meta.title}\n\n` : "";
    return head + segs.map((s) => `**[${fmtClock(s.start)}]** ${s.text}`).join("\n") + "\n";
  }

  function yamlStr(v) {
    return JSON.stringify(String(v == null ? "" : v));
  }

  function toProMarkdown(segs, meta) {
    const m = meta || {};
    const fm = [
      "---",
      `title: ${yamlStr(m.title)}`,
      `channel: ${yamlStr(m.channel)}`,
      `url: ${yamlStr(m.videoId ? videoUrl(m.videoId) : "")}`,
      `video_id: ${yamlStr(m.videoId)}`,
      `language: ${yamlStr(m.lang || "")}`,
      `segments: ${segs.length}`,
      `exported: ${yamlStr(m.exportedAt || new Date().toISOString())}`,
      `tags: [youtube, transcript]`,
      "---",
      "",
      `# ${m.title || "YouTube Transcript"}`,
      "",
    ];
    const body = segs.map((s) =>
      m.videoId ? `[${fmtClock(s.start)}](${videoUrl(m.videoId, s.start)}) ${s.text}` : `[${fmtClock(s.start)}] ${s.text}`
    );
    return fm.join("\n") + body.join("\n\n") + "\n";
  }

  function toSRT(segs) {
    return (
      segs
        .map((s, i) => {
          let end = s.start + (s.dur || 2);
          const next = segs[i + 1];
          if (next && end > next.start && next.start > s.start) end = next.start;
          return `${i + 1}\n${fmtSrtTime(s.start)} --> ${fmtSrtTime(end)}\n${s.text}\n`;
        })
        .join("\n")
    );
  }

  function toAiPrompt(segs, meta) {
    const m = meta || {};
    return [
      "You are an expert note-taker. Summarize the YouTube video transcript below.",
      "",
      `Title: ${m.title || "(unknown)"}`,
      `Channel: ${m.channel || "(unknown)"}`,
      m.videoId ? `URL: ${videoUrl(m.videoId)}` : "",
      "",
      "Return:",
      "1. A 2-sentence TL;DR",
      "2. 5-8 key takeaways as bullets",
      "3. Chapters with approximate timestamps [m:ss]",
      "4. Any action items, tools, or links mentioned",
      "",
      "Transcript:",
      segs.map((s) => `[${fmtClock(s.start)}] ${s.text}`).join("\n"),
    ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n");
  }

  function safeFilename(title, ext) {
    const base = String(title || "transcript")
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80) || "transcript";
    return `${base}.${ext}`;
  }

  // ---------- license ----------
  function b64UrlToBytes(str) {
    const padding = "=".repeat((4 - (str.length % 4)) % 4);
    const bin = atob((str + padding).replace(/-/g, "+").replace(/_/g, "/"));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function verifyOfflineKey(rawKey, pubJwk) {
    const key = String(rawKey || "").trim();
    const parts = key.split(".");
    if (parts.length !== 3 || parts[0] !== KEY_PREFIX) return { valid: false, plan: "free", reason: "invalid_format" };
    try {
      const pub = await crypto.subtle.importKey("jwk", pubJwk || LICENSE_PUB_JWK, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
      const ok = await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        pub,
        b64UrlToBytes(parts[2]),
        new TextEncoder().encode(`${KEY_PREFIX}.${parts[1]}`)
      );
      if (!ok) return { valid: false, plan: "free", reason: "bad_signature" };
      const payload = JSON.parse(new TextDecoder().decode(b64UrlToBytes(parts[1])));
      if (payload.exp && Date.now() > Number(payload.exp)) return { valid: false, plan: "free", reason: "expired" };
      return { valid: true, plan: payload.plan || "pro", email: payload.email || null, mode: "offline" };
    } catch {
      return { valid: false, plan: "free", reason: "verify_error" };
    }
  }

  async function activateLicense(rawKey, fetchImpl) {
    const key = String(rawKey || "").trim();
    if (!key) return { valid: false, plan: "free", reason: "empty" };
    if (key.startsWith(KEY_PREFIX + ".")) return verifyOfflineKey(key);
    const f = fetchImpl || (typeof fetch !== "undefined" ? fetch : null);
    if (!f) return { valid: false, plan: "free", reason: "no_network" };
    try {
      const res = await f(`${DODO_API_BASE}/licenses/activate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ license_key: key, name: "SnapTranscript Browser" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { valid: false, plan: "free", reason: data.message || `HTTP ${res.status}` };
      return { valid: true, plan: "pro", mode: "dodo", activationId: data.id || data.license_key_instance_id || "active", email: data.customer_email || null };
    } catch {
      return { valid: false, plan: "free", reason: "network_error" };
    }
  }

  const api = {
    PRO_CHECKOUT_URL, KEY_PREFIX, LICENSE_PUB_JWK,
    decodeEntities, parseCaptionXml, parseCaptionJson3, parseClock, extractTracks, extractVideoMeta,
    parsePlayerResponseFromHtml, fmtClock, fmtSrtTime, filterSegments, videoUrl,
    toCleanText, toTimestampedMarkdown, toProMarkdown, toSRT, toAiPrompt, safeFilename,
    verifyOfflineKey, activateLicense, normalizeSegments,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.SnapTranscriptCore = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
