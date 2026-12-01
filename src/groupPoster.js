import {
  RX,
  fillReactField,
  findFieldByLabel,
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
    let writeBtn = page.getByRole('button', { name: RX.writePostBtn }).first();
    let canWriteRegular = await writeBtn.isVisible({ timeout: 3000 }).catch(() => false);

    // 2. If not immediately visible, try switching to the "Diskusi" tab
    if (!canWriteRegular) {
      const discTab = page.locator('a[role="tab"], div[role="tab"]').filter({ hasText: RX.discussionTab }).first();
      if (await discTab.isVisible({ timeout: 2200 }).catch(() => false)) {
        await discTab.click().catch(() => {});
        await humanPause(settings, 1.1);
        writeBtn = page.getByRole('button', { name: RX.writePostBtn }).first();
        canWriteRegular = await writeBtn.isVisible({ timeout: 2800 }).catch(() => false);
      }
    }

    if (canWriteRegular) {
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

    // 3. Check if this is a Buy & Sell group ("Jual Sesuatu")
    const sellBtn = page.getByRole('button', { name: RX.sellSomethingBtn }).first();
    const canSell = await sellBtn.isVisible({ timeout: 3000 }).catch(() => false);

    if (canSell) {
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

async function executeBuySellGroupPost(
  page,
  { sellBtn, group, variant, photoPaths, executionMode, settings, onStep, waitForManualConfirm }
) {
  onStep?.({
    step: 2,
    total: 4,
    percent: 45,
    label: 'Membuka form Jual Sesuatu (Barang dijual)...',
  });

  await sellBtn.click();
  await humanPause(settings, 1.2);

  const itemCard = page.locator('span, div').filter({ hasText: RX.itemForSaleCard }).first();
  if (await itemCard.isVisible({ timeout: 5000 }).catch(() => false)) {
    await itemCard.click();
    await humanPause(settings, 1.4);
  }

  const formDialog = page.getByRole('dialog').last();
  await formDialog.waitFor({ state: 'visible', timeout: 10000 });

  if (photoPaths.length > 0) {
    const fileInput = formDialog.locator('input[type="file"]').first();
    if ((await fileInput.count().catch(() => 0)) > 0) {
      await fileInput.setInputFiles(photoPaths);
      await humanPause(settings, 1.8);
    }
  }

  onStep?.({
    step: 3,
    total: 4,
    percent: 72,
    label: 'Mengisi Judul, Harga, Kondisi & Keterangan Jual-Beli...',
  });

  const titleInput = await findFieldByLabel(formDialog, RX.titleLabel, 'input');
  if (titleInput) await fillReactField(titleInput, variant.title, settings);

  const priceInput = await findFieldByLabel(formDialog, RX.priceLabel, 'input');
  if (priceInput) await fillReactField(priceInput, variant.priceDigits, settings);

  await selectCondition(page, formDialog, variant.conditionKey, settings).catch(() => false);

  const expander = formDialog.locator('span, div').filter({ hasText: RX.moreDetailsBtn }).first();
  if (await expander.isVisible({ timeout: 2000 }).catch(() => false)) {
    await expander.click().catch(() => {});
    await humanPause(settings, 0.7);
  }

  const descInput = await findFieldByLabel(formDialog, RX.descriptionLabel, 'textarea, input');
  if (descInput) await fillReactField(descInput, variant.description, settings);

  // Click Berikutnya if multi-step dialog appears
  const nextBtn = formDialog.getByRole('button', { name: RX.nextBtn }).first();
  if (await nextBtn.isVisible({ timeout: 2500 }).catch(() => false)) {
    await nextBtn.click();
    await humanPause(settings, 1.5);
  }

  if (executionMode === 'autofill') {
    await page.bringToFront().catch(() => {});
    onStep?.({
      step: 4,
      total: 4,
      percent: 92,
      label: 'Form Jual-Beli siap! Klik "Posting" di Chrome atau konfirmasi di kartu ini.',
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

  const publishBtn = page.getByRole('button', { name: RX.publishMarketplaceBtn }).first();
  await publishBtn.waitFor({ state: 'visible', timeout: 8000 });
  await humanPause(settings, 0.7);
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
