// ==========================================================================
// Chatter Grading Engine — 0-39 Red / 40-69 Yellow / 70-84 Green / 85-100 Blue
// + Custom Tier Labels & Colors + Multi-Group Target Averaging
// ==========================================================================

export const DEFAULT_TIER_CONFIG = {
  red: {
    key: "red",
    rangeLabel: "0–39%",
    name: "Red Warning",
    color: "#EF4444"
  },
  yellow: {
    key: "yellow",
    rangeLabel: "40–69%",
    name: "Yellow Warning",
    color: "#F59E0B"
  },
  green: {
    key: "green",
    rangeLabel: "70–84%",
    name: "Green Tier",
    color: "#10B981"
  },
  blue: {
    key: "blue",
    rangeLabel: "85–100%",
    name: "Blue Elite",
    color: "#2563EB"
  }
};

export function normalizeTierConfig(rawConfig) {
  const src = rawConfig && typeof rawConfig === "object" ? rawConfig : {};
  const result = {};
  for (const key of ["red", "yellow", "green", "blue"]) {
    const base = DEFAULT_TIER_CONFIG[key];
    const custom = src[key] || {};
    result[key] = {
      key,
      rangeLabel: base.rangeLabel,
      name: String(custom.name || base.name).trim() || base.name,
      color: /^#[0-9a-fA-F]{6}$/.test(String(custom.color || ""))
        ? custom.color
        : base.color
    };
  }
  return result;
}

export function hexToRgba(hex, alpha = 1) {
  const clean = String(hex || "#3E2723").replace("#", "");
  if (clean.length !== 6) return `rgba(62, 39, 35, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export const DEFAULT_FIELDS = [
  { key: "total_revenue", label: "Total Revenue", target: 2500, unit: "$", lowerIsBetter: false },
  { key: "avg_rev_per_chat", label: "AVG REV PER CHAT", target: 15, unit: "$", lowerIsBetter: false },
  { key: "apc", label: "APC", target: 40, unit: "", lowerIsBetter: false },
  { key: "apv", label: "APV", target: 25, unit: "$", lowerIsBetter: false },
  { key: "arppu", label: "ARPPU", target: 62.5, unit: "$", lowerIsBetter: false },
  { key: "ppv_open_rate", label: "PPV OPEN RATE", target: 35, unit: "%", lowerIsBetter: false },
  { key: "total_messages_sent", label: "TOTAL MESSAGES SENT", target: 1500, unit: "", lowerIsBetter: false },
  { key: "total_chats", label: "TOTAL CHATS", target: 170, unit: "", lowerIsBetter: false },
  { key: "words", label: "WORDS", target: 15000, unit: "", lowerIsBetter: false },
  { key: "avg_response_time", label: "Avg. Response Time", target: 120, unit: "sec", lowerIsBetter: true }
];

export const DEFAULT_CHATTERS = [
  {
    id: "chatter_1",
    name: "Marcus V.",
    shift: "Morning Shift • Main Page",
    pin: "1111",
    metrics: {
      total_revenue: 2350,
      avg_rev_per_chat: 15,
      apc: 38,
      apv: 24,
      arppu: 61.84,
      ppv_open_rate: 33,
      total_messages_sent: 1450,
      total_chats: 156,
      words: 14200,
      avg_response_time: 42
    },
    notes: [
      {
        id: "note_101",
        text: "Top performer across shifts; strong PPV conversion and fast replies.",
        updatedAt: new Date().toISOString()
      }
    ],
    lastUpdated: new Date().toISOString()
  },
  {
    id: "chatter_2",
    name: "Elena K.",
    shift: "Evening Shift • VIP Page",
    pin: "2222",
    metrics: {
      total_revenue: 1950,
      avg_rev_per_chat: 12.5,
      apc: 31,
      apv: 20,
      arppu: 62.9,
      ppv_open_rate: 27,
      total_messages_sent: 1210,
      total_chats: 156,
      words: 11200,
      avg_response_time: 65
    },
    notes: [
      {
        id: "note_102",
        text: "Solid Green tier; push PPV pricing slightly higher to reach Blue Elite.",
        updatedAt: new Date().toISOString()
      }
    ],
    lastUpdated: new Date().toISOString()
  },
  {
    id: "chatter_3",
    name: "Devon T.",
    shift: "Night Shift • All Pages",
    pin: "3333",
    metrics: {
      total_revenue: 420,
      avg_rev_per_chat: 3.5,
      apc: 8,
      apv: 12,
      arppu: 52.5,
      ppv_open_rate: 11,
      total_messages_sent: 410,
      total_chats: 120,
      words: 2900,
      avg_response_time: 135
    },
    notes: [
      {
        id: "note_103",
        text: "Red alert: low word count and short replies. Schedule coaching today.",
        updatedAt: new Date().toISOString()
      }
    ],
    lastUpdated: new Date().toISOString()
  }
];

export function slugifyFieldKey(label) {
  return (
    String(label || "")
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "") || `field_${Date.now()}`
  );
}

function computeFieldMark(safeRaw, target, lowerIsBetter) {
  if (!lowerIsBetter) {
    return Math.min(100, Math.max(0, Number(((safeRaw / target) * 100).toFixed(2))));
  }

  if (safeRaw <= 0) return 0;
  if (safeRaw <= target) return 100;
  const ratio = safeRaw / target;
  const inverseScore = Math.max(0, (1 - (ratio - 1) / 1.5) * 100);
  return Math.min(100, Math.max(0, Number(inverseScore.toFixed(2))));
}

function resolveEffectiveMetrics(rawMetrics) {
  const m = { ...(rawMetrics || {}) };
  const rev = Number(m.total_revenue || 0);
  const chats = Number(m.total_chats || 0);
  const apc = Number(m.apc || 0);

  if ((!m.avg_rev_per_chat || Number(m.avg_rev_per_chat) === 0) && rev > 0 && chats > 0) {
    m.avg_rev_per_chat = Number((rev / chats).toFixed(2));
  }

  if ((!m.arppu || Number(m.arppu) === 0) && rev > 0 && apc > 0) {
    m.arppu = Number((rev / apc).toFixed(2));
  }

  return m;
}

export function resolveChatterEffectiveTargets(chatterId, fields, groups = []) {
  const matchingGroups = (Array.isArray(groups) ? groups : []).filter(
    (g) => Array.isArray(g.memberIds) && g.memberIds.includes(chatterId)
  );

  const effectiveTargets = {};

  for (const field of fields) {
    const fallbackTarget = Number(field.target) > 0 ? Number(field.target) : 1;

    if (matchingGroups.length === 0) {
      effectiveTargets[field.key] = fallbackTarget;
      continue;
    }

    const groupTargets = matchingGroups.map((g) => {
      const val = Number(g.targets?.[field.key]);
      return Number.isFinite(val) && val > 0 ? val : fallbackTarget;
    });

    const sum = groupTargets.reduce((acc, v) => acc + v, 0);
    effectiveTargets[field.key] = Number((sum / groupTargets.length).toFixed(2));
  }

  return {
    matchingGroups,
    effectiveTargets
  };
}

export function evaluateChatter(chatter, fields, groups = [], rawTierConfig = DEFAULT_TIER_CONFIG) {
  const activeFields = Array.isArray(fields) && fields.length > 0 ? fields : DEFAULT_FIELDS;
  const tierConfig = normalizeTierConfig(rawTierConfig);
  const metrics = resolveEffectiveMetrics(chatter.metrics);
  const { matchingGroups, effectiveTargets } = resolveChatterEffectiveTargets(
    chatter.id,
    activeFields,
    groups
  );

  const fieldBreakdown = activeFields.map((field) => {
    const rawValue = Number(metrics[field.key] ?? 0);
    const safeRaw = Number.isFinite(rawValue) && rawValue >= 0 ? rawValue : 0;
    const target = effectiveTargets[field.key] || (Number(field.target) > 0 ? Number(field.target) : 1);
    const isTimeMetric =
      field.unit === "sec" ||
      field.unit === "min" ||
      /response.?time|latency|delay/i.test(field.label);
    const lowerIsBetter =
      typeof field.lowerIsBetter === "boolean" ? field.lowerIsBetter : isTimeMetric;

    const mark = computeFieldMark(safeRaw, target, lowerIsBetter);

    return {
      key: field.key,
      label: field.label,
      unit: field.unit || "",
      lowerIsBetter,
      target,
      rawValue: safeRaw,
      mark
    };
  });

  const totalMarks = fieldBreakdown.reduce((sum, item) => sum + item.mark, 0);
  const averageScore =
    fieldBreakdown.length > 0
      ? Number((totalMarks / fieldBreakdown.length).toFixed(2))
      : 0;

  // 4-Tier System: 0-39 Red, 40-69 Yellow, 70-84 Green, 85-100 Blue
  let glow = "red";
  if (averageScore > 84) {
    glow = "blue";
  } else if (averageScore >= 70) {
    glow = "green";
  } else if (averageScore >= 40) {
    glow = "yellow";
  }

  const tierMeta = tierConfig[glow];
  const tierLabel = `${tierMeta.name} (${tierMeta.rangeLabel})`;

  return {
    fieldBreakdown,
    averageScore,
    glow,
    tierLabel,
    tierName: tierMeta.name,
    tierColor: tierMeta.color,
    matchingGroups
  };
}

/**
 * Computes week-over-week score delta, multi-week history, and streaks
 * from archived Past Weeks snapshots.
 */
export function computeChatterTrendAndStreak(chatter, currentScore, archives = [], currentWeekLabel = "This Week") {
  const orderedArchives = Array.isArray(archives)
    ? [...archives].sort((a, b) => new Date(b.archivedAt || 0) - new Date(a.archivedAt || 0))
    : [];

  const pastRecords = [];
  for (const snap of orderedArchives) {
    const found = (snap.chatters || []).find(
      (c) =>
        c.chatterId === chatter.id ||
        String(c.name || "").trim().toLowerCase() === String(chatter.name || "").trim().toLowerCase()
    );
    if (found) {
      pastRecords.push({
        weekLabel: snap.weekLabel || "Past Week",
        archivedAt: snap.archivedAt,
        score: Number(found.averageScore || 0),
        glow: found.glow || "red"
      });
    }
  }

  const history = [
    ...pastRecords
      .slice(0, 5)
      .reverse()
      .map((r) => ({ label: r.weekLabel, score: r.score, glow: r.glow, isCurrent: false })),
    {
      label: currentWeekLabel,
      score: Number(currentScore || 0),
      glow: currentScore > 84 ? "blue" : currentScore >= 70 ? "green" : currentScore >= 40 ? "yellow" : "red",
      isCurrent: true
    }
  ];

  if (pastRecords.length === 0) {
    return {
      hasHistory: false,
      delta: 0,
      direction: "new",
      streakCount: currentScore >= 70 ? 1 : 0,
      streakType: currentScore >= 70 ? "high_tier" : "none",
      previousScore: null,
      history
    };
  }

  const previousScore = pastRecords[0].score;
  const delta = Number((currentScore - previousScore).toFixed(1));
  let direction = "flat";
  if (delta >= 1) direction = "up";
  else if (delta <= -1) direction = "down";

  // Count consecutive weeks in Green/Blue (70%+) starting with current week
  let highTierStreak = 0;
  if (currentScore >= 70) {
    highTierStreak = 1;
    for (const rec of pastRecords) {
      if (rec.score >= 70) highTierStreak++;
      else break;
    }
  }

  // Or count consecutive week-over-week score improvements
  let climbStreak = 0;
  let compareVal = currentScore;
  for (const rec of pastRecords) {
    if (compareVal - rec.score >= 1) {
      climbStreak++;
      compareVal = rec.score;
    } else {
      break;
    }
  }

  const streakCount = Math.max(highTierStreak, climbStreak);
  const streakType =
    highTierStreak >= 2
      ? "high_tier"
      : climbStreak >= 2
      ? "climbing"
      : highTierStreak === 1
      ? "high_tier"
      : "none";

  return {
    hasHistory: true,
    delta,
    direction,
    streakCount,
    streakType,
    previousScore,
    history
  };
}

export function formatMetricValue(value, unit = "") {
  const num = Number(value) || 0;
  const formatted = Number.isInteger(num)
    ? num.toLocaleString()
    : num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  if (unit === "$") return `$${formatted}`;
  if (unit === "%") return `${formatted}%`;
  if (unit === "sec") return `${formatted} sec`;
  if (unit === "min") return `${formatted} min`;
  return formatted;
}