// Strings for the landing page (src/components/Landing.astro).
//
// English and Korean share one component, so the only things that differ
// between / and /ko/ are this file and the screenshots in src/assets/shots.
// Everything here is plain text. {n}, {all} and {bad} become numbers.
//
// Korean follows site/STYLE.md. Node names stay in English on both pages.
//
// The steps of the storage outage are a record of a real run, one per language.
// Their times, durations and message belong to the outage-* screenshots of that
// language: replace them together.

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
    drawingAria: "40 example nodes and what they depend on. Select a node to see what goes down with it.",
    drawingHint: "An example with 40 nodes. Select a block to see what happens when that node goes down.",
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
    topologyBody: "Keep track of what your servers, VMs and services depend on. Before you work on a node, see which others it affects.",
    monitoring: "Monitoring",
    monitoringBody: "Dorack records status and server usage. Checks that fail together are grouped under the failure that caused them.",
    runbooks: "Runbooks",
    runbooksLinked: "Link recovery steps to a node. An alert about that node shows its runbooks.",

    recordTitle: "Storage outage test",
    recordBody: "We stopped the storage server in an example environment of 40 nodes and recorded what happened.",
    step1Time: "08:50:40",
    step1Title: "Check what is affected",
    step1Body: "Select san-01 before stopping it, and Dorack lists the 3 VMs and 8 services that will go down with it.",
    step2Time: "08:50:54",
    step2Title: "san-01 stopped",
    step2Body: "We closed all ports of san-01. Checks started to fail 5 seconds later, and the affected nodes show an error.",
    step3Time: "08:50:59",
    step3Title: "Failure detected",
    step3Body: "12 checks failed. Dorack finds that san-01 is the cause and lists one item that needs attention.",
    step4Time: "08:51:59",
    step4Title: "One alert received",
    step4Body: "Dorack collects the checks that fail within one minute and sends one message.",
    messageTitle: "san-01 is down",
    messageCause: "For 1 min · Connection refused",
    messageOthers:
      "Failed along with it: 11 nodes: db-member-01, coupon-api, member-api, admin-web, shop-web, db-order-01, order-api, pay-api, report-api, stock-api, log-01",
    step5Title: "Open the runbook",
    step5Body: "These are the recovery steps linked to san-01.",
    step6Time: "08:53:00",
    step6Title: "Recovered",
    step6Body: "We started san-01 again, and all checks passed 31 seconds later. One recovery message arrived at 08:54:04.",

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
    drawingAria: "노드 40개로 구성한 예시와 의존 관계. 노드를 선택하면 함께 중단되는 노드가 표시됩니다.",
    drawingHint: "노드 40개로 구성한 예시입니다. 블록을 누르면 그 노드가 중단됐을 때를 계산합니다.",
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
    topologyBody: "서버, VM, 서비스의 의존 관계를 관리합니다. 작업하기 전에 영향을 받는 노드를 확인할 수 있습니다.",
    monitoring: "모니터링",
    monitoringBody: "상태와 서버 사용량을 기록합니다. 함께 실패한 검사는 원인이 된 장애 하나로 묶습니다.",
    runbooks: "런북",
    runbooksLinked: "복구 절차를 노드에 연결합니다. 장애 알림에 그 노드의 런북이 함께 표시됩니다.",

    recordTitle: "스토리지 중단 시험",
    recordBody: "노드 40개로 구성한 예시 환경에서 스토리지 서버를 실제로 멈추고 기록했습니다.",
    step1Time: "15:32:07",
    step1Title: "영향 범위 확인",
    step1Body: "중단하기 전에 san-01을 선택하면, 함께 중단될 VM 3개와 서비스 8개가 표시됩니다.",
    step2Time: "15:32:23",
    step2Title: "san-01 중단",
    step2Body: "san-01의 포트를 모두 닫았습니다. 3초 뒤부터 검사가 실패하고, 영향을 받은 노드에 장애가 표시됩니다.",
    step3Time: "15:32:26",
    step3Title: "장애 감지",
    step3Body: "실패한 검사는 12개입니다. 원인을 san-01로 판단해, 확인할 것에는 한 건만 표시합니다.",
    step4Time: "15:33:26",
    step4Title: "알림 1건 수신",
    step4Body: "1분 동안 함께 실패한 검사를 모아 한 건으로 보냅니다.",
    messageTitle: "san-01 장애",
    messageCause: "1분 전부터 · 연결이 거부됨",
    messageOthers:
      "함께 실패한 노드 11개: db-member-01, coupon-api, member-api, admin-web, shop-web, db-order-01, order-api, pay-api, report-api, stock-api, log-01",
    step5Title: "런북 확인",
    step5Body: "san-01에 연결한 복구 절차를 엽니다.",
    step6Time: "15:34:27",
    step6Title: "복구",
    step6Body: "san-01을 다시 시작하고 30초 뒤에 모든 검사가 정상으로 돌아왔습니다. 복구 알림은 15:35:26에 1건 도착했습니다.",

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
