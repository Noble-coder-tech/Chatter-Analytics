// ==========================================================================
// Chatter Grading Engine — 0-39 Red / 40-69 Yellow / 70-100 Green + Multi-Group Target Averaging
// ==========================================================================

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
      total_revenue: 2100,
      avg_rev_per_chat: 14,
      apc: 34,
      apv: 22,
      arppu: 61.76,
      ppv_open_rate: 31,
      total_messages_sent: 1320,
      total_chats: 150,
      words: 12800,
      avg_response_time: 42
    },
    notes: [
      {
        id: "note_101",
        text: "Strong PPV open rate; push slightly higher PPV pricing on repeat buyers.",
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
      total_revenue: 980,
      avg_rev_per_chat: 7.5,
      apc: 18,
      apv: 16,
      arppu: 54.44,
      ppv_open_rate: 19,
      total_messages_sent: 890,
      total_chats: 130,
      words: 7100,
      avg_response_time: 78
    },
    notes: [
      {
        id: "note_102",
        text: "Needs more rapport building before sending PPV offers.",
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

/**
 * Returns the groups a chatter belongs to and computes the average target
 * for each metric across all those groups (or uses global default if ungrouped).
 */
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

export function evaluateChatter(chatter, fields, groups = []) {
  const activeFields = Array.isArray(fields) && fields.length > 0 ? fields : DEFAULT_FIELDS;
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

  // Updated Grading Thresholds: 0-39 Red, 40-69 Yellow, 70-100 Green
  let glow = "red";
  let tierLabel = "Red Warning (0–39%)";

  if (averageScore >= 70) {
    glow = "green";
    tierLabel = "Green Tier (70–100%)";
  } else if (averageScore >= 40) {
    glow = "yellow";
    tierLabel = "Yellow Warning (40–69%)";
  }

  return {
    fieldBreakdown,
    averageScore,
    glow,
    tierLabel,
    matchingGroups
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