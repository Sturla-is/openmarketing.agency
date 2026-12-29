<p align="center">
  <a href="../../README.md">🇺🇸 EN</a> ·
  <a href="README.zh-CN.md">🇨🇳 简中</a> ·
  <a href="README.ja.md"><b>🇯🇵 日本語</b></a> ·
  <a href="README.ko.md">🇰🇷 한국어</a> ·
  <a href="README.fr.md">🇫🇷 FR</a> ·
  <a href="README.pt-BR.md">🇧🇷 PT-BR</a> ·
  <a href="README.tr.md">🇹🇷 TR</a> ·
  <a href="README.id.md">🇮🇩 ID</a> ·
  <a href="README.es.md">🇪🇸 ES</a> ·
  <a href="README.ar-EG.md">🇪🇬 العربية</a>
</p>

<p align="center">
  <img src="../assets/readme/banner.webp" alt="OMA：マーケティングをオートパイロットに。自分のサーバーで動くオープンソースのマーケティングエージェンシー" width="100%">
</p>

<h1 align="center">Open Marketing Agency</h1>

<p align="center">
  自分のサーバーで動く、オープンソースのマーケティングエージェンシーです。<br>
  ウェブサイトを渡すだけで、マーケティングキャンペーンを計画・実行し、結果を見せてくれます。
</p>

<p align="center">
  <a href="#-クイックスタート"><b>クイックスタート</b></a> ·
  <a href="#-omaが働く様子">画面</a> ·
  <a href="#-実行できるキャンペーン">キャンペーン</a> ·
  <a href="#-オートパイロットをあなたのやり方で">オートパイロット</a> ·
  <a href="#-omaがホストするアプリ">アプリ</a> ·
  <a href="#-内部の構成">内部の構成</a> ·
  <a href="../self-hosting.md">セルフホストガイド</a>
</p>

<p align="center">
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-276392?style=flat-square" alt="ライセンス：Apache 2.0"></a>
  <a href="https://github.com/useoma/openmarketing.agency/releases"><img src="https://img.shields.io/github/v/release/useoma/openmarketing.agency?filter=v*&style=flat-square&color=59b7d0&label=release" alt="最新リリース"></a>
  <img src="https://img.shields.io/badge/self--hosted-yes-009c3e?style=flat-square" alt="セルフホスト">
  <img src="https://img.shields.io/badge/model-bring%20your%20own-a37605?style=flat-square" alt="モデルは自分で用意">
</p>

https://github.com/user-attachments/assets/4c27ffd6-4523-4345-b34a-5c413ff903d5

> [!NOTE]
> Open Marketing Agencyは活発に開発中です。機能やセットアップ手順は、リリースによって変わることがあります。

<br>

## 💡 Open Marketing Agencyを作った理由

製品を作ることと、それをマーケティングすることは、それぞれがフルタイムの仕事です。小さなチームや個人起業家の多くには、前者に使う時間とリソースしかありません。

よくある選択肢は、私たちには合いませんでした。エージェンシーは費用が高く、どのように仕事をしているのかも見えません。マーケティングツールは、頼めば投稿を書く手助けをしてくれますが、何を書くか、どこに投稿するか、いつ投稿するか、効果があったかどうかは、やはり自分で判断することになります。

私たちが欲しかったのは、仕事のすべてをこなすソフトウェアです。市場を調べ、計画を立て、コンテンツを作り、公開し、返信に答え、結果を測定するソフトウェアです。人が行うのは、承認、ログイン、支払いのように、人でなければできない判断だけでよいはずです。

また、オープンなものにしたいとも考えました。キャンペーンの種類ごとに、読んで変更できるプレイ（play）が文書として用意されています。OMAは自分のサーバーで、自分のモデルキーを使って動き、データもそこに残ります。

<br>

## 🤝 どう役立つか

OMAに、ウェブサイトかGitHubリポジトリを渡します。OMAは、あなたの製品、市場、そして買い手が会話している場所を調べます。そのうえで計画を提案し、あなたが確認すると、次の作業をキャンペーンとして実行します：

- 検索からの流入をもたらす記事と、検索エンジンが読み取れないページの修正
- あなた自身の毎週の素材をもとにした、LinkedInとXへの投稿
- あなたの製品のようなものを探している人への回答
- Product Huntでのローンチと、無料ディレクトリへの掲載
- ナレーション付きの製品チュートリアル

使うのにマーケティングの経験は必要ありません。OMAは計画をわかりやすい言葉で説明し、自分ではできないことだけをあなたに尋ね、各キャンペーンが何をして、何が変わったかを報告します。

<br>

## 🧭 仕組み

<table>
  <tr>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/bottle.webp" height="88" alt=""><br><b>1. リンクを貼り付ける</b><br><sub>ウェブサイトまたはGitHubリポジトリ</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/spyglass.webp" height="88" alt=""><br><b>2. 調査</b><br><sub>ブランド、市場、買い手、チャネル</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/playbook.webp" height="88" alt=""><br><b>3. 計画</b><br><sub>あなたが確認するプレイブックとキャンペーンの下書き</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/campaigns.webp" height="88" alt=""><br><b>4. 実行</b><br><sub>記事、SNS投稿、動画、カルーセル、チュートリアル、ローンチ、ディレクトリ掲載、買い手への返信、ニュースレター、SEOの修正まで、すべてOMAが行います</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/posts.webp" height="88" alt=""><br><b>5. 測定</b><br><sub>結果を読み取り、計画を調整</sub></td>
  </tr>
</table>

<br>

## 👀 OMAが働く様子

OMAがマーケティングの仕事そのものを行います。市場を調べ、キャンペーンを計画し、記事とSNS投稿を書き、動画、カルーセル、チュートリアルを作り、ローンチを実行し、ディレクトリに掲載し、買い手の質問に答え、ニュースレターを送り、SEOを修正し、何が効果を上げたかを測定します。あなたは決めるだけです。

<table>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/05-paste-your-website.webp" width="100%" alt="ウェブサイトを貼り付ける"><br><sub><b>ウェブサイトを貼り付ける</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/08-it-writes-your-marketing-plan.webp" width="100%" alt="マーケティング計画を書く"><br><sub><b>マーケティング計画を書く</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/09-pick-a-campaign.webp" width="100%" alt="キャンペーンを選ぶ"><br><sub><b>キャンペーンを選ぶ</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/19-each-one-has-its-own-team.webp" width="100%" alt="キャンペーンごとに専属チーム"><br><sub><b>キャンペーンごとに専属チーム</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/20-what-the-agents-made.webp" width="100%" alt="エージェントが作ったもの"><br><sub><b>エージェントが作ったもの</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/22-every-draft-waits-for-your-ok.webp" width="100%" alt="すべての下書きがあなたの承認を待つ"><br><sub><b>すべての下書きがあなたの承認を待つ</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/32-your-whole-week-planned.webp" width="100%" alt="1週間の予定をまとめて計画"><br><sub><b>1週間の予定をまとめて計画</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/34-ask-for-a-change.webp" width="100%" alt="変更を頼む"><br><sub><b>変更を頼む</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/39-it-measures.webp" width="100%" alt="結果を測定"><br><sub><b>結果を測定</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/41-it-learns-and-changes-its-plan.webp" width="100%" alt="学んで計画を変える"><br><sub><b>学んで計画を変える</b></sub></td>
  </tr>
</table>

<br>

## 🎯 実行できるキャンペーン

キャンペーンの種類は、それぞれが1つの**プレイ**（play）です。プレイとは、独自の役割、スケジュール、制限、測定指標を備えた、検証済みの手順です。OMAがあなたのビジネスに合うプレイを選びますが、好きなプレイを指定して頼むこともできます。

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>📝 検索向けのブログ記事</h3>
      <sub><code>seo-blog-engine</code></sub><br><br>
      OMAは、検索データと買い手の質問をもとに次の記事を選びます。新しい記事、公平な比較、または古い記事の更新です。公開済みの記事に書かれた事実を確認し、事実が変わったときは記事を更新します。<br><br>
      <sub><b>公開先</b> WordPress、Ghost、Webflow · <b>測定</b> 指名検索以外のクリック数と新規登録数</sub>
    </td>
    <td width="50%" valign="top">
      <h3>🛠️ テクニカルSEOの修正</h3>
      <sub><code>technical-seo-sweep</code></sub><br><br>
      OMAは毎日、検索エンジンやAIクローラーと同じようにサイトを読み取り、問題を1つのリストにまとめます。原因はそれぞれ大元で直します。プルリクエスト、接続済みツールの設定変更、またはあなた向けの正確な手順という形です。公開中のページが正しくなり、Googleもそれを認めて初めて、修正は完了と見なされます。<br><br>
      <sub><b>プルリクエスト</b> マージするのはあなたです</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🎙️ 創業者によるLinkedInとXへの投稿</h3>
      <sub><code>founder-posts</code></sub><br><br>
      リリース、数字、エピソード、意見など、あなたの毎週の素材が、あなた自身の語り口の投稿になります。OMAは最初の数時間のうちにコメントに答え、見込み客をあなたに引き継ぎます。<br><br>
      <sub><b>測定</b> 毎週の新規登録数</sub>
    </td>
    <td width="50%" valign="top">
      <h3>👂 買い手が質問する場所での回答</h3>
      <sub><code>buying-intent-listening</code></sub><br><br>
      OMAは、あなたの製品のようなものを探している人の新しいスレッドを見つけ、まず相手の役に立つことを優先した回答を書きます。製品名を出すのは、コミュニティが認めている場合だけです。投稿用のAPIがない場所では、完成した回答をあなたが自分のアカウントから投稿します。<br><br>
      <sub><b>サイト</b> Reddit、Hacker News、X、Threads、Stack Exchange、公開Facebookグループ</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🚀 Product Huntでのローンチ</h3>
      <sub><code>product-hunt-launch</code></sub><br><br>
      あなたのアカウントとリーチの規模に合わせたローンチ計画です。OMAは、製品の実際の画面キャプチャからページ、ギャラリー、ローンチ動画を作り、動画をあなたのYouTubeチャンネルに載せ、最初のコメントを下書きし、メーリングリストにメールを送り、各コメントへの返信をあなたが投稿できるように用意します。<br><br>
      <sub><b>その他の無料ローンチサイト</b> TinyLaunch、DevHunt、Peerlist、Fazier、Toolfoundなど</sub>
    </td>
    <td width="50%" valign="top">
      <h3>📇 ディレクトリへの掲載</h3>
      <sub><code>directory-listings</code></sub><br><br>
      OMAは、製品に合う無料ディレクトリに、Domain Ratingの高い順に製品を掲載します。フォームごとに新しい文章を書き、アカウント登録、メール確認、CAPTCHAに対応し、各掲載ページが公開されていて、あなたのサイトにリンクしているかを毎週確認します。<br><br>
      <sub><b>ペース</b> 初日に5件、その後は1日3件</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🎬 製品チュートリアル</h3>
      <sub><code>tutorials</code></sub><br><br>
      OMAは、人々がやり方を質問している作業を見つけ、それぞれについて、実際のアプリを使ったナレーション付きチュートリアルを録画します。画面が変わったら、チュートリアルを録画し直します。<br><br>
      <sub><b>形式</b> YouTube動画、縦型のショート動画、スライド、文章のガイド</sub>
    </td>
    <td width="50%" valign="top">
      <h3>📸 製品・サービスのSNSコンテンツ</h3>
      <sub><code>product-social</code></sub><br><br>
      製品、アプリ、サービスが対象です。OMAは、あなたの写真、ファイル、画面、スマートフォンの動画クリップと、OMAが生成した画像を、Instagram、TikTok、YouTube向けの動画、カルーセル、画像に仕上げます。動画は毎回、前回とは違うタイプで、ライセンス済みの音楽を使い、あなたが見る前に、あなた自身の画像と照らし合わせて確認されます。<br><br>
      <sub><b>形式</b> リール、ショート、TikTok動画、16:9の動画、カルーセル、単体の画像</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <h3>🧪 カスタムキャンペーン</h3>
      <sub>あなたのビジネスに合わせて設計</sub><br><br>
      必要なことをチャットで説明してください。OMAは、マーケティングのアイデアを集めたカタログをもとにキャンペーンを設計し、上のプレイを参考として使います。<br><br>
      <sub><b>開発中</b> あらゆるSNS向けの投稿、ニュースレター、AIの回答での可視性、短い動画のシリーズ</sub>
    </td>
  </tr>
</table>

<br>

## 🛫 オートパイロットをあなたのやり方で

<img src="../../oma-console/public/design-system/objects/wheel.webp" height="96" align="right" alt="">

各キャンペーンには、何をあなたの確認待ちにするかを決める設定が1つあります。**Yolo** に設定すると、キャンペーンは完全なオートパイロットで動きます。設定はいつでも変更できます。

| モード | 動作 |
|---|---|
| **Approve**（承認） | デフォルトです。エージェントが投稿、メール、ページを下書きし、公開や送信の前にあなたが確認します。返信を自動で送るには、**Send replies without review**（確認なしで返信を送る）をオンにします。 |
| **Control**（管理） | あなたが承認したものだけが公開・送信されます。スケジュールされた作業は一時停止します。 |
| **Yolo**（全自動） | 新しい下書きは自動で承認されます。すべてCalendar（カレンダー）で確認できます。 |

どのモードでも、あなたの確認を待つものがあります。製品のローンチ、ディレクトリの利用規約、そしてあなたのサイトへのプルリクエストです。

コンソールには、各キャンペーンの動きが表示されます：

- **Approvals**（承認）には、各下書きが、投稿先のSNSで実際に見える形で表示されます。下書きをスキップするときは理由を伝えることができ、OMAはその理由を次の下書きに生かします。
- **Calendar**（カレンダー）には、すべての投稿が公開日に表示されます。
- **History**（履歴）には、公開・送信されたすべてのものと、人々から寄せられた返答が残ります。
- **Results**（結果）には、OMAが何をして、何が変わったかが、最大90日前までさかのぼって表示されます。
- あなたのサイトへの**プルリクエスト**をOMAがマージすることはありません。マージするのはあなただけです。

<br>

## 💬 OMAと話す

<img src="../../oma-console/public/design-system/objects/ask-oma.webp" height="80" align="right" alt="">

ホームはOMAとのチャットです。「Xへの投稿を減らして」や「新しい料金について書いて」のように、普段の言葉で変更を頼めます。OMAはキャンペーンを更新し、何を変更したかを伝えます。

**WhatsApp**、**Telegram**、**Discord**、**Slack** からもOMAと話せます。あなたの了承が必要なときは、OMAがそこで確認を求めます。

<br>

## 📦 OMAがホストするアプリ

OMAは、次のオープンソースアプリをあなたのサーバーにインストールし、キャンペーンに接続して使うことができます。ブログやニュースレターなど、まだ持っていないチャネルが計画に必要なとき、OMAは適したアプリを提案し、その理由を説明します。

<table>
  <tr>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/wordpress.png" width="72" alt="WordPressのロゴ"><br>
      <b>WordPress</b><br>
      <sub>ウェブサイトとブログ</sub>
      <p align="left">ブランドの色、フォント、ロゴを使ったランディングページ付きで始まります。OMAはここに記事を公開します。</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/ghost.png" width="72" alt="Ghostのロゴ"><br>
      <b>Ghost</b><br>
      <sub>会員機能とニュースレター付きのブログ</sub>
      <p align="left">WordPressに代わる選択肢です。OMAは独自のGhost連携を通じて公開します。</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/listmonk.png" width="72" alt="Listmonkのロゴ"><br>
      <b>Listmonk</b><br>
      <sub>ニュースレターとメーリングリスト</sub>
      <p align="left">OMAは承認済みのニュースレターを送信し、購読者数を集計します。メールプロバイダーの追加は一度だけです。</p>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/umami.png" width="72" alt="Umamiのロゴ"><br>
      <b>Umami</b><br>
      <sub>ウェブサイト分析</sub>
      <p align="left">まだ分析ツールがないサイト向けの、プライバシーに配慮した分析です。訪問数、ページ、訪問者の流入元がわかります。</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/shlink.png" width="72" alt="Shlinkのロゴ"><br>
      <b>Shlink</b><br>
      <sub>クリック数を数えられる短縮リンク</sub>
      <p align="left">OMAは共有する投稿に短縮リンクを使い、投稿ごとのクリック数を数えることができます。</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/openscreen.png" width="72" alt="OpenScreenのロゴ"><br>
      <b>OpenScreen</b><br>
      <sub>製品デモ動画</sub>
      <p align="left">OMAは、製品デモやローンチ動画のために、カーソルの動き、ズーム、注釈付きでウェブアプリを録画します。</p>
    </td>
  </tr>
</table>

- **インストール**：コンソールの **Apps**（アプリ）ページから、または `oma apps install wordpress` で行います。キャンペーンにメーリングリストが必要なときは、Listmonkが自動でインストールされることもあります。
- **バージョンの固定。** 各アプリのバージョンはカタログで固定され、インストールのたびにチェックが実行されます。
- **独自ドメイン**（例：`blog.example.com`）。
- **バックアップ**：アプリのデータを `oma apps backup` でバックアップします。
- **再起動。** サーバーの再起動後、アプリはOMAと一緒に再び起動し、クラッシュしたアプリはDockerが再起動します。アプリの失敗が続くと、OMAはインシデントを作成します。オプションのMaintenance（メンテナンス）エージェントが修復を試みることもできます。

すでにブログやニュースレターをお持ちの場合は、キャンペーンの **Setup → Connections**（セットアップ → 接続）で接続すると、OMAがそれを使います。

<br>

## 🔌 モデルとツール

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>🧠 どのモデルでも</h3>
      自分のキーを使えます。OpenRouter、OpenAI互換の任意のエンドポイント、またはOMAが対応するその他のプロバイダーを選べます。すべてのキャンペーンで1つのモデルを使うことも、キャンペーンごとに別のモデルを使うこともできます。
    </td>
    <td width="33%" valign="top">
      <h3>🔗 1,000以上のアプリ</h3>
      Composioを通じて、Gmail、Search Console、LinkedIn、X、Reddit、YouTubeなどを接続できます。独自のMCPサーバーも追加できます。
    </td>
    <td width="33%" valign="top">
      <h3>🌐 本物のブラウザー</h3>
      APIのないサイトでは、OMAはフル機能のブラウザー（オプションのCamofox）を使って、ログイン、フォームへの入力、ページの読み取りができます。
    </td>
  </tr>
</table>

OMAが自分でツールを接続することはありません。あるアカウントがすでに別のキャンペーンで接続されている場合、OMAはその再利用を提案し、あなたが確認します。

<br>

## 🔧 内部の構成

各キャンペーンは、AIエージェントの小さなチームとして動きます。各エージェントには、役割と、独自のモデル設定、ツール、スキルがあります。チームリーダーは仕事をキャンペーンのタスクボード上のカードに分け、スペシャリストがカードの作業を行います。アナリストは6時間ごとにキャンペーンの数値を読み取ります。

<p align="center">
  <img src="../assets/readme/agents/blob.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/stone.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/cloud.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/ball.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/clover.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/flower.webp" width="64" alt="">
</p>

**作業の流れ**

1. **あなた**が、コンソールまたはチャットアプリ（WhatsApp、Telegram、Discord、Slack）で依頼します。
2. **コンソール**が、Workspace APIを通じて依頼を **OMA Agent** に渡します。
3. **チームリーダー**が、キャンペーンのタスクボードにカードを置きます。**スペシャリスト**が、あなたの**モデル**と**ツール**（Composio、MCP、ホストしたアプリ、ブラウザー）を使ってカードの作業を行います。
4. 各下書きは、1つのリビジョンを持つ**パブリケーション**（publication）で、**あなたが承認**します。
5. パブリッシャーが、そのリビジョンをそのまま**あなたのチャネル**に投稿し、URLを保存します。

| 構成要素 | 役割 |
|---|---|
| **コンソール（Console）** | Docker内で動くNext.jsアプリで、ポート3000を使います。チャット、承認、カレンダー、結果を扱います。SQLiteに保存するのはアカウントデータだけです。Dockerソケットもモデルキーも持ちません。 |
| **OMA Agent** | [Hermes Agent](https://github.com/NousResearch/hermes-agent)をベースにしています。`oma` CLIのスーパーバイザーの下でネイティブプロセスとして動き、役割ごとに1つのプロファイルを持ちます。 |
| **Workspace API** | ループバック上のプライベートAPIです。ブランド、プレイブック、キャンペーン、ツールの接続、承認を保持します。 |
| **プレイ（Play）** | YAMLとMarkdownのファイルです。各キャンペーンの種類の役割、成果物、スケジュール、制限を定めます。各プレイは、使用するコンテンツスキルのバージョンを固定します。 |
| **パブリケーション（Publication）** | 投稿、メール、ページは、それぞれリビジョンを持つレコードです。承認は、あなたが見たリビジョンそのものに適用されます。公開後、パブリッシャーはその内容を読み戻し、URLを保存します。 |
| **アプリ** | `oma apps` は、バージョンを固定したアプリをTraefikイングレスの背後にインストールします。Dockerに触れるのはホストだけです。 |
| **データ** | すべてがインストール先の `.oma/` フォルダーにあります。エージェントの状態、YAML形式のキャンペーン、コンソールのデータベース、アプリのデータです。 |

仕事の質を支えているのは、エージェントの中に文書としてまとめられた手法です：

- **30以上のコンテンツスキル。** 各スキルは、記事、LinkedInカルーセル、Xのスレッド、ローンチ動画、画面チュートリアル、短い動画、SNS用のビジュアルなど、1種類の素材を作ります。各スキルには、完成した見本と、すべての下書きが合格しなければならないチェックがあります。
- **25チャネルのプラットフォームルール。** LinkedInやRedditからProduct HuntやYouTubeまで、制限、形式、コミュニティのルールをまとめています。
- **すべての素材にあなたのブランドを。** OMAは、ブランドの事実情報、語り口、カラーパレット、ロゴ、スクリーンショット、フォントを1か所に保管し、すべての素材に使います。
- **マーケティングの参考資料。** SEO、広告、コールドメール、アプリストア最適化、解約、ソーシャルメディアなどのライブラリです。

全体の流れについては、[アーキテクチャガイド](../architecture.md)をご覧ください。

<br>

## 🔒 データはあなたのもの

<img src="../../oma-console/public/design-system/objects/lighthouse.webp" height="96" align="right" alt="">

- **セルフホスト。** OMAはあなたのサーバーで動きます。ブランド、キャンペーン、下書きは、インストールしたフォルダーに残ります。
- **あなたのキー。** モデルとツールのキーは、エージェントのプロファイルの認証情報ファイルに保存されます。ウェブアプリはキーを保持しません。
- **オープンソース。** OMAはApache 2.0ライセンスで提供されています。

<br>

## ⚡ クイックスタート

必要なものは、**Docker Engine 28以降**と **Compose v2** を備えたLinuxまたはmacOSのマシン（amd64またはarm64）、13 GB以上の空きディスク容量、そしてモデルのAPIキーです。

### 1. OMA CLIを入手する

次のうち、どれか1つを使ってください。どれも同じ `oma` バイナリをインストールします。

**npmから。** これらがインストールする `oma` コマンドは小さなNode.jsランチャーなので、npm、pnpm、Yarn、Bunではいずれも、Node.js 18以降が `PATH` 上に必要です。DenoにはNode.jsは必要ありません。

npm

```sh
npm install -g openmarketing.agency
```

pnpm

```sh
pnpm add -g openmarketing.agency
```

Yarn 1（classic）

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

**PyPIから。**

pipx

```sh
pipx install openmarketing.agency
```

uv

```sh
uv tool install openmarketing.agency
```

pip（仮想環境の中で）

```sh
pip install openmarketing.agency
```

**単体のダウンロードとして。** [リリースインデックス](../../oma-cli/README.md#install-and-manage)からお使いのプラットフォーム向けの最新バージョンを選び、お使いのOS用のアーカイブとその `SHA256SUMS` をダウンロードし、チェックサムを確認して展開してから、次を実行します：

```sh
./oma cli install
```

<details>
<summary>インストールに失敗する場合や <code>oma</code> が見つからない場合</summary>

- **管理者以外のユーザーでのnpm** は、`/usr/local` に書き込むため、`EACCES` で失敗します。`sudo` は使わないでください。`npm config set prefix ~/.npm-global` でユーザー用のプレフィックスを設定し、`~/.npm-global/bin` を `PATH` に追加してください。DebianとUbuntuでは、`nodejs` パッケージにnpmが含まれていないため、`npm` パッケージもインストールしてください。
- **Yarn 1：** `yarn global bin` が出力するフォルダーを `PATH` に追加してください。
- **pnpmとBun** は、自分のフォルダーを `~/.bashrc` の中でのみ `PATH` に追加します。新しいシェルを開いてください。ログインシェルとスクリプトのためには、同じ行を `~/.profile` に追加してください。
- **公開から1日たっていないリリース：** pnpm 11以降と最近のDenoは、過去24時間以内に公開されたnpmバージョンをスキップします。その場合、pnpmは1つ前のリリースをインストールします。新しいリリースを入れるには、バージョンを指定してください：`pnpm add -g openmarketing.agency@X.Y.Z`。Denoはエラーで停止します。`deno install` コマンドに `--minimum-dependency-age=0` を追加してください。
- **Deno：** `deno` を `PATH` に残しておいてください。`oma` コマンドは毎回これを実行します。
- **pip：** `oma` が `PATH` 上にあるのは、仮想環境が有効な間だけです。その環境の `bin` フォルダーを `PATH` に追加するか、pipxまたはuvを使ってください。DebianとUbuntuでは、`python3 -m venv` に `python3-venv` パッケージが必要です。
- **pipxと単体のダウンロード：** `pipx ensurepath` または `./oma cli install` の後に、新しいログインシェルを開いて、`~/.local/bin` が `PATH` に入るようにしてください。
- **リリースインデックス：** `versions` にはすべてのプラットフォーム向けのリリースが、`versionsByPlatform` には一部のプラットフォームだけに公開されたリリースが載っています。どちらかのリストから、お使いのプラットフォームに対応する最新バージョンを選んでください。CLIを入手した後は、`oma cli versions` で両方をまとめたリストを表示できます。

</details>

### 2. OMAをインストールして起動する

OMA専用のフォルダーの中で：

```sh
mkdir -p ~/oma && cd ~/oma
oma install
oma start
```

`oma install` は、約2 GiBのスタックバンドルをダウンロードし、Agentをこのフォルダーに展開し、コンソールのイメージをDockerに読み込みます。そのために10 GB以上の空き容量を確保してください。

### 3. コンソールを開く

**http://localhost:3000** を開きます：

1. アカウントを作成します。パスワードは10文字以上、72バイト以内で、大文字、小文字、数字、記号をそれぞれ1つ以上含める必要があります。ホスト上で `oma register --email you@example.com` を実行してアカウントを作成することもできます（[ホスティングモード](../hosting-modes.md)）。
2. エージェントを設定します。モデルプロバイダー、モデル、APIキーです。
3. ウェブサイトまたはGitHubリポジトリを貼り付けます。OMAが調査を始めます。
4. 計画に目を通し、確定します。

> [!IMPORTANT]
> Dockerへのアクセス権は、ホストのroot権限と同じです。OMAは普段のログインアカウントではなく、[専用のアカウント](../../oma-cli/README.md#run-oma-under-a-dedicated-account)で実行してください。

`oma` コマンドをアップグレードするには、インストールに使ったパッケージマネージャーを使います。たとえば `npm install -g openmarketing.agency@latest` や `pipx upgrade openmarketing.agency` です。`oma cli upgrade` でアップグレードされるのは、単体のダウンロードだけです。OMA自体をアップグレードするには、OMAのフォルダーで `oma upgrade` を実行します。

macOSの設定、アップグレード、公開アドレス、ソースからのビルド手順は、**[セルフホストガイド](../self-hosting.md)** にあります。

<br>

## 📚 ドキュメント

完全なドキュメントは、[`oma-docs/`](../../oma-docs/) にあるドキュメントサイトです。**ユーザーガイド**（インストール、公開アクセス、キャンペーン、アプリ、すべての `oma` コマンドと設定）と、**コントリビューターガイド**（初めてのコントリビューション、OMAの内部の仕組み、レシピ、開発環境のセットアップ、テスト、プレイ、リリース）があります。ローカルで読むには、`make docs-dev` を実行してから http://localhost:3100 を開いてください。

次のガイドは、リポジトリの中にMarkdownとしても置かれています：

| ガイド | 内容 |
|---|---|
| [セルフホストガイド](../self-hosting.md) | インストール、アップグレード、データ、自動起動、ソースからのビルド |
| [OMA CLI](../../oma-cli/README.md) | すべての `oma` コマンド、リリース、オフラインバンドル |
| [ホスティングモード](../hosting-modes.md) | コンソールを公開アドレスに置く方法 |
| [イングレス](../ingress.md) | ホストするアプリのドメイン |
| [アーキテクチャ](../architecture.md) | コンソール、エージェント、タスクボードの連携のしかた |
| [環境変数](../environment-variables.md) | すべての設定を1か所に |
| [プレイ](../../oma-agent/oma-bundle/skills/oma/oma-campaigns/plays/README.md) | 各キャンペーンの種類と、その具体例 |

<br>

## 📄 ライセンス

Open Marketing Agencyは、[Apache License 2.0](../../LICENSE)のもとで公開されているオープンソースです。同梱のスキルの一部には、独自のライセンス表示があります。
