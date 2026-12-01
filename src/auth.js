import { getOrLaunchContext } from './browser.js';
import { updateAccount } from './storage.js';

/**
 * Inspect whether the specified account's Chrome session is logged into Facebook,
 * and update saved profile metadata (`fbName`, `fbPhoto`, `loggedIn`).
 */
export async function verifyAccountLogin(accountId, { keepTabOpenIfLoggedOut = true } = {}) {
  const context = await getOrLaunchContext(accountId);
  const page = await context.newPage();

  try {
    await page.goto('https://www.facebook.com/', {
      waitUntil: 'domcontentloaded',
      timeout: 25000,
    }).catch(() => {});
    await page.waitForTimeout(1800);

    const hasEmailInput = await page.locator('input[name="email"]').isVisible().catch(() => false);
    const hasPassInput = await page.locator('input[name="pass"]').isVisible().catch(() => false);
    const urlIsLogin = /\/login|checkpoint/i.test(page.url());
    const loggedIn = !(hasEmailInput || hasPassInput || urlIsLogin);

    if (!loggedIn) {
      const updated = updateAccount(accountId, {
        loggedIn: false,
        lastCheckedAt: new Date().toISOString(),
      });
      if (!keepTabOpenIfLoggedOut) {
        await page.close().catch(() => {});
      }
      return {
        loggedIn: false,
        checkpoint: /checkpoint/i.test(page.url()),
        account: updated,
      };
    }

    // Logged in -> fetch display name & avatar from `/me/`
    const profile = await extractProfileInfo(page);
    await page.close().catch(() => {});

    const updated = updateAccount(accountId, {
      loggedIn: true,
      fbName: profile.name,
      fbPhoto: profile.photo,
      lastCheckedAt: new Date().toISOString(),
    });

    return {
      loggedIn: true,
      checkpoint: false,
      account: updated,
    };
  } catch (err) {
    await page.close().catch(() => {});
    throw err;
  }
}

async function extractProfileInfo(page) {
  const result = {
    name: 'Akun Facebook Aktif',
    photo: '',
  };

  try {
    await page.goto('https://www.facebook.com/me/', {
      waitUntil: 'domcontentloaded',
      timeout: 20000,
    });
    await page.waitForTimeout(1500);

    const h1 = page.locator('h1').first();
    if (await h1.isVisible({ timeout: 5000 }).catch(() => false)) {
      const text = (await h1.innerText()).trim();
      if (text && !/facebook/i.test(text)) {
        result.name = text;
      }
    }

    const svgImage = page.locator('svg image').first();
    const xlink = await svgImage.getAttribute('xlink:href', { timeout: 2500 }).catch(() => null);
    if (xlink) {
      result.photo = xlink;
    } else {
      const img = page.locator('img[alt*="profile" i], img[alt*="profil" i]').first();
      const src = await img.getAttribute('src', { timeout: 2000 }).catch(() => null);
      if (src) result.photo = src;
    }
  } catch {
    // Non-fatal if profile page takes too long
  }

  return result;
}

/**
 * Open an arbitrary URL (such as an unjoined group candidate) in the account's Chrome window
 * so the user can inspect or manually click Join safely.
 */
export async function openUrlInAccountBrowser(accountId, targetUrl) {
  const context = await getOrLaunchContext(accountId);
  const page = await context.newPage();
  await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
  await page.bringToFront().catch(() => {});
  return true;
}
