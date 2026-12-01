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
  sellSomethingBtn: /Jual Sesuatu|Sell Something/i,
  itemForSaleCard: /^Barang dijual$|^Item for sale$/i,
  titleLabel: /^Judul$|^Title$/i,
  priceLabel: /^Harga$|^Price$/i,
  categoryLabel: /^Kategori$|^Category$/i,
  conditionLabel: /^Kondisi$|^Condition$/i,
  descriptionLabel: /^Keterangan$|^Deskripsi$|^Description$/i,
  locationLabel: /^Lokasi$|^Location$/i,
  moreDetailsBtn: /Detail selengkapnya|More details|Tambahkan detail/i,
  hideFromFriendsLabel: /Sembunyikan dari teman|Hide from friends/i,
  meetupPublicLabel: /Pertemuan di tempat umum|Public meetup/i,
  meetupPickupLabel: /Pengambilan di rumah|Door pickup/i,
  meetupDropoffLabel: /Pengantaran ke rumah|Door dropoff/i,
  nextBtn: /^Berikutnya$|^Next$/i,
  publishMarketplaceBtn: /^Terbitkan$|^Publikasikan$|^Publish$|^Posting$|^Post$/i,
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
 * Find an input or textarea associated with a label matching `labelRegex` inside `root`.
 */
export async function findFieldByLabel(root, labelRegex, fieldSelector = 'input, textarea') {
  // Strategy 1: <label> wrapping the input (standard Facebook Marketplace pattern)
  const wrapped = root.locator('label').filter({ hasText: labelRegex }).locator(fieldSelector).first();
  if ((await wrapped.count().catch(() => 0)) > 0) {
    return wrapped;
  }

  // Strategy 2: aria-label attribute directly on input/textarea
  const allFields = root.locator(fieldSelector);
  const count = await allFields.count().catch(() => 0);
  for (let i = 0; i < count; i++) {
    const candidate = allFields.nth(i);
    const aria = (await candidate.getAttribute('aria-label').catch(() => '')) || '';
    const placeholder = (await candidate.getAttribute('placeholder').catch(() => '')) || '';
    if (labelRegex.test(aria.trim()) || labelRegex.test(placeholder.trim())) {
      return candidate;
    }
  }
  return null;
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

  // Locate Condition combobox by label text or fallback to first combobox
  let combo = root.locator('label[role="combobox"], div[role="combobox"]').filter({ hasText: RX.conditionLabel }).first();
  if ((await combo.count().catch(() => 0)) === 0) {
    combo = root.locator('[role="combobox"]').first();
  }

  await combo.waitFor({ state: 'visible', timeout: 6000 });
  await combo.scrollIntoViewIfNeeded().catch(() => {});
  await combo.click();
  await sleep(randomBetween(700, 1300));

  let opt = page.getByRole('option', { name: optionRegex }).first();
  if (!(await opt.isVisible({ timeout: 2500 }).catch(() => false))) {
    opt = page.locator('[role="option"], [role="menuitemradio"]').filter({ hasText: optionRegex }).first();
  }
  await opt.waitFor({ state: 'visible', timeout: 4000 });
  await opt.click();
  await humanPause(settings, 0.5);
  return true;
}

/**
 * Fill a typeahead/autocomplete field (Category or Location) and pick the first suggestion.
 */
export async function fillAutocompleteField(page, root, labelRegex, queryText, settings) {
  if (!queryText || !String(queryText).trim()) return false;
  const text = String(queryText).trim();

  // Category on FB Marketplace can be either a clickable label/combobox or a text input
  const input = await findFieldByLabel(root, labelRegex, 'input');
  if (input && (await input.isVisible({ timeout: 2500 }).catch(() => false))) {
    await input.scrollIntoViewIfNeeded().catch(() => {});
    await input.click();
    await sleep(350);
    await input.fill('');
    await sleep(200);
    await input.fill(text);
    await sleep(randomBetween(1100, 1900));

    const firstOption = page.locator('[role="option"], ul[role="listbox"] li').first();
    if (await firstOption.isVisible({ timeout: 3500 }).catch(() => false)) {
      await firstOption.click();
      await humanPause(settings, 0.5);
      return true;
    }
  }

  // Fallback: Category rendered as a combobox/button opening a category dialog/popover
  const trigger = root.locator('label, [role="button"], [role="combobox"]').filter({ hasText: labelRegex }).first();
  if (await trigger.isVisible({ timeout: 2000 }).catch(() => false)) {
    await trigger.scrollIntoViewIfNeeded().catch(() => {});
    await trigger.click();
    await sleep(randomBetween(800, 1400));

    // Check if a search input appeared inside popover/dialog, or click matching category text
    const searchInPopup = page.locator('input[type="search"], [role="dialog"] input[type="text"]').first();
    if (await searchInPopup.isVisible({ timeout: 1500 }).catch(() => false)) {
      await searchInPopup.fill(text);
      await sleep(1000);
    }

    const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const item = page
      .locator('[role="option"], [role="button"], [role="menuitem"]')
      .filter({ hasText: new RegExp(escaped, 'i') })
      .first();
    if (await item.isVisible({ timeout: 3000 }).catch(() => false)) {
      await item.click();
      await humanPause(settings, 0.5);
      return true;
    }
  }

  return false;
}
