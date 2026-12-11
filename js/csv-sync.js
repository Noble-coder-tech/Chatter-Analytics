// ==========================================================================
// CSV Template Generator, Chatter Upload Parser & 5-Second Local Poller
// ==========================================================================

/**
 * Downloads a CSV template containing all currently tracked field keys as headers.
 */
export function downloadCsvTemplate(fields, sampleChatterName = "Chatter Name") {
  const headers = ["chatter_name", ...fields.map((f) => f.key)];
  const sampleRow = [
    sampleChatterName,
    ...fields.map((f) => {
      const halfTarget = Number((Number(f.target || 100) * 0.75).toFixed(2));
      return halfTarget;
    })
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

/**
 * Splits a single CSV line while respecting quoted values.
 */
function splitCsvLine(line) {
  const result = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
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

/**
 * Parses a CSV text string and extracts numeric metrics matching the configured fields.
 * Supports either:
 *   - 2 rows: Header row + 1 data row (standard chatter export)
 *   - 2 columns: `metric,value` rows
 */
export function parseChatterCsvText(csvText, fields) {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    return {
      ok: false,
      error: "CSV must contain a header row and at least one values row."
    };
  }

  const firstRowCols = splitCsvLine(lines[0]).map((h) =>
    h.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")
  );

  const parsedMetrics = {};
  const missingFields = [];

  // Format A: Key-Value rows ("field,value")
  if (firstRowCols[0] === "field" && firstRowCols[1] === "value") {
    const kvMap = {};
    for (let i = 1; i < lines.length; i++) {
      const [k, v] = splitCsvLine(lines[i]);
      if (k) {
        const cleanKey = k.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
        kvMap[cleanKey] = Number(String(v || "").replace(/[$,%]/g, ""));
      }
    }

    for (const field of fields) {
      if (!(field.key in kvMap) || !Number.isFinite(kvMap[field.key]) || kvMap[field.key] < 0) {
        missingFields.push(field.label);
      } else {
        parsedMetrics[field.key] = kvMap[field.key];
      }
    }
  } else {
    // Format B: Column headers + data row
    const secondRowCols = splitCsvLine(lines[1]);
    const rowMap = {};
    firstRowCols.forEach((colName, idx) => {
      rowMap[colName] = secondRowCols[idx];
    });

    for (const field of fields) {
      const rawVal = rowMap[field.key];
      const numVal = Number(String(rawVal ?? "").replace(/[$,%]/g, ""));
      if (rawVal === undefined || rawVal === "" || !Number.isFinite(numVal) || numVal < 0) {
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

/**
 * Optional 5-second local file watcher using Chromium File System Access API.
 */
export class LocalCsvPoller {
  constructor(onFileParsed, onStatusChange) {
    this.onFileParsed = onFileParsed;
    this.onStatusChange = onStatusChange;
    this.fileHandle = null;
    this.lastModified = 0;
    this.timerId = null;
  }

  async pickAndStart(fields, intervalMs = 5000) {
    if (typeof window.showOpenFilePicker !== "function") {
      throw new Error("Local 5s file handle requires a Chromium browser (Chrome/Edge/Brave) over HTTPS or localhost.");
    }

    const [handle] = await window.showOpenFilePicker({
      types: [
        {
          description: "CSV Files",
          accept: { "text/csv": [".csv"] }
        }
      ],
      multiple: false
    });

    this.fileHandle = handle;
    this.lastModified = 0;
    this.stop();

    await this.checkNow(fields);
    this.timerId = setInterval(() => this.checkNow(fields), intervalMs);
    if (this.onStatusChange) {
      this.onStatusChange(true, handle.name);
    }
  }

  async checkNow(fields) {
    if (!this.fileHandle) return;
    const file = await this.fileHandle.getFile();
    if (file.lastModified !== this.lastModified) {
      this.lastModified = file.lastModified;
      const text = await file.text();
      const parsed = parseChatterCsvText(text, fields);
      if (parsed.ok && this.onFileParsed) {
        this.onFileParsed(parsed.metrics, file.name);
      }
    }
  }

  stop() {
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
    if (this.onStatusChange) {
      this.onStatusChange(false, null);
    }
  }
}