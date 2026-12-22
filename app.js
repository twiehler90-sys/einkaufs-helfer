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

function showBanner(msg, type = "info") {
  const el = document.getElementById("banner");
  el.textContent = msg;
  el.className = `banner ${type}`;
  el.classList.remove("hidden");
}

function hideBanner() {
  document.getElementById("banner").classList.add("hidden");
}

function formatPrice(cents) {
  if (!cents) return "";
  return (cents / 100).toFixed(2).replace(".", ",") + " €";
}

function formatTime(iso) {
  if (!iso) return "noch nie";
  try {
    return new Date(iso).toLocaleString("de-DE", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return iso;
  }
}

async function ghFetch(path, options = {}) {
  const { repo, token } = getConfig();
  if (!token) throw new Error("Bitte zuerst unter „Zugänge“ deinen GitHub-Token speichern.");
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
    throw new Error(`GitHub API Fehler (${res.status}): ${txt.slice(0, 180)}`);
  }
  if (res.status === 204) return null;
  return res.json();
}

async function loadState() {
  const { token } = getConfig();
  if (!token) {
    document.getElementById("syncStatusText").textContent = "Einrichtung erforderlich";
    return;
  }
  try {
    const fileData = await ghFetch("/contents/data/state.json?ref=main", {
      cache: "no-store"
    });
    const decoded = new TextDecoder().decode(
      Uint8Array.from(atob(fileData.content.replace(/\n/g, "")), (c) => c.charCodeAt(0))
    );
    state = JSON.parse(decoded);
    renderAll();
  } catch (err) {
    showBanner(err.message, "error");
  }
}

async function triggerWorkflowAndWait(workflowFile, inputs = {}) {
  showBanner("Aktion gestartet – einen Moment Geduld (ca. 15–30 Sek.)…", "info");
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
      await loadState();
      if (latest.conclusion === "success") {
        hideBanner();
      } else {
        showBanner(`Workflow beendet mit Status: ${latest.conclusion}`, "error");
      }
      return latest;
    }
  }
  showBanner("Dauert etwas länger – bitte gleich auf ↻ tippen.", "info");
}

function renderAll() {
  const syncTxt = state.last_sync
    ? `Letzter Bring!-Abruf: ${formatTime(state.last_sync)}`
    : "Noch kein Bring!-Abruf";
  document.getElementById("syncStatusText").textContent = syncTxt;
  document.getElementById("activeListName").textContent =
    state.active_list?.name || "Bring! Liste";
  document.getElementById("itemCountText").textContent =
    `${(state.items || []).length} Artikel`;

  if (state.sync_error) {
    showBanner(`Bring! Fehler: ${state.sync_error}`, "error");
  }

  // Provider selection
  const provider = state.selected_provider || "picnic";
  document.querySelectorAll(".provider-card").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.provider === provider);
  });
  document.getElementById("btnPrepareCart").textContent =
    `Produkte bei ${PROVIDER_NAMES[provider] || provider} suchen`;

  renderBringItems();
  renderCartPreview();
  renderCartResult();
  renderCredBadges();
}

function renderBringItems() {
  const container = document.getElementById("bringItemsList");
  const items = state.items || [];
  if (!items.length) {
    container.innerHTML = `<div class="empty-state">Keine offenen Artikel auf der Bring!-Liste.</div>`;
    return;
  }
  container.innerHTML = "";
  items.forEach((item, idx) => {
    const row = document.createElement("div");
    row.className = "item-row";
    row.innerHTML = `
      <input type="checkbox" ${item.selected !== false ? "checked" : ""} />
      <div class="item-info">
        <div class="item-name">${escapeHtml(item.name)}</div>
        ${item.specification ? `<div class="item-sub">${escapeHtml(item.specification)}</div>` : ""}
      </div>
      <div class="qty-control">
        <button class="qty-btn" data-act="dec">-</button>
        <span>${item.quantity || 1}</span>
        <button class="qty-btn" data-act="inc">+</button>
      </div>
    `;
    const chk = row.querySelector("input");
    chk.addEventListener("change", () => {
      state.items[idx].selected = chk.checked;
    });
    row.querySelector('[data-act="dec"]').addEventListener("click", () => {
      state.items[idx].quantity = Math.max(1, (state.items[idx].quantity || 1) - 1);
      renderBringItems();
    });
    row.querySelector('[data-act="inc"]').addEventListener("click", () => {
      state.items[idx].quantity = Math.min(99, (state.items[idx].quantity || 1) + 1);
      renderBringItems();
    });
    container.appendChild(row);
  });
}

function renderCartPreview() {
  const preview = state.cart_preview || {};
  const listEl = document.getElementById("previewItemsList");
  const notesEl = document.getElementById("previewNotes");
  const totalEl = document.getElementById("previewTotal");
  const confirmBtn = document.getElementById("btnConfirmCart");

  notesEl.textContent = preview.notes || "Noch keine Produkte gesucht.";
  totalEl.textContent = formatPrice(preview.estimated_total_cents);

  const items = preview.items || [];
  if (!items.length) {
    listEl.innerHTML = "";
    confirmBtn.disabled = true;
    return;
  }

  confirmBtn.disabled = false;
  listEl.innerHTML = "";
  items.forEach((entry, idx) => {
    const row = document.createElement("div");
    row.className = "item-row";
    const imgHtml = entry.image_url
      ? `<img class="preview-img" src="${escapeHtml(entry.image_url)}" alt="" />`
      : "";
    const sub = entry.status === "not_found"
      ? "Nicht gefunden"
      : `${entry.unit_quantity || ""} ${entry.price_cents ? "• " + formatPrice(entry.price_cents) : ""}`.trim();

    row.innerHTML = `
      <input type="checkbox" ${entry.include ? "checked" : ""} ${entry.status === "not_found" ? "disabled" : ""} />
      ${imgHtml}
      <div class="item-info">
        <div class="item-name">${escapeHtml(entry.product_name || entry.bring_name)}</div>
        <div class="item-sub">Bring!: ${escapeHtml(entry.bring_name)} (${entry.quantity}×) ${sub ? "• " + escapeHtml(sub) : ""}</div>
      </div>
    `;
    const chk = row.querySelector("input");
    chk.addEventListener("change", () => {
      state.cart_preview.items[idx].include = chk.checked;
    });
    listEl.appendChild(row);
  });
}

function renderCartResult() {
  const res = state.cart_result;
  const card = document.getElementById("cartResultCard");
  if (!res || res.status === "idle") {
    card.classList.add("hidden");
    return;
  }
  card.classList.remove("hidden");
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
    a.innerHTML = `<span>${escapeHtml(lnk.name)} (${lnk.quantity}×)</span><span>Öffnen →</span>`;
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
      badge.className = "status-badge ok";
    } else {
      badge.textContent = "Offen";
      badge.className = "status-badge";
    }
  });
}

async function saveGitHubSecret(secretName, secretValue) {
  if (!window.sodium) throw new Error("Verschlüsselung lädt noch, bitte kurz warten.");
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
  document.querySelectorAll(".nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tabId));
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
    showBanner("Haushalts-Verbindung automatisch eingerichtet!", "success");
  } catch {
    // ignore invalid hash
  }
}

document.addEventListener("DOMContentLoaded", () => {
  initSetupFromUrlHash();
  const cfg = getConfig();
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

  document.getElementById("btnRefresh").addEventListener("click", loadState);

  document.getElementById("btnToggleAll").addEventListener("click", () => {
    const allSelected = (state.items || []).every((i) => i.selected !== false);
    (state.items || []).forEach((i) => { i.selected = !allSelected; });
    renderBringItems();
  });

  document.getElementById("btnSyncBring").addEventListener("click", async () => {
    try {
      await triggerWorkflowAndWait("sync-bring.yml", {});
    } catch (err) {
      showBanner(err.message, "error");
    }
  });

  document.getElementById("btnPrepareCart").addEventListener("click", async () => {
    try {
      const selected = (state.items || []).filter((i) => i.selected !== false);
      if (!selected.length) {
        showBanner("Bitte mindestens einen Artikel auswählen.", "error");
        return;
      }
      const { strategy, country } = getConfig();
      const provider = state.selected_provider || "picnic";
      switchTab("tab-cart");
      await triggerWorkflowAndWait("cart-action.yml", {
        action: "prepare_cart",
        provider,
        items_json: JSON.stringify(selected),
        strategy,
        picnic_country: country
      });
    } catch (err) {
      showBanner(err.message, "error");
    }
  });

  document.getElementById("btnConfirmCart").addEventListener("click", async () => {
    try {
      const provider = state.cart_preview?.provider || state.selected_provider || "picnic";
      const items = state.cart_preview?.items || [];
      const markDone = document.getElementById("chkCompleteBring").checked ? "true" : "false";
      const { country } = getConfig();
      await triggerWorkflowAndWait("cart-action.yml", {
        action: "confirm_and_fill_cart",
        provider,
        items_json: JSON.stringify(items),
        mark_done_in_bring: markDone,
        picnic_country: country
      });
      if (markDone === "true") {
        await triggerWorkflowAndWait("sync-bring.yml", {});
      }
    } catch (err) {
      showBanner(err.message, "error");
    }
  });

  document.getElementById("btnSaveConnection").addEventListener("click", async () => {
    localStorage.setItem(STORAGE_REPO, document.getElementById("inpRepo").value.trim());
    localStorage.setItem(STORAGE_TOKEN, document.getElementById("inpToken").value.trim());
    showBanner("Verbindung gespeichert – lade Liste…", "success");
    await loadState();
  });

  document.getElementById("btnShareLink").addEventListener("click", async () => {
    const { repo, token } = getConfig();
    if (!token) {
      showBanner("Bitte zuerst Repo und Token speichern.", "error");
      return;
    }
    const payload = encodeURIComponent(btoa(JSON.stringify({ repo, token })));
    const url = `${location.origin}${location.pathname}#setup=${payload}`;
    await navigator.clipboard.writeText(url);
    showBanner("Einrichtungs-Link kopiert! Einfach per WhatsApp an deine Frau senden.", "success");
  });

  document.getElementById("selCountry").addEventListener("change", (e) => {
    localStorage.setItem(STORAGE_COUNTRY, e.target.value);
  });
  document.getElementById("selStrategy").addEventListener("change", (e) => {
    localStorage.setItem(STORAGE_STRATEGY, e.target.value);
  });

  document.querySelectorAll("[data-save-cred]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.saveCred;
      const email = document.getElementById(`${id}Email`).value.trim();
      const pass = document.getElementById(`${id}Pass`).value;
      if (!email || !pass) {
        showBanner("Bitte E-Mail und Passwort ausfüllen.", "error");
        return;
      }
      const prefix = id.toUpperCase();
      try {
        btn.disabled = true;
        await saveGitHubSecret(`${prefix}_EMAIL`, email);
        await saveGitHubSecret(`${prefix}_PASSWORD`, pass);
        document.getElementById(`${id}Pass`).value = "";
        showBanner(`${id.toUpperCase()}-Zugangsdaten verschlüsselt gespeichert!`, "success");
        state.credentials_configured = { ...(state.credentials_configured || {}), [id]: true };
        renderCredBadges();
      } catch (err) {
        showBanner(err.message, "error");
      } finally {
        btn.disabled = false;
      }
    });
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  loadState();
});
