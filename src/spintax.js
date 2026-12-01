/**
 * Nested Spintax + Product Variable Renderer
 * Supports:
 *  - Placeholders: {judul}, {nama}, {harga}, {harga_angka}, {lokasi}, {kondisi}, {kategori}
 *  - Arbitrarily nested spintax: {Halo|Hai {Kak|Gan|Bosku}}
 */

export const CONDITION_LABELS = {
  new: 'Baru',
  used_like_new: 'Bekas - Seperti Baru',
  used_good: 'Bekas - Baik',
  used_fair: 'Bekas - Layak',
};

/**
 * Format integer/string digits into Indonesian Rupiah (e.g. "Rp 2.350.000").
 */
export function formatIDR(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (!digits) return 'Rp 0';
  return 'Rp ' + Number(digits).toLocaleString('id-ID');
}

/**
 * Sanitize price to plain integer digits for Facebook Marketplace input.
 */
export function sanitizePriceDigits(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits || '0';
}

/**
 * Expand nested spintax blocks `{opsi1|opsi2}` from innermost to outermost.
 * Single braces without `|` are left untouched so literal text is never corrupted.
 */
export function expandSpintax(text, rng = Math.random) {
  if (!text) return '';
  let result = String(text);
  const pattern = /\{([^{}|]*\|[^{}]*)\}/g;
  let safety = 0;

  while (pattern.test(result) && safety < 50) {
    safety += 1;
    result = result.replace(pattern, (_match, group) => {
      const options = group.split('|');
      const idx = Math.min(options.length - 1, Math.floor(rng() * options.length));
      return options[idx];
    });
  }
  return result;
}

/**
 * Replace product template placeholders before/after spintax expansion.
 */
export function applyProductVariables(template, vars) {
  if (!template) return '';
  const map = {
    judul: vars.title ?? '',
    nama: vars.title ?? '',
    name: vars.title ?? '',
    harga: vars.priceFormatted ?? '',
    price: vars.priceFormatted ?? '',
    harga_angka: vars.priceDigits ?? '',
    lokasi: vars.location ?? '',
    location: vars.location ?? '',
    kondisi: vars.conditionLabel ?? '',
    condition: vars.conditionLabel ?? '',
    kategori: vars.category ?? '',
    category: vars.category ?? '',
  };

  return String(template).replace(/\{([a-zA-Z_]+)\}/g, (full, key) => {
    const lower = key.toLowerCase();
    return Object.hasOwn(map, lower) ? map[lower] : full;
  });
}

/**
 * Estimate how many unique combinations a spintax string produces (capped for display).
 */
export function estimateSpintaxCombinations(text) {
  if (!text) return 1;
  let work = String(text);
  const pattern = /\{([^{}|]*\|[^{}]*)\}/g;
  let safety = 0;

  // Replace innermost `{a|b|c}` with a token encoding its count `<<N>>`
  while (pattern.test(work) && safety < 50) {
    safety += 1;
    work = work.replace(pattern, (_m, group) => {
      const options = group.split('|');
      let sum = 0;
      for (const opt of options) {
        const subCounts = [...opt.matchAll(/<<(\d+)>>/g)].map((x) => Number(x[1]));
        const branchTotal = subCounts.reduce((acc, n) => acc * n, 1);
        sum += branchTotal;
      }
      return `<<${Math.min(sum, 999999)}>>`;
    });
  }

  const topCounts = [...work.matchAll(/<<(\d+)>>/g)].map((x) => Number(x[1]));
  return Math.min(999999, topCounts.reduce((acc, n) => acc * n, 1));
}

/**
 * Render one unique randomized content variant for a product.
 */
export function renderProductVariant(product, rng = Math.random) {
  const priceDigits = sanitizePriceDigits(product.price);
  const priceFormatted = formatIDR(priceDigits);
  const conditionLabel = CONDITION_LABELS[product.condition] || product.condition || 'Baru';

  // Expand title first so `{judul}` inside description uses the chosen title variant
  const baseVars = {
    title: '',
    priceDigits,
    priceFormatted,
    location: product.location || '',
    conditionLabel,
    category: product.category || '',
  };

  const rawTitle = applyProductVariables(product.title || '', baseVars);
  const expandedTitle = expandSpintax(rawTitle, rng).trim();

  const fullVars = { ...baseVars, title: expandedTitle };
  const rawDesc = applyProductVariables(product.description || '', fullVars);
  const expandedDesc = expandSpintax(rawDesc, rng).trim();

  // Build ready-to-post regular group discussion text if group does not use Buy/Sell form
  const headerLines = [];
  if (expandedTitle) headerLines.push(expandedTitle);
  if (Number(priceDigits) > 0) headerLines.push(`Harga: ${priceFormatted} (${conditionLabel})`);
  if (product.location) headerLines.push(`Lokasi: ${product.location}`);

  const descAlreadyHasTitle =
    expandedTitle && expandedDesc.toLowerCase().includes(expandedTitle.toLowerCase());
  const descAlreadyHasPrice =
    Number(priceDigits) > 0 &&
    (expandedDesc.includes(priceFormatted) || expandedDesc.includes(priceDigits));

  let groupCaption = expandedDesc;
  if (!descAlreadyHasTitle || !descAlreadyHasPrice) {
    const prefix = [];
    if (!descAlreadyHasTitle && expandedTitle) prefix.push(expandedTitle);
    if (!descAlreadyHasPrice && Number(priceDigits) > 0) {
      prefix.push(`Harga: ${priceFormatted} • Kondisi: ${conditionLabel}`);
    }
    if (product.location && !expandedDesc.toLowerCase().includes(product.location.toLowerCase())) {
      prefix.push(`Lokasi: ${product.location}`);
    }
    groupCaption = [prefix.join('\n'), expandedDesc].filter(Boolean).join('\n\n').trim();
  }

  return {
    title: expandedTitle,
    priceDigits,
    priceFormatted,
    conditionKey: product.condition || 'new',
    conditionLabel,
    category: product.category || '',
    location: product.location || '',
    description: expandedDesc,
    groupCaption: groupCaption || expandedTitle,
  };
}
