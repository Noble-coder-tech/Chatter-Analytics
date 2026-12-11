// ==========================================================================
// Chatter Grading Engine — Units ($, %, sec, min, Count) + Lower-Is-Better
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
  { key: "words", label: "WORDS", target: 15000, unit: "", lowerIsBetter: false }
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
      words: 12800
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
      words: 7100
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
      words: 2900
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

/**
 * Evaluates a single field's 0-100% mark.
 * If lowerIsBetter is true (such as Average Response Time in sec/min):
 *   - actual <= target -> 100%
 *   - actual = 2 * target -> 50%
 *   - actual >= target * 2.5 -> 0%
 */
function computeFieldMark(safeRaw, target, lowerIsBetter) {
  if (!lowerIsBetter) {
    return Math.min(100, Math.max(0, Number(((safeRaw / target) * 100).toFixed(2))));
  }

  if (safeRaw <= target) return 100;
  const ratio = safeRaw / target;
  const inverseScore = Math.max(0, (1 - (ratio - 1) / 1.5) * 100);
  return Math.min(100, Math.max(0, Number(inverseScore.toFixed(2))));
}

export function evaluateChatter(chatter, fields) {
  const activeFields = Array.isArray(fields) && fields.length > 0 ? fields : DEFAULT_FIELDS;
  const metrics = chatter.metrics || {};

  const fieldBreakdown = activeFields.map((field) => {
    const rawValue = Number(metrics[field.key] ?? 0);
    const safeRaw = Number.isFinite(rawValue) && rawValue >= 0 ? rawValue : 0;
    const target = Number(field.target) > 0 ? Number(field.target) : 1;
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

  let glow = "red";
  let tierLabel = "Red Warning (0–40%)";

  if (averageScore >= 71) {
    glow = "green";
    tierLabel = "Green Tier (71–100%)";
  } else if (averageScore >= 41) {
    glow = "yellow";
    tierLabel = "Yellow Warning (41–70%)";
  }

  return {
    fieldBreakdown,
    averageScore,
    glow,
    tierLabel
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