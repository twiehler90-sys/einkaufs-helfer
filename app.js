const STORAGE_REPO = "eh_repo";
const STORAGE_TOKEN = "eh_token";
const STORAGE_COUNTRY = "eh_country";
const STORAGE_STRATEGY = "eh_strategy";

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
    strategy: localStorage.getItem(STORAGE_STRATEGY) || "first"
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

const ACTION_SETUP = { label: "Zu Familie & Logins", run: () => switchTab("tab-settings") };

/** Übersetzt technische Fehler in Alltagssprache. Das Original bleibt unter „Details“. */
function showError(err) {
  const details = err.details || "";
  if (err.code === "no-token") {
    showBanner("Dieses Handy ist noch nicht verbunden.", { type: "error", action: ACTION_SETUP });
  } else if (err.status === 401) {
    showBanner("Euer Familien-Schlüssel stimmt nicht oder ist abgelaufen. Bitte trage ihn neu ein.", { type: "error", details, action: ACTION_SETUP });
  } else if (err.status === 403) {
    showBanner("Das hat nicht geklappt. Entweder darf euer Familien-Schlüssel das nicht, oder es waren zu viele Anfragen. Versuche es in ein paar Minuten nochmal.", { type: "error", details });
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

/** kind: "sync" | "prepare" | "fill" | "save" */
function startBusy(kind, title) {
  busy = { kind, title };
  hideBanner();
  $("busyTitle").textContent = title;
  $("busyHint").textContent = kind === "save" ? "Nur einen Moment." : "Dauert meist 15–30 Sekunden.";
  $("busyCard").classList.remove("hidden");
  document.body.classList.add("is-busy");
  clearTimeout(slowTimer);
  slowTimer = setTimeout(() => {
    $("busyHint").textContent = "Dauert heute etwas länger. Du musst nichts tun.";
  }, 40000);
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

function renderStatusChip() {
  let chip = ["ok", "Synchronisiert"];
  if (busy) chip = ["busy", "Läuft gerade"];
  else if (!getConfig().token) chip = ["action", "Noch einrichten"];
  else if (loadPhase === "loading" || loadPhase === "none") chip = ["busy", "Lädt"];
  else if (loadPhase === "failed" || state.sync_error) chip = ["action", "Aktion nötig"];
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

async function ghFetch(path, options = {}) {
  const { repo, token } = getConfig();
  if (!token) throw Object.assign(new Error("Noch nicht verbunden."), { code: "no-token" });
  const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(options.headers || {})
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

/** Startet eine Aktion und wartet auf das Ende. Gibt "success", "failed" oder "slow" zurück. */
async function triggerWorkflowAndWait(workflowFile, inputs = {}) {
  const dispatchTime = Date.now() - 5000;
  await ghFetch(`/actions/workflows/${workflowFile}/dispatches`, {
    method: "POST",
    body: JSON.stringify({ ref: "main", inputs })
  });

  // Poll workflow run completion
  for (let i = 0; i < 36; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const runs = await ghFetch(`/actions/workflows/${workflowFile}/runs?per_page=5`);
    const latest = (runs.workflow_runs || []).find(
      (r) => new Date(r.created_at).getTime() >= dispatchTime
    );
    if (!latest) continue;
    if (latest.status === "completed") {
      const loaded = await loadState();
      if (latest.conclusion === "success") return loaded ? "success" : "failed";
      showBanner("Das hat leider nicht geklappt. Bitte versuche es nochmal.", {
        type: "error",
        details: `${workflowFile}: ${latest.conclusion}`
      });
      return "failed";
    }
  }
  showBanner("Dauert heute etwas länger. Tippe in einer Minute oben rechts auf Neu laden.");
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
}

function renderConnection() {
  const { token } = getConfig();
  const connected = Boolean(token) && loadPhase === "ok";
  const badge = $("badge-connection");
  badge.textContent = connected ? "✓ Verbunden" : token && loadPhase === "loading" ? "Prüfe …" : "Noch offen";
  badge.className = `badge ${connected ? "badge-ok" : token && loadPhase === "loading" ? "badge-family" : "badge-open"}`;
  $("connectionText").textContent = connected
    ? "Alles bereit. Eure Liste lädt von allein."
    : "Trage einmal euren Familien-Schlüssel ein. Dann lädt die Liste von allein.";
}

/** Zähler im Such-Button und „Alle an/abwählen“ */
function renderListActions() {
  const items = state.items || [];
  const count = items.filter((i) => i.selected !== false).length;
  const provider = state.selected_provider || "picnic";
  const cta = $("btnPrepareCart");
  cta.disabled = Boolean(busy) || !count;
  cta.parentElement.classList.toggle("hidden", !items.length);
  cta.textContent = count
    ? `${count} Artikel bei ${PROVIDER_NAMES[provider] || provider} suchen`
    : `Bei ${PROVIDER_NAMES[provider] || provider} suchen`;
  const toggle = $("btnToggleAll");
  toggle.classList.toggle("hidden", !items.length);
  toggle.textContent = count === items.length ? "Alle abwählen" : "Alle auswählen";
}

const SKELETON = `<div class="skeleton"><span></span><span></span></div>`.repeat(4);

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
  items.forEach((item) => {
    const row = document.createElement("div");
    row.innerHTML = `
      <label class="item-main">
        <input type="checkbox" class="check" ${item.selected !== false ? "checked" : ""} />
        <span class="item-info">
          <span class="item-name">${escapeHtml(item.name)}</span>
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

/** Zähler oben in der Kontrolle und Text im Bestätigen-Button */
function renderPreviewActions() {
  const items = state.cart_preview?.items || [];
  const found = items.filter((e) => e.status !== "not_found");
  const missing = items.length - found.length;
  const included = found.filter((e) => e.include).length;
  const skipped = found.length - included;
  $("previewCounts").innerHTML = [
    included ? `<span class="badge badge-ok">✓ ${included} ${included === 1 ? "kommt" : "kommen"} mit</span>` : "",
    skipped ? `<span class="badge badge-open">${skipped} abgewählt</span>` : "",
    missing ? `<span class="badge badge-open">${missing} ${missing === 1 ? "fehlt" : "fehlen"}</span>` : ""
  ].join("");
  const btn = $("btnConfirmCart");
  btn.disabled = Boolean(busy) || !included;
  btn.textContent = included ? `${included} Artikel in den Warenkorb legen` : "In den Warenkorb legen";
}

function renderCartPreview() {
  const preview = state.cart_preview || {};
  const items = preview.items || [];
  const searching = busy?.kind === "prepare";
  const found = items.filter((e) => e.status !== "not_found");
  const missing = items.filter((e) => e.status === "not_found");
  const provider = preview.provider || state.selected_provider;

  $("previewEmpty").classList.toggle("hidden", searching || items.length > 0);
  $("previewHead").classList.toggle("hidden", searching || (!items.length && !preview.notes));
  $("previewFound").classList.toggle("hidden", !searching && !found.length);
  $("previewMissing").classList.toggle("hidden", searching || !missing.length);
  $("confirmArea").classList.toggle("hidden", searching || !items.length);

  $("previewFoundTitle").textContent = searching ? "Wird gesucht …" : "Gefunden";

  if (searching) {
    $("previewItemsList").innerHTML = SKELETON;
    return;
  }

  $("previewTitle").textContent = items.length
    ? `Dein Einkauf bei ${PROVIDER_NAMES[provider] || provider}`
    : "Kurz prüfen";
  $("previewNotes").textContent = preview.notes || "Passt alles? Was nicht mit soll, einfach abwählen.";
  const total = formatPrice(preview.estimated_total_cents);
  $("previewTotal").textContent = total ? `ca. ${total}` : "";

  $("previewMissingList").innerHTML = missing.map((entry) => `
    <div class="item-row">
      <span class="item-main">
        <span class="item-info">
          <span class="item-name">${escapeHtml(entry.bring_name || entry.product_name)}</span>
          <br /><span class="item-sub">${escapeHtml(entry.quantity)}× auf eurer Liste</span>
        </span>
      </span>
      <span class="badge badge-open">Fehlt</span>
    </div>`).join("");

  const listEl = $("previewItemsList");
  listEl.innerHTML = "";
  found.forEach((entry) => {
    const row = document.createElement("div");
    const imgHtml = entry.image_url
      ? `<img class="preview-img" src="${escapeHtml(entry.image_url)}" alt="" loading="lazy" />`
      : "";
    const sub = [
      `${entry.quantity}×`,
      entry.unit_quantity,
      entry.price_cents ? formatPrice(entry.price_cents) : ""
    ].filter(Boolean).join(" · ");
    row.innerHTML = `
      <label class="item-main">
        <input type="checkbox" class="check check-green" ${entry.include ? "checked" : ""} />
        ${imgHtml}
        <span class="item-info">
          <span class="item-name">${escapeHtml(entry.product_name || entry.bring_name)}</span>
          <br /><span class="item-sub">${escapeHtml(sub)}</span>
          <br /><span class="item-sub">Für: ${escapeHtml(entry.bring_name)}</span>
          <span class="badge badge-open">Abgewählt</span>
        </span>
      </label>
    `;
    const chk = row.querySelector("input");
    const update = () => { row.className = `item-row${entry.include ? "" : " off"}`; };
    chk.addEventListener("change", () => {
      entry.include = chk.checked;
      update();
      renderPreviewActions();
    });
    update();
    listEl.appendChild(row);
  });
  renderPreviewActions();
}

function renderCartResult() {
  const res = state.cart_result;
  const card = document.getElementById("cartResultCard");
  if (!res || res.status === "idle" || busy?.kind === "prepare" || busy?.kind === "fill") {
    card.classList.add("hidden");
    return;
  }
  // Grün nur bei eindeutigem Erfolg, sonst neutral (Flieder) oder Terrakotta
  const status = String(res.status || "");
  const tone = /^(ok|success|done|filled|completed?)$/i.test(status)
    ? "ok"
    : /error|fail/i.test(status) ? "problem" : "";
  card.className = `card result-card ${tone}`;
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
  document.querySelectorAll("[data-login-for]").forEach((el) => {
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
  await ghFetch(`/actions/secrets/${secretName}`, {
    method: "PUT",
    body: JSON.stringify({ encrypted_value: encB64, key_id: pub.key_id })
  });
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
    const raw = location.hash.slice(7);
    const parsed = JSON.parse(atob(decodeURIComponent(raw)));
    if (parsed.repo) localStorage.setItem(STORAGE_REPO, parsed.repo);
    if (parsed.token) localStorage.setItem(STORAGE_TOKEN, parsed.token);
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
  $("connectionDetails").open = !cfg.token;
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

  document.getElementById("btnConfirmCart").addEventListener("click", () =>
    runBusy("fill", "Dein Warenkorb wird gefüllt …", async () => {
      const provider = state.cart_preview?.provider || state.selected_provider || "picnic";
      const items = state.cart_preview?.items || [];
      const markDone = document.getElementById("chkCompleteBring").checked ? "true" : "false";
      const { country } = getConfig();
      const result = await triggerWorkflowAndWait("cart-action.yml", {
        action: "confirm_and_fill_cart",
        provider,
        items_json: JSON.stringify(items),
        mark_done_in_bring: markDone,
        picnic_country: country
      });
      // Nach einem Fehler nicht weitermachen, sonst verschwindet der Hinweis
      if (markDone === "true" && result !== "failed") {
        startBusy("fill", "Eure Liste wird aktualisiert …");
        await triggerWorkflowAndWait("sync-bring.yml", {});
      }
    })
  );

  document.getElementById("btnSaveConnection").addEventListener("click", async () => {
    localStorage.setItem(STORAGE_REPO, document.getElementById("inpRepo").value.trim());
    localStorage.setItem(STORAGE_TOKEN, document.getElementById("inpToken").value.trim());
    if (!getConfig().token) {
      showBanner("Bitte trage zuerst euren Familien-Schlüssel ein.", { type: "error" });
      renderAll();
      return;
    }
    if (await loadState()) {
      $("connectionDetails").open = false;
      showToast("Verbunden! Eure Liste ist da.");
    }
  });

  document.getElementById("btnShareLink").addEventListener("click", async () => {
    const { repo, token } = getConfig();
    if (!token) {
      showBanner("Verbinde zuerst dieses Handy. Danach kannst du deine Familie einladen.", { type: "error" });
      return;
    }
    const payload = encodeURIComponent(btoa(JSON.stringify({ repo, token })));
    const url = `${location.origin}${location.pathname}#setup=${payload}`;
    try {
      await navigator.clipboard.writeText(url);
      showToast("Link kopiert! Jetzt direkt an deine Familie schicken.");
    } catch {
      showBanner("Der Link konnte nicht kopiert werden. Bitte tippe nochmal auf den Knopf.", { type: "error" });
    }
  });

  document.getElementById("selCountry").addEventListener("change", (e) => {
    localStorage.setItem(STORAGE_COUNTRY, e.target.value);
  });
  document.getElementById("selStrategy").addEventListener("change", (e) => {
    localStorage.setItem(STORAGE_STRATEGY, e.target.value);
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
