import { chromium } from 'playwright';
import { getAccountSessionDir } from './storage.js';

/**
 * Manages active persistent Chrome browser contexts keyed by `accountId`.
 * Always launches in visible (non-headless) mode to minimize bot-fingerprint flags
 * and to support both Auto-Fill (manual final click) and safe Auto-Post modes.
 */

const activeContexts = new Map();

export async function getOrLaunchContext(accountId = 'akun-utama') {
  const existing = activeContexts.get(accountId);
  if (existing) {
    try {
      // Verify the browser wasn't manually closed by the user
      existing.pages();
      return existing;
    } catch {
      activeContexts.delete(accountId);
    }
  }

  const userDataDir = getAccountSessionDir(accountId);
  const baseOptions = {
    headless: false,
    viewport: null,
    args: [
      '--disable-blink-features=AutomationControlled',
      '--start-maximized',
      '--disable-notifications',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
    ],
  };

  let context;
  try {
    // Prefer locally installed Google Chrome first
    context = await chromium.launchPersistentContext(userDataDir, {
      ...baseOptions,
      channel: 'chrome',
    });
  } catch (chromeErr) {
    // Graceful fallback to Playwright's Chromium if Google Chrome isn't installed
    try {
      context = await chromium.launchPersistentContext(userDataDir, baseOptions);
    } catch (fallbackErr) {
      throw new Error(
        `Gagal membuka Chrome/Chromium (${chromeErr.message}). Pastikan Google Chrome sudah terinstal di PC ini.`
      );
    }
  }

  context.on('close', () => {
    activeContexts.delete(accountId);
  });

  activeContexts.set(accountId, context);
  return context;
}

export async function closeAccountContext(accountId) {
  const ctx = activeContexts.get(accountId);
  if (ctx) {
    activeContexts.delete(accountId);
    await ctx.close().catch(() => {});
  }
}

export async function closeAllContexts() {
  for (const [id, ctx] of activeContexts.entries()) {
    activeContexts.delete(id);
    await ctx.close().catch(() => {});
  }
}

export function isContextOpen(accountId) {
  return activeContexts.has(accountId);
}
