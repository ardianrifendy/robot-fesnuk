import EventEmitter from 'node:events';
import crypto from 'node:crypto';
import {
  appendHistory,
  checkGroupCooldown,
  getAccountById,
  getGroupStore,
  getProductById,
  getProductPhotoPaths,
  getSettings,
  loadQueueSnapshot,
  saveQueueSnapshot,
} from './storage.js';
import { renderProductVariant } from './spintax.js';
import { getOrLaunchContext } from './browser.js';
import { postToMarketplace } from './marketplace.js';
import { postToGroupTarget } from './groupPoster.js';
import { randomBetween, sleep } from './selectors.js';

/**
 * Stateful Card-by-Card Queue Runner powering the 3-Column Stage Board:
 *   Column 1: `queued`      (Antrean)
 *   Column 2: `processing`  (Sedang Diproses)
 *   Column 3: `finished`    (Selesai / Hasil: done | skipped | failed)
 */
export class QueueRunner extends EventEmitter {
  constructor({ customExecutor = null } = {}) {
    super();
    this.customExecutor = customExecutor;
    this.resetState();
    if (!customExecutor) {
      this._restoreFromDisk();
    }
  }

  _restoreFromDisk() {
    const snap = loadQueueSnapshot();
    if (!snap || !Array.isArray(snap.cards) || snap.cards.length === 0) return;
    this.sessionId = snap.sessionId || crypto.randomUUID();
    this.accountId = snap.accountId || 'akun-utama';
    this.accountName = snap.accountName || null;
    this.productId = snap.productId || null;
    this.productTitle = snap.productTitle || null;
    this.scope = snap.scope || 'both';
    this.executionMode = snap.executionMode || 'autofill';
    this.respectCooldown = snap.respectCooldown !== false;
    this.cards = snap.cards.map((c) => {
      if (c.column === 'processing') {
        return {
          ...c,
          column: 'queued',
          percent: 0,
          awaitingManualPublish: false,
          stepLabel: 'Menunggu giliran (dipulihkan setelah restart server)',
        };
      }
      return c;
    });
    const hasQueued = this.cards.some((c) => c.column === 'queued');
    if (snap.status === 'running') {
      this.status = hasQueued ? 'paused' : 'completed';
    } else {
      this.status = snap.status || (hasQueued ? 'ready' : 'completed');
    }
  }

  _persistToDisk() {
    if (this.customExecutor) return;
    const sig = `${this.sessionId}|${this.status}|${this.cards.map((c) => `${c.id}:${c.column}:${c.outcome}`).join(',')}`;
    if (sig === this._lastPersistedSig) return;
    this._lastPersistedSig = sig;
    saveQueueSnapshot({
      sessionId: this.sessionId,
      status: this.status,
      accountId: this.accountId,
      accountName: this.accountName,
      productId: this.productId,
      productTitle: this.productTitle,
      scope: this.scope,
      executionMode: this.executionMode,
      respectCooldown: this.respectCooldown,
      cards: this.cards,
    });
  }

  resetState() {
    this.sessionId = null;
    this.status = 'idle'; // 'idle' | 'ready' | 'running' | 'paused' | 'stopped' | 'completed'
    this.accountId = null;
    this.accountName = null;
    this.productId = null;
    this.productTitle = null;
    this.scope = 'both'; // 'marketplace' | 'groups' | 'both'
    this.executionMode = 'autofill'; // 'autofill' | 'autopost'
    this.respectCooldown = true;
    this.cards = [];
    this.coveredGroupNames = new Set();
    this.processedSinceBreak = 0;
    this.waitBanner = null; // { type: 'delay' | 'cooling_break', remainingSec, totalSec, label }

    this._stopRequested = false;
    this._skipWaitRequested = false;
    this._pauseResolvers = [];
    this._wakeResolvers = [];
    this._manualConfirmResolvers = new Map();
  }

  _wakeCoordinator() {
    const resolvers = this._wakeResolvers.splice(0);
    resolvers.forEach((r) => r());
  }

  onSettingsUpdated() {
    this._wakeCoordinator();
    this.emitUpdate();
  }

  async _raceWithWake(activeTasks) {
    if (activeTasks.size === 0) return;
    let wakeResolve;
    const wakePromise = new Promise((resolve) => {
      wakeResolve = resolve;
      this._wakeResolvers.push(resolve);
    });
    try {
      await Promise.race([...activeTasks, wakePromise]);
    } finally {
      const idx = this._wakeResolvers.indexOf(wakeResolve);
      if (idx !== -1) this._wakeResolvers.splice(idx, 1);
    }
  }

  getState() {
    const counts = {
      total: this.cards.length,
      queued: 0,
      processing: 0,
      done: 0,
      skipped: 0,
      failed: 0,
    };

    for (const c of this.cards) {
      if (c.column === 'queued') counts.queued += 1;
      else if (c.column === 'processing') counts.processing += 1;
      else if (c.outcome === 'done') counts.done += 1;
      else if (c.outcome === 'skipped') counts.skipped += 1;
      else if (c.outcome === 'failed') counts.failed += 1;
    }

    return {
      sessionId: this.sessionId,
      status: this.status,
      accountId: this.accountId,
      accountName: this.accountName,
      productId: this.productId,
      productTitle: this.productTitle,
      scope: this.scope,
      executionMode: this.executionMode,
      maxConcurrentTabs: getSettings().maxConcurrentTabs ?? 1,
      respectCooldown: this.respectCooldown,
      waitBanner: this.waitBanner,
      counts,
      cards: this.cards,
    };
  }

  emitUpdate() {
    this._persistToDisk();
    this.emit('update', this.getState());
  }

  /**
   * Build the initial stack of cards in Column 1 (`queued`) before execution begins.
   */
  prepareQueue({
    accountId,
    productId,
    scope = 'both',
    groupIds = [],
    executionMode,
    enableMarketplaceCrosspost = true,
    respectCooldown = true,
  }) {
    if (this.status === 'running') {
      throw new Error('Antrean sedang berjalan. Hentikan terlebih dahulu sebelum membuat antrean baru.');
    }

    const account = getAccountById(accountId);
    if (!account) throw new Error('Profil akun tidak ditemukan.');

    const product = getProductById(productId);
    if (!product) throw new Error('Produk tidak ditemukan di katalog.');

    const settings = getSettings();
    const store = getGroupStore();
    const groupMap = new Map(store.groups.map((g) => [g.id, g]));

    this.resetState();
    this.sessionId = crypto.randomUUID();
    this.accountId = account.id;
    this.accountName = account.fbName || account.name;
    this.productId = product.id;
    this.productTitle = product.title;
    this.scope = scope;
    this.executionMode = executionMode || settings.executionMode || 'autofill';
    this.respectCooldown = Boolean(respectCooldown);

    let order = 1;

    if (scope === 'marketplace' || scope === 'both') {
      const variant = renderProductVariant(product);
      this.cards.push({
        id: `card-${order}`,
        order: order++,
        type: 'marketplace',
        enableCrosspost: Boolean(enableMarketplaceCrosspost),
        groupId: null,
        targetName: 'Facebook Marketplace Utama',
        targetUrl: 'https://www.facebook.com/marketplace/create/item',
        privacy: 'public',
        joined: true,
        column: 'queued',
        outcome: null,
        stepLabel: enableMarketplaceCrosspost
          ? 'Siap membuat listing Marketplace + Cross-Post grup'
          : 'Siap membuat listing Marketplace Utama',
        percent: 0,
        countdownSec: null,
        awaitingManualPublish: false,
        variant,
        previewTitle: variant.title,
        previewText: variant.description,
        sharedCount: 0,
        postUrl: null,
        startedAt: null,
        finishedAt: null,
      });
    }

    if (scope === 'groups' || scope === 'both') {
      const selectedGroups = groupIds
        .map((id) => groupMap.get(id))
        .filter((g) => g && !g.isBlacklisted);

      for (const g of selectedGroups) {
        const variant = renderProductVariant(product);
        const cd = this.respectCooldown
          ? checkGroupCooldown(product.id, g.url, settings.cooldownHours)
          : null;

        this.cards.push({
          id: `card-${order}`,
          order: order++,
          type: 'group',
          enableCrosspost: false,
          groupId: g.id,
          targetName: g.name,
          targetUrl: g.url,
          privacy: g.privacy || 'unknown',
          joined: g.joined !== false,
          column: 'queued',
          outcome: null,
          stepLabel: cd
            ? `Catatan: Produk pernah diposting (${cd.remainingHours} jam sisa cooldown)`
            : 'Menunggu giliran di antrean',
          percent: 0,
          countdownSec: null,
          awaitingManualPublish: false,
          variant,
          previewTitle: variant.title,
          previewText: variant.groupCaption,
          sharedCount: 0,
          postUrl: null,
          startedAt: null,
          finishedAt: null,
        });
      }
    }

    if (this.cards.length === 0) {
      throw new Error('Tidak ada kartu target aktif yang dipilih (pastikan grup tidak diblacklist).');
    }

    this.status = 'ready';
    this.emitUpdate();
    return this.getState();
  }

  /**
   * Re-roll Spintax text for a specific queued card so the user can preview/customize before running.
   */
  rerollCardVariant(cardId) {
    const card = this.cards.find((c) => c.id === cardId);
    if (!card || card.column !== 'queued') return null;
    const product = getProductById(this.productId);
    if (!product) return null;

    const variant = renderProductVariant(product);
    card.variant = variant;
    card.previewTitle = variant.title;
    card.previewText = card.type === 'marketplace' ? variant.description : variant.groupCaption;
    this.emitUpdate();
    return card;
  }

  /**
   * Skip a specific card (either while queued or while awaiting manual publish).
   */
  skipCard(cardId, reason = 'Dilewati manual oleh pengguna.') {
    const card = this.cards.find((c) => c.id === cardId);
    if (!card) return false;
    if (card.column === 'queued') {
      card.column = 'finished';
      card.outcome = 'skipped';
      card.stepLabel = reason;
      card.percent = 100;
      card.countdownSec = null;
      card.finishedAt = new Date().toISOString();
      this.emitUpdate();
      return true;
    }
    return false;
  }

  /**
   * User clicks "Sudah Saya Terbitkan ✓" on an active Auto-Fill card.
   */
  confirmManualPublish(cardId) {
    const resolver = this._manualConfirmResolvers.get(cardId);
    if (resolver) {
      this._manualConfirmResolvers.delete(cardId);
      resolver();
      return true;
    }
    return false;
  }

  skipCurrentWait() {
    this._skipWaitRequested = true;
  }

  pause() {
    if (this.status === 'running') {
      this.status = 'paused';
      this.emitUpdate();
    }
  }

  resume() {
    if (this.status === 'paused') {
      this.status = 'running';
      const resolvers = this._pauseResolvers.splice(0);
      resolvers.forEach((r) => r());
      this.emitUpdate();
    }
  }

  stop() {
    if (this.status === 'running' || this.status === 'paused') {
      this._stopRequested = true;
      this._skipWaitRequested = true;
      this.status = 'stopped';
      const resolvers = this._pauseResolvers.splice(0);
      resolvers.forEach((r) => r());
      this._wakeCoordinator();
      // Also unblock any waiting manual confirm
      for (const resolve of this._manualConfirmResolvers.values()) {
        resolve();
      }
      this._manualConfirmResolvers.clear();
      this.waitBanner = null;
      this.emitUpdate();
    }
  }

  /**
   * Retry a single failed/skipped card from Column 3 without re-running the entire batch!
   */
  async retryCard(cardId) {
    const card = this.cards.find((c) => c.id === cardId);
    if (!card || card.column !== 'finished') {
      throw new Error('Kartu tidak ditemukan di kolom Selesai.');
    }

    const product = getProductById(this.productId);
    if (product) {
      const variant = renderProductVariant(product);
      card.variant = variant;
      card.previewTitle = variant.title;
      card.previewText = card.type === 'marketplace' ? variant.description : variant.groupCaption;
    }

    card.column = 'queued';
    card.outcome = null;
    card.percent = 0;
    card.countdownSec = null;
    card.awaitingManualPublish = false;
    card.stepLabel = 'Siap diulang kembali...';
    card.startedAt = null;
    card.finishedAt = null;
    this.emitUpdate();

    if (this.status !== 'running' && this.status !== 'paused') {
      void this.start();
    }
    return this.getState();
  }

  /**
   * Move all failed cards back into Column 1 (`queued`) with fresh Spintax and start/resume.
   */
  async retryAllFailed() {
    const failed = this.cards.filter((c) => c.column === 'finished' && c.outcome === 'failed');
    if (failed.length === 0) {
      throw new Error('Tidak ada kartu berstatus Gagal untuk diulangi.');
    }

    const product = getProductById(this.productId);
    for (const card of failed) {
      if (product) {
        const variant = renderProductVariant(product);
        card.variant = variant;
        card.previewTitle = variant.title;
        card.previewText = card.type === 'marketplace' ? variant.description : variant.groupCaption;
      }
      card.column = 'queued';
      card.outcome = null;
      card.percent = 0;
      card.countdownSec = null;
      card.awaitingManualPublish = false;
      card.stepLabel = 'Siap diulang kembali...';
      card.startedAt = null;
      card.finishedAt = null;
    }

    this.emitUpdate();
    if (this.status !== 'running' && this.status !== 'paused') {
      void this.start();
    }
    return this.getState();
  }

  /**
   * Start sequential processing of all `queued` cards.
   */
  async start() {
    if (this.status === 'running') return this.getState();
    if (this.cards.filter((c) => c.column === 'queued').length === 0) {
      throw new Error('Tidak ada kartu tersisa di kolom Antrean.');
    }

    this._stopRequested = false;
    this.status = 'running';
    this.processedSinceBreak = 0;
    this.emitUpdate();

    void this._runLoop();
    return this.getState();
  }

  async _waitIfPaused() {
    while (this.status === 'paused' && !this._stopRequested) {
      await new Promise((resolve) => this._pauseResolvers.push(resolve));
    }
  }

  async _countdownWait(totalSec, type, label, nextCard = null) {
    this._skipWaitRequested = false;
    for (let rem = totalSec; rem > 0; rem--) {
      if (this._stopRequested || this._skipWaitRequested) break;
      await this._waitIfPaused();
      if (this._stopRequested || this._skipWaitRequested) break;

      this.waitBanner = { type, remainingSec: rem, totalSec, label };
      if (nextCard && nextCard.column === 'queued') {
        nextCard.countdownSec = rem;
        nextCard.stepLabel =
          type === 'cooling_break'
            ? `Istirahat keamanan akun (${rem} dtk)...`
            : `Menunggu jeda aman (${rem} dtk)...`;
      }
      this.emitUpdate();
      await new Promise((r) => setTimeout(r, 1000));
    }

    this.waitBanner = null;
    if (nextCard && nextCard.column === 'queued') {
      nextCard.countdownSec = null;
    }
    this._skipWaitRequested = false;
    this.emitUpdate();
  }

  _isCoveredByCrosspost(groupName) {
    if (!groupName || this.coveredGroupNames.size === 0) return false;
    const lower = groupName.toLowerCase().trim();
    for (const covered of this.coveredGroupNames) {
      const cLower = covered.toLowerCase().trim();
      if (!cLower) continue;
      if (lower === cLower || lower.includes(cLower) || cLower.includes(lower)) {
        return true;
      }
    }
    return false;
  }

  _claimNextEligibleCard(product, settings) {
    while (true) {
      const nextCard = this.cards.find((c) => c.column === 'queued');
      if (!nextCard) return null;

      // 1. Auto-skip check: already covered via Marketplace Cross-Post?
      if (nextCard.type === 'group' && this._isCoveredByCrosspost(nextCard.targetName)) {
        this._finishCard(nextCard, {
          outcome: 'skipped',
          message: 'Di-skip otomatis: Sudah ter-posting via Cross-Post Marketplace.',
        });
        continue;
      }

      // 2. Auto-skip check: Cooldown guard
      if (nextCard.type === 'group' && this.respectCooldown && settings.cooldownHours > 0) {
        const cd = checkGroupCooldown(product.id, nextCard.targetUrl, settings.cooldownHours);
        if (cd?.inCooldown) {
          this._finishCard(nextCard, {
            outcome: 'skipped',
            message: `Di-skip (Cooldown aktif, sisa ${cd.remainingHours} jam).`,
          });
          continue;
        }
      }

      return nextCard;
    }
  }

  async _executeSingleCard(card, { product, photoPaths, groupById, context, settings }) {
    const onStep = ({ percent, label, awaitingManualPublish }) => {
      card.percent = percent ?? card.percent;
      if (label) card.stepLabel = label;
      card.awaitingManualPublish = Boolean(awaitingManualPublish);
      this.emitUpdate();
    };

    const waitForManualConfirm = () =>
      new Promise((resolve) => {
        this._manualConfirmResolvers.set(card.id, resolve);
      });

    let result;
    try {
      if (this.customExecutor) {
        result = await this.customExecutor(card, { onStep, waitForManualConfirm });
      } else if (card.type === 'marketplace') {
        const queuedGroupNames = this.cards
          .filter((c) => c.type === 'group' && c.column === 'queued')
          .map((c) => c.targetName);

        result = await postToMarketplace(context, {
          product,
          variant: card.variant,
          photoPaths,
          targetGroupNames: queuedGroupNames,
          enableCrosspost: card.enableCrosspost,
          executionMode: this.executionMode,
          settings,
          onStep,
          waitForManualConfirm,
        });
      } else {
        const groupObj = groupById.get(card.groupId) || {
          id: card.groupId,
          name: card.targetName,
          url: card.targetUrl,
          joined: card.joined,
        };

        result = await postToGroupTarget(context, {
          group: groupObj,
          product,
          variant: card.variant,
          photoPaths,
          executionMode: this.executionMode,
          settings,
          onStep,
          waitForManualConfirm,
        });
      }
    } catch (err) {
      result = { status: 'failed', error: err.message || 'Kesalahan saat memproses kartu.' };
    }

    this._manualConfirmResolvers.delete(card.id);
    card.awaitingManualPublish = false;

    if (this._stopRequested) {
      card.column = 'queued';
      card.stepLabel = 'Dihentikan pengguna sebelum selesai.';
      card.percent = 0;
      this.emitUpdate();
      return;
    }

    // Record cross-posted group names for Smart Dedup
    if (result?.sharedGroupNames?.length) {
      for (const gName of result.sharedGroupNames) {
        this.coveredGroupNames.add(gName);
      }
    }

    const outcome =
      result?.status === 'done'
        ? 'done'
        : result?.status === 'skipped'
          ? 'skipped'
          : 'failed';

    this._finishCard(card, {
      outcome,
      message: result?.message || result?.reason || result?.error || 'Selesai.',
      postUrl: result?.postUrl || null,
      sharedCount: result?.sharedCount || 0,
      modeUsed: result?.modeUsed || card.type,
    });
  }

  async _runLoop() {
    const activeTasks = new Set();
    try {
      const product = getProductById(this.productId);
      if (!product) throw new Error('Produk tidak ditemukan.');
      const photoPaths = getProductPhotoPaths(product);
      const store = getGroupStore();
      const groupById = new Map(store.groups.map((g) => [g.id, g]));

      let context = null;
      if (!this.customExecutor) {
        context = await getOrLaunchContext(this.accountId);
      }

      let executedActualCount = 0;
      let needPostDelay = false;

      while (!this._stopRequested) {
        await this._waitIfPaused();
        if (this._stopRequested) break;

        const settings = getSettings();
        const maxConc = Math.min(5, Math.max(1, Number(settings.maxConcurrentTabs) || 1));

        const nextCard = this._claimNextEligibleCard(product, settings);
        if (!nextCard) {
          if (activeTasks.size === 0) break;
          await this._raceWithWake(activeTasks);
          continue;
        }

        // Always execute Marketplace Utama solo first so Smart Dedup populates coveredGroupNames!
        if (nextCard.type === 'marketplace') {
          if (activeTasks.size > 0) {
            await this._raceWithWake(activeTasks);
            continue;
          }
          nextCard.column = 'processing';
          nextCard.startedAt = new Date().toISOString();
          nextCard.percent = 10;
          nextCard.stepLabel = 'Memulai pemrosesan Marketplace...';
          this.emitUpdate();

          await this._executeSingleCard(nextCard, {
            product,
            photoPaths,
            groupById,
            context,
            settings,
          });
          executedActualCount += 1;
          this.processedSinceBreak += 1;
          needPostDelay = true;
          continue;
        }

        // If parallel worker pool is full, wait for ANY active tab to finish (or live concurrency change)
        if (activeTasks.size >= maxConc) {
          await this._raceWithWake(activeTasks);
          continue;
        }

        // Cooling Break guard (drain active tabs first so account rests quietly)
        if (
          !this.customExecutor &&
          settings.coolingBreakEvery > 0 &&
          this.processedSinceBreak >= settings.coolingBreakEvery
        ) {
          if (activeTasks.size > 0) {
            await Promise.allSettled(activeTasks);
          }
          if (this._stopRequested) break;
          await this._countdownWait(
            settings.coolingBreakSec,
            'cooling_break',
            `Istirahat berkala keamanan akun setelah ${this.processedSinceBreak} postingan`,
            nextCard
          );
          this.processedSinceBreak = 0;
          needPostDelay = false;
          continue;
        }

        // Delay pacing before launching next card
        if (executedActualCount > 0 && !this.customExecutor) {
          if (maxConc === 1) {
            const delaySec = randomBetween(settings.delayGroupMinSec, settings.delayGroupMaxSec);
            await this._countdownWait(
              delaySec,
              'delay',
              `Jeda acak manusiawi sebelum lanjut ke "${nextCard.targetName}"`,
              nextCard
            );
          } else if (needPostDelay) {
            const pacedSec = Math.max(
              1,
              Math.round(randomBetween(settings.delayGroupMinSec, settings.delayGroupMaxSec) / maxConc)
            );
            await this._countdownWait(
              pacedSec,
              'delay',
              `Mode ${maxConc} Tab Paralel • Menyiapkan "${nextCard.targetName}"`,
              nextCard
            );
            needPostDelay = false;
          }
        }

        if (this._stopRequested || nextCard.column !== 'queued') continue;

        // Atomically claim card into Column 2 (`processing`) BEFORE awaiting anything
        nextCard.column = 'processing';
        nextCard.startedAt = new Date().toISOString();
        nextCard.percent = 10;
        nextCard.stepLabel =
          maxConc > 1
            ? `Membuka tab paralel (${activeTasks.size + 1}/${maxConc})...`
            : 'Memulai pemrosesan kartu...';
        this.emitUpdate();

        const taskPromise = this._executeSingleCard(nextCard, {
          product,
          photoPaths,
          groupById,
          context,
          settings,
        })
          .then(() => {
            executedActualCount += 1;
            this.processedSinceBreak += 1;
            needPostDelay = true;
          })
          .finally(() => {
            activeTasks.delete(taskPromise);
          });

        activeTasks.add(taskPromise);

        // Gentle stagger (1.1–1.9s) when ramping up parallel tabs 1 -> 2 -> ... -> 5 so Chrome stays smooth
        if (
          activeTasks.size < maxConc &&
          !this.customExecutor &&
          this.cards.some((c) => c.column === 'queued')
        ) {
          await sleep(randomBetween(1100, 1900));
        }
      }

      if (activeTasks.size > 0) {
        await Promise.allSettled(activeTasks);
      }

      if (!this._stopRequested) {
        this.status = 'completed';
      }
      this.waitBanner = null;
      this.emitUpdate();
    } catch (err) {
      if (activeTasks.size > 0) {
        await Promise.allSettled(activeTasks);
      }
      this.status = 'stopped';
      this.waitBanner = null;
      for (const stuck of this.cards.filter((c) => c.column === 'processing')) {
        this._finishCard(stuck, {
          outcome: 'failed',
          message: err.message || 'Kesalahan sistem saat eksekusi.',
        });
      }
      this.emitUpdate();
    }
  }

  _finishCard(card, { outcome, message, postUrl = null, sharedCount = 0, modeUsed = '' }) {
    card.column = 'finished';
    card.outcome = outcome;
    card.percent = 100;
    card.countdownSec = null;
    card.awaitingManualPublish = false;
    card.stepLabel = message;
    card.postUrl = postUrl;
    card.sharedCount = sharedCount;
    card.finishedAt = new Date().toISOString();

    appendHistory({
      accountId: this.accountId,
      accountName: this.accountName,
      productId: this.productId,
      productTitle: this.productTitle,
      targetType: card.type,
      groupId: card.groupId,
      targetName: card.targetName,
      targetUrl: card.targetUrl,
      modeUsed: modeUsed || card.type,
      executionMode: this.executionMode,
      status: outcome,
      message,
      postUrl,
      sharedCount,
    });

    this.emitUpdate();
  }
}
