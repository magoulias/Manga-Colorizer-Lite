const $ = (id) => document.getElementById(id);
const QUALITY = {  // upscale x2 is broken upstream, so only x4 is used
  fast:     { denoise: false, upscale: false, upscaleFactor: "4", hint: "Colors only. Quickest, about 2 s a page." },
  balanced: { denoise: true,  upscale: false, upscaleFactor: "4", hint: "Colors plus cleanup of scan noise. Best everyday pick." },
  best:     { denoise: true,  upscale: true,  upscaleFactor: "4", hint: "Adds 4x upscaling. Sharpest, about 4 s a page." },
};
const FLAGS = ["colorize", "denoise", "cache", "showColorized", "showOriginal"];
const NUMS = { fetches: "maxActiveFetches", sigma: "denoiseSigma", tolerance: "colorTolerance" };

let S = {};      // everything we persist
let tabHost = "";

const save = (patch) => { Object.assign(S, patch); return browser.storage.local.set(patch); };
const active = () => S.profiles[S.active];
const send = async (msg) => {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  return browser.tabs.sendMessage(tab.id, msg);
};

// ---- server status ----
const probe = async (url) => {
  const t0 = performance.now();
  try {
    const r = await fetch(new URL("/", url), { headers: { "ngrok-skip-browser-warning": "1" }, cache: "no-store", signal: AbortSignal.timeout(6000) });
    return (r.ok && (await r.text()).includes("Up and Running")) ? Math.round(performance.now() - t0) : -1;
  } catch { return -1; }
};
const health = [];  // per-profile: undefined | ms | -1
async function probeAll() {
  await Promise.all(S.profiles.map(async (p, i) => { health[i] = p.url ? await probe(p.url) : undefined; }));
  // auto-switch: active server is down but another one answers
  if (S.autoServer && health[S.active] === -1) {
    const i = health.findIndex((ms) => ms >= 0);
    if (i >= 0) { S.active = i; await save({ active: i, apiURL: S.profiles[i].url }); }
  }
  renderServers(); ping();
}
let pingSeq = 0;
async function ping() {
  const seq = ++pingSeq, url = active().url.trim();
  const el = $("status"), set = (state, text) => { if (seq === pingSeq) { el.dataset.state = state; el.lastElementChild.textContent = text; } };
  if (!url) { document.body.dataset.conn = "idle"; $("why").hidden = true; return set("idle", "Not connected"); }
  document.body.dataset.conn = "busy"; set("busy", "Checking…");
  const ms = await probe(url);
  set(ms >= 0 ? "ok" : "bad", ms >= 0 ? `Connected · ${ms} ms` : "Offline");
  if (seq === pingSeq) {
    document.body.dataset.conn = ms >= 0 ? "ok" : "bad";
    $("why").hidden = ms >= 0;
    $("nbbox").hidden = ms >= 0 || !/ngrok/.test(url);
    $("why").textContent = /ngrok/.test(url) ? "Is your Kaggle notebook running? Open it and press Run All."
      : /ts\.net|^https?:\/\/100\./.test(url) ? "Is the PC on, running the server, with Tailscale connected here too?"
      : "Check the address and that the server is running.";
  }
}

// ---- rendering ----
function renderServers() {
  $("chips").replaceChildren(...S.profiles.map((p, i) => {
    const b = document.createElement("button");
    b.className = "chip";
    const dot = Object.assign(document.createElement("i"), { }); dot.dataset.s = health[i] === undefined ? "" : health[i] >= 0 ? "ok" : "bad";
    b.append(dot, p.name || `Server ${i + 1}`);
    b.setAttribute("aria-pressed", i === S.active);
    b.onclick = () => { save({ active: i, apiURL: p.url }); renderServers(); ping(); };
    return b;
  }).concat(Object.assign(document.createElement("button"), {
    className: "chip", textContent: "+", title: "Add a server", ariaLabel: "Add a server",
    onclick: () => { S.profiles.push({ name: `Server ${S.profiles.length + 1}`, url: "" }); save({ profiles: S.profiles, active: S.profiles.length - 1, apiURL: "" }); renderServers(); $("url").focus(); },
  })));
  if (document.activeElement !== $("url")) $("url").value = active().url;
  if (document.activeElement !== $("name")) $("name").value = active().name;
  $("clear-url").hidden = !$("url").value;
  $("remove").hidden = S.profiles.length < 2;
  $("welcome").hidden = S.profiles.some((p) => p.url);
}
function renderQuality() {
  document.querySelectorAll("#quality button").forEach((b) => b.setAttribute("aria-checked", b.dataset.q === S.quality));
  $("quality").style.setProperty("--i", Object.keys(QUALITY).indexOf(S.quality));
  $("quality-hint").textContent = QUALITY[S.quality].hint;
}

// ---- init ----
(async () => {
  const r = await browser.storage.local.get(null);
  const upscaleQ = r.upscale === false ? (r.denoise === false ? "fast" : "balanced") : "best";  // new installs default to Best
  S = {
    profiles: r.profiles || [{ name: "Cloud", url: r.apiURL || "" }, { name: "Home", url: "" }],
    active: r.active ?? 0, quality: r.quality || upscaleQ,
    colorize: r.colorize ?? true, denoise: r.denoise ?? true, cache: r.cache ?? false,
    showColorized: r.showColorized ?? true, showOriginal: r.showOriginal ?? false,
    maxActiveFetches: r.maxActiveFetches || "3", denoiseSigma: r.denoiseSigma || "25", colorTolerance: r.colorTolerance || "30",
    websites: r.websites ?? "", autoServer: r.autoServer ?? true,
  };
  S.notebookURL = r.notebookURL || "";
  const openNb = () => browser.tabs.create({ url: S.notebookURL });
  const okNb = (u) => /^https:\/\/(www\.)?kaggle\.com\/code\//.test(u);
  $("open").onclick = () => { if (okNb(S.notebookURL)) return openNb(); $("nbrow").hidden = false; $("nb").focus(); };
  $("nb").onchange = () => { const u = $("nb").value.trim(); if (okNb(u)) { save({ notebookURL: u }); openNb(); } else $("nb").setCustomValidity("Paste a kaggle.com/code/… link"), $("nb").reportValidity(); };
  $("nb").oninput = () => $("nb").setCustomValidity("");
  $("guide").href = browser.runtime.getURL("welcome.html");
  FLAGS.forEach((k) => { $(k).checked = S[k]; $(k).onchange = () => { save({ [k]: $(k).checked }); if (k.startsWith("show")) send({ action: "toggleVisibility", showOriginal: S.showOriginal, showColorized: S.showColorized }).catch(() => {}); }; });
  Object.entries(NUMS).forEach(([id, k]) => { $(id).value = S[k]; $(id).onchange = () => save({ [k]: $(id).value.trim() }); });
  $("autoServer").checked = S.autoServer; $("autoServer").onchange = () => save({ autoServer: $("autoServer").checked });
  $("version").textContent = `Manga Colorizer Lite v${browser.runtime.getManifest().version}`;
  save({ apiURL: active().url, denoise: S.denoise, upscale: QUALITY[S.quality].upscale, upscaleFactor: "4" });
  renderServers(); renderQuality();

  let urlDebounce = null;
  const commitUrl = (probeNow = false) => {
    active().url = $("url").value.trim();
    $("clear-url").hidden = !$("url").value;
    save({ profiles: S.profiles, apiURL: active().url });
    clearTimeout(urlDebounce);
    if (probeNow) { health.length = 0; probeAll(); }
    else { urlDebounce = setTimeout(() => { health.length = 0; probeAll(); }, 500); }
  };
  $("url").oninput = () => commitUrl(false);
  $("url").onchange = () => commitUrl(true);
  $("url").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); commitUrl(true); } };
  $("clear-url").onclick = () => { $("url").value = ""; $("url").focus(); commitUrl(true); };
  $("name").oninput = () => { active().name = $("name").value.trim(); save({ profiles: S.profiles }); };
  $("name").onchange = () => { active().name = $("name").value.trim(); save({ profiles: S.profiles }); renderServers(); };
  $("remove").onclick = () => { S.profiles.splice(S.active, 1); const a = 0; save({ profiles: S.profiles, active: a, apiURL: S.profiles[a].url }); health.length = 0; renderServers(); probeAll(); };
  $("status").onclick = ping;
  const PORTABLE = ["profiles", "active", "websites", "quality", "autoServer", "colorize", "denoise", "cache", "maxActiveFetches", "denoiseSigma", "colorTolerance"];
  $("export").onclick = async () => {
    await navigator.clipboard.writeText(JSON.stringify(Object.fromEntries(PORTABLE.map((k) => [k, S[k]]))));
    $("export").textContent = "Copied to clipboard"; setTimeout(() => ($("export").textContent = "Export settings"), 1800);
  };
  $("import").onclick = () => { $("paste").hidden = $("apply").hidden = false; $("paste").focus(); };
  $("apply").onclick = async () => {
    try {
      const d = JSON.parse($("paste").value), q = QUALITY[d.quality] || QUALITY.balanced;
      if (!Array.isArray(d.profiles)) throw 0;
      await save({ ...Object.fromEntries(PORTABLE.filter((k) => k in d).map((k) => [k, d[k]])), upscale: q.upscale, upscaleFactor: "4", apiURL: (d.profiles[d.active ?? 0] || d.profiles[0]).url });
      location.reload();
    } catch { $("apply").textContent = "Not valid settings"; }
  };
  document.querySelectorAll("#quality button").forEach((b) => b.onclick = () => {
    const q = QUALITY[b.dataset.q];
    $("denoise").checked = q.denoise;
    save({ quality: b.dataset.q, denoise: q.denoise, upscale: q.upscale, upscaleFactor: "4" }); renderQuality();
  });

  // per-site whitelist: nothing runs on a site until it's switched on here (saved instantly)
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (tab?.url?.startsWith("http")) tabHost = new URL(tab.url).hostname;
  const list = () => S.websites.split(/[\n,\s]+/).filter(Boolean);
  const listed = () => list().some((e) => { const h = e.split("/")[0]; return tabHost === h || tabHost.endsWith("." + h); });
  const setSites = (arr) => { S.websites = arr.join("\n"); save({ websites: S.websites }); renderSites(); };
  function renderSites() {
    const on = listed();
    $("auto").checked = on; $("auto").disabled = !tabHost;
    $("host").textContent = tabHost || "Open a manga site first";
    $("site-hint").textContent = !tabHost ? "" : on ? "Pages here are colored automatically." : "Off. Nothing runs on this site.";
    $("run").disabled = $("force-run").disabled = !on;
    $("sites-empty").hidden = list().length > 0;
    $("sites").replaceChildren(...list().map((e) => {
      const li = document.createElement("li"), x = document.createElement("button");
      x.textContent = "×"; x.title = `Remove ${e}`; x.ariaLabel = `Remove ${e}`; x.onclick = () => setSites(list().filter((v) => v !== e));
      li.append(e, x); return li;
    }));
  }
  $("auto").onchange = () => setSites($("auto").checked ? [...list(), tabHost] : list().filter((e) => { const h = e.split("/")[0]; return !(tabHost === h || tabHost.endsWith("." + h)); }));
  renderSites();
  probeAll();

  $("run").onclick = async () => {
    if (!active().url) { $("url").focus(); return; }
    $("run").textContent = "Colorizing…"; $("run").dataset.busy = 1;
    await save({ apiURL: active().url, currentTab: true });
    setTimeout(() => send({ action: "runColorizer" }).catch(() => {}), 300);  // let the content script inject first
    setTimeout(() => { $("run").textContent = "Colorize this page"; delete $("run").dataset.busy; renderSites(); }, 2500);
  };
  $("force-run").onclick = () => {
    $("force-run").textContent = "Click an image on the page"; $("force-run").disabled = true;
    send({ action: "startSelectMode" }).catch(() => {});
  };
  browser.runtime.onMessage.addListener((m) => {
    if (m.action === "exitSelectMode") { $("force-run").textContent = "Pick an image"; renderSites(); }
  });
})();
