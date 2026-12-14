// ==========================================================================
// Main Application Controller — ChatterPulse
// (4-Tier Grading 0-39/40-69/70-84/85-100 + Custom Tier Labels/Colors
//  + Side-by-Side Comparison + PNG Export + Streak & Trend Tracking
//  + Admin-Only Shift Commission, Optional Auto Bonus & Metrics Generator)
// ==========================================================================

import {
  DEFAULT_FIELDS,
  DEFAULT_CHATTERS,
  DEFAULT_TIER_CONFIG,
  normalizeTierConfig,
  hexToRgba,
  slugifyFieldKey,
  evaluateChatter,
  computeChatterTrendAndStreak,
  formatMetricValue
} from "./grading-engine.js";

import {
  downloadTeamCsvTemplate,
  parseTeamCsvText,
  cleanMemberName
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
  target: 120,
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
        mergedMetrics[f.key] = [42, 65, 135][idx] ?? 60;
      } else {
        mergedMetrics[f.key] = Number(fallbackSample[f.key] ?? 0);
      }
    });

    return {
      ...c,
      commissionRate: Number.isFinite(Number(c.commissionRate)) ? Number(c.commissionRate) : 10,
      bonusRate: Number.isFinite(Number(c.bonusRate)) ? Number(c.bonusRate) : 0,
      bonusThreshold: Number.isFinite(Number(c.bonusThreshold)) ? Number(c.bonusThreshold) : 0,
      managerOverrideRate: Number.isFinite(Number(c.managerOverrideRate))
        ? Number(c.managerOverrideRate)
        : 0,
      metrics: mergedMetrics,
      notes: Array.isArray(c.notes) ? c.notes : []
    };
  });
}

function findMatchingChatter(chatters, entry) {
  const targetClean = cleanMemberName(entry.chatterName).toLowerCase();
  const targetRaw = String(entry.rawMember || "").trim().toLowerCase();

  return chatters.find((c) => {
    const existingClean = cleanMemberName(c.name).toLowerCase();
    const existingRaw = String(c.name || "").trim().toLowerCase();
    return (
      existingClean === targetClean ||
      existingRaw === targetClean ||
      existingRaw === targetRaw ||
      c.id.toLowerCase() === targetClean
    );
  });
}

function detectShiftBucket(chatter) {
  if (chatter.shiftBucket && ["morning", "evening", "night"].includes(chatter.shiftBucket)) {
    return chatter.shiftBucket;
  }
  const s = String(chatter.shift || "").toLowerCase();
  if (s.includes("morning")) return "morning";
  if (s.includes("evening")) return "evening";
  if (s.includes("night")) return "night";
  return "night";
}

function formatDateRangeUppercase(weekLabel) {
  const clean = String(weekLabel || "").replace(/,\s*\d{4}/g, "").toUpperCase();
  return clean || "CURRENT WEEK";
}

function computeChatterPayBreakdown(chatter) {
  const m = chatter.metrics || {};
  const netSales = Number(m.total_revenue || 0);
  const totalChats = Number(m.total_chats || 0);
  const revPerChat =
    Number(m.avg_rev_per_chat || 0) > 0
      ? Number(m.avg_rev_per_chat)
      : totalChats > 0
      ? netSales / totalChats
      : 0;
  const ppvOpenRate = Number(m.ppv_open_rate || 0);

  const commRate = Number.isFinite(Number(chatter.commissionRate))
    ? Number(chatter.commissionRate)
    : 10;
  const bonusRate = Number.isFinite(Number(chatter.bonusRate)) ? Number(chatter.bonusRate) : 0;
  const bonusThreshold = Number.isFinite(Number(chatter.bonusThreshold))
    ? Number(chatter.bonusThreshold)
    : 0;
  const overrideRate = Number.isFinite(Number(chatter.managerOverrideRate))
    ? Number(chatter.managerOverrideRate)
    : 0;

  const basePay = (netSales * commRate) / 100;
  const meetsThreshold = netSales >= bonusThreshold;
  const autoBonus = bonusRate > 0 && meetsThreshold ? (netSales * bonusRate) / 100 : 0;
  const totalChatterPay = basePay + autoBonus;

  const mgrPay = overrideRate > 0 ? (netSales * overrideRate) / 100 : basePay;

  return {
    netSales,
    totalChats,
    revPerChat,
    ppvOpenRate,
    commRate,
    bonusRate,
    bonusThreshold,
    meetsThreshold,
    basePay,
    autoBonus,
    totalChatterPay,
    overrideRate,
    mgrPay
  };
}

const initialFields = ensureDefaultFieldsWithResponseTime(DEFAULT_FIELDS);

let state = {
  weekLabel: getCurrentWeekLabel(),
  agencyTitle: "YESP AGENCY",
  reportDateRange: "",
  fields: initialFields,
  chatters: hydrateChattersWithDefaults(DEFAULT_CHATTERS, initialFields),
  groups: [],
  tierConfig: normalizeTierConfig(DEFAULT_TIER_CONFIG),
  archives: []
};

let authSession = isCloudEnabled()
  ? {
      mode: "loading",
      user: null,
      role: "none",
      isAuthorized: false,
      canEdit: false
    }
  : {
      mode: "unconfigured",
      user: null,
      role: "admin",
      isAuthorized: true,
      canEdit: true
    };

let currentTab = "tab-manager";
let activeDetailChatterId = null;
let editingGroupId = null;
let pendingTeamEntries = null;
let compareIds = ["", "", ""];
let unsubscribeCloudListeners = [];

function canEditDashboard() {
  if (!isCloudEnabled()) return true;
  return Boolean(authSession.isAuthorized && authSession.canEdit);
}

function canViewDashboard() {
  if (!isCloudEnabled()) return true;
  return Boolean(authSession.isAuthorized);
}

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

function updateTabAndLockVisibility() {
  const lockScreen = document.getElementById("auth-lock-screen");
  const viewManager = document.getElementById("view-manager");
  const viewCompare = document.getElementById("view-compare");
  const viewGroups = document.getElementById("view-groups");
  const viewReports = document.getElementById("view-reports");
  const viewUpload = document.getElementById("view-upload");
  const viewArchive = document.getElementById("view-archive");
  const tabReports = document.getElementById("tab-reports");
  const badgeEl = document.getElementById("auth-user-badge");
  const authBtn = document.getElementById("btn-auth-action");
  const viewerBanner = document.getElementById("viewer-readonly-banner");
  const adminControls = document.getElementById("manager-admin-controls");
  const createGroupBtn = document.getElementById("btn-open-create-group");
  const portalControls = document.getElementById("portal-upload-controls");
  const portalReadonlyNotice = document.getElementById("portal-readonly-notice");

  const editable = canEditDashboard();
  const viewable = canViewDashboard();

  tabReports?.classList.toggle("hidden", !editable);
  if (!editable && currentTab === "tab-reports") {
    currentTab = "tab-manager";
  }

  document.querySelectorAll(".nav-tab").forEach((b) => b.classList.remove("active"));
  document.getElementById(currentTab)?.classList.add("active");

  viewManager.classList.add("hidden");
  viewCompare.classList.add("hidden");
  viewGroups.classList.add("hidden");
  viewReports?.classList.add("hidden");
  viewUpload.classList.add("hidden");
  viewArchive.classList.add("hidden");
  lockScreen.classList.add("hidden");

  if (isCloudEnabled()) {
    if (viewable && authSession.user) {
      const roleTag = authSession.role === "viewer" ? "Viewer" : "Admin";
      badgeEl.textContent = `${roleTag} • ${authSession.user.uid.slice(0, 6)}…`;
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
    authBtn.textContent = "UID Setup";
  }

  viewerBanner?.classList.toggle("hidden", !(viewable && !editable));
  adminControls?.classList.toggle("hidden", !editable);
  createGroupBtn?.classList.toggle("hidden", !editable);
  portalControls?.classList.toggle("hidden", !editable);
  portalReadonlyNotice?.classList.toggle("hidden", editable);

  if (currentTab === "tab-upload") {
    viewUpload.classList.remove("hidden");
    return;
  }

  if (!viewable) {
    lockScreen.classList.remove("hidden");
    return;
  }

  if (currentTab === "tab-manager") {
    viewManager.classList.remove("hidden");
  } else if (currentTab === "tab-compare") {
    viewCompare.classList.remove("hidden");
  } else if (currentTab === "tab-groups") {
    viewGroups.classList.remove("hidden");
  } else if (currentTab === "tab-reports" && editable) {
    viewReports?.classList.remove("hidden");
  } else if (currentTab === "tab-archive") {
    viewArchive.classList.remove("hidden");
  }
}

async function persistFullState() {
  if (!canEditDashboard()) return;
  saveLocalState(state);
  if (isCloudEnabled() && authSession.isAuthorized) {
    await cloudSaveConfig({
      weekLabel: state.weekLabel,
      agencyTitle: state.agencyTitle,
      reportDateRange: state.reportDateRange,
      fields: state.fields,
      groups: state.groups,
      tierConfig: state.tierConfig
    });
    for (const chatter of state.chatters) {
      await cloudSaveChatter(chatter);
    }
  }
}

async function persistConfigOnly() {
  if (!canEditDashboard()) return;
  saveLocalState(state);
  if (isCloudEnabled() && authSession.isAuthorized) {
    await cloudSaveConfig({
      weekLabel: state.weekLabel,
      agencyTitle: state.agencyTitle,
      reportDateRange: state.reportDateRange,
      fields: state.fields,
      groups: state.groups,
      tierConfig: state.tierConfig
    });
  }
}

async function upsertChatter(chatter) {
  if (!canEditDashboard()) return;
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
  if (!canEditDashboard()) return;
  state.chatters = state.chatters.filter((c) => c.id !== chatterId);
  state.groups = state.groups.map((g) => ({
    ...g,
    memberIds: (g.memberIds || []).filter((id) => id !== chatterId)
  }));
  saveLocalState(state);
  if (isCloudEnabled() && authSession.isAuthorized) {
    await cloudDeleteChatter(chatterId);
    await cloudSaveConfig({
      weekLabel: state.weekLabel,
      agencyTitle: state.agencyTitle,
      reportDateRange: state.reportDateRange,
      fields: state.fields,
      groups: state.groups,
      tierConfig: state.tierConfig
    });
  }
  renderAll();
}

// ==========================================================================
// Dynamic Tier Style Helper
// ==========================================================================

function getTierInlineStyles(tierKey) {
  const cfg = normalizeTierConfig(state.tierConfig)[tierKey] || DEFAULT_TIER_CONFIG.red;
  const color = cfg.color;
  return {
    name: cfg.name,
    rangeLabel: cfg.rangeLabel,
    color,
    cardStyle: `border: 2px solid ${color}; box-shadow: 0 0 0 3px ${hexToRgba(color, 0.15)}, 0 10px 24px -4px ${hexToRgba(color, 0.26)};`,
    badgeStyle: `background-color: ${hexToRgba(color, 0.14)}; color: ${color}; border-color: ${hexToRgba(color, 0.45)};`,
    barStyle: `background-color: ${color};`
  };
}

function buildTrendBadgeHtml(trend) {
  if (!trend || !trend.hasHistory) {
    return `<span class="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#EFEBE9] text-[#6D4C41]">Baseline Week</span>`;
  }

  let deltaBadge = "";
  if (trend.direction === "up") {
    deltaBadge = `<span class="inline-flex items-center gap-0.5 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">↑ +${trend.delta}% vs last wk</span>`;
  } else if (trend.direction === "down") {
    deltaBadge = `<span class="inline-flex items-center gap-0.5 text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200">↓ ${trend.delta}% vs last wk</span>`;
  } else {
    deltaBadge = `<span class="inline-flex items-center gap-0.5 text-[10px] font-bold px-2 py-0.5 rounded-full bg-stone-100 text-stone-700 border border-stone-200">→ ${trend.delta >= 0 ? `+${trend.delta}` : trend.delta}% steady</span>`;
  }

  let streakBadge = "";
  if (trend.streakCount >= 2 && trend.streakType === "high_tier") {
    streakBadge = `<span class="inline-flex items-center gap-0.5 text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200">🔥 ${trend.streakCount}w 70%+ Streak</span>`;
  } else if (trend.streakCount >= 2 && trend.streakType === "climbing") {
    streakBadge = `<span class="inline-flex items-center gap-0.5 text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">📈 ${trend.streakCount}w Climb Streak</span>`;
  }

  return `${deltaBadge} ${streakBadge}`;
}

// ==========================================================================
// Rendering Functions
// ==========================================================================

function renderAll() {
  const weekEl = document.getElementById("active-week-label");
  if (weekEl) weekEl.textContent = `Active Week: ${state.weekLabel}`;

  renderTierLegendAndFilter();
  renderSummaryStats();
  renderChatterGrid();
  renderCompareView();
  renderGroupsView();
  renderShiftReportsView();
  renderFieldsManager();
  renderArchiveView();
  updateTabAndLockVisibility();

  if (activeDetailChatterId) {
    const refreshed = state.chatters.find((c) => c.id === activeDetailChatterId);
    if (refreshed) renderChatterDetailModal(refreshed);
  }
}

function renderTierLegendAndFilter() {
  const tierCfg = normalizeTierConfig(state.tierConfig);
  const legendBar = document.getElementById("tier-legend-bar");
  const filterSelect = document.getElementById("filter-glow");

  if (legendBar) {
    legendBar.innerHTML = ["red", "yellow", "green", "blue"]
      .map((key) => {
        const t = tierCfg[key];
        return `
          <span class="px-3 py-1 rounded-full border font-bold" style="background-color: ${hexToRgba(t.color, 0.12)}; color: ${t.color}; border-color: ${hexToRgba(t.color, 0.4)};">
            ${t.rangeLabel}: ${escapeHtml(t.name)}
          </span>
        `;
      })
      .join("");
  }

  if (filterSelect) {
    const prevVal = filterSelect.value || "all";
    filterSelect.innerHTML = `
      <option value="all">All Tiers</option>
      <option value="blue">${escapeHtml(tierCfg.blue.name)} (85–100%)</option>
      <option value="green">${escapeHtml(tierCfg.green.name)} (70–84%)</option>
      <option value="yellow">${escapeHtml(tierCfg.yellow.name)} (40–69%)</option>
      <option value="red">${escapeHtml(tierCfg.red.name)} (0–39%)</option>
    `;
    filterSelect.value = prevVal;
  }
}

function renderSummaryStats() {
  const tierCfg = normalizeTierConfig(state.tierConfig);
  let teamRevenue = 0;
  let scoreSum = 0;
  let blueCount = 0;
  let greenCount = 0;
  let redCount = 0;

  state.chatters.forEach((chatter) => {
    teamRevenue += Number(chatter.metrics?.total_revenue || 0);
    const evalRes = evaluateChatter(chatter, state.fields, state.groups, tierCfg);
    scoreSum += evalRes.averageScore;
    if (evalRes.glow === "blue") blueCount++;
    if (evalRes.glow === "green") greenCount++;
    if (evalRes.glow === "red") redCount++;
  });

  const avgGrade =
    state.chatters.length > 0 ? (scoreSum / state.chatters.length).toFixed(1) : "0.0";

  document.getElementById("stat-team-rev").textContent = `$${teamRevenue.toLocaleString()}`;
  document.getElementById("stat-team-avg").textContent = `${avgGrade}%`;

  const blueLbl = document.getElementById("stat-blue-label");
  const greenLbl = document.getElementById("stat-green-label");
  const redLbl = document.getElementById("stat-red-label");

  if (blueLbl) {
    blueLbl.textContent = `${tierCfg.blue.name} (85–100)`;
    blueLbl.style.color = tierCfg.blue.color;
  }
  if (greenLbl) {
    greenLbl.textContent = `${tierCfg.green.name} (70–84)`;
    greenLbl.style.color = tierCfg.green.color;
  }
  if (redLbl) {
    redLbl.textContent = `${tierCfg.red.name} (0–39)`;
    redLbl.style.color = tierCfg.red.color;
  }

  const blueCountEl = document.getElementById("stat-blue-count");
  const greenCountEl = document.getElementById("stat-green-count");
  const redCountEl = document.getElementById("stat-red-count");

  if (blueCountEl) {
    blueCountEl.textContent = String(blueCount);
    blueCountEl.style.color = tierCfg.blue.color;
  }
  if (greenCountEl) {
    greenCountEl.textContent = String(greenCount);
    greenCountEl.style.color = tierCfg.green.color;
  }
  if (redCountEl) {
    redCountEl.textContent = String(redCount);
    redCountEl.style.color = tierCfg.red.color;
  }
}

function renderChatterGrid() {
  const grid = document.getElementById("chatter-grid");
  const searchQuery = (document.getElementById("search-chatter")?.value || "").toLowerCase().trim();
  const glowFilter = document.getElementById("filter-glow")?.value || "all";
  const trendFilter = document.getElementById("filter-trend")?.value || "all";
  const editable = canEditDashboard();

  const evaluated = state.chatters
    .map((chatter) => {
      const evaluation = evaluateChatter(chatter, state.fields, state.groups, state.tierConfig);
      const trend = computeChatterTrendAndStreak(
        chatter,
        evaluation.averageScore,
        state.archives,
        state.weekLabel
      );
      return { chatter, evaluation, trend };
    })
    .filter(({ chatter, evaluation, trend }) => {
      const matchesName = !searchQuery || chatter.name.toLowerCase().includes(searchQuery);
      const matchesGlow = glowFilter === "all" || evaluation.glow === glowFilter;
      const matchesTrend =
        trendFilter === "all" ||
        (trendFilter === "up" && trend.direction === "up") ||
        (trendFilter === "down" && trend.direction === "down") ||
        (trendFilter === "streak" && trend.streakCount >= 2);
      return matchesName && matchesGlow && matchesTrend;
    })
    .sort((a, b) => b.evaluation.averageScore - a.evaluation.averageScore);

  if (evaluated.length === 0) {
    grid.innerHTML = `
      <div class="col-span-full bg-white rounded-2xl p-10 text-center border border-[#E6DCD5]">
        <p class="font-semibold text-[#5D4037]">No chatters match your current filter.</p>
        <p class="text-xs text-[#8D6E63] mt-1">Adjust your tier/trend filter or add chatters via "+ Add Chatter".</p>
      </div>
    `;
    return;
  }

  grid.innerHTML = evaluated
    .map(({ chatter, evaluation, trend }) => {
      const tierStyle = getTierInlineStyles(evaluation.glow);

      const groupPillsHtml =
        evaluation.matchingGroups.length > 0
          ? `<div class="flex flex-wrap gap-1 mt-1.5">
              ${evaluation.matchingGroups
                .map(
                  (g) =>
                    `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#EFEBE9] text-[#4E342E] border border-[#D7CCC8]">${escapeHtml(g.name)}</span>`
                )
                .join("")}
             </div>`
          : "";

      const trendPillsHtml = `<div class="flex flex-wrap gap-1 mt-1.5">${buildTrendBadgeHtml(trend)}</div>`;

      const fieldRowsHtml = evaluation.fieldBreakdown
        .map(
          (item) => `
          <div class="py-1.5 border-b border-[#F5EFEA] last:border-none">
            <div class="flex items-center justify-between text-xs">
              <span class="font-medium text-[#4E342E] truncate pr-2">${escapeHtml(item.label)}</span>
              <span class="font-bold text-[#3E2723] shrink-0">
                ${formatMetricValue(item.rawValue, item.unit)}
                <span class="text-[10px] font-normal text-[#8D6E63]">/ ${formatMetricValue(item.target, item.unit)}</span>
                <span class="text-[11px] font-semibold text-[#5D4037]">(${item.mark.toFixed(0)}%)</span>
              </span>
            </div>
            <div class="mark-track mt-1">
              <div class="mark-fill" style="width: ${item.mark}%; ${tierStyle.barStyle}"></div>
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

      const footerButtonsHtml = editable
        ? `
          <button data-open-detail="${chatter.id}" class="flex-1 bg-[#3E2723] hover:bg-[#5D4037] text-white text-xs font-bold py-2 px-3 rounded-xl transition">
            Edit, Trends & Notes
          </button>
          <button data-delete-chatter="${chatter.id}" class="bg-[#EFEBE9] hover:bg-red-100 text-[#5D4037] hover:text-red-700 text-xs font-bold py-2 px-3 rounded-xl transition">
            Delete
          </button>
        `
        : `
          <button data-open-detail="${chatter.id}" class="w-full bg-[#EFEBE9] hover:bg-[#D7CCC8] text-[#3E2723] text-xs font-bold py-2 px-3 rounded-xl transition">
            View Breakdown, Trends & Notes
          </button>
        `;

      return `
        <article class="chatter-card p-5 flex flex-col justify-between space-y-4" style="${tierStyle.cardStyle}">
          <div class="space-y-3">
            <div class="flex items-start justify-between gap-2">
              <div>
                <h3 class="font-bold text-lg text-[#2C1A12] leading-tight">${escapeHtml(chatter.name)}</h3>
                <p class="text-xs text-[#8D6E63] mt-0.5">${escapeHtml(chatter.shift || "Assigned Shift")} • Sync ${updatedTime}</p>
                ${groupPillsHtml}
                ${trendPillsHtml}
              </div>
              <div class="text-right shrink-0">
                <span class="inline-block px-3 py-1 rounded-full text-xs font-extrabold border" style="${tierStyle.badgeStyle}">
                  ${evaluation.averageScore.toFixed(1)}%
                </span>
                <p class="text-[10px] font-bold uppercase tracking-wide mt-1" style="color: ${tierStyle.color};">${escapeHtml(evaluation.tierName)}</p>
              </div>
            </div>

            <div class="mark-track">
              <div class="mark-fill" style="width: ${evaluation.averageScore}%; ${tierStyle.barStyle}"></div>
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
            ${footerButtonsHtml}
          </div>
        </article>
      `;
    })
    .join("");

  grid.querySelectorAll("[data-open-detail]").forEach((btn) => {
    btn.addEventListener("click", () => openChatterDetailModal(btn.dataset.openDetail));
  });

  if (editable) {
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
}

// ==========================================================================
// Admin-Only Shift Metrics, Optional Auto Bonus & Commission Report Generator
// ==========================================================================

function formatExactCommissionNumber(num) {
  const rounded = Math.round((Number(num) || 0) * 10000) / 10000;
  const str = rounded.toFixed(4).replace(/\.?0+$/, "");
  if (str.includes(".")) {
    const parts = str.split(".");
    if (parts[1].length < 2) return `${parts[0]}.${parts[1].padEnd(2, "0")}`;
  }
  return str;
}

function buildShiftReportText(shiftKey, shiftChatters) {
  const agency = (
    document.getElementById("report-agency-title")?.value ||
    state.agencyTitle ||
    "YESP AGENCY"
  )
    .trim()
    .toUpperCase();

  const dateRange = (
    document.getElementById("report-date-range")?.value ||
    state.reportDateRange ||
    formatDateRangeUppercase(state.weekLabel)
  )
    .trim()
    .toUpperCase();

  const shiftLabel = shiftKey.toUpperCase();

  if (shiftChatters.length === 0) {
    return `${agency}\n\nMETRICS REPORT (${shiftLabel} SHIFT)\n${dateRange}\n\n(No chatters assigned to ${shiftLabel} SHIFT yet.)`;
  }

  const chatterBlocks = [];
  const managerLines = [];
  let managerTotal = 0;

  shiftChatters.forEach((chatter) => {
    const pay = computeChatterPayBreakdown(chatter);
    const baseFormatted = formatExactCommissionNumber(pay.basePay);
    const bonusFormatted = formatExactCommissionNumber(pay.autoBonus);

    const baseDisplayLine =
      pay.commRate === 10
        ? `Commission: = $${baseFormatted}`
        : `Commission @${pay.commRate}% = $${baseFormatted}`;

    const blockLines = [
      `Chatter: ${chatter.name}`,
      `Net sales: $${pay.netSales.toFixed(2)}`,
      `Rev/Chat: $${pay.revPerChat.toFixed(2)}`,
      `PPV Open Rate: ${Math.round(pay.ppvOpenRate)}%`,
      `Total conversation: ${Math.round(pay.totalChats)}`,
      baseDisplayLine
    ];

    if (pay.autoBonus > 0) {
      blockLines.push(`Bonus @${pay.bonusRate}% (Auto) = $${bonusFormatted}`);
    }

    chatterBlocks.push(blockLines.join("\n"));

    const cleanName = cleanMemberName(chatter.name);
    if (pay.overrideRate > 0) {
      managerTotal += pay.mgrPay;
      managerLines.push(`${pay.overrideRate}% of ${cleanName}: ${formatExactCommissionNumber(pay.mgrPay)}`);
    } else {
      managerTotal += pay.basePay;
      managerLines.push(`${cleanName}: ${baseFormatted}`);
    }
  });

  const formattedManagerList = managerLines
    .map((line, idx) => (idx < managerLines.length - 1 ? `${line}➕` : line))
    .join("\n");

  return [
    agency,
    "",
    `METRICS REPORT (${shiftLabel} SHIFT)`,
    dateRange,
    "",
    chatterBlocks.join("\n\n"),
    "",
    "MANAGER COMMISSION:",
    formattedManagerList,
    "",
    `🟰 $${formatExactCommissionNumber(managerTotal)}`
  ].join("\n");
}

function renderShiftReportsView() {
  const tbody = document.getElementById("commission-config-tbody");
  if (!tbody || !canEditDashboard()) return;

  const agencyInput = document.getElementById("report-agency-title");
  const dateInput = document.getElementById("report-date-range");
  if (agencyInput && !agencyInput.dataset.touched) {
    agencyInput.value = state.agencyTitle || "YESP AGENCY";
  }
  if (dateInput && !dateInput.dataset.touched) {
    dateInput.value = state.reportDateRange || formatDateRangeUppercase(state.weekLabel);
  }

  tbody.innerHTML = state.chatters
    .map((c) => {
      const bucket = detectShiftBucket(c);
      const pay = computeChatterPayBreakdown(c);

      const bonusStatusText =
        pay.autoBonus > 0
          ? `+$${formatExactCommissionNumber(pay.autoBonus)} (Auto)`
          : pay.bonusRate > 0 && !pay.meetsThreshold
          ? `$0.00 (Below $${pay.bonusThreshold})`
          : `$0.00 (Off)`;

      return `
        <tr>
          <td class="p-3 font-bold text-[#2C1A12]">${escapeHtml(c.name)}</td>
          <td class="p-3">
            <select data-report-shift="${c.id}" class="bg-[#FAF7F5] border border-[#D7CCC8] rounded-lg px-2.5 py-1.5 text-xs font-semibold text-[#3E2723]">
              <option value="morning" ${bucket === "morning" ? "selected" : ""}>Morning Shift</option>
              <option value="evening" ${bucket === "evening" ? "selected" : ""}>Evening Shift</option>
              <option value="night" ${bucket === "night" ? "selected" : ""}>Night Shift</option>
            </select>
          </td>
          <td class="p-3 font-semibold text-[#3E2723]">$${pay.netSales.toFixed(2)}</td>
          <td class="p-3">
            <div class="flex items-center gap-1">
              <input type="number" step="any" min="0" max="100" data-report-comm="${c.id}" value="${pay.commRate}" class="w-16 bg-[#FAF7F5] border border-[#D7CCC8] rounded-lg px-2 py-1 text-xs font-bold text-[#3E2723]" />
              <span class="text-[#8D6E63] font-bold">%</span>
            </div>
          </td>
          <td class="p-3 font-bold text-emerald-700">$${formatExactCommissionNumber(pay.basePay)}</td>
          <td class="p-3">
            <div class="space-y-1">
              <div class="flex items-center gap-1">
                <input type="number" step="any" min="0" max="100" data-report-bonus-rate="${c.id}" value="${pay.bonusRate}" title="Optional automatic bonus % of Net Sales (0 = off)" class="w-14 bg-[#FAF7F5] border border-[#D7CCC8] rounded-lg px-1.5 py-1 text-xs font-bold text-[#3E2723]" />
                <span class="text-[#8D6E63] font-bold">%</span>
                <span class="text-[11px] font-extrabold ${pay.autoBonus > 0 ? "text-blue-700" : "text-[#8D6E63]"}">${bonusStatusText}</span>
              </div>
              <div class="flex items-center gap-1 text-[10px] text-[#6D4C41]">
                <span>Min $:</span>
                <input type="number" step="any" min="0" data-report-bonus-min="${c.id}" value="${pay.bonusThreshold}" title="Optional minimum Net Sales required for automatic bonus (0 = no minimum)" class="w-16 bg-white border border-[#D7CCC8] rounded px-1.5 py-0.5 text-[11px] font-semibold text-[#3E2723]" />
              </div>
            </div>
          </td>
          <td class="p-3 font-extrabold text-[#2C1A12]">$${formatExactCommissionNumber(pay.totalChatterPay)}</td>
          <td class="p-3">
            <div class="flex items-center gap-1">
              <input type="number" step="any" min="0" max="100" data-report-override="${c.id}" value="${pay.overrideRate}" title="Leave 0 to use base pay in Manager list, or enter e.g. 2 for 2% of Net Sales" class="w-16 bg-[#FAF7F5] border border-[#D7CCC8] rounded-lg px-2 py-1 text-xs font-bold text-[#3E2723]" />
              <span class="text-[#8D6E63] font-bold">%</span>
            </div>
          </td>
          <td class="p-3 font-extrabold text-[#3E2723]">$${formatExactCommissionNumber(pay.mgrPay)}</td>
        </tr>
      `;
    })
    .join("");

  tbody.querySelectorAll("[data-report-shift]").forEach((sel) => {
    sel.addEventListener("change", (e) => {
      const id = e.target.dataset.reportShift;
      const val = e.target.value;
      const labelMap = {
        morning: "Morning Shift",
        evening: "Evening Shift",
        night: "Night Shift"
      };
      state.chatters = state.chatters.map((c) =>
        c.id === id ? { ...c, shiftBucket: val, shift: labelMap[val] || c.shift } : c
      );
      renderShiftReportsView();
    });
  });

  tbody.querySelectorAll("[data-report-comm]").forEach((inp) => {
    inp.addEventListener("input", (e) => {
      const id = e.target.dataset.reportComm;
      const val = Number(e.target.value);
      state.chatters = state.chatters.map((c) =>
        c.id === id ? { ...c, commissionRate: Number.isFinite(val) && val >= 0 ? val : 0 } : c
      );
      renderShiftReportsView();
    });
  });

  tbody.querySelectorAll("[data-report-bonus-rate]").forEach((inp) => {
    inp.addEventListener("input", (e) => {
      const id = e.target.dataset.reportBonusRate;
      const val = Number(e.target.value);
      state.chatters = state.chatters.map((c) =>
        c.id === id ? { ...c, bonusRate: Number.isFinite(val) && val >= 0 ? val : 0 } : c
      );
      renderShiftReportsView();
    });
  });

  tbody.querySelectorAll("[data-report-bonus-min]").forEach((inp) => {
    inp.addEventListener("input", (e) => {
      const id = e.target.dataset.reportBonusMin;
      const val = Number(e.target.value);
      state.chatters = state.chatters.map((c) =>
        c.id === id ? { ...c, bonusThreshold: Number.isFinite(val) && val >= 0 ? val : 0 } : c
      );
      renderShiftReportsView();
    });
  });

  tbody.querySelectorAll("[data-report-override]").forEach((inp) => {
    inp.addEventListener("input", (e) => {
      const id = e.target.dataset.reportOverride;
      const val = Number(e.target.value);
      state.chatters = state.chatters.map((c) =>
        c.id === id
          ? { ...c, managerOverrideRate: Number.isFinite(val) && val >= 0 ? val : 0 }
          : c
      );
      renderShiftReportsView();
    });
  });

  refreshShiftReportTextareasOnly();
}

function refreshShiftReportTextareasOnly() {
  for (const shiftKey of ["morning", "evening", "night"]) {
    const shiftChatters = state.chatters.filter((c) => detectShiftBucket(c) === shiftKey);
    const outEl = document.getElementById(`report-output-${shiftKey}`);
    const countEl = document.getElementById(`report-count-${shiftKey}`);
    if (outEl) outEl.value = buildShiftReportText(shiftKey, shiftChatters);
    if (countEl) countEl.textContent = `${shiftChatters.length} chatter(s)`;
  }
}

// ==========================================================================
// Side-by-Side Chatter Comparison View & PNG Snapshot Export
// ==========================================================================

function ensureCompareSelections() {
  const validIds = new Set(state.chatters.map((c) => c.id));
  const sorted = [...state.chatters]
    .map((c) => ({
      c,
      score: evaluateChatter(c, state.fields, state.groups, state.tierConfig).averageScore
    }))
    .sort((a, b) => b.score - a.score)
    .map((x) => x.c.id);

  if (!validIds.has(compareIds[0])) compareIds[0] = sorted[0] || "";
  if (!validIds.has(compareIds[1])) compareIds[1] = sorted[1] || sorted[0] || "";
  if (compareIds[2] && !validIds.has(compareIds[2])) compareIds[2] = "";
}

function renderCompareView() {
  const container = document.getElementById("compare-output-container");
  if (!container) return;

  ensureCompareSelections();

  for (let i = 0; i < 3; i++) {
    const sel = document.getElementById(`compare-select-${i}`);
    if (!sel) continue;
    const emptyOpt = i === 2 ? `<option value="">— None (2-Chatter View) —</option>` : "";
    sel.innerHTML =
      emptyOpt +
      state.chatters
        .map(
          (c) =>
            `<option value="${c.id}" ${compareIds[i] === c.id ? "selected" : ""}>${escapeHtml(c.name)}</option>`
        )
        .join("");
  }

  const selectedChatters = compareIds
    .filter(Boolean)
    .map((id) => state.chatters.find((c) => c.id === id))
    .filter(Boolean);

  if (selectedChatters.length < 2) {
    container.innerHTML = `
      <div class="p-8 text-center text-xs sm:text-sm text-[#6D4C41]">
        Add at least 2 chatters to compare them side by side.
      </div>
    `;
    return;
  }

  const cols = selectedChatters.map((chatter) => {
    const evaluation = evaluateChatter(chatter, state.fields, state.groups, state.tierConfig);
    const trend = computeChatterTrendAndStreak(
      chatter,
      evaluation.averageScore,
      state.archives,
      state.weekLabel
    );
    const tierStyle = getTierInlineStyles(evaluation.glow);
    return { chatter, evaluation, trend, tierStyle };
  });

  const maxOverall = Math.max(...cols.map((c) => c.evaluation.averageScore));

  const headerCells = cols
    .map(({ chatter, evaluation, trend, tierStyle }) => {
      const isLeader = evaluation.averageScore === maxOverall && maxOverall > 0;
      return `
        <th class="p-4 text-left align-top border-l border-[#EFEBE9] min-w-[210px]">
          <div class="space-y-2">
            <div class="flex items-center justify-between gap-2">
              <span class="font-extrabold text-base text-[#2C1A12]">${escapeHtml(chatter.name)}</span>
              ${isLeader ? `<span class="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900">Leader</span>` : ""}
            </div>
            <p class="text-[11px] text-[#8D6E63]">${escapeHtml(chatter.shift || "Assigned Shift")}</p>
            <div class="flex items-center gap-2">
              <span class="px-2.5 py-1 rounded-full text-xs font-extrabold border" style="${tierStyle.badgeStyle}">
                ${evaluation.averageScore.toFixed(1)}% • ${escapeHtml(evaluation.tierName)}
              </span>
            </div>
            <div class="flex flex-wrap gap-1">${buildTrendBadgeHtml(trend)}</div>
          </div>
        </th>
      `;
    })
    .join("");

  const metricRows = state.fields
    .map((field) => {
      const cellItems = cols.map((col) =>
        col.evaluation.fieldBreakdown.find((f) => f.key === field.key)
      );
      const bestMark = Math.max(...cellItems.map((item) => Number(item?.mark || 0)));

      const valueCells = cellItems
        .map((item, idx) => {
          if (!item) return `<td class="p-3.5 border-l border-[#EFEBE9]">—</td>`;
          const isBest = item.mark === bestMark && bestMark > 0;
          const barStyle = cols[idx].tierStyle.barStyle;
          return `
            <td class="p-3.5 border-l border-[#EFEBE9] ${isBest ? "bg-emerald-50/50" : ""}">
              <div class="flex items-center justify-between text-xs">
                <span class="font-extrabold text-[#2C1A12]">
                  ${formatMetricValue(item.rawValue, item.unit)}
                  ${isBest ? `<span class="ml-1 text-[10px] font-bold text-emerald-700">★ Best</span>` : ""}
                </span>
                <span class="text-[11px] font-bold text-[#5D4037]">${item.mark.toFixed(0)}%</span>
              </div>
              <p class="text-[10px] text-[#8D6E63] mt-0.5">Target: ${formatMetricValue(item.target, item.unit)}</p>
              <div class="mark-track mt-1.5">
                <div class="mark-fill" style="width: ${item.mark}%; ${barStyle}"></div>
              </div>
            </td>
          `;
        })
        .join("");

      return `
        <tr class="border-t border-[#EFEBE9]">
          <td class="p-3.5 bg-[#FAF7F5] font-bold text-xs text-[#3E2723] w-48">
            ${escapeHtml(field.label)}
            <span class="block text-[10px] font-normal text-[#8D6E63]">
              ${field.lowerIsBetter ? "Lower is better" : "Higher is better"}
            </span>
          </td>
          ${valueCells}
        </tr>
      `;
    })
    .join("");

  container.innerHTML = `
    <div id="compare-snapshot-area" class="bg-white">
      <div class="px-4 py-3 bg-[#3E2723] text-white flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <span class="px-2 py-0.5 rounded bg-[#D7CCC8] text-[#3E2723] font-extrabold text-xs">CP</span>
          <span class="font-bold text-xs sm:text-sm">ChatterPulse — Side-by-Side Comparison</span>
        </div>
        <span class="text-[11px] text-[#D7CCC8]">${escapeHtml(state.weekLabel)}</span>
      </div>
      <div id="compare-table-scroll" class="overflow-x-auto">
        <table class="w-full border-collapse">
          <thead class="bg-[#FAF7F5]">
            <tr>
              <th class="p-4 text-left text-xs font-extrabold uppercase tracking-wider text-[#5D4037] w-48">
                Tracked Metric
              </th>
              ${headerCells}
            </tr>
          </thead>
          <tbody>
            ${metricRows}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

async function downloadComparisonSnapshot() {
  const snapshotArea = document.getElementById("compare-snapshot-area");
  const scrollWrapper = document.getElementById("compare-table-scroll");
  const btn = document.getElementById("btn-download-compare-png");

  if (!snapshotArea) {
    alert("Select at least 2 chatters to compare before downloading an image.");
    return;
  }

  if (typeof window.html2canvas !== "function") {
    alert("Image export library is still loading. Please check your connection and try again.");
    return;
  }

  const originalBtnHtml = btn ? btn.innerHTML : "";
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span>Capturing Image...</span>`;
  }

  const fullWidth = Math.max(snapshotArea.scrollWidth, scrollWrapper?.scrollWidth || 860, 820);
  const clone = snapshotArea.cloneNode(true);
  clone.style.position = "fixed";
  clone.style.left = "-10000px";
  clone.style.top = "0";
  clone.style.width = `${fullWidth}px`;
  clone.style.backgroundColor = "#FFFFFF";
  clone.style.borderRadius = "16px";
  clone.style.overflow = "hidden";

  const cloneScroll = clone.querySelector("#compare-table-scroll");
  if (cloneScroll) {
    cloneScroll.style.overflow = "visible";
    cloneScroll.style.width = `${fullWidth}px`;
  }

  document.body.appendChild(clone);

  try {
    const canvas = await window.html2canvas(clone, {
      scale: 2,
      backgroundColor: "#FFFFFF",
      useCORS: true,
      logging: false
    });

    const selectedNames = compareIds
      .filter(Boolean)
      .map((id) => state.chatters.find((c) => c.id === id)?.name)
      .filter(Boolean)
      .map((name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-"))
      .join("-vs-");

    const fileName = `chatter-comparison-${selectedNames || Date.now()}.png`;

    await new Promise((resolve) => {
      canvas.toBlob((blob) => {
        if (!blob) {
          const link = document.createElement("a");
          link.download = fileName;
          link.href = canvas.toDataURL("image/png");
          link.click();
          resolve();
          return;
        }
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        resolve();
      }, "image/png");
    });
  } catch (err) {
    console.error("Failed to generate comparison PNG:", err);
    alert("Could not generate image snapshot. Please try again.");
  } finally {
    clone.remove();
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalBtnHtml;
    }
  }
}

// ==========================================================================
// Dedicated Groups View Rendering & Management
// ==========================================================================

function renderGroupsView() {
  const grid = document.getElementById("groups-grid");
  if (!grid) return;

  const editable = canEditDashboard();

  if (!Array.isArray(state.groups) || state.groups.length === 0) {
    grid.innerHTML = `
      <div class="col-span-full bg-white rounded-2xl p-10 text-center border border-[#E6DCD5]">
        <p class="font-semibold text-[#5D4037]">No chatter groups created yet.</p>
        <p class="text-xs text-[#8D6E63] mt-1">
          Click "+ Create Group" to group chatters together, name the group, and set custom targets. Chatters can belong to multiple groups at once.
        </p>
      </div>
    `;
    return;
  }

  grid.innerHTML = state.groups
    .map((group) => {
      const members = (group.memberIds || [])
        .map((id) => state.chatters.find((c) => c.id === id))
        .filter(Boolean);

      const membersHtml =
        members.length > 0
          ? members
              .map((m) => {
                const ev = evaluateChatter(m, state.fields, state.groups, state.tierConfig);
                return `
                  <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-[#FAF7F5] border border-[#D7CCC8] text-[#3E2723]">
                    ${escapeHtml(m.name)}
                    <span class="text-[10px] font-extrabold" style="color: ${ev.tierColor};">(${ev.averageScore.toFixed(0)}%)</span>
                  </span>
                `;
              })
              .join("")
          : `<span class="text-xs text-[#8D6E63] italic">No chatters assigned to this group yet.</span>`;

      const targetsHtml = state.fields
        .map((f) => {
          const val = Number(group.targets?.[f.key] ?? f.target);
          return `
            <div class="flex items-center justify-between text-xs py-1 border-b border-[#F5EFEA] last:border-none">
              <span class="text-[#4E342E] font-medium">${escapeHtml(f.label)}</span>
              <span class="font-bold text-[#3E2723]">${formatMetricValue(val, f.unit)}</span>
            </div>
          `;
        })
        .join("");

      const actionsHtml = editable
        ? `
          <div class="flex items-center gap-2 pt-3 border-t border-[#EFEBE9]">
            <button data-edit-group="${group.id}" class="flex-1 bg-[#3E2723] hover:bg-[#5D4037] text-white text-xs font-bold py-2 px-3 rounded-xl transition">
              Rename / Edit Members & Targets
            </button>
            <button data-delete-group="${group.id}" class="bg-[#EFEBE9] hover:bg-red-100 text-[#5D4037] hover:text-red-700 text-xs font-bold py-2 px-3 rounded-xl transition">
              Delete
            </button>
          </div>
        `
        : "";

      return `
        <div class="bg-white rounded-2xl p-5 border border-[#E6DCD5] shadow-sm flex flex-col justify-between space-y-4">
          <div class="space-y-3">
            <div class="flex items-center justify-between border-b border-[#EFEBE9] pb-3">
              <div>
                <h3 class="font-bold text-lg text-[#3E2723]">${escapeHtml(group.name)}</h3>
                <p class="text-xs text-[#8D6E63]">${members.length} Chatter(s) in group</p>
              </div>
              <span class="px-3 py-1 rounded-full text-xs font-bold bg-[#EFEBE9] text-[#3E2723]">
                Group Targets
              </span>
            </div>

            <div>
              <p class="text-[10px] font-bold uppercase tracking-wider text-[#8D6E63] mb-1.5">Assigned Chatters</p>
              <div class="flex flex-wrap gap-1.5">${membersHtml}</div>
            </div>

            <div class="bg-[#FAF7F5] rounded-xl p-3 border border-[#EFEBE9] max-h-56 overflow-y-auto">
              <p class="text-[10px] font-bold uppercase tracking-wider text-[#8D6E63] mb-1">Group 100% Benchmarks</p>
              ${targetsHtml}
            </div>
          </div>

          ${actionsHtml}
        </div>
      `;
    })
    .join("");

  if (editable) {
    grid.querySelectorAll("[data-edit-group]").forEach((btn) => {
      btn.addEventListener("click", () => openGroupEditorModal(btn.dataset.editGroup));
    });

    grid.querySelectorAll("[data-delete-group]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.deleteGroup;
        const target = state.groups.find((g) => g.id === id);
        if (confirm(`Delete group "${target?.name || id}"? Chatters will remain on the Manager Dashboard.`)) {
          state.groups = state.groups.filter((g) => g.id !== id);
          await persistConfigOnly();
          renderAll();
        }
      });
    });
  }
}

function openGroupEditorModal(groupId = null) {
  if (!canEditDashboard()) return;
  editingGroupId = groupId;
  const existing = groupId ? state.groups.find((g) => g.id === groupId) : null;

  document.getElementById("group-modal-title").textContent = existing
    ? `Edit Group: ${existing.name}`
    : "Create Chatter Group";
  document.getElementById("group-name-input").value = existing ? existing.name : "";

  const memberIds = new Set(existing?.memberIds || []);
  const checklist = document.getElementById("group-members-checklist");
  checklist.innerHTML =
    state.chatters.length > 0
      ? state.chatters
          .map(
            (c) => `
            <label class="flex items-center gap-2 bg-white px-3 py-2 rounded-lg border border-[#E6DCD5] text-xs font-semibold text-[#3E2723] cursor-pointer">
              <input type="checkbox" name="group_member" value="${c.id}" ${memberIds.has(c.id) ? "checked" : ""} class="rounded border-[#BCAAA4]" />
              <span class="truncate">${escapeHtml(c.name)}</span>
            </label>
          `
          )
          .join("")
      : `<p class="text-xs text-[#8D6E63] col-span-full">Add chatters on the Manager Dashboard first.</p>`;

  const targetsContainer = document.getElementById("group-targets-inputs");
  targetsContainer.innerHTML = state.fields
    .map((f) => {
      const val = Number(existing?.targets?.[f.key] ?? f.target);
      return `
        <div class="bg-[#FAF7F5] p-2.5 rounded-xl border border-[#E6DCD5]">
          <label class="block text-[11px] font-bold text-[#5D4037] mb-1">${escapeHtml(f.label)} ${f.unit ? `(${f.unit})` : ""}</label>
          <input type="number" step="any" min="0.01" name="group_target_${f.key}" value="${val}" class="w-full bg-white border border-[#D7CCC8] rounded-lg px-2.5 py-1.5 text-xs font-semibold text-[#3E2723]" />
        </div>
      `;
    })
    .join("");

  document.getElementById("modal-group-editor").classList.remove("hidden");
}

function openTierSettingsModal() {
  if (!canEditDashboard()) return;
  const cfg = normalizeTierConfig(state.tierConfig);
  const list = document.getElementById("tier-settings-list");

  list.innerHTML = ["red", "yellow", "green", "blue"]
    .map((key) => {
      const item = cfg[key];
      return `
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#FAF7F5] p-3.5 rounded-xl border border-[#E6DCD5]">
          <div class="flex items-center gap-3">
            <span class="px-2.5 py-1 rounded-full text-xs font-extrabold bg-white border border-[#D7CCC8] text-[#3E2723]">
              ${item.rangeLabel}
            </span>
            <input type="text" name="tier_name_${key}" value="${escapeHtml(item.name)}" required class="bg-white border border-[#D7CCC8] rounded-lg px-3 py-1.5 text-xs sm:text-sm font-bold text-[#3E2723]" />
          </div>
          <div class="flex items-center gap-2">
            <label class="text-xs font-semibold text-[#5D4037]">Glow Color:</label>
            <input type="color" name="tier_color_${key}" value="${item.color}" class="w-10 h-8 rounded cursor-pointer border border-[#D7CCC8]" />
          </div>
        </div>
      `;
    })
    .join("");

  document.getElementById("modal-tier-settings").classList.remove("hidden");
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
          <label class="text-[11px] font-semibold text-[#5D4037]">Default Target:</label>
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
      if (!canEditDashboard()) return;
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
      if (!canEditDashboard()) return;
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
  const editable = canEditDashboard();
  const evaluation = evaluateChatter(chatter, state.fields, state.groups, state.tierConfig);
  const trend = computeChatterTrendAndStreak(
    chatter,
    evaluation.averageScore,
    state.archives,
    state.weekLabel
  );
  const groupNames =
    evaluation.matchingGroups.length > 0
      ? `Groups: ${evaluation.matchingGroups.map((g) => g.name).join(", ")}`
      : "Ungrouped (Global Targets)";

  document.getElementById("detail-chatter-name").textContent = chatter.name;
  document.getElementById("detail-chatter-meta").textContent = `${chatter.shift || "Shift"} • ${groupNames}`;

  const liveBadge = document.getElementById("detail-live-score");
  liveBadge.textContent = `${evaluation.averageScore.toFixed(1)}% (${evaluation.tierName})`;
  liveBadge.style.cssText = getTierInlineStyles(evaluation.glow).badgeStyle;

  const shiftInput = document.getElementById("detail-shift-input");
  const commRateInput = document.getElementById("detail-comm-rate-input");
  if (shiftInput) {
    shiftInput.value = chatter.shift || "Night Shift";
    shiftInput.disabled = !editable;
  }
  if (commRateInput) {
    commRateInput.value = Number.isFinite(Number(chatter.commissionRate)) ? chatter.commissionRate : 10;
    commRateInput.disabled = !editable;
  }

  const trendStrip = document.getElementById("detail-trend-strip");
  if (trendStrip) {
    const barsHtml = trend.history
      .map((pt) => {
        const ptStyle = getTierInlineStyles(pt.glow);
        return `
          <div class="flex-1 min-w-[72px] bg-white rounded-lg p-2 border ${pt.isCurrent ? "border-[#3E2723]" : "border-[#E6DCD5]"}">
            <div class="flex items-center justify-between text-[10px] font-bold">
              <span class="truncate text-[#6D4C41]">${pt.isCurrent ? "Active" : escapeHtml(pt.label.split("–")[0].trim())}</span>
              <span style="color: ${ptStyle.color};">${pt.score.toFixed(0)}%</span>
            </div>
            <div class="mark-track mt-1">
              <div class="mark-fill" style="width: ${pt.score}%; ${ptStyle.barStyle}"></div>
            </div>
          </div>
        `;
      })
      .join("");

    trendStrip.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-[11px] font-bold uppercase tracking-wider text-[#5D4037]">Weekly Trend & Streak History</span>
        <div class="flex flex-wrap gap-1">${buildTrendBadgeHtml(trend)}</div>
      </div>
      <div class="flex gap-2 overflow-x-auto pt-1">${barsHtml}</div>
    `;
  }

  document.getElementById("detail-shift-edit-row")?.classList.toggle("hidden", !editable);
  document.getElementById("detail-save-metrics-row")?.classList.toggle("hidden", !editable);
  document.getElementById("detail-add-note-row")?.classList.toggle("hidden", !editable);

  const inputsContainer = document.getElementById("detail-metrics-inputs");
  inputsContainer.innerHTML = evaluation.fieldBreakdown
    .map(
      (f) => `
      <div class="bg-[#FAF7F5] p-2.5 rounded-xl border border-[#E6DCD5]">
        <label class="block text-[11px] font-bold text-[#5D4037] mb-1">
          ${escapeHtml(f.label)} <span class="font-normal text-[#8D6E63]">(Target: ${formatMetricValue(f.target, f.unit)})</span>
        </label>
        <input type="number" step="any" min="0" name="metric_${f.key}" ${editable ? "" : "disabled"} value="${Number(f.rawValue ?? 0)}" class="w-full bg-white border border-[#D7CCC8] rounded-lg px-2.5 py-1.5 text-xs font-semibold text-[#3E2723] disabled:opacity-70" />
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
            ${
              editable
                ? `<div class="flex items-center gap-2">
                    <button type="button" data-edit-note="${note.id}" class="font-bold text-[#5D4037] hover:text-[#2C1A12]">Edit</button>
                    <button type="button" data-del-note="${note.id}" class="font-bold text-red-600 hover:text-red-800">Delete</button>
                   </div>`
                : ""
            }
          </div>
          <p class="note-text text-xs text-[#2C1A12] whitespace-pre-wrap">${escapeHtml(note.text)}</p>
        </div>
      `
      )
      .join("");

    if (editable) {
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
        <p class="text-xs text-[#8D6E63] mt-1">Archived weeks appear here after an Admin runs "End Week & Reset".</p>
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
              const tStyle = getTierInlineStyles(c.glow || "red");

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
                <div class="p-4 rounded-xl border space-y-2.5" style="${tStyle.badgeStyle}">
                  <div class="flex items-center justify-between font-bold text-sm">
                    <span>${escapeHtml(c.name)}</span>
                    <span>${Number(c.averageScore).toFixed(1)}% • ${escapeHtml(tStyle.name)}</span>
                  </div>
                  <div class="bg-white/85 text-[#2C1A12] rounded-lg p-2 max-h-40 overflow-y-auto">
                    ${breakdownHtml}
                  </div>
                  <div class="text-[#2C1A12]">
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
  if (!canEditDashboard()) return;
  const feedback = document.getElementById(bannerId);
  const previewBox = document.getElementById(previewBoxId);
  const previewList = document.getElementById(previewListId);
  const previewCount = document.getElementById(previewCountId);

  const matched = [];
  const unmatched = [];

  for (const entry of entries) {
    const target = findMatchingChatter(state.chatters, entry);
    if (target) {
      const simEval = evaluateChatter(
        { ...target, metrics: entry.metrics },
        state.fields,
        state.groups,
        state.tierConfig
      );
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
          <span class="font-extrabold" style="color: ${simEval.tierColor};">${simEval.averageScore.toFixed(1)}% • ${escapeHtml(simEval.tierName)}</span>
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

function bindEvents() {
  const tabs = ["tab-manager", "tab-compare", "tab-groups", "tab-reports", "tab-upload", "tab-archive"];
  tabs.forEach((tabId) => {
    document.getElementById(tabId)?.addEventListener("click", () => {
      if (tabId === "tab-reports" && !canEditDashboard()) return;
      currentTab = tabId;
      updateTabAndLockVisibility();
    });
  });

  document.getElementById("btn-auth-action")?.addEventListener("click", async () => {
    if (!isCloudEnabled()) {
      alert("Open js/firebase-config.js and paste your Firebase project config + your 3 ADMIN_MANAGER_UIDS and 1 VIEWER_UIDS.");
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
      if (btn.dataset.closeModal === "modal-chatter-detail") activeDetailChatterId = null;
      if (btn.dataset.closeModal === "modal-group-editor") editingGroupId = null;
    });
  });

  document.getElementById("search-chatter")?.addEventListener("input", renderChatterGrid);
  document.getElementById("filter-glow")?.addEventListener("change", renderChatterGrid);
  document.getElementById("filter-trend")?.addEventListener("change", renderChatterGrid);
  document.getElementById("archive-week-filter")?.addEventListener("change", renderArchiveView);

  // Admin-Only Shift Commission Report Controls
  document.getElementById("report-agency-title")?.addEventListener("input", (e) => {
    e.target.dataset.touched = "true";
    state.agencyTitle = e.target.value;
    refreshShiftReportTextareasOnly();
  });

  document.getElementById("report-date-range")?.addEventListener("input", (e) => {
    e.target.dataset.touched = "true";
    state.reportDateRange = e.target.value;
    refreshShiftReportTextareasOnly();
  });

  document.getElementById("btn-save-commission-rates")?.addEventListener("click", async () => {
    if (!canEditDashboard()) return;
    await persistFullState();
    const btn = document.getElementById("btn-save-commission-rates");
    const prev = btn.textContent;
    btn.textContent = "Saved!";
    setTimeout(() => {
      btn.textContent = prev;
    }, 1500);
  });

  document.querySelectorAll("[data-copy-shift]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const shiftKey = btn.dataset.copyShift;
      const text = document.getElementById(`report-output-${shiftKey}`)?.value || "";
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        const prev = btn.textContent;
        btn.textContent = "Copied!";
        setTimeout(() => {
          btn.textContent = prev;
        }, 1600);
      } catch {
        const ta = document.getElementById(`report-output-${shiftKey}`);
        ta?.select();
        document.execCommand("copy");
      }
    });
  });

  // Side-by-Side Comparison Controls + PNG Snapshot Download
  for (let i = 0; i < 3; i++) {
    document.getElementById(`compare-select-${i}`)?.addEventListener("change", (e) => {
      compareIds[i] = e.target.value;
      renderCompareView();
    });
  }

  document.getElementById("btn-compare-top3")?.addEventListener("click", () => {
    const sorted = [...state.chatters]
      .map((c) => ({
        c,
        score: evaluateChatter(c, state.fields, state.groups, state.tierConfig).averageScore
      }))
      .sort((a, b) => b.score - a.score)
      .map((x) => x.c.id);
    compareIds = [sorted[0] || "", sorted[1] || "", sorted[2] || ""];
    renderCompareView();
  });

  document.getElementById("btn-compare-bottom3")?.addEventListener("click", () => {
    const sorted = [...state.chatters]
      .map((c) => ({
        c,
        score: evaluateChatter(c, state.fields, state.groups, state.tierConfig).averageScore
      }))
      .sort((a, b) => a.score - b.score)
      .map((x) => x.c.id);
    compareIds = [sorted[0] || "", sorted[1] || "", sorted[2] || ""];
    renderCompareView();
  });

  document
    .getElementById("btn-download-compare-png")
    ?.addEventListener("click", downloadComparisonSnapshot);

  // Custom Tier Labels & Colors Modal
  document.getElementById("btn-open-tiers-modal")?.addEventListener("click", openTierSettingsModal);

  document.getElementById("btn-reset-default-tiers")?.addEventListener("click", async () => {
    if (!canEditDashboard()) return;
    state.tierConfig = normalizeTierConfig(DEFAULT_TIER_CONFIG);
    openTierSettingsModal();
    await persistConfigOnly();
    renderAll();
  });

  document.getElementById("form-tier-settings")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!canEditDashboard()) return;
    const formData = new FormData(e.target);
    const updated = {};

    for (const key of ["red", "yellow", "green", "blue"]) {
      updated[key] = {
        name: String(formData.get(`tier_name_${key}`) || DEFAULT_TIER_CONFIG[key].name).trim(),
        color: String(formData.get(`tier_color_${key}`) || DEFAULT_TIER_CONFIG[key].color)
      };
    }

    state.tierConfig = normalizeTierConfig(updated);
    document.getElementById("modal-tier-settings").classList.add("hidden");
    await persistConfigOnly();
    renderAll();
  });

  // Groups Modal Open & Save
  document.getElementById("btn-open-create-group")?.addEventListener("click", () => {
    openGroupEditorModal(null);
  });

  document.getElementById("form-group-editor")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!canEditDashboard()) return;

    const groupName = document.getElementById("group-name-input").value.trim();
    if (!groupName) return;

    const selectedMembers = Array.from(
      e.target.querySelectorAll('input[name="group_member"]:checked')
    ).map((cb) => cb.value);

    const formData = new FormData(e.target);
    const groupTargets = {};
    state.fields.forEach((f) => {
      const val = Number(formData.get(`group_target_${f.key}`));
      groupTargets[f.key] = Number.isFinite(val) && val > 0 ? val : Number(f.target);
    });

    if (editingGroupId) {
      state.groups = state.groups.map((g) =>
        g.id === editingGroupId
          ? { ...g, name: groupName, memberIds: selectedMembers, targets: groupTargets }
          : g
      );
    } else {
      state.groups.push({
        id: `group_${Date.now()}`,
        name: groupName,
        memberIds: selectedMembers,
        targets: groupTargets
      });
    }

    editingGroupId = null;
    document.getElementById("modal-group-editor").classList.add("hidden");
    await persistConfigOnly();
    renderAll();
  });

  document.getElementById("btn-download-team-template")?.addEventListener("click", () => {
    downloadTeamCsvTemplate(state.chatters, state.fields);
  });

  document.getElementById("team-csv-input")?.addEventListener("change", async (e) => {
    if (!canEditDashboard()) return;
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

  document.getElementById("btn-portal-download-team-template")?.addEventListener("click", () => {
    downloadTeamCsvTemplate(state.chatters, state.fields);
  });

  document.getElementById("portal-team-csv-input")?.addEventListener("change", async (e) => {
    if (!canEditDashboard()) return;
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
    if (!canEditDashboard() || !Array.isArray(pendingTeamEntries) || pendingTeamEntries.length === 0) return;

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

  document.getElementById("btn-open-add-chatter")?.addEventListener("click", () => {
    if (!canEditDashboard()) return;
    document.getElementById("modal-add-chatter").classList.remove("hidden");
  });

  document.getElementById("form-add-chatter")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!canEditDashboard()) return;
    const name = document.getElementById("new-chatter-name").value.trim();
    const shiftPreset = document.getElementById("new-chatter-shift-preset").value;
    const customShift = document.getElementById("new-chatter-shift").value.trim();
    const shift = customShift || shiftPreset || "Night Shift";
    const shiftBucket = shiftPreset.toLowerCase().includes("morning")
      ? "morning"
      : shiftPreset.toLowerCase().includes("evening")
      ? "evening"
      : "night";
    const commRate = Number(document.getElementById("new-chatter-comm-rate").value);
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
      shiftBucket,
      commissionRate: Number.isFinite(commRate) && commRate >= 0 ? commRate : 10,
      bonusRate: 0,
      bonusThreshold: 0,
      managerOverrideRate: 0,
      pin,
      metrics: zeroMetrics,
      notes: [],
      lastUpdated: new Date().toISOString()
    });

    e.target.reset();
    document.getElementById("modal-add-chatter").classList.add("hidden");
  });

  document.getElementById("form-edit-metrics")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!canEditDashboard() || !activeDetailChatterId) return;
    const chatter = state.chatters.find((c) => c.id === activeDetailChatterId);
    if (!chatter) return;

    const formData = new FormData(e.target);
    const updatedMetrics = { ...(chatter.metrics || {}) };

    state.fields.forEach((f) => {
      const val = Number(formData.get(`metric_${f.key}`));
      updatedMetrics[f.key] = Number.isFinite(val) && val >= 0 ? val : 0;
    });

    const updatedShift =
      document.getElementById("detail-shift-input")?.value.trim() || chatter.shift;
    const updatedCommRate = Number(document.getElementById("detail-comm-rate-input")?.value);

    const updatedBucket = updatedShift.toLowerCase().includes("morning")
      ? "morning"
      : updatedShift.toLowerCase().includes("evening")
      ? "evening"
      : updatedShift.toLowerCase().includes("night")
      ? "night"
      : chatter.shiftBucket || "night";

    await upsertChatter({
      ...chatter,
      shift: updatedShift,
      shiftBucket: updatedBucket,
      commissionRate:
        Number.isFinite(updatedCommRate) && updatedCommRate >= 0
          ? updatedCommRate
          : chatter.commissionRate ?? 10,
      metrics: updatedMetrics,
      lastUpdated: new Date().toISOString()
    });
  });

  document.getElementById("btn-add-note")?.addEventListener("click", async () => {
    if (!canEditDashboard() || !activeDetailChatterId) return;
    const input = document.getElementById("new-note-input");
    const text = input.value.trim();
    if (!text) return;

    const chatter = state.chatters.find((c) => c.id === activeDetailChatterId);
    if (!chatter) return;

    const updated = addChatterNote(chatter, text);
    input.value = "";
    await upsertChatter(updated);
  });

  document.getElementById("btn-open-fields-modal")?.addEventListener("click", () => {
    if (!canEditDashboard()) return;
    renderFieldsManager();
    document.getElementById("modal-fields").classList.remove("hidden");
  });

  document.getElementById("form-add-field")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!canEditDashboard()) return;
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
    state.groups = state.groups.map((g) => ({
      ...g,
      targets: { ...(g.targets || {}), [key]: target }
    }));

    await persistFullState();
    e.target.reset();
    renderAll();
  });

  document.getElementById("btn-reset-week")?.addEventListener("click", async () => {
    if (!canEditDashboard()) return;
    if (!confirm("Archive ALL weekly data, fields, groups, grades, and notes into Past Weeks, then reset active weekly metrics to 0?")) {
      return;
    }

    const { snapshot, resetChatters } = createWeeklySnapshotAndReset(
      state.chatters,
      state.fields,
      state.weekLabel,
      state.groups,
      state.tierConfig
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

  setSyncStatus(
    authSession.role === "viewer" ? "Read-Only Viewer Sync" : "Admin Verified Sync",
    true
  );

  unsubscribeCloudListeners.push(
    subscribeCloudConfig((cfg) => {
      if (cfg.fields) state.fields = ensureDefaultFieldsWithResponseTime(cfg.fields);
      if (cfg.weekLabel) state.weekLabel = cfg.weekLabel;
      if (cfg.agencyTitle) state.agencyTitle = cfg.agencyTitle;
      if (cfg.reportDateRange !== undefined) state.reportDateRange = cfg.reportDateRange;
      if (Array.isArray(cfg.groups)) state.groups = cfg.groups;
      if (cfg.tierConfig) state.tierConfig = normalizeTierConfig(cfg.tierConfig);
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
      renderAll();
    })
  );
}

async function init() {
  const saved = loadLocalState();
  const resolvedFields = ensureDefaultFieldsWithResponseTime(saved?.fields);

  if (saved) {
    state = {
      weekLabel: saved.weekLabel || getCurrentWeekLabel(),
      agencyTitle: saved.agencyTitle || "YESP AGENCY",
      reportDateRange: saved.reportDateRange || "",
      fields: resolvedFields,
      chatters: hydrateChattersWithDefaults(saved.chatters, resolvedFields),
      groups: Array.isArray(saved.groups) ? saved.groups : [],
      tierConfig: normalizeTierConfig(saved.tierConfig),
      archives: Array.isArray(saved.archives) ? saved.archives : []
    };
  } else {
    state = {
      weekLabel: getCurrentWeekLabel(),
      agencyTitle: "YESP AGENCY",
      reportDateRange: "",
      fields: resolvedFields,
      chatters: hydrateChattersWithDefaults(DEFAULT_CHATTERS, resolvedFields),
      groups: [],
      tierConfig: normalizeTierConfig(DEFAULT_TIER_CONFIG),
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
      groups: Array.isArray(incoming.groups) ? incoming.groups : state.groups,
      tierConfig: normalizeTierConfig(incoming.tierConfig || state.tierConfig),
      chatters: hydrateChattersWithDefaults(incoming.chatters || state.chatters, nextFields)
    };
    renderAll();
  });

  observeManagerAuth((session) => {
    authSession = session;

    if (session.rejectedUid) {
      const errBox = document.getElementById("login-error");
      if (errBox) {
        errBox.textContent = `Account UID (${session.rejectedUid}) is not authorized.`;
        errBox.classList.remove("hidden");
      }
    }

    if (session.mode === "unconfigured") {
      setSyncStatus("Local Mode (Add Firebase Keys)", true);
    } else if (session.isAuthorized) {
      setSyncStatus(
        session.role === "viewer" ? "Read-Only Viewer Sync" : "Admin Verified Sync",
        true
      );
      startCloudSubscriptions();
    } else {
      unsubscribeCloudListeners.forEach((fn) => fn());
      unsubscribeCloudListeners = [];
      setSyncStatus("Locked — Sign In Required", false);
    }

    renderAll();
  });
}

init();