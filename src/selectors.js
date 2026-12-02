/**
 * Centralized selectors, bilingual regexes (Bahasa Indonesia & English),
 * and human-like Playwright interaction helpers.
 */

export const CONDITION_PATTERNS = {
  new: /^Baru$|^New$/i,
  used_like_new: /Seperti Baru|Like New/i,
  used_good: /Bekas\s*[-–—]?\s*Baik|Used\s*[-–—]?\s*Good/i,
  used_fair: /Bekas\s*[-–—]?\s*Layak|Cukup Baik|Used\s*[-–—]?\s*Fair/i,
};

export const RX = {
  writePostBtn: /Tulis sesuatu|Write something|Buat postingan publik|Create a public post|Apa yang Anda pikirkan/i,
  discussionTab: /^Diskusi$|^Bahas$|^Discussion$|^Discuss$/i,
  sellSomethingBtn: /Jual Sesuatu|Sell Something|Buat tawaran|Create listing/i,
  listingTypeHeading: /Pilih jenis tawaran|Choose listing type/i,
  itemForSaleCard: /Barang dijual|Item for sale|Satu barang|Single item/i,
  titleLabel: /^(Judul|Title)$|Apa yang Anda jual|What are you selling|Nama barang/i,
  priceLabel: /^(Harga|Price)$|Masukkan harga/i,
  categoryLabel: /^(Kategori|Category)$/i,
  conditionLabel: /^(Kondisi|Condition)$/i,
  descriptionLabel: /^(Keterangan|Deskripsi|Description)$|Tambahkan keterangan|Tulis keterangan/i,
  locationLabel: /^(Lokasi|Location)$/i,
  moreDetailsBtn: /Detail selengkapnya|More details|Tambahkan detail|Opsi tambahan/i,
  hideFromFriendsLabel: /Sembunyikan dari teman|Hide from friends/i,
  meetupPublicLabel: /Pertemuan di tempat umum|Public meetup/i,
  meetupPickupLabel: /Pengambilan di rumah|Door pickup/i,
  meetupDropoffLabel: /Pengantaran ke rumah|Door dropoff/i,
  nextBtn: /^Berikutnya$|^Next$/i,
  publishMarketplaceBtn: /^Terbitkan$|^Publikasikan$|^Publish$|^Posting$|^Post$|^Kirim$/i,
  postGroupBtn: /^Posting$|^Post$|^Kirim$|^Terbitkan$/i,
  joinGroupOnlyBtn: /^Gabung ke grup$|^Join group$|^Minta bergabung$/i,
};

/**
 * Random integer between min and max inclusive.
 */
export function randomBetween(min, max) {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  return Math.floor(lo + Math.random() * (hi - lo + 1));
}

/**
 * Sleep for `ms` milliseconds, aborting early if an optional signal triggers.
 */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Sleep for a random human-like action pause configured in settings.
 */
export async function humanPause(settings, multiplier = 1) {
  const min = (settings?.delayActionMinMs ?? 1400) * multiplier;
  const max = (settings?.delayActionMaxMs ?? 3200) * multiplier;
  await sleep(randomBetween(min, max));
}

/**
 * Find the first genuinely visible button matching `nameRegex` inside `root`
 * (prevents `.first()` from matching hidden background buttons).
 */
export async function findVisibleButton(root, nameRegex) {
  const candidates = root.getByRole('button', { name: nameRegex });
  const count = await candidates.count().catch(() => 0);
  for (let i = 0; i < count; i++) {
    const btn = candidates.nth(i);
    if (await btn.isVisible().catch(() => false)) {
      return btn;
    }
  }
  return null;
}

/**
 * Find an input or textarea associated with a label matching `labelRegex` inside `root`.
 */
export async function findFieldByLabel(root, labelRegex, fieldSelector = 'input, textarea') {
  // Strategy 1: <label> wrapping the input (standard Facebook Marketplace pattern)
  const labels = root.locator('label').filter({ hasText: labelRegex });
  const lblCount = await labels.count().catch(() => 0);
  for (let i = 0; i < lblCount; i++) {
    const wrapped = labels.nth(i).locator(fieldSelector).first();
    if ((await wrapped.count().catch(() => 0)) > 0 && (await wrapped.isVisible().catch(() => false))) {
      return wrapped;
    }
  }

  // Strategy 2: aria-label or placeholder attribute directly on visible input/textarea
  const allFields = root.locator(fieldSelector);
  const count = await allFields.count().catch(() => 0);
  for (let i = 0; i < count; i++) {
    const candidate = allFields.nth(i);
    if (!(await candidate.isVisible().catch(() => false))) continue;
    const aria = (await candidate.getAttribute('aria-label').catch(() => '')) || '';
    const placeholder = (await candidate.getAttribute('placeholder').catch(() => '')) || '';
    if (labelRegex.test(aria.trim()) || labelRegex.test(placeholder.trim())) {
      return candidate;
    }
  }

  // Strategy 3: Visible span matching labelRegex inside a field wrapper div (Group Buy-Sell modal pattern)
  const spans = root.locator('span').filter({ hasText: labelRegex });
  const spanCount = await spans.count().catch(() => 0);
  for (let i = 0; i < spanCount; i++) {
    const sp = spans.nth(i);
    if (!(await sp.isVisible().catch(() => false))) continue;
    const spText = ((await sp.innerText().catch(() => '')) || '').trim();
    if (!labelRegex.test(spText)) continue;

    for (let depth = 1; depth <= 4; depth++) {
      const box = sp.locator(`xpath=ancestor::div[${depth}]`);
      const innerFields = box.locator(fieldSelector);
      const fCount = await innerFields.count().catch(() => 0);
      if (fCount === 1 && (await innerFields.first().isVisible().catch(() => false))) {
        return innerFields.first();
      }
    }
  }

  return null;
}

/**
 * Fill Description supporting both <textarea>/<input> and Lexical contenteditable [role="textbox"].
 */
export async function fillDescriptionField(root, value, settings) {
  if (!value) return false;
  const standard = await findFieldByLabel(root, RX.descriptionLabel, 'textarea, input');
  if (standard) {
    return fillReactField(standard, value, settings);
  }

  const richBoxes = root.locator('div[role="textbox"][contenteditable="true"], div[data-lexical-editor="true"]');
  const rCount = await richBoxes.count().catch(() => 0);
  for (let i = 0; i < rCount; i++) {
    const box = richBoxes.nth(i);
    if (await box.isVisible().catch(() => false)) {
      await box.scrollIntoViewIfNeeded().catch(() => {});
      await box.click({ timeout: 4000 }).catch(() => box.focus());
      await sleep(randomBetween(200, 400));
      await box.fill(String(value));
      await humanPause(settings, 0.45);
      return true;
    }
  }
  return false;
}

/**
 * Fill a text field cleanly with focus + slight pause so React state updates reliably.
 */
export async function fillReactField(locator, value, settings) {
  if (!locator || value === undefined || value === null) return false;
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  await locator.click({ timeout: 5000 }).catch(() => locator.focus());
  await sleep(randomBetween(200, 450));
  await locator.fill(String(value));
  await humanPause(settings, 0.45);
  return true;
}

/**
 * Select Condition dropdown option on Facebook Marketplace / Buy-Sell forms.
 */
export async function selectCondition(page, root, conditionKey, settings) {
  const optionRegex = CONDITION_PATTERNS[conditionKey] || CONDITION_PATTERNS.new;

  // Locate Condition combobox/button specifically matching Kondisi|Condition
  let combo = null;
  const labeledCombos = root
    .locator('label[role="combobox"], div[role="combobox"], label, [role="button"]')
    .filter({ hasText: /Kondisi|Condition/i });
  const cCount = await labeledCombos.count().catch(() => 0);
  for (let i = 0; i < cCount; i++) {
    const cand = labeledCombos.nth(i);
    if (await cand.isVisible().catch(() => false)) {
      combo = cand;
      break;
    }
  }

  if (!combo) return false;

  await combo.scrollIntoViewIfNeeded().catch(() => {});
  await combo.click();
  await sleep(randomBetween(700, 1250));

  let opt = page.getByRole('option', { name: optionRegex }).first();
  if (!(await opt.isVisible({ timeout: 2200 }).catch(() => false))) {
    opt = page.locator('[role="option"], [role="menuitemradio"]').filter({ hasText: optionRegex }).first();
  }
  // Fallback for groups that only offer "Baru" vs "Bekas"
  if (!(await opt.isVisible({ timeout: 1200 }).catch(() => false)) && conditionKey !== 'new') {
    opt = page.locator('[role="option"], [role="menuitemradio"]').filter({ hasText: /^Bekas$|^Used$/i }).first();
  }
  if (!(await opt.isVisible({ timeout: 1500 }).catch(() => false))) {
    await page.keyboard.press('Escape').catch(() => {});
    return false;
  }

  await opt.click();
  await humanPause(settings, 0.5);
  return true;
}

/**
 * Fill a typeahead/autocomplete field (Category or Location) and pick the best suggestion.
 */
export async function fillAutocompleteField(page, root, labelRegex, queryText, settings) {
  if (!queryText || !String(queryText).trim()) return false;
  const text = String(queryText).trim();

  // 1. Input-based typeahead (Location, or searchable Category input)
  const input = await findFieldByLabel(root, labelRegex, 'input');
  if (input && (await input.isVisible({ timeout: 2000 }).catch(() => false))) {
    await input.scrollIntoViewIfNeeded().catch(() => {});
    await input.click();
    await sleep(300);
    await input.fill('');
    await sleep(180);
    await input.fill(text);
    await sleep(randomBetween(1100, 1800));

    const options = page.locator('[role="option"], ul[role="listbox"] li');
    const optCount = await options.count().catch(() => 0);
    for (let i = 0; i < optCount; i++) {
      if (await options.nth(i).isVisible().catch(() => false)) {
        await options.nth(i).click();
        await humanPause(settings, 0.5);
        return true;
      }
    }
  }

  // 2. Clickable Category combobox/button opening a Category Picker dialog/list
  const triggers = root.locator('label, [role="button"], [role="combobox"]').filter({ hasText: labelRegex });
  const tCount = await triggers.count().catch(() => 0);
  let trigger = null;
  for (let i = 0; i < tCount; i++) {
    if (await triggers.nth(i).isVisible().catch(() => false)) {
      trigger = triggers.nth(i);
      break;
    }
  }

  if (trigger) {
    await trigger.scrollIntoViewIfNeeded().catch(() => {});
    await trigger.click();
    await sleep(randomBetween(800, 1350));

    const searchInPopup = page.locator('input[type="search"], [role="dialog"] input[placeholder*="Cari" i], [role="dialog"] input[placeholder*="Search" i]').first();
    if (await searchInPopup.isVisible({ timeout: 1200 }).catch(() => false)) {
      await searchInPopup.fill(text);
      await sleep(950);
    }

    // Try full phrase first, then individual words > 3 chars (e.g. "Handphone", "Elektronik"), then "Lain-lain"
    const keywords = [
      text,
      ...text.split(/[\s&,/|-]+/).filter((w) => w.length >= 4),
      'Elektronik',
      'Lain-lain',
      'Lainnya',
      'Miscellaneous',
    ];

    for (const kw of keywords) {
      const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const matches = page
        .locator('[role="dialog"] [role="button"], [role="option"], [role="menuitem"], [role="menuitemradio"]')
        .filter({ hasText: new RegExp(escaped, 'i') });
      const mCount = await matches.count().catch(() => 0);
      for (let i = 0; i < mCount; i++) {
        const item = matches.nth(i);
        if (!(await item.isVisible().catch(() => false))) continue;
        const itemTxt = ((await item.innerText().catch(() => '')) || '').trim();
        // Avoid clicking dialog Close/Back buttons
        if (/^(Tutup|Close|Kembali|Back|Berikutnya|Next)$/i.test(itemTxt)) continue;
        await item.click();
        await humanPause(settings, 0.5);
        return true;
      }
    }
  }

  return false;
}
