import {
  RX,
  fillAutocompleteField,
  fillDescriptionField,
  fillReactField,
  findFieldByLabel,
  findVisibleButton,
  humanPause,
  selectCondition,
  selectMarketplaceCategory,
  sleep,
} from './selectors.js';

/**
 * Direct Facebook Marketplace Item Poster (`/marketplace/create/item`)
 * Supports:
 *  - Multi-photo upload
 *  - Title, Price, Category (typeahead), Condition (Baru / 3 Bekas tiers), Description, Location
 *  - Meetup preferences & Hide from friends
 *  - Dynamic Cross-post group selection ("Tawarkan di lebih banyak tempat")
 *  - Both `autofill` (stops at Terbitkan) and `autopost` (clicks Terbitkan & verifies)
 */
export async function postToMarketplace(
  context,
  {
    product,
    variant,
    photoPaths = [],
    targetGroupNames = [],
    enableCrosspost = true,
    executionMode = 'autofill',
    settings,
    onStep,
    waitForManualConfirm,
  }
) {
  const page = await context.newPage();

  try {
    onStep?.({ step: 1, total: 5, percent: 15, label: 'Membuka form Buat Tawaran Baru Marketplace...' });
    await page.goto('https://www.facebook.com/marketplace/create/item', {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await humanPause(settings, 1.3);

    if (/\/login|checkpoint/i.test(page.url())) {
      await page.close().catch(() => {});
      return {
        status: 'failed',
        error: 'Sesi Facebook belum login atau terkena checkpoint. Cek kembali di menu Akun.',
      };
    }

    const formRoot = page.locator('[role="main"], [role="form"]').first();
    await formRoot.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});

    // 1. Upload Photos
    if (photoPaths.length > 0) {
      onStep?.({
        step: 2,
        total: 5,
        percent: 32,
        label: `Mengunggah ${photoPaths.length} foto produk...`,
      });
      const fileInput = page.locator('input[type="file"][accept*="image" i], input[type="file"]').first();
      await fileInput.waitFor({ state: 'attached', timeout: 12000 });
      await fileInput.setInputFiles(photoPaths);
      await humanPause(settings, 1.8);
    }

    // 2. Fill Title, Price, Category, Condition, Location
    onStep?.({
      step: 3,
      total: 5,
      percent: 55,
      label: 'Mengisi Judul, Harga, Kategori, Kondisi & Lokasi...',
    });

    const titleField = await findFieldByLabel(page, RX.titleLabel, 'input');
    if (!titleField) {
      throw new Error('Kolom Judul Marketplace tidak ditemukan di halaman.');
    }
    await fillReactField(titleField, variant.title, settings);

    const priceField = await findFieldByLabel(page, RX.priceLabel, 'input');
    if (priceField) {
      await fillReactField(priceField, variant.priceDigits, settings);
    }

    // Always select Category on Marketplace (required by Facebook to unlock Berikutnya!)
    await selectMarketplaceCategory(page, variant.category, variant.title, settings);

    await selectCondition(page, page, variant.conditionKey, settings).catch(() => false);

    // Expand "Detail selengkapnya" if collapsed so Keterangan & Meetup appear
    const moreBtn = page.locator('[role="button"], span').filter({ hasText: RX.moreDetailsBtn }).first();
    if (await moreBtn.isVisible({ timeout: 2500 }).catch(() => false)) {
      await moreBtn.scrollIntoViewIfNeeded().catch(() => {});
      await moreBtn.click().catch(() => {});
      await humanPause(settings, 0.7);
    }

    await fillDescriptionField(page, variant.description, settings);

    if (variant.location) {
      const locInput = await findFieldByLabel(page, RX.locationLabel, 'input');
      if (locInput) {
        const currentLoc = ((await locInput.inputValue().catch(() => '')) || '').trim();
        if (!currentLoc || !currentLoc.toLowerCase().includes(variant.location.toLowerCase())) {
          await fillAutocompleteField(page, page, RX.locationLabel, variant.location, settings).catch(() => false);
        }
      }
    }

    // Meetup checkboxes & Hide from friends
    await toggleOptionalSwitchOrCheckbox(page, RX.meetupPublicLabel, product.meetupPublic);
    await toggleOptionalSwitchOrCheckbox(page, RX.meetupPickupLabel, product.meetupDoorPickup);
    await toggleOptionalSwitchOrCheckbox(page, RX.meetupDropoffLabel, product.meetupDoorDropoff);
    if (product.hideFromFriends || settings?.hideFromFriends) {
      await toggleOptionalSwitchOrCheckbox(page, RX.hideFromFriendsLabel, true);
    }

    // 3. Advance through "Berikutnya" steps (Location / Delivery / List in more places)
    onStep?.({
      step: 4,
      total: 5,
      percent: 78,
      label: enableCrosspost
        ? 'Menuju langkah Cross-Post & mencentang grup relevan...'
        : 'Menuju langkah konfirmasi akhir...',
    });

    for (let stepTry = 0; stepTry < 3; stepTry++) {
      const readyPub = await findVisibleButton(page, RX.publishMarketplaceBtn);
      if (readyPub && (await readyPub.getAttribute('aria-disabled').catch(() => null)) !== 'true') {
        break;
      }

      const nextBtn = await findVisibleButton(page, RX.nextBtn);
      if (!nextBtn) break;

      for (let w = 0; w < 12; w++) {
        const disabled = await nextBtn.getAttribute('aria-disabled').catch(() => null);
        if (disabled !== 'true') break;
        await sleep(500);
      }

      if ((await nextBtn.getAttribute('aria-disabled').catch(() => null)) === 'true') {
        throw new Error('Tombol Berikutnya Marketplace masih terkunci (cek Kategori/Lokasi).');
      }

      await nextBtn.scrollIntoViewIfNeeded().catch(() => {});
      await nextBtn.click();
      await humanPause(settings, 1.4);
    }

    // 4. Cross-post group selection ("Tawarkan di lebih banyak tempat")
    const sharedGroupNames = [];
    if (enableCrosspost) {
      const keywords = (product.crosspostKeywords || []).map((k) => k.toLowerCase()).filter(Boolean);
      const targetNameSet = new Set(targetGroupNames.map((n) => n.toLowerCase().trim()).filter(Boolean));

      const checkboxes = page.locator('[role="checkbox"]');
      const cbCount = await checkboxes.count().catch(() => 0);

      for (let i = 0; i < cbCount && sharedGroupNames.length < 20; i++) {
        const cb = checkboxes.nth(i);
        const rawText = ((await cb.innerText().catch(() => '')) || '').trim();
        if (!rawText) continue;
        // Skip switches like "Sembunyikan dari teman"
        if (RX.hideFromFriendsLabel.test(rawText) || RX.meetupPublicLabel.test(rawText)) continue;

        const cleanName = rawText.split(/\n/)[0].trim();
        const lower = cleanName.toLowerCase();
        const alreadyChecked = (await cb.getAttribute('aria-checked').catch(() => 'false')) === 'true';

        if (alreadyChecked) {
          sharedGroupNames.push(cleanName);
          continue;
        }

        const matchesTargetList =
          targetNameSet.size > 0 &&
          Array.from(targetNameSet).some((t) => lower.includes(t) || t.includes(lower));
        const matchesKeyword =
          keywords.length > 0 && keywords.some((kw) => lower.includes(kw));

        if (matchesTargetList || matchesKeyword) {
          await cb.scrollIntoViewIfNeeded().catch(() => {});
          await cb.click().catch(() => {});
          sharedGroupNames.push(cleanName);
          await sleep(320);
        }
      }
    }

    // 5. Final Publish or Auto-Fill Stop
    if (executionMode === 'autofill') {
      await page.bringToFront().catch(() => {});
      onStep?.({
        step: 5,
        total: 5,
        percent: 92,
        label: 'Form siap! Silakan cek di Chrome & klik "Terbitkan" (atau konfirmasi di kartu ini).',
        awaitingManualPublish: true,
      });

      if (waitForManualConfirm) {
        await Promise.race([
          waitForManualConfirm(),
          waitForMarketplaceRedirect(page),
        ]);
      }

      const finalUrl = page.url();
      await page.close().catch(() => {});
      return {
        status: 'done',
        modeUsed: 'marketplace_autofill',
        sharedGroupNames,
        sharedCount: sharedGroupNames.length,
        postUrl: finalUrl,
        message:
          sharedGroupNames.length > 0
            ? `Auto-Fill selesai (+${sharedGroupNames.length} grup cross-post dicentang).`
            : 'Auto-Fill Marketplace selesai & dikonfirmasi.',
      };
    }

    // Full Auto-Post mode
    onStep?.({
      step: 5,
      total: 5,
      percent: 90,
      label: 'Menekan tombol Terbitkan & memverifikasi...',
    });

    let publishBtn = null;
    const pubStart = Date.now();
    while (Date.now() - pubStart < 10000) {
      const cand = await findVisibleButton(page, RX.publishMarketplaceBtn);
      if (cand && (await cand.getAttribute('aria-disabled').catch(() => null)) !== 'true') {
        publishBtn = cand;
        break;
      }
      await sleep(450);
    }
    if (!publishBtn) {
      throw new Error('Tombol Terbitkan Marketplace tidak muncul atau masih terkunci.');
    }
    await humanPause(settings, 0.8);
    await publishBtn.scrollIntoViewIfNeeded().catch(() => {});
    await publishBtn.click();

    await waitForMarketplaceRedirect(page, 22000);
    const finalUrl = page.url();
    await sleep(1500);
    await page.close().catch(() => {});

    return {
      status: 'done',
      modeUsed: 'marketplace',
      sharedGroupNames,
      sharedCount: sharedGroupNames.length,
      postUrl: finalUrl,
      message:
        sharedGroupNames.length > 0
          ? `Terbit di Marketplace + cross-post ke ${sharedGroupNames.length} grup.`
          : 'Berhasil diterbitkan di Facebook Marketplace.',
    };
  } catch (err) {
    await page.close().catch(() => {});
    return {
      status: 'failed',
      error: err.message || 'Gagal memproses form Marketplace.',
    };
  }
}

async function toggleOptionalSwitchOrCheckbox(page, labelRegex, desiredState) {
  if (!desiredState) return;
  try {
    const el = page
      .locator('[role="switch"], [role="checkbox"], label')
      .filter({ hasText: labelRegex })
      .first();
    if (await el.isVisible({ timeout: 1200 }).catch(() => false)) {
      const checked = await el.getAttribute('aria-checked').catch(() => null);
      if (checked !== 'true') {
        await el.scrollIntoViewIfNeeded().catch(() => {});
        await el.click();
        await sleep(250);
      }
    }
  } catch {
    // Optional field may not appear on all categories
  }
}

async function waitForMarketplaceRedirect(page, timeoutMs = 600000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (page.isClosed()) return true;
    const url = page.url();
    if (!/\/marketplace\/create/i.test(url)) return true;
    await sleep(1000);
  }
  return false;
}
