// ==========================================================================
// Per-Chatter Notes CRUD & Full Weekly Reset + Archive Snapshots
// ==========================================================================

import { evaluateChatter, DEFAULT_TIER_CONFIG } from "./grading-engine.js";

export function addChatterNote(chatter, text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return chatter;

  const newNote = {
    id: `note_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
    text: trimmed,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  return {
    ...chatter,
    notes: [newNote, ...(Array.isArray(chatter.notes) ? chatter.notes : [])],
    lastUpdated: new Date().toISOString()
  };
}

export function editChatterNote(chatter, noteId, updatedText) {
  const trimmed = String(updatedText || "").trim();
  if (!trimmed) return chatter;

  const notes = Array.isArray(chatter.notes) ? chatter.notes : [];
  return {
    ...chatter,
    notes: notes.map((n) =>
      n.id === noteId
        ? { ...n, text: trimmed, updatedAt: new Date().toISOString() }
        : n
    ),
    lastUpdated: new Date().toISOString()
  };
}

export function deleteChatterNote(chatter, noteId) {
  const notes = Array.isArray(chatter.notes) ? chatter.notes : [];
  return {
    ...chatter,
    notes: notes.filter((n) => n.id !== noteId),
    lastUpdated: new Date().toISOString()
  };
}

export function getCurrentWeekLabel(referenceDate = new Date()) {
  const d = new Date(referenceDate);
  const day = d.getDay();
  const diffToMonday = d.getDate() - day + (day === 0 ? -6 : 1);
  const monday = new Date(d.setDate(diffToMonday));
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);

  const fmt = (dt) =>
    dt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

  return `${fmt(monday)} – ${fmt(sunday)}`;
}

export function createWeeklySnapshotAndReset(
  chatters,
  fields,
  currentWeekLabel,
  groups = [],
  tierConfig = DEFAULT_TIER_CONFIG
) {
  const archivedChatters = chatters.map((chatter) => {
    const evalResult = evaluateChatter(chatter, fields, groups, tierConfig);
    return {
      chatterId: chatter.id,
      name: chatter.name,
      shift: chatter.shift || "",
      groupNames: evalResult.matchingGroups.map((g) => g.name),
      averageScore: evalResult.averageScore,
      glow: evalResult.glow,
      tierLabel: evalResult.tierLabel,
      tierColor: evalResult.tierColor,
      fieldBreakdown: evalResult.fieldBreakdown,
      notesSnapshot: Array.isArray(chatter.notes) ? [...chatter.notes] : []
    };
  });

  const teamAvg =
    archivedChatters.length > 0
      ? Number(
          (
            archivedChatters.reduce((sum, c) => sum + c.averageScore, 0) /
            archivedChatters.length
          ).toFixed(2)
        )
      : 0;

  const totalRevenueArchived = chatters.reduce(
    (sum, c) => sum + Number(c.metrics?.total_revenue || 0),
    0
  );

  const snapshot = {
    id: `week_${Date.now()}`,
    weekLabel: currentWeekLabel || getCurrentWeekLabel(),
    archivedAt: new Date().toISOString(),
    teamAverage: teamAvg,
    totalRevenueArchived,
    fieldsSnapshot: fields.map((f) => ({ ...f })),
    groupsSnapshot: groups.map((g) => ({ ...g })),
    chatters: archivedChatters
  };

  const zeroMetrics = {};
  fields.forEach((f) => {
    zeroMetrics[f.key] = 0;
  });

  const resetChatters = chatters.map((chatter) => ({
    ...chatter,
    metrics: { ...zeroMetrics },
    lastUpdated: new Date().toISOString()
  }));

  return {
    snapshot,
    resetChatters
  };
}