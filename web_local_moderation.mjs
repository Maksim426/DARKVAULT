import { DEFAULT_MODS, parseModMetadata, validatePythonLikeSyntax } from "./web_mod_editor.mjs";
import {
  SUBMISSION_LIMITS,
  generateSubmissionId,
  getCategoryLabel,
  getStatusLabel,
} from "./web_mod_moderation.mjs";

export const SUBMISSIONS_STORAGE_KEY = "darkvault_mod_submissions_v1";
export const AUTHOR_STORAGE_KEY = "darkvault_mod_author_v1";

const COMMUNITY_SEED_FILENAMES = new Set([
  "abyss_vortex_pack.py",
  "coop_sync_blessings.py",
  "stealth_phantom_challenge.py",
  "lantern_warden_pact.py",
  "echo_ricochet_arsenal.py",
  "iron_bastion_protocol.py",
  "void_blink_relic.py",
  "alchemist_loot_forge.py",
]);

function inferSeedCategory(filename) {
  const fn = String(filename || "").toLowerCase();
  if (fn.includes("coop")) return "coop";
  if (fn.includes("bastion")) return "hero";
  if (fn.includes("relic") || fn.includes("arsenal") || fn.includes("forge")) return "item";
  return "gameplay";
}

function getSafeStorage(storage) {
  if (storage && typeof storage.getItem === "function" && typeof storage.setItem === "function") {
    return storage;
  }
  try {
    return globalThis.localStorage || null;
  } catch (_) {
    return null;
  }
}

export function getSeededCommunityCatalog() {
  return DEFAULT_MODS.filter((m) => COMMUNITY_SEED_FILENAMES.has(m.filename)).map((m) => {
    const syn = validatePythonLikeSyntax(m.code);
    const verMatch = m.code.match(/["']version["']\s*:\s*["']([^"'\n]+)["']/);
    const authorMatch = m.code.match(/["']author["']\s*:\s*["']([^"'\n]+)["']/);
    return {
      id: `seed_${m.filename.replace(/\.py$/i, "")}`,
      authorUid: "darkvault_global",
      authorName: authorMatch ? authorMatch[1] : "DarkVault",
      title: m.title,
      filename: m.filename,
      category: inferSeedCategory(m.filename),
      version: verMatch ? verMatch[1] : "1.0",
      description: m.desc,
      moderatorNote: "",
      code: m.code,
      hooks: syn.hooks,
      status: "approved",
      reviewComment: "",
      reviewedByUid: "",
      createdAtMs: 1,
      updatedAtMs: 1,
      isSeed: true,
    };
  });
}

export function getLastAuthorName(storage) {
  const st = getSafeStorage(storage);
  if (!st) return "";
  try {
    return String(st.getItem(AUTHOR_STORAGE_KEY) || "").slice(0, SUBMISSION_LIMITS.authorName.max);
  } catch (_) {
    return "";
  }
}

export function saveLastAuthorName(authorName, storage) {
  const st = getSafeStorage(storage);
  if (!st) return;
  try {
    const clean = String(authorName || "").trim().slice(0, SUBMISSION_LIMITS.authorName.max);
    if (clean) {
      st.setItem(AUTHOR_STORAGE_KEY, clean);
    }
  } catch (_) {}
}

export function loadLocalSubmissions(storage) {
  const st = getSafeStorage(storage);
  if (!st) return [];
  try {
    const raw = st.getItem(SUBMISSIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item === "object" && typeof item.id === "string" && typeof item.code === "string")
      .sort((a, b) => (b.updatedAtMs || b.createdAtMs || 0) - (a.updatedAtMs || a.createdAtMs || 0));
  } catch (_) {
    return [];
  }
}

export function saveLocalSubmissions(list, storage) {
  const st = getSafeStorage(storage);
  if (!st) return false;
  try {
    st.setItem(SUBMISSIONS_STORAGE_KEY, JSON.stringify(Array.isArray(list) ? list : []));
    return true;
  } catch (_) {
    return false;
  }
}

export function createLocalSubmission(normalizedPayload, storage) {
  const now = Date.now();
  const id = generateSubmissionId(normalizedPayload.filename);
  const entry = {
    id,
    authorUid: "local_author",
    authorName: normalizedPayload.authorName,
    title: normalizedPayload.title,
    filename: normalizedPayload.filename,
    category: normalizedPayload.category,
    version: normalizedPayload.version,
    description: normalizedPayload.description,
    moderatorNote: normalizedPayload.moderatorNote || "",
    code: normalizedPayload.code,
    hooks: Array.isArray(normalizedPayload.hooks) ? normalizedPayload.hooks.slice(0, SUBMISSION_LIMITS.hooksMax) : [],
    status: "pending",
    reviewComment: "",
    reviewedByUid: "",
    createdAtMs: now,
    updatedAtMs: now,
  };
  const current = loadLocalSubmissions(storage);
  const next = [entry, ...current];
  saveLocalSubmissions(next, storage);
  saveLastAuthorName(entry.authorName, storage);
  return entry;
}

export function updateLocalSubmission(submissionId, normalizedPayload, storage) {
  const current = loadLocalSubmissions(storage);
  const now = Date.now();
  let updatedItem = null;
  const next = current.map((item) => {
    if (item.id !== submissionId) return item;
    updatedItem = {
      ...item,
      authorName: normalizedPayload.authorName,
      title: normalizedPayload.title,
      filename: normalizedPayload.filename,
      category: normalizedPayload.category,
      version: normalizedPayload.version,
      description: normalizedPayload.description,
      moderatorNote: normalizedPayload.moderatorNote || "",
      code: normalizedPayload.code,
      hooks: Array.isArray(normalizedPayload.hooks) ? normalizedPayload.hooks.slice(0, SUBMISSION_LIMITS.hooksMax) : [],
      updatedAtMs: now,
    };
    return updatedItem;
  });
  if (updatedItem) {
    saveLocalSubmissions(next, storage);
    saveLastAuthorName(updatedItem.authorName, storage);
  }
  return updatedItem;
}

export function setLocalSubmissionStatus(submissionId, status, reviewComment = "", storage) {
  const current = loadLocalSubmissions(storage);
  const now = Date.now();
  let changed = null;
  const next = current.map((item) => {
    if (item.id !== submissionId) return item;
    changed = {
      ...item,
      status,
      reviewComment: String(reviewComment || "").trim().slice(0, SUBMISSION_LIMITS.reviewComment.max),
      updatedAtMs: now,
    };
    return changed;
  });
  if (changed) {
    saveLocalSubmissions(next, storage);
  }
  return changed;
}

export function deleteLocalSubmission(submissionId, storage) {
  const current = loadLocalSubmissions(storage);
  const next = current.filter((item) => item.id !== submissionId);
  if (next.length === current.length) return false;
  saveLocalSubmissions(next, storage);
  return true;
}

export function getApprovedCatalogMods(localSubmissions = []) {
  const localApproved = (Array.isArray(localSubmissions) ? localSubmissions : []).filter(
    (s) => s.status === "approved"
  );
  const seeds = getSeededCommunityCatalog();
  const seenFiles = new Set(localApproved.map((m) => String(m.filename || "").toLowerCase()));
  return [...localApproved, ...seeds.filter((s) => !seenFiles.has(String(s.filename || "").toLowerCase()))];
}

export function buildSubmissionAnketaJson(submission) {
  const meta = parseModMetadata(submission?.code || "", submission?.filename || "custom_mod.py");
  const payload = {
    schema: "darkvault-mod-anketa-v1",
    id: submission?.id || generateSubmissionId(submission?.filename),
    title: submission?.title || meta.title,
    filename: submission?.filename || "custom_mod.py",
    author: submission?.authorName || "Community",
    category: submission?.category || "gameplay",
    categoryLabel: getCategoryLabel(submission?.category || "gameplay"),
    version: submission?.version || "1.0",
    status: submission?.status || "pending",
    statusLabel: getStatusLabel(submission?.status || "pending"),
    description: submission?.description || meta.desc,
    note: submission?.moderatorNote || "",
    hooks: Array.isArray(submission?.hooks) ? submission.hooks : [],
    code: submission?.code || "",
  };
  return JSON.stringify(payload, null, 2);
}
