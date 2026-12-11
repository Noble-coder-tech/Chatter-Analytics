// ==========================================================================
// Per-Chatter Coaching Notes & Full Weekly Reset + Archive Snapshot
// ==========================================================================

import { evaluateChatter } from "./grading-engine.js";

export function addChatterNote(chatter, noteText) {
  const cleanText = String(noteText || "").trim();
  if (!cleanText) return chatter;

  const newNote = {
    id: `note_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    text: cleanText,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  const existingNotes = Array.isArray(chatter.notes) ? chatter.notes : [];
  return {
    ...chatter,
    notes: [newNote, ...existingNotes],
    lastUpdated: new Date().toISOString()
  };
}

export function editChatterNote(chatter, noteId, updatedText) {
  const cleanText = String(updatedText || "").trim();
  if (!cleanText) return chatter;

  const notes = (chatter.notes || []).map((note) =>
    note.id === noteId
      ? { ...note, text: cleanText, updatedAt: new Date().toISOString() }
      : note
  );

  return {
    ...chatter,
    notes,
    lastUpdated: new Date().toISOString()
  };
}

export function deleteChatterNote(chatter, noteId) {
  const notes = (chatter.notes || []).filter((note) => note.id !== noteId);
  return {
    ...chatter,
    notes,
    lastUpdated: new Date().toISOString()
  };
}

export function getCurrentWeekLabel(referenceDate = new Date()) {
  const date = new Date(referenceDate);
  const day = date.getDay();
  const diffToMonday = day === 0 ? -6 : 1 - day;

  const monday = new Date(date);
  monday.setDate(date.getDate() + diffToMonday);
  monday.setHours(0, 0, 0, 0);

  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  sunday.setHours(23, 59, 59, 999);

  const fmt = (d) =>
    d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

  return `${fmt(monday)} – ${fmt(sunday)}`;
}

/**
 * Preserves the ENTIRE week's state (all chatters, all tracked fields & targets,
 * all metric values, marks, glow colors, and notes) inside an immutable snapshot,
 * then resets active weekly metric values to 0 for the new week.
 */
export function createWeeklySnapshotAndReset(chatters, fields, weekLabel) {
  const archivedAt = new Date().toISOString();
  const snapshotId = `week_${Date.now()}`;
  const fieldsSnapshot = fields.map((f) => ({ ...f }));

  const chatterSnapshots = chatters.map((chatter) => {
    const evaluation = evaluateChatter(chatter, fieldsSnapshot);
    return {
      chatterId: chatter.id,
      name: chatter.name,
      shift: chatter.shift || "Standard Shift",
      metrics: { ...(chatter.metrics || {}) },
      fieldBreakdown: evaluation.fieldBreakdown,
      averageScore: evaluation.averageScore,
      glow: evaluation.glow,
      tierLabel: evaluation.tierLabel,
      notesSnapshot: [...(chatter.notes || [])]
    };
  });

  const totalRevenueArchived = chatterSnapshots.reduce(
    (sum, item) => sum + Number(item.metrics?.total_revenue || 0),
    0
  );

  const teamAverage =
    chatterSnapshots.length > 0
      ? Number(
          (
            chatterSnapshots.reduce((sum, item) => sum + item.averageScore, 0) /
            chatterSnapshots.length
          ).toFixed(2)
        )
      : 0;

  const snapshot = {
    id: snapshotId,
    weekLabel: weekLabel || getCurrentWeekLabel(),
    archivedAt,
    teamAverage,
    totalRevenueArchived,
    fieldsSnapshot,
    chatters: chatterSnapshots
  };

  const zeroMetrics = {};
  fieldsSnapshot.forEach((f) => {
    zeroMetrics[f.key] = 0;
  });

  const resetChatters = chatters.map((chatter) => ({
    ...chatter,
    metrics: { ...zeroMetrics },
    lastUpdated: archivedAt
  }));

  return { snapshot, resetChatters };
}