(function () {
  const api = typeof browser !== "undefined" ? browser : chrome;
  const Core = window.SnapTranscriptCore;
  const $ = (id) => document.getElementById(id);
  const state = { data: null, pro: false, lang: "" };

  const store = {
    get: (k) => api.storage.local.get(k),
    set: (o) => api.storage.local.set(o),
  };

  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    setTimeout(() => t.classList.add("hidden"), 1600);
  }

  function visible() {
    return Core.filterSegments(state.data.segments, $("filter").value);
  }
  function metaNow() {
    return { ...state.data.meta, exportedAt: new Date().toISOString() };
  }

  async function copy(text, label) {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const ta = document.createElement("textarea");
      ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove();
    }
    toast(label + " copied");
  }

  function download(text, ext, mime) {
    const url = URL.createObjectURL(new Blob([text], { type: mime + ";charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = Core.safeFilename(state.data.meta.title, ext);
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function needPro() {
    if (state.pro) return false;
    selectTab("pro");
    $("lic-msg").textContent = "This feature is part of Pro ($14 lifetime).";
    return true;
  }

  function renderPreview() {
    const segs = visible();
    const box = $("preview");
    box.textContent = "";
    for (const s of segs.slice(0, 200)) {
      const d = document.createElement("div");
      const b = document.createElement("b");
      b.textContent = Core.fmtClock(s.start);
      d.append(b, document.createTextNode(s.text));
      box.appendChild(d);
    }
    $("vcount").textContent = state.data.segments.length + (segs.length !== state.data.segments.length ? ` (${segs.length} shown)` : "");
  }

  function selectTab(name) {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
    document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === "tab-" + name));
    if (name === "library") renderLibrary();
  }

  async function renderLibrary() {
    const list = $("lib-list");
    list.textContent = "";
    $("lib-locked").classList.toggle("hidden", state.pro);
    if (!state.pro) return;
    const { library = [] } = await store.get("library");
    if (!library.length) { list.textContent = "No saved transcripts yet."; return; }
    for (const item of library) {
      const row = document.createElement("div");
      row.className = "lib-item";
      const name = document.createElement("span");
      name.textContent = item.meta.title || item.meta.videoId;
      const md = document.createElement("button");
      md.textContent = ".md";
      md.onclick = () => { state.data = { meta: item.meta, segments: item.segments }; download(Core.toProMarkdown(item.segments, item.meta), "md", "text/markdown"); };
      const del = document.createElement("button");
      del.textContent = "✕"; del.className = "ghost";
      del.onclick = async () => {
        const cur = (await store.get("library")).library || [];
        await store.set({ library: cur.filter((x) => x.meta.videoId !== item.meta.videoId) });
        renderLibrary();
      };
      row.append(name, md, del);
      list.appendChild(row);
    }
  }

  function applyPlan() {
    $("plan-pill").textContent = state.pro ? "PRO" : "FREE";
    $("plan-pill").classList.toggle("pro", state.pro);
    document.body.classList.toggle("pro-unlocked", state.pro);
  }

  async function loadPlan() {
    const { licenseKey = "" } = await store.get("licenseKey");
    state.pro = false;
    if (licenseKey) {
      if (licenseKey.startsWith(Core.KEY_PREFIX + ".")) state.pro = (await Core.verifyOfflineKey(licenseKey)).valid;
      else { const { dodoActivation } = await store.get("dodoActivation"); state.pro = !!(dodoActivation && dodoActivation.key === licenseKey); }
      $("key").value = licenseKey;
    }
    applyPlan();
  }

  async function loadTranscript(lang) {
    $("status").textContent = "Loading transcript…";
    let res;
    try {
      const [tab] = await api.tabs.query({ active: true, currentWindow: true });
      if (!tab || !/^https:\/\/www\.youtube\.com\/watch/.test(tab.url || "")) {
        res = { ok: false, error: "Open a YouTube video page, then click SnapTranscript." };
      } else {
        res = await api.tabs.sendMessage(tab.id, { type: "snap:load", lang });
      }
    } catch (e) {
      res = { ok: false, error: "Reload the YouTube tab, then try again." };
    }
    if (!res || !res.ok) {
      $("ui").classList.add("hidden");
      $("error").classList.remove("hidden");
      $("error").textContent = (res && res.error) || "Could not read transcript.";
      $("status").textContent = "No transcript";
      return;
    }
    state.data = res;
    $("error").classList.add("hidden");
    $("ui").classList.remove("hidden");
    $("status").textContent = "Transcript ready";
    $("vtitle").textContent = res.meta.title;
    $("vchannel").textContent = res.meta.channel || "YouTube";
    const sel = $("lang");
    sel.textContent = "";
    const tracks = res.tracks.length ? res.tracks : [{ lang: res.meta.lang, name: "Page transcript", auto: false }];
    for (const t of tracks) {
      const o = document.createElement("option");
      o.value = t.lang;
      o.textContent = t.name + (t.auto && !/auto/i.test(t.name) ? " (auto)" : "");
      o.selected = t.lang === res.meta.lang;
      sel.appendChild(o);
    }
    renderPreview();
  }

  async function init() {
    document.querySelectorAll(".tab").forEach((t) => (t.onclick = () => selectTab(t.dataset.tab)));
    $("upgrade").href = Core.PRO_CHECKOUT_URL;
    await loadPlan();
    $("filter").oninput = () => state.data && renderPreview();
    $("lang").onchange = () => loadTranscript($("lang").value);
    $("copy-text").onclick = () => copy(Core.toCleanText(visible()), "Text");
    $("copy-md").onclick = () => copy(Core.toTimestampedMarkdown(visible(), state.data.meta), "Markdown");
    $("dl-txt").onclick = () => download(Core.toCleanText(visible()), "txt", "text/plain");
    $("dl-md").onclick = () => { if (!needPro()) download(Core.toProMarkdown(visible(), metaNow()), "md", "text/markdown"); };
    $("dl-srt").onclick = () => { if (!needPro()) download(Core.toSRT(visible()), "srt", "application/x-subrip"); };
    $("copy-ai").onclick = () => { if (!needPro()) copy(Core.toAiPrompt(visible(), state.data.meta), "AI prompt"); };
    $("save-lib").onclick = async () => {
      if (needPro()) return;
      const { library = [] } = await store.get("library");
      const rest = library.filter((x) => x.meta.videoId !== state.data.meta.videoId);
      rest.unshift({ meta: state.data.meta, segments: state.data.segments, savedAt: Date.now() });
      await store.set({ library: rest.slice(0, 200) });
      toast("Saved to library");
    };
    $("activate").onclick = async () => {
      const key = $("key").value.trim();
      $("lic-msg").textContent = "Checking…";
      const r = await Core.activateLicense(key);
      if (r.valid) {
        await store.set({ licenseKey: key, dodoActivation: r.mode === "dodo" ? { key, id: r.activationId, at: Date.now() } : null });
        $("lic-msg").textContent = "Pro unlocked. Thank you!";
        await loadPlan();
      } else $("lic-msg").textContent = "Activation failed: " + r.reason;
    };
    $("deactivate").onclick = async () => {
      await store.set({ licenseKey: "", dodoActivation: null });
      $("key").value = "";
      $("lic-msg").textContent = "License removed from this browser.";
      await loadPlan();
    };
    loadTranscript();
  }
  init();
})();
