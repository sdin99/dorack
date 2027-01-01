// Strings for the landing page (src/components/Landing.astro).
//
// English and Korean share one component, so the only things that differ
// between / and /ko/ are this file and the screenshots in src/assets/shots.
// Everything here is plain text. {n}, {all} and {bad} become numbers.
//
// Korean follows site/STYLE.md. Node names stay in English on both pages.

export const landing = {
  en: {
    lang: "en",
    title: "Dorack: your infrastructure at a glance",
    description:
      "Dorack connects topology, monitoring and runbooks in one operations tool. When something fails, you see the cause, what it affects and how to recover. Self-hosted and open source.",
    docsHref: "/docs/",
    homeAria: "Dorack home",
    navAria: "On this page",
    navProduct: "Product",
    navDocs: "Docs",
    langSwitchLabel: "한국어",
    langSwitchHref: "/ko/",
    themeLabel: "Switch between light and dark",

    heroTitle1: "Infrastructure",
    heroTitle2: "at a glance",
    heroLede1: "Topology, monitoring and runbooks, connected in one operations tool.",
    heroLede2: "When something fails, you see the cause, what it affects and how to recover.",
    drawingAria: "Example nodes and what they depend on. Select a node to see what goes down with it.",
    drawingHint: "This is an example. Select a block to see what that node affects.",
    floorNetwork: "Network",
    floorHost: "Hosts",
    floorVm: "VMs",
    floorService: "Services",
    kindNetwork: "Network device",
    kindHost: "Host",
    kindVm: "VM",
    kindService: "Service",
    floorCount: "{n}",
    floorHit: "{bad} of {all}",
    stopped: "Node down",
    affected: "Affected",
    affectedCount: "{n}",
    affectedNone: "None",
    affectedNoneMore: "No other node goes down",
    networkOne: "{n} network device",
    networkMany: "{n} network devices",
    hostOne: "{n} host",
    hostMany: "{n} hosts",
    vmOne: "{n} VM",
    vmMany: "{n} VMs",
    serviceOne: "{n} service",
    serviceMany: "{n} services",
    alerts: "Alerts",
    alertCount: "1",
    alertSeparate: "{n} without grouping",
    alertAlone: "Nothing to group",

    topology: "Topology",
    topologyBody: "Manage servers, VMs, services and what they depend on in one view.",
    monitoring: "Monitoring",
    monitoringBody: "Check and record server usage and the status of your services.",
    runbooks: "Runbooks",
    runbooksLinked: "Write operating and recovery procedures, and link them to nodes.",

    features: "Features",
    impactTitle: "Impact",
    impactBody: "Before a restart or maintenance, see which VMs and services a node affects when it stops.",
    liveTitle: "Live monitoring",
    liveBody: "CPU, memory, disk and network are updated every 5 seconds. Items that need attention are listed separately.",
    groupingTitle: "Alert grouping",
    groupingBody: "Checks that fail together are grouped into one alert for the node that caused them.",
    booksTitle: "Runbooks",
    booksBody: "An alert about a node shows its runbooks. Write them in Markdown and save versions.",
    causesTitle: "Possible causes",
    causesBody: "For each event, Dorack shows what happened in order and a possible cause with its evidence.",
    reportsTitle: "Reports",
    reportsBody: "Weekly and monthly changes, with the date a disk is expected to fill up. Receive them by email or save them as a PDF.",

    integrations: "Integrations",
    integrationsBody: "Install the agent only on the servers that need it.",
    checks: "Status checks",
    checksBody: "HTTP, TCP, Proxmox VE, Kubernetes, PostgreSQL, node_exporter",
    agent: "Agent",
    agentBody: "CPU, memory, disk and GPU of Linux and Windows servers",
    channels: "Notifications",
    channelsBody: "Slack, Microsoft Teams, Discord, Telegram, ntfy, email, webhook",
    runbooksBody: "Markdown, sync with a Git repository",
    ai: "AI connections",
    aiBody: "Claude, Codex (MCP)",

    security: "Security and operations",
    roles: "Accounts and roles",
    rolesBody: "Administrator, editor and viewer. Two-factor authentication with TOTP is supported.",
    activity: "Activity",
    activityAnchor: "see-who-changed-what",
    activityBody: "Sign-ins and changes are kept for one year.",
    agentSafety: "It opens no incoming port, signs the data it sends and accepts no arbitrary commands.",
    outside: "Outside connections",
    versionsAnchor: "new-versions",
    outsideBody: "Dorack does not collect usage data. The check for new versions is also off by default.",
    aiAccess: "AI access",
    aiAccessBody: "Off by default. You choose the nodes and the permissions of each connection.",
    updates: "Updates",
    updatesBody: "Releases are signed. If the new version does not start, Dorack goes back to the previous one.",
    missing: "Not supported",
    missingBody: "SSO (SAML, OIDC), SNMP, public status pages",

    install: "Install",
    installBody: "Runs on Docker Compose or Kubernetes.",
    installDocs: "Installation guide",
    copy: "Copy",
    copied: "Copied",
    license: "License AGPL-3.0",
  },
  ko: {
    lang: "ko",
    title: "Dorack: 인프라를 한눈에",
    description:
      "Dorack은 토폴로지, 모니터링, 런북을 하나로 연결한 운영 도구입니다. 장애가 나면 원인과 영향 범위, 복구 절차를 함께 보여 줍니다. 직접 설치해서 쓰는 오픈소스입니다.",
    docsHref: "/ko/docs/",
    homeAria: "Dorack 홈",
    navAria: "이 페이지의 내용",
    navProduct: "제품",
    navDocs: "문서",
    langSwitchLabel: "English",
    langSwitchHref: "/",
    themeLabel: "라이트 테마와 다크 테마 전환",

    heroTitle1: "인프라를",
    heroTitle2: "한눈에",
    heroLede1: "토폴로지, 모니터링, 런북을 하나로 연결한 운영 도구입니다.",
    heroLede2: "장애가 나면 원인과 영향 범위, 복구 절차를 함께 보여 줍니다.",
    drawingAria: "예시 노드와 의존 관계. 노드를 선택하면 함께 중단되는 노드가 표시됩니다.",
    drawingHint: "예시 구성입니다. 블록을 누르면 그 노드의 영향 범위가 표시됩니다.",
    floorNetwork: "네트워크",
    floorHost: "호스트",
    floorVm: "VM",
    floorService: "서비스",
    kindNetwork: "네트워크",
    kindHost: "호스트",
    kindVm: "VM",
    kindService: "서비스",
    floorCount: "{n}개",
    floorHit: "{all}개 중 {bad}개",
    stopped: "중단된 노드",
    affected: "영향 범위",
    affectedCount: "{n}개",
    affectedNone: "없음",
    affectedNoneMore: "함께 중단되는 노드가 없습니다",
    networkOne: "네트워크 {n}",
    networkMany: "네트워크 {n}",
    hostOne: "호스트 {n}",
    hostMany: "호스트 {n}",
    vmOne: "VM {n}",
    vmMany: "VM {n}",
    serviceOne: "서비스 {n}",
    serviceMany: "서비스 {n}",
    alerts: "알림",
    alertCount: "1건",
    alertSeparate: "묶지 않으면 {n}건",
    alertAlone: "단독 장애",

    topology: "토폴로지",
    topologyBody: "서버, VM, 서비스와 의존 관계를 한 화면에서 관리합니다.",
    monitoring: "모니터링",
    monitoringBody: "서버 사용량과 서비스 상태를 확인하고 기록합니다.",
    runbooks: "런북",
    runbooksLinked: "운영과 복구 절차를 작성하고 노드에 연결합니다.",

    features: "주요 기능",
    impactTitle: "영향 범위",
    impactBody: "노드가 중단되면 영향을 받는 VM과 서비스를 재시작이나 점검 전에 확인합니다.",
    liveTitle: "실시간 모니터링",
    liveBody: "CPU, 메모리, 디스크, 네트워크를 5초마다 갱신합니다. 확인이 필요한 항목은 따로 모아 표시합니다.",
    groupingTitle: "알림 묶음",
    groupingBody: "함께 실패한 검사를 원인이 된 노드의 알림 하나로 묶습니다.",
    booksTitle: "런북",
    booksBody: "장애 알림에 그 노드의 런북이 함께 표시됩니다. Markdown으로 작성하고 버전을 관리합니다.",
    causesTitle: "원인 후보",
    causesBody: "이벤트마다 일어난 순서와 원인 후보를 근거와 함께 표시합니다.",
    reportsTitle: "리포트",
    reportsBody: "주간, 월간 변화와 디스크가 가득 찰 예상 날짜를 정리합니다. 메일로 받거나 PDF로 저장합니다.",

    integrations: "연동",
    integrationsBody: "에이전트는 필요한 서버에만 설치합니다.",
    checks: "상태 확인",
    checksBody: "HTTP, TCP, Proxmox VE, 쿠버네티스, PostgreSQL, node_exporter",
    agent: "에이전트",
    agentBody: "Linux, Windows 서버의 CPU, 메모리, 디스크, GPU",
    channels: "알림",
    channelsBody: "Slack, Microsoft Teams, Discord, Telegram, ntfy, 메일, Webhook",
    runbooksBody: "Markdown, Git 저장소 동기화",
    ai: "AI 연결",
    aiBody: "Claude, Codex (MCP)",

    security: "보안과 운영",
    roles: "계정과 권한",
    rolesBody: "관리자, 편집자, 보기 전용으로 나눕니다. TOTP 2차 인증을 지원합니다.",
    activity: "활동 기록",
    activityAnchor: "누가-무엇을-바꿨는지-확인",
    activityBody: "로그인과 변경 내역을 1년 동안 보관합니다.",
    agentSafety: "수신 포트를 열지 않습니다. 데이터에 서명하고, 임의의 명령은 받지 않습니다.",
    outside: "외부 통신",
    versionsAnchor: "새-버전-알림",
    outsideBody: "사용 정보를 수집하지 않습니다. 새 버전 확인도 기본으로 꺼져 있습니다.",
    aiAccess: "AI 접근",
    aiAccessBody: "기본으로 꺼져 있습니다. 연결마다 노드와 권한을 지정합니다.",
    updates: "업데이트",
    updatesBody: "릴리스에 서명합니다. 새 버전이 시작되지 않으면 이전 버전으로 되돌립니다.",
    missing: "지원하지 않는 기능",
    missingBody: "SSO(SAML, OIDC), SNMP, 공개 상태 페이지",

    install: "설치",
    installBody: "Docker Compose 또는 쿠버네티스에 설치합니다.",
    installDocs: "설치 문서",
    copy: "복사",
    copied: "복사했습니다",
    license: "라이선스 AGPL-3.0",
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
