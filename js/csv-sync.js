// ==========================================================================
// Team CSV Template, Multi-Chatter Team CSV Parser & Single-Chatter CSV Helper
// ==========================================================================

/**
 * Downloads a whole-team CSV with one row per existing chatter so you can
 * edit all chatters in one file and import them back at once.
 */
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

/**
 * Downloads a single-chatter CSV template for the Chatter CSV Portal.
 */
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

function normalizeHeader(h) {
  return String(h || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
}

function parseNumericMetric(rawVal) {
  if (rawVal === undefined || rawVal === null) return NaN;
  const cleaned = String(rawVal)
    .trim()
    .replace(/[$,%]/g, "")
    .replace(/\b(sec|secs|seconds|min|mins|minutes)\b/gi, "")
    .trim();
  if (cleaned === "") return NaN;
  const num = Number(cleaned);
  return Number.isFinite(num) && num >= 0 ? num : NaN;
}

/**
 * Parses a multi-row Team CSV where each row contains a chatter's name
 * (column `chatter_name`, `name`, or `chatter`) and their metric columns.
 */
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
    ["chatter_name", "name", "chatter", "chatter_id"].includes(h)
  );

  if (nameColIndex === -1) {
    return {
      ok: false,
      error: 'Missing name column. Include a "chatter_name" or "name" column in row 1.'
    };
  }

  const shiftColIndex = headers.findIndex((h) => ["shift", "account", "page"].includes(h));
  const entries = [];
  const errors = [];

  for (let r = 1; r < lines.length; r++) {
    const cells = splitCsvLine(lines[r]);
    const rawName = String(cells[nameColIndex] || "").trim();
    if (!rawName) continue;

    const rowMap = {};
    headers.forEach((col, idx) => {
      rowMap[col] = cells[idx];
    });

    const metrics = {};
    const missingOrBad = [];

    for (const field of fields) {
      // Match either exact key or slugified label
      const slugLabel = normalizeHeader(field.label);
      const rawMetric = rowMap[field.key] !== undefined ? rowMap[field.key] : rowMap[slugLabel];
      const numVal = parseNumericMetric(rawMetric);

      if (Number.isNaN(numVal)) {
        missingOrBad.push(field.label);
      } else {
        metrics[field.key] = numVal;
      }
    }

    if (missingOrBad.length > 0) {
      errors.push(`Row ${r + 1} (${rawName}): invalid/missing ${missingOrBad.join(", ")}`);
    } else {
      entries.push({
        chatterName: rawName,
        shift: shiftColIndex >= 0 ? String(cells[shiftColIndex] || "").trim() : "",
        metrics
      });
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      error: errors.join(" | ")
    };
  }

  if (entries.length === 0) {
    return {
      ok: false,
      error: "No valid chatter rows found in the CSV file."
    };
  }

  return {
    ok: true,
    entries
  };
}

/**
 * Parses a single chatter's CSV upload from the Chatter CSV Portal.
 */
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
  const parsedMetrics = {};
  const missingFields = [];

  if (firstRowCols[0] === "field" && firstRowCols[1] === "value") {
    const kvMap = {};
    for (let i = 1; i < lines.length; i++) {
      const [k, v] = splitCsvLine(lines[i]);
      if (k) {
        kvMap[normalizeHeader(k)] = parseNumericMetric(v);
      }
    }

    for (const field of fields) {
      const slugLabel = normalizeHeader(field.label);
      const val = kvMap[field.key] !== undefined ? kvMap[field.key] : kvMap[slugLabel];
      if (Number.isNaN(val)) {
        missingFields.push(field.label);
      } else {
        parsedMetrics[field.key] = val;
      }
    }
  } else {
    const secondRowCols = splitCsvLine(lines[1]);
    const rowMap = {};
    firstRowCols.forEach((colName, idx) => {
      rowMap[colName] = secondRowCols[idx];
    });

    for (const field of fields) {
      const slugLabel = normalizeHeader(field.label);
      const rawVal = rowMap[field.key] !== undefined ? rowMap[field.key] : rowMap[slugLabel];
      const numVal = parseNumericMetric(rawVal);
      if (Number.isNaN(numVal)) {
        missingFields.push(field.label);
      } else {
        parsedMetrics[field.key] = numVal;
      }
    }
  }

  if (missingFields.length > 0) {
    return {
      ok: false,
      error: `Missing or invalid numeric values for: ${missingFields.join(", ")}`
    };
  }

  return {
    ok: true,
    metrics: parsedMetrics
  };
}