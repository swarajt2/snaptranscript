/* SnapTranscript content script — reads caption data from the YouTube watch page, locally. */
(function () {
  const api = typeof browser !== "undefined" ? browser : chrome;
  const Core = window.SnapTranscriptCore;

  function currentVideoId() {
    return new URL(location.href).searchParams.get("v") || "";
  }

  function fromPageGlobal() {
    try {
      const pr = window.wrappedJSObject && window.wrappedJSObject.ytInitialPlayerResponse;
      if (pr) return JSON.parse(JSON.stringify(pr));
    } catch (e) {}
    return null;
  }

  function fromInlineScripts() {
    for (const s of document.querySelectorAll("script")) {
      const t = s.textContent || "";
      if (t.includes("ytInitialPlayerResponse")) {
        const pr = Core.parsePlayerResponseFromHtml(t);
        if (pr) return pr;
      }
    }
    return null;
  }

  async function fromFetchedPage(vid) {
    const res = await fetch(`/watch?v=${encodeURIComponent(vid)}`, { credentials: "same-origin" });
    return Core.parsePlayerResponseFromHtml(await res.text());
  }

  async function getPlayerResponse() {
    const vid = currentVideoId();
    for (const get of [fromPageGlobal, fromInlineScripts]) {
      const pr = get();
      if (pr && pr.videoDetails && pr.videoDetails.videoId === vid) return pr;
    }
    try {
      const pr = await fromFetchedPage(vid);
      if (pr && pr.videoDetails && pr.videoDetails.videoId === vid) return pr;
    } catch (e) {}
    return null;
  }

  async function fetchTrack(url) {
    const u = new URL(url, location.origin);
    for (const fmt of ["json3", ""]) {
      if (fmt) u.searchParams.set("fmt", fmt); else u.searchParams.delete("fmt");
      try {
        const res = await fetch(u.toString(), { credentials: "same-origin" });
        const text = await res.text();
        if (!text) continue;
        const segs = fmt ? Core.parseCaptionJson3(text) : Core.parseCaptionXml(text);
        if (segs.length) return segs;
      } catch (e) {}
    }
    return [];
  }

  // Fallback: read the on-page transcript panel (opens it if needed).
  async function fromDomPanel() {
    const read = () =>
      Array.from(document.querySelectorAll("ytd-transcript-segment-renderer")).map((el) => {
        const ts = el.querySelector(".segment-timestamp");
        const tx = el.querySelector(".segment-text, yt-formatted-string.segment-text");
        return { start: Core.parseClock(ts && ts.textContent), text: ((tx && tx.textContent) || "").replace(/\s+/g, " ").trim() };
      }).filter((s) => s.start !== null && s.text);
    let segs = read();
    if (!segs.length) {
      const btn = Array.from(document.querySelectorAll("button, ytd-button-renderer button")).find((b) =>
        /show transcript/i.test((b.getAttribute("aria-label") || "") + " " + (b.textContent || ""))
      );
      if (btn) {
        btn.click();
        for (let i = 0; i < 20 && !segs.length; i++) {
          await new Promise((r) => setTimeout(r, 300));
          segs = read();
        }
      }
    }
    return Core.normalizeSegments(segs);
  }

  async function load(langCode) {
    const vid = currentVideoId();
    if (!vid) return { ok: false, error: "Open a YouTube video (watch page) first." };
    const pr = await getPlayerResponse();
    const meta = pr ? Core.extractVideoMeta(pr) : { videoId: vid, title: document.title.replace(/ - YouTube$/, ""), channel: "" };
    const tracks = pr ? Core.extractTracks(pr) : [];
    let segs = [], lang = "";
    if (tracks.length) {
      const track = tracks.find((t) => t.lang === langCode) || tracks.find((t) => !t.auto) || tracks[0];
      segs = await fetchTrack(track.url);
      lang = track.lang;
    }
    let source = "captions";
    if (!segs.length) {
      segs = await fromDomPanel();
      source = "panel";
      lang = lang || "page";
    }
    if (!segs.length) return { ok: false, error: "No transcript available for this video.", meta, tracks };
    return { ok: true, meta: { ...meta, lang }, tracks: tracks.map(({ lang, name, auto }) => ({ lang, name, auto })), segments: segs, source };
  }

  api.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "snap:load") return load(msg.lang).catch((e) => ({ ok: false, error: String(e && e.message || e) }));
    return undefined;
  });
})();
