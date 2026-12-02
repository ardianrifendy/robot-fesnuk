import {
  RX,
  fillAutocompleteField,
  fillDescriptionField,
  fillReactField,
  findFieldByLabel,
  findVisibleButton,
  humanPause,
  selectCondition,
  sleep,
} from './selectors.js';

/**
 * Smart Facebook Group Poster
 * Handles 3 real-world group layouts automatically:
 *  1. Regular Discussion Post ("Tulis sesuatu..." / "Buat postingan publik" — works on open Public groups too!)
 *  2. Buy & Sell Strict Group ("Jual Sesuatu" -> "Barang dijual")
 *  3. Locked / Unjoined Member-Only Group -> cleanly reports `skipped` ("Perlu bergabung ke grup dulu")
 */
export async function postToGroupTarget(
  context,
  {
    group,
    product,
    variant,
    photoPaths = [],
    executionMode = 'autofill',
    settings,
    onStep,
    waitForManualConfirm,
  }
) {
  const page = await context.newPage();

  try {
    onStep?.({
      step: 1,
      total: 4,
      percent: 20,
      label: `Membuka halaman grup "${group.name}"...`,
    });

    await page.goto(group.url, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await humanPause(settings, 1.3);

    if (/\/login|checkpoint/i.test(page.url())) {
      await page.close().catch(() => {});
      return {
        status: 'failed',
        error: 'Sesi Facebook terputus atau terkena checkpoint.',
      };
    }

    // 1. Look for regular post button ("Tulis sesuatu" / "Buat postingan publik")
    let writeBtn = await findVisibleButton(page, RX.writePostBtn);
    if (!writeBtn) {
      await sleep(1500);
      writeBtn = await findVisibleButton(page, RX.writePostBtn);
    }

    // 2. If not immediately visible, try switching to the "Diskusi" tab
    if (!writeBtn) {
      const discTab = page.locator('a[role="tab"], div[role="tab"]').filter({ hasText: RX.discussionTab }).first();
      if (await discTab.isVisible({ timeout: 1800 }).catch(() => false)) {
        await discTab.click().catch(() => {});
        await humanPause(settings, 1.1);
        writeBtn = await findVisibleButton(page, RX.writePostBtn);
      }
    }

    if (writeBtn) {
      return await executeRegularGroupPost(page, {
        writeBtn,
        group,
        variant,
        photoPaths,
        executionMode,
        settings,
        onStep,
        waitForManualConfirm,
      });
    }

    // 3. Check if this is a Buy & Sell group ("Jual Sesuatu" / "Buat tawaran")
    let sellBtn = await findVisibleButton(page, RX.sellSomethingBtn);
    if (!sellBtn) {
      await sleep(1200);
      sellBtn = await findVisibleButton(page, RX.sellSomethingBtn);
    }

    if (sellBtn) {
      return await executeBuySellGroupPost(page, {
        sellBtn,
        group,
        product,
        variant,
        photoPaths,
        executionMode,
        settings,
        onStep,
        waitForManualConfirm,
      });
    }

    // 4. Neither composer is available — check if group requires membership first
    const joinBtnVisible = await page
      .getByRole('button', { name: RX.joinGroupOnlyBtn })
      .first()
      .isVisible({ timeout: 1500 })
      .catch(() => false);

    await page.close().catch(() => {});

    if (joinBtnVisible || group.joined === false) {
      return {
        status: 'skipped',
        reason: 'Grup mengunci posting untuk anggota saja (belum bergabung).',
      };
    }

    return {
      status: 'failed',
      error: 'Tombol posting tidak ditemukan (mungkin diskusi ditutup admin).',
    };
  } catch (err) {
    await page.close().catch(() => {});
    return {
      status: 'failed',
      error: err.message || 'Gagal memproses grup.',
    };
  }
}

async function executeRegularGroupPost(
  page,
  { writeBtn, group, variant, photoPaths, executionMode, settings, onStep, waitForManualConfirm }
) {
  onStep?.({
    step: 2,
    total: 4,
    percent: 50,
    label: 'Menulis caption unik (Spintax) di kotak Diskusi...',
  });

  await writeBtn.click();
  await humanPause(settings, 1.0);

  const dialog = page.getByRole('dialog').first();
  await dialog.waitFor({ state: 'visible', timeout: 10000 });

  const textBox = dialog
    .locator('div[role="textbox"][contenteditable="true"], div[data-lexical-editor="true"]')
    .first();
  await textBox.waitFor({ state: 'visible', timeout: 10000 });
  await textBox.click().catch(() => textBox.focus());
  await sleep(300);
  await textBox.fill(variant.groupCaption);
  await humanPause(settings, 0.9);

  if (photoPaths.length > 0) {
    onStep?.({
      step: 3,
      total: 4,
      percent: 75,
      label: `Mengunggah ${photoPaths.length} foto ke postingan grup...`,
    });

    // Some FB dialogs keep hidden file input attached directly inside dialog; otherwise click Photo/Video icon first
    let fileInput = dialog.locator('input[type="file"]').first();
    if ((await fileInput.count().catch(() => 0)) === 0) {
      const photoBtn = dialog
        .getByRole('button', { name: /Foto\/video|Photo\/video|Tambahkan ke postingan/i })
        .first();
      if (await photoBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        await photoBtn.click().catch(() => {});
        await sleep(800);
      }
      fileInput = dialog.locator('input[type="file"]').first();
    }

    if ((await fileInput.count().catch(() => 0)) > 0) {
      await fileInput.setInputFiles(photoPaths);
      await humanPause(settings, 2.0);
    }
  }

  if (executionMode === 'autofill') {
    await page.bringToFront().catch(() => {});
    onStep?.({
      step: 4,
      total: 4,
      percent: 92,
      label: 'Postingan siap! Klik "Posting" di Chrome atau konfirmasi di kartu ini.',
      awaitingManualPublish: true,
    });

    if (waitForManualConfirm) {
      await Promise.race([waitForManualConfirm(), waitForDialogClose(page)]);
    }
    await page.close().catch(() => {});
    return {
      status: 'done',
      modeUsed: 'group_discussion_autofill',
      postUrl: group.url,
      message: 'Auto-Fill diskusi grup selesai & dikonfirmasi.',
    };
  }

  onStep?.({
    step: 4,
    total: 4,
    percent: 90,
    label: 'Menekan tombol Posting & menunggu konfirmasi...',
  });

  const postBtn = dialog.getByRole('button', { name: RX.postGroupBtn }).first();
  await postBtn.waitFor({ state: 'visible', timeout: 8000 });
  await humanPause(settings, 0.7);
  await postBtn.click();

  const closed = await waitForDialogClose(page, 18000);
  await sleep(1500);
  await page.close().catch(() => {});

  return {
    status: 'done',
    modeUsed: 'group_discussion',
    postUrl: group.url,
    message: closed
      ? 'Postingan diskusi grup berhasil dikirim.'
      : 'Tombol Posting diklik (kemungkinan menunggu persetujuan admin grup).',
  };
}

async function getActiveFormContainer(page) {
  const dialogs = page.getByRole('dialog');
  const dCount = await dialogs.count().catch(() => 0);
  for (let i = dCount - 1; i >= 0; i--) {
    if (await dialogs.nth(i).isVisible().catch(() => false)) {
      return dialogs.nth(i);
    }
  }
  return page.locator('[role="form"], [role="main"]').first();
}

/**
 * Find a visible button matching `nameRegex` whose visible `innerText` is ALSO non-empty
 * (avoids Facebook's off-slide carousel ghost buttons that keep `aria-label="Berikutnya"` with empty `innerText`).
 */
async function findVisibleNonEmptyButton(root, nameRegex) {
  const candidates = root.getByRole('button', { name: nameRegex });
  const count = await candidates.count().catch(() => 0);
  for (let i = 0; i < count; i++) {
    const btn = candidates.nth(i);
    if (!(await btn.isVisible().catch(() => false))) continue;
    const txt = ((await btn.innerText().catch(() => '')) || '').trim();
    if (txt.length > 0 && nameRegex.test(txt)) {
      return btn;
    }
  }
  return null;
}

/**
 * Wait until Facebook's skeleton `<div role="dialog" aria-label="Memuat...">` finishes loading
 * and real content appears inside the active dialog.
 */
async function waitDialogFinishedLoading(page, timeoutMs = 18000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const state = await page
      .evaluate(() => {
        const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(
          (d) => d.getBoundingClientRect().width > 50 && d.getBoundingClientRect().height > 50
        );
        if (dialogs.length === 0) return { ready: false, ariaLabel: null };
        const top = dialogs[dialogs.length - 1];
        const aria = (top.getAttribute('aria-label') || '').trim();
        const isLoading = /^(Memuat|Loading)/i.test(aria);
        const textLen = (top.innerText || '').trim().length;
        const inputCount = top.querySelectorAll('input, textarea, [role="combobox"]').length;
        return {
          ready: !isLoading && (textLen > 15 || inputCount > 0),
          ariaLabel: aria,
        };
      })
      .catch(() => ({ ready: false }));

    if (state.ready) return state;
    await sleep(400);
  }
  return { ready: false };
}

/**
 * Reliably select "Barang dijual" ("Item for sale") on the "Buat tawaran baru -> Pilih jenis tawaran" modal.
 * Verified against live Facebook Comet DOM (`aria-label="Memuat..."` -> `aria-label="Buat tawaran baru"` -> `aria-label="Barang dijual"`).
 */
async function selectItemForSaleType(page, settings) {
  const loaded = await waitDialogFinishedLoading(page, 18000);
  if (!loaded.ready) return;

  const isTypePickerOpen = async () => {
    return page
      .evaluate(() => {
        const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(
          (d) => d.getBoundingClientRect().width > 50
        );
        const top = dialogs[dialogs.length - 1];
        if (!top) return false;
        const aria = (top.getAttribute('aria-label') || '').trim();
        const text = (top.innerText || '').replace(/\s+/g, ' ');
        if (
          /Buat tawaran baru|Create new listing/i.test(aria) &&
          /Pilih jenis tawaran|Choose listing type|Barang dijual|Item for sale/i.test(text)
        ) {
          return true;
        }
        const visibleTextInputs = Array.from(top.querySelectorAll('input[type="text"], textarea')).filter(
          (i) => i.getBoundingClientRect().width > 30
        );
        return visibleTextInputs.length === 0 && /Barang dijual|Item for sale/i.test(text);
      })
      .catch(() => false);
  };

  if (!(await isTypePickerOpen())) {
    return;
  }

  const waitTransitionToItemForm = async (maxWaitMs = 10000) => {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      const inForm = await page
        .evaluate(() => {
          const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(
            (d) => d.getBoundingClientRect().width > 50
          );
          const top = dialogs[dialogs.length - 1];
          if (!top) return false;
          const aria = (top.getAttribute('aria-label') || '').trim();
          if (/^(Memuat|Loading)/i.test(aria)) return false;
          const visibleInputs = Array.from(
            top.querySelectorAll('input[type="text"], textarea, [role="combobox"]')
          ).filter((el) => el.getBoundingClientRect().width > 40);
          return visibleInputs.length >= 2;
        })
        .catch(() => false);
      if (inForm) return true;
      await sleep(350);
    }
    return false;
  };

  const activeDlg = await getActiveFormContainer(page);

  const roleCards = activeDlg
    .locator('[role="button"], a[role="link"], a')
    .filter({ hasText: RX.itemForSaleCard });
  const rCount = await roleCards.count().catch(() => 0);
  for (let i = 0; i < rCount; i++) {
    const card = roleCards.nth(i);
    if (!(await card.isVisible().catch(() => false))) continue;
    const txt = ((await card.innerText().catch(() => '')) || '').trim();
    if (/Barang Anda|Your items/i.test(txt)) continue;
    await card.scrollIntoViewIfNeeded().catch(() => {});
    await card.click({ timeout: 5000 }).catch(() => {});
    if (await waitTransitionToItemForm(8000)) {
      await humanPause(settings, 0.6);
      return;
    }
  }

  const exactLbl = activeDlg.getByText(/^(Barang dijual|Item for sale)$/i).first();
  if (await exactLbl.isVisible().catch(() => false)) {
    const box = await exactLbl.boundingBox().catch(() => null);
    if (box) {
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await waitTransitionToItemForm(8000);
      await humanPause(settings, 0.6);
    }
  }
}

async function executeBuySellGroupPost(
  page,
  { sellBtn, group, variant, photoPaths, executionMode, settings, onStep, waitForManualConfirm }
) {
  onStep?.({
    step: 2,
    total: 4,
    percent: 40,
    label: 'Membuka Jual Sesuatu & memilih jenis tawaran "Barang dijual"...',
  });

  await sellBtn.click();
  await sleep(600);

  await selectItemForSaleType(page, settings);
  await waitDialogFinishedLoading(page, 12000);

  let formDialog = await getActiveFormContainer(page);

  // Wait for visible text input (e.g., Judul) rather than `.first()` which hits hidden 0x0 file `<label>`!
  await formDialog
    .locator('input[type="text"], [role="combobox"]')
    .first()
    .waitFor({ state: 'visible', timeout: 12000 })
    .catch(() => {});

  // Upload ONLY to image file input (live DOM has index 0 = `accept="image/*"`, index 1 = `accept="video/*"`)
  if (photoPaths.length > 0) {
    let fileInput = formDialog.locator('input[type="file"][accept*="image" i]').first();
    if ((await fileInput.count().catch(() => 0)) === 0) {
      fileInput = formDialog.locator('input[type="file"]').first();
    }
    if ((await fileInput.count().catch(() => 0)) > 0) {
      await fileInput.setInputFiles(photoPaths);
      await humanPause(settings, 1.5);
    }
  }

  onStep?.({
    step: 3,
    total: 4,
    percent: 70,
    label: 'Mengisi Judul, Harga, Kategori, Kondisi & Keterangan...',
  });

  formDialog = await getActiveFormContainer(page);

  // 1. Title ("Judul" or "Apa yang Anda jual?")
  let titleInput = await findFieldByLabel(formDialog, RX.titleLabel, 'input');
  if (!titleInput) {
    // Fallback: first visible text input inside formDialog that isn't Search/Price/Location/Category
    const textInputs = formDialog.locator('input[type="text"], input:not([type])');
    const tCount = await textInputs.count().catch(() => 0);
    for (let i = 0; i < tCount; i++) {
      const inp = textInputs.nth(i);
      if (!(await inp.isVisible().catch(() => false))) continue;
      const meta = `${(await inp.getAttribute('aria-label').catch(() => '')) || ''} ${(await inp.getAttribute('placeholder').catch(() => '')) || ''}`;
      if (!/Cari|Search|Harga|Price|Lokasi|Location|Kategori|Category/i.test(meta)) {
        titleInput = inp;
        break;
      }
    }
  }
  if (titleInput) await fillReactField(titleInput, variant.title, settings);

  // 2. Price ("Harga")
  const priceInput = await findFieldByLabel(formDialog, RX.priceLabel, 'input');
  if (priceInput) await fillReactField(priceInput, variant.priceDigits, settings);

  // 3. Category ("Kategori") if required/present in this group's Buy-Sell form
  const hasCategoryField = await formDialog
    .getByText(RX.categoryLabel)
    .first()
    .isVisible({ timeout: 1000 })
    .catch(() => false);
  if (hasCategoryField) {
    await fillAutocompleteField(
      page,
      formDialog,
      RX.categoryLabel,
      variant.category || 'Elektronik',
      settings
    ).catch(() => false);
  }

  // 4. Condition ("Kondisi")
  await selectCondition(page, formDialog, variant.conditionKey, settings).catch(() => false);

  // 5. Expand "Detail selengkapnya" if collapsed, then fill Description ("Keterangan")
  const expanders = formDialog.locator('[role="button"], span, div').filter({ hasText: RX.moreDetailsBtn });
  const expCount = await expanders.count().catch(() => 0);
  for (let i = 0; i < expCount; i++) {
    if (await expanders.nth(i).isVisible().catch(() => false)) {
      await expanders.nth(i).click().catch(() => {});
      await humanPause(settings, 0.6);
      break;
    }
  }

  await fillDescriptionField(formDialog, variant.description, settings);

  // 6. Location ("Lokasi") — fill if empty so required Location never blocks "Berikutnya"
  const locInput = await findFieldByLabel(formDialog, RX.locationLabel, 'input');
  if (locInput && (await locInput.isVisible().catch(() => false))) {
    const currentLoc = ((await locInput.inputValue().catch(() => '')) || '').trim();
    if (!currentLoc && variant.location) {
      await fillAutocompleteField(page, formDialog, RX.locationLabel, variant.location, settings).catch(() => false);
    }
  }

  // 7. Advance multi-step "Berikutnya" wizard.
  // Verified in live DOM (`step3AfterNext`): Step 2's hidden slide keeps an empty-text `aria-label="Berikutnya"`
  // in DOM while Step 3 ("Bagikan ke lebih banyak tempat") renders visible `aria-label="Posting"` (`text="Posting"`).
  // Therefore, always prefer an active visible Publish/Posting button with non-empty visible text, and only click
  // `Berikutnya` when its visible innerText is non-empty!
  for (let stepTry = 0; stepTry < 3; stepTry++) {
    formDialog = await getActiveFormContainer(page);

    const readyPublish = await findVisibleNonEmptyButton(formDialog, RX.publishMarketplaceBtn);
    if (readyPublish) {
      const pubDisabled = await readyPublish.getAttribute('aria-disabled').catch(() => null);
      if (pubDisabled !== 'true') break;
    }

    const nextBtn = await findVisibleNonEmptyButton(formDialog, RX.nextBtn);
    if (!nextBtn) break;

    // Wait up to 6s if uploaded photos are still unlocking the Berikutnya button
    for (let w = 0; w < 12; w++) {
      const dis = await nextBtn.getAttribute('aria-disabled').catch(() => null);
      if (dis !== 'true') break;
      await sleep(500);
    }

    const stillDisabled = (await nextBtn.getAttribute('aria-disabled').catch(() => null)) === 'true';
    if (stillDisabled) {
      throw new Error('Form Jual-Beli belum lengkap / terkunci.');
    }

    await nextBtn.scrollIntoViewIfNeeded().catch(() => {});
    await nextBtn.click();
    await humanPause(settings, 1.3);
    await waitDialogFinishedLoading(page, 10000);
  }

  if (executionMode === 'autofill') {
    await page.bringToFront().catch(() => {});
    onStep?.({
      step: 4,
      total: 4,
      percent: 92,
      label: 'Form Jual-Beli siap! Klik "Posting / Terbitkan" di Chrome atau konfirmasi di kartu ini.',
      awaitingManualPublish: true,
    });

    if (waitForManualConfirm) {
      await Promise.race([waitForManualConfirm(), waitForDialogClose(page)]);
    }
    await page.close().catch(() => {});
    return {
      status: 'done',
      modeUsed: 'group_buysell_autofill',
      postUrl: group.url,
      message: 'Auto-Fill form Jual-Beli grup selesai & dikonfirmasi.',
    };
  }

  onStep?.({
    step: 4,
    total: 4,
    percent: 90,
    label: 'Menekan tombol Posting pada form Jual-Beli...',
  });

  // Wait up to 10s for a visible & enabled Publish/Posting button inside the active dialog/form
  let publishBtn = null;
  const pubStart = Date.now();
  while (Date.now() - pubStart < 10000) {
    formDialog = await getActiveFormContainer(page);
    const candidate =
      (await findVisibleNonEmptyButton(formDialog, RX.publishMarketplaceBtn)) ||
      (await findVisibleButton(formDialog, RX.publishMarketplaceBtn));
    if (candidate) {
      const dis = await candidate.getAttribute('aria-disabled').catch(() => null);
      if (dis !== 'true') {
        publishBtn = candidate;
        break;
      }
    }
    await sleep(450);
  }

  if (!publishBtn) {
    throw new Error('Form Jual-Beli belum lengkap / terkunci.');
  }

  await humanPause(settings, 0.7);
  await publishBtn.scrollIntoViewIfNeeded().catch(() => {});
  await publishBtn.click();

  const closed = await waitForDialogClose(page, 20000);
  await sleep(1500);
  await page.close().catch(() => {});

  return {
    status: 'done',
    modeUsed: 'group_buysell',
    postUrl: group.url,
    message: closed
      ? 'Listing Jual-Beli grup berhasil diterbitkan.'
      : 'Tombol Posting diklik (menunggu verifikasi/persetujuan grup).',
  };
}

async function waitForDialogClose(page, timeoutMs = 600000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (page.isClosed()) return true;
    const count = await page.getByRole('dialog').count().catch(() => 0);
    if (count === 0) return true;
    await sleep(1000);
  }
  return false;
}
