import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT_DIR = process.cwd();
export const DATA_DIR = process.env.FB_STUDIO_DATA_DIR
  ? path.resolve(process.env.FB_STUDIO_DATA_DIR)
  : path.join(ROOT_DIR, 'data');
export const PRODUCTS_DIR = path.join(DATA_DIR, 'products');
export const SESSIONS_DIR = path.join(DATA_DIR, 'sessions');

const FILES = {
  settings: path.join(DATA_DIR, 'settings.json'),
  accounts: path.join(DATA_DIR, 'accounts.json'),
  catalog: path.join(DATA_DIR, 'catalog.json'),
  groups: path.join(DATA_DIR, 'groups.json'),
  history: path.join(DATA_DIR, 'history.json'),
  activeQueue: path.join(DATA_DIR, 'active-queue.json'),
};

export const DEFAULT_SETTINGS = {
  executionMode: 'autofill', // 'autofill' | 'autopost'
  maxConcurrentTabs: 1, // 1..5 parallel tabs/windows
  delayActionMinMs: 1400,
  delayActionMaxMs: 3200,
  delayGroupMinSec: 55,
  delayGroupMaxSec: 110,
  coolingBreakEvery: 5, // rest every N cards (0 = off)
  coolingBreakSec: 240, // 4 minutes
  cooldownHours: 24, // prevent reposting same product to same group within N hours
};

/**
 * Normalize any Facebook group link to `https://www.facebook.com/groups/<slug-or-id>`.
 */
export function normalizeGroupUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let cleaned = rawUrl.trim();
  if (!cleaned) return null;
  if (!/^https?:\/\//i.test(cleaned)) {
    cleaned = 'https://' + cleaned;
  }
  try {
    const u = new URL(cleaned);
    if (!/facebook\.com$/i.test(u.hostname)) return null;
    const match = u.pathname.match(/\/groups\/([^/?#]+)/i);
    if (!match || !match[1]) return null;
    const slug = match[1].trim();
    const reserved = new Set(['joins', 'feed', 'discover', 'search', 'create', 'notifications']);
    if (reserved.has(slug.toLowerCase())) return null;
    return `https://www.facebook.com/groups/${slug}`;
  } catch {
    return null;
  }
}

export function ensureStorage() {
  for (const dir of [DATA_DIR, PRODUCTS_DIR, SESSIONS_DIR]) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }

  if (!fs.existsSync(FILES.settings)) {
    writeJsonAtomic(FILES.settings, DEFAULT_SETTINGS);
  }
  if (!fs.existsSync(FILES.accounts)) {
    const defaultAccount = {
      id: 'akun-utama',
      name: 'Akun Utama',
      notes: 'Profil Chrome utama untuk Facebook',
      fbName: null,
      fbPhoto: null,
      loggedIn: false,
      lastCheckedAt: null,
      createdAt: new Date().toISOString(),
    };
    writeJsonAtomic(FILES.accounts, [defaultAccount]);
  }
  if (!fs.existsSync(FILES.catalog)) {
    writeJsonAtomic(FILES.catalog, []);
  }
  if (!fs.existsSync(FILES.groups)) {
    writeJsonAtomic(FILES.groups, { groups: [], presets: [] });
  }
  if (!fs.existsSync(FILES.history)) {
    writeJsonAtomic(FILES.history, []);
  }
}

function readJson(filePath, fallback) {
  ensureStorage();
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

let atomicWriteSeq = 0;

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${++atomicWriteSeq}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

// ── Settings ──────────────────────────────────────────────────────────

export function getSettings() {
  const saved = readJson(FILES.settings, DEFAULT_SETTINGS);
  return { ...DEFAULT_SETTINGS, ...saved };
}

export function updateSettings(patch) {
  const current = getSettings();
  const next = {
    ...current,
    executionMode: patch.executionMode === 'autopost' ? 'autopost' : patch.executionMode === 'autofill' ? 'autofill' : current.executionMode,
    maxConcurrentTabs: clampInt(patch.maxConcurrentTabs, 1, 5, current.maxConcurrentTabs ?? 1),
    delayActionMinMs: clampInt(patch.delayActionMinMs, 500, 30000, current.delayActionMinMs),
    delayActionMaxMs: clampInt(patch.delayActionMaxMs, 800, 60000, current.delayActionMaxMs),
    delayGroupMinSec: clampInt(patch.delayGroupMinSec, 5, 3600, current.delayGroupMinSec),
    delayGroupMaxSec: clampInt(patch.delayGroupMaxSec, 5, 7200, current.delayGroupMaxSec),
    coolingBreakEvery: clampInt(patch.coolingBreakEvery, 0, 100, current.coolingBreakEvery),
    coolingBreakSec: clampInt(patch.coolingBreakSec, 10, 7200, current.coolingBreakSec),
    cooldownHours: clampInt(patch.cooldownHours, 0, 720, current.cooldownHours),
  };
  if (next.delayActionMaxMs < next.delayActionMinMs) {
    next.delayActionMaxMs = next.delayActionMinMs;
  }
  if (next.delayGroupMaxSec < next.delayGroupMinSec) {
    next.delayGroupMaxSec = next.delayGroupMinSec;
  }
  writeJsonAtomic(FILES.settings, next);
  return next;
}

function clampInt(val, min, max, fallback) {
  const n = Number.parseInt(val, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// ── Accounts (Multi-Profile Chrome) ───────────────────────────────────

export function getAccounts() {
  return readJson(FILES.accounts, []);
}

export function getAccountById(id) {
  return getAccounts().find((a) => a.id === id) || null;
}

export function getAccountSessionDir(accountId) {
  const safeId = String(accountId || 'akun-utama').replace(/[^a-zA-Z0-9_-]/g, '_');
  const dir = path.join(SESSIONS_DIR, safeId);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function createAccount({ name, notes = '' }) {
  const accounts = getAccounts();
  const slugBase = String(name || 'akun')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24) || 'akun';
  const id = `${slugBase}-${crypto.randomBytes(3).toString('hex')}`;
  const acc = {
    id,
    name: String(name || 'Akun Baru').trim(),
    notes: String(notes || '').trim(),
    fbName: null,
    fbPhoto: null,
    loggedIn: false,
    lastCheckedAt: null,
    createdAt: new Date().toISOString(),
  };
  accounts.push(acc);
  writeJsonAtomic(FILES.accounts, accounts);
  getAccountSessionDir(id);
  return acc;
}

export function updateAccount(id, patch) {
  const accounts = getAccounts();
  const idx = accounts.findIndex((a) => a.id === id);
  if (idx === -1) return null;
  accounts[idx] = { ...accounts[idx], ...patch, id };
  writeJsonAtomic(FILES.accounts, accounts);
  return accounts[idx];
}

export function deleteAccount(id) {
  const accounts = getAccounts();
  if (accounts.length <= 1) {
    throw new Error('Minimal harus ada 1 profil akun tersimpan.');
  }
  const filtered = accounts.filter((a) => a.id !== id);
  writeJsonAtomic(FILES.accounts, filtered);
  const sessionDir = path.join(SESSIONS_DIR, id.replace(/[^a-zA-Z0-9_-]/g, '_'));
  if (fs.existsSync(sessionDir)) {
    fs.rmSync(sessionDir, { recursive: true, force: true });
  }
  return true;
}

// ── Product Catalog (Clean Per-Product Photo Folders) ─────────────────

export function getProducts() {
  return readJson(FILES.catalog, []);
}

export function getProductById(id) {
  return getProducts().find((p) => p.id === id) || null;
}

export function getProductDir(productId) {
  const safeId = String(productId).replace(/[^a-zA-Z0-9_-]/g, '');
  const dir = path.join(PRODUCTS_DIR, safeId);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getProductPhotoPaths(product) {
  if (!product || !Array.isArray(product.photos)) return [];
  const dir = getProductDir(product.id);
  return product.photos
    .map((f) => path.join(dir, path.basename(f)))
    .filter((full) => fs.existsSync(full));
}

export function saveProduct(input, existingId = null) {
  const catalog = getProducts();
  const now = new Date().toISOString();
  const id = existingId || crypto.randomUUID();
  const idx = catalog.findIndex((p) => p.id === id);
  const existing = idx >= 0 ? catalog[idx] : null;

  const product = {
    id,
    title: String(input.title ?? existing?.title ?? '').trim(),
    price: String(input.price ?? existing?.price ?? '0').replace(/\D/g, '') || '0',
    category: String(input.category ?? existing?.category ?? '').trim(),
    condition: input.condition || existing?.condition || 'new',
    location: String(input.location ?? existing?.location ?? '').trim(),
    description: String(input.description ?? existing?.description ?? '').trim(),
    crosspostKeywords: Array.isArray(input.crosspostKeywords)
      ? input.crosspostKeywords.map((k) => String(k).trim()).filter(Boolean)
      : String(input.crosspostKeywords ?? (existing?.crosspostKeywords || []).join(', '))
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean),
    meetupPublic: input.meetupPublic !== undefined ? Boolean(input.meetupPublic) : (existing?.meetupPublic ?? true),
    meetupDoorPickup: input.meetupDoorPickup !== undefined ? Boolean(input.meetupDoorPickup) : (existing?.meetupDoorPickup ?? false),
    meetupDoorDropoff: input.meetupDoorDropoff !== undefined ? Boolean(input.meetupDoorDropoff) : (existing?.meetupDoorDropoff ?? false),
    hideFromFriends: input.hideFromFriends !== undefined ? Boolean(input.hideFromFriends) : (existing?.hideFromFriends ?? false),
    photos: Array.isArray(input.photos) ? input.photos.map((p) => path.basename(p)) : (existing?.photos ?? []),
    status: input.status === 'archived' ? 'archived' : 'active',
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };

  // Clean up any removed photo files from disk
  const prodDir = getProductDir(id);
  if (fs.existsSync(prodDir)) {
    const keep = new Set(product.photos);
    for (const file of fs.readdirSync(prodDir)) {
      if (!keep.has(file)) {
        fs.rmSync(path.join(prodDir, file), { force: true });
      }
    }
  }

  if (idx >= 0) {
    catalog[idx] = product;
  } else {
    catalog.unshift(product);
  }
  writeJsonAtomic(FILES.catalog, catalog);
  return product;
}

export function deleteProduct(id) {
  const catalog = getProducts();
  const next = catalog.filter((p) => p.id !== id);
  writeJsonAtomic(FILES.catalog, next);
  const dir = path.join(PRODUCTS_DIR, String(id).replace(/[^a-zA-Z0-9_-]/g, ''));
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return next.length !== catalog.length;
}

// ── Groups & Presets ──────────────────────────────────────────────────

export function getGroupStore() {
  const store = readJson(FILES.groups, { groups: [], presets: [] });
  return {
    groups: Array.isArray(store.groups) ? store.groups : [],
    presets: Array.isArray(store.presets) ? store.presets : [],
  };
}

/**
 * Upsert an array of scraped or manually pasted groups cleanly without duplicates.
 */
export function upsertGroups(rawGroups, defaultSource = 'manual') {
  const store = getGroupStore();
  const byUrl = new Map(store.groups.map((g) => [g.url.toLowerCase(), g]));
  let added = 0;
  let updated = 0;
  const touchedIds = [];

  for (const item of rawGroups) {
    const normalizedUrl = normalizeGroupUrl(item.url || item);
    if (!normalizedUrl) continue;
    const key = normalizedUrl.toLowerCase();
    const fallbackName = normalizedUrl.split('/groups/')[1] || 'Grup Facebook';
    const cleanName = cleanGroupName(item.name) || fallbackName;

    const existing = byUrl.get(key);
    if (existing) {
      if (item.name && cleanName !== fallbackName) existing.name = cleanName;
      if (item.privacy && item.privacy !== 'unknown') existing.privacy = item.privacy;
      if (item.memberInfo) existing.memberInfo = item.memberInfo;
      if (typeof item.joined === 'boolean') existing.joined = item.joined;
      updated += 1;
      touchedIds.push(existing.id);
    } else {
      const created = {
        id: crypto.randomUUID(),
        url: normalizedUrl,
        name: cleanName,
        privacy: item.privacy || 'unknown', // 'public' | 'private' | 'unknown'
        memberInfo: item.memberInfo || '',
        joined: typeof item.joined === 'boolean' ? item.joined : defaultSource === 'joined_scrape',
        isBlacklisted: false,
        notes: item.notes ? String(item.notes).trim() : '',
        source: item.source || defaultSource,
        lastPostedAt: null,
        createdAt: new Date().toISOString(),
      };
      store.groups.push(created);
      byUrl.set(key, created);
      added += 1;
      touchedIds.push(created.id);
    }
  }

  writeJsonAtomic(FILES.groups, store);
  return { added, updated, touchedIds, groups: store.groups };
}

export function cleanGroupName(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let s = raw.split(/\r?\n/)[0].trim();

  // Strip unread notification prefix ("Belum dibaca" / "Unread")
  s = s.replace(/^(Belum dibaca|Unread)\s*/i, '');

  // If string is a Facebook "Welcome to <Group>" or approval notification, extract the group name
  const welcomeMatch = s.match(
    /^Selamat datang di\s+(.+?)(?:\.\.\.|\.\s+(?:Sekarang Anda|Admin telah)|Admin telah|$)/i
  );
  if (welcomeMatch?.[1]) {
    s = welcomeMatch[1];
  }

  const canPostMatch = s.match(
    /^Sekarang Anda bisa memposting dan berkomentar di\s+(.+?)(?:\.\d+|\.$|$)/i
  );
  if (canPostMatch?.[1]) {
    s = canPostMatch[1];
  }

  const taggedInMatch = s.match(/\bdi foto di\s+(.+?)(?:\.\d+|\.$|$)/i);
  if (taggedInMatch?.[1]) {
    s = taggedInMatch[1];
  }

  return s
    .replace(/Sekarang Anda bisa memposting.*$/i, '')
    .replace(/Admin telah menyetujui.*$/i, '')
    .replace(/Terakhir aktif.*$/i, '')
    .replace(/Last active.*$/i, '')
    .replace(/\b\d+[.,]?\d*\s*(rb|jt|k|m)?\s*(anggota|members).*$/i, '')
    .replace(/Grup (Publik|Privat|Public|Private).*$/i, '')
    .replace(/\.?\s*\d+\s*(detik|menit|jam|hari|minggu|bln|thn|m|h|d)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function clearAllGroups(sourceFilter = 'all') {
  if (!sourceFilter || sourceFilter === 'all') {
    const empty = { groups: [], presets: [] };
    writeJsonAtomic(FILES.groups, empty);
    return empty;
  }

  const store = getGroupStore();
  const removedIds = new Set();
  store.groups = store.groups.filter((g) => {
    const isScraped = g.source === 'joined_scrape' || g.source === 'discover_scrape';
    const shouldRemove =
      sourceFilter === 'scraped' ? isScraped : g.source === sourceFilter;
    if (shouldRemove) removedIds.add(g.id);
    return !shouldRemove;
  });

  if (removedIds.size > 0) {
    store.presets = store.presets.map((p) => ({
      ...p,
      groupIds: p.groupIds.filter((gid) => !removedIds.has(gid)),
    }));
  }

  writeJsonAtomic(FILES.groups, store);
  return store;
}

export function sanitizeStoredGroups() {
  const store = getGroupStore();
  let fixed = 0;

  for (const g of store.groups) {
    const cleaned = cleanGroupName(g.name);
    if (cleaned && cleaned !== g.name) {
      g.name = cleaned;
      fixed += 1;
    }
    if (g.memberInfo && /Belum dibaca|Selamat datang|Sekarang Anda bisa/i.test(g.memberInfo)) {
      g.memberInfo = '';
    }
  }

  writeJsonAtomic(FILES.groups, store);
  return { fixed, store };
}

export function updateGroup(id, patch) {
  const store = getGroupStore();
  const idx = store.groups.findIndex((g) => g.id === id);
  if (idx === -1) return null;
  const g = store.groups[idx];
  store.groups[idx] = {
    ...g,
    name: patch.name !== undefined ? String(patch.name).trim() || g.name : g.name,
    isBlacklisted: patch.isBlacklisted !== undefined ? Boolean(patch.isBlacklisted) : g.isBlacklisted,
    joined: patch.joined !== undefined ? Boolean(patch.joined) : g.joined,
    notes: patch.notes !== undefined ? String(patch.notes).trim() : g.notes,
  };
  writeJsonAtomic(FILES.groups, store);
  return store.groups[idx];
}

export function deleteGroups(ids) {
  const idSet = new Set(ids);
  const store = getGroupStore();
  store.groups = store.groups.filter((g) => !idSet.has(g.id));
  store.presets = store.presets.map((p) => ({
    ...p,
    groupIds: p.groupIds.filter((gid) => !idSet.has(gid)),
  }));
  writeJsonAtomic(FILES.groups, store);
  return store;
}

export function savePreset({ id, name, description = '', groupIds = [] }) {
  const store = getGroupStore();
  const validIds = new Set(store.groups.map((g) => g.id));
  const cleanIds = [...new Set(groupIds)].filter((gid) => validIds.has(gid));
  const now = new Date().toISOString();

  if (id) {
    const idx = store.presets.findIndex((p) => p.id === id);
    if (idx >= 0) {
      store.presets[idx] = {
        ...store.presets[idx],
        name: String(name || store.presets[idx].name).trim(),
        description: String(description).trim(),
        groupIds: cleanIds,
        updatedAt: now,
      };
      writeJsonAtomic(FILES.groups, store);
      return store.presets[idx];
    }
  }

  const created = {
    id: crypto.randomUUID(),
    name: String(name || 'Preset Grup').trim(),
    description: String(description).trim(),
    groupIds: cleanIds,
    createdAt: now,
    updatedAt: now,
  };
  store.presets.push(created);
  writeJsonAtomic(FILES.groups, store);
  return created;
}

export function deletePreset(id) {
  const store = getGroupStore();
  store.presets = store.presets.filter((p) => p.id !== id);
  writeJsonAtomic(FILES.groups, store);
  return store.presets;
}

// ── History & Cooldown Guard ──────────────────────────────────────────

export function getHistory(limit = 300) {
  const rows = readJson(FILES.history, []);
  return rows.slice(0, limit);
}

export function appendHistory(entry) {
  const rows = readJson(FILES.history, []);
  const record = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    ...entry,
  };
  rows.unshift(record);
  if (rows.length > 1000) rows.length = 1000;
  writeJsonAtomic(FILES.history, rows);

  // Also stamp lastPostedAt on the group if status === 'done'
  if (entry.status === 'done' && entry.groupId) {
    const store = getGroupStore();
    const g = store.groups.find((item) => item.id === entry.groupId);
    if (g) {
      g.lastPostedAt = record.at;
      writeJsonAtomic(FILES.groups, store);
    }
  }
  return record;
}

export function clearHistory() {
  writeJsonAtomic(FILES.history, []);
}

export function saveQueueSnapshot(snapshot) {
  try {
    writeJsonAtomic(FILES.activeQueue, snapshot);
  } catch {
    // Non-fatal
  }
}

export function loadQueueSnapshot() {
  try {
    if (!fs.existsSync(FILES.activeQueue)) return null;
    return JSON.parse(fs.readFileSync(FILES.activeQueue, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Returns remaining hours if `productId` was already posted to `targetUrl` within `cooldownHours`.
 */
export function checkGroupCooldown(productId, targetUrl, cooldownHours) {
  if (!cooldownHours || cooldownHours <= 0 || !targetUrl) return null;
  const norm = normalizeGroupUrl(targetUrl)?.toLowerCase() || targetUrl.toLowerCase();
  const rows = readJson(FILES.history, []);
  const cutoffMs = cooldownHours * 3600 * 1000;
  const now = Date.now();

  for (const row of rows) {
    if (row.status !== 'done') continue;
    if (productId && row.productId !== productId) continue;
    const rowUrl = (normalizeGroupUrl(row.targetUrl) || row.targetUrl || '').toLowerCase();
    if (rowUrl && rowUrl === norm) {
      const elapsed = now - new Date(row.at).getTime();
      if (elapsed < cutoffMs) {
        const remainingHours = Math.max(0.1, ((cutoffMs - elapsed) / 3600000)).toFixed(1);
        return { inCooldown: true, lastAt: row.at, remainingHours };
      }
      break;
    }
  }
  return null;
}
