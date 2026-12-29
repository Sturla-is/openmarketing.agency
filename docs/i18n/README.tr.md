<p align="center">
  <a href="../../README.md">🇺🇸 EN</a> ·
  <a href="README.zh-CN.md">🇨🇳 简中</a> ·
  <a href="README.ja.md">🇯🇵 日本語</a> ·
  <a href="README.ko.md">🇰🇷 한국어</a> ·
  <a href="README.fr.md">🇫🇷 FR</a> ·
  <a href="README.pt-BR.md">🇧🇷 PT-BR</a> ·
  <a href="README.tr.md"><b>🇹🇷 TR</b></a> ·
  <a href="README.id.md">🇮🇩 ID</a> ·
  <a href="README.es.md">🇪🇸 ES</a> ·
  <a href="README.ar-EG.md">🇪🇬 العربية</a>
</p>

<p align="center">
  <img src="../assets/readme/banner.webp" alt="OMA: otomatik pilotta pazarlama. Kendi sunucunuzda çalışan açık kaynaklı bir pazarlama ajansı" width="100%">
</p>

<h1 align="center">Open Marketing Agency</h1>

<p align="center">
  Kendi sunucunuzda çalışan açık kaynaklı bir pazarlama ajansı.<br>
  Web sitenizi verin. Pazarlama kampanyalarınızı planlar, yürütür ve size sonuçları gösterir.
</p>

<p align="center">
  <a href="#-hızlı-başlangıç"><b>Hızlı başlangıç</b></a> ·
  <a href="#-oma-iş-başında">Ekranlar</a> ·
  <a href="#-neler-yürütebilir">Kampanyalar</a> ·
  <a href="#-otomatik-pilot-sizin-istediğiniz-gibi">Otomatik pilot</a> ·
  <a href="#-sizin-için-barındırdığı-uygulamalar">Uygulamalar</a> ·
  <a href="#-omanın-yapısı">Yapısı</a> ·
  <a href="../self-hosting.md">Kendi sunucunuzda barındırma kılavuzu</a>
</p>

<p align="center">
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-276392?style=flat-square" alt="Lisans: Apache 2.0"></a>
  <a href="https://github.com/useoma/openmarketing.agency/releases"><img src="https://img.shields.io/github/v/release/useoma/openmarketing.agency?filter=v*&style=flat-square&color=59b7d0&label=release" alt="Son sürüm"></a>
  <img src="https://img.shields.io/badge/self--hosted-yes-009c3e?style=flat-square" alt="Kendi sunucunuzda barındırılır">
  <img src="https://img.shields.io/badge/model-bring%20your%20own-a37605?style=flat-square" alt="Kendi modelinizi kullanın">
</p>

https://github.com/user-attachments/assets/4c27ffd6-4523-4345-b34a-5c413ff903d5

> [!NOTE]
> Open Marketing Agency aktif olarak geliştiriliyor. Özellikler ve kurulum adımları sürümler arasında değişebilir.

<br>

## 💡 Open Marketing Agency'yi neden geliştirdik

Bir ürün geliştirmek ve onu pazarlamak, iki ayrı tam zamanlı iştir. Küçük ekiplerin ve tek başına çalışan girişimcilerin çoğunun yalnızca ilkine yetecek zamanı ve kaynağı vardır.

Alışılmış seçenekler bize uymadı. Ajanslar pahalıdır ve işi nasıl yaptıklarını göremezsiniz. Pazarlama araçları, istediğinizde bir gönderi yazmanıza yardım eder; ama ne yazacağınıza, nerede ve ne zaman paylaşacağınıza ve işe yarayıp yaramadığına yine siz karar verirsiniz.

Biz işin tamamını yapan bir yazılım istedik: pazarı inceleyen, plan yapan, içeriği hazırlayan, yayımlayan, gelen yanıtlara cevap veren ve sonucu ölçen bir yazılım. Bir insan yalnızca insan gerektiren kararları vermeli; örneğin bir onay, bir oturum açma ya da bir ödeme.

Ayrıca açık olmasını istedik. Her kampanya türü, okuyup değiştirebileceğiniz yazılı bir play'dir. OMA kendi sunucunuzda, kendi model anahtarınızla çalışır ve verileriniz orada kalır.

<br>

## 🤝 Size nasıl yardımcı olur

OMA'ya web sitenizi veya GitHub deponuzu verirsiniz. OMA ürününüzü, pazarınızı ve alıcılarınızın konuştuğu yerleri inceler. Ardından bir plan önerir ve siz onayladıktan sonra işi kampanyalar hâlinde yürütür:

- arama trafiği getiren yazılar ve arama motorlarının okuyamadığı sayfalar için düzeltmeler
- kendi haftalık malzemenizden LinkedIn ve X gönderileri
- sizinki gibi bir ürün soran kişilere yanıtlar
- bir Product Hunt lansmanı ve ücretsiz dizinlerde kayıtlar
- ürününüz için sesli anlatımlı eğitimler

Kullanmak için pazarlama deneyimine ihtiyacınız yok. OMA planını sade bir dille açıklar, size yalnızca kendisinin yapamadıklarını sorar ve her kampanyanın ne yaptığını ve neyin değiştiğini raporlar.

<br>

## 🧭 Nasıl çalışır

<table>
  <tr>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/bottle.webp" height="88" alt=""><br><b>1. Bağlantı yapıştırın</b><br><sub>Web siteniz veya GitHub deponuz</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/spyglass.webp" height="88" alt=""><br><b>2. Araştırma</b><br><sub>Marka, pazar, alıcılar ve kanallar</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/playbook.webp" height="88" alt=""><br><b>3. Plan</b><br><sub>Onayınıza sunulan bir playbook ve kampanya taslakları</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/campaigns.webp" height="88" alt=""><br><b>4. Çalışma</b><br><sub>Yazılar, sosyal medya gönderileri, videolar, carousel'ler, eğitimler, lansmanlar, dizin kayıtları, alıcılara yanıtlar, bültenler ve SEO düzeltmeleri: hepsi sizin için yapılır</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/posts.webp" height="88" alt=""><br><b>5. Ölçüm</b><br><sub>Sonuçlar okunur ve plan ayarlanır</sub></td>
  </tr>
</table>

<br>

## 👀 OMA iş başında

OMA pazarlama işini kendisi yapar. Pazarınızı araştırır, kampanyaları planlar, yazıları ve sosyal medya gönderilerini yazar, videoları, carousel'leri ve eğitimleri hazırlar, lansmanları yürütür, sizi dizinlere kaydeder, alıcıları yanıtlar, bültenleri gönderir, SEO sorunlarınızı düzeltir ve neyin işe yaradığını ölçer. Siz yalnızca kararları verirsiniz.

<table>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/05-paste-your-website.webp" width="100%" alt="Web sitenizi yapıştırın"><br><sub><b>Web sitenizi yapıştırın</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/08-it-writes-your-marketing-plan.webp" width="100%" alt="Pazarlama planınızı yazar"><br><sub><b>Pazarlama planınızı yazar</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/09-pick-a-campaign.webp" width="100%" alt="Bir kampanya seçin"><br><sub><b>Bir kampanya seçin</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/19-each-one-has-its-own-team.webp" width="100%" alt="Her kampanyanın kendi ekibi vardır"><br><sub><b>Her kampanyanın kendi ekibi vardır</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/20-what-the-agents-made.webp" width="100%" alt="Ajanların hazırladıkları"><br><sub><b>Ajanların hazırladıkları</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/22-every-draft-waits-for-your-ok.webp" width="100%" alt="Her taslak onayınızı bekler"><br><sub><b>Her taslak onayınızı bekler</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/32-your-whole-week-planned.webp" width="100%" alt="Tüm haftanız planlı"><br><sub><b>Tüm haftanız planlı</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/34-ask-for-a-change.webp" width="100%" alt="Değişiklik isteyin"><br><sub><b>Değişiklik isteyin</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/39-it-measures.webp" width="100%" alt="Sonuçları ölçer"><br><sub><b>Sonuçları ölçer</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/41-it-learns-and-changes-its-plan.webp" width="100%" alt="Öğrenir ve planını değiştirir"><br><sub><b>Öğrenir ve planını değiştirir</b></sub></td>
  </tr>
</table>

<br>

## 🎯 Neler yürütebilir

Her kampanya türü bir **play**'dir: kendi rolleri, takvimi, sınırları ve ölçütleri olan, test edilmiş bir rutin. OMA işinize uyan play'leri seçer; siz de bunlardan herhangi birini isteyebilirsiniz.

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>📝 Arama için blog yazıları</h3>
      <sub><code>seo-blog-engine</code></sub><br><br>
      OMA sıradaki yazıyı arama verilerinden ve alıcıların sorduğu sorulardan seçer: yeni bir yazı, adil bir karşılaştırma ya da eski bir yazının güncellenmesi. Yayımlanmış yazılardaki bilgileri kontrol eder ve bu bilgiler değiştiğinde yazıları günceller.<br><br>
      <sub><b>Yayımladığı yerler</b> WordPress, Ghost veya Webflow · <b>Ölçtükleri</b> marka dışı tıklamalar ve kayıtlar</sub>
    </td>
    <td width="50%" valign="top">
      <h3>🛠️ Teknik SEO düzeltmeleri</h3>
      <sub><code>technical-seo-sweep</code></sub><br><br>
      OMA sitenizi her gün, arama motorlarının ve yapay zekâ tarayıcılarının okuduğu gibi okur ve tek bir sorun listesi tutar. Her nedeni kaynağında giderir: bir pull request, bağlı bir araçtaki bir ayar ya da sizin için kesin adımlar. Bir düzeltme ancak canlı sayfa doğruysa ve Google da aynı fikirdeyse sayılır.<br><br>
      <sub><b>Pull request'leri</b> siz birleştirirsiniz</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🎙️ LinkedIn ve X'te kurucu gönderileri</h3>
      <sub><code>founder-posts</code></sub><br><br>
      Bir sürüm, bir rakam, bir hikâye ya da bir görüş gibi haftalık malzemeniz, kendi sesinizle yazılmış gönderilere dönüşür. OMA ilk saatlerde yorumlara yanıt verir ve potansiyel müşterileri size iletir.<br><br>
      <sub><b>Ölçtükleri</b> her haftaki kayıtlar</sub>
    </td>
    <td width="50%" valign="top">
      <h3>👂 Alıcıların sorduğu yerlerde yanıtlar</h3>
      <sub><code>buying-intent-listening</code></sub><br><br>
      OMA, insanların sizinki gibi bir ürün sorduğu yeni başlıkları bulur ve önceliği yardımcı olmak olan bir yanıt yazar. Ürününüzün adını yalnızca topluluğun izin verdiği yerlerde anar. Gönderi API'si olmayan yerlerde, hazır yanıtı kendi hesabınızdan siz paylaşırsınız.<br><br>
      <sub><b>Siteler</b> Reddit, Hacker News, X, Threads, Stack Exchange, herkese açık Facebook grupları</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🚀 Product Hunt lansmanı</h3>
      <sub><code>product-hunt-launch</code></sub><br><br>
      Hesabınıza ve erişiminize göre ölçeklenmiş bir lansman planı. OMA, ürününüzün gerçek ekran görüntülerinden ve kayıtlarından sayfayı, galeriyi ve lansman filmini hazırlar, filmi YouTube kanalınıza koyar, ilk yorumunuzun taslağını yazar, e-posta listenize mesaj gönderir ve her yorum için sizin paylaşacağınız bir yanıt hazırlar.<br><br>
      <sub><b>Diğer ücretsiz lansman siteleri</b> TinyLaunch, DevHunt, Peerlist, Fazier, Toolfound ve daha fazlası</sub>
    </td>
    <td width="50%" valign="top">
      <h3>📇 Dizin kayıtları</h3>
      <sub><code>directory-listings</code></sub><br><br>
      OMA ürününüzü, en yüksek Domain Rating'e sahip olandan başlayarak ona uygun ücretsiz dizinlere ekler. Her formu yeni sözcüklerle yazar; üyelikleri, e-posta onaylarını ve CAPTCHA'ları halleder ve her hafta her kaydın yayında olduğunu ve sitenize bağlantı verdiğini kontrol eder.<br><br>
      <sub><b>Tempo</b> ilk gün beş kayıt, sonra günde üç kayıt</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🎬 Ürün eğitimleri</h3>
      <sub><code>tutorials</code></sub><br><br>
      OMA, insanların nasıl yapıldığını sorduğu işleri bulur ve her biri için gerçek uygulamanızın sesli anlatımlı bir eğitimini kaydeder. Ekranlarınız değiştiğinde eğitimi yeniden kaydeder.<br><br>
      <sub><b>Biçimler</b> bir YouTube videosu, dikey bir Short, slaytlar ve yazılı bir kılavuz</sub>
    </td>
    <td width="50%" valign="top">
      <h3>📸 Ürün ve hizmetler için sosyal medya</h3>
      <sub><code>product-social</code></sub><br><br>
      Bir ürün, uygulama veya hizmet için. OMA kendi fotoğraflarınızı, dosyalarınızı, ekranlarınızı ve telefon kliplerinizi, ayrıca kendi ürettiği görselleri Instagram, TikTok ve YouTube için videolara, carousel'lere ve görsellere dönüştürür. Her video bir öncekinden farklı türdedir, lisanslı müzik içerir ve siz görmeden önce kendi görsellerinizle karşılaştırılır.<br><br>
      <sub><b>Biçimler</b> Reels, Shorts, TikTok videoları, 16:9 videolar, carousel'ler ve tekli görseller</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <h3>🧪 Özel kampanyalar</h3>
      <sub>işletmeniz için tasarlanır</sub><br><br>
      Neye ihtiyacınız olduğunu sohbette anlatın. OMA, pazarlama fikirleri kataloğundan bir kampanya tasarlar ve yukarıdaki play'leri referans olarak kullanır.<br><br>
      <sub><b>Geliştiriliyor</b> her sosyal ağ için gönderiler, bültenler, yapay zekâ yanıtlarında görünürlük, kısa video serileri</sub>
    </td>
  </tr>
</table>

<br>

## 🛫 Otomatik pilot, sizin istediğiniz gibi

<img src="../../oma-console/public/design-system/objects/wheel.webp" height="96" align="right" alt="">

Her kampanyada, nelerin sizi bekleyeceğini belirleyen tek bir ayar vardır. Bunu **Yolo** yaparsanız kampanya tamamen otomatik pilotta çalışır. Ayarı istediğiniz zaman değiştirebilirsiniz.

| Mod | Ne olur |
|---|---|
| **Approve** (onayla) | Varsayılan mod. Ajanlar her gönderinin, e-postanın veya sayfanın taslağını hazırlar; yayımlanmadan veya gönderilmeden önce siz incelersiniz. Yanıtların kendiliğinden gitmesi için **Send replies without review** (yanıtları incelemeden gönder) seçeneğini açın. |
| **Control** (kontrol) | Yalnızca sizin onayladıklarınız yayımlanır veya gönderilir. Zamanlanmış işler duraklatılır. |
| **Yolo** (tam otomatik) | Yeni taslaklar kendiliğinden onaylanır. Her şeyi Calendar'da (takvim) görebilirsiniz. |

Bazı şeyler her modda sizi bekler: ürün lansmanları, dizin koşulları ve sitenizdeki pull request'ler.

Konsol, her kampanyanın ne yaptığını gösterir:

- **Approvals** (onaylar), her taslağı ağda görüneceği hâliyle gösterir. Bir taslağı atlarsanız nedenini söyleyebilirsiniz; OMA bu nedeni sonraki taslaklarda kullanır.
- **Calendar** (takvim), her gönderiyi yayına çıktığı günde gösterir.
- **History** (geçmiş), yayımlanan ve gönderilen her şeyi ve insanların verdiği yanıtları saklar.
- **Results** (sonuçlar), OMA'nın ne yaptığını ve neyin değiştiğini 90 gün öncesine kadar gösterir.
- Sitenizdeki **pull request**'leri OMA asla birleştirmez. Onları yalnızca siz birleştirirsiniz.

<br>

## 💬 OMA ile konuşun

<img src="../../oma-console/public/design-system/objects/ask-oma.webp" height="80" align="right" alt="">

Ana sayfa, OMA ile bir sohbettir. Değişiklikleri sade bir dille isteyebilirsiniz; örneğin *“X'te daha az paylaş”* veya *“Yeni fiyatlarımız hakkında yaz”*. OMA kampanyayı günceller ve neyi değiştirdiğini size söyler.

OMA ile **WhatsApp**, **Telegram**, **Discord** veya **Slack** üzerinden de konuşabilirsiniz. Bir şey onayınızı gerektirdiğinde OMA bunu orada sorar.

<br>

## 📦 Sizin için barındırdığı uygulamalar

OMA bu açık kaynaklı uygulamaları sunucunuza kurabilir, kampanyalarınıza bağlayabilir ve kullanabilir. Bir plan, blog veya bülten gibi henüz sahip olmadığınız bir kanala ihtiyaç duyduğunda OMA uygun uygulamayı önerir ve nedenini açıklar.

<table>
  <tr>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/wordpress.png" width="72" alt="WordPress logosu"><br>
      <b>WordPress</b><br>
      <sub>Web sitesi ve blog</sub>
      <p align="left">Markanızın renklerini, yazı tiplerini ve logosunu taşıyan bir açılış sayfasıyla başlar. OMA yazılarınızı burada yayımlar.</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/ghost.png" width="72" alt="Ghost logosu"><br>
      <b>Ghost</b><br>
      <sub>Üyelik ve bülten özellikli blog</sub>
      <p align="left">WordPress'e bir alternatif. OMA kendi Ghost entegrasyonu üzerinden yayımlar.</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/listmonk.png" width="72" alt="Listmonk logosu"><br>
      <b>Listmonk</b><br>
      <sub>Bültenler ve e-posta listeleri</sub>
      <p align="left">OMA onaylanan bültenleri gönderir ve aboneleri sayar. E-posta sağlayıcınızı bir kez eklersiniz.</p>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/umami.png" width="72" alt="Umami logosu"><br>
      <b>Umami</b><br>
      <sub>Web sitesi analitiği</sub>
      <p align="left">Henüz analitiği olmayan bir site için gizlilik dostu analitik: ziyaretler, sayfalar ve insanların nereden geldiği.</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/shlink.png" width="72" alt="Shlink logosu"><br>
      <b>Shlink</b><br>
      <sub>Tıklama sayan kısa bağlantılar</sub>
      <p align="left">OMA, paylaştığı gönderilerde kısa bağlantılar kullanarak her gönderinin getirdiği tıklamaları sayabilir.</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/openscreen.png" width="72" alt="OpenScreen logosu"><br>
      <b>OpenScreen</b><br>
      <sub>Ürün tanıtım videoları</sub>
      <p align="left">OMA, ürün tanıtımları ve lansman filmleri için web uygulamanızı imleç hareketleri, yakınlaştırmalar ve açıklama notlarıyla kaydeder.</p>
    </td>
  </tr>
</table>

- **Kurulum**, Konsol'un **Apps** (uygulamalar) sayfasından veya `oma apps install wordpress` ile yapılır. Bir kampanya e-posta listesine ihtiyaç duyduğunda Listmonk kendi kendini de kurabilir.
- **Sabit sürümler.** Her uygulamanın sürümü katalogda sabittir ve her kurulumdan sonra bir kontrol çalışır.
- **Kendi alan adınız**, örneğin `blog.example.com`.
- **Yedekler**: uygulama verileri `oma apps backup` ile yedeklenir.
- **Yeniden başlatma.** Sunucu yeniden başladığında uygulamalar OMA ile birlikte tekrar başlar; çöken bir uygulamayı ise Docker yeniden başlatır. Bir uygulama hata vermeye devam ederse OMA bir olay kaydı (incident) açar; isteğe bağlı Maintenance (bakım) ajanı bunu düzeltmeyi deneyebilir.

Zaten bir blogunuz veya bülteniniz varsa onu kampanyanın **Setup → Connections** (kurulum → bağlantılar) bölümünden bağlayın; OMA onu kullanır.

<br>

## 🔌 Modeller ve araçlar

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>🧠 Herhangi bir model</h3>
      Kendi anahtarınızı kullanın: OpenRouter, OpenAI uyumlu herhangi bir uç nokta veya OMA'nın desteklediği başka bir sağlayıcı. Tüm kampanyalar için tek bir model ya da her kampanya için farklı bir model kullanın.
    </td>
    <td width="33%" valign="top">
      <h3>🔗 1.000'den fazla uygulama</h3>
      Composio üzerinden Gmail, Search Console, LinkedIn, X, Reddit, YouTube ve daha fazlasını bağlayın. Kendi MCP sunucularınızı da ekleyebilirsiniz.
    </td>
    <td width="33%" valign="top">
      <h3>🌐 Gerçek bir tarayıcı</h3>
      API'si olmayan sitelerde OMA; oturum açmak, form doldurmak ve sayfaları okumak için tam bir tarayıcı (isteğe bağlı Camofox) kullanabilir.
    </td>
  </tr>
</table>

OMA hiçbir aracı kendi başına bağlamaz. Bir hesap başka bir kampanyada zaten bağlıysa OMA onu yeniden kullanmayı önerir ve siz onaylarsınız.

<br>

## 🔧 OMA'nın yapısı

Her kampanya, yapay zekâ ajanlarından oluşan küçük bir ekip olarak çalışır. Her ajanın bir rolü, kendi model ayarları, araçları ve becerileri vardır. Ekip lideri işi kampanyanın görev panosundaki kartlara böler, uzmanlar da kartları tamamlar. Bir analist her altı saatte bir kampanyanın rakamlarını okur.

<p align="center">
  <img src="../assets/readme/agents/blob.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/stone.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/cloud.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/ball.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/clover.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/flower.webp" width="64" alt="">
</p>

**Bir iş nasıl ilerler**

1. **Siz**, Konsol'da veya bir sohbet uygulamasında (WhatsApp, Telegram, Discord ya da Slack) istekte bulunursunuz.
2. **Konsol**, isteği Workspace API üzerinden **OMA Agent**'a iletir.
3. **Ekip lideri**, kampanyanın görev panosuna kartlar koyar. **Uzmanlar** bunları sizin **modeliniz** ve **araçlarınızla** yapar: Composio, MCP, barındırılan uygulamalar ve bir tarayıcı.
4. Her taslak, tek revizyonu olan bir **yayın kaydıdır** (publication) ve onu **siz onaylarsınız**.
5. Yayımcı, tam olarak o revizyonu **kanallarınızda** paylaşır ve URL'sini kaydeder.

| Parça | Ne yapar |
|---|---|
| **Konsol (Console)** | Docker'da, 3000 numaralı bağlantı noktasında çalışan bir Next.js uygulaması: sohbet, onaylar, takvim, sonuçlar. SQLite'ta yalnızca hesap verilerini tutar. Docker soketi ve model anahtarları yoktur. |
| **OMA Agent** | [Hermes Agent](https://github.com/NousResearch/hermes-agent) üzerine kuruludur. `oma` CLI'nin süpervizörü altında yerel (native) bir süreç olarak çalışır ve her rol için bir profili vardır. |
| **Workspace API** | Loopback üzerinde çalışan özel bir API. Markayı, playbook'u, kampanyaları, araç bağlantılarını ve onayları tutar. |
| **Play'ler** | YAML ve Markdown dosyaları: her kampanya türünün rolleri, çıktıları, takvimi ve sınırları. Her play, kullandığı içerik becerilerinin sürümlerini sabitler. |
| **Yayın kayıtları (Publications)** | Her gönderi, e-posta veya sayfa, revizyonu olan bir kayıttır. Onay, tam olarak gördüğünüz revizyon için geçerlidir. Yayımladıktan sonra yayımcı öğeyi geri okur ve URL'sini kaydeder. |
| **Uygulamalar** | `oma apps`, sürümü sabitlenmiş uygulamaları bir Traefik ingress'inin arkasına kurar. Docker'a yalnızca ana makine dokunur. |
| **Veriler** | Her şey kurulumunuzun `.oma/` klasöründedir: ajan durumu, YAML olarak kampanyalar, Konsol veritabanı ve uygulama verileri. |

İşin kalitesi, ajandaki yazılı yöntemlerden gelir:

- **30'dan fazla içerik becerisi.** Her beceri tek bir içerik türü üretir; örneğin bir makale, LinkedIn carousel'i, X dizisi (thread), lansman filmi, ekran eğitimi, kısa video veya sosyal medya görseli. Her becerinin tamamlanmış örnekleri ve her taslağın geçmesi gereken kontrolleri vardır.
- **25 kanal için platform kuralları.** LinkedIn ve Reddit'ten Product Hunt ve YouTube'a kadar sınırlar, biçimler ve topluluk kuralları.
- **Her içerikte markanız.** OMA marka bilgilerinizi, üslubunuzu, renk paletinizi, logolarınızı, ekran görüntülerinizi ve yazı tiplerinizi tek bir yerde tutar ve her içerikte kullanır.
- **Pazarlama kaynakları.** SEO, reklam, soğuk e-posta, uygulama mağazası optimizasyonu, müşteri kaybı (churn), sosyal medya ve daha fazlası için kitaplıklar.

Akışların tamamı için [mimari kılavuzuna](../architecture.md) bakın.

<br>

## 🔒 Verileriniz sizde kalır

<img src="../../oma-console/public/design-system/objects/lighthouse.webp" height="96" align="right" alt="">

- **Kendi sunucunuzda.** OMA sizin sunucunuzda çalışır. Markanız, kampanyalarınız ve taslaklarınız kurulum klasörünüzde kalır.
- **Kendi anahtarlarınız.** Model ve araç anahtarları, ajanın profilindeki kimlik bilgisi dosyalarında saklanır. Web uygulaması bunları tutmaz.
- **Açık kaynak.** OMA, Apache 2.0 ile lisanslanmıştır.

<br>

## ⚡ Hızlı başlangıç

**Docker Engine 28 veya üzeri** ile **Compose v2** yüklü bir Linux ya da macOS makineye (amd64 veya arm64), en az 13 GB boş disk alanına ve bir model için API anahtarına ihtiyacınız var.

### 1. OMA CLI'yi edinin

Bunlardan herhangi birini kullanın. Hepsi aynı `oma` ikili dosyasını kurar.

**npm ile.** Bunların kurduğu `oma` komutu küçük bir Node.js başlatıcısıdır; bu yüzden npm, pnpm, Yarn ve Bun için `PATH` üzerinde Node.js 18 veya üzeri gerekir. Deno için Node.js gerekmez.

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

**PyPI ile.**

pipx

```sh
pipx install openmarketing.agency
```

uv

```sh
uv tool install openmarketing.agency
```

pip, sanal ortam içinde

```sh
pip install openmarketing.agency
```

**Bağımsız indirme olarak.** [Sürüm dizininden](../../oma-cli/README.md#install-and-manage) platformunuz için en yeni sürümü seçin, işletim sisteminize uygun arşivi ve `SHA256SUMS` dosyasını indirin, sağlama toplamını kontrol edin, arşivi açın ve şunu çalıştırın:

```sh
./oma cli install
```

<details>
<summary>Kurulum başarısız olursa veya <code>oma</code> bulunamazsa</summary>

- **Yönetici olmayan bir kullanıcıyla npm**, `/usr/local` içine yazdığı için `EACCES` hatasıyla başarısız olur. `sudo` kullanmayın. `npm config set prefix ~/.npm-global` ile bir kullanıcı ön eki ayarlayın ve `~/.npm-global/bin` yolunu `PATH`'e ekleyin. Debian ve Ubuntu'da `nodejs` paketi npm'i içermez; `npm` paketini de kurun.
- **Yarn 1:** `yarn global bin` komutunun yazdırdığı klasörü `PATH`'e ekleyin.
- **pnpm ve Bun**, klasörlerini `PATH`'e yalnızca `~/.bashrc` içinde ekler. Yeni bir kabuk (shell) açın. Oturum açma kabukları (login shell) ve betikler için aynı satırı `~/.profile` dosyasına ekleyin.
- **Bir günden yeni sürümler:** pnpm 11 ve üzeri ile yeni Deno sürümleri, son 24 saat içinde yayımlanan npm sürümlerini atlar. Bu durumda pnpm önceki sürümü kurar; yenisini almak için sürümü belirtin: `pnpm add -g openmarketing.agency@X.Y.Z`. Deno ise hata vererek durur; `deno install` komutuna `--minimum-dependency-age=0` ekleyin.
- **Deno:** `deno` komutunu `PATH` üzerinde tutun. `oma` komutu onu her seferinde çalıştırır.
- **pip:** `oma` yalnızca sanal ortam etkinken `PATH` üzerindedir. Ortamın `bin` klasörünü `PATH`'e ekleyin ya da pipx veya uv kullanın. Debian ve Ubuntu'da `python3 -m venv` için `python3-venv` paketi gerekir.
- **pipx ve bağımsız indirme:** `pipx ensurepath` veya `./oma cli install` sonrasında, `~/.local/bin` klasörünün `PATH` üzerinde olması için yeni bir oturum açma kabuğu açın.
- **Sürüm dizini:** `versions`, tüm platformlar için çıkan sürümleri; `versionsByPlatform` ise yalnızca bazı platformlar için yayımlanan sürümleri listeler. Listelerin herhangi birinden, platformunuzu kapsayan en yeni sürümü alın. CLI'yi edindikten sonra `oma cli versions` birleşik listeyi gösterir.

</details>

### 2. OMA'yı kurun ve başlatın

Yalnızca OMA'ya ait bir klasörde:

```sh
mkdir -p ~/oma && cd ~/oma
oma install
oma start
```

`oma install`, yaklaşık 2 GiB'lık bir yığın paketi (stack bundle) indirir, Agent'ı bu klasöre açar ve Konsol imajını Docker'a yükler. Bunun için en az 10 GB boş alan bırakın.

### 3. Konsol'u açın

**http://localhost:3000** adresini açın:

1. Hesabınızı oluşturun. Parola en az 10 karakter ve en fazla 72 bayt olmalı; bir büyük harf, bir küçük harf, bir rakam ve bir sembol içermelidir. Hesabı ana makineden `oma register --email you@example.com` ile de oluşturabilirsiniz ([barındırma modları](../hosting-modes.md)).
2. Ajanları ayarlayın: model sağlayıcınız, modeliniz ve API anahtarınız.
3. Web sitenizi veya GitHub deponuzu yapıştırın. OMA araştırmasına başlar.
4. Planı inceleyin ve onaylayın.

> [!IMPORTANT]
> Docker erişimi, ana makinede root erişimi demektir. OMA'yı her gün kullandığınız oturumla değil, [ayrı bir hesapla](../../oma-cli/README.md#run-oma-under-a-dedicated-account) çalıştırın.

`oma` komutunu yükseltmek için onu kurduğunuz paket yöneticisini kullanın; örneğin `npm install -g openmarketing.agency@latest` veya `pipx upgrade openmarketing.agency`. `oma cli upgrade` yalnızca bağımsız indirmeyi yükseltir. OMA'nın kendisini yükseltmek için OMA klasörünüzden `oma upgrade` komutunu çalıştırın.

macOS ayarları, yükseltmeler, herkese açık bir adres kullanma ve kaynaktan derleme adımları **[kendi sunucunuzda barındırma kılavuzunda](../self-hosting.md)** yer alır.

<br>

## 📚 Belgeler

Belgelerin tamamı, [`oma-docs/`](../../oma-docs/) içindeki belge sitesindedir: bir **kullanıcı kılavuzu** (kurulum, herkese açık erişim, kampanyalar, uygulamalar, tüm `oma` komutları ve ayarları) ve bir **katkıda bulunan kılavuzu** (ilk katkınız, OMA'nın iç işleyişi, tarifler, geliştirme ortamı kurulumu, testler, play'ler ve sürümler). Yerel olarak okumak için `make docs-dev` komutunu çalıştırın ve http://localhost:3100 adresini açın.

Bu kılavuzlar depoda Markdown olarak da bulunur:

| Kılavuz | İçeriği |
|---|---|
| [Kendi sunucunuzda barındırma kılavuzu](../self-hosting.md) | Kurulum, yükseltme, veriler, otomatik başlatma, kaynaktan derleme |
| [OMA CLI](../../oma-cli/README.md) | Tüm `oma` komutları, sürümler, çevrimdışı paketler |
| [Barındırma modları](../hosting-modes.md) | Konsol'u herkese açık bir adrese koyma |
| [Ingress](../ingress.md) | Barındırılan uygulamalar için alan adları |
| [Mimari](../architecture.md) | Konsol, ajanlar ve görev panosunun birlikte nasıl çalıştığı |
| [Ortam değişkenleri](../environment-variables.md) | Tüm ayarlar tek yerde |
| [Play'ler](../../oma-agent/oma-bundle/skills/oma/oma-campaigns/plays/README.md) | Her kampanya türü, ayrıntılı bir örnekle |

<br>

## 📄 Lisans

Open Marketing Agency, [Apache Lisansı 2.0](../../LICENSE) altında açık kaynaktır. Birlikte gelen bazı becerilerin kendi lisans bildirimleri vardır.
