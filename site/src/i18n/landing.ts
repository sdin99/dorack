// Strings for the landing page (src/components/Landing.astro).
//
// English and Korean share one component, so the only things that differ
// between / and /ko/ are this file and the screenshots in src/assets/shots.
// Everything here is plain text. Where a sentence needs an element inside it,
// split the sentence around it.
//
// Korean follows site/STYLE.md. Words from the app (연결, 마운트, 유효기간) match
// web/src/i18n/locales. Node names stay in English on both pages.

export const landing = {
  en: {
    lang: "en",
    title: "Dorack: your infrastructure topology at a glance",
    description:
      "Dorack draws your servers, virtual machines, Kubernetes and apps in one topology, with their status, connections and runbooks. Self-hosted and open source.",
    docsHref: "/docs/",
    homeAria: "Dorack home",
    navAria: "On this page",
    navAgent: "Monitoring",
    navRunbook: "Runbooks",
    navAi: "AI connections",
    navInstall: "Install",
    navDocs: "Docs",
    langSwitchLabel: "한국어",
    langSwitchHref: "/ko/",
    themeLabel: "Theme",
    themeLight: "Light",
    themeDark: "Dark",
    heroTitle1: "When the NAS goes down,",
    heroTitle2: "what goes down with it?",
    heroLede:
      "Dorack draws your servers, virtual machines, Kubernetes and apps in one topology. Status, connections and the way to fix things are all in the same place.",
    ctaInstall: "Install",
    ctaDocs: "Read the docs",
    mapAria: "Example",
    mapNormal: "Normal",
    mapDown: "NAS down",
    mapHint: "Select a node to see its connections.",
    agentTitle: "Servers report in every 5 seconds",
    agentBody:
      "Install dorack-agent on a Linux or Windows server, and its CPU, memory and disk use appear on the node. On Linux, Docker containers can be listed as well. The agent opens no port and runs no commands from Dorack.",
    agentShotSum: "Node overview: the agent is reporting, CPU 18%, memory 33%, disk 44%",
    agentShotCheck:
      "Monitoring settings: the agent is reporting, with the server name and operating system",
    agentFact1: "Devices without an agent",
    agentFact1Body: "TCP and HTTP checks confirm that they respond.",
    agentFact2: "Kubernetes and Proxmox",
    agentFact2Body: "Dorack reads status from their APIs.",
    agentFact3: "When something fails",
    agentFact3Body: "The app raises an alert and keeps a record.",
    runbookTitle: "Keep the fix next to the node",
    runbookBody:
      "Write runbooks in Markdown and link them to nodes. Open a node that failed, and its runbook is right there. You can sync runbooks with a Git repository and look back through earlier versions.",
    runbookShot: "A runbook for when the NAS stops responding, with links to the nodes it mentions",
    aiTitle: "AI sees only the nodes you pick",
    aiBody:
      "Connect Claude or Codex over MCP. You choose which nodes to share and for how long, and whether AI can only read or also change runbooks and nodes, with or without your approval. Everything is off until you turn it on.",
    aiShot: "Choosing the nodes to share with AI and how long the access lasts",
    installTitle: "Runs on your own server",
    installBody:
      "All you need is an x86-64 or ARM64 server with Docker. Your data stays in PostgreSQL on your server.",
    installCopy: "Copy",
    installCopied: "Copied",
    installAfterPre: "Then open ",
    installAfterMid:
      " on the server and sign in as admin. The password is the value of DORACK_ADMIN_PASSWORD in ",
    installAfterPost: ".",
    installMorePre: "To open it from other computers or run it on Kubernetes, see the ",
    installMoreLink: "documentation",
    installMorePost: ".",
    footLicense: "License (AGPL-3.0)",
    healthy: "Healthy",
    error: "Error",
    issue: "Active issue",
    timeout: "No response in time",
    status: "Status",
    links: "Connections",
    runbooks: "Runbooks",
    mount: "Mount",
    open: "Open",
    noLinks: "No connections to other nodes.",
    noRunbook: "No linked runbooks.",
    lastRun: "Last run succeeded",
    agent: "Agent",
    bookNas: "When the NAS stops responding",
    bookBackup: "Check the nightly backup",
    bookWorker: "Replace a worker node",
  },
  ko: {
    lang: "ko",
    title: "Dorack: 한눈에 보는 인프라 토폴로지",
    description:
      "Dorack은 서버, 가상 머신, 쿠버네티스, 앱을 토폴로지 하나로 그리고 상태와 연결, 런북을 함께 보여 줍니다. 직접 설치해서 쓰는 오픈소스입니다.",
    docsHref: "/ko/docs/",
    homeAria: "Dorack 홈",
    navAria: "이 페이지의 내용",
    navAgent: "모니터링",
    navRunbook: "런북",
    navAi: "AI 연결",
    navInstall: "설치",
    navDocs: "문서",
    langSwitchLabel: "English",
    langSwitchHref: "/",
    themeLabel: "테마",
    themeLight: "라이트",
    themeDark: "다크",
    heroTitle1: "NAS가 멈추면",
    heroTitle2: "무엇이 같이 멈추나요?",
    heroLede: "Dorack은 서버, 가상 머신, 쿠버네티스, 앱을 토폴로지 하나로 그립니다. 상태와 연결, 고치는 방법까지 같은 자리에서 봅니다.",
    ctaInstall: "설치하기",
    ctaDocs: "문서 보기",
    mapAria: "예시 상황",
    mapNormal: "평소",
    mapDown: "NAS 장애",
    mapHint: "노드를 누르면 연결이 보입니다.",
    agentTitle: "서버가 5초마다 상태를 보냅니다",
    agentBody:
      "Linux나 Windows 서버에 dorack-agent를 설치하면 CPU, 메모리, 디스크 사용량이 노드에 바로 나타납니다. Linux에서는 Docker 컨테이너도 볼 수 있습니다. 에이전트는 포트를 열지 않고 임의의 명령도 받지 않습니다.",
    agentShotSum: "노드 개요: 에이전트 정상 수신 중, CPU 18%, 메모리 33%, 디스크 44%",
    agentShotCheck: "모니터링 설정: 에이전트 정상 수신 중, 서버 이름과 운영체제",
    agentFact1: "설치할 수 없는 장비",
    agentFact1Body: "TCP와 HTTP로 응답을 확인합니다.",
    agentFact2: "쿠버네티스와 Proxmox",
    agentFact2Body: "각 API에서 상태를 읽습니다.",
    agentFact3: "장애가 나면",
    agentFact3Body: "앱 알림으로 알려 주고 기록을 남깁니다.",
    runbookTitle: "고치는 방법을 그 노드 옆에 둡니다",
    runbookBody:
      "런북은 마크다운으로 쓰고 노드에 연결합니다. 장애가 난 노드를 열면 그 노드의 런북이 바로 보입니다. Git 저장소와 동기화하고, 이전 버전도 다시 볼 수 있습니다.",
    runbookShot: "NAS가 응답하지 않을 때 보는 런북. 본문에 나온 노드로 바로 이동할 수 있습니다",
    aiTitle: "AI에게는 고른 노드만 보여 줍니다",
    aiBody:
      "Claude나 Codex를 MCP로 연결합니다. 공유할 노드와 기간을 정하고, 읽기만 허용할지 런북과 노드를 바꾸는 것까지 허용할지 고릅니다. 바꾸기 전에 승인을 받게 할 수도 있습니다. 직접 켜기 전에는 모두 꺼져 있습니다.",
    aiShot: "AI와 공유할 노드와 유효기간을 고르는 화면",
    installTitle: "내 서버에서 실행합니다",
    installBody: "Docker를 설치한 x86-64 또는 ARM64 서버만 있으면 됩니다. 데이터는 내 서버의 PostgreSQL에 저장됩니다.",
    installCopy: "복사",
    installCopied: "복사함",
    installAfterPre: "설치한 서버에서 ",
    installAfterMid: " 주소를 열고 admin으로 로그인합니다. 비밀번호는 DORACK_ADMIN_PASSWORD 값이며, 다음 파일에 있습니다: ",
    installAfterPost: ".",
    installMorePre: "다른 컴퓨터에서 접속하거나 쿠버네티스에 설치하는 방법은 ",
    installMoreLink: "문서",
    installMorePost: "에 있습니다.",
    footLicense: "라이선스(AGPL-3.0)",
    healthy: "정상",
    error: "장애",
    issue: "활성 이슈",
    timeout: "응답 시간 초과",
    status: "상태",
    links: "연결",
    runbooks: "런북",
    mount: "마운트",
    open: "열기",
    noLinks: "다른 노드와 연결이 없습니다.",
    noRunbook: "연결된 런북이 없습니다.",
    lastRun: "마지막 실행 성공",
    agent: "에이전트",
    bookNas: "NAS가 응답하지 않을 때",
    bookBackup: "야간 백업 확인",
    bookWorker: "워커 노드 교체",
  },
} as const;

export type Lang = keyof typeof landing;

// Fail the build, not the page: a key present in one language and missing in
// the other would otherwise render as an empty element on one page only, which
// looks like a layout choice. Checked on every build because the site build
// does not run the TypeScript checker.
export function strings(lang: Lang) {
  const want = Object.keys(landing.en).sort().join(",");
  for (const l of Object.keys(landing) as Lang[]) {
    const have = Object.keys(landing[l]).sort().join(",");
    if (have !== want) {
      const missing = Object.keys(landing.en).filter((k) => !(k in landing[l]));
      const extra = Object.keys(landing[l]).filter((k) => !(k in landing.en));
      throw new Error(`landing strings: "${l}" is missing [${missing}] and has extra [${extra}]`);
    }
    for (const [k, v] of Object.entries(landing[l])) {
      if (typeof v !== "string" || v.trim() === "") throw new Error(`landing strings: "${l}.${k}" is empty`);
    }
  }
  return landing[lang];
}
