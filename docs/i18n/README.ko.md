<p align="center">
  <a href="../../README.md">🇺🇸 EN</a> ·
  <a href="README.zh-CN.md">🇨🇳 简中</a> ·
  <a href="README.ja.md">🇯🇵 日本語</a> ·
  <a href="README.ko.md"><b>🇰🇷 한국어</b></a> ·
  <a href="README.fr.md">🇫🇷 FR</a> ·
  <a href="README.pt-BR.md">🇧🇷 PT-BR</a> ·
  <a href="README.tr.md">🇹🇷 TR</a> ·
  <a href="README.id.md">🇮🇩 ID</a> ·
  <a href="README.es.md">🇪🇸 ES</a> ·
  <a href="README.ar-EG.md">🇪🇬 العربية</a>
</p>

<p align="center">
  <img src="../assets/readme/banner.webp" alt="OMA: 마케팅을 오토파일럿으로. 내 서버에서 실행되는 오픈소스 마케팅 에이전시" width="100%">
</p>

<h1 align="center">Open Marketing Agency</h1>

<p align="center">
  내 서버에서 실행되는 오픈소스 마케팅 에이전시입니다.<br>
  웹사이트만 알려 주세요. 마케팅 캠페인을 계획하고 실행한 뒤 결과를 보여 줍니다.
</p>

<p align="center">
  <a href="#-빠른-시작"><b>빠른 시작</b></a> ·
  <a href="#-oma가-일하는-모습">화면</a> ·
  <a href="#-실행할-수-있는-캠페인">캠페인</a> ·
  <a href="#-원하는-방식의-오토파일럿">오토파일럿</a> ·
  <a href="#-대신-호스팅해-주는-앱">앱</a> ·
  <a href="#-구성-방식">구성 방식</a> ·
  <a href="../self-hosting.md">셀프 호스팅 가이드</a>
</p>

<p align="center">
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-276392?style=flat-square" alt="라이선스: Apache 2.0"></a>
  <a href="https://github.com/useoma/openmarketing.agency/releases"><img src="https://img.shields.io/github/v/release/useoma/openmarketing.agency?filter=v*&style=flat-square&color=59b7d0&label=release" alt="최신 릴리스"></a>
  <img src="https://img.shields.io/badge/self--hosted-yes-009c3e?style=flat-square" alt="셀프 호스팅">
  <img src="https://img.shields.io/badge/model-bring%20your%20own-a37605?style=flat-square" alt="원하는 모델 사용">
</p>

https://github.com/user-attachments/assets/4c27ffd6-4523-4345-b34a-5c413ff903d5

> [!NOTE]
> Open Marketing Agency는 활발히 개발 중입니다. 기능과 설치 단계는 릴리스마다 달라질 수 있습니다.

<br>

## 💡 Open Marketing Agency를 만든 이유

제품을 만드는 일과 그 제품을 마케팅하는 일은 각각 풀타임 업무입니다. 대부분의 소규모 팀과 1인 창업가에게는 첫 번째 일을 할 시간과 자원밖에 없습니다.

흔히 쓰는 방법은 저희에게 맞지 않았습니다. 에이전시는 비싸고, 어떻게 일하는지 볼 수도 없습니다. 마케팅 도구는 요청하면 게시물 작성을 도와주지만, 무엇을 쓸지, 어디에 올릴지, 언제 올릴지, 효과가 있었는지는 여전히 직접 판단해야 합니다.

저희는 일 전체를 해내는 소프트웨어를 원했습니다. 시장을 조사하고, 계획을 세우고, 콘텐츠를 만들고, 게시하고, 답글에 응답하고, 결과를 측정하는 소프트웨어입니다. 사람은 승인, 로그인, 결제처럼 사람이 꼭 필요한 결정만 내리면 됩니다.

또한 열려 있는 소프트웨어이기를 바랐습니다. 캠페인 유형마다 읽고 수정할 수 있는 플레이(play)가 문서로 작성되어 있습니다. OMA는 내 서버에서 내 모델 키로 실행되고, 데이터도 그곳에 남습니다.

<br>

## 🤝 어떤 도움이 되나요

OMA에 웹사이트나 GitHub 저장소를 알려 주세요. OMA는 제품과 시장, 그리고 구매자들이 대화하는 곳을 조사합니다. 그런 다음 계획을 제안하고, 확인을 받으면 다음과 같은 작업을 캠페인으로 실행합니다:

- 검색 트래픽을 가져오는 글과, 검색 엔진이 읽지 못하는 페이지의 수정
- 매주 직접 제공하는 소재로 만드는 LinkedIn 및 X 게시물
- 내 제품과 같은 제품을 찾는 사람들을 위한 답변
- Product Hunt 출시와 무료 디렉터리 등록
- 내레이션이 있는 제품 튜토리얼

마케팅 경험이 없어도 사용할 수 있습니다. OMA는 계획을 쉬운 말로 설명하고, 스스로 할 수 없는 일만 물어보며, 각 캠페인이 무엇을 했고 무엇이 달라졌는지 보고합니다.

<br>

## 🧭 작동 방식

<table>
  <tr>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/bottle.webp" height="88" alt=""><br><b>1. 링크 붙여넣기</b><br><sub>웹사이트 또는 GitHub 저장소</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/spyglass.webp" height="88" alt=""><br><b>2. 조사</b><br><sub>브랜드, 시장, 구매자, 채널</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/playbook.webp" height="88" alt=""><br><b>3. 계획</b><br><sub>확인할 플레이북과 캠페인 초안</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/campaigns.webp" height="88" alt=""><br><b>4. 실행</b><br><sub>글, 소셜 게시물, 동영상, 캐러셀, 튜토리얼, 출시, 디렉터리 등록, 구매자 답변, 뉴스레터, SEO 수정까지 모두 대신 합니다</sub></td>
    <td align="center" valign="top" width="20%"><img src="../../oma-console/public/design-system/objects/posts.webp" height="88" alt=""><br><b>5. 측정</b><br><sub>결과를 읽고 계획을 조정</sub></td>
  </tr>
</table>

<br>

## 👀 OMA가 일하는 모습

OMA가 마케팅 업무를 직접 합니다. 시장을 조사하고, 캠페인을 계획하고, 글과 소셜 게시물을 쓰고, 동영상과 캐러셀과 튜토리얼을 만들고, 출시를 진행하고, 디렉터리에 등록하고, 구매자의 질문에 답하고, 뉴스레터를 보내고, SEO를 고치고, 무엇이 효과가 있었는지 측정합니다. 사용자는 결정만 하면 됩니다.

<table>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/05-paste-your-website.webp" width="100%" alt="웹사이트 붙여넣기"><br><sub><b>웹사이트 붙여넣기</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/08-it-writes-your-marketing-plan.webp" width="100%" alt="마케팅 계획을 작성합니다"><br><sub><b>마케팅 계획을 작성합니다</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/09-pick-a-campaign.webp" width="100%" alt="캠페인 고르기"><br><sub><b>캠페인 고르기</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/19-each-one-has-its-own-team.webp" width="100%" alt="캠페인마다 전담 팀이 있습니다"><br><sub><b>캠페인마다 전담 팀이 있습니다</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/20-what-the-agents-made.webp" width="100%" alt="에이전트가 만든 것"><br><sub><b>에이전트가 만든 것</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/22-every-draft-waits-for-your-ok.webp" width="100%" alt="모든 초안은 내 승인을 기다립니다"><br><sub><b>모든 초안은 내 승인을 기다립니다</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/32-your-whole-week-planned.webp" width="100%" alt="한 주 전체의 계획"><br><sub><b>한 주 전체의 계획</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/34-ask-for-a-change.webp" width="100%" alt="변경 요청하기"><br><sub><b>변경 요청하기</b></sub></td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/39-it-measures.webp" width="100%" alt="결과를 측정합니다"><br><sub><b>결과를 측정합니다</b></sub></td>
    <td width="50%" align="center" valign="top"><img src="../assets/readme/screens/41-it-learns-and-changes-its-plan.webp" width="100%" alt="배우고 계획을 바꿉니다"><br><sub><b>배우고 계획을 바꿉니다</b></sub></td>
  </tr>
</table>

<br>

## 🎯 실행할 수 있는 캠페인

각 캠페인 유형은 하나의 **플레이**(play)입니다. 플레이는 고유한 역할, 일정, 한도, 측정 지표를 갖춘 검증된 루틴입니다. OMA가 비즈니스에 맞는 플레이를 고르며, 원하는 플레이를 직접 요청할 수도 있습니다.

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>📝 검색용 블로그 글</h3>
      <sub><code>seo-blog-engine</code></sub><br><br>
      OMA는 검색 데이터와 구매자가 하는 질문을 바탕으로 다음 글을 고릅니다. 새 글, 공정한 비교, 또는 오래된 글의 업데이트입니다. 게시된 글에 담긴 사실을 확인하고, 사실이 바뀌면 글을 업데이트합니다.<br><br>
      <sub><b>게시 위치</b> WordPress, Ghost 또는 Webflow · <b>측정</b> 비브랜드 클릭 수와 가입 수</sub>
    </td>
    <td width="50%" valign="top">
      <h3>🛠️ 기술 SEO 수정</h3>
      <sub><code>technical-seo-sweep</code></sub><br><br>
      OMA는 검색 엔진과 AI 크롤러가 읽는 방식 그대로 매일 사이트를 읽고, 문제를 하나의 목록으로 관리합니다. 각 원인은 근본이 되는 곳에서 고칩니다. 풀 리퀘스트를 올리거나, 연결된 도구의 설정을 바꾸거나, 직접 따라 할 수 있는 정확한 단계를 알려 줍니다. 실제 페이지가 올바르고 Google도 이를 인정해야 수정이 완료된 것으로 봅니다.<br><br>
      <sub><b>풀 리퀘스트</b> 병합은 직접 합니다</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🎙️ 창업자의 LinkedIn 및 X 게시물</h3>
      <sub><code>founder-posts</code></sub><br><br>
      릴리스, 숫자, 이야기, 의견처럼 매주 제공하는 소재가 본인의 말투로 쓴 게시물이 됩니다. OMA는 처음 몇 시간 안에 댓글에 답하고, 잠재 고객을 본인에게 전달합니다.<br><br>
      <sub><b>측정</b> 매주 가입 수</sub>
    </td>
    <td width="50%" valign="top">
      <h3>👂 구매자가 묻는 곳에서 답변</h3>
      <sub><code>buying-intent-listening</code></sub><br><br>
      OMA는 내 제품과 같은 제품을 찾는 새 스레드를 발견하고, 도움이 되는 것을 최우선으로 하는 답변을 작성합니다. 제품 이름은 커뮤니티가 허용하는 곳에서만 언급합니다. 게시용 API가 없는 곳에서는 완성된 답변을 본인 계정으로 직접 게시합니다.<br><br>
      <sub><b>사이트</b> Reddit, Hacker News, X, Threads, Stack Exchange, 공개 Facebook 그룹</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🚀 Product Hunt 출시</h3>
      <sub><code>product-hunt-launch</code></sub><br><br>
      계정과 도달 범위의 규모에 맞춘 출시 계획입니다. OMA는 제품의 실제 캡처로 페이지, 갤러리, 출시 영상을 만들고, 영상을 내 YouTube 채널에 올리고, 첫 댓글의 초안을 쓰고, 메일링 리스트에 이메일을 보내고, 각 댓글에 직접 게시할 수 있도록 답글을 준비합니다.<br><br>
      <sub><b>기타 무료 출시 사이트</b> TinyLaunch, DevHunt, Peerlist, Fazier, Toolfound 등</sub>
    </td>
    <td width="50%" valign="top">
      <h3>📇 디렉터리 등록</h3>
      <sub><code>directory-listings</code></sub><br><br>
      OMA는 제품에 맞는 무료 디렉터리에 Domain Rating이 높은 순서대로 제품을 등록합니다. 양식마다 문구를 새로 쓰고, 계정 가입, 이메일 확인, CAPTCHA를 처리하며, 각 등록 페이지가 공개되어 있고 내 사이트로 링크되어 있는지 매주 확인합니다.<br><br>
      <sub><b>속도</b> 첫날 5건, 이후 하루 3건</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🎬 제품 튜토리얼</h3>
      <sub><code>tutorials</code></sub><br><br>
      OMA는 사람들이 방법을 묻는 작업을 찾아, 작업마다 실제 앱을 사용하는 내레이션 튜토리얼을 녹화합니다. 화면이 바뀌면 튜토리얼을 다시 녹화합니다.<br><br>
      <sub><b>형식</b> YouTube 동영상, 세로형 Short, 슬라이드, 글로 된 가이드</sub>
    </td>
    <td width="50%" valign="top">
      <h3>📸 제품 및 서비스 소셜 콘텐츠</h3>
      <sub><code>product-social</code></sub><br><br>
      제품, 앱 또는 서비스를 위한 것입니다. OMA는 내 사진, 파일, 화면, 휴대폰 클립과 OMA가 생성한 이미지를 Instagram, TikTok, YouTube용 동영상, 캐러셀, 이미지로 만듭니다. 동영상은 매번 이전과 다른 유형이고, 라이선스를 받은 음악을 사용하며, 보여 주기 전에 내 원본 이미지와 대조해 확인합니다.<br><br>
      <sub><b>형식</b> 릴스, Shorts, TikTok 동영상, 16:9 동영상, 캐러셀, 단일 이미지</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <h3>🧪 맞춤 캠페인</h3>
      <sub>내 비즈니스에 맞춘 설계</sub><br><br>
      필요한 것을 채팅으로 설명해 주세요. OMA는 마케팅 아이디어 카탈로그를 바탕으로 캠페인을 설계하고, 위의 플레이를 참고 자료로 사용합니다.<br><br>
      <sub><b>개발 중</b> 모든 소셜 네트워크용 게시물, 뉴스레터, AI 답변 노출, 짧은 동영상 시리즈</sub>
    </td>
  </tr>
</table>

<br>

## 🛫 원하는 방식의 오토파일럿

<img src="../../oma-console/public/design-system/objects/wheel.webp" height="96" align="right" alt="">

각 캠페인에는 무엇이 내 확인을 기다릴지 정하는 설정이 하나 있습니다. 이를 **Yolo**로 설정하면 캠페인이 완전한 오토파일럿으로 실행됩니다. 설정은 언제든지 바꿀 수 있습니다.

| 모드 | 동작 |
|---|---|
| **Approve**(승인) | 기본값입니다. 에이전트가 게시물, 이메일, 페이지의 초안을 작성하고, 게시하거나 보내기 전에 사용자가 검토합니다. 답글이 자동으로 게시되게 하려면 **Send replies without review**(검토 없이 답글 보내기)를 켜세요. |
| **Control**(통제) | 승인한 것만 게시되거나 발송됩니다. 예약된 작업은 일시 중지됩니다. |
| **Yolo**(완전 자동) | 새 초안이 자동으로 승인됩니다. Calendar(캘린더)에서 모든 것을 볼 수 있습니다. |

어떤 모드에서든 내 확인을 기다리는 것이 있습니다. 제품 출시, 디렉터리 약관, 그리고 내 사이트에 대한 풀 리퀘스트입니다.

콘솔은 각 캠페인이 하는 일을 보여 줍니다:

- **Approvals**(승인)는 각 초안을 소셜 네트워크에 표시될 모습 그대로 보여 줍니다. 초안을 건너뛸 때 이유를 남길 수 있으며, OMA는 그 이유를 다음 초안에 반영합니다.
- **Calendar**(캘린더)는 모든 게시물을 공개되는 날짜에 표시합니다.
- **History**(기록)는 게시되거나 발송된 모든 것과 사람들이 남긴 답변을 보관합니다.
- **Results**(결과)는 OMA가 무엇을 했고 무엇이 달라졌는지 최대 90일 전까지 보여 줍니다.
- 내 사이트에 대한 **풀 리퀘스트**는 OMA가 절대 병합하지 않습니다. 병합은 사용자만 합니다.

<br>

## 💬 OMA와 대화하기

<img src="../../oma-console/public/design-system/objects/ask-oma.webp" height="80" align="right" alt="">

홈은 OMA와의 채팅입니다. “X에는 게시물을 줄여 줘”나 “새 요금에 대해 써 줘”처럼 평소 쓰는 말로 변경을 요청할 수 있습니다. OMA는 캠페인을 업데이트하고 무엇을 바꿨는지 알려 줍니다.

**WhatsApp**, **Telegram**, **Discord**, **Slack**에서도 OMA와 대화할 수 있습니다. 동의가 필요한 일이 있으면 OMA가 그곳에서 물어봅니다.

<br>

## 📦 대신 호스팅해 주는 앱

OMA는 다음 오픈소스 앱을 내 서버에 설치하고, 캠페인에 연결해 사용할 수 있습니다. 블로그나 뉴스레터처럼 아직 없는 채널이 계획에 필요하면, OMA가 알맞은 앱을 제안하고 그 이유를 설명합니다.

<table>
  <tr>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/wordpress.png" width="72" alt="WordPress 로고"><br>
      <b>WordPress</b><br>
      <sub>웹사이트 및 블로그</sub>
      <p align="left">브랜드의 색상, 글꼴, 로고를 적용한 랜딩 페이지로 시작합니다. OMA는 이곳에 글을 게시합니다.</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/ghost.png" width="72" alt="Ghost 로고"><br>
      <b>Ghost</b><br>
      <sub>회원 기능과 뉴스레터가 있는 블로그</sub>
      <p align="left">WordPress의 대안입니다. OMA는 자체 Ghost 연동을 통해 게시합니다.</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/listmonk.png" width="72" alt="Listmonk 로고"><br>
      <b>Listmonk</b><br>
      <sub>뉴스레터 및 메일링 리스트</sub>
      <p align="left">OMA가 승인된 뉴스레터를 보내고 구독자 수를 셉니다. 메일 제공업체는 한 번만 추가하면 됩니다.</p>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/umami.png" width="72" alt="Umami 로고"><br>
      <b>Umami</b><br>
      <sub>웹사이트 분석</sub>
      <p align="left">아직 분석 도구가 없는 사이트를 위한, 개인정보를 존중하는 분석입니다. 방문 수, 페이지, 유입 경로를 보여 줍니다.</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/shlink.png" width="72" alt="Shlink 로고"><br>
      <b>Shlink</b><br>
      <sub>클릭 수를 세는 짧은 링크</sub>
      <p align="left">OMA는 공유하는 게시물에 짧은 링크를 사용해 각 게시물이 가져온 클릭 수를 셀 수 있습니다.</p>
    </td>
    <td width="33%" valign="top" align="center">
      <img src="../assets/readme/apps/openscreen.png" width="72" alt="OpenScreen 로고"><br>
      <b>OpenScreen</b><br>
      <sub>제품 데모 영상</sub>
      <p align="left">OMA는 제품 데모와 출시 영상을 위해 커서 움직임, 확대, 설명 표시를 넣어 웹 앱을 녹화합니다.</p>
    </td>
  </tr>
</table>

- **설치**: 콘솔의 **Apps**(앱) 페이지에서 설치하거나 `oma apps install wordpress`를 실행합니다. 캠페인에 메일링 리스트가 필요하면 Listmonk가 스스로 설치될 수도 있습니다.
- **고정된 버전.** 각 앱의 버전은 카탈로그에 고정되어 있으며, 설치할 때마다 검사가 실행됩니다.
- **나만의 도메인**, 예: `blog.example.com`.
- **백업**: `oma apps backup`으로 앱 데이터를 백업합니다.
- **재시작.** 서버를 재부팅하면 앱이 OMA와 함께 다시 시작되고, 앱이 비정상 종료되면 Docker가 다시 시작합니다. 앱이 계속 실패하면 OMA가 인시던트를 열고, 선택 사항인 Maintenance(유지 관리) 에이전트가 해결을 시도할 수 있습니다.

이미 블로그나 뉴스레터가 있다면 캠페인의 **Setup → Connections**(설정 → 연결)에서 연결하세요. 그러면 OMA가 그것을 사용합니다.

<br>

## 🔌 모델과 도구

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>🧠 어떤 모델이든</h3>
      내 키를 사용하세요. OpenRouter, 모든 OpenAI 호환 엔드포인트, 또는 OMA가 지원하는 다른 제공업체를 쓸 수 있습니다. 모든 캠페인에 하나의 모델을 쓰거나 캠페인마다 다른 모델을 쓸 수 있습니다.
    </td>
    <td width="33%" valign="top">
      <h3>🔗 1,000개 이상의 앱</h3>
      Composio를 통해 Gmail, Search Console, LinkedIn, X, Reddit, YouTube 등을 연결하세요. 자체 MCP 서버도 추가할 수 있습니다.
    </td>
    <td width="33%" valign="top">
      <h3>🌐 진짜 브라우저</h3>
      API가 없는 사이트에서는 OMA가 모든 기능을 갖춘 브라우저(선택 사항인 Camofox)를 사용해 로그인하고, 양식을 작성하고, 페이지를 읽을 수 있습니다.
    </td>
  </tr>
</table>

OMA는 스스로 도구를 연결하지 않습니다. 다른 캠페인에 이미 연결된 계정이 있으면 OMA가 재사용을 제안하고, 사용자가 확인합니다.

<br>

## 🔧 구성 방식

각 캠페인은 AI 에이전트로 이루어진 작은 팀으로 실행됩니다. 에이전트마다 역할과 고유한 모델 설정, 도구, 스킬이 있습니다. 팀 리드는 일을 캠페인 작업 보드의 카드로 나누고, 전문 에이전트들이 카드를 처리합니다. 분석가는 여섯 시간마다 캠페인의 수치를 읽습니다.

<p align="center">
  <img src="../assets/readme/agents/blob.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/stone.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/cloud.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/ball.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/clover.webp" width="64" alt="">&nbsp;&nbsp;
  <img src="../assets/readme/agents/flower.webp" width="64" alt="">
</p>

**작업이 진행되는 과정**

1. **사용자**가 콘솔이나 채팅 앱(WhatsApp, Telegram, Discord, Slack)에서 요청합니다.
2. **콘솔**이 Workspace API를 통해 요청을 **OMA Agent**에 전달합니다.
3. **팀 리드**가 캠페인의 작업 보드에 카드를 올립니다. **전문 에이전트**들이 사용자의 **모델**과 **도구**(Composio, MCP, 호스팅된 앱, 브라우저)로 카드를 처리합니다.
4. 각 초안은 하나의 리비전을 가진 **게시 항목**(publication)이며, **사용자가 승인**합니다.
5. 퍼블리셔가 바로 그 리비전을 **내 채널**에 게시하고 URL을 저장합니다.

| 구성 요소 | 하는 일 |
|---|---|
| **콘솔(Console)** | Docker에서 포트 3000으로 실행되는 Next.js 앱입니다. 채팅, 승인, 캘린더, 결과를 제공합니다. SQLite에는 계정 데이터만 저장합니다. Docker 소켓도 모델 키도 갖고 있지 않습니다. |
| **OMA Agent** | [Hermes Agent](https://github.com/NousResearch/hermes-agent)를 기반으로 합니다. `oma` CLI의 슈퍼바이저 아래에서 네이티브 프로세스로 실행되며, 역할마다 프로필이 하나씩 있습니다. |
| **Workspace API** | 루프백에서 동작하는 비공개 API입니다. 브랜드, 플레이북, 캠페인, 도구 연결, 승인을 보관합니다. |
| **플레이(Play)** | YAML 및 Markdown 파일로, 각 캠페인 유형의 역할, 결과물, 일정, 한도를 담고 있습니다. 각 플레이는 사용하는 콘텐츠 스킬의 버전을 고정합니다. |
| **게시 항목(Publication)** | 게시물, 이메일, 페이지는 각각 리비전이 있는 레코드입니다. 승인은 사용자가 본 바로 그 리비전에 적용됩니다. 게시한 뒤 퍼블리셔가 해당 항목을 다시 읽어 보고 URL을 저장합니다. |
| **앱** | `oma apps`는 버전이 고정된 앱을 Traefik 인그레스 뒤에 설치합니다. Docker는 호스트만 다룹니다. |
| **데이터** | 모든 것이 설치 위치의 `.oma/` 폴더에 있습니다. 에이전트 상태, YAML로 된 캠페인, 콘솔 데이터베이스, 앱 데이터입니다. |

작업의 품질은 에이전트에 문서로 담긴 방법론에서 나옵니다:

- **30개 이상의 콘텐츠 스킬.** 각 스킬은 글, LinkedIn 캐러셀, X 스레드, 출시 영상, 화면 튜토리얼, 짧은 동영상, 소셜 비주얼처럼 한 종류의 에셋을 만듭니다. 각 스킬에는 완성된 예시와 모든 초안이 통과해야 하는 검사가 있습니다.
- **25개 채널의 플랫폼 규칙.** LinkedIn과 Reddit부터 Product Hunt와 YouTube까지, 제한, 형식, 커뮤니티 규칙을 담고 있습니다.
- **모든 에셋에 담기는 내 브랜드.** OMA는 브랜드의 사실 정보, 어조, 색상 팔레트, 로고, 스크린샷, 글꼴을 한곳에 보관하고 모든 에셋에 사용합니다.
- **마케팅 참고 자료.** SEO, 광고, 콜드 이메일, 앱 스토어 최적화, 고객 이탈, 소셜 미디어 등에 관한 라이브러리입니다.

전체 흐름은 [아키텍처 가이드](../architecture.md)를 참고하세요.

<br>

## 🔒 데이터는 언제나 내 것

<img src="../../oma-console/public/design-system/objects/lighthouse.webp" height="96" align="right" alt="">

- **셀프 호스팅.** OMA는 내 서버에서 실행됩니다. 브랜드, 캠페인, 초안은 설치 폴더에 남습니다.
- **내 키.** 모델과 도구의 키는 에이전트 프로필의 자격 증명 파일에 저장됩니다. 웹 앱은 키를 보관하지 않습니다.
- **오픈소스.** OMA는 Apache 2.0 라이선스로 제공됩니다.

<br>

## ⚡ 빠른 시작

**Docker Engine 28 이상**과 **Compose v2**가 설치된 Linux 또는 macOS 컴퓨터(amd64 또는 arm64), 최소 13 GB의 여유 디스크 공간, 그리고 모델용 API 키가 필요합니다.

### 1. OMA CLI 받기

다음 중 하나를 사용하세요. 모두 같은 `oma` 바이너리를 설치합니다.

**npm에서.** 이 방법으로 설치되는 `oma` 명령은 작은 Node.js 실행기이므로, npm, pnpm, Yarn, Bun은 모두 `PATH`에 Node.js 18 이상이 필요합니다. Deno는 Node.js가 필요 없습니다.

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

**PyPI에서.**

pipx

```sh
pipx install openmarketing.agency
```

uv

```sh
uv tool install openmarketing.agency
```

pip, 가상 환경 안에서

```sh
pip install openmarketing.agency
```

**독립 실행형 다운로드로.** [릴리스 인덱스](../../oma-cli/README.md#install-and-manage)에서 플랫폼에 맞는 최신 버전을 고르고, 운영 체제에 맞는 아카이브와 해당 `SHA256SUMS`를 다운로드하고, 체크섬을 확인하고, 압축을 푼 다음 실행하세요:

```sh
./oma cli install
```

<details>
<summary>설치에 실패하거나 <code>oma</code>를 찾을 수 없는 경우</summary>

- **관리자가 아닌 사용자로 npm을 쓰면** `/usr/local`에 쓰기 때문에 `EACCES` 오류로 실패합니다. `sudo`는 사용하지 마세요. `npm config set prefix ~/.npm-global`로 사용자 프리픽스를 설정하고 `~/.npm-global/bin`을 `PATH`에 추가하세요. Debian과 Ubuntu에서는 `nodejs` 패키지에 npm이 포함되어 있지 않으므로 `npm` 패키지도 설치하세요.
- **Yarn 1:** `yarn global bin`이 출력하는 폴더를 `PATH`에 추가하세요.
- **pnpm과 Bun**은 자신의 폴더를 `~/.bashrc`에서만 `PATH`에 추가합니다. 새 셸을 여세요. 로그인 셸과 스크립트를 위해서는 같은 줄을 `~/.profile`에 추가하세요.
- **나온 지 하루가 안 된 릴리스:** pnpm 11 이상과 최신 Deno는 최근 24시간 안에 게시된 npm 버전을 건너뜁니다. 이때 pnpm은 이전 릴리스를 설치합니다. 새 릴리스를 받으려면 버전을 지정하세요: `pnpm add -g openmarketing.agency@X.Y.Z`. Deno는 오류를 내고 멈춥니다. `deno install` 명령에 `--minimum-dependency-age=0`을 추가하세요.
- **Deno:** `deno`를 `PATH`에 유지하세요. `oma` 명령은 실행될 때마다 이를 사용합니다.
- **pip:** `oma`는 가상 환경이 활성화되어 있는 동안에만 `PATH`에 있습니다. 그 환경의 `bin` 폴더를 `PATH`에 추가하거나 pipx 또는 uv를 사용하세요. Debian과 Ubuntu에서 `python3 -m venv`를 쓰려면 `python3-venv` 패키지가 필요합니다.
- **pipx와 독립 실행형 다운로드:** `pipx ensurepath` 또는 `./oma cli install`을 실행한 뒤, `~/.local/bin`이 `PATH`에 포함되도록 새 로그인 셸을 여세요.
- **릴리스 인덱스:** `versions`에는 모든 플랫폼용 릴리스가, `versionsByPlatform`에는 일부 플랫폼용으로만 게시된 릴리스가 나열됩니다. 두 목록 중에서 내 플랫폼을 지원하는 가장 최신 버전을 고르세요. CLI를 받은 뒤에는 `oma cli versions`가 합쳐진 목록을 보여 줍니다.

</details>

### 2. OMA 설치 및 시작

OMA만을 위한 폴더에서:

```sh
mkdir -p ~/oma && cd ~/oma
oma install
oma start
```

`oma install`은 약 2 GiB 크기의 스택 번들을 다운로드하고, Agent를 이 폴더에 풀고, 콘솔 이미지를 Docker에 불러옵니다. 이를 위해 최소 10 GB의 여유 공간을 확보하세요.

### 3. 콘솔 열기

브라우저에서 **http://localhost:3000** 주소를 여세요:

1. 계정을 만드세요. 비밀번호는 10자 이상, 72바이트 이하여야 하며 대문자, 소문자, 숫자, 기호가 각각 하나씩 포함되어야 합니다. 호스트에서 `oma register --email you@example.com`으로 계정을 만들 수도 있습니다([호스팅 모드](../hosting-modes.md)).
2. 에이전트를 설정하세요: 모델 제공업체, 모델, API 키.
3. 웹사이트나 GitHub 저장소를 붙여넣으세요. OMA가 조사를 시작합니다.
4. 계획을 검토하고 확정하세요.

> [!IMPORTANT]
> Docker 접근 권한은 호스트의 root 권한과 같습니다. OMA는 평소에 쓰는 로그인 계정이 아니라 [전용 계정](../../oma-cli/README.md#run-oma-under-a-dedicated-account)으로 실행하세요.

`oma` 명령을 업그레이드하려면 설치할 때 쓴 패키지 관리자를 사용하세요. 예를 들어 `npm install -g openmarketing.agency@latest` 또는 `pipx upgrade openmarketing.agency`입니다. `oma cli upgrade`는 독립 실행형 다운로드만 업그레이드합니다. OMA 자체를 업그레이드하려면 OMA 폴더에서 `oma upgrade`를 실행하세요.

macOS 설정, 업그레이드, 공개 주소, 소스에서 빌드하는 단계는 [**셀프 호스팅 가이드**](../self-hosting.md)에 있습니다.

<br>

## 📚 문서

전체 문서는 [`oma-docs/`](../../oma-docs/)에 있는 문서 사이트입니다. **사용자 가이드**(설치, 공개 접근, 캠페인, 앱, 모든 `oma` 명령과 설정)와 **기여자 가이드**(첫 기여, OMA의 내부 작동 방식, 레시피, 개발 환경 설정, 테스트, 플레이, 릴리스)로 이루어져 있습니다. 로컬에서 읽으려면 `make docs-dev`를 실행하고 http://localhost:3100 주소를 여세요.

다음 가이드는 저장소에 Markdown으로도 있습니다:

| 가이드 | 내용 |
|---|---|
| [셀프 호스팅 가이드](../self-hosting.md) | 설치, 업그레이드, 데이터, 자동 시작, 소스에서 빌드 |
| [OMA CLI](../../oma-cli/README.md) | 모든 `oma` 명령, 릴리스, 오프라인 번들 |
| [호스팅 모드](../hosting-modes.md) | 콘솔을 공개 주소에 올리기 |
| [인그레스](../ingress.md) | 호스팅된 앱의 도메인 |
| [아키텍처](../architecture.md) | 콘솔, 에이전트, 작업 보드가 함께 작동하는 방식 |
| [환경 변수](../environment-variables.md) | 모든 설정을 한곳에 |
| [플레이](../../oma-agent/oma-bundle/skills/oma/oma-campaigns/plays/README.md) | 각 캠페인 유형과 구체적인 예시 |

<br>

## 📄 라이선스

Open Marketing Agency는 [Apache License 2.0](../../LICENSE)에 따라 공개된 오픈소스입니다. 함께 제공되는 일부 스킬에는 별도의 라이선스 고지가 있습니다.
