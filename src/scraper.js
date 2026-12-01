import { getOrLaunchContext } from './browser.js';
import { cleanGroupName, normalizeGroupUrl } from './storage.js';
import { randomBetween, sleep } from './selectors.js';

/**
 * Mode 1: Smart Auto-Scrape of ALL Joined Groups (`facebook.com/groups/joins/`).
 * Dynamically scrolls until group count stabilizes for 3 consecutive passes
 * instead of stopping prematurely at a fixed 15-scroll limit.
 */
export async function scrapeJoinedGroups(accountId, { keyword = '', maxScrolls = 60, onProgress } = {}) {
  const context = await getOrLaunchContext(accountId);
  const page = await context.newPage();

  try {
    onProgress?.('Membuka halaman daftar grup yang diikuti...');
    await page.goto('https://www.facebook.com/groups/joins/?nav_source=tab', {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await sleep(2500);

    let lastCount = 0;
    let stagnantRounds = 0;

    for (let round = 1; round <= maxScrolls; round++) {
      await page.evaluate(() => window.scrollBy(0, 1800));
      await sleep(randomBetween(950, 1450));

      const currentCount = await page.evaluate(() => {
        return document.querySelectorAll('a[href*="/groups/"]').length;
      });

      onProgress?.(`Memuat daftar grup... (scroll ke-${round}, terdeteksi ~${currentCount} tautan)`);

      if (currentCount <= lastCount) {
        stagnantRounds += 1;
        if (stagnantRounds >= 3 && round >= 4) break;
      } else {
        stagnantRounds = 0;
        lastCount = currentCount;
      }
    }

    onProgress?.('Mengekstrak & membersihkan nama serta link grup...');
    const rawItems = await page.evaluate(() => {
      const root = document.querySelector('[role="main"]') || document.body;
      const anchors = Array.from(root.querySelectorAll('a[href*="/groups/"]'));

      return anchors
        .filter((a) => {
          const href = a.href || '';
          // Exclude notification links, post permalinks, member links, and top/side nav bars
          if (/notif_id=|notif_t=|\/permalink\/|\/posts\/|\/user\/|\/files\/|\/media\//i.test(href)) {
            return false;
          }
          if (a.closest('[role="navigation"], [role="banner"], [aria-label*="Notifikasi" i], [aria-label*="Notifications" i]')) {
            return false;
          }
          return true;
        })
        .map((a) => {
          const containerText = a.closest('[role="listitem"], [data-visualcompletion]')?.innerText || '';
          // Take only the first visible text line so subtitles ("Terakhir aktif...") aren't merged
          const firstLine = (a.innerText || '')
            .split(/\r?\n/)
            .map((s) => s.trim())
            .find((s) => s.length >= 2 && !/^(lihat grup|view group|kunjungi|visit|belum dibaca)$/i.test(s));

          return {
            href: a.href,
            text: firstLine || '',
            context: containerText,
          };
        });
    });

    await page.close().catch(() => {});

    const byUrl = new Map();
    for (const item of rawItems) {
      const url = normalizeGroupUrl(item.href);
      if (!url) continue;
      if (/Belum dibaca|Selamat datang di|Sekarang Anda bisa memposting|menandai Anda/i.test(item.text)) {
        continue;
      }
      const key = url.toLowerCase();
      const cleaned = cleanGroupName(item.text);
      if (!cleaned || cleaned.length < 2) continue;
      if (/^(lihat grup|view group|kunjungi|visit|beranda|grup anda|gabung|join)$/i.test(cleaned)) continue;

      const existing = byUrl.get(key);
      // Prefer concise clean title rather than accidentally longer card text
      if (!existing || (existing.name.length < 3 && cleaned.length >= 3)) {
        byUrl.set(key, {
          url,
          name: cleaned,
          privacy: /privat|private/i.test(item.context) ? 'private' : /publik|public/i.test(item.context) ? 'public' : 'unknown',
          memberInfo: extractMemberSnippet(item.context),
          joined: true,
          source: 'joined_scrape',
        });
      }
    }

    let results = Array.from(byUrl.values());
    if (keyword && keyword.trim()) {
      const kw = keyword.trim().toLowerCase();
      results = results.filter((g) => g.name.toLowerCase().includes(kw));
    }

    return results;
  } catch (err) {
    await page.close().catch(() => {});
    throw err;
  }
}

/**
 * Mode 2: Discover / Search Groups (`facebook.com/search/groups/?q=...`),
 * including groups the user has NOT joined yet, extracting Public/Private & member info.
 */
export async function discoverGroupsBySearch(
  accountId,
  { query, publicOnly = false, maxScrolls = 18, onProgress } = {}
) {
  if (!query || !String(query).trim()) {
    throw new Error('Kata kunci pencarian grup baru wajib diisi.');
  }

  const context = await getOrLaunchContext(accountId);
  const page = await context.newPage();

  try {
    const encoded = encodeURIComponent(String(query).trim());
    let searchUrl = `https://www.facebook.com/search/groups/?q=${encoded}`;
    if (publicOnly) {
      // Facebook Base64 filter for `{"public_groups:0":"{\"name\":\"public_groups\",\"args\":\"\"}"}`
      const filterObj = JSON.stringify({
        'public_groups:0': JSON.stringify({ name: 'public_groups', args: '' }),
      });
      searchUrl += `&filters=${encodeURIComponent(Buffer.from(filterObj).toString('base64'))}`;
    }

    onProgress?.(`Mencari grup dengan kata kunci "${query}"...`);
    await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await sleep(2800);

    let lastCount = 0;
    let stagnant = 0;

    for (let round = 1; round <= maxScrolls; round++) {
      await page.evaluate(() => window.scrollBy(0, 1700));
      await sleep(randomBetween(1100, 1600));

      const count = await page.evaluate(() => document.querySelectorAll('a[href*="/groups/"]').length);
      onProgress?.(`Memindai hasil pencarian... (scroll ${round}/${maxScrolls})`);
      if (count <= lastCount) {
        stagnant += 1;
        if (stagnant >= 3 && round >= 3) break;
      } else {
        stagnant = 0;
        lastCount = count;
      }
    }

    const rawCards = await page.evaluate(() => {
      const root = document.querySelector('[role="main"]') || document.body;
      const articles = Array.from(root.querySelectorAll('[role="article"], [role="listitem"]'));
      const items = [];

      const pushFromScope = (scope) => {
        if (scope.closest('[role="navigation"], [role="banner"], [aria-label*="Notifikasi" i], [aria-label*="Notifications" i]')) {
          return;
        }
        const link = scope.querySelector('a[href*="/groups/"]');
        if (!link || /notif_id=|notif_t=|\/permalink\/|\/posts\/|\/user\//i.test(link.href || '')) return;
        const textBlock = scope.innerText || '';
        const nameCandidate =
          scope.querySelector('a[role="link"] span')?.innerText ||
          (link.innerText || '').split(/\r?\n/)[0] ||
          '';
        items.push({
          href: link.href,
          name: nameCandidate.trim(),
          blockText: textBlock,
        });
      };

      if (articles.length > 0) {
        articles.forEach(pushFromScope);
      } else {
        root.querySelectorAll('a[href*="/groups/"]').forEach((a) => {
          if (/notif_id=|notif_t=|\/permalink\/|\/posts\/|\/user\//i.test(a.href || '')) return;
          const parent = a.closest('div[class]')?.parentElement?.parentElement || a.parentElement;
          items.push({
            href: a.href,
            name: ((a.innerText || '').split(/\r?\n/)[0] || '').trim(),
            blockText: parent?.innerText || '',
          });
        });
      }
      return items;
    });

    await page.close().catch(() => {});

    const byUrl = new Map();
    for (const raw of rawCards) {
      const url = normalizeGroupUrl(raw.href);
      if (!url) continue;
      if (/Belum dibaca|Selamat datang di|Sekarang Anda bisa memposting|menandai Anda/i.test(raw.name)) {
        continue;
      }
      const key = url.toLowerCase();
      const name = cleanGroupName(raw.name);
      if (!name || name.length < 3) continue;
      if (/^(gabung|join|lihat|kunjungi)$/i.test(name)) continue;

      const privacy = /privat|private/i.test(raw.blockText)
        ? 'private'
        : /publik|public/i.test(raw.blockText)
          ? 'public'
          : publicOnly
            ? 'public'
            : 'unknown';

      // If button says "Gabung" / "Join", user has NOT joined yet; if "Kunjungi"/"Visit"/"Bergabung"/"Joined", already joined
      const hasJoinPrompt = /\b(Gabung|Join)\b/i.test(raw.blockText) && !/\b(Sudah bergabung|Joined|Kunjungi|Visit)\b/i.test(raw.blockText);
      const joined = !hasJoinPrompt && /\b(Sudah bergabung|Joined|Kunjungi|Visit)\b/i.test(raw.blockText);

      if (publicOnly && privacy === 'private') continue;

      if (!byUrl.has(key)) {
        byUrl.set(key, {
          url,
          name,
          privacy,
          memberInfo: extractMemberSnippet(raw.blockText),
          joined,
          source: 'discover_scrape',
        });
      }
    }

    return Array.from(byUrl.values());
  } catch (err) {
    await page.close().catch(() => {});
    throw err;
  }
}

function extractMemberSnippet(text) {
  if (!text) return '';
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  // Require numeric count before anggota/members/postingan so notification sentences never match
  const matchLine = lines.find(
    (l) =>
      /\b\d+[.,]?\d*\s*(rb|jt|k|m)?\s*(anggota|members|postingan|posts)\b/i.test(l) &&
      !/Belum dibaca|Selamat datang|Sekarang Anda bisa/i.test(l)
  );
  return matchLine ? matchLine.slice(0, 80) : '';
}
