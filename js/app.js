// ==========================================================================
// Main Application Controller — ChatterPulse (Whole-Team CSV + Avg. Response Time)
// ==========================================================================

import {
  DEFAULT_FIELDS,
  DEFAULT_CHATTERS,
  slugifyFieldKey,
  evaluateChatter,
  formatMetricValue
} from "./grading-engine.js";

import {
  downloadTeamCsvTemplate,
  parseTeamCsvText
} from "./csv-sync.js";

import {
  addChatterNote,
  editChatterNote,
  deleteChatterNote,
  getCurrentWeekLabel,
  createWeeklySnapshotAndReset
} from "./notes-archive.js";

import {
  isCloudEnabled,
  observeManagerAuth,
  loginManagerWithEmail,
  logoutManager,
  loadLocalState,
  saveLocalState,
  subscribeLocalUpdates,
  cloudSaveChatter,
  cloudDeleteChatter,
  cloudSaveConfig,
  cloudSaveArchive,
  subscribeCloudChatters,
  subscribeCloudConfig,
  subscribeCloudArchives
} from "./firebase-config.js";

const AVG_RESPONSE_TIME_FIELD = {
  key: "avg_response_time",
  label: "Avg. Response Time",
  target: 60,
  unit: "sec",
  lowerIsBetter: true
};

function ensureDefaultFieldsWithResponseTime(rawFields) {
  const base =
    Array.isArray(rawFields) && rawFields.length > 0
      ? rawFields.map((f) => ({ ...f }))
      : DEFAULT_FIELDS.map((f) => ({ ...f }));

  const hasResponseTime = base.some(
    (f) =>
      f.key === "avg_response_time" ||
      String(f.label || "").trim().toLowerCase() === "avg. response time"
  );

  if (!hasResponseTime) {
    base.push({ ...AVG_RESPONSE_TIME_FIELD });
  }

  return base;
}

function hydrateChattersWithDefaults(rawChatters, activeFields) {
  const source =
    Array.isArray(rawChatters) && rawChatters.length > 0 ? rawChatters : DEFAULT_CHATTERS;

  return source.map((c, idx) => {
    const fallbackSample = DEFAULT_CHATTERS[idx]?.metrics || {};
    const mergedMetrics = {};

    activeFields.forEach((f) => {
      if (c.metrics && c.metrics[f.key] !== undefined) {
        mergedMetrics[f.key] = Number(c.metrics[f.key]) || 0;
      } else if (f.key === "avg_response_time") {
        mergedMetrics[f.key] = [42, 78, 135][idx] ?? 60;
      } else {
        mergedMetrics[f.key] = Number(fallbackSample[f.key] ?? 0);
      }
    });

    return {
      ...c,
      metrics: mergedMetrics,
      notes: Array.isArray(c.notes) ? c.notes : []
    };
  });
}

const initialFields = ensureDefaultFieldsWithResponseTime(DEFAULT_FIELDS);

let state = {
  weekLabel: getCurrentWeekLabel(),
  fields: initialFields,
  chatters: hydrateChattersWithDefaults(DEFAULT_CHATTERS, initialFields),
  archives: []
};

let authSession = {
  mode: "unconfigured",
  user: null,
  isAuthorized: false
};

let currentTab = "tab-manager";
let activeDetailChatterId = null;
let pendingTeamEntries = null;
let unsubscribeCloudListeners = [];

function setSyncStatus(label, isLive = true) {
  const textEl = document.getElementById("sync-status-text");
  const dotEl = document.getElementById("sync-dot");
  if (textEl) textEl.textContent = label;
  if (dotEl) {
    dotEl.className = `w-2 h-2 rounded-full ${isLive ? "bg-emerald-400 animate-pulse" : "bg-amber-400"}`;
  }
}

function showTeamCsvBanner(message, isError = false) {
  const banner = document.getElementById("team-csv-banner");
  if (!banner) return;
  banner.classList.remove(
    "hidden",
    "bg-red-50",
    "text-red-800",
    "border-red-200",
    "bg-emerald-50",
    "text-emerald-800",
    "border-emerald-200"
  );
  if (isError) {
    banner.classList.add("bg-red-50", "text-red-800", "border-red-200");
  } else {
    banner.classList.add("bg-emerald-50", "text-emerald-800", "border-emerald-200");
  }
  banner.textContent = message;
}

function canAccessManagerViews() {
  if (isCloudEnabled()) {
    return Boolean(authSession.isAuthorized);
  }
  return true;
}

function updateTabAndLockVisibility() {
  const lockScreen = document.getElementById("auth-lock-screen");
  const viewManager = document.getElementById("view-manager");
  const viewUpload = document.getElementById("view-upload");
  const viewArchive = document.getElementById("view-archive");
  const badgeEl = document.getElementById("auth-user-badge");
  const authBtn = document.getElementById("btn-auth-action");

  document.querySelectorAll(".nav-tab").forEach((b) => b.classList.remove("active"));
  document.getElementById(currentTab)?.classList.add("active");

  viewManager.classList.add("hidden");
  viewUpload.classList.add("hidden");
  viewArchive.classList.add("hidden");
  lockScreen.classList.add("hidden");

  if (isCloudEnabled()) {
    if (authSession.isAuthorized && authSession.user) {
      badgeEl.textContent = `UID: ${authSession.user.uid.slice(0, 8)}…`;
      badgeEl.classList.remove("hidden");
      authBtn.textContent = "Sign Out";
    } else {
      badgeEl.textContent = "";
      badgeEl.classList.add("hidden");
      authBtn.textContent = "Sign In";
    }
  } else {
    badgeEl.textContent = "Local Preview Mode";
    badgeEl.classList.remove("hidden");
    authBtn.textContent = "3-UID Setup";
  }

  if (currentTab === "tab-upload") {
    viewUpload.classList.remove("hidden");
    return;
  }

  if (!canAccessManagerViews()) {
    lockScreen.classList.remove("hidden");
    return;
  }

  if (currentTab === "tab-manager") {
    viewManager.classList.remove("hidden");
  } else if (currentTab === "tab-archive") {
    viewArchive.classList.remove("hidden");
  }
}

async function persistFullState() {
  saveLocalState(state);
  if (isCloudEnabled() && authSession.isAuthorized) {
    await cloudSaveConfig({
      weekLabel: state.weekLabel,
      fields: state.fields
    });
    for (const chatter of state.chatters) {
      await cloudSaveChatter(chatter);
    }
  }
}

async function upsertChatter(chatter) {
  const idx = state.chatters.findIndex((c) => c.id === chatter.id);
  if (idx >= 0) {
    state.chatters[idx] = chatter;
  } else {
    state.chatters.push(chatter);
  }
  saveLocalState(state);
  if (isCloudEnabled() && authSession.isAuthorized) {
    await cloudSaveChatter(chatter);
  }
  renderAll();
}

async function removeChatter(chatterId) {
  state.chatters = state.chatters.filter((c) => c.id !== chatterId);
  saveLocalState(state);
  if (isCloudEnabled() && authSession.isAuthorized) {
    await cloudDeleteChatter(chatterId);
  }
  renderAll();
}

// ==========================================================================
// Rendering Functions
// ==========================================================================

function renderAll() {
  const weekEl = document.getElementById("active-week-label");
  if (weekEl) weekEl.textContent = `Active Week: ${state.weekLabel}`;

  renderSummaryStats();
  renderChatterGrid();
  renderFieldsManager();
  renderArchiveView();
  updateTabAndLockVisibility();

  if (activeDetailChatterId) {
    const refreshed = state.chatters.find((c) => c.id === activeDetailChatterId);
    if (refreshed) renderChatterDetailModal(refreshed);
  }
}

function renderSummaryStats() {
  let teamRevenue = 0;
  let scoreSum = 0;
  let greenCount = 0;
  let redCount = 0;

  state.chatters.forEach((chatter) => {
    teamRevenue += Number(chatter.metrics?.total_revenue || 0);
    const evalRes = evaluateChatter(chatter, state.fields);
    scoreSum += evalRes.averageScore;
    if (evalRes.glow === "green") greenCount++;
    if (evalRes.glow === "red") redCount++;
  });

  const avgGrade =
    state.chatters.length > 0 ? (scoreSum / state.chatters.length).toFixed(1) : "0.0";

  document.getElementById("stat-team-rev").textContent = `$${teamRevenue.toLocaleString()}`;
  document.getElementById("stat-team-avg").textContent = `${avgGrade}%`;
  document.getElementById("stat-green-count").textContent = String(greenCount);
  document.getElementById("stat-red-count").textContent = String(redCount);
}

function renderChatterGrid() {
  const grid = document.getElementById("chatter-grid");
  const searchQuery = (document.getElementById("search-chatter")?.value || "").toLowerCase().trim();
  const glowFilter = document.getElementById("filter-glow")?.value || "all";

  const evaluated = state.chatters
    .map((chatter) => ({
      chatter,
      evaluation: evaluateChatter(chatter, state.fields)
    }))
    .filter(({ chatter, evaluation }) => {
      const matchesName = !searchQuery || chatter.name.toLowerCase().includes(searchQuery);
      const matchesGlow = glowFilter === "all" || evaluation.glow === glowFilter;
      return matchesName && matchesGlow;
    })
    .sort((a, b) => b.evaluation.averageScore - a.evaluation.averageScore);

  if (evaluated.length === 0) {
    grid.innerHTML = `
      <div class="col-span-full bg-white rounded-2xl p-10 text-center border border-[#E6DCD5]">
        <p class="font-semibold text-[#5D4037]">No chatters match your current filter.</p>
        <p class="text-xs text-[#8D6E63] mt-1">Click "+ Add Chatter" above or import a Team CSV to populate your roster.</p>
      </div>
    `;
    return;
  }

  grid.innerHTML = evaluated
    .map(({ chatter, evaluation }) => {
      const glowClass =
        evaluation.glow === "green"
          ? "glow-green"
          : evaluation.glow === "yellow"
          ? "glow-yellow"
          : "glow-red";

      const badgeStyle =
        evaluation.glow === "green"
          ? "bg-emerald-100 text-emerald-800 border-emerald-300"
          : evaluation.glow === "yellow"
          ? "bg-amber-100 text-amber-800 border-amber-300"
          : "bg-red-100 text-red-800 border-red-300";

      const barColor =
        evaluation.glow === "green"
          ? "bg-emerald-500"
          : evaluation.glow === "yellow"
          ? "bg-amber-500"
          : "bg-red-500";

      const fieldRowsHtml = evaluation.fieldBreakdown
        .map(
          (item) => `
          <div class="py-1.5 border-b border-[#F5EFEA] last:border-none">
            <div class="flex items-center justify-between text-xs">
              <span class="font-medium text-[#4E342E] truncate pr-2">${escapeHtml(item.label)}</span>
              <span class="font-bold text-[#3E2723] shrink-0">
                ${formatMetricValue(item.rawValue, item.unit)}
                <span class="text-[11px] font-semibold text-[#8D6E63]">(${item.mark.toFixed(0)}%)</span>
              </span>
            </div>
            <div class="mark-track mt-1">
              <div class="mark-fill ${barColor}" style="width: ${item.mark}%"></div>
            </div>
          </div>
        `
        )
        .join("");

      const latestNote =
        Array.isArray(chatter.notes) && chatter.notes.length > 0
          ? chatter.notes[0].text
          : "No coaching notes yet.";

      const updatedTime = chatter.lastUpdated
        ? new Date(chatter.lastUpdated).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        : "—";

      return `
        <article class="chatter-card ${glowClass} p-5 flex flex-col justify-between space-y-4">
          <div class="space-y-3">
            <div class="flex items-start justify-between gap-2">
              <div>
                <h3 class="font-bold text-lg text-[#2C1A12] leading-tight">${escapeHtml(chatter.name)}</h3>
                <p class="text-xs text-[#8D6E63] mt-0.5">${escapeHtml(chatter.shift || "Assigned Shift")} • Sync ${updatedTime}</p>
              </div>
              <div class="text-right shrink-0">
                <span class="inline-block px-3 py-1 rounded-full text-xs font-extrabold border ${badgeStyle}">
                  ${evaluation.averageScore.toFixed(1)}%
                </span>
                <p class="text-[10px] font-bold uppercase tracking-wide text-[#6D4C41] mt-1">${evaluation.tierLabel.split(" ")[0]} Glow</p>
              </div>
            </div>

            <div class="mark-track">
              <div class="mark-fill ${barColor}" style="width: ${evaluation.averageScore}%"></div>
            </div>

            <div class="bg-[#FAF7F5] rounded-xl p-3 border border-[#EFEBE9] max-h-60 overflow-y-auto">
              ${fieldRowsHtml}
            </div>

            <div class="bg-[#FAF7F5] rounded-xl p-3 border border-[#E6DCD5]">
              <p class="text-[10px] font-bold uppercase tracking-wider text-[#8D6E63]">Latest Note (${(chatter.notes || []).length})</p>
              <p class="text-xs text-[#3E2723] mt-1 line-clamp-2">${escapeHtml(latestNote)}</p>
            </div>
          </div>

          <div class="flex items-center justify-between pt-2 border-t border-[#EFEBE9] gap-2">
            <button data-open-detail="${chatter.id}" class="flex-1 bg-[#3E2723] hover:bg-[#5D4037] text-white text-xs font-bold py-2 px-3 rounded-xl transition">
              Edit & Notes
            </button>
            <button data-delete-chatter="${chatter.id}" class="bg-[#EFEBE9] hover:bg-red-100 text-[#5D4037] hover:text-red-700 text-xs font-bold py-2 px-3 rounded-xl transition">
              Delete
            </button>
          </div>
        </article>
      `;
    })
    .join("");

  grid.querySelectorAll("[data-open-detail]").forEach((btn) => {
    btn.addEventListener("click", () => openChatterDetailModal(btn.dataset.openDetail));
  });

  grid.querySelectorAll("[data-delete-chatter]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.deleteChatter;
      const target = state.chatters.find((c) => c.id === id);
      if (confirm(`Delete chatter "${target?.name || id}" and all their data?`)) {
        await removeChatter(id);
      }
    });
  });
}

function renderFieldsManager() {
  const list = document.getElementById("fields-manager-list");
  if (!list) return;

  list.innerHTML = state.fields
    .map(
      (field) => `
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-[#FAF7F5] border border-[#E6DCD5] rounded-xl p-3">
        <div>
          <p class="text-xs font-bold text-[#3E2723]">${escapeHtml(field.label)}</p>
          <p class="text-[11px] text-[#8D6E63]">
            Key: <code>${field.key}</code> • Unit: <strong>${field.unit || "Count"}</strong>
            ${field.lowerIsBetter ? " • Lower = Better" : " • Higher = Better"}
          </p>
        </div>
        <div class="flex items-center gap-2">
          <label class="text-[11px] font-semibold text-[#5D4037]">Target:</label>
          <input type="number" step="any" min="0.01" data-target-key="${field.key}" value="${field.target}" class="w-24 bg-white border border-[#D7CCC8] rounded-lg px-2.5 py-1 text-xs font-semibold text-[#3E2723]" />
          <button type="button" data-delete-field="${field.key}" class="bg-[#EFEBE9] hover:bg-red-100 text-[#5D4037] hover:text-red-700 text-xs font-bold px-2.5 py-1 rounded-lg">
            Remove
          </button>
        </div>
      </div>
    `
    )
    .join("");

  list.querySelectorAll("[data-target-key]").forEach((input) => {
    input.addEventListener("change", async (e) => {
      const key = e.target.dataset.targetKey;
      const val = Number(e.target.value);
      if (val > 0) {
        state.fields = state.fields.map((f) => (f.key === key ? { ...f, target: val } : f));
        await persistFullState();
        renderAll();
      }
    });
  });

  list.querySelectorAll("[data-delete-field]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (state.fields.length <= 1) {
        alert("At least one tracked field must remain.");
        return;
      }
      const key = btn.dataset.deleteField;
      state.fields = state.fields.filter((f) => f.key !== key);
      await persistFullState();
      renderAll();
    });
  });
}

function openChatterDetailModal(chatterId) {
  const chatter = state.chatters.find((c) => c.id === chatterId);
  if (!chatter) return;
  activeDetailChatterId = chatterId;
  renderChatterDetailModal(chatter);
  document.getElementById("modal-chatter-detail").classList.remove("hidden");
}

function renderChatterDetailModal(chatter) {
  const evaluation = evaluateChatter(chatter, state.fields);
  document.getElementById("detail-chatter-name").textContent = chatter.name;
  document.getElementById("detail-chatter-meta").textContent = `${chatter.shift || "Shift"} • PIN: ${chatter.pin || "—"}`;
  document.getElementById("detail-live-score").textContent = `${evaluation.averageScore.toFixed(1)}% (${evaluation.glow.toUpperCase()})`;

  const inputsContainer = document.getElementById("detail-metrics-inputs");
  inputsContainer.innerHTML = state.fields
    .map(
      (f) => `
      <div class="bg-[#FAF7F5] p-2.5 rounded-xl border border-[#E6DCD5]">
        <label class="block text-[11px] font-bold text-[#5D4037] mb-1">${escapeHtml(f.label)} ${f.unit ? `(${f.unit})` : ""}</label>
        <input type="number" step="any" min="0" name="metric_${f.key}" value="${Number(chatter.metrics?.[f.key] ?? 0)}" class="w-full bg-white border border-[#D7CCC8] rounded-lg px-2.5 py-1.5 text-xs font-semibold text-[#3E2723]" />
      </div>
    `
    )
    .join("");

  const notesList = document.getElementById("chatter-notes-list");
  const notes = Array.isArray(chatter.notes) ? chatter.notes : [];

  if (notes.length === 0) {
    notesList.innerHTML = `<p class="text-xs text-[#8D6E63] italic">No notes recorded for ${escapeHtml(chatter.name)} yet.</p>`;
  } else {
    notesList.innerHTML = notes
      .map(
        (note) => `
        <div class="bg-[#FAF7F5] border border-[#E6DCD5] rounded-xl p-3 space-y-2" data-note-id="${note.id}">
          <div class="flex items-center justify-between text-[10px] text-[#8D6E63]">
            <span>Saved: ${new Date(note.updatedAt || note.createdAt).toLocaleString()}</span>
            <div class="flex items-center gap-2">
              <button type="button" data-edit-note="${note.id}" class="font-bold text-[#5D4037] hover:text-[#2C1A12]">Edit</button>
              <button type="button" data-del-note="${note.id}" class="font-bold text-red-600 hover:text-red-800">Delete</button>
            </div>
          </div>
          <p class="note-text text-xs text-[#2C1A12] whitespace-pre-wrap">${escapeHtml(note.text)}</p>
        </div>
      `
      )
      .join("");

    notesList.querySelectorAll("[data-edit-note]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const noteId = btn.dataset.editNote;
        const currentNote = notes.find((n) => n.id === noteId);
        const updatedText = prompt("Edit coaching note:", currentNote?.text || "");
        if (updatedText !== null && updatedText.trim() !== "") {
          const updatedChatter = editChatterNote(chatter, noteId, updatedText);
          await upsertChatter(updatedChatter);
        }
      });
    });

    notesList.querySelectorAll("[data-del-note]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const noteId = btn.dataset.delNote;
        const updatedChatter = deleteChatterNote(chatter, noteId);
        await upsertChatter(updatedChatter);
      });
    });
  }
}

function renderArchiveView() {
  const container = document.getElementById("archive-list");
  const filterSelect = document.getElementById("archive-week-filter");
  if (!container || !filterSelect) return;

  const currentFilter = filterSelect.value;
  filterSelect.innerHTML = `<option value="all">All Archived Weeks (${state.archives.length})</option>`;
  state.archives.forEach((snap) => {
    const opt = document.createElement("option");
    opt.value = snap.id;
    opt.textContent = `${snap.weekLabel} — Team Avg ${snap.teamAverage}%`;
    filterSelect.appendChild(opt);
  });
  if (currentFilter) filterSelect.value = currentFilter;

  const visibleArchives =
    currentFilter && currentFilter !== "all"
      ? state.archives.filter((a) => a.id === currentFilter)
      : state.archives;

  if (visibleArchives.length === 0) {
    container.innerHTML = `
      <div class="bg-white rounded-2xl p-8 text-center border border-[#E6DCD5]">
        <p class="font-semibold text-[#5D4037]">No archived weeks yet.</p>
        <p class="text-xs text-[#8D6E63] mt-1">Click "End Week & Reset" on the Manager Dashboard to archive everything into Past Weeks.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = visibleArchives
    .map(
      (snap) => `
      <div class="bg-white rounded-2xl p-5 border border-[#E6DCD5] shadow-sm space-y-4">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between border-b border-[#EFEBE9] pb-3 gap-2">
          <div>
            <h3 class="font-bold text-base text-[#3E2723]">${escapeHtml(snap.weekLabel)}</h3>
            <p class="text-xs text-[#8D6E63]">Archived ${new Date(snap.archivedAt).toLocaleString()} • Total Rev: $${Number(snap.totalRevenueArchived || 0).toLocaleString()}</p>
          </div>
          <span class="px-3 py-1 rounded-full bg-[#EFEBE9] text-[#3E2723] text-xs font-extrabold self-start sm:self-auto">
            Team Avg: ${snap.teamAverage}%
          </span>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          ${(snap.chatters || [])
            .map((c) => {
              const pillColor =
                c.glow === "green"
                  ? "bg-emerald-50 border-emerald-300 text-emerald-900"
                  : c.glow === "yellow"
                  ? "bg-amber-50 border-amber-300 text-amber-900"
                  : "bg-red-50 border-red-300 text-red-900";

              const breakdownHtml = (c.fieldBreakdown || [])
                .map(
                  (fb) => `
                  <div class="flex justify-between text-[11px] py-0.5 border-b border-black/5 last:border-none">
                    <span>${escapeHtml(fb.label)}</span>
                    <span class="font-bold">${formatMetricValue(fb.rawValue, fb.unit)} (${Number(fb.mark).toFixed(0)}%)</span>
                  </div>
                `
                )
                .join("");

              const notesHtml = (c.notesSnapshot || []).length
                ? (c.notesSnapshot || [])
                    .map((n) => `<p class="text-[11px] bg-white/80 p-1.5 rounded border border-black/10 mt-1">${escapeHtml(n.text)}</p>`)
                    .join("")
                : `<p class="text-[11px] opacity-70 mt-1">No notes saved that week.</p>`;

              return `
                <div class="p-4 rounded-xl border ${pillColor} space-y-2.5">
                  <div class="flex items-center justify-between font-bold text-sm">
                    <span>${escapeHtml(c.name)}</span>
                    <span>${Number(c.averageScore).toFixed(1)}% (${String(c.glow || "").toUpperCase()})</span>
                  </div>
                  <div class="bg-white/70 rounded-lg p-2 max-h-40 overflow-y-auto">
                    ${breakdownHtml}
                  </div>
                  <div>
                    <p class="text-[10px] font-bold uppercase tracking-wider opacity-75">Archived Notes (${(c.notesSnapshot || []).length})</p>
                    ${notesHtml}
                  </div>
                </div>
              `;
            })
            .join("")}
        </div>
      </div>
    `
    )
    .join("");
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function applyTeamCsvEntries(entries, bannerId, previewBoxId, previewListId, previewCountId, inputId) {
  const feedback = document.getElementById(bannerId);
  const previewBox = document.getElementById(previewBoxId);
  const previewList = document.getElementById(previewListId);
  const previewCount = document.getElementById(previewCountId);

  const matched = [];
  const unmatched = [];

  for (const entry of entries) {
    const target = state.chatters.find(
      (c) =>
        c.name.trim().toLowerCase() === entry.chatterName.toLowerCase() ||
        c.id.toLowerCase() === entry.chatterName.toLowerCase()
    );
    if (target) {
      const simEval = evaluateChatter({ ...target, metrics: entry.metrics }, state.fields);
      matched.push({ target, entry, simEval });
    } else {
      unmatched.push(entry.chatterName);
    }
  }

  if (matched.length === 0) {
    if (feedback) {
      feedback.className = "rounded-2xl p-4 text-xs sm:text-sm font-semibold border bg-red-50 text-red-800 border-red-200";
      feedback.textContent = `No CSV chatter names matched your roster (${unmatched.join(", ")}). Add chatters first via "+ Add Chatter".`;
    }
    if (inputId) document.getElementById(inputId).value = "";
    return;
  }

  if (bannerId === "team-csv-banner") {
    for (const { target, entry } of matched) {
      const updated = {
        ...target,
        shift: entry.shift || target.shift,
        metrics: { ...(target.metrics || {}), ...entry.metrics },
        lastUpdated: new Date().toISOString()
      };
      const idx = state.chatters.findIndex((c) => c.id === target.id);
      if (idx >= 0) state.chatters[idx] = updated;
      if (isCloudEnabled() && authSession.isAuthorized) {
        await cloudSaveChatter(updated);
      }
    }
    saveLocalState(state);
    renderAll();
    if (inputId) document.getElementById(inputId).value = "";
    showTeamCsvBanner(
      unmatched.length > 0
        ? `Updated ${matched.length} chatter(s). Skipped unmatched: ${unmatched.join(", ")}`
        : `Team CSV imported! Updated all ${matched.length} chatter(s) on the Manager Dashboard.`,
      unmatched.length > 0
    );
    return;
  }

  pendingTeamEntries = matched;
  if (previewCount) previewCount.textContent = `${matched.length} Matched`;
  if (previewList) {
    previewList.innerHTML = matched
      .map(
        ({ target, simEval }) => `
        <div class="flex items-center justify-between bg-white p-3 rounded-xl border border-[#E6DCD5]">
          <span class="font-bold text-[#3E2723]">${escapeHtml(target.name)}</span>
          <span class="font-extrabold text-[#5D4037]">${simEval.averageScore.toFixed(1)}% • ${simEval.glow.toUpperCase()}</span>
        </div>
      `
      )
      .join("");
  }
  if (feedback) {
    feedback.className = "rounded-xl p-4 text-xs sm:text-sm font-medium bg-emerald-50 text-emerald-700";
    feedback.textContent =
      unmatched.length > 0
        ? `Ready to apply ${matched.length} chatter(s). Skipped unmatched: ${unmatched.join(", ")}`
        : `Validated ${matched.length} chatter(s) for whole-team sync.`;
  }
  if (previewBox) previewBox.classList.remove("hidden");
}

// ==========================================================================
// Event Listeners & Auth Observer Setup
// ==========================================================================

function bindEvents() {
  const tabs = ["tab-manager", "tab-upload", "tab-archive"];
  tabs.forEach((tabId) => {
    document.getElementById(tabId)?.addEventListener("click", () => {
      currentTab = tabId;
      updateTabAndLockVisibility();
    });
  });

  document.getElementById("btn-auth-action")?.addEventListener("click", async () => {
    if (!isCloudEnabled()) {
      alert("Open js/firebase-config.js and paste your Firebase project config + your 3 authorized manager UIDs.");
      return;
    }
    if (authSession.isAuthorized) {
      await logoutManager();
    } else {
      currentTab = "tab-manager";
      updateTabAndLockVisibility();
      document.getElementById("login-email")?.focus();
    }
  });

  document.getElementById("form-manager-login")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errBox = document.getElementById("login-error");
    const submitBtn = document.getElementById("btn-login-submit");
    errBox.classList.add("hidden");
    submitBtn.disabled = true;
    submitBtn.textContent = "Verifying UID...";

    try {
      const email = document.getElementById("login-email").value.trim();
      const password = document.getElementById("login-password").value;
      await loginManagerWithEmail(email, password);
      e.target.reset();
    } catch (err) {
      errBox.textContent = err.message || "Authentication failed.";
      errBox.classList.remove("hidden");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Authenticate & Unlock";
    }
  });

  document.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById(btn.dataset.closeModal)?.classList.add("hidden");
      if (btn.dataset.closeModal === "modal-chatter-detail") {
        activeDetailChatterId = null;
      }
    });
  });

  document.getElementById("search-chatter")?.addEventListener("input", renderChatterGrid);
  document.getElementById("filter-glow")?.addEventListener("change", renderChatterGrid);
  document.getElementById("archive-week-filter")?.addEventListener("change", renderArchiveView);

  // Manager Dashboard Team CSV Template & Direct Import
  document.getElementById("btn-download-team-template")?.addEventListener("click", () => {
    downloadTeamCsvTemplate(state.chatters, state.fields);
  });

  document.getElementById("team-csv-input")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const parsed = parseTeamCsvText(text, state.fields);
    if (!parsed.ok) {
      e.target.value = "";
      showTeamCsvBanner(`Team CSV Import Failed: ${parsed.error}`, true);
      return;
    }
    await applyTeamCsvEntries(parsed.entries, "team-csv-banner", null, null, null, "team-csv-input");
  });

  // Whole-Team CSV Portal Template, Preview & Apply
  document.getElementById("btn-portal-download-team-template")?.addEventListener("click", () => {
    downloadTeamCsvTemplate(state.chatters, state.fields);
  });

  document.getElementById("portal-team-csv-input")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    const feedback = document.getElementById("portal-upload-feedback");
    const previewBox = document.getElementById("portal-preview-box");
    previewBox.classList.add("hidden");
    feedback.classList.remove("hidden", "bg-red-50", "text-red-700", "bg-emerald-50", "text-emerald-700");

    if (!file) return;
    const text = await file.text();
    const parsed = parseTeamCsvText(text, state.fields);

    if (!parsed.ok) {
      feedback.classList.add("bg-red-50", "text-red-700");
      feedback.textContent = parsed.error;
      e.target.value = "";
      return;
    }

    await applyTeamCsvEntries(
      parsed.entries,
      "portal-upload-feedback",
      "portal-preview-box",
      "portal-preview-list",
      "portal-preview-count",
      "portal-team-csv-input"
    );
  });

  document.getElementById("btn-confirm-portal-team-submit")?.addEventListener("click", async () => {
    if (!Array.isArray(pendingTeamEntries) || pendingTeamEntries.length === 0) return;

    for (const { target, entry } of pendingTeamEntries) {
      const updated = {
        ...target,
        shift: entry.shift || target.shift,
        metrics: { ...(target.metrics || {}), ...entry.metrics },
        lastUpdated: new Date().toISOString()
      };
      const idx = state.chatters.findIndex((c) => c.id === target.id);
      if (idx >= 0) state.chatters[idx] = updated;
      if (isCloudEnabled() && authSession.isAuthorized) {
        await cloudSaveChatter(updated);
      }
    }

    const appliedCount = pendingTeamEntries.length;
    pendingTeamEntries = null;
    document.getElementById("portal-team-csv-input").value = "";
    document.getElementById("portal-preview-box").classList.add("hidden");
    saveLocalState(state);
    renderAll();

    const feedback = document.getElementById("portal-upload-feedback");
    feedback.className = "rounded-xl p-4 text-xs sm:text-sm font-medium bg-emerald-50 text-emerald-700";
    feedback.textContent = `Applied team CSV to ${appliedCount} chatter(s) on the Manager Dashboard.`;
  });

  // Add Chatter
  document.getElementById("btn-open-add-chatter")?.addEventListener("click", () => {
    document.getElementById("modal-add-chatter").classList.remove("hidden");
  });

  document.getElementById("form-add-chatter")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = document.getElementById("new-chatter-name").value.trim();
    const shift = document.getElementById("new-chatter-shift").value.trim() || "Assigned Shift";
    const pin = document.getElementById("new-chatter-pin").value.trim() || "0000";
    if (!name) return;

    const zeroMetrics = {};
    state.fields.forEach((f) => {
      zeroMetrics[f.key] = 0;
    });

    await upsertChatter({
      id: `chatter_${Date.now()}`,
      name,
      shift,
      pin,
      metrics: zeroMetrics,
      notes: [],
      lastUpdated: new Date().toISOString()
    });

    e.target.reset();
    document.getElementById("modal-add-chatter").classList.add("hidden");
  });

  // Save edited metrics from detail modal
  document.getElementById("form-edit-metrics")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!activeDetailChatterId) return;
    const chatter = state.chatters.find((c) => c.id === activeDetailChatterId);
    if (!chatter) return;

    const formData = new FormData(e.target);
    const updatedMetrics = { ...(chatter.metrics || {}) };

    state.fields.forEach((f) => {
      const val = Number(formData.get(`metric_${f.key}`));
      updatedMetrics[f.key] = Number.isFinite(val) && val >= 0 ? val : 0;
    });

    await upsertChatter({
      ...chatter,
      metrics: updatedMetrics,
      lastUpdated: new Date().toISOString()
    });
  });

  // Add coaching note
  document.getElementById("btn-add-note")?.addEventListener("click", async () => {
    if (!activeDetailChatterId) return;
    const input = document.getElementById("new-note-input");
    const text = input.value.trim();
    if (!text) return;

    const chatter = state.chatters.find((c) => c.id === activeDetailChatterId);
    if (!chatter) return;

    const updated = addChatterNote(chatter, text);
    input.value = "";
    await upsertChatter(updated);
  });

  // Manage Fields modal + Add new field with sec / min / lowerIsBetter
  document.getElementById("btn-open-fields-modal")?.addEventListener("click", () => {
    renderFieldsManager();
    document.getElementById("modal-fields").classList.remove("hidden");
  });

  document.getElementById("form-add-field")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const label = document.getElementById("new-field-label").value.trim();
    const target = Number(document.getElementById("new-field-target").value);
    const unit = document.getElementById("new-field-unit").value;
    const checkedLower = document.getElementById("new-field-lower-better").checked;

    if (!label || !Number.isFinite(target) || target <= 0) {
      alert("Enter a field name and a target greater than 0.");
      return;
    }

    let key = slugifyFieldKey(label);
    if (state.fields.some((f) => f.key === key)) {
      key = `${key}_${Math.floor(Math.random() * 100)}`;
    }

    const lowerIsBetter =
      checkedLower || unit === "sec" || unit === "min" || /response.?time|latency|delay/i.test(label);

    state.fields.push({ key, label, target, unit, lowerIsBetter });
    state.chatters = state.chatters.map((c) => ({
      ...c,
      metrics: { ...(c.metrics || {}), [key]: 0 }
    }));

    await persistFullState();
    e.target.reset();
    renderAll();
  });

  // Full Weekly Reset -> Saves Everything to Past Weeks & Resets Active Metrics
  document.getElementById("btn-reset-week")?.addEventListener("click", async () => {
    if (!confirm("Archive ALL weekly data, fields, grades, and notes into Past Weeks, then reset active weekly metrics to 0?")) {
      return;
    }

    const { snapshot, resetChatters } = createWeeklySnapshotAndReset(
      state.chatters,
      state.fields,
      state.weekLabel
    );

    state.archives = [snapshot, ...state.archives];
    state.chatters = resetChatters;
    state.weekLabel = getCurrentWeekLabel(new Date(Date.now() + 7 * 24 * 60 * 60 * 1000));

    saveLocalState(state);
    if (isCloudEnabled() && authSession.isAuthorized) {
      await cloudSaveArchive(snapshot);
      await persistFullState();
    }
    renderAll();
  });
}

function startCloudSubscriptions() {
  unsubscribeCloudListeners.forEach((fn) => fn());
  unsubscribeCloudListeners = [];

  if (!isCloudEnabled() || !authSession.isAuthorized) return;

  setSyncStatus("Firestore Auth Sync", true);

  unsubscribeCloudListeners.push(
    subscribeCloudConfig((cfg) => {
      if (cfg.fields) state.fields = ensureDefaultFieldsWithResponseTime(cfg.fields);
      if (cfg.weekLabel) state.weekLabel = cfg.weekLabel;
      state.chatters = hydrateChattersWithDefaults(state.chatters, state.fields);
      saveLocalState(state);
      renderAll();
    })
  );

  unsubscribeCloudListeners.push(
    subscribeCloudChatters((cloudChatters) => {
      if (cloudChatters.length > 0) {
        state.chatters = hydrateChattersWithDefaults(cloudChatters, state.fields);
        saveLocalState(state);
        renderAll();
      }
    })
  );

  unsubscribeCloudListeners.push(
    subscribeCloudArchives((cloudArchives) => {
      state.archives = cloudArchives;
      saveLocalState(state);
      renderArchiveView();
    })
  );
}

async function init() {
  const saved = loadLocalState();
  const resolvedFields = ensureDefaultFieldsWithResponseTime(saved?.fields);

  if (saved) {
    state = {
      weekLabel: saved.weekLabel || getCurrentWeekLabel(),
      fields: resolvedFields,
      chatters: hydrateChattersWithDefaults(saved.chatters, resolvedFields),
      archives: Array.isArray(saved.archives) ? saved.archives : []
    };
  } else {
    state = {
      weekLabel: getCurrentWeekLabel(),
      fields: resolvedFields,
      chatters: hydrateChattersWithDefaults(DEFAULT_CHATTERS, resolvedFields),
      archives: []
    };
    saveLocalState(state);
  }

  bindEvents();
  renderAll();

  subscribeLocalUpdates((incoming) => {
    const nextFields = ensureDefaultFieldsWithResponseTime(incoming.fields || state.fields);
    state = {
      ...state,
      ...incoming,
      fields: nextFields,
      chatters: hydrateChattersWithDefaults(incoming.chatters || state.chatters, nextFields)
    };
    renderAll();
  });

  observeManagerAuth((session) => {
    authSession = session;

    if (session.rejectedUid) {
      const errBox = document.getElementById("login-error");
      if (errBox) {
        errBox.textContent = `Account UID (${session.rejectedUid}) is not authorized. Only the 3 configured UIDs can unlock.`;
        errBox.classList.remove("hidden");
      }
    }

    if (session.mode === "unconfigured") {
      setSyncStatus("Local Mode (Add Firebase Keys)", true);
    } else if (session.isAuthorized) {
      setSyncStatus("3-UID Verified Sync", true);
      startCloudSubscriptions();
    } else {
      unsubscribeCloudListeners.forEach((fn) => fn());
      unsubscribeCloudListeners = [];
      setSyncStatus("Locked — Sign In Required", false);
    }

    updateTabAndLockVisibility();
  });
}

init();