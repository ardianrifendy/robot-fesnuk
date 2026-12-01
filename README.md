<div align="center">

# Robot Fesnuk (FB Poster Studio V4)

**Asisten Otomasi Facebook Marketplace & Grup Berbasis Dashboard Web Lokal**  
*Katalog Produk • Spintax Pintar • Scraper Grup 2-Arah • Papan Eksekusi Kanban Card-by-Card*

![Node.js](https://img.shields.io/badge/Node.js-20%2B-43853D?style=for-the-badge&logo=node.js&logoColor=white)
![Playwright](https://img.shields.io/badge/Playwright-Automation-2EAD33?style=for-the-badge&logo=playwright&logoColor=white)
![Express](https://img.shields.io/badge/Express%20%2B%20Socket.io-Realtime-5E72DB?style=for-the-badge&logo=socket.io&logoColor=white)
![UI](https://img.shields.io/badge/UI-Material%20Design%203%20Pastel-E2E7FF?style=for-the-badge&labelColor=5E72DB)

</div>

---

## Sekilas Tentang Robot Fesnuk

**Robot Fesnuk** adalah aplikasi desktop lokal berbasis Web Dashboard untuk mempermudah penjual memposting produk ke **Facebook Marketplace** maupun **ratusan Grup Facebook** tanpa harus mengetik dan mengunggah foto berulang-ulang, namun tetap menjaga ritme manusiawi agar akun tetap aman.

> [!IMPORTANT]
> **Privasi 100% Lokal di PC Anda:** Aplikasi ini berjalan langsung di komputer Anda (`http://localhost:3000`) menggunakan profil Google Chrome asli. Tidak ada password, cookie, foto produk, atau daftar grup yang dikirim ke server pihak ketiga.

---

## Alur Kerja Pemrosesan Bertahap (*Card-by-Card*)

```mermaid
flowchart LR
    A["1. Pilih Akun Chrome"] --> B["2. Pilih Produk & Cek Spintax"]
    B --> C["3. Pilih Target & Mode Aman"]
    C --> D["Kolom 1: Antrean"]
    D --> E["Kolom 2: Sedang Diproses"]
    E --> F["Kolom 3: Selesai / Hasil"]
```

Berbeda dari bot tradisional yang hanya menampilkan layar teks hitam membingungkan, setiap target (Marketplace maupun tiap Grup) divisualisasikan sebagai **Kartu Interaktif** yang berpindah otomatis melintasi **3 Kolom Tahapan**:

| Kolom Tahapan | Warna Kartu | Apa yang Bisa Anda Lakukan? |
| :--- | :--- | :--- |
| **1. Antrean** | Putih Netral | Melihat urutan target, cek hitung mundur jeda aman, **Acak Ulang Teks** per kartu, atau klik **Lewati** |
| **2. Sedang Diproses** | Pastel Periwinkle | Memantau *progress bar* langkah demi langkah, **Pause / Resume / Stop**, atau konfirmasi klik manual |
| **3. Selesai / Hasil** | Mint / Peach / Rose | Membuka link hasil postingan, melihat grup yang di-skip otomatis, atau klik **Ulangi Card Ini** khusus yang gagal |

---

## Fitur Unggulan (Klik untuk Membuka Detail)

<details open>
<summary><b>1. Dua Mode Kendali: Auto-Fill Aman vs Full Auto-Post</b></summary>
<br>

Anda bebas memilih gaya kerja sesuai kondisi akun Facebook Anda:
* **Mode Auto-Fill (Paling Aman untuk Akun Baru):** Robot membuka halaman, mengunggah semua foto, memilih kategori & kondisi, serta mengisi judul, harga, lokasi, dan deskripsi secara otomatis — lalu **berhenti tepat di tombol *Terbitkan/Posting*** agar Anda tinggal mengecek 2 detik dan menekan klik terakhir sendiri.
* **Mode Full Auto-Post:** Robot mengeksekusi seluruh tahapan hingga klik *Terbitkan/Posting* secara otomatis dengan jeda acak manusiawi.
</details>

<details>
<summary><b>2. Tiga Jalur Target: Marketplace, Grup, atau Kombinasi Anti-Dobel</b></summary>
<br>

* **Marketplace Utama (`/marketplace/create/item`):** Mengisi foto, judul, harga, kategori *autocomplete*, 4 pilihan kondisi (*Baru* / *Bekas*), deskripsi, lokasi, dan mencentang otomatis grup jual-beli relevan di menu *"Tawarkan di lebih banyak tempat"*.
* **Auto-Post Grup Pintar:** Otomatis mendeteksi apakah target adalah **Grup Diskusi Biasa** (*"Tulis sesuatu..."*) atau **Grup Jual-Beli** (*"Jual Sesuatu"*).
* **Smart Dedup:** Jika suatu grup sudah ikut ter-centang saat *cross-post* dari Marketplace, kartu grup tersebut di antrean akan **di-skip otomatis** supaya tidak terjadi *double-post* di grup yang sama!
</details>

<details>
<summary><b>3. Scraper Grup 2-Mode (Grup Saya & Cari Grup Baru) + Preset</b></summary>
<br>

* **Tab Tarik Grup Saya (*Joined*):** Melakukan *smart auto-scroll* sampai seluruh grup yang sudah Anda ikuti terambil bersih tanpa teks sampah notifikasi.
* **Tab Cari Grup Baru (*Discover Unjoined*):** Mencari kandidat grup publik maupun privat berdasarkan kata kunci pencarian (meskipun Anda belum bergabung), lengkap dengan tombol **1-Klik Buka & Gabung** di Chrome.
* **Tab Paste Link Manual & Preset:** Tempel daftar link grup manual dan langsung simpan menjadi **Preset Kategori** (misal: *Grup Gresik*, *Grup Elektronik*), lengkap dengan fitur *Export `.txt`*, *Blacklist*, dan *Clear Hasil Scrape*.
</details>

<details>
<summary><b>4. Katalog Produk Multi-Foto & Mesin Nested Spintax</b></summary>
<br>

Simpan produk beserta fotonya cukup **1 kali** di Katalog. Saat diposting ke 20 grup berbeda, mesin Spintax akan mengacak susunan kalimat sehingga **setiap grup menerima teks yang unik**.

Contoh penulisan di Katalog:
```text
{Jual cepat|Lepas santai} {judul} kondisi {kondisi} mulus terawat.
Harga {harga} {nego tipis|bisa nego halus}, siap COD area {lokasi}.
```
Variabel `{judul}`, `{harga}`, `{kondisi}`, dan `{lokasi}` akan terisi otomatis dari data produk Anda!
</details>

<details>
<summary><b>5. Multi-Akun Chrome & Pengaman Ritme Manusiawi</b></summary>
<br>

* **Multi-Profil Akun:** Buat banyak profil akun Facebook (`Akun Utama`, `Akun Toko 2`, dst.) tanpa harus keluar-masuk sesi.
* **Random Delay (*Jitter*):** Jeda antar grup dipilih acak dalam rentang detik (misal `55–110 detik`), bukan angka kaku.
* **Cooling Break:** Istirahat otomatis beberapa menit setiap selesai memproses sejumlah kartu tertentu.
* **Cooldown Anti-Sundul:** Mencegah memposting ulang produk yang sama ke grup yang sama sebelum batas jam *cooldown* lewat.
</details>

---

## Cara Instalasi & Menjalankan (3 Langkah Mudah)

### Prasyarat
1. Sudah terinstal **[Node.js](https://nodejs.org/)** (versi 20 ke atas).
2. Sudah terinstal browser **Google Chrome** di PC/Laptop.

### Langkah Menjalankan

**Cara Paling Cepat (Khusus Windows):**
1. Download atau `git clone` repositori ini:
   ```bash
   git clone https://github.com/ardianrifendy/robot-fesnuk.git
   cd robot-fesnuk
   ```
2. Klik 2x file **`MULAI_BOT.bat`** *(paket akan terinstal otomatis saat pertama kali dijalankan, lalu browser langsung membuka Dashboard)*.

**Atau Lewat Terminal (Windows / macOS / Linux):**
```bash
npm install
npm start
```
Buka **`http://localhost:3000`** di browser Anda.

---

## Panduan Pemakaian Pertama Kali

1. **Hubungkan Akun (Tahap 1):** Klik tombol **Buka Chrome & Login** pada *Akun Utama*. Jendela Chrome akan terbuka — silakan login ke Facebook seperti biasa, lalu klik **Cek Ulang Sesi** hingga berstatus hijau **Aktif**.
2. **Isi Katalog Produk:** Buka menu **Katalog Produk** → **Tambah Produk**. Masukkan foto, harga, kategori, kondisi, lokasi, dan teks Spintax.
3. **Siapkan Grup Target:** Buka menu **Manajemen Grup** → tarik grup yang sudah diikuti lewat **Tarik Grup Saya**, cari grup baru, atau tempel link manual lalu simpan sebagai **Preset**.
4. **Jalankan Eksekusi:** Kembali ke menu **Mulai Posting**, pilih Akun → Produk → Target & Mode → klik **Susun Kartu ke Papan Eksekusi** → klik **Mulai Jalankan**!

> [!TIP]
> **Tips Keamanan Akun:** Untuk pemakaian pertama pada akun yang jarang memposting massal, gunakan **Mode Auto-Fill** pada 3–5 postingan awal dan biarkan pengaturan *Cooling Break* tetap aktif di menu **Riwayat & Setelan**.

---

## Struktur Proyek

```text
robot-fesnuk/
├── MULAI_BOT.bat          # Peluncur 1-klik untuk pengguna Windows
├── server.js              # Server Express + REST API + Socket.io real-time
├── src/
│   ├── auth.js            # Verifikasi sesi & pengambilan profil Facebook
│   ├── browser.js         # Pengelola sesi persistent Chrome multi-akun
│   ├── selectors.js       # Kamus selector Playwright (Indonesia & Inggris)
│   ├── scraper.js         # Smart scraper (Grup diikuti & Pencarian grup baru)
│   ├── marketplace.js     # Otomasi form Buat Tawaran Baru Marketplace + Cross-Post
│   ├── groupPoster.js     # Otomasi Grup Diskusi Biasa & Grup Jual-Beli
│   ├── queueRunner.js     # Mesin antrean Kanban Card-by-Card, Pause/Stop, Retry
│   ├── spintax.js         # Mesin nested Spintax & variabel produk
│   └── storage.js         # Penyimpanan lokal JSON di folder data/ (gitignored)
├── public/
│   ├── index.html         # Antarmuka Web Dashboard Material Design 3 Pastel
│   ├── css/theme.css      # Sistem desain pastel, komponen kustom & View Transitions
│   └── js/app.js          # Controller Wizard, Kanban real-time, & CRUD Katalog/Grup
└── tests/
    └── studio.test.js     # Pengujian otomatis Spintax, Storage, & Queue Runner
```

---

## Pertanyaan Umum (FAQ)

<details>
<summary><b>Apakah data login Facebook dan foto produk saya ikut ter-upload ke GitHub?</b></summary>
<br>

**Tidak.** Seluruh sesi Chrome, katalog foto produk, daftar grup, dan riwayat disimpan di dalam folder lokal `data/` yang sudah dikecualikan di `.gitignore`.
</details>

<details>
<summary><b>Bagaimana jika ada 1 kartu grup yang gagal karena koneksi lambat?</b></summary>
<br>

Kartu tersebut akan masuk ke kolom kanan (**3. Selesai / Hasil**) dengan warna merah muda (*Gagal*). Anda cukup menekan tombol **Ulangi Card Ini** pada kartu tersebut tanpa perlu mengulang grup lain yang sudah berhasil!
</details>

<details>
<summary><b>Bagaimana cara menjalankan pengujian kode (unit test)?</b></summary>
<br>

Jalankan perintah `npm test` di terminal. Pengujian berjalan di direktori sementara terisolasi sehingga tidak akan menyentuh data katalog atau grup asli Anda.
</details>
