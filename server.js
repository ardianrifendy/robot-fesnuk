import express from 'express';
import { createServer } from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import multer from 'multer';
import { Server as SocketServer } from 'socket.io';

import {
  PRODUCTS_DIR,
  clearAllGroups,
  clearHistory,
  createAccount,
  deleteAccount,
  deleteGroups,
  deletePreset,
  deleteProduct,
  ensureStorage,
  getAccounts,
  getGroupStore,
  getHistory,
  getProductById,
  getProductDir,
  getProducts,
  getSettings,
  sanitizeStoredGroups,
  savePreset,
  saveProduct,
  updateGroup,
  updateSettings,
  upsertGroups,
} from './src/storage.js';
import { estimateSpintaxCombinations, renderProductVariant } from './src/spintax.js';
import { closeAccountContext, closeAllContexts } from './src/browser.js';
import { openUrlInAccountBrowser, verifyAccountLogin } from './src/auth.js';
import { discoverGroupsBySearch, scrapeJoinedGroups } from './src/scraper.js';
import { QueueRunner } from './src/queueRunner.js';

ensureStorage();
sanitizeStoredGroups();

export function createAppServer({ customExecutor = null } = {}) {
  const app = express();
  const httpServer = createServer(app);
  const io = new SocketServer(httpServer);
  const runner = new QueueRunner({ customExecutor });

  // Temp upload area before moving files cleanly into `data/products/<id>/`
  const TMP_UPLOAD_DIR = path.join(PRODUCTS_DIR, '_tmp');
  if (!fs.existsSync(TMP_UPLOAD_DIR)) fs.mkdirSync(TMP_UPLOAD_DIR, { recursive: true });

  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, TMP_UPLOAD_DIR),
      filename: (_req, file, cb) => {
        const ext = path.extname(file.originalname || '').toLowerCase() || '.jpg';
        const safeBase = path
          .basename(file.originalname || 'foto', ext)
          .replace(/[^a-zA-Z0-9_-]/g, '_')
          .slice(0, 40);
        cb(null, `${Date.now()}-${crypto.randomBytes(2).toString('hex')}-${safeBase}${ext}`);
      },
    }),
    limits: { fileSize: 25 * 1024 * 1024, files: 12 },
  });

  app.use(express.json({ limit: '10mb' }));
  app.use(
    express.static(path.resolve('public'), {
      etag: false,
      setHeaders: (res) => {
        res.setHeader('Cache-Control', 'no-store');
      },
    })
  );

  // Safe static serving for per-product photos
  app.get('/media/products/:productId/:filename', (req, res) => {
    const safeId = String(req.params.productId).replace(/[^a-zA-Z0-9_-]/g, '');
    const safeFile = path.basename(req.params.filename);
    const fullPath = path.join(PRODUCTS_DIR, safeId, safeFile);
    if (!fs.existsSync(fullPath)) return res.status(404).end();
    return res.sendFile(fullPath);
  });

  // Broadcast queue changes live to all connected UI tabs
  runner.on('update', (state) => {
    io.emit('queue:state', state);
  });

  io.on('connection', (socket) => {
    socket.emit('queue:state', runner.getState());
  });

  // ── Bootstrap ──────────────────────────────────────────────────────
  app.get('/api/bootstrap', (_req, res) => {
    res.json({
      ok: true,
      data: {
        settings: getSettings(),
        accounts: getAccounts(),
        products: getProducts(),
        groupStore: getGroupStore(),
        history: getHistory(200),
        queue: runner.getState(),
      },
    });
  });

  // ── Settings ───────────────────────────────────────────────────────
  app.put('/api/settings', (req, res) => {
    const updated = updateSettings(req.body || {});
    runner.onSettingsUpdated();
    res.json({ ok: true, data: updated });
  });

  // ── Accounts (Multi-Profile Chrome) ────────────────────────────────
  app.post('/api/accounts', (req, res) => {
    const { name, notes } = req.body || {};
    if (!name || !String(name).trim()) {
      return res.status(400).json({ ok: false, error: 'Nama profil akun wajib diisi.' });
    }
    const created = createAccount({ name, notes });
    return res.status(201).json({ ok: true, data: created });
  });

  app.delete('/api/accounts/:id', async (req, res) => {
    try {
      await closeAccountContext(req.params.id);
      deleteAccount(req.params.id);
      return res.json({ ok: true, data: getAccounts() });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/accounts/:id/check-login', async (req, res) => {
    try {
      const result = await verifyAccountLogin(req.params.id, {
        keepTabOpenIfLoggedOut: true,
      });
      return res.json({ ok: true, data: result, accounts: getAccounts() });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/accounts/:id/open-url', async (req, res) => {
    try {
      const { url } = req.body || {};
      if (!url) return res.status(400).json({ ok: false, error: 'URL wajib diisi.' });
      await openUrlInAccountBrowser(req.params.id, url);
      return res.json({ ok: true });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  // ── Products & Spintax Preview ─────────────────────────────────────
  app.post('/api/spintax/preview', (req, res) => {
    const sample = req.body || {};
    const variant = renderProductVariant(sample);
    const titleCombos = estimateSpintaxCombinations(sample.title || '');
    const descCombos = estimateSpintaxCombinations(sample.description || '');
    res.json({
      ok: true,
      data: {
        variant,
        combinations: Math.min(999999, titleCombos * descCombos),
      },
    });
  });

  app.post('/api/products', upload.array('newPhotos', 12), (req, res) => {
    try {
      const body = parseProductBody(req.body);
      if (!body.title) {
        cleanupTempFiles(req.files);
        return res.status(400).json({ ok: false, error: 'Judul produk wajib diisi.' });
      }

      const id = crypto.randomUUID();
      const prodDir = getProductDir(id);
      const uploadedNames = moveUploadedPhotos(req.files, prodDir);

      const saved = saveProduct({ ...body, photos: uploadedNames }, id);
      return res.status(201).json({ ok: true, data: saved });
    } catch (err) {
      cleanupTempFiles(req.files);
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.put('/api/products/:id', upload.array('newPhotos', 12), (req, res) => {
    try {
      const existing = getProductById(req.params.id);
      if (!existing) {
        cleanupTempFiles(req.files);
        return res.status(404).json({ ok: false, error: 'Produk tidak ditemukan.' });
      }

      const body = parseProductBody(req.body);
      const prodDir = getProductDir(existing.id);
      const keptPhotos = Array.isArray(body.existingPhotos) ? body.existingPhotos : existing.photos;
      const newPhotoNames = moveUploadedPhotos(req.files, prodDir);

      const saved = saveProduct(
        {
          ...body,
          photos: [...keptPhotos, ...newPhotoNames],
        },
        existing.id
      );
      return res.json({ ok: true, data: saved });
    } catch (err) {
      cleanupTempFiles(req.files);
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.delete('/api/products/:id', (req, res) => {
    deleteProduct(req.params.id);
    res.json({ ok: true, data: getProducts() });
  });

  // ── Groups & Presets (2-Tab Scraper + Manual + Import) ─────────────
  app.post('/api/groups/scrape-joined', async (req, res) => {
    const { accountId, keyword = '', presetName = '' } = req.body || {};
    try {
      const scraped = await scrapeJoinedGroups(accountId || 'akun-utama', {
        keyword,
        onProgress: (msg) => io.emit('scraper:progress', { mode: 'joined', message: msg }),
      });
      const summary = upsertGroups(scraped, 'joined_scrape');
      let createdPreset = null;
      if (presetName && String(presetName).trim() && summary.touchedIds.length > 0) {
        createdPreset = savePreset({
          name: presetName,
          description: `Hasil tarik grup diikuti (${new Date().toLocaleDateString('id-ID')})`,
          groupIds: summary.touchedIds,
        });
      }
      return res.json({
        ok: true,
        data: {
          scrapedCount: scraped.length,
          added: summary.added,
          updated: summary.updated,
          preset: createdPreset,
          groupStore: getGroupStore(),
        },
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/groups/discover', async (req, res) => {
    const { accountId, query = '', publicOnly = false, presetName = '' } = req.body || {};
    try {
      const discovered = await discoverGroupsBySearch(accountId || 'akun-utama', {
        query,
        publicOnly: Boolean(publicOnly),
        onProgress: (msg) => io.emit('scraper:progress', { mode: 'discover', message: msg }),
      });
      const summary = upsertGroups(discovered, 'discover_scrape');
      let createdPreset = null;
      if (presetName && String(presetName).trim() && summary.touchedIds.length > 0) {
        createdPreset = savePreset({
          name: presetName,
          description: `Kandidat pencarian "${query}"`,
          groupIds: summary.touchedIds,
        });
      }
      return res.json({
        ok: true,
        data: {
          scrapedCount: discovered.length,
          added: summary.added,
          updated: summary.updated,
          preset: createdPreset,
          groupStore: getGroupStore(),
        },
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/groups/manual', (req, res) => {
    const { rawLinks = '', defaultJoined = true, presetId = '', presetName = '' } = req.body || {};
    const lines = String(rawLinks)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length === 0) {
      return res.status(400).json({ ok: false, error: 'Masukkan minimal 1 link grup Facebook.' });
    }

    const items = lines.map((line) => {
      // Allow optional `Nama Grup | https://facebook.com/groups/...` format
      if (line.includes('|')) {
        const [namePart, urlPart] = line.split('|').map((s) => s.trim());
        return { name: namePart, url: urlPart, joined: Boolean(defaultJoined), source: 'manual' };
      }
      return { url: line, joined: Boolean(defaultJoined), source: 'manual' };
    });

    const summary = upsertGroups(items, 'manual');
    let savedPresetObj = null;

    if (summary.touchedIds.length > 0) {
      if (presetName && String(presetName).trim()) {
        savedPresetObj = savePreset({
          name: String(presetName).trim(),
          description: `Input manual (${new Date().toLocaleDateString('id-ID')})`,
          groupIds: summary.touchedIds,
        });
      } else if (presetId) {
        const store = getGroupStore();
        const targetPreset = store.presets.find((p) => p.id === presetId);
        if (targetPreset) {
          savedPresetObj = savePreset({
            id: targetPreset.id,
            name: targetPreset.name,
            description: targetPreset.description,
            groupIds: [...targetPreset.groupIds, ...summary.touchedIds],
          });
        }
      }
    }

    return res.json({
      ok: true,
      data: {
        added: summary.added,
        updated: summary.updated,
        preset: savedPresetObj,
        groupStore: getGroupStore(),
      },
    });
  });

  app.patch('/api/groups/:id', (req, res) => {
    const updated = updateGroup(req.params.id, req.body || {});
    if (!updated) return res.status(404).json({ ok: false, error: 'Grup tidak ditemukan.' });
    return res.json({ ok: true, data: updated, groupStore: getGroupStore() });
  });

  app.post('/api/groups/bulk-delete', (req, res) => {
    const { ids = [] } = req.body || {};
    const nextStore = deleteGroups(Array.isArray(ids) ? ids : []);
    res.json({ ok: true, data: nextStore });
  });

  app.post('/api/groups/clean', (_req, res) => {
    const result = sanitizeStoredGroups();
    res.json({ ok: true, data: result });
  });

  app.delete('/api/groups', (req, res) => {
    const source = String(req.query.source || 'all');
    const nextStore = clearAllGroups(source);
    res.json({ ok: true, data: nextStore });
  });

  app.post('/api/presets', (req, res) => {
    const { name, description, groupIds } = req.body || {};
    if (!name || !String(name).trim()) {
      return res.status(400).json({ ok: false, error: 'Nama preset wajib diisi.' });
    }
    const preset = savePreset({ name, description, groupIds });
    return res.status(201).json({ ok: true, data: preset, groupStore: getGroupStore() });
  });

  app.put('/api/presets/:id', (req, res) => {
    const preset = savePreset({ ...req.body, id: req.params.id });
    return res.json({ ok: true, data: preset, groupStore: getGroupStore() });
  });

  app.delete('/api/presets/:id', (req, res) => {
    deletePreset(req.params.id);
    return res.json({ ok: true, groupStore: getGroupStore() });
  });

  // ── History ────────────────────────────────────────────────────────
  app.get('/api/history', (_req, res) => {
    res.json({ ok: true, data: getHistory(300) });
  });

  app.delete('/api/history', (_req, res) => {
    clearHistory();
    res.json({ ok: true, data: [] });
  });

  // ── Queue Runner (Wizard -> 3-Column Kanban Board) ─────────────────
  app.post('/api/queue/prepare', (req, res) => {
    try {
      const state = runner.prepareQueue(req.body || {});
      return res.json({ ok: true, data: state });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/queue/start', async (_req, res) => {
    try {
      const state = await runner.start();
      return res.json({ ok: true, data: state });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/queue/pause', (_req, res) => {
    runner.pause();
    res.json({ ok: true, data: runner.getState() });
  });

  app.post('/api/queue/resume', (_req, res) => {
    runner.resume();
    res.json({ ok: true, data: runner.getState() });
  });

  app.post('/api/queue/stop', (_req, res) => {
    runner.stop();
    res.json({ ok: true, data: runner.getState() });
  });

  app.post('/api/queue/skip-wait', (_req, res) => {
    runner.skipCurrentWait();
    res.json({ ok: true, data: runner.getState() });
  });

  app.post('/api/queue/cards/:cardId/skip', (req, res) => {
    runner.skipCard(req.params.cardId);
    res.json({ ok: true, data: runner.getState() });
  });

  app.post('/api/queue/cards/:cardId/reroll', (req, res) => {
    runner.rerollCardVariant(req.params.cardId);
    res.json({ ok: true, data: runner.getState() });
  });

  app.post('/api/queue/cards/:cardId/confirm', (req, res) => {
    runner.confirmManualPublish(req.params.cardId);
    res.json({ ok: true, data: runner.getState() });
  });

  app.post('/api/queue/cards/:cardId/retry', async (req, res) => {
    try {
      const state = await runner.retryCard(req.params.cardId);
      return res.json({ ok: true, data: state, history: getHistory(200) });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/queue/retry-failed', async (_req, res) => {
    try {
      const state = await runner.retryAllFailed();
      return res.json({ ok: true, data: state });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err.message });
    }
  });

  return { app, httpServer, io, runner };
}

function parseProductBody(raw = {}) {
  const parseBool = (v, def = false) => {
    if (v === undefined) return def;
    if (typeof v === 'boolean') return v;
    return String(v).toLowerCase() === 'true' || v === '1' || v === 'on';
  };

  let existingPhotos = [];
  if (raw.existingPhotos) {
    try {
      existingPhotos =
        typeof raw.existingPhotos === 'string'
          ? JSON.parse(raw.existingPhotos)
          : raw.existingPhotos;
    } catch {
      existingPhotos = [];
    }
  }

  return {
    title: String(raw.title || '').trim(),
    price: String(raw.price || '0'),
    category: String(raw.category || '').trim(),
    condition: String(raw.condition || 'new').trim(),
    location: String(raw.location || '').trim(),
    description: String(raw.description || '').trim(),
    crosspostKeywords: raw.crosspostKeywords || '',
    meetupPublic: parseBool(raw.meetupPublic, true),
    meetupDoorPickup: parseBool(raw.meetupDoorPickup, false),
    meetupDoorDropoff: parseBool(raw.meetupDoorDropoff, false),
    hideFromFriends: parseBool(raw.hideFromFriends, false),
    status: raw.status === 'archived' ? 'archived' : 'active',
    existingPhotos,
  };
}

function moveUploadedPhotos(files, targetDir) {
  if (!Array.isArray(files) || files.length === 0) return [];
  const names = [];
  for (const file of files) {
    const destName = path.basename(file.filename);
    const destPath = path.join(targetDir, destName);
    fs.renameSync(file.path, destPath);
    names.push(destName);
  }
  return names;
}

function cleanupTempFiles(files) {
  if (!Array.isArray(files)) return;
  for (const f of files) {
    if (f?.path && fs.existsSync(f.path)) {
      fs.rmSync(f.path, { force: true });
    }
  }
}

// Start server directly when invoked via `node server.js`
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve('server.js');

if (isDirectRun) {
  const PORT = Number(process.env.PORT || 3000);
  const { httpServer } = createAppServer();

  httpServer.listen(PORT, () => {
    console.log('====================================================');
    console.log(`  FB Poster Studio V4 berjalan di http://localhost:${PORT}`);
    console.log('====================================================');
  });

  process.on('SIGINT', async () => {
    await closeAllContexts();
    process.exit(0);
  });
}
