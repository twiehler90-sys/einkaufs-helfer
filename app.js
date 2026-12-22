const STORAGE_REPO = "eh_repo";
const STORAGE_TOKEN = "eh_token";
const STORAGE_COUNTRY = "eh_country";
const STORAGE_STRATEGY = "eh_strategy";
const STORAGE_MARK_DONE = "eh_mark_done";
const STORAGE_PICNIC_SAVED = "eh_picnic_saved";

const PROVIDER_NAMES = {
  picnic: "Picnic",
  aldi: "ALDI",
  flaschenpost: "Flaschenpost",
  flink: "Flink"
};

let state = {
  items: [],
  selected_provider: "picnic",
  cart_preview: { items: [], estimated_total_cents: 0 },
  cart_result: null,
  credentials_configured: {}
};

function getConfig() {
  return {
    repo: (localStorage.getItem(STORAGE_REPO) || "twiehler90-sys/einkaufs-helfer-backend").trim(),
    token: (localStorage.getItem(STORAGE_TOKEN) || "").trim(),
    country: localStorage.getItem(STORAGE_COUNTRY) || "DE",
    strategy: localStorage.getItem(STORAGE_STRATEGY) || "first",
    markDone: localStorage.getItem(STORAGE_MARK_DONE) === "true"
  };
}

const $ = (id) => document.getElementById(id);

// Was läuft gerade? null oder { title, kind }
let busy = null;
// Letzter Ladeversuch: "none" | "loading" | "ok" | "failed"
let loadPhase = "none";
let slowTimer = null;
let toastTimer = null;

/** Bleibender Hinweis oben. opts: { type: "info"|"error", details, action: { label, run } } */
function showBanner(msg, { type = "info", details = "", action = null } = {}) {
  $("bannerText").textContent = msg;
  $("bannerIcon").setAttribute("href", type === "error" ? "#i-alert" : "#i-info");
  $("bannerDetailText").textContent = details;
  $("bannerDetails").open = false;
  $("bannerDetails").classList.toggle("hidden", !details);
  const btn = $("bannerAction");
  btn.classList.toggle("hidden", !action);
  btn.textContent = action ? action.label : "";
  btn.onclick = action ? action.run : null;
  $("banner").className = `banner ${type}`;
  window.scrollTo({ top: 0 });
}

function hideBanner() {
  $("banner").classList.add("hidden");
}

/** Kurze Erfolgsmeldung, verschwindet von allein. */
function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 4000);
}

const ACTION_SETUP = { label: "Zu Familie & Logins", run: () => { hideBanner(); switchTab("tab-settings"); } };

/** Übersetzt technische Fehler in Alltagssprache. Das Original bleibt unter „Details“. */
function showError(err) {
  const details = err.details || "";
  if (err.code === "no-token") {
    showBanner("Dieses Handy ist noch nicht verbunden.", { type: "error", action: ACTION_SETUP });
  } else if (err.status === 401) {
    showBanner("Euer Familien-Schlüssel stimmt nicht oder ist abgelaufen. Bitte trage ihn neu ein.", { type: "error", details, action: ACTION_SETUP });
  } else if (err.status === 403) {
    showBanner("Das hat nicht geklappt. Prüfe bei GitHub, ob euer Schlüssel bei Actions, Contents und Secrets „Read and write“ hat.", { type: "error", details });
  } else if (err.status === 404) {
    showBanner("Euer Familien-Speicher wurde nicht gefunden. Prüfe bitte Schlüssel und Speicher-Name.", { type: "error", details, action: ACTION_SETUP });
  } else if (err.status) {
    showBanner("Das hat gerade nicht geklappt. Bitte versuche es gleich nochmal.", { type: "error", details });
  } else if (err instanceof TypeError) {
    showBanner("Keine Verbindung. Bist du online? Dann tippe oben rechts auf Neu laden.", { type: "error", details: err.message });
  } else {
    showBanner(err.message, { type: "error" });
  }
}

const BUSY_HINTS = {
  save: "Nur einen Moment.",
  auto: "Liste holen, suchen, Warenkorb füllen. Dauert meist etwa eine Minute."
};

/** kind: "sync" | "prepare" | "fill" | "auto" | "code" | "save" */
function startBusy(kind, title) {
  busy = { kind, title };
  hideBanner();
  $("busyTitle").textContent = title;
  $("busyHint").textContent = BUSY_HINTS[kind] || "Dauert meist 15–30 Sekunden.";
  $("busyCard").classList.remove("hidden");
  document.body.classList.add("is-busy");
  clearTimeout(slowTimer);
  slowTimer = setTimeout(() => {
    $("busyHint").textContent = "Dauert heute etwas länger. Du musst nichts tun.";
  }, kind === "auto" ? 90000 : 40000);
  window.scrollTo({ top: 0 });
  renderAll();
}

function endBusy() {
  busy = null;
  clearTimeout(slowTimer);
  $("busyCard").classList.add("hidden");
  document.body.classList.remove("is-busy");
  renderAll();
}

/** Führt eine Aktion aus und zeigt solange die Lade-Anzeige. Immer nur eine gleichzeitig. */
async function runBusy(kind, title, fn) {
  if (busy) return;
  startBusy(kind, title);
  let failure = null;
  try {
    await fn();
  } catch (err) {
    failure = err;
  }
  endBusy();
  if (failure) showError(failure);
}

/** Wartet Picnic auf einen Sicherheits-Code? */
function needsPicnicCode() {
  return ["code_required", "code_sent"].includes(state.picnic_auth?.status);
}

function renderStatusChip() {
  let chip = ["ok", "Synchronisiert"];
  if (busy) chip = ["busy", "Läuft gerade"];
  else if (!getConfig().token) chip = ["action", "Noch einrichten"];
  else if (loadPhase === "loading" || loadPhase === "none") chip = ["busy", "Lädt"];
  else if (loadPhase === "failed" || state.sync_error || needsPicnicCode()) chip = ["action", "Aktion nötig"];
  else if (!state.last_sync) chip = ["action", "Liste noch holen"];
  $("statusChip").dataset.state = chip[0];
  $("statusChipText").textContent = chip[1];
}

function formatPrice(cents) {
  if (!cents) return "";
  return (cents / 100).toFixed(2).replace(".", ",") + " €";
}

function formatTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  const time = date.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === new Date().toDateString()) return `heute, ${time}`;
  return `${date.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" })}, ${time}`;
}

/** options.auth = { repo, token } prüft einen Zugang, ohne ihn vorher zu speichern. */
async function ghFetch(path, options = {}) {
  const { auth, ...fetchOptions } = options;
  const { repo, token } = auth || getConfig();
  if (!token) throw Object.assign(new Error("Noch nicht verbunden."), { code: "no-token" });
  const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    ...fetchOptions,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(fetchOptions.headers || {})
    }
  });
  if (!res.ok) {
    const txt = await res.text();
    const details = `GitHub API Fehler (${res.status}): ${txt.slice(0, 180)}`;
    throw Object.assign(new Error(details), { status: res.status, details });
  }
  // Manche Antworten (z. B. 201/204 beim Speichern) haben keinen Inhalt
  const body = await res.text();
  return body ? JSON.parse(body) : null;
}

/** Lädt den Stand der Familie. Gibt true zurück, wenn es geklappt hat. */
async function loadState() {
  if (!getConfig().token) {
    loadPhase = "none";
    renderAll();
    return false;
  }
  loadPhase = "loading";
  renderAll();
  try {
    const fileData = await ghFetch("/contents/data/state.json?ref=main", {
      cache: "no-store"
    });
    const decoded = new TextDecoder().decode(
      Uint8Array.from(atob(fileData.content.replace(/\n/g, "")), (c) => c.charCodeAt(0))
    );
    state = JSON.parse(decoded);
    loadPhase = "ok";
    hideBanner();
    renderAll();
    showSyncError();
    showPicnicCodeHint();
    await storePicnicToken();
    return true;
  } catch (err) {
    loadPhase = "failed";
    renderAll();
    showError(err);
    return false;
  }
}

function showSyncError() {
  if (!state.sync_error) return;
  showBanner("Bring! konnte nicht gelesen werden. Prüfe bitte euren Bring!-Login.", {
    type: "error",
    details: String(state.sync_error),
    action: ACTION_SETUP
  });
}

function showPicnicCodeHint() {
  if (!needsPicnicCode() || state.sync_error || (state.selected_provider || "picnic") !== "picnic") return;
  if ($("tab-settings").classList.contains("active")) return; // dort steht die Karte schon
  showBanner("Picnic möchte einen Sicherheits-Code von dir.", {
    type: "error",
    action: { label: "Code eingeben", run: ACTION_SETUP.run }
  });
}

/**
 * Startet eine Aktion und wartet auf das Ende.
 * Gibt "success", "failed" oder "slow" zurück.
 */
async function triggerWorkflowAndWait(workflowFile, inputs = {}, maxPolls = 36) {
  const runsPath = `/actions/workflows/${workflowFile}/runs?event=workflow_dispatch&per_page=5`;
  // Neuen Lauf an der Nummer erkennen, nicht an der Uhrzeit: Handy-Uhren gehen oft falsch
  const before = await ghFetch(runsPath, { cache: "no-store" });
  const lastId = Math.max(0, ...(before.workflow_runs || []).map((r) => r.id));
  await ghFetch(`/actions/workflows/${workflowFile}/dispatches`, {
    method: "POST",
    body: JSON.stringify({ ref: "main", inputs })
  });

  for (let i = 0; i < maxPolls; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    let runs;
    try {
      runs = await ghFetch(runsPath, { cache: "no-store" });
    } catch (err) {
      // Funkloch oder Bildschirm aus: Die Aktion läuft weiter, also weiter warten
      if (err instanceof TypeError || err.status >= 500) continue;
      throw err;
    }
    // Der älteste neue Lauf ist unserer
    const own = (runs.workflow_runs || []).filter((r) => r.id > lastId).pop();
    if (!own || own.status !== "completed") continue;
    const loaded = await loadState();
    if (own.conclusion === "success") return loaded ? "success" : "failed";
    showBanner("Das hat leider nicht geklappt. Bitte versuche es nochmal.", {
      type: "error",
      details: `${workflowFile}: ${own.conclusion}`
    });
    return "failed";
  }
  showBanner("Dauert heute etwas länger. Bitte nicht nochmal starten, sondern in einer Minute oben rechts auf Neu laden tippen.");
  return "slow";
}

function renderAll() {
  const items = state.items || [];
  $("syncStatusText").textContent = state.last_sync ? `Stand: ${formatTime(state.last_sync)}` : "";
  $("activeListName").textContent = state.active_list?.name || "Bring! Liste";
  $("itemCountText").textContent = `${items.length} Artikel`;
  $("btnSyncBring").disabled = Boolean(busy);
  $("btnRefresh").disabled = Boolean(busy);
  document.querySelectorAll("[data-save-cred]").forEach((btn) => { btn.disabled = Boolean(busy); });

  // Provider selection
  const provider = state.selected_provider || "picnic";
  document.querySelectorAll(".provider-card").forEach((btn) => {
    const active = btn.dataset.provider === provider;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });

  renderStatusChip();
  renderConnection();
  renderBringItems();
  renderCartPreview();
  renderCartResult();
  renderCredBadges();
  renderTwoFactor();
}

function renderTwoFactor() {
  const auth = state.picnic_auth || {};
  const sent = auth.status === "code_sent";
  $("twoFactorCard").classList.toggle("hidden", !needsPicnicCode());
  $("twoFactorRequest").classList.toggle("hidden", sent);
  $("twoFactorVerify").classList.toggle("hidden", !sent);
  $("twoFactorText").textContent = sent || auth.error
    ? auth.message || ""
    : "Picnic möchte kurz prüfen, dass du es bist. Danach merkt sich die App die Anmeldung.";
  $("twoFactorText").className = auth.error ? "problem-text" : "muted";
  $("btnVerifyTwoFactor").disabled = Boolean(busy);
  document.querySelectorAll("[data-2fa-channel]").forEach((btn) => { btn.disabled = Boolean(busy); });
}

function renderConnection() {
  const { token, repo } = getConfig();
  const [owner, repoName] = repo.split("/");
  $("setupCard").classList.toggle("hidden", Boolean(token));
  document.querySelectorAll("[data-needs-token]").forEach((el) => el.classList.toggle("hidden", !token));
  document.querySelectorAll("[data-repo-owner]").forEach((el) => { el.textContent = owner; });
  document.querySelectorAll("[data-repo-name]").forEach((el) => { el.textContent = repoName; });
  $("lnkCreateToken").href = tokenPageUrl(owner);
  $("lnkRenewToken").href = tokenPageUrl(owner);
  $("installCard").classList.toggle("hidden", isInstalled());
  $("setupInstallFirst").classList.toggle("hidden", isInstalled() || PLATFORM !== "ios");
  $("iosCarryOver").classList.toggle("hidden", !token);
  const connected = Boolean(token) && loadPhase === "ok";
  const badge = $("badge-connection");
  badge.textContent = connected ? "✓ Verbunden" : token && loadPhase === "loading" ? "Prüfe …" : "Noch offen";
  badge.className = `badge ${connected ? "badge-ok" : token && loadPhase === "loading" ? "badge-family" : "badge-open"}`;
  $("connectionText").textContent = connected
    ? "Alles bereit. Eure Liste lädt von allein."
    : "Trage einmal euren Familien-Schlüssel ein. Dann lädt die Liste von allein.";
}

const PLATFORM = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  ? "ios"
  : /android/i.test(navigator.userAgent) ? "android" : "other";

/** Läuft die Seite schon als App vom Startbildschirm? */
function isInstalled() {
  return navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
}

/** GitHub-Seite mit vorausgefülltem Namen, Ablauf und Rechten. Nur das Repo wählt man selbst. */
function tokenPageUrl(owner) {
  return `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({
    name: "Einkaufs-Helfer",
    description: "Zugang für die Familien-Einkaufs-App",
    target_name: owner,
    expires_in: "366",
    actions: "write",
    contents: "write",
    secrets: "write"
  })}`;
}

function decodeSetup(raw) {
  const { repo, token } = JSON.parse(atob(decodeURIComponent(raw)));
  return { repo: String(repo || getConfig().repo).trim(), token: String(token || "").trim() };
}

/** Nimmt einen Schlüssel oder einen Einladungs-Link (auch mitten in einer Nachricht) an. */
function parseAccess(input) {
  const link = input.match(/#setup=([^\s#]+)/);
  if (link) {
    try {
      return decodeSetup(link[1]);
    } catch {
      throw new Error("Der Einladungs-Link ist nicht vollständig. Kopiere ihn bitte nochmal ganz.");
    }
  }
  const token = input.replace(/\s/g, "");
  if (!token) throw new Error("Füge zuerst den Schlüssel oder den Einladungs-Link ein.");
  if (!/^(github_pat_|gh[a-z]_)/.test(token)) {
    throw new Error("Das ist kein GitHub-Schlüssel. Er beginnt immer mit „github_pat_“.");
  }
  return { repo: getConfig().repo, token };
}

/** Prüft einen Zugang gegen GitHub. Wirft eine verständliche Meldung, wenn etwas fehlt. */
async function checkAccess(auth) {
  const checks = {
    Contents: "/contents/data/state.json?ref=main",
    Actions: "/actions/workflows?per_page=1",
    Secrets: "/actions/secrets/public-key"
  };
  const names = Object.keys(checks);
  const results = await Promise.all(names.map((name) =>
    ghFetch(checks[name], { auth, cache: "no-store" }).then(() => null, (err) => err)
  ));
  const errors = results.filter(Boolean);
  if (!errors.length) return;
  if (errors.some((e) => e.status === 401)) {
    throw new Error("GitHub kennt diesen Schlüssel nicht. Kopiere ihn nochmal ganz oder erstelle einen neuen.");
  }
  if (errors.some((e) => !e.status || e.status >= 500)) {
    throw new Error("GitHub ist gerade nicht erreichbar. Prüfe dein Internet und versuche es nochmal.");
  }
  if (errors.length === names.length) {
    throw new Error(`Der Schlüssel darf euren Speicher nicht öffnen. Prüfe Schritt 2: Ist „${auth.repo.split("/")[1]}“ ausgewählt?`);
  }
  throw Object.assign(new Error("Fast geschafft! Ergänze bei GitHub das fehlende Recht und tippe nochmal auf Prüfen."), {
    checks: names.map((name, i) => ({ name, ok: !results[i] }))
  });
}

/** Gemeinsamer Weg für Einrichtung und Schlüsselwechsel. Speichert erst nach bestandener Prüfung. */
async function connectPhone(input, showProblem) {
  let auth;
  try {
    auth = parseAccess(input);
  } catch (err) {
    showProblem(err);
    return;
  }
  if (busy) return;
  let problem = null;
  await runBusy("save", "Schlüssel wird geprüft …", async () => {
    try {
      await checkAccess(auth);
    } catch (err) {
      problem = err;
      return;
    }
    localStorage.setItem(STORAGE_REPO, auth.repo);
    localStorage.setItem(STORAGE_TOKEN, auth.token);
    $("inpRepo").value = auth.repo;
    $("inpToken").value = auth.token;
    $("inpSetup").value = "";
    $("setupResult").classList.add("hidden");
    $("connectionDetails").open = false;
    if (!(await loadState())) return;
    if (state.credentials_configured?.bring) {
      showToast("Verbunden! Eure Liste ist da.");
    } else {
      showToast("Verbunden! Trage jetzt noch den Bring!-Login ein.");
      $("badge-bring").closest("details").open = true;
    }
  });
  if (problem) showProblem(problem);
}

function showSetupProblem(err) {
  const el = $("setupResult");
  el.innerHTML = `<strong>${escapeHtml(err.message)}</strong>${(err.checks || []).map((c) => `
    <span class="${c.ok ? "check-ok" : "check-bad"}">${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : ": auf „Read and write“ stellen"}</span>`).join("")}`;
  el.classList.remove("hidden");
  el.scrollIntoView({ block: "center" });
}

function inviteLink() {
  const { repo, token } = getConfig();
  return `${location.origin}${location.pathname}#setup=${encodeURIComponent(btoa(JSON.stringify({ repo, token })))}`;
}

async function copyInvite(successText) {
  try {
    await navigator.clipboard.writeText(inviteLink());
    showToast(successText);
  } catch {
    showBanner("Der Link konnte nicht kopiert werden. Bitte tippe nochmal auf den Knopf.", { type: "error" });
  }
}

/** Öffnet das Teilen-Menü des Handys; ohne Teilen-Menü wird der Link kopiert. */
async function shareInvite() {
  if (navigator.share) {
    try {
      await navigator.share({
        title: "Unser Einkauf",
        text: "Unsere Einkaufs-App: Link antippen, fertig. Bitte nicht weiterleiten.",
        url: inviteLink()
      });
      return;
    } catch (err) {
      if (err.name === "AbortError") return; // selbst abgebrochen
    }
  }
  await copyInvite("Link kopiert! Jetzt direkt an deine Familie schicken.");
}

let installPrompt = null;

function initInstallHelp() {
  document.querySelectorAll("[data-platform]").forEach((el) => {
    el.classList.toggle("hidden", PLATFORM !== "other" && el.dataset.platform !== PLATFORM);
  });
  // Android/Chrome: echter Installieren-Knopf, sobald der Browser ihn anbietet
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    installPrompt = e;
    $("btnInstall").classList.remove("hidden");
  });
  window.addEventListener("appinstalled", () => {
    $("installCard").classList.add("hidden");
    showToast("Fertig! „Einkauf“ liegt jetzt auf deinem Startbildschirm.");
  });
  $("btnInstall").addEventListener("click", async () => {
    if (!installPrompt) return;
    const prompt = installPrompt;
    installPrompt = null; // darf nur einmal benutzt werden
    $("btnInstall").classList.add("hidden");
    await prompt.prompt();
  });
}

/** Zähler im Such-Button und „Alle an/abwählen“ */
function renderListActions() {
  const items = state.items || [];
  const count = items.filter((i) => i.selected !== false).length;
  $("btnPrepareCart").disabled = Boolean(busy) || !count;
  $("btnAutonomous").disabled = Boolean(busy) || !count;
  $("autonomousHint").textContent = count ? `1 Klick · ${count} Artikel` : "1 Klick";
  $("listActions").classList.toggle("hidden", !items.length);
  $("markDoneRow").classList.toggle("hidden", !items.length);
  $("dotLegend").classList.toggle("hidden", !items.length);
  const toggle = $("btnToggleAll");
  toggle.classList.toggle("hidden", !items.length);
  toggle.textContent = count === items.length ? "Alle abwählen" : "Alle auswählen";
}

const SKELETON = `<div class="skeleton"><span></span><span></span></div>`.repeat(4);

const nameKey = (name) => String(name || "").trim().toLowerCase();

/**
 * Ergebnis der letzten Produktsuche je Artikel: "found" oder "missing".
 * Link-Listen (ALDI, Flaschenpost, Flink) suchen nicht wirklich, daher dort kein Punkt.
 */
function lastSearchResults() {
  const results = new Map();
  (state.cart_preview?.items || []).forEach((e) => {
    if (e.status === "not_found") results.set(nameKey(e.bring_name), "missing");
    else if (e.product_id) results.set(nameKey(e.bring_name), "found");
  });
  return results;
}

function renderBringItems() {
  renderListActions();
  const container = $("bringItemsList");
  const items = state.items || [];
  container.classList.remove("empty-state");

  if (!items.length && (loadPhase === "loading" || busy?.kind === "sync")) {
    container.innerHTML = SKELETON;
    return;
  }
  if (!items.length) {
    container.classList.add("empty-state");
    if (!getConfig().token) {
      container.innerHTML = `
        <span class="tile tile-lg"><svg class="icon" aria-hidden="true"><use href="#i-family" /></svg></span>
        <strong>Schön, dass du da bist!</strong>
        <span class="muted">Verbinde zuerst dieses Handy. Das machst du nur einmal.</span>
        <button class="btn btn-primary">Jetzt einrichten</button>`;
      container.querySelector("button").addEventListener("click", ACTION_SETUP.run);
    } else if (loadPhase === "failed" || !state.last_sync) {
      container.innerHTML = `
        <strong>Noch keine Artikel da</strong>
        <span class="muted">Tippe oben auf „Liste holen“.</span>`;
    } else {
      container.innerHTML = `
        <strong>Alles eingekauft!</strong>
        <span class="muted">Auf eurer Bring!-Liste steht gerade nichts.</span>`;
    }
    return;
  }

  container.innerHTML = "";
  const lastSearch = lastSearchResults();
  items.forEach((item) => {
    const last = lastSearch.get(nameKey(item.name));
    const row = document.createElement("div");
    row.innerHTML = `
      <label class="item-main">
        <input type="checkbox" class="check" ${item.selected !== false ? "checked" : ""} />
        <span class="item-info">
          <span class="item-name">${escapeHtml(item.name)}</span>
          <span class="dots">
            <i class="dot dot-selected" role="img" aria-label="ausgewählt"></i>
            ${last ? `<i class="dot dot-${last}" role="img" aria-label="${last === "found" ? "zuletzt gefunden" : "zuletzt nicht gefunden"}"></i>` : ""}
          </span>
          ${item.specification ? `<br /><span class="item-sub">${escapeHtml(item.specification)}</span>` : ""}
        </span>
      </label>
      <span class="badge badge-open">Kommt nicht mit</span>
      <div class="qty-control">
        <button class="qty-btn" data-act="dec" aria-label="${escapeHtml(item.name)}: weniger">−</button>
        <span></span>
        <button class="qty-btn" data-act="inc" aria-label="${escapeHtml(item.name)}: mehr">+</button>
      </div>
    `;
    const chk = row.querySelector("input");
    const qty = row.querySelector(".qty-control span");
    const dec = row.querySelector('[data-act="dec"]');
    const inc = row.querySelector('[data-act="inc"]');
    const update = () => {
      const n = Number(item.quantity) || 1;
      row.className = `item-row${item.selected === false ? " off" : ""}`;
      qty.textContent = n;
      dec.disabled = n <= 1;
      inc.disabled = n >= 99;
    };
    chk.addEventListener("change", () => {
      item.selected = chk.checked;
      update();
      renderListActions();
    });
    dec.addEventListener("click", () => {
      item.quantity = Math.max(1, (Number(item.quantity) || 1) - 1);
      update();
    });
    inc.addEventListener("click", () => {
      item.quantity = Math.min(99, (Number(item.quantity) || 1) + 1);
      update();
    });
    update();
    container.appendChild(row);
  });
}

/** Zähler und Summe oben in der Kontrolle, Text im Bestätigen-Button */
function renderPreviewActions() {
  const preview = state.cart_preview || {};
  const items = preview.items || [];
  const filled = preview.status === "filled";
  const found = items.filter((e) => e.status !== "not_found");
  const missing = items.length - found.length;
  const included = found.filter((e) => (filled ? e.cart_status === "added" : e.include));
  const failed = found.filter((e) => e.cart_status === "failed").length;
  const skipped = filled ? 0 : found.length - included.length;
  const n = included.length;
  const good = filled ? `${n} im Warenkorb` : `${n} ${n === 1 ? "kommt" : "kommen"} mit`;
  $("previewCounts").innerHTML = [
    n ? `<span class="badge badge-ok">✓ ${good}</span>` : "",
    failed ? `<span class="badge badge-open">${failed} nicht geklappt</span>` : "",
    skipped ? `<span class="badge badge-open">${skipped} abgewählt</span>` : "",
    missing ? `<span class="badge badge-open">${missing} ${missing === 1 ? "fehlt" : "fehlen"}</span>` : ""
  ].join("");
  const total = formatPrice(
    included.reduce((sum, e) => sum + (e.price_cents || 0) * (e.quantity || 1), 0)
  );
  $("previewTotal").textContent = total ? `ca. ${total}` : "";
  const btn = $("btnConfirmCart");
  btn.disabled = Boolean(busy) || !n;
  btn.textContent = n ? `${n} Artikel in den Warenkorb legen` : "In den Warenkorb legen";
}

function renderCartPreview() {
  const preview = state.cart_preview || {};
  const searching = busy?.kind === "prepare" || busy?.kind === "auto";
  const filled = preview.status === "filled";
  const failed = preview.status === "error";
  const items = preview.items || [];
  const missing = items.filter((e) => e.status === "not_found");
  // Nach dem Füllen nur zeigen, was wirklich versucht wurde (Link-Listen stehen im Ergebnis)
  const found = items.filter((e) => e.status !== "not_found" && (!filled || e.cart_status));
  const provider = preview.provider || state.selected_provider;
  const store = PROVIDER_NAMES[provider] || provider;
  const hasResult = Boolean(state.cart_result) && state.cart_result.status !== "idle";

  $("previewEmpty").classList.toggle("hidden", searching || items.length > 0 || failed || hasResult);
  $("previewHead").classList.toggle("hidden", searching || !(filled ? found.length : items.length || failed));
  $("previewHead").classList.toggle("problem", failed);
  $("previewFound").classList.toggle("hidden", !searching && !found.length);
  $("previewMissing").classList.toggle("hidden", searching || !missing.length);
  $("confirmArea").classList.toggle("hidden", searching || filled || !items.length);
  $("previewFoundTitle").textContent = searching ? "Wird gesucht …" : filled ? "Ausgesucht" : "Gefunden";

  if (searching) {
    $("previewItemsList").innerHTML = SKELETON;
    return;
  }

  $("previewTitle").textContent = failed ? "Hat nicht geklappt" : `Dein Einkauf bei ${store}`;
  $("previewNotes").textContent = filled
    ? ""
    : preview.notes || "Passt alles? Was nicht mit soll, einfach abwählen.";

  $("previewMissingList").innerHTML = missing.map((entry) => `
    <div class="item-block">
    <div class="item-row">
      <span class="item-main">
        <span class="item-info">
          <span class="item-name">${escapeHtml(entry.bring_name || entry.product_name)}</span>
          <br /><span class="item-sub">${escapeHtml(entry.quantity)}× auf eurer Liste</span>
        </span>
      </span>
      <span class="badge badge-open">Fehlt</span>
    </div>
    ${offersBlock(entry)}
    </div>`).join("");

  const listEl = $("previewItemsList");
  listEl.innerHTML = "";
  found.forEach((entry) => listEl.appendChild(filled ? filledRow(entry) : previewRow(entry)));
  renderPreviewActions();
}

/** Andere Händler für einen nicht gefundenen Artikel. Nur https-Links werden angezeigt. */
function offersBlock(entry) {
  const offers = (entry.alternative_offers || []).filter((o) => /^https:\/\//i.test(o?.url));
  if (!offers.length) return "";
  return `
    <div class="offers">
      <h4 class="offers-title">Günstige seriöse Alternativen</h4>
      <ul class="offers-list">
        ${offers.map((o) => `
        <li class="offer">
          <div class="offer-info">
            <span class="offer-shop">${escapeHtml(o.shop)}</span>
            ${o.category ? `<span class="badge badge-family">${escapeHtml(o.category)}</span>` : ""}
            <span class="offer-title">${escapeHtml(o.title)}</span>
          </div>
          <div class="offer-action">
            ${o.price_hint ? `<span class="price">${escapeHtml(o.price_hint)}</span>` : ""}
            <a class="offer-link" href="${escapeHtml(o.url)}" target="_blank" rel="noopener noreferrer"
              aria-label="Zum Angebot bei ${escapeHtml(o.shop)} für ${escapeHtml(entry.bring_name)}">Zum Angebot →</a>
          </div>
        </li>`).join("")}
      </ul>
      ${offers.some((o) => o.price_hint) ? `<p class="offers-note">Preise ohne Gewähr, Versand kommt eventuell dazu.</p>` : ""}
    </div>`;
}

function productImage(product) {
  return product.image_url
    ? `<img class="preview-img" src="${escapeHtml(product.image_url)}" alt="" loading="lazy" />`
    : "";
}

function productInfo(entry) {
  const sub = [
    `${entry.quantity}×`,
    entry.unit_quantity,
    formatPrice(entry.price_cents)
  ].filter(Boolean).join(" · ");
  return `
    <span class="item-name">${escapeHtml(entry.product_name || entry.bring_name)}</span>
    <br /><span class="item-sub">${escapeHtml(sub)}</span>
    <br /><span class="item-sub">Für: ${escapeHtml(entry.bring_name)}</span>`;
}

/** Zeile nach dem Füllen: nur anzeigen, nichts mehr zum Ändern */
function filledRow(entry) {
  const ok = entry.cart_status === "added";
  const row = document.createElement("div");
  row.className = "item-row";
  row.innerHTML = `
    <span class="item-main">
      ${productImage(entry)}
      <span class="item-info">${productInfo(entry)}</span>
    </span>
    <span class="badge ${ok ? "badge-ok" : "badge-problem"}">${ok ? "✓ Drin" : "Nicht geklappt"}</span>`;
  return row;
}

const PRODUCT_FIELDS = ["product_id", "product_name", "unit_quantity", "price_cents", "image_url"];

function previewRow(entry) {
  const block = document.createElement("div");
  block.className = "item-block";
  // Feste Reihenfolge, damit beim Umschalten nichts springt
  const pick = (p) => Object.fromEntries(PRODUCT_FIELDS.map((f) => [f, p[f] ?? null]));
  const options = [pick(entry), ...(entry.alternatives || []).map(pick)];
  let open = false;

  const draw = () => {
    block.innerHTML = `
      <div class="item-row ${entry.include ? "" : "off"}">
        <label class="item-main">
          <input type="checkbox" class="check check-green" ${entry.include ? "checked" : ""} />
          ${productImage(entry)}
          <span class="item-info">
            ${productInfo(entry)}
            <span class="badge badge-open">Abgewählt</span>
          </span>
        </label>
      </div>
      ${options.length > 1 ? `
      <button class="alt-toggle" aria-expanded="${open}">
        ${open ? "Auswahl schließen" : `${options.length - 1} andere zur Auswahl`}
        <svg class="icon chevron" aria-hidden="true"><use href="#i-chevron" /></svg>
      </button>
      <div class="alt-list ${open ? "" : "hidden"}" role="radiogroup" aria-label="Auswahl für ${escapeHtml(entry.bring_name)}">
        ${options.map((o) => `
        <button class="alt-option" role="radio" aria-checked="${o.product_id === entry.product_id}">
          ${productImage(o)}
          <span class="item-info">
            <span class="item-name">${escapeHtml(o.product_name)}</span>
            <br /><span class="item-sub">${escapeHtml([o.unit_quantity, formatPrice(o.price_cents)].filter(Boolean).join(" · "))}</span>
          </span>
          <span class="alt-mark"><svg class="icon" aria-hidden="true"><use href="#i-check" /></svg></span>
        </button>`).join("")}
      </div>` : ""}`;

    block.querySelector(".check").addEventListener("change", (e) => {
      entry.include = e.target.checked;
      block.querySelector(".item-row").classList.toggle("off", !entry.include);
      renderPreviewActions();
    });
    block.querySelector(".alt-toggle")?.addEventListener("click", () => {
      open = !open;
      draw();
      block.querySelector(".alt-toggle").focus();
    });
    block.querySelectorAll(".alt-option").forEach((btn, i) => {
      btn.addEventListener("click", () => {
        Object.assign(entry, options[i], { include: true });
        entry.alternatives = options.filter((_, k) => k !== i);
        draw();
        block.querySelectorAll(".alt-option")[i].focus();
        renderPreviewActions();
      });
    });
  };
  draw();
  return block;
}

function renderCartResult() {
  const res = state.cart_result;
  const card = document.getElementById("cartResultCard");
  if (!res || res.status === "idle" || ["prepare", "fill", "auto"].includes(busy?.kind)) {
    card.classList.add("hidden");
    return;
  }
  // Grün: alles drin. Flieder: teilweise oder Link-Liste. Terrakotta: nichts geklappt
  const status = String(res.status || "");
  const tone = /^(ok|success|done|filled|completed?)$/i.test(status)
    ? "ok"
    : /error|fail/i.test(status) ? "problem" : "";
  card.className = `card result-card ${tone}`;
  $("cartResultTitle").textContent = /error|fail/i.test(status)
    ? "Hat nicht geklappt"
    : status === "links_ready" ? "Deine Link-Liste" : status === "empty" ? "Nichts zu tun" : "Dein Warenkorb";
  document.getElementById("cartResultMsg").textContent = res.message || "";
  const openBtn = document.getElementById("btnOpenStore");
  if (res.store_url) {
    openBtn.href = res.store_url;
    openBtn.classList.remove("hidden");
  } else {
    openBtn.classList.add("hidden");
  }
  const linksEl = document.getElementById("fallbackLinks");
  linksEl.innerHTML = "";
  (res.fallback_links || []).forEach((lnk) => {
    const a = document.createElement("a");
    a.className = "fallback-link";
    a.href = lnk.url;
    a.target = "_blank";
    a.rel = "noopener";
    a.innerHTML = `<span>${escapeHtml(lnk.name)} (${escapeHtml(lnk.quantity)}×)</span><svg class="icon" aria-hidden="true"><use href="#i-out" /></svg>`;
    linksEl.appendChild(a);
  });
}

function renderCredBadges() {
  const flags = state.credentials_configured || {};
  ["bring", "picnic", "aldi", "flaschenpost", "flink"].forEach((id) => {
    const badge = document.getElementById(`badge-${id}`);
    if (!badge) return;
    if (flags[id]) {
      badge.textContent = "✓ Gespeichert";
      badge.className = "badge badge-ok";
    } else {
      badge.textContent = "Noch offen";
      badge.className = "badge badge-open";
    }
  });
  const codeOpen = needsPicnicCode();
  if (codeOpen) {
    $("badge-picnic").textContent = "Code nötig";
    $("badge-picnic").className = "badge badge-open";
  }
  document.querySelectorAll("[data-login-for]").forEach((el) => {
    if (codeOpen && el.dataset.loginFor === "picnic") {
      el.textContent = "Code nötig";
      el.classList.remove("ok");
      return;
    }
    const saved = Boolean(flags[el.dataset.loginFor]);
    el.textContent = loadPhase === "ok" ? (saved ? "Login bereit" : "Login offen") : "";
    el.classList.toggle("ok", saved);
  });
}

async function saveGitHubSecret(secretName, secretValue) {
  if (!window.sodium) throw new Error("Die Verschlüsselung ist noch nicht geladen. Prüfe dein Internet und öffne die App neu.");
  await window.sodium.ready;
  const pub = await ghFetch("/actions/secrets/public-key");
  const binKey = window.sodium.from_base64(pub.key, window.sodium.base64_variants.ORIGINAL);
  const binSec = window.sodium.from_string(secretValue);
  const encBytes = window.sodium.crypto_box_seal(binSec, binKey);
  const encB64 = window.sodium.to_base64(encBytes, window.sodium.base64_variants.ORIGINAL);
  await putEncryptedSecret(secretName, encB64, pub.key_id);
}

/** Legt einen bereits verschlüsselten Wert ab. Lesen kann ihn nur GitHub Actions. */
function putEncryptedSecret(secretName, encryptedValue, keyId) {
  return ghFetch(`/actions/secrets/${secretName}`, {
    method: "PUT",
    body: JSON.stringify({ encrypted_value: encryptedValue, key_id: keyId })
  });
}

/** Nach bestätigtem Code: den (verschlüsselten) Picnic-Zugang dauerhaft ablegen. */
async function storePicnicToken() {
  const auth = state.picnic_auth || {};
  if (auth.status !== "verified" || !auth.sealed_token) return;
  if (localStorage.getItem(STORAGE_PICNIC_SAVED) === auth.sealed_token) return;
  await putEncryptedSecret("PICNIC_AUTH_TOKEN", auth.sealed_token, auth.key_id);
  localStorage.setItem(STORAGE_PICNIC_SAVED, auth.sealed_token);
}

/** Neuer Picnic-Login: alten Zugang löschen, sonst würde weiter im alten Konto eingekauft. */
async function forgetPicnicToken() {
  try {
    await ghFetch("/actions/secrets/PICNIC_AUTH_TOKEN", { method: "DELETE" });
  } catch (err) {
    if (err.status !== 404) throw err;
  }
}

/** Startet einen der beiden Code-Schritte ("picnic_2fa_request" oder "picnic_2fa_verify"). */
async function runTwoFactorStep(action, inputs) {
  const pub = await ghFetch("/actions/secrets/public-key");
  const result = await triggerWorkflowAndWait("cart-action.yml", {
    action,
    provider: "picnic",
    picnic_country: getConfig().country,
    secrets_public_key: pub.key,
    secrets_key_id: pub.key_id,
    ...inputs
  });
  if (result === "success" && state.picnic_auth?.status === "verified") {
    showToast("Picnic ist verbunden. Jetzt kannst du einkaufen!");
  }
}

function switchTab(tabId) {
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === tabId));
  document.querySelectorAll(".nav-btn").forEach((b) => {
    const active = b.dataset.tab === tabId;
    b.classList.toggle("active", active);
    if (active) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  window.scrollTo({ top: 0 });
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function initSetupFromUrlHash() {
  if (!location.hash.startsWith("#setup=")) return;
  try {
    const { repo, token } = decodeSetup(location.hash.slice(7));
    if (!token) return;
    localStorage.setItem(STORAGE_REPO, repo);
    localStorage.setItem(STORAGE_TOKEN, token);
    history.replaceState(null, "", location.pathname);
    showToast("Willkommen! Dieses Handy ist jetzt eingerichtet.");
  } catch {
    // ignore invalid hash
  }
}

document.addEventListener("DOMContentLoaded", () => {
  initSetupFromUrlHash();
  const cfg = getConfig();
  $("todayText").textContent = new Date().toLocaleDateString("de-DE", {
    weekday: "long",
    day: "numeric",
    month: "long"
  });
  initInstallHelp();
  document.getElementById("inpRepo").value = cfg.repo;
  document.getElementById("inpToken").value = cfg.token;
  document.getElementById("selCountry").value = cfg.country;
  document.getElementById("selStrategy").value = cfg.strategy;

  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  document.querySelectorAll(".provider-card").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selected_provider = btn.dataset.provider;
      renderAll();
    });
  });

  document.getElementById("btnRefresh").addEventListener("click", async () => {
    if (!getConfig().token) {
      showError({ code: "no-token" });
      return;
    }
    if (await loadState()) showToast("Alles auf dem neuesten Stand.");
  });
  document.getElementById("btnGoToList").addEventListener("click", () => switchTab("tab-list"));

  document.getElementById("btnToggleAll").addEventListener("click", () => {
    const allSelected = (state.items || []).every((i) => i.selected !== false);
    (state.items || []).forEach((i) => { i.selected = !allSelected; });
    renderBringItems();
  });

  document.getElementById("btnSyncBring").addEventListener("click", () =>
    runBusy("sync", "Eure Liste wird geholt …", async () => {
      const result = await triggerWorkflowAndWait("sync-bring.yml", {});
      if (result === "success" && !state.sync_error) showToast("Eure Liste ist aktuell.");
    })
  );

  document.getElementById("btnPrepareCart").addEventListener("click", () => {
    if (busy) return;
    const selected = (state.items || []).filter((i) => i.selected !== false);
    if (!selected.length) return;
    const { strategy, country } = getConfig();
    const provider = state.selected_provider || "picnic";
    switchTab("tab-cart");
    runBusy("prepare", `Suche bei ${PROVIDER_NAMES[provider] || provider} …`, () =>
      triggerWorkflowAndWait("cart-action.yml", {
        action: "prepare_cart",
        provider,
        items_json: JSON.stringify(selected),
        strategy,
        picnic_country: country
      })
    );
  });

  document.getElementById("btnAutonomous").addEventListener("click", () =>
    runBusy("auto", "Autonomer Einkauf läuft …", async () => {
      const { strategy, country, markDone } = getConfig();
      // Auch Abgewähltes mitschicken: Das Backend holt die Liste frisch und gleicht ab
      const items = (state.items || []).map((i) => ({
        name: i.name,
        specification: i.specification || "",
        quantity: i.quantity || 1,
        selected: i.selected !== false
      }));
      const result = await triggerWorkflowAndWait("cart-action.yml", {
        action: "autonomous",
        provider: state.selected_provider || "picnic",
        items_json: JSON.stringify(items),
        strategy,
        mark_done_in_bring: String(markDone),
        picnic_country: country
      }, 100);
      if (result === "success") switchTab("tab-cart");
    })
  );

  document.getElementById("btnConfirmCart").addEventListener("click", () =>
    runBusy("fill", "Dein Warenkorb wird gefüllt …", async () => {
      const provider = state.cart_preview?.provider || state.selected_provider || "picnic";
      const items = (state.cart_preview?.items || []).map(
        ({ alternatives, alternative_offers, ...entry }) => entry
      );
      const { country, markDone } = getConfig();
      // Das Backend hakt ab und aktualisiert die Liste gleich im selben Durchlauf
      await triggerWorkflowAndWait("cart-action.yml", {
        action: "confirm_and_fill_cart",
        provider,
        items_json: JSON.stringify(items),
        mark_done_in_bring: String(markDone),
        picnic_country: country
      });
    })
  );

  document.getElementById("btnSetup").addEventListener("click", () =>
    connectPhone($("inpSetup").value, showSetupProblem)
  );
  document.getElementById("btnSaveConnection").addEventListener("click", () => {
    const link = $("inpToken").value;
    const repo = $("inpRepo").value.trim();
    // Eigenen Speicher-Namen mitgeben, außer es wurde ein Einladungs-Link eingefügt
    const input = link.includes("#setup=") || repo === getConfig().repo
      ? link
      : `#setup=${encodeURIComponent(btoa(JSON.stringify({ repo, token: link.trim() })))}`;
    connectPhone(input, (err) => showBanner(
      err.checks ? `Diesem Schlüssel fehlt: ${err.checks.filter((c) => !c.ok).map((c) => c.name).join(", ")}.` : err.message,
      { type: "error" }
    ));
  });

  $("shareLabel").textContent = navigator.share ? "Einladung senden" : "Einladungs-Link kopieren";
  document.getElementById("btnShareLink").addEventListener("click", shareInvite);
  document.getElementById("btnCopyForInstall").addEventListener("click", () =>
    copyInvite("Link kopiert! Jetzt die App installieren und dort einfügen.")
  );
  document.querySelectorAll("[data-scroll-to]").forEach((btn) => {
    btn.addEventListener("click", () => {
      $(btn.dataset.scrollTo).scrollIntoView({ behavior: "smooth", block: "start" });
      if (btn.dataset.scrollTo === "setupPaste") $("inpSetup").focus({ preventScroll: true });
    });
  });

  document.getElementById("selCountry").addEventListener("change", (e) => {
    localStorage.setItem(STORAGE_COUNTRY, e.target.value);
  });
  document.getElementById("selStrategy").addEventListener("change", (e) => {
    localStorage.setItem(STORAGE_STRATEGY, e.target.value);
  });

  document.querySelectorAll("[data-mark-done]").forEach((el, _, all) => {
    el.checked = cfg.markDone;
    el.addEventListener("change", () => {
      localStorage.setItem(STORAGE_MARK_DONE, String(el.checked));
      all.forEach((other) => { other.checked = el.checked; });
    });
  });

  document.querySelectorAll("[data-2fa-channel]").forEach((btn) => {
    btn.addEventListener("click", () =>
      runBusy("code", "Code wird angefordert …", () =>
        runTwoFactorStep("picnic_2fa_request", { two_factor_channel: btn.dataset["2faChannel"] })
      )
    );
  });

  document.getElementById("btnVerifyTwoFactor").addEventListener("click", () => {
    const input = document.getElementById("inpTwoFactor");
    const code = input.value.replace(/\D/g, "");
    if (code.length < 4) {
      showBanner("Bitte gib den Code aus der Nachricht von Picnic ein.", { type: "error" });
      return;
    }
    runBusy("code", "Code wird geprüft …", async () => {
      const auth = state.picnic_auth || {};
      await putEncryptedSecret("PICNIC_2FA_SESSION", auth.sealed_session, auth.key_id);
      await runTwoFactorStep("picnic_2fa_verify", { two_factor_code: code });
      input.value = "";
    });
  });

  document.querySelectorAll("[data-save-cred]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.saveCred;
      const name = id === "bring" ? "Bring!" : PROVIDER_NAMES[id];
      const email = document.getElementById(`${id}Email`).value.trim();
      const pass = document.getElementById(`${id}Pass`).value;
      if (!email || !pass) {
        showBanner(`Bitte trage bei ${name} E-Mail und Passwort ein.`, { type: "error" });
        return;
      }
      const prefix = id.toUpperCase();
      runBusy("save", `${name}-Login wird gespeichert …`, async () => {
        await saveGitHubSecret(`${prefix}_EMAIL`, email);
        await saveGitHubSecret(`${prefix}_PASSWORD`, pass);
        if (id === "picnic") await forgetPicnicToken();
        document.getElementById(`${id}Pass`).value = "";
        btn.closest("details").open = false;
        state.credentials_configured = { ...(state.credentials_configured || {}), [id]: true };
        showToast(`${name}-Login sicher gespeichert.`);
      });
    });
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  loadState();
});
