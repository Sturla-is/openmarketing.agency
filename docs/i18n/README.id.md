<p align="center">
  <a href="../../README.md">🇺🇸 EN</a> ·
  <a href="README.zh-CN.md">🇨🇳 简中</a> ·
  <a href="README.ja.md">🇯🇵 日本語</a> ·
  <a href="README.ko.md">🇰🇷 한국어</a> ·
  <a href="README.fr.md">🇫🇷 FR</a> ·
  <a href="README.pt-BR.md">🇧🇷 PT-BR</a> ·
  <a href="README.tr.md">🇹🇷 TR</a> ·
  <a href="README.id.md"><b>🇮🇩 ID</b></a> ·
  <a href="README.es.md">🇪🇸 ES</a> ·
  <a href="README.ar-EG.md">🇪🇬 العربية</a>
</p>

<p align="center">
  <img src="../assets/readme/banner.webp" alt="OMA: pemasaran dengan autopilot. Agensi pemasaran open source yang berjalan di server Anda" width="100%">
</p>

<h1 align="center">Open Marketing Agency</h1>

<p align="center">
  Agensi pemasaran open source yang berjalan di server Anda sendiri.<br>
  Berikan situs web Anda. OMA merencanakan dan menjalankan kampanye pemasaran Anda, lalu menunjukkan hasilnya.
</p>

<p align="center">
  <a href="#-mulai-cepat"><b>Mulai cepat</b></a> ·
  <a href="#-lihat-oma-bekerja">Tampilan</a> ·
  <a href="#-apa-saja-yang-bisa-dijalankan">Kampanye</a> ·
  <a href="#-autopilot-sesuai-keinginan-anda">Autopilot</a> ·
  <a href="#-aplikasi-yang-di-host-untuk-anda">Aplikasi</a> ·
  <a href="#-cara-oma-dibangun">Cara OMA dibangun</a> ·
  <a href="../self-hosting.md">Panduan self-hosting</a>
</p>

<p align="center">
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-276392?style=flat-square" alt="Lisensi: Apache 2.0"></a>
  <a href="https://github.com/useoma/openmarketing.agency/releases"><img src="https://img.shields.io/github/v/release/useoma/openmarketing.agency?filter=v*&style=flat-square&color=59b7d0&label=release" alt="Rilis terbaru"></a>
  <img src="https://img.shields.io/badge/self--hosted-yes-009c3e?style=flat-square" alt="Self-hosted">
  <img src="https://img.shields.io/badge/model-bring%20your%20own-a37605?style=flat-square" alt="Gunakan model Anda sendiri">
</p>

https://github.com/user-attachments/assets/4c27ffd6-4523-4345-b34a-5c413ff903d5

> [!NOTE]
> Open Marketing Agency sedang aktif dikembangkan. Fitur dan langkah penyiapan dapat berubah antarrilis.

<br>

## 💡 Mengapa kami membuat Open Marketing Agency

Membangun produk dan memasarkannya adalah dua pekerjaan penuh waktu. Kebanyakan tim kecil dan solopreneur hanya punya waktu dan sumber daya untuk yang pertama.

Pilihan yang biasa tidak cocok untuk kami. Agensi itu mahal, dan Anda tidak bisa melihat cara kerjanya. Alat pemasaran membantu Anda menulis postingan saat diminta, tetapi Anda tetap harus memutuskan apa yang ditulis, di mana mempostingnya, kapan mempostingnya, dan apakah hasilnya berhasil.

Kami menginginkan perangkat lunak yang mengerjakan semuanya: mempelajari pasar, menyusun rencana, membuat konten, menerbitkannya, menjawab balasan, dan mengukur hasilnya. Manusia cukup mengambil keputusan yang memang memerlukan manusia, seperti persetujuan, login, atau pembayaran.

Kami juga ingin perangkat lunak ini terbuka. Setiap jenis kampanye adalah play tertulis yang bisa Anda baca dan ubah. OMA berjalan di server Anda sendiri, dengan kunci model Anda sendiri, dan data Anda tetap di sana.

<br>

## 🤝 Bagaimana OMA membantu

Anda memberikan situs web atau repo GitHub Anda kepada OMA. OMA mempelajari produk Anda, pasar Anda, dan tempat-tempat para pembeli Anda berdiskusi. Lalu OMA mengusulkan rencana dan, setelah Anda mengonfirmasinya, menjalankan pekerjaan itu sebagai kampanye:

- artikel yang mendatangkan trafik pencarian, dan perbaikan untuk halaman yang tidak bisa dibaca mesin pencari
- postingan di LinkedIn dan X dari materi mingguan Anda sendiri
- jawaban untuk orang yang mencari produk seperti milik Anda
- peluncuran di Product Hunt dan pendaftaran di direktori gratis
- tutorial bernarasi tentang produk Anda

Anda tidak perlu pengalaman pemasaran untuk menggunakannya. OMA menjelaskan rencananya dengan kata-kata sederhana, hanya menanyakan hal yang tidak bisa dilakukannya sendiri, dan melaporkan apa yang dilakukan setiap kampanye serta apa yang berubah.

<br>

## 🧭 Cara kerjanya

<table>
  <tr>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/bottle.webp" height="88" alt=""><br><b>1. Tempel tautan</b><br><sub>Situs web atau repo GitHub Anda</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/spyglass.webp" height="88" alt=""><br><b>2. Riset</b><br><sub>Merek, pasar, pembeli, dan saluran</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/playbook.webp" height="88" alt=""><br><b>3. Rencana</b><br><sub>Playbook dan draf kampanye untuk Anda konfirmasi</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/campaigns.webp" height="88" alt=""><br><b>4. Pelaksanaan</b><br><sub>Artikel, postingan, video, carousel, tutorial, peluncuran, pendaftaran direktori, jawaban untuk pembeli, newsletter, dan perbaikan SEO, semuanya dikerjakan untuk Anda</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/posts.webp" height="88" alt=""><br><b>5. Pengukuran</b><br><sub>Hasil dibaca, dan rencana disesuaikan</sub></td>
  </tr>
</table>

<br>

## 👀 Lihat OMA bekerja

OMA sendiri yang mengerjakan pemasarannya. OMA meneliti pasar Anda, merencanakan kampanye, menulis artikel dan postingan, membuat video, carousel, dan tutorial, menjalankan peluncuran, mendaftarkan Anda di direktori, menjawab pembeli, mengirim newsletter, memperbaiki SEO Anda, dan mengukur apa yang berhasil. Anda hanya mengambil keputusan.

<table>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/05-paste-your-website.webp" width="100%" alt="Tempel situs web Anda"><br><sub><b>Tempel situs web Anda</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/08-it-writes-your-marketing-plan.webp" width="100%" alt="OMA menulis rencana pemasaran Anda"><br><sub><b>OMA menulis rencana pemasaran Anda</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/09-pick-a-campaign.webp" width="100%" alt="Pilih kampanye"><br><sub><b>Pilih kampanye</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/19-each-one-has-its-own-team.webp" width="100%" alt="Setiap kampanye punya timnya sendiri"><br><sub><b>Setiap kampanye punya timnya sendiri</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/20-what-the-agents-made.webp" width="100%" alt="Yang dibuat para agen"><br><sub><b>Yang dibuat para agen</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/22-every-draft-waits-for-your-ok.webp" width="100%" alt="Setiap draf menunggu persetujuan Anda"><br><sub><b>Setiap draf menunggu persetujuan Anda</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/32-your-whole-week-planned.webp" width="100%" alt="Seluruh minggu Anda, terencana"><br><sub><b>Seluruh minggu Anda, terencana</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/34-ask-for-a-change.webp" width="100%" alt="Minta perubahan"><br><sub><b>Minta perubahan</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/39-it-measures.webp" width="100%" alt="OMA mengukur hasilnya"><br><sub><b>OMA mengukur hasilnya</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/41-it-learns-and-changes-its-plan.webp" width="100%" alt="OMA belajar dan mengubah rencananya"><br><sub><b>OMA belajar dan mengubah rencananya</b></sub></td>
  </tr>
</table>

<br>

## 🎯 Apa saja yang bisa dijalankan

Setiap jenis kampanye adalah sebuah **play**: rutinitas teruji dengan peran, jadwal, batasan, dan ukurannya sendiri. OMA memilih play yang cocok untuk bisnis Anda, dan Anda bisa meminta play mana pun.

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>📝 Artikel blog untuk pencarian</h3>
      <sub><code>seo-blog-engine</code></sub><br><br>
      OMA memilih artikel berikutnya dari data pencarian dan pertanyaan yang diajukan pembeli: artikel baru, perbandingan yang adil, atau pembaruan postingan lama. OMA memeriksa fakta dalam artikel yang sudah terbit dan memperbarui artikelnya saat fakta itu berubah.<br><br>
      <sub><b>Terbit di</b> WordPress, Ghost, atau Webflow · <b>Mengukur</b> klik non-merek dan pendaftaran</sub>
    </td>
    <td width="50%" valign="top">
      <h3>🛠️ Perbaikan SEO teknis</h3>
      <sub><code>technical-seo-sweep</code></sub><br><br>
      OMA membaca situs Anda setiap hari, seperti cara mesin pencari dan crawler AI membacanya, dan menyimpan satu daftar masalah. OMA memperbaiki setiap penyebab di sumbernya: lewat pull request, pengaturan di alat yang terhubung, atau langkah-langkah persis untuk Anda. Perbaikan baru dihitung jika halaman yang tayang sudah benar dan Google sependapat.<br><br>
      <sub><b>Pull request</b> Anda yang melakukan merge</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🎙️ Postingan founder di LinkedIn dan X</h3>
      <sub><code>founder-posts</code></sub><br><br>
      Materi mingguan Anda, seperti rilis, angka, cerita, atau opini, menjadi postingan dengan gaya bahasa Anda sendiri. OMA menjawab komentar pada jam-jam pertama dan meneruskan calon pelanggan kepada Anda.<br><br>
      <sub><b>Mengukur</b> pendaftaran setiap minggu</sub>
    </td>
    <td width="50%" valign="top">
      <h3>👂 Jawaban di tempat pembeli bertanya</h3>
      <sub><code>buying-intent-listening</code></sub><br><br>
      OMA menemukan thread baru tempat orang mencari produk seperti milik Anda, lalu menulis jawaban yang mengutamakan bantuan. OMA menyebut produk Anda hanya di tempat yang diizinkan komunitasnya. Jika tidak ada API untuk memposting, Anda memposting jawaban yang sudah jadi dari akun Anda sendiri.<br><br>
      <sub><b>Situs</b> Reddit, Hacker News, X, Threads, Stack Exchange, grup Facebook publik</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🚀 Peluncuran di Product Hunt</h3>
      <sub><code>product-hunt-launch</code></sub><br><br>
      Rencana peluncuran yang disesuaikan dengan ukuran akun dan jangkauan Anda. OMA membuat halaman, galeri, dan film peluncuran dari tangkapan asli produk Anda, menaruh film itu di saluran YouTube Anda, menyusun draf komentar pertama Anda, mengirim email ke daftar Anda, dan menyiapkan balasan untuk setiap komentar agar Anda posting.<br><br>
      <sub><b>Situs peluncuran gratis lainnya</b> TinyLaunch, DevHunt, Peerlist, Fazier, Toolfound, dan lainnya</sub>
    </td>
    <td width="50%" valign="top">
      <h3>📇 Pendaftaran di direktori</h3>
      <sub><code>directory-listings</code></sub><br><br>
      OMA mendaftarkan produk Anda di direktori gratis yang sesuai, mulai dari Domain Rating tertinggi. OMA menulis setiap formulir dengan kata-kata baru, menangani pembuatan akun, konfirmasi email, dan CAPTCHA, serta memeriksa setiap minggu bahwa setiap entri tayang dan menautkan kembali ke situs Anda.<br><br>
      <sub><b>Laju</b> lima entri pada hari pertama, lalu tiga per hari</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🎬 Tutorial produk</h3>
      <sub><code>tutorials</code></sub><br><br>
      OMA menemukan tugas-tugas yang ditanyakan orang cara mengerjakannya, lalu merekam tutorial bernarasi dari aplikasi asli Anda untuk masing-masing tugas. Saat tampilan layar Anda berubah, OMA merekam ulang tutorialnya.<br><br>
      <sub><b>Format</b> video YouTube, Short vertikal, slide, dan panduan tertulis</sub>
    </td>
    <td width="50%" valign="top">
      <h3>📸 Media sosial untuk produk dan layanan</h3>
      <sub><code>product-social</code></sub><br><br>
      Untuk produk, aplikasi, atau layanan. OMA mengubah foto, berkas, layar, dan klip ponsel Anda sendiri, serta gambar yang dibuatnya, menjadi video, carousel, dan gambar untuk Instagram, TikTok, dan YouTube. Setiap video berbeda jenisnya dari yang sebelumnya, memakai musik berlisensi, dan dicocokkan dengan gambar Anda sendiri sebelum Anda melihatnya.<br><br>
      <sub><b>Format</b> Reels, Shorts, video TikTok, video 16:9, carousel, dan gambar tunggal</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <h3>🧪 Kampanye khusus</h3>
      <sub>dirancang untuk bisnis Anda</sub><br><br>
      Jelaskan kebutuhan Anda di chat. OMA merancang kampanye dari katalog ide pemasarannya, dan memakai play di atas sebagai referensi.<br><br>
      <sub><b>Dalam pengembangan</b> postingan untuk semua jejaring sosial, newsletter, visibilitas di jawaban AI, seri video pendek</sub>
    </td>
  </tr>
</table>

<br>

## 🛫 Autopilot sesuai keinginan Anda

<img src="../../oma-console/public/design-system/objects/wheel.webp" height="96" align="right" alt="">

Setiap kampanye punya satu pengaturan untuk menentukan apa yang menunggu Anda. Setel ke **Yolo**, dan kampanye berjalan sepenuhnya dengan autopilot. Anda bisa mengubah pengaturan ini kapan saja.

| Mode | Yang terjadi |
|---|---|
| **Approve** (setujui) | Mode bawaan. Agen membuat draf setiap postingan, email, atau halaman, dan Anda meninjaunya sebelum diterbitkan atau dikirim. Aktifkan **Send replies without review** (kirim balasan tanpa tinjauan) agar balasan terkirim dengan sendirinya. |
| **Control** (kendalikan) | Hanya yang Anda setujui yang diterbitkan atau dikirim. Pekerjaan terjadwal dijeda. |
| **Yolo** (sepenuhnya otomatis) | Draf baru disetujui dengan sendirinya. Anda bisa melihat semuanya di Calendar (kalender). |

Beberapa hal menunggu Anda di semua mode: peluncuran produk, ketentuan direktori, dan pull request di situs Anda.

Konsol menunjukkan apa yang dilakukan setiap kampanye:

- **Approvals** (persetujuan) menampilkan setiap draf seperti tampilannya nanti di jejaring sosial. Jika Anda melewati sebuah draf, Anda bisa menyebutkan alasannya, dan OMA memakai alasan itu untuk draf berikutnya.
- **Calendar** (kalender) menampilkan setiap postingan pada hari tayangnya.
- **History** (riwayat) menyimpan semua yang sudah diterbitkan atau dikirim, dan jawaban yang diberikan orang.
- **Results** (hasil) menunjukkan apa yang dilakukan OMA dan apa yang berubah, hingga 90 hari ke belakang.
- **Pull request** di situs Anda tidak pernah di-merge oleh OMA. Hanya Anda yang melakukan merge.

<br>

## 💬 Bicara dengan OMA

<img src="../../oma-console/public/design-system/objects/ask-oma.webp" height="80" align="right" alt="">

Halaman utama adalah chat dengan OMA. Anda bisa meminta perubahan dengan kata-kata sederhana, misalnya *“Kurangi posting di X”* atau *“Tulis tentang harga baru kami”*. OMA memperbarui kampanye dan memberi tahu apa yang diubahnya.

Anda juga bisa bicara dengan OMA dari **WhatsApp**, **Telegram**, **Discord**, atau **Slack**. OMA meminta persetujuan Anda di sana saat ada yang memerlukannya.

<br>

## 📦 Aplikasi yang di-host untuk Anda

OMA bisa memasang aplikasi open source berikut di server Anda, menghubungkannya ke kampanye Anda, dan menggunakannya. Saat sebuah rencana membutuhkan saluran yang belum Anda miliki, seperti blog atau newsletter, OMA menyarankan aplikasi yang cocok dan menjelaskan alasannya.

<table>
  <tr>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/wordpress.png" width="72" alt="Logo WordPress"><br>
      <b>WordPress</b><br>
      <sub>Situs web dan blog</sub>
      <p align="left">Dimulai dengan landing page yang memakai warna, font, dan logo merek Anda. OMA menerbitkan artikel Anda di sini.</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/ghost.png" width="72" alt="Logo Ghost"><br>
      <b>Ghost</b><br>
      <sub>Blog dengan anggota dan newsletter</sub>
      <p align="left">Alternatif untuk WordPress. OMA menerbitkan lewat integrasi Ghost miliknya sendiri.</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/listmonk.png" width="72" alt="Logo Listmonk"><br>
      <b>Listmonk</b><br>
      <sub>Newsletter dan milis</sub>
      <p align="left">OMA mengirim newsletter yang sudah disetujui dan menghitung pelanggannya. Anda menambahkan penyedia email satu kali saja.</p>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/umami.png" width="72" alt="Logo Umami"><br>
      <b>Umami</b><br>
      <sub>Analitik situs web</sub>
      <p align="left">Analitik yang menghargai privasi untuk situs yang belum memilikinya: kunjungan, halaman, dan asal pengunjung.</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/shlink.png" width="72" alt="Logo Shlink"><br>
      <b>Shlink</b><br>
      <sub>Tautan pendek dengan hitungan klik</sub>
      <p align="left">OMA bisa memakai tautan pendek di postingan yang dibagikannya, untuk menghitung klik yang dihasilkan setiap postingan.</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/openscreen.png" width="72" alt="Logo OpenScreen"><br>
      <b>OpenScreen</b><br>
      <sub>Video demo produk</sub>
      <p align="left">OMA merekam aplikasi web Anda dengan gerakan kursor, zoom, dan anotasi, untuk demo produk dan film peluncuran.</p>
    </td>
  </tr>
</table>

- **Pasang** dari halaman **Apps** (aplikasi) di Konsol, atau dengan `oma apps install wordpress`. Listmonk juga bisa terpasang sendiri saat kampanye membutuhkan milis.
- **Versi yang dikunci.** Versi setiap aplikasi ditetapkan di katalog, dan pemeriksaan dijalankan setelah setiap pemasangan.
- **Domain Anda sendiri**, misalnya `blog.example.com`.
- **Cadangan** data aplikasi dengan `oma apps backup`.
- **Mulai ulang.** Aplikasi menyala kembali bersama OMA setelah server di-reboot, dan Docker memulai ulang aplikasi yang crash. Jika sebuah aplikasi terus gagal, OMA membuka insiden; agen Maintenance (pemeliharaan) yang opsional bisa mencoba memperbaikinya.

Jika Anda sudah punya blog atau newsletter, hubungkan di **Setup → Connections** (penyiapan → koneksi) pada kampanye, dan OMA akan menggunakannya.

<br>

## 🔌 Model dan alat

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>🧠 Model apa pun</h3>
      Gunakan kunci Anda sendiri: OpenRouter, endpoint apa pun yang kompatibel dengan OpenAI, atau penyedia lain yang didukung OMA. Pakai satu model untuk semua kampanye, atau model yang berbeda untuk tiap kampanye.
    </td>
    <td width="33%" valign="top">
      <h3>🔗 Lebih dari 1.000 aplikasi</h3>
      Hubungkan Gmail, Search Console, LinkedIn, X, Reddit, YouTube, dan lainnya lewat Composio. Anda juga bisa menambahkan server MCP Anda sendiri.
    </td>
    <td width="33%" valign="top">
      <h3>🌐 Browser sungguhan</h3>
      Untuk situs tanpa API, OMA bisa memakai browser lengkap (Camofox, opsional) untuk login, mengisi formulir, dan membaca halaman.
    </td>
  </tr>
</table>

OMA tidak menghubungkan alat dengan sendirinya. Jika sebuah akun sudah terhubung di kampanye lain, OMA menawarkan untuk memakainya kembali, dan Anda yang mengonfirmasi.

<br>

## 🔧 Cara OMA dibangun

Setiap kampanye berjalan sebagai tim kecil agen AI. Setiap agen punya peran, serta pengaturan model, alat, dan skill sendiri. Ketua tim membagi pekerjaan menjadi kartu di papan tugas kampanye, dan para spesialis mengerjakan kartu-kartu itu. Seorang analis membaca angka kampanye setiap enam jam.

<p align="center">
  <img src="../assets/readme/agents/blob.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/stone.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/cloud.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/ball.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/clover.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/flower.webp" width="64" alt="">
</p>

**Alur sebuah pekerjaan**

1. **Anda** meminta sesuatu di Konsol atau aplikasi chat: WhatsApp, Telegram, Discord, atau Slack.
2. **Konsol** meneruskannya ke **OMA Agent** lewat Workspace API.
3. **Ketua tim** menaruh kartu di papan tugas kampanye. Para **spesialis** mengerjakannya dengan **model** dan **alat** Anda: Composio, MCP, aplikasi yang di-host, dan browser.
4. Setiap draf adalah sebuah **publikasi** (publication) dengan satu revisi, dan **Anda yang menyetujuinya**.
5. Penerbit (publisher) memposting persis revisi itu ke **saluran Anda** dan menyimpan URL-nya.

| Bagian | Fungsinya |
|---|---|
| **Konsol (Console)** | Aplikasi Next.js di Docker, pada port 3000: chat, persetujuan, kalender, hasil. Konsol hanya menyimpan data akun di SQLite. Konsol tidak memiliki soket Docker maupun kunci model. |
| **OMA Agent** | Dibangun di atas [Hermes Agent](https://github.com/NousResearch/hermes-agent). Berjalan sebagai proses native di bawah supervisor CLI `oma`, dengan satu profil per peran. |
| **Workspace API** | API privat di loopback. Menyimpan merek, playbook, kampanye, koneksi alat, dan persetujuan. |
| **Play** | Berkas YAML dan Markdown: peran, hasil kerja, jadwal, dan batasan setiap jenis kampanye. Setiap play mengunci versi skill konten yang dipakainya. |
| **Publikasi (Publication)** | Setiap postingan, email, atau halaman adalah catatan dengan revisi. Persetujuan berlaku untuk revisi persis yang Anda lihat. Setelah terbit, penerbit membaca kembali item itu dan menyimpan URL-nya. |
| **Aplikasi** | `oma apps` memasang aplikasi dengan versi yang dikunci di belakang ingress Traefik. Hanya host yang menyentuh Docker. |
| **Data** | Semuanya ada di folder `.oma/` pada instalasi Anda: status agen, kampanye dalam bentuk YAML, basis data Konsol, dan data aplikasi. |

Kualitas pekerjaan berasal dari metode tertulis di dalam agen:

- **Lebih dari 30 skill konten.** Setiap skill membuat satu jenis aset, seperti artikel, carousel LinkedIn, thread X, film peluncuran, tutorial layar, video pendek, atau visual media sosial. Setiap skill punya contoh jadi dan pemeriksaan yang harus dilalui setiap draf.
- **Aturan platform untuk 25 saluran.** Batasan, format, dan aturan komunitas, dari LinkedIn dan Reddit hingga Product Hunt dan YouTube.
- **Merek Anda di setiap aset.** OMA menyimpan fakta, gaya bahasa, palet warna, logo, tangkapan layar, dan font merek Anda di satu tempat, dan memakainya untuk setiap aset.
- **Referensi pemasaran.** Pustaka untuk SEO, iklan, cold email, optimasi toko aplikasi, churn, media sosial, dan lainnya.

Untuk alur lengkapnya, lihat [panduan arsitektur](../architecture.md).

<br>

## 🔒 Data Anda tetap milik Anda

<img src="../../oma-console/public/design-system/objects/lighthouse.webp" height="96" align="right" alt="">

- **Self-hosted.** OMA berjalan di server Anda. Merek, kampanye, dan draf Anda tetap berada di folder instalasi Anda.
- **Kunci Anda.** Kunci model dan alat disimpan di berkas kredensial profil agen. Aplikasi web tidak menyimpannya.
- **Open source.** OMA berlisensi Apache 2.0.

<br>

## ⚡ Mulai cepat

Anda memerlukan mesin Linux atau macOS (amd64 atau arm64) dengan **Docker Engine 28 atau yang lebih baru** dan **Compose v2**, ruang disk kosong minimal 13 GB, serta kunci API untuk sebuah model.

### 1. Dapatkan OMA CLI

Gunakan salah satu cara berikut. Semuanya memasang biner `oma` yang sama.

**Dari npm.** Perintah `oma` yang dipasang dengan cara ini adalah peluncur Node.js kecil, jadi npm, pnpm, Yarn, dan Bun semuanya memerlukan Node.js 18 atau yang lebih baru di `PATH`. Deno tidak memerlukan Node.js.

npm

```sh
npm install -g openmarketing.agency
```

pnpm

```sh
pnpm add -g openmarketing.agency
```

Yarn 1 (classic)

```sh
yarn global add openmarketing.agency
```

Bun

```sh
bun add -g openmarketing.agency
```

Deno

```sh
deno install -g -A -n oma npm:openmarketing.agency
```

**Dari PyPI.**

pipx

```sh
pipx install openmarketing.agency
```

uv

```sh
uv tool install openmarketing.agency
```

pip, di dalam lingkungan virtual

```sh
pip install openmarketing.agency
```

**Sebagai unduhan mandiri.** Pilih versi terbaru untuk platform Anda dari [indeks rilis](../../oma-cli/README.md#install-and-manage), unduh arsip untuk OS Anda beserta `SHA256SUMS`-nya, periksa checksum-nya, ekstrak, lalu jalankan:

```sh
./oma cli install
```

<details>
<summary>Jika pemasangan gagal atau <code>oma</code> tidak ditemukan</summary>

- **npm sebagai pengguna non-admin** gagal dengan `EACCES`, karena npm menulis ke `/usr/local`. Jangan gunakan `sudo`. Atur prefiks pengguna dengan `npm config set prefix ~/.npm-global` dan tambahkan `~/.npm-global/bin` ke `PATH`. Di Debian dan Ubuntu, paket `nodejs` tidak menyertakan npm; pasang juga paket `npm`.
- **Yarn 1:** tambahkan folder yang ditampilkan `yarn global bin` ke `PATH`.
- **pnpm dan Bun** menambahkan foldernya ke `PATH` hanya di `~/.bashrc`. Buka shell baru. Untuk shell login dan skrip, tambahkan baris yang sama ke `~/.profile`.
- **Rilis yang berumur kurang dari sehari:** pnpm 11 ke atas, dan Deno versi baru, melewati versi npm yang diterbitkan dalam 24 jam terakhir. Dalam hal ini pnpm memasang rilis sebelumnya; untuk mendapatkan yang baru, sebutkan versinya: `pnpm add -g openmarketing.agency@X.Y.Z`. Deno berhenti dengan galat; tambahkan `--minimum-dependency-age=0` ke perintah `deno install`.
- **Deno:** pertahankan `deno` di `PATH`. Perintah `oma` menjalankannya setiap kali.
- **pip:** `oma` ada di `PATH` hanya selama lingkungan virtual aktif. Tambahkan folder `bin` lingkungan itu ke `PATH`, atau gunakan pipx atau uv. Di Debian dan Ubuntu, `python3 -m venv` memerlukan paket `python3-venv`.
- **pipx dan unduhan mandiri:** setelah `pipx ensurepath` atau `./oma cli install`, buka shell login baru agar `~/.local/bin` ada di `PATH`.
- **Indeks rilis:** `versions` mencantumkan rilis untuk semua platform, dan `versionsByPlatform` mencantumkan rilis yang diterbitkan hanya untuk sebagian platform. Ambil versi terbaru dari salah satu daftar yang mencakup platform Anda. Setelah Anda punya CLI, `oma cli versions` menampilkan daftar gabungannya.

</details>

### 2. Pasang dan jalankan OMA

Di folder tersendiri:

```sh
mkdir -p ~/oma && cd ~/oma
oma install
oma start
```

`oma install` mengunduh bundel stack sekitar 2 GiB, mengekstrak Agent ke folder ini, dan memuat image Konsol ke Docker. Sediakan minimal 10 GB ruang kosong untuk itu.

### 3. Buka Konsol

Buka **http://localhost:3000**:

1. Buat akun Anda. Kata sandi harus minimal 10 karakter dan maksimal 72 byte, dengan satu huruf besar, satu huruf kecil, satu angka, dan satu simbol. Anda juga bisa membuat akun dari host dengan `oma register --email you@example.com` ([mode hosting](../hosting-modes.md)).
2. Siapkan agen: penyedia model, model, dan kunci API Anda.
3. Tempel situs web atau repo GitHub Anda. OMA memulai risetnya.
4. Tinjau rencananya dan konfirmasikan.

> [!IMPORTANT]
> Akses Docker adalah akses root di host. Jalankan OMA dengan [akun khusus](../../oma-cli/README.md#run-oma-under-a-dedicated-account), bukan login harian Anda.

Untuk memperbarui perintah `oma`, gunakan manajer paket yang Anda pakai saat memasangnya, misalnya `npm install -g openmarketing.agency@latest` atau `pipx upgrade openmarketing.agency`. `oma cli upgrade` hanya memperbarui unduhan mandiri. Untuk memperbarui OMA itu sendiri, jalankan `oma upgrade` dari folder OMA Anda.

Pengaturan macOS, pembaruan, penggunaan alamat publik, dan langkah membangun dari kode sumber ada di **[panduan self-hosting](../self-hosting.md)**.

<br>

## 📚 Dokumentasi

Dokumentasi lengkapnya adalah situs dokumentasi di [`oma-docs/`](../../oma-docs/): **panduan pengguna** (pemasangan, akses publik, kampanye, aplikasi, setiap perintah dan pengaturan `oma`) dan **panduan kontributor** (kontribusi pertama Anda, cara kerja OMA di dalam, resep, penyiapan lingkungan pengembangan, pengujian, play, dan rilis). Untuk membacanya secara lokal, jalankan `make docs-dev` dan buka http://localhost:3100.

Panduan berikut juga ada di repositori dalam bentuk Markdown:

| Panduan | Isinya |
|---|---|
| [Panduan self-hosting](../self-hosting.md) | Pemasangan, pembaruan, data, mulai otomatis, membangun dari kode sumber |
| [OMA CLI](../../oma-cli/README.md) | Setiap perintah `oma`, rilis, bundel offline |
| [Mode hosting](../hosting-modes.md) | Menaruh Konsol di alamat publik |
| [Ingress](../ingress.md) | Domain untuk aplikasi yang di-host |
| [Arsitektur](../architecture.md) | Bagaimana Konsol, agen, dan papan tugas saling terhubung |
| [Variabel lingkungan](../environment-variables.md) | Semua pengaturan, di satu tempat |
| [Play](../../oma-agent/oma-bundle/skills/oma/oma-campaigns/plays/README.md) | Setiap jenis kampanye, dengan contoh lengkap |

<br>

## 📄 Lisensi

Open Marketing Agency adalah open source di bawah [Lisensi Apache 2.0](../../LICENSE). Beberapa skill bawaan memiliki pemberitahuan lisensinya sendiri.
