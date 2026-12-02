import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.FB_STUDIO_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-studio-test-'));

const {
  DATA_DIR,
  cleanGroupName,
  normalizeGroupUrl,
} = await import('../src/storage.js');

after(() => {
  if (fs.existsSync(DATA_DIR)) {
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
  }
});
const {
  estimateSpintaxCombinations,
  expandSpintax,
  formatIDR,
  renderProductVariant,
} = await import('../src/spintax.js');
const { createAppServer } = await import('../server.js');

test('Spintax & Product Variable Engine renders nested choices and placeholders accurately', () => {
  assert.equal(formatIDR('2350000'), 'Rp 2.350.000');

  const deterministicRng = () => 0; // always pick first option
  const text = expandSpintax('{Halo|Hai} {Kak|{Gan|Bos}}! {GARANSI}', deterministicRng);
  assert.equal(text, 'Halo Kak! {GARANSI}');

  assert.equal(estimateSpintaxCombinations('{A|B} {1|{2|3}}'), 6);

  const variant = renderProductVariant(
    {
      title: '{Sepatu|Sneakers} Lari',
      price: '275000',
      condition: 'used_like_new',
      category: 'Sepatu Pria',
      location: 'Sidoarjo',
      description: 'Jual {judul} kondisi {kondisi} harga {harga} COD {lokasi}.',
    },
    deterministicRng
  );

  assert.equal(variant.title, 'Sepatu Lari');
  assert.equal(variant.priceDigits, '275000');
  assert.equal(variant.priceFormatted, 'Rp 275.000');
  assert.equal(
    variant.description,
    'Jual Sepatu Lari kondisi Bekas - Seperti Baru harga Rp 275.000 COD Sidoarjo.'
  );
});

test('Group URL normalizer and name cleaner strip Facebook noise', () => {
  assert.equal(
    normalizeGroupUrl('https://m.facebook.com/groups/JualBeliSurabaya/?ref=share&mibextid=123'),
    'https://www.facebook.com/groups/JualBeliSurabaya'
  );
  assert.equal(normalizeGroupUrl('https://www.facebook.com/groups/joins/'), null);
  assert.equal(
    cleanGroupName('Grup Jual Beli Sidoarjo Terakhir aktif 12 menit lalu'),
    'Grup Jual Beli Sidoarjo'
  );
  assert.equal(
    cleanGroupName('Forum Laptop Bekas 45,2 rb anggota • 10 postingan sehari'),
    'Forum Laptop Bekas'
  );
});

test('Server REST API + Card-by-Card Queue Runner handles Smart Dedup and Single-Card Retry', async (t) => {
  let failOnce = true;

  const { httpServer } = createAppServer({
    customExecutor: async (card, { onStep }) => {
      onStep({ percent: 60, label: 'Simulasi pemrosesan...' });
      await new Promise((r) => setTimeout(r, 25));

      if (card.type === 'marketplace') {
        return {
          status: 'done',
          modeUsed: 'marketplace',
          sharedGroupNames: ['Grup Jual Beli Surabaya'],
          sharedCount: 1,
          postUrl: 'https://www.facebook.com/marketplace/item/999',
          message: 'Terbit di Marketplace + 1 grup cross-post.',
        };
      }

      if (card.targetName.includes('Malang') && failOnce) {
        failOnce = false;
        return {
          status: 'failed',
          error: 'Koneksi sempat melambat.',
        };
      }

      return {
        status: 'done',
        modeUsed: 'group_discussion',
        postUrl: card.targetUrl,
        message: 'Berhasil diposting.',
      };
    },
  });

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address();
  const base = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await new Promise((resolve) => httpServer.close(resolve));
  });

  // 1. Check bootstrap
  const bootRes = await fetch(`${base}/api/bootstrap`).then((r) => r.json());
  assert.equal(bootRes.ok, true);
  assert.equal(bootRes.data.accounts[0].id, 'akun-utama');

  // 2. Create a product
  const fd = new FormData();
  fd.append('title', '{Kamera|Mirrorless} Sony A6400');
  fd.append('price', '8500000');
  fd.append('condition', 'used_good');
  fd.append('location', 'Surabaya');
  fd.append('description', 'Ready {judul} mulus harga {harga} lokasi {lokasi}');
  const prodRes = await fetch(`${base}/api/products`, { method: 'POST', body: fd }).then((r) => r.json());
  assert.equal(prodRes.ok, true);
  const productId = prodRes.data.id;

  // 3. Add 3 manual groups
  const grpRes = await fetch(`${base}/api/groups/manual`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      rawLinks: [
        'Grup Jual Beli Surabaya | https://www.facebook.com/groups/jbsurabaya',
        'Grup Kamera Sidoarjo | https://www.facebook.com/groups/kamerasidoarjo',
        'Grup Fotografi Malang | https://www.facebook.com/groups/fotografimalang',
      ].join('\n'),
    }),
  }).then((r) => r.json());
  assert.equal(grpRes.ok, true);
  assert.equal(grpRes.data.added, 3);
  const groupIds = grpRes.data.groupStore.groups.map((g) => g.id);

  // 4. Prepare 4-card board (1 Marketplace + 3 Groups)
  const prepRes = await fetch(`${base}/api/queue/prepare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      accountId: 'akun-utama',
      productId,
      scope: 'both',
      groupIds,
      executionMode: 'autopost',
      respectCooldown: false,
    }),
  }).then((r) => r.json());

  assert.equal(prepRes.ok, true);
  assert.equal(prepRes.data.counts.total, 4);
  assert.equal(prepRes.data.counts.queued, 4);

  // 5. Start queue and wait for completion
  await fetch(`${base}/api/queue/start`, { method: 'POST' });

  let finalState = null;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 60));
    const snap = await fetch(`${base}/api/bootstrap`).then((r) => r.json());
    if (snap.data.queue.status === 'completed') {
      finalState = snap.data.queue;
      break;
    }
  }

  assert.ok(finalState, 'Queue should reach completed state');
  assert.equal(finalState.counts.done, 2); // Marketplace + Sidoarjo
  assert.equal(finalState.counts.skipped, 1); // Surabaya auto-skipped via Smart Dedup!
  assert.equal(finalState.counts.failed, 1); // Malang failed once

  // 6. Retry ONLY the failed Malang card -> should now succeed!
  const failedCard = finalState.cards.find((c) => c.outcome === 'failed');
  assert.ok(failedCard);

  await fetch(`${base}/api/queue/cards/${failedCard.id}/retry`, { method: 'POST' });

  let retriedState = null;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 60));
    const snap = await fetch(`${base}/api/bootstrap`).then((r) => r.json());
    if (snap.data.queue.status === 'completed') {
      retriedState = snap.data.queue;
      break;
    }
  }

  assert.ok(retriedState);
  assert.equal(retriedState.counts.done, 3);
  assert.equal(retriedState.counts.failed, 0);
});

test('Queue Runner executes up to maxConcurrentTabs group cards in parallel after solo Marketplace Smart Dedup', async (t) => {
  let inFlight = 0;
  let peakDuringMarketplace = 0;
  let peakGroupConcurrent = 0;
  const executedCardIds = [];

  const { httpServer } = createAppServer({
    customExecutor: async (card, { onStep }) => {
      inFlight += 1;
      executedCardIds.push(card.id);
      if (card.type === 'marketplace') {
        peakDuringMarketplace = Math.max(peakDuringMarketplace, inFlight);
      } else {
        peakGroupConcurrent = Math.max(peakGroupConcurrent, inFlight);
      }

      onStep({ percent: 55, label: `Paralel aktif (${inFlight} tab)...` });
      await new Promise((r) => setTimeout(r, 75));
      inFlight -= 1;

      if (card.type === 'marketplace') {
        return {
          status: 'done',
          modeUsed: 'marketplace',
          sharedGroupNames: ['Grup Paralel 1'],
          sharedCount: 1,
          postUrl: 'https://www.facebook.com/marketplace/item/parallel-1',
          message: 'Terbit di Marketplace + 1 grup cross-post.',
        };
      }

      return {
        status: 'done',
        modeUsed: 'group_discussion',
        postUrl: card.targetUrl,
        message: 'Berhasil diposting paralel.',
      };
    },
  });

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address();
  const base = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await new Promise((resolve) => httpServer.close(resolve));
  });

  // Verify upper clamp at 5, then configure 3 concurrent tabs
  const clampedRes = await fetch(`${base}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ maxConcurrentTabs: 9 }),
  }).then((r) => r.json());
  assert.equal(clampedRes.ok, true);
  assert.equal(clampedRes.data.maxConcurrentTabs, 5);

  const set3Res = await fetch(`${base}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ maxConcurrentTabs: 3 }),
  }).then((r) => r.json());
  assert.equal(set3Res.ok, true);
  assert.equal(set3Res.data.maxConcurrentTabs, 3);

  // Create a product and 5 distinct groups
  const fd = new FormData();
  fd.append('title', 'iPhone 16 Pro Paralel Test');
  fd.append('price', '19500000');
  fd.append('condition', 'new');
  fd.append('location', 'Gresik');
  fd.append('description', 'Unit baru segel');
  const prodRes = await fetch(`${base}/api/products`, { method: 'POST', body: fd }).then((r) => r.json());
  assert.equal(prodRes.ok, true);

  const grpRes = await fetch(`${base}/api/groups/manual`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      rawLinks: [
        'Grup Paralel 1 | https://www.facebook.com/groups/paralel1',
        'Grup Paralel 2 | https://www.facebook.com/groups/paralel2',
        'Grup Paralel 3 | https://www.facebook.com/groups/paralel3',
        'Grup Paralel 4 | https://www.facebook.com/groups/paralel4',
        'Grup Paralel 5 | https://www.facebook.com/groups/paralel5',
      ].join('\n'),
    }),
  }).then((r) => r.json());
  assert.equal(grpRes.ok, true);
  const parallelGroupIds = grpRes.data.groupStore.groups
    .filter((g) => g.name.startsWith('Grup Paralel'))
    .map((g) => g.id);
  assert.equal(parallelGroupIds.length, 5);

  // Prepare 6-card board (1 Marketplace + 5 Groups)
  const prepRes = await fetch(`${base}/api/queue/prepare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      accountId: 'akun-utama',
      productId: prodRes.data.id,
      scope: 'both',
      groupIds: parallelGroupIds,
      executionMode: 'autopost',
      respectCooldown: false,
    }),
  }).then((r) => r.json());
  assert.equal(prepRes.ok, true);
  assert.equal(prepRes.data.maxConcurrentTabs, 3);
  assert.equal(prepRes.data.counts.total, 6);

  await fetch(`${base}/api/queue/start`, { method: 'POST' });

  let finalState = null;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 50));
    const snap = await fetch(`${base}/api/bootstrap`).then((r) => r.json());
    if (snap.data.queue.status === 'completed') {
      finalState = snap.data.queue;
      break;
    }
  }

  assert.ok(finalState, 'Parallel queue should reach completed state');
  assert.equal(peakDuringMarketplace, 1, 'Marketplace card must run solo first for Smart Dedup');
  assert.ok(
    peakGroupConcurrent >= 2 && peakGroupConcurrent <= 3,
    `Expected 2..3 concurrent group workers, got ${peakGroupConcurrent}`
  );
  assert.equal(finalState.counts.done, 5); // 1 Marketplace + 4 non-deduped groups
  assert.equal(finalState.counts.skipped, 1); // Grup Paralel 1 auto-skipped via Smart Dedup
  assert.equal(finalState.counts.failed, 0);
  assert.equal(executedCardIds.length, new Set(executedCardIds).size, 'No card should execute twice');
});
