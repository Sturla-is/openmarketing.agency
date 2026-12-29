<p align="center">
  <a href="../../README.md">🇺🇸 EN</a> ·
  <a href="README.zh-CN.md"><b>🇨🇳 简中</b></a> ·
  <a href="README.ja.md">🇯🇵 日本語</a> ·
  <a href="README.ko.md">🇰🇷 한국어</a> ·
  <a href="README.fr.md">🇫🇷 FR</a> ·
  <a href="README.pt-BR.md">🇧🇷 PT-BR</a> ·
  <a href="README.tr.md">🇹🇷 TR</a> ·
  <a href="README.id.md">🇮🇩 ID</a> ·
  <a href="README.es.md">🇪🇸 ES</a> ·
  <a href="README.ar-EG.md">🇪🇬 العربية</a>
</p>

<p align="center">
  <img src="../assets/readme/banner.webp" alt="OMA：让营销自动运转。运行在你自己服务器上的开源营销机构" width="100%">
</p>

<h1 align="center">Open Marketing Agency</h1>

<p align="center">
  运行在你自己服务器上的开源营销机构。<br>
  只要给它你的网站，它就会策划并执行营销活动，再把结果展示给你。
</p>

<p align="center">
  <a href="#-快速开始"><b>快速开始</b></a> ·
  <a href="#-看-oma-如何工作">界面</a> ·
  <a href="#-它能开展哪些营销活动">营销活动</a> ·
  <a href="#-自动驾驶由你掌控">自动驾驶</a> ·
  <a href="#-它为你托管的应用">应用</a> ·
  <a href="#-构建方式">构建方式</a> ·
  <a href="../self-hosting.md">自托管指南</a>
</p>

<p align="center">
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-276392?style=flat-square" alt="许可证：Apache 2.0"></a>
  <a href="https://github.com/useoma/openmarketing.agency/releases"><img src="https://img.shields.io/github/v/release/useoma/openmarketing.agency?filter=v*&style=flat-square&color=59b7d0&label=release" alt="最新版本"></a>
  <img src="https://img.shields.io/badge/self--hosted-yes-009c3e?style=flat-square" alt="自托管">
  <img src="https://img.shields.io/badge/model-bring%20your%20own-a37605?style=flat-square" alt="自带模型">
</p>

https://github.com/user-attachments/assets/4c27ffd6-4523-4345-b34a-5c413ff903d5

> [!NOTE]
> Open Marketing Agency 正在积极开发中。不同版本之间，功能和安装步骤可能会有变化。

<br>

## 💡 我们为什么开发 Open Marketing Agency

开发产品和推广产品是两份全职工作。大多数小团队和独立创业者的时间和资源，只够做第一份。

常见的选择都不适合我们。请营销机构很贵，而且你看不到它是怎么工作的。营销工具可以在你提出要求时帮你写一篇帖子，但写什么、发在哪里、什么时候发、有没有效果，仍然要你自己判断。

我们想要一款能完成整套工作的软件：研究市场、制定计划、制作内容、发布内容、回复评论，并衡量结果。人只需要做那些必须由人来做的决定，比如审批、登录或付款。

我们也希望它是开放的。每一类营销活动都是一份写成文件的 play（打法），你可以阅读，也可以修改。它运行在你自己的服务器上，使用你自己的模型密钥，你的数据也留在那里。

<br>

## 🤝 它如何帮到你

你把网站或 GitHub 仓库的链接给 OMA。它会研究你的产品、你的市场，以及你的买家在哪些地方交流。然后它会提出一份计划，经你确认后，以营销活动的形式开展工作：

- 撰写能带来搜索流量的文章，并修复搜索引擎无法读取的页面
- 用你自己每周的素材，在 LinkedIn 和 X 上发帖
- 回答正在寻找你这类产品的人
- 在 Product Hunt 上发布产品，并把产品提交到免费的目录站
- 制作带旁白的产品教程

使用它不需要营销经验。OMA 会用通俗的语言解释计划，只在它自己做不了的事情上询问你，并报告每个营销活动做了什么、带来了哪些变化。

<br>

## 🧭 工作流程

<table>
  <tr>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/bottle.webp" height="88" alt=""><br><b>1. 粘贴链接</b><br><sub>你的网站或 GitHub 仓库</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/spyglass.webp" height="88" alt=""><br><b>2. 研究</b><br><sub>品牌、市场、买家和渠道</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/playbook.webp" height="88" alt=""><br><b>3. 计划</b><br><sub>一份营销手册（playbook）和营销活动草案，由你确认</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/campaigns.webp" height="88" alt=""><br><b>4. 执行</b><br><sub>文章、社交帖子、视频、轮播图、教程、产品发布、目录站收录、回复买家、邮件通讯和 SEO 修复，全部为你完成</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/posts.webp" height="88" alt=""><br><b>5. 衡量</b><br><sub>读取结果，并调整计划</sub></td>
  </tr>
</table>

<br>

## 👀 看 OMA 如何工作

OMA 亲自完成营销工作。它研究你的市场，规划营销活动，撰写文章和社交帖子，制作视频、轮播图和教程，执行产品发布，把你的产品提交到目录站，回答买家的问题，发送邮件通讯，修复你的 SEO，并衡量哪些做法有效。你只需要做决定。

<table>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/05-paste-your-website.webp" width="100%" alt="粘贴你的网站"><br><sub><b>粘贴你的网站</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/08-it-writes-your-marketing-plan.webp" width="100%" alt="它撰写你的营销计划"><br><sub><b>它撰写你的营销计划</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/09-pick-a-campaign.webp" width="100%" alt="选择一个营销活动"><br><sub><b>选择一个营销活动</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/19-each-one-has-its-own-team.webp" width="100%" alt="每个营销活动都有自己的团队"><br><sub><b>每个营销活动都有自己的团队</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/20-what-the-agents-made.webp" width="100%" alt="智能体制作的内容"><br><sub><b>智能体制作的内容</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/22-every-draft-waits-for-your-ok.webp" width="100%" alt="每份草稿都等你批准"><br><sub><b>每份草稿都等你批准</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/32-your-whole-week-planned.webp" width="100%" alt="整周安排，一目了然"><br><sub><b>整周安排，一目了然</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/34-ask-for-a-change.webp" width="100%" alt="提出修改"><br><sub><b>提出修改</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/39-it-measures.webp" width="100%" alt="它衡量结果"><br><sub><b>它衡量结果</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/41-it-learns-and-changes-its-plan.webp" width="100%" alt="它不断学习并调整计划"><br><sub><b>它不断学习并调整计划</b></sub></td>
  </tr>
</table>

<br>

## 🎯 它能开展哪些营销活动

每一类营销活动都是一个 **play（打法）**：一套经过测试的固定流程，有自己的角色、日程、限制和衡量指标。OMA 会选择适合你业务的 play，你也可以要求使用其中任何一个。

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>📝 面向搜索的博客文章</h3>
      <sub><code>seo-blog-engine</code></sub><br><br>
      OMA 根据搜索数据和买家提出的问题来选定下一篇文章：一篇新文章、一篇公正的对比，或者对旧文章的更新。它会核查已发布文章中的事实，并在事实变化时更新文章。<br><br>
      <sub><b>发布到</b> WordPress、Ghost 或 Webflow · <b>衡量</b> 非品牌词点击量和注册量</sub>
    </td>
    <td width="50%" valign="top">
      <h3>🛠️ 技术 SEO 修复</h3>
      <sub><code>technical-seo-sweep</code></sub><br><br>
      OMA 每天像搜索引擎和 AI 爬虫那样读取你的网站，并维护一份统一的问题清单。它从源头解决每个问题的成因：提交一个拉取请求、修改已连接工具中的一项设置，或者给你一份精确的操作步骤。只有线上页面正确，并且 Google 也认可，一项修复才算完成。<br><br>
      <sub><b>拉取请求</b> 由你来合并</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🎙️ 创始人的 LinkedIn 和 X 帖子</h3>
      <sub><code>founder-posts</code></sub><br><br>
      你每周的素材，比如一次版本发布、一个数字、一个故事或一个观点，都会变成用你自己的口吻写成的帖子。OMA 会在最初几小时内回复评论，并把潜在客户转给你。<br><br>
      <sub><b>衡量</b> 每周的注册量</sub>
    </td>
    <td width="50%" valign="top">
      <h3>👂 在买家提问的地方作答</h3>
      <sub><code>buying-intent-listening</code></sub><br><br>
      OMA 会找到有人在寻找你这类产品的新帖子，并写出一份首先以帮助对方为目的的回答。只有在社区允许的地方，它才会提到你的产品名称。如果网站没有发帖 API，就由你用自己的账号发布写好的回答。<br><br>
      <sub><b>网站</b> Reddit、Hacker News、X、Threads、Stack Exchange、公开的 Facebook 群组</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🚀 Product Hunt 发布</h3>
      <sub><code>product-hunt-launch</code></sub><br><br>
      一份与你的账号规模和影响力相匹配的发布计划。OMA 会用你产品的真实截图和录屏制作产品页面、图库和首发宣传片，把宣传片放到你的 YouTube 频道，起草你的首条评论，给你的邮件列表发邮件，并为每条评论准备好回复，由你来发布。<br><br>
      <sub><b>其他免费发布平台</b> TinyLaunch、DevHunt、Peerlist、Fazier、Toolfound 等</sub>
    </td>
    <td width="50%" valign="top">
      <h3>📇 目录站收录</h3>
      <sub><code>directory-listings</code></sub><br><br>
      OMA 会把你的产品提交到适合它的免费目录站，从 Domain Rating（域名评级）最高的开始。它会为每份表单重新撰写文案，处理注册、邮件确认和验证码（CAPTCHA），并每周检查每个收录页面是否在线、是否链接回你的网站。<br><br>
      <sub><b>节奏</b> 第一天提交 5 个，之后每天 3 个</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🎬 产品教程</h3>
      <sub><code>tutorials</code></sub><br><br>
      OMA 会找出人们询问如何完成的任务，并针对每个任务，用你的真实应用录制一段带旁白的教程。当你的界面发生变化时，它会重新录制教程。<br><br>
      <sub><b>形式</b> 一段 YouTube 视频、一段竖屏 Short、一套幻灯片和一份文字指南</sub>
    </td>
    <td width="50%" valign="top">
      <h3>📸 产品和服务的社交媒体内容</h3>
      <sub><code>product-social</code></sub><br><br>
      适用于产品、应用或服务。OMA 会把你自己的照片、文件、屏幕画面和手机短片，以及它生成的图片，制作成用于 Instagram、TikTok 和 YouTube 的视频、轮播图和图片。每个视频的类型都与上一个不同，使用已获授权的音乐，并且在给你看之前，会先与你自己的图片进行核对。<br><br>
      <sub><b>形式</b> Reels、Shorts、TikTok 视频、16:9 视频、轮播图和单张图片</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <h3>🧪 自定义营销活动</h3>
      <sub>为你的业务专门设计</sub><br><br>
      在聊天中描述你的需求。OMA 会根据它的营销创意目录设计一个营销活动，并以上面的 play 作为参考。<br><br>
      <sub><b>开发中</b> 面向各个社交网络的帖子、邮件通讯、AI 回答中的可见度、短视频系列</sub>
    </td>
  </tr>
</table>

<br>

## 🛫 自动驾驶，由你掌控

<img src="../../oma-console/public/design-system/objects/wheel.webp" height="96" align="right" alt="">

每个营销活动都有一项设置，决定哪些事情需要等你处理。把它设为 **Yolo**，营销活动就会全自动运行。你可以随时更改这项设置。

| 模式 | 会发生什么 |
|---|---|
| **Approve**（审批） | 默认模式。智能体起草每条帖子、每封邮件或每个页面，由你审阅后再发出。开启 **Send replies without review**（回复无需审阅直接发送）后，回复会自动发出。 |
| **Control**（控制） | 只有你批准的内容才会发出。已排定的工作会暂停。 |
| **Yolo**（全自动） | 新草稿会自动获得批准。你可以在 Calendar（日历）中看到一切。 |

有些事情在任何模式下都要等你处理：产品发布、目录站条款，以及针对你网站的拉取请求。

控制台会显示每个营销活动在做什么：

- **Approvals**（审批）按照草稿在社交网络上的实际样子展示每份草稿。如果你跳过一份草稿，可以说明原因，OMA 会在之后的草稿中参考这个原因。
- **Calendar**（日历）把每条帖子显示在它上线的那一天。
- **History**（历史）保存所有已发出的内容，以及人们给出的回应。
- **Results**（结果）显示 OMA 做了什么、带来了哪些变化，最多可回看 90 天。
- 你网站上的**拉取请求**绝不会由 OMA 合并。只有你能合并它们。

<br>

## 💬 与 OMA 对话

<img src="../../oma-console/public/design-system/objects/ask-oma.webp" height="80" align="right" alt="">

首页就是与 OMA 的聊天。你可以用日常语言提出修改要求，例如“在 X 上少发一些”或“写一写我们的新定价”。OMA 会更新营销活动，并告诉你它改了什么。

你也可以通过 **WhatsApp**、**Telegram**、**Discord** 或 **Slack** 与 OMA 对话。当有事情需要你同意时，OMA 会在那里询问你。

<br>

## 📦 它为你托管的应用

OMA 可以在你的服务器上安装这些开源应用，把它们连接到你的营销活动，并使用它们。当某个计划需要你还没有的渠道时，比如博客或邮件通讯，OMA 会推荐相应的应用并说明原因。

<table>
  <tr>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/wordpress.png" width="72" alt="WordPress 标志"><br>
      <b>WordPress</b><br>
      <sub>网站和博客</sub>
      <p align="left">一开始就带有一个采用你品牌颜色、字体和标志的落地页。OMA 会在这里发布你的文章。</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/ghost.png" width="72" alt="Ghost 标志"><br>
      <b>Ghost</b><br>
      <sub>带会员和邮件通讯的博客</sub>
      <p align="left">WordPress 之外的另一种选择。OMA 通过它自己的 Ghost 集成进行发布。</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/listmonk.png" width="72" alt="Listmonk 标志"><br>
      <b>Listmonk</b><br>
      <sub>邮件通讯和邮件列表</sub>
      <p align="left">OMA 会发送已批准的邮件通讯，并统计订阅者数量。你只需添加一次邮件服务商。</p>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/umami.png" width="72" alt="Umami 标志"><br>
      <b>Umami</b><br>
      <sub>网站分析</sub>
      <p align="left">为还没有分析工具的网站提供注重隐私的分析：访问量、页面以及访客来源。</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/shlink.png" width="72" alt="Shlink 标志"><br>
      <b>Shlink</b><br>
      <sub>带点击统计的短链接</sub>
      <p align="left">OMA 可以在它分享的帖子中使用短链接，统计每条帖子带来的点击量。</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/openscreen.png" width="72" alt="OpenScreen 标志"><br>
      <b>OpenScreen</b><br>
      <sub>产品演示视频</sub>
      <p align="left">OMA 会录制你的网页应用，并加入光标移动、缩放和标注，用于产品演示和首发宣传片。</p>
    </td>
  </tr>
</table>

- **安装**：在控制台的 **Apps**（应用）页面安装，或运行 `oma apps install wordpress`。当营销活动需要邮件列表时，Listmonk 也可以自行安装。
- **固定版本。** 每个应用的版本都在目录中固定，每次安装后都会运行一次检查。
- **你自己的域名**，例如 `blog.example.com`。
- **备份**：使用 `oma apps backup` 备份应用数据。
- **重启。** 服务器重启后，应用会随 OMA 一起重新启动；应用崩溃时，Docker 会重启它。如果某个应用持续出错，OMA 会创建一条事件（incident），可选的 Maintenance（维护）智能体可以尝试修复。

如果你已经有博客或邮件通讯，请在营销活动的 **Setup → Connections**（设置 → 连接）中连接它，OMA 就会使用它。

<br>

## 🔌 模型和工具

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>🧠 任意模型</h3>
      使用你自己的密钥：OpenRouter、任何兼容 OpenAI 的端点，或 OMA 支持的其他提供商。所有营销活动可以共用一个模型，也可以为每个营销活动使用不同的模型。
    </td>
    <td width="33%" valign="top">
      <h3>🔗 1,000+ 应用</h3>
      通过 Composio 连接 Gmail、Search Console、LinkedIn、X、Reddit、YouTube 等应用。你也可以添加自己的 MCP 服务器。
    </td>
    <td width="33%" valign="top">
      <h3>🌐 真实的浏览器</h3>
      对于没有 API 的网站，OMA 可以使用完整的浏览器（可选的 Camofox）来登录、填写表单和读取页面。
    </td>
  </tr>
</table>

OMA 不会自行连接工具。如果某个账号已经在另一个营销活动中连接，OMA 会提议复用它，由你确认。

<br>

## 🔧 构建方式

每个营销活动都由一个小型 AI 智能体团队运行。每个智能体都有自己的角色、模型设置、工具和技能。团队负责人把工作拆分成营销活动任务看板上的卡片，由专员完成这些卡片。一名分析师每六小时读取一次营销活动的数据。

<p align="center">
  <img src="../assets/readme/agents/blob.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/stone.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/cloud.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/ball.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/clover.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/flower.webp" width="64" alt="">
</p>

**一项工作如何流转**

1. **你**在控制台或聊天应用（WhatsApp、Telegram、Discord 或 Slack）中提出要求。
2. **控制台**通过 Workspace API 把要求传给 **OMA Agent**。
3. **团队负责人**把卡片放到营销活动的任务看板上。**专员**用你的**模型**和**工具**（Composio、MCP、托管应用和浏览器）完成这些卡片。
4. 每份草稿都是一个**发布项**（publication），带有一个修订版本，并**由你批准**。
5. 发布者（publisher）把这个修订版本原样发布到**你的渠道**，并保存它的 URL。

| 组成部分 | 作用 |
|---|---|
| **控制台（Console）** | 一个运行在 Docker 中的 Next.js 应用，使用 3000 端口：聊天、审批、日历、结果。它只在 SQLite 中保存账号数据，既没有 Docker 套接字，也没有模型密钥。 |
| **OMA Agent** | 基于 [Hermes Agent](https://github.com/NousResearch/hermes-agent) 构建。它作为原生进程在 `oma` CLI 的监管程序（supervisor）下运行，每个角色对应一个配置档案（profile）。 |
| **Workspace API** | 只监听本地回环地址的私有 API。它保存品牌、营销手册、营销活动、工具连接和审批。 |
| **Play（打法）** | YAML 和 Markdown 文件：每类营销活动的角色、交付物、日程和限制。每个 play 都会固定它所使用的内容技能的版本。 |
| **发布项（Publication）** | 每条帖子、每封邮件或每个页面都是一条带有修订版本的记录。批准只对你看到的那个修订版本有效。发布之后，发布者会回读该内容，并保存它的 URL。 |
| **应用** | `oma apps` 会安装固定版本的应用，并把它们放在 Traefik 入口（ingress）之后。只有主机会接触 Docker。 |
| **数据** | 一切都在你安装目录的 `.oma/` 文件夹中：智能体状态、YAML 格式的营销活动、控制台数据库和应用数据。 |

工作质量来自智能体中写成文字的方法：

- **30 多项内容技能。** 每项技能制作一类素材，例如文章、LinkedIn 轮播图、X 串推（thread）、首发宣传片、屏幕教程、短视频或社交媒体图片。每项技能都附有完整的样例，以及每份草稿都必须通过的检查。
- **25 个渠道的平台规则。** 包括限制、格式和社区规则，从 LinkedIn 和 Reddit 到 Product Hunt 和 YouTube。
- **每件素材都体现你的品牌。** OMA 把你的品牌事实、语气、配色、标志、截图和字体保存在同一处，并用于每一件素材。
- **营销参考资料。** 涵盖 SEO、广告、开发信（cold email）、应用商店优化、客户流失、社交媒体等主题的资料库。

完整流程请参阅[架构指南](../architecture.md)。

<br>

## 🔒 你的数据始终属于你

<img src="../../oma-console/public/design-system/objects/lighthouse.webp" height="96" align="right" alt="">

- **自托管。** OMA 运行在你的服务器上。你的品牌、营销活动和草稿都留在你的安装文件夹中。
- **你的密钥。** 模型和工具的密钥保存在智能体配置档案的凭据文件中。Web 应用不保存这些密钥。
- **开源。** OMA 采用 Apache 2.0 许可证。

<br>

## ⚡ 快速开始

你需要一台 Linux 或 macOS 机器（amd64 或 arm64），装有 **Docker Engine 28 或更高版本**和 **Compose v2**，至少有 13 GB 可用磁盘空间，并准备好一个模型的 API 密钥。

### 1. 获取 OMA CLI

任选以下一种方式。它们安装的都是同一个 `oma` 二进制文件。

**通过 npm。** 这些方式安装的 `oma` 命令是一个小型 Node.js 启动器，因此 npm、pnpm、Yarn 和 Bun 都要求 `PATH` 中有 Node.js 18 或更高版本。Deno 不需要 Node.js。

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

**通过 PyPI。**

pipx

```sh
pipx install openmarketing.agency
```

uv

```sh
uv tool install openmarketing.agency
```

pip（在虚拟环境中）

```sh
pip install openmarketing.agency
```

**独立下载。** 从[版本索引](../../oma-cli/README.md#install-and-manage)中选择适合你平台的最新版本，下载适用于你操作系统的压缩包及其 `SHA256SUMS`，核对校验和，解压，然后运行：

```sh
./oma cli install
```

<details>
<summary>如果安装失败或找不到 <code>oma</code></summary>

- **以非管理员用户身份使用 npm** 会因 `EACCES` 失败，因为它会写入 `/usr/local`。不要使用 `sudo`。请用 `npm config set prefix ~/.npm-global` 设置用户级前缀，并把 `~/.npm-global/bin` 加入 `PATH`。在 Debian 和 Ubuntu 上，`nodejs` 软件包不包含 npm，请同时安装 `npm` 软件包。
- **Yarn 1：** 把 `yarn global bin` 输出的文件夹加入 `PATH`。
- **pnpm 和 Bun** 只在 `~/.bashrc` 中把自己的文件夹加入 `PATH`。请打开一个新的 shell。对于登录 shell 和脚本，请把同一行加入 `~/.profile`。
- **发布不到一天的版本：** pnpm 11 及更高版本，以及较新的 Deno，会跳过最近 24 小时内发布的 npm 版本。此时 pnpm 会安装上一个版本；要安装新版本，请指明版本号：`pnpm add -g openmarketing.agency@X.Y.Z`。Deno 则会报错并停止；请在 `deno install` 命令中加上 `--minimum-dependency-age=0`。
- **Deno：** 请让 `deno` 保留在 `PATH` 中。`oma` 命令每次运行时都会用到它。
- **pip：** 只有在虚拟环境激活时，`oma` 才在 `PATH` 中。请把该环境的 `bin` 文件夹加入 `PATH`，或者改用 pipx 或 uv。在 Debian 和 Ubuntu 上，`python3 -m venv` 需要 `python3-venv` 软件包。
- **pipx 和独立下载：** 运行 `pipx ensurepath` 或 `./oma cli install` 之后，请打开一个新的登录 shell，使 `~/.local/bin` 进入 `PATH`。
- **版本索引：** `versions` 列出面向所有平台的版本，`versionsByPlatform` 列出只面向部分平台发布的版本。请从这两个列表中选择支持你平台的最新版本。有了 CLI 之后，`oma cli versions` 会显示合并后的列表。

</details>

### 2. 安装并启动 OMA

在一个单独的文件夹中：

```sh
mkdir -p ~/oma && cd ~/oma
oma install
oma start
```

`oma install` 会下载一个约 2 GiB 的软件栈安装包，把 Agent 解压到这个文件夹，并把控制台镜像加载到 Docker 中。请为它预留至少 10 GB 可用空间。

### 3. 打开控制台

打开 **http://localhost:3000** ，然后：

1. 创建你的账号。密码至少需要 10 个字符，最多 72 字节，并包含一个大写字母、一个小写字母、一个数字和一个符号。你也可以在主机上用 `oma register --email you@example.com` 创建账号（[托管模式](../hosting-modes.md)）。
2. 设置智能体：你的模型提供商、模型和 API 密钥。
3. 粘贴你的网站或 GitHub 仓库链接。OMA 会开始研究。
4. 审阅计划并确认。

> [!IMPORTANT]
> 访问 Docker 就等于拥有主机的 root 权限。请在[专用账户](../../oma-cli/README.md#run-oma-under-a-dedicated-account)下运行 OMA，不要使用你的日常登录账户。

要升级 `oma` 命令，请使用当初安装它的包管理器，例如 `npm install -g openmarketing.agency@latest` 或 `pipx upgrade openmarketing.agency`。`oma cli upgrade` 只升级独立下载的版本。要升级 OMA 本身，请在你的 OMA 文件夹中运行 `oma upgrade`。

macOS 设置、升级、公网地址以及从源码构建的步骤，请参阅 **[自托管指南](../self-hosting.md)**。

<br>

## 📚 文档

完整文档是位于 [`oma-docs/`](../../oma-docs/) 的文档站点，包括**用户指南**（安装、公网访问、营销活动、应用，以及每一个 `oma` 命令和设置）和**贡献者指南**（你的第一次贡献、OMA 的内部工作原理、操作示例、开发环境搭建、测试、play 和版本发布）。要在本地阅读，请运行 `make docs-dev`，然后打开 http://localhost:3100 。

以下指南也以 Markdown 形式存放在仓库中：

| 指南 | 内容 |
|---|---|
| [自托管指南](../self-hosting.md) | 安装、升级、数据、自动启动、从源码构建 |
| [OMA CLI](../../oma-cli/README.md) | 每一个 `oma` 命令、版本发布、离线安装包 |
| [托管模式](../hosting-modes.md) | 把控制台放到公网地址上 |
| [入口（Ingress）](../ingress.md) | 托管应用的域名 |
| [架构](../architecture.md) | 控制台、智能体和任务看板如何协同工作 |
| [环境变量](../environment-variables.md) | 所有设置，集中在一处 |
| [Play（打法）](../../oma-agent/oma-bundle/skills/oma/oma-campaigns/plays/README.md) | 每一类营销活动，附完整示例 |

<br>

## 📄 许可证

Open Marketing Agency 以 [Apache License 2.0](../../LICENSE) 开源。部分内置技能带有各自的许可声明。
