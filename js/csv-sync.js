// ==========================================================================
// Team CSV Template, Export Parser (Time/Currency/Prefixes) & Single Helper
// ==========================================================================

const HEADER_ALIASES = {
  member: "chatter_name",
  chatter_name: "chatter_name",
  name: "chatter_name",
  chatter: "chatter_name",
  accounts_ids: "accounts_ids",
  account_ids: "accounts_ids",
  shift: "shift",
  total_revenue: "total_revenue",
  avg_revenue_per_chat: "avg_rev_per_chat",
  avg_rev_per_chat: "avg_rev_per_chat",
  apc: "apc",
  apv: "apv",
  arppu: "arppu",
  ppv_open_rate: "ppv_open_rate",
  total_messages_sent: "total_messages_sent",
  total_chats: "total_chats",
  words: "words",
  avg_response_time: "avg_response_time"
};

export function downloadTeamCsvTemplate(chatters, fields) {
  const headers = ["chatter_name", "shift", ...fields.map((f) => f.key)];

  const rows = (chatters || []).map((chatter) => {
    const vals = fields.map((f) => Number(chatter.metrics?.[f.key] ?? 0));
    return [csvEscape(chatter.name), csvEscape(chatter.shift || ""), ...vals].join(",");
  });

  const csvContent = `${headers.join(",")}\n${rows.join("\n")}\n`;
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);

  const link = document.createElement("a");
  link.href = url;
  link.download = "team-weekly-metrics.csv";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function downloadCsvTemplate(fields, sampleChatterName = "Chatter Name") {
  const headers = ["chatter_name", ...fields.map((f) => f.key)];
  const sampleRow = [
    csvEscape(sampleChatterName),
    ...fields.map((f) => Number((Number(f.target || 100) * 0.75).toFixed(2)))
  ];

  const csvContent = `${headers.join(",")}\n${sampleRow.join(",")}\n`;
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);

  const link = document.createElement("a");
  link.href = url;
  link.download = "chatter-weekly-metrics-template.csv";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function csvEscape(val) {
  const str = String(val ?? "");
  if (str.includes(",") || str.includes('"') || str.includes("\n")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function splitCsvLine(line) {
  const result = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      result.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

export function normalizeHeader(h) {
  const slug = String(h || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
  return HEADER_ALIASES[slug] || slug;
}

/**
 * Strips leading numeric prefixes like "162119. RODDY CROWN" -> "RODDY CROWN".
 */
export function cleanMemberName(rawName) {
  return String(rawName || "")
    .replace(/^\d+\.\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Parses numbers, currencies ("$ 1,070.61"), percentages ("62%"),
 * dashes ("-"), and durations ("1m 46s", "21m 3s", "52s", "2h 10m").
 */
function parseFlexibleValue(rawVal, field = null) {
  if (rawVal === undefined || rawVal === null) return 0;
  const str = String(rawVal).trim();
  if (str === "" || str === "-" || str === "—" || str.toLowerCase() === "n/a") {
    return 0;
  }

  // Check duration pattern like "21m 3s", "1m 46s", "52s", "1d 19h 20m"
  const hasTimeUnits = /\b\d+\s*(d|h|m|s|min|mins|sec|secs)\b/i.test(str);
  if (hasTimeUnits) {
    let totalSeconds = 0;
    const days = str.match(/(\d+(?:\.\d+)?)\s*d\b/i);
    const hours = str.match(/(\d+(?:\.\d+)?)\s*h\b/i);
    const mins = str.match(/(\d+(?:\.\d+)?)\s*(?:m|min|mins)\b/i);
    const secs = str.match(/(\d+(?:\.\d+)?)\s*(?:s|sec|secs)\b/i);

    if (days) totalSeconds += Number(days[1]) * 86400;
    if (hours) totalSeconds += Number(hours[1]) * 3600;
    if (mins) totalSeconds += Number(mins[1]) * 60;
    if (secs) totalSeconds += Number(secs[1]);

    if (field?.unit === "min") {
      return Number((totalSeconds / 60).toFixed(2));
    }
    return Number(totalSeconds.toFixed(2));
  }

  const cleaned = str.replace(/[$%,]/g, "").replace(/\s+/g, "").trim();
  const num = Number(cleaned);
  return Number.isFinite(num) && num >= 0 ? num : NaN;
}

function hydrateDerivedMetrics(metrics, rawRowMap = {}) {
  const out = { ...metrics };
  const rev = Number(out.total_revenue || 0);
  const chats = Number(out.total_chats || 0);
  const apc = Number(out.apc || 0);

  if ((!out.avg_rev_per_chat || Number(out.avg_rev_per_chat) === 0) && rev > 0 && chats > 0) {
    out.avg_rev_per_chat = Number((rev / chats).toFixed(2));
  }

  if ((!out.arppu || Number(out.arppu) === 0) && rev > 0 && apc > 0) {
    out.arppu = Number((rev / apc).toFixed(2));
  }

  const purchases = parseFlexibleValue(
    rawRowMap.transactions ?? rawRowMap.number_of_purchases ?? rawRowMap.purchases
  );
  if ((!out.apv || Number(out.apv) === 0) && rev > 0 && Number.isFinite(purchases) && purchases > 0) {
    out.apv = Number((rev / purchases).toFixed(2));
  }

  const sentPpv = parseFlexibleValue(rawRowMap.ppv_sent ?? rawRowMap.sent_ppvs);
  const soldPpv = parseFlexibleValue(rawRowMap.ppv_sold ?? rawRowMap.unlocked_ppvs);
  if (
    (!out.ppv_open_rate || Number(out.ppv_open_rate) === 0) &&
    Number.isFinite(sentPpv) &&
    sentPpv > 0 &&
    Number.isFinite(soldPpv)
  ) {
    out.ppv_open_rate = Number(((soldPpv / sentPpv) * 100).toFixed(2));
  }

  return out;
}

export function parseTeamCsvText(csvText, fields) {
  const lines = String(csvText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    return {
      ok: false,
      error: "Team CSV must contain a header row and at least one chatter row."
    };
  }

  const headers = splitCsvLine(lines[0]).map(normalizeHeader);
  const nameColIndex = headers.findIndex((h) =>
    ["chatter_name", "member", "name", "chatter", "chatter_id"].includes(h)
  );

  if (nameColIndex === -1) {
    return {
      ok: false,
      error: 'Missing name column. Include "Member" or "chatter_name" in row 1.'
    };
  }

  const shiftColIndex = headers.findIndex((h) =>
    ["shift", "accounts_ids", "account_ids", "account", "page"].includes(h)
  );

  const entries = [];
  const errors = [];

  for (let r = 1; r < lines.length; r++) {
    const cells = splitCsvLine(lines[r]);
    const rawMember = String(cells[nameColIndex] || "").trim();
    if (!rawMember) continue;

    // Skip summary rows at bottom of agency exports
    const lowerMember = rawMember.toLowerCase();
    if (lowerMember === "average" || lowerMember === "total" || lowerMember === "totals") {
      continue;
    }

    const cleanedName = cleanMemberName(rawMember);
    const rowMap = {};
    headers.forEach((col, idx) => {
      rowMap[col] = cells[idx];
    });

    const rawMetrics = {};
    const badFields = [];

    for (const field of fields) {
      const slugLabel = normalizeHeader(field.label);
      const cellValue =
        rowMap[field.key] !== undefined ? rowMap[field.key] : rowMap[slugLabel];

      const parsedVal = parseFlexibleValue(cellValue, field);
      if (Number.isNaN(parsedVal)) {
        badFields.push(field.label);
      } else {
        rawMetrics[field.key] = parsedVal;
      }
    }

    if (badFields.length > 0) {
      errors.push(`Row ${r + 1} (${cleanedName}): invalid value in ${badFields.join(", ")}`);
    } else {
      const shiftVal =
        shiftColIndex >= 0 ? String(cells[shiftColIndex] || "").trim() : "";
      entries.push({
        rawMember,
        chatterName: cleanedName,
        shift: shiftVal ? `Acct ${shiftVal}` : "",
        metrics: hydrateDerivedMetrics(rawMetrics, rowMap)
      });
    }
  }

  if (errors.length > 0) {
    return { ok: false, error: errors.join(" | ") };
  }

  if (entries.length === 0) {
    return { ok: false, error: "No valid chatter rows found in the CSV file." };
  }

  return { ok: true, entries };
}

export function parseChatterCsvText(csvText, fields) {
  const lines = String(csvText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    return {
      ok: false,
      error: "CSV must contain a header row and at least one values row."
    };
  }

  const firstRowCols = splitCsvLine(lines[0]).map(normalizeHeader);
  const rawMetrics = {};
  const badFields = [];
  const rowMap = {};

  if (firstRowCols[0] === "field" && firstRowCols[1] === "value") {
    for (let i = 1; i < lines.length; i++) {
      const [k, v] = splitCsvLine(lines[i]);
      if (k) rowMap[normalizeHeader(k)] = v;
    }
  } else {
    const secondRowCols = splitCsvLine(lines[1]);
    firstRowCols.forEach((colName, idx) => {
      rowMap[colName] = secondRowCols[idx];
    });
  }

  for (const field of fields) {
    const slugLabel = normalizeHeader(field.label);
    const rawVal = rowMap[field.key] !== undefined ? rowMap[field.key] : rowMap[slugLabel];
    const parsedVal = parseFlexibleValue(rawVal, field);
    if (Number.isNaN(parsedVal)) {
      badFields.push(field.label);
    } else {
      rawMetrics[field.key] = parsedVal;
    }
  }

  if (badFields.length > 0) {
    return {
      ok: false,
      error: `Invalid value found in: ${badFields.join(", ")}`
    };
  }

  return {
    ok: true,
    metrics: hydrateDerivedMetrics(rawMetrics, rowMap)
  };
}