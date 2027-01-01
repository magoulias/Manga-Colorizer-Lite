const $ = (id) => document.getElementById(id);
let kind = "Cloud", ok = false;

const probe = async (url) => {
  try {
    const r = await fetch(new URL("/", url), { headers: { "ngrok-skip-browser-warning": "1" }, cache: "no-store", signal: AbortSignal.timeout(6000) });
    return r.ok && (await r.text()).includes("Up and Running");
  } catch { return false; }
};
const step = (n) => {
  document.body.dataset.step = n;
  document.querySelectorAll(".rail li").forEach((li) => li.classList.toggle("on", +li.dataset.step <= n));
  ["s1", "s2", "s3"].forEach((id, i) => ($(id).hidden = i + 1 !== n));
};

document.querySelectorAll(".card").forEach((c) => (c.onclick = () => {
  kind = c.dataset.kind;
  document.querySelectorAll(".card").forEach((x) => x.setAttribute("aria-checked", x === c));
  document.querySelectorAll(".how").forEach((h) => (h.hidden = h.dataset.for !== kind));
}));
document.querySelectorAll("[data-copy]").forEach((b) => (b.onclick = async () => {
  await navigator.clipboard.writeText(b.previousElementSibling.textContent);
  b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1500);
}));

async function test() {
  const url = $("url").value.trim(), r = $("result");
  ok = false; $("next1").disabled = true;
  if (!/^https?:\/\//.test(url)) { r.dataset.state = "bad"; r.textContent = "Enter a full address starting with http:// or https://"; return; }
  r.dataset.state = "idle"; r.textContent = "Testing…";
  ok = await probe(url);
  document.body.dataset.ok = ok ? 1 : 0;
  r.dataset.state = ok ? "ok" : "bad";
  r.textContent = ok ? "Connected. Server is up and running." : "Can't reach it yet. Is the notebook or server running? Give it a minute and test again.";
  $("next1").disabled = !ok;
}
$("test").onclick = test;
$("url").onkeydown = (e) => e.key === "Enter" && test();
$("url").onpaste = () => setTimeout(() => { if (/^https?:\/\//.test($("url").value.trim())) test(); }, 30);
$("paste-url").onclick = async () => {
  try {
    const text = (await navigator.clipboard.readText()).trim();
    if (text) { $("url").value = text; $("url").focus(); if (/^https?:\/\//.test(text)) test(); }
  } catch { $("url").focus(); }
};
$("clear-url").onclick = () => {
  $("url").value = ""; $("url").focus();
  ok = false; $("next1").disabled = true;
  $("result").dataset.state = "idle"; $("result").textContent = "Waiting for a server…";
};
browser.storage.local.get("apiURL").then(({ apiURL }) => { if (apiURL && !$("url").value) $("url").value = apiURL; });

$("next1").onclick = async () => {
  const { profiles = [] } = await browser.storage.local.get("profiles"), url = $("url").value.trim();
  let i = profiles.findIndex((p) => p.name === kind);
  if (i < 0) i = profiles.findIndex((p) => !p.url);          // reuse an empty slot first
  if (i < 0) { profiles.push({ name: kind, url }); i = profiles.length - 1; } else profiles[i] = { name: kind, url };
  await browser.storage.local.set({ profiles, active: i, apiURL: url });
  step(2);
};
$("next2").onclick = () => step(3);
$("done").onclick = () => window.close();
