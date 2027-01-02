# Glasspod 설계 문서

작성 2026-11-05 · 상태: 초안

"확정"으로 표시한 항목만 결정된 사항입니다. 나머지는 설계 초안이라 구현하면서 바뀔 수 있고, 바뀌면 이 문서를 먼저 고칩니다.

## 1. 배경

쿠버네티스 같은 오케스트레이터는 일부러 컨테이너 내부를 모르게 설계되어 있습니다. 헬스체크(liveness/readiness probe) 결과만 보고, 실패하면 컨테이너를 재시작하거나 교체합니다. 실제로 운영해 보면 이 방식에는 한계가 있습니다.

- 원인이 그대로면 컨테이너를 갈아 끼워도 같은 문제가 반복됩니다(CrashLoopBackOff).
- 교체하는 순간 원인을 찾을 단서(메모리 상태, 진행 중이던 요청, 직전 예외)도 같이 사라집니다.
- 살아는 있는데 이상하게 동작하는 상태(느려짐, 큐 적체, 데드락 직전)는 헬스체크로 잡히지 않습니다.

자동 교체는 증상만 처리합니다. 개발자에게 필요한 것은 오케스트레이터가 돌아가는 동안 컨테이너 안에서 무슨 일이 일어나는지 보는 것입니다.

## 2. 목표와 범위

Glasspod는 **컨테이너 안의 앱이 실제로 어떻게 돌고 있는지 개발자가 보고, 그 판단으로 쿠버네티스 API를 호출해 조치하는 개발 도구**입니다. 쿠버네티스는 컨테이너를 알고, Glasspod는 앱을 압니다.

하는 일:

- 앱 안에 넣은 SDK로 앱 수준의 내부 상태(지표, 사건, 상태 값)를 실시간으로 수집
- 앱 상태와 쿠버네티스 상태(Pod, Deployment)를 Pod 단위로 합쳐 웹 화면에 표시
- 개발자가 버튼을 눌러 쿠버네티스 조치 실행 (재시작, 격리, 스케일 조정 등)
- 개발자가 정해 둔 규칙에 따라 조치를 자동 실행 (선택)

하지 않는 일:

- 지표 장기 저장과 추세 분석 (Prometheus의 영역)
- 로그 수집·검색
- 앱 상태를 원격으로 바꾸는 제어. 앱에 대한 조치는 쿠버네티스 API로만 합니다.

### 1차 범위 (MVP)

핵심 기능:

1. Node.js SDK: metrics와 event 전송, snapshot 요청에 응답
2. 서버: SDK의 WebSocket 연결 수신, 쿠버네티스 watch, 상태 판단(7.5)
3. 웹 화면: Pod 목록과 상세
4. 수동 조치 3개: Pod 재시작, 트래픽에서 빼기(격리), 스케일 조정
5. 검증용 데모 앱: 일부러 느려지거나 멈추거나 죽는 앱

확장 기능: 자동 규칙, 전체 재시작, 롤백, ServiceAccount 토큰 검증, Spring Boot SDK. 확장 기능은 핵심 기능보다 먼저 만들지 않습니다. 자동 규칙(T28), 전체 재시작과 롤백(T29), ServiceAccount 토큰 검증(T30), Spring Boot SDK(T31)는 만들었습니다.

## 3. 결정 사항

| 항목 | 결정 | 상태 |
| --- | --- | --- |
| 이름 | Glasspod. 브랜드는 12장 | 확정 (2026-11-05) |
| 관찰 범위 | 앱 수준까지. 앱에 SDK를 넣어 수집 | 확정 (2026-11-05) |
| 동작 방식 | 도구가 앱을 지켜보고, 그 판단으로 쿠버네티스 API를 호출 | 확정 (2026-11-05) |
| 조치 실행 | 기본은 개발자가 화면에서 버튼을 누름. 규칙을 정해 두면 자동 실행 | 확정 (2026-11-05) |
| 데이터 전달 | push. SDK가 연 연결 하나로 양방향 통신 | 확정 (2026-11-05) |
| SDK 언어 | Node.js로 먼저 만듦 | 확정 (2026-11-05) |
| 테스트 클러스터 | 지금 있는 로컬 환경 | 확정 (2026-11-05) |
| 로컬 클러스터 구성 | Docker Desktop 내장 Kubernetes를 kubeadm 방식(노드 1개, context `docker-desktop`)으로 켬. Docker Desktop은 지금 버전(4.59.1, containerd 이미지 저장소)을 그대로 씀. 직접 빌드한 이미지는 `docker build`로 만든 것을 `imagePullPolicy: IfNotPresent`로 그대로 쓰고, 클러스터가 그 이미지를 찾지 못하면 로컬 레지스트리(`localhost:5001`, 5000번은 macOS AirPlay가 씀)에 올려 받게 함. T15에서 그대로 쓰는 것을 확인함(kubelet이 Docker 엔진을 써서 이미지 저장소가 같음). 레지스트리는 만들지 않음 | 확정 (2026-11-14) |
| 연결 방식 | WebSocket, 메시지는 JSON | 초안 |
| 메시지 형식 | 7장의 프로토콜 v1 | 초안 |
| 스키마와 타입 | JSON Schema(draft-07) 파일이 기준. json-schema-to-typescript로 TypeScript 타입을 만들고(생성한 파일은 커밋), Ajv로 검증. 자세한 내용은 `docs/guides/T02.md` | 확정 (2026-11-08) |
| 두 번째 SDK | Java SDK와 Spring Boot starter(`packages/sdk-java`). 코어 `glasspod-sdk`는 실행 의존성이 없고(JDK 내장 `WebSocket`, JSON 직접 작성·해석), `glasspod-spring-boot-starter`가 Spring MVC의 요청과 컨트롤러 예외를 모음. Maven, Spring Boot 4.2.1(T66), Java 17 바이트코드. 지표 이름은 뜻이 같은 것만 Node와 함께 쓰고 `runtime.event_loop.*`는 보내지 않음. 서버·화면·프로토콜은 바꾸지 않음. 자세한 내용은 `docs/guides/T31.md` | 확정 (2026-12-08) |
| Java 데모 앱 | Node 데모와 같은 주문 앱(`packages/sdk-java/demo`)에 바쁜 요청 스레드 수 `app.threads.busy`를 더함. 관리 포트의 API로 느려짐, 요청 스레드 고갈, 예외 폭주, 크래시 두 종류, 메모리 증가를 켜고 끔. 매니페스트 `deploy/demo-java/`는 확인할 때만 띄움. 자세한 내용은 `docs/guides/T39.md` | 확정 (2026-12-09) |
| 서버 | Node.js + TypeScript, Express + `ws` | 확정 (2026-11-05) |
| 서버 설정과 로그 | 설정은 환경변수(`GLASSPOD_PORT` 등)로 받고 없으면 기본값을 씀. 로그는 한 줄 텍스트(`console`). 연결 규칙은 `docs/guides/T03.md` | 확정 (2026-11-08) |
| SDK 연결 (Node) | Node 내장 `WebSocket`을 씀(의존성 추가 없음). 설정 값이 없거나 잘못되면 SDK를 끄고 경고 한 줄. 로그는 중요한 것만 표준 오류에 한 줄, 자세한 것은 `NODE_DEBUG=glasspod`. 앱 이름·버전은 `start()` 옵션. 연결 규칙은 `docs/guides/T04.md` | 확정 (2026-11-09) |
| SDK metrics (Node) | `runtime.*` 11개를 스스로 모음(이벤트 루프 지연·사용률, 힙·RSS·컨테이너 메모리 한도, CPU). 개발자 등록은 gauge 콜백 `gauge(name, fn)`과 counter 객체 `counter(name).inc(n)`, 이름은 `app.*`만, 100개까지. 연결된 동안 welcome의 주기(1초 이상)로 보냄. 자세한 내용은 `docs/guides/T05.md` | 확정 (2026-11-09) |
| SDK event (Node) | 공개 API는 `exception(error, data?)`, `state(name, value)`, `event(name, options?)`. 같은 이벤트는 첫 건을 바로 보내고 그 뒤 10초씩 묶어 `count`로 보냄. 처리되지 않은 예외는 `uncaughtExceptionMonitor`에서 바로 보내고 기다리지 않음. 자세한 내용은 `docs/guides/T06.md` | 확정 (2026-11-10) |
| SDK HTTP (Node) | Express 미들웨어 `express()`가 `http.*` 7개(요청 수, 5xx, 끊긴 요청, 응답 시간 p50·p99·max, 처리 중인 요청 수)를 모아 metrics에 넣음. 오류 미들웨어 `expressErrors()`가 Express가 잡은 예외를 `route`와 함께 보냄. SDK는 Express에 의존하지 않음. 자세한 내용은 `docs/guides/T07.md` | 확정 (2026-11-12) |
| snapshot | 서버의 HTTP `GET /api/pods/:namespace/:name/snapshot`이 그 Pod의 SDK에 `request`를 보내고 5초까지 기다려 JSON으로 돌려줌(답이 없으면 504). SDK는 `hello`의 `capabilities`에 `snapshot`을 넣고, 상태 값·처리 중인 요청·프로세스 정보로 바로 답함. 연결마다 기다리는 요청 5개까지. 서버는 결과를 보관하지 않음. 자세한 내용은 `docs/guides/T09.md` | 확정 (2026-11-13) |
| 쿠버네티스 watch | 서버가 `@kubernetes/client-node`의 informer로 namespace마다 Pod, Deployment, ReplicaSet, 클러스터 이벤트, HPA(T24)를 watch하고, 지금 있는 Pod·Deployment·ReplicaSet의 요약(실행 단계, 준비, 재시작 횟수, 마지막 종료 이유, Pod IP 등)을 메모리에 들고 있음. 볼 namespace는 `GLASSPOD_NAMESPACES`(기본 `glasspod-demo`). 클러스터 밖에서는 `GLASSPOD_KUBE_CONTEXT`로 정한 kubeconfig context만 쓰고(current-context는 따라가지 않음), 없으면 클러스터 안 ServiceAccount, 둘 다 없으면 watch를 끔. 클러스터에 닿지 않으면 경고를 남기고 1초부터 30초까지 늘려 가며 다시 시도. 읽기만 함(list, watch). 자세한 내용은 `docs/guides/T12.md` | 확정 (2026-11-14) |
| 데모 앱 | 주문 앱 흉내(`examples/demo-app`): 주문 조회·접수 API, 큐와 작업자, 가짜 DB. 관리 포트(기본 `127.0.0.1:3001`)의 HTTP API로 느려짐, 이벤트 루프 막힘, 예외 폭주, 크래시, 메모리 증가를 켜고 끔. 고장은 SDK로 알리지 않음. 부하는 같은 워크스페이스의 부하 스크립트로 만듦(요청마다 새 연결). 자세한 내용은 `docs/guides/T10.md` | 확정 (2026-11-13) |
| 데모 앱 배포 | 다단계 빌드로 JS만 담은 이미지 `glasspod-demo-app:dev`(베이스 `node:22.22.0-bookworm-slim`, digest 고정)를 `npm run demo:image`로 만듦. 매니페스트는 평범한 YAML(`deploy/demo/`): `glasspod-demo` namespace에 데모 앱 Deployment(Pod 3개, readiness probe만, 메모리 한도 256Mi와 힙 한도 512MB로 메모리 증가가 OOMKilled로 끝남)와 Service, 같은 이미지의 부하 Deployment(초당 20건. Pod 3개에 나뉘면 느려짐 때 한 Pod의 큐가 쌓임, 2026-11-26 `docs/guides/T26.md`). `GLASSPOD_SERVER`는 클러스터 안 서버 주소(8장)이고, 노트북에서 띄운 서버에 붙일 때는 `kubectl set env`로 `ws://host.docker.internal:8080/agent`로 잠시 바꿈. 고장 스위치는 `kubectl port-forward`로 씀. 자세한 내용은 `docs/guides/T15.md`. Pod를 지울 때 SIGTERM 전에 5초 기다리는 preStop sleep(8장, `docs/guides/T22.md`). T30부터 앱 컨테이너에만 전용 audience(`glasspod`) projected 토큰 볼륨(`/var/run/secrets/glasspod/token`)과 `GLASSPOD_TOKEN_FILE`을 붙이고 기본 ServiceAccount 토큰 자동 마운트는 끔(`automountServiceAccountToken: false`, 9장 'v2 토큰') | 확정 (2026-11-14, 2026-11-22 preStop, 2026-11-26 부하, 2026-12-07 토큰) |
| 서버 배포 | 데모 앱과 같은 다단계 빌드로 이미지 `glasspod-server:dev`(`npm run server:image`)를 만듦. 매니페스트는 평범한 YAML(`deploy/server/`): `glasspod` namespace(Pod Security Standards `restricted` 강제)에 ServiceAccount, Deployment(Pod 1개, `Recreate`, readiness probe만, 읽기 전용 파일 시스템), Service(`glasspod-server:8080`). 권한은 감시 대상 namespace마다 둔 Role과 RoleBinding(`rbac-<namespace>.yaml`)이고 관찰 권한(pods·events·deployments·replicasets의 get·list·watch, T24부터 horizontalpodautoscalers도)에 조치 권한을 그 조치를 만들 때 더함(T21 pods delete, T23 pods patch·services get·list, T24 deployments/scale get·patch, T29 deployments patch). SDK 토큰 검증(T30)에는 namespace Role로 줄 수 없는 클러스터 범위 ClusterRole `glasspod-tokenreview`(`tokenreviews: create` 하나)와 Binding(`rbac-tokenreview.yaml`)이 따로 있고 `server.yaml`이 `GLASSPOD_AGENT_VERIFY=token`을 씀(5.4, 9장). 조치할 namespace는 `GLASSPOD_ACTION_NAMESPACES`로도 정함(3장 '조치 공통'). 노트북에서는 `kubectl port-forward`로 API와 화면에 닿음. 이미지에는 웹 화면 빌드 결과(`apps/web/dist`)도 넣고 `GLASSPOD_WEB_DIR`로 가리킴(아래 '웹 화면 제공과 접속'). 자세한 내용은 `docs/guides/T16.md`, `docs/guides/T20.md` | 확정 (2026-11-14, 웹 화면 2026-12-02, 토큰 검증 권한 2026-12-07) |
| SDK 끊김 처리 (Node) | 연결이 없는 동안(첫 연결 전 포함) event를 500개까지 들고 있다가 다시 연결되면 원래 `ts`로, 1분 한도 안에서 보냄. ack는 없고 `seq`는 보낸 순서. 측정은 연결과 상관없이 이어 가고 `welcome` 직후 metrics를 바로 보냄. 서버가 `heartbeat`를 보내고, SDK는 3주기 동안 서버 메시지가 없으면 다시 붙음(7.4). 자세한 내용은 `docs/guides/T08.md` | 확정 (2026-11-12) |
| 웹 화면 | React + Vite | 확정 (2026-11-05) |
| 웹 뼈대 | 라우팅은 React Router 7(선언형 모드), 서버 API는 내장 `fetch`를 감싼 클라이언트로 부르고 실패는 서버의 오류 본문 `{ error, detail }` 모양으로 다룸, 스타일은 Tailwind CSS 4(브랜드 색·글꼴은 `@theme` 한곳). 브라우저는 같은 출처의 `/api`만 부르고, 개발 서버(Vite)가 그것을 Glasspod 서버로 넘김(`GLASSPOD_WEB_PROXY_TARGET`). 서버와 웹이 함께 쓰는 HTTP API 본문 타입은 `@glasspod/protocol`의 `http.ts`(손으로 쓴 타입). 자세한 내용은 `docs/guides/T17.md` | 확정 (2026-11-14) |
| 저장소 구성 | npm workspaces 모노레포, ESM만 사용. 패키지 이름은 `@glasspod/protocol`, `@glasspod/sdk`, `@glasspod/server`, `@glasspod/web`, `@glasspod/demo-app`. 자세한 내용은 `docs/guides/T01.md` | 확정 (2026-11-05) |
| 1차 범위 | 2장의 핵심 기능. 자동 규칙은 확장 기능 | 확정 (2026-11-05) |
| SDK 신원 확인 | 서버는 `hello`의 Pod를 쿠버네티스에서 본 IP(`status.podIP`·`podIPs`)와 접속 IP가 같을 때만 받음. 새 Pod는 SDK가 Pod IP보다 먼저 붙어서 `welcome`을 최대 5초 늦춤. 클러스터 안 서버는 기본으로 켜고 밖은 끔(`GLASSPOD_AGENT_VERIFY=pod-ip`·`off`). 확인할 방법이 없으면(감시하지 않는 namespace, Pod 목록을 받지 못함) 거절. 자세한 내용은 9장과 `docs/guides/T25.md`. T30에서 ServiceAccount 토큰 방식을 더함: `GLASSPOD_AGENT_VERIFY=token`이면 SDK가 `hello`에 실은 projected 토큰(audience `glasspod`)을 서버가 TokenReview로 검증해 토큰에 묶인 Pod와 `hello`의 Pod를 맞추고 접속 IP는 보지 않음. 코드 기본값은 그대로(클러스터 안 `pod-ip`)이고 `deploy/server/server.yaml`이 `token`을 씀. 거절 이유 `token-missing`·`token-invalid`·`token-pod-mismatch`. 자세한 내용은 9장과 `docs/guides/T30.md` | 확정 (2026-12-03, 토큰 2026-12-07) |
| `/agent`의 브라우저 연결 막기 | 서버는 `/agent` 접속에 `Origin` 헤더가 있고 `Glasspod-Sdk` 헤더가 없으면 접속 단계에서 403으로 거절함. 브라우저는 `Origin`을 늘 붙이고 임의 헤더는 붙이지 못함. Node SDK는 `Glasspod-Sdk`를 늘 보냄(앱이 undici의 `setGlobalOrigin`을 쓰면 SDK도 `Origin`을 보내게 되기 때문). 신원 확인 방식과 상관없이 검사하고 끄는 설정은 없음. 자세한 내용은 7.1, 9장, `docs/guides/T38.md` | 확정 (2026-12-13) |
| 서버 데이터 보관 | 저장소 어댑터를 두고 운영자가 환경변수 `GLASSPOD_STORE`로 `memory`(기본)와 `postgres` 중에 고름. 두 어댑터의 보관 규칙은 같음: Pod별 최근 30분(서버가 받은 시각 기준), 지워진 Pod의 마지막 요약도 30분 동안 남김, Pod에 대한 쿠버네티스 Event도 30분(같은 Event는 횟수만 갱신, T19), 조치 기록(T21)과 자동 규칙 기록(T28)은 30분 정리에서 빼고 서버 전체에서 최근 1,000건씩. 상한은 Pod당 event 500건·지표 2,000건·연결 기록 500건·판단 변화 500건·쿠버네티스 Event 200개·지표 이름 200개. 메모리는 서버가 다시 시작되면 사라지고, PostgreSQL은 남음. 상태 판단에 쓰는 지금 상태(연결, instance, 마지막 값, `seq`)는 어느 쪽이든 서버 메모리에 따로 둠(5.2). PostgreSQL 어댑터(드라이버 `pg`)는 접속 주소를 `GLASSPOD_DATABASE_URL`로 받고, 기록 종류마다 테이블 하나(거르고 정렬하는 값은 칸, 기록 전체는 `jsonb`)를 시작할 때 없으면 만듦. 시작할 때 접속하지 못하면 서버가 뜨지 않고, 도는 중에 끊기면 서버는 계속 돌며 그동안의 지표·event·연결·판단 변화·쿠버네티스 Event는 버리고(목록·판단·SSE는 그대로, 기록을 읽는 API는 500), 조치·규칙 기록은 서버 메모리에 각각 1,000건까지 들고 있다가 5초마다 다시 써서 DB가 돌아오면 저장함(T60). 그 전에 서버가 다시 시작되면 들고 있던 것은 잃고 로그 줄(`action`, `rule fired`)로만 남음. 서버는 어느 저장소든 하나만 띄움. 자세한 내용은 `docs/guides/T11.md`, `docs/guides/T32.md`, `docs/guides/T60.md` | 확정 (2026-11-14, 2026-12-11 PostgreSQL, 2026-12-30 끊긴 동안의 조치·규칙 기록) |
| 상태 판단 | 서버가 1초마다 Pod마다 SDK 신호와 쿠버네티스 Pod 상태를 합쳐 9가지 가운데 하나로 판단함(7.5): 종료됨, Pod 이상, 앱 멈춤 의심, 연결 끊김, 재시작, 준비 안 됨, 시작 중, SDK 없음, 정상. 앱 멈춤 의심은 연결이 열렸는데 metrics가 `3 × max(주기, 1초)` 동안 없을 때. 재시작은 30분 동안 남기고, 원인 후보로 쿠버네티스 종료 이유와 직전 instance의 error·warn event 5개(error 먼저)를 찾음. 쿠버네티스가 재시작을 알렸는데 새 instance가 아직 안 붙었으면 방금 죽은 instance를 직전으로 봄. 판단이 바뀌면 로그 한 줄. 쿠버네티스에서 지워진 Pod의 SDK 연결이 남아 있으면 서버가 닫음. 지표로 하는 판단(6장 2단계)은 들어 있지 않음. 자세한 내용은 `docs/guides/T13.md` | 확정 (2026-11-14, 2026-12-14 원인 후보, 2026-12-18 새 instance가 붙기 전) |
| 지표 비교 | 서버가 1초마다 같은 namespace·Deployment의 Pod끼리 지표를 비교해 눈에 띄게 높은 Pod를 찾음(7.6). 판단(7.5)과 따로 목록 항목의 `outliers`로 내보내고, 화면은 주의로 '지금 볼 것'에 넣고 지표 칸을 칠함. 비교하는 값은 이벤트 루프 p99, 힙 사용, 요청 p99, 5xx/분, 예외/분, 처리 중 요청, 앱이 등록한 gauge(`app.*`). 다른 Pod 값의 중앙값의 2배 이상이고 최소 차이 이상인 상태가 15초(지표 3주기) 이어지면 켜고 15초 이어서 아니면 끔. 3주기보다 오래된 값은 비교와 목록 지표에서 뺌. 자세한 내용은 `docs/guides/T34.md`, 처리 중 요청은 `docs/guides/T45.md` | 확정 (2026-11-25, 처리 중 요청 2026-12-16) |
| 웹 화면 실시간 갱신 | SSE(Server-Sent Events). 서버 → 브라우저 한 방향이고 브라우저는 `EventSource`로 받음. 조치는 일반 HTTP 요청으로 보냄. 서버는 조용할 때 15초마다 `ping` 이벤트(`data: {}`)를 보내고, 화면은 45초 동안 아무 이벤트도 없으면 연결을 닫고 다시 엶(반쯤 열린 연결, `docs/guides/T20.md`) | 확정 (2026-11-14, `ping` 2026-12-02) |
| 웹 조회 API | 서버 HTTP `GET /api/pods`(Pod 항목: 판단, 쿠버네티스 요약, SDK 연결, 목록 지표, 그리고 Deployment 요약), `GET /api/pods/:namespace/:name`(판단, 마지막 지표 값, 최근 30분 event·연결·판단 변화, 재시작 원인 후보), `GET /api/status-changes`(최근 30분 판단 변화), SSE `GET /api/stream`(연결 직후 목록 전체, 그 뒤 1초 판단 주기마다 바뀐 Pod·Deployment와 판단 변화만, 이어받기 없음). `?namespace=`로 거름. 실패는 `{ error, detail }`. 판단 변화는 저장소에 30분 남김. SSE는 동시에 20개까지. 자세한 내용은 `docs/guides/T14.md`. 그래프용 시계열 `GET /api/pods/:namespace/:name/series?metrics=a,b`(지표 1~8개, 최근 30분, 이 Pod와 같은 Deployment의 다른 Pod 10개까지(쿠버네티스에서 지워진 Pod는 뺌, `docs/guides/T61.md`), 서버가 받은 시각, 끊긴 곳은 `null`, counter는 초당 증가량)와 상세의 쿠버네티스 이벤트(`kubeEvents`)는 `docs/guides/T19.md`. 시계열 본문의 `staleAfterMs`(3주기)는 화면이 오래된 머리글 값을 가리는 기준(`docs/guides/T46.md`) | 확정 (2026-11-16, 2026-11-17 시계열, 2026-12-17 `staleAfterMs`, 2026-12-31 지워진 Pod 뺌) |
| 웹 화면 제공과 접속 | 서버가 웹 화면 빌드 결과(`apps/web/dist`)도 함께 제공해 화면과 API가 같은 출처. 로컬에서는 `kubectl port-forward`로 접속. kubectl 권한이 있는 사람만 열 수 있으므로 1차 범위에서는 로그인을 만들지 않음. 서버는 환경변수 `GLASSPOD_WEB_DIR`가 있을 때만 그 폴더를 제공하고(폴더가 아니거나 `index.html`이 없으면 시작 실패, 서버 이미지는 `/app/apps/web/dist`를 줌), `/assets/`의 해시 파일은 1년 캐시, `index.html`은 `no-cache`, 파일이 없는 GET·HEAD는 `index.html`(화면 주소를 새로 고침), `/assets/` 아래 없는 파일은 404 JSON. 웹 파일 응답에만 `X-Frame-Options: DENY`·`frame-ancestors 'none'`·`nosniff`·`no-referrer`. 압축은 안 함. HTTP 요청의 Host 헤더가 `localhost`, IP 주소, 설정으로 더한 이름(환경변수 `GLASSPOD_ALLOWED_HOSTS`)이 아니면 403 `host-not-allowed`로 거절해 다른 사이트의 DNS rebinding을 막음(`/health`와 SDK의 `/agent`는 보지 않음, 9장) (`docs/guides/T20.md`, `docs/guides/T37.md`) | 확정 (2026-11-14, 구현 2026-12-02, Host 검사 2026-12-06) |
| 상세 화면 그래프 | uPlot 1.6.32. 그래프 4개는 힙 사용·이벤트 루프 p99(Java Pod는 GC 시간, T40)·요청 p99 고정과 이 Pod가 보내는 지표에서 고르는 하나(기본은 첫 `app.*` gauge). 화면은 틀이 연 SSE에서 그 Pod 항목이 바뀌면 상세와 시계열을 5초에 한 번까지 다시 받음(상세 전용 SSE 없음). 자세한 내용은 `docs/guides/T19.md` | 확정 (2026-11-14, 2026-11-17 구현) |
| 다크 모드 | 1차 범위는 밝은 화면만(2026-11-14). 확장 작업 T33에서 어두운 화면을 더함: 기본은 브라우저(OS) 설정을 따르고 사이드바에서 '시스템 · 밝게 · 어둡게'를 직접 고름(이 브라우저에만 저장), 색은 12장 '다크 모드' | 확정 (2026-12-19) |
| 웹 화면 구성 | Figma 시안 세 가지(표 중심, 유리 타일, 문제 먼저)를 비교해 '문제 먼저'를 뼈대로 정함: 왼쪽 메뉴, 가운데 Pod 목록, 오른쪽 상세의 분할 화면. 목록 지표는 이벤트 루프 지연 p99(Java Pod는 최근 1분의 GC 시간, 2026-12-10), 힙 사용, HTTP 요청 p99이고 5xx는 있을 때만 표시. 상세 그래프 기간은 5·15·30분(기본 30분). 조치 확인은 오른쪽 서랍과 영향 미리 보기. 화면 말투는 '~합니다'. 자세한 내용은 5.3, 상태 색은 12장 | 확정 (2026-11-15) |
| 조치 공통 | 화면의 조치 버튼 → 오른쪽 확인 서랍 → 서버 `POST /api/actions`(`{ action, target, expectedUid }`, JSON만) → 쿠버네티스 호출(10초 제한). 서버는 namespace 제한(`GLASSPOD_ACTION_NAMESPACES`, 없으면 조치 꺼짐, watch하는 namespace 안에서만), 대상 Pod uid 확인, 같은 대상 중복 막기를 차례로 검사하고, 형식이 맞는 요청은 결과와 상관없이 기록함(실행 주체는 로그인이 없어 '개발자'). 기록은 `GET /api/actions`, 상세 본문의 `actions`, SSE `changes.actions`로 화면에 감. 첫 조치는 Pod 재시작(Pod 삭제, `preconditions.uid`). 자세한 내용은 `docs/guides/T21.md` | 확정 (2026-11-21) |
| 트래픽에서 빼기(격리) | 서버가 Pod를 새로 읽고 ReplicaSet selector와 Service를 읽어, 이 Pod를 고르는 Service마다와 ReplicaSet selector에서 키 하나씩(함께 쓰는 키 먼저)을 떼는 merge patch 한 번(`resourceVersion` 포함). 격리 상태는 Pod에 남김: 표시 라벨 `glasspod/isolated=true`, 주석 `glasspod/isolated-at`·`-labels`·`-status`·`-deployment`·`-replicaset`·`-by`. 서랍을 열 때 `GET /api/pods/:namespace/:name/isolation-plan`으로 뗄 라벨과 빠질 Service를 보여 줌. 격리된 Pod는 `delete-pod`로만 지우고(재시작·다시 빼기는 409 `target-isolated`), 격리되지 않은 Pod의 `delete-pod`는 409 `target-not-isolated`. 이 Pod를 고르는 Service가 없으면 409 `cannot-isolate`. 되돌리기는 없음. 자세한 내용은 `docs/guides/T23.md` | 확정 (2026-11-23) |
| 스케일 조정 | 한눈에 보기의 Deployment 카드에서 서랍을 열어 replica 수(0~20 정수)를 고름. 조치 `scale-deployment`의 대상은 Deployment(`ActionTarget.kind: "deployment"`, `expectedUid`는 Deployment uid, 요청에 `replicas`). 서버는 scale 하위 자원을 읽어(기록의 from) uid precondition을 넣은 merge patch 한 번(`resourceVersion`은 넣지 않음). 서버가 HPA(autoscaling/v2)를 watch해 Deployment 항목에 `hpa`(이름·최소·최대)를 붙이고, 화면은 카드와 서랍에 경고하되 실행은 막지 않음. 기록 `ActionItem.scale { from?, to, hpa? }`. 자세한 내용은 `docs/guides/T24.md` | 확정 (2026-11-24) |
| 자동 규칙 문법 | 규칙은 YAML로 적어 서버 매니페스트(`deploy/server/`)의 ConfigMap에 두고 `kubectl apply`로 바꿈. git에 남아 리뷰할 수 있고 서버를 다시 시작해도 남음. 모드(꺼짐·알림만·자동, 기본 꺼짐)도 규칙마다 파일에 적고, 화면은 규칙과 '알림만' 결과를 보여 주기만 함(로그인이 없고 저장소가 메모리라 화면에서 고치지 않음). 조건은 정해진 칸(신호, 비교, 값, 지속 시간)으로 쓰고, 여러 조건은 모두 맞을 때만(AND, OR는 규칙을 둘로). 조건에 쓸 수 있는 신호는 판단(`PodStatus`, 7.5), 다른 Pod보다 높은 값(`outliers`, 7.6), 지표 값 임계(gauge는 마지막 값, counter는 분당). 규칙 파일은 JSON Schema로 검증하고 틀리면 이전 규칙을 그대로 씀. 필드 이름, 서버가 읽는 방법, 화면은 T28에서 정함(5.5) | 확정 (2026-11-26) |
| 자동 규칙 | 서버는 ConfigMap `glasspod-rules`(`deploy/server/rules.yaml`)을 Pod에 볼륨으로 붙여 `GLASSPOD_RULES_FILE`을 5초마다 다시 읽음(새 권한 없음, `kubectl apply` 뒤 kubelet이 파일을 바꾸기까지 보통 1분 안팎). 필드는 `name`·`mode`·`description`·`target { namespace, deployment }`·`when`(조건마다 `status`·`outlier`·`metric`+`above`/`below` 가운데 하나와 `for`)·`action`(`restart`·`isolate`·`scale { by, min, max }`)·`cooldown`·`maxPerHour`, 모르는 필드는 틀린 파일. 판단 주기(1초)마다 Pod별로 조건을 보고 모두 `for`만큼 이어지면 발동, 쉬는 시간은 규칙마다. 넓은 영향 막기: 한 주기에 Deployment마다 규칙 하나, Pod 조치는 건강한 Pod가 원하는 replica 수의 절반 이상 남을 때만, 규칙의 격리는 Deployment마다 1개까지, HPA가 있으면 스케일 건너뜀. 알림만도 같은 검사를 거쳐 '실행했을 것'·'건너뜀'을 남기고, 자동은 조치 길을 실행 주체 '규칙 이름'으로 부름. 기록은 서버 전체 최근 1,000건. 화면은 왼쪽 메뉴 '자동 규칙'과 타임라인·'무슨 일이 있었나'의 규칙 줄. 자세한 내용은 5.5와 `docs/guides/T28.md` | 확정 (2026-11-27) |
| 전체 재시작과 롤백 | 한눈에 보기의 Deployment 카드에서 실행. 전체 재시작은 Pod 템플릿에 `kubectl rollout restart`와 같은 주석을 넣는 merge patch 한 번, 롤백은 바로 이전 revision의 ReplicaSet 템플릿으로 `kubectl rollout undo`와 같게 바꾸는 JSON Patch 한 번(uid·`generation` test). 롤백은 서랍의 미리 보기에서 본 ReplicaSet으로만 실행. 일시 중지한 Deployment는 거부, 롤아웃 중은 경고만. 미리 보기는 이미지 값과 바뀌는 항목 이름만(환경변수·주석 값은 보내지 않음). 자동 규칙의 조치에는 넣지 않음. 권한은 감시 대상 namespace의 Role에 `deployments: patch`. 자세한 내용은 `docs/guides/T29.md` | 확정 (2026-12-05) |

## 4. 전체 구성

```text
[Pod 안: 내 앱 + SDK]
   |  (1) 앱 내부 상태를 보냄 (push, WebSocket)
   v
[Glasspod 서버] <-- (2) Kubernetes API를 watch해 Pod, Deployment 상태를 받음
   |            --> (4) 조치가 정해지면 Kubernetes API 호출
   v
[웹 화면]  (3) 개발자가 보고, 버튼을 누르면 서버로 요청
```

| 구성 요소 | 위치 | 역할 |
| --- | --- | --- |
| SDK | 감시 대상 앱 안 (라이브러리) | 앱 내부 상태 수집, 서버로 전송, 서버 요청에 응답 |
| Glasspod 서버 | 클러스터 안 Deployment | SDK 연결 수신, 쿠버네티스 watch, 상태 결합·판단, 규칙 평가, 조치 실행과 기록 |
| 웹 화면 | 개발자 브라우저 | 목록·상세 표시, 조치 버튼, 자동 규칙과 그 기록 보기(규칙은 ConfigMap에서 고침) |
| Kubernetes API | 클러스터 (기존) | 클러스터 상태 제공, 조치 수행 |

## 5. 구성 요소별 동작

### 5.1 SDK

수집하는 것:

- **자동 수집** (`runtime.*`, `http.*`): 이벤트 루프 지연·사용률, 힙·프로세스 메모리와 컨테이너 메모리 한도, CPU 시간, HTTP 요청 수·응답 시간·오류·끊긴 요청·처리 중인 요청(Node SDK는 Express 미들웨어로 모음)
- **개발자 등록** (`app.*`): 큐 길이, 커넥션 수 같은 앱 고유 값과 앱 내부 상태(예: `ready`, `draining`)
- **사건**: 예외, 상태 전환, 개발자가 정의한 이벤트
- **자기 위치**: Pod 이름과 namespace (Downward API로 받은 환경변수)

SDK가 앱을 망치면 안 됩니다. 다음을 지킵니다.

- 서버가 없거나 연결이 끊겨도 앱은 정상 동작합니다. SDK 내부 오류를 앱으로 던지지 않습니다.
- 수집과 전송은 가볍게 합니다. Node.js에서는 SDK도 앱과 같은 이벤트 루프를 쓰므로 힙 스냅샷 같은 무거운 작업은 하지 않습니다.
- 메모리 사용에 상한을 둡니다. 보내지 못한 데이터는 정해진 양만 들고 있습니다(event 500개, metrics는 쌓지 않음, 7.4).
- 앱의 종료 동작을 바꾸지 않습니다. 처리되지 않은 예외는 서버로 보낸 뒤 원래대로 종료하고, 종료 시그널(SIGTERM) 처리는 가로채지 않습니다.
  - Node SDK(2026-11-10): `process`의 `uncaughtExceptionMonitor`에서 보내고 기다리지 않습니다. 오류 출력, 종료 코드, 종료 시점이 SDK가 없을 때와 같습니다. 메시지가 운영체제의 소켓 버퍼에 들어가면 프로세스가 끝나도 운영체제가 마저 보냅니다(같은 컴퓨터에서 100KB까지 확인, `docs/guides/T06.md`). 처음 초안의 '최대 1초 대기'는 기다리는 동안 앱 코드가 계속 돌고 오류 출력의 위치가 바뀌어 쓰지 않습니다.
  - 예외(2026-11-09): Node SDK는 Node 내장 `WebSocket`을 쓰는데, 열린 연결을 `unref()`할 방법이 없어 연결된 동안에는 이벤트 루프가 비지 않습니다. 이벤트 루프가 비기를 기다려 끝나는 앱은 종료 처리에서 `glasspod.stop()`을 부릅니다. SIGTERM을 처리하지 않는 앱과 `process.exit()`를 부르는 앱은 영향이 없습니다. SDK의 타이머는 모두 `unref()`하므로 연결이 끊긴 동안에는 앱 종료를 막지 않습니다. 응답 없는 연결(7.4)을 끊은 경우에는 그 소켓이 운영체제가 정리할 때까지(리눅스 기본 약 15분) 남아 이벤트 루프를 붙잡을 수 있습니다(2026-11-12).

Java SDK(2026-12-08, `docs/guides/T31.md`)는 위의 원칙을 이렇게 지킵니다.

- 자기 데몬 스레드(`glasspod`) 하나에서 보내므로 앱 스레드를 막지 않고, JVM 종료도 막지 않습니다. 공개 API는 어느 것도 예외를 던지지 않습니다.
- 처리되지 않은 예외는 앱이 둔 기본 처리기를 감싸, 먼저 보고하고(소켓에 넘길 때까지 최대 500ms) 원래 처리기를 부릅니다. 없었으면 JVM이 하던 대로 출력합니다. 스레드 하나가 끝나도 JVM은 계속 도는 일이 보통이라 `fatal`은 붙이지 않고, 다른 event처럼 묶기와 한도를 따릅니다.
- Spring Boot 앱은 starter 의존성만 넣으면 켜지고, 웹 서버가 남은 요청을 마친 뒤(graceful shutdown) 1000으로 닫습니다. HTTP 요청은 서블릿 필터로 세며(`/actuator/**`는 뺌), 컨트롤러에서 난 예외는 응답이 5xx로 끝날 때만 `route`와 함께 보냅니다. Spring MVC가 아닌 앱(배치 등)에 넣으면 지표·event·snapshot만 보내고 HTTP 요청은 세지 않습니다.
- **Node와 다른 점**: SDK가 앱의 요청 스레드와 따로 돌아, 앱이 데드락에 걸리거나 요청 스레드가 모두 막혀도 `metrics`와 snapshot 답은 갑니다. '앱 멈춤 의심'(7.5)은 JVM 전체가 멈출 때(긴 GC 정지 등)만 나옵니다. 스레드 상태를 보는 기능은 이후 확장입니다(11장).

### 5.2 서버

- 두 곳에서 데이터를 받습니다.
  - SDK: 앱 내부 상태
  - Kubernetes API watch: Pod 상태(Running, 재시작 횟수, OOMKilled 같은 종료 이유), Deployment의 replica 수, 클러스터 이벤트
- SDK 연결은 `hello`의 Pod가 접속 IP 또는 ServiceAccount 토큰과 맞는지 확인한 뒤에 받습니다(9장).
- Pod(namespace + 이름)를 키로 둘을 합쳐 Pod 하나의 그림을 만듭니다. 예: "Pod A: Running, 재시작 3회, 큐 길이 1,200, 마지막 예외는 DB timeout"
- 클러스터 안에 Deployment로 띄우고, 자기 ServiceAccount로 API를 호출합니다. 권한은 RBAC로 필요한 만큼만 줍니다(5.4).
- 볼 namespace는 환경변수로 정하고 namespace마다 watch합니다. 그래서 관찰 권한도 namespace에 한정된 Role로 줄 수 있습니다. 클러스터 밖에서 개발할 때는 kubeconfig context를 이름으로 정해야 watch하고, kubeconfig의 current-context는 따라가지 않습니다. context를 바꿨을 때 다른 클러스터를 보거나 거기에 조치하지 않게 하기 위해서입니다(2026-11-14, `docs/guides/T12.md`).
- SDK 신호와 Pod 상태를 함께 보고 상태를 판단합니다(7.5).
- SDK에서 받은 것은 둘로 나눠 듭니다(2026-11-14, `docs/guides/T11.md`).
  - 지금 상태: Pod마다 연결 여부, instance, 마지막으로 metrics를 받은 시각과 마지막 값, `seq`. 상태 판단이 바로 읽도록 서버 메모리에 둡니다. 서버가 다시 시작되면 SDK가 다시 붙으며 채워집니다. 판단과 자동 규칙의 쉬는 시간·시간당 횟수도 새로 시작하므로, PostgreSQL에 기록이 남아 있어도 재시작 뒤에는 Pod마다 '처음 판단' 판단 변화가 한 줄 더 남습니다.
  - 기록: 지표 시계열(counter는 증가량과 리셋 표시 포함), event, 연결 기록, 지워진 Pod의 마지막 요약, 상태 판단이 바뀐 기록(2026-11-16, `docs/guides/T14.md`), Pod에 대한 쿠버네티스 Event(2026-11-17, `docs/guides/T19.md`). 저장소 어댑터(3장 '서버 데이터 보관')에 최근 30분을 둡니다.
  - 같은 Pod에 새 연결이 붙으면 지금 상태는 새 연결을 따르고, 예전 연결에서 온 메시지는 기록만 합니다.
- 서버는 시계를 둘로 나눠 씁니다(2026-12-01, `docs/guides/T35.md`). 화면에 보이거나, 저장하거나, 쿠버네티스·SDK의 시각과 견주는 것은 벽시계입니다. 침묵 시간, 오래된 값(3주기), 60초 창, 강조를 켜고 끄는 15초, 자동 규칙의 `for`·`cooldown`·`maxPerHour`처럼 길이를 재는 것은 판단용 시계입니다. 판단용 시계는 뒤로 가지 않고, 벽시계가 뛰어도 그대로이며, 서버 자신이 멈춰 있던 시간(이벤트 루프 막힘, 프로세스 정지, 맥 잠자기)은 세지 않습니다(한 번에 1.5초까지만 흐름, 넘으면 로그 `server paused`). 판단용 시각은 서버 메모리에만 있고 저장소와 API 본문에는 넣지 않습니다.

### 5.3 웹 화면

화면 구성은 2026-11-15에 Figma 시안 세 가지(표 중심, 유리 타일, 문제 먼저)를 같은 데이터로 그려 비교한 뒤 정했습니다. 시안 파일(Figma 'Glasspod UI 시안')은 저장소 밖에 있습니다. 처음에는 밝은 화면만 만들었고 어두운 화면은 2026-12-19에 더했습니다(12장 '다크 모드', `docs/guides/T33.md`). 왼쪽 메뉴 맨 아래(실시간 상태 위)에 '시스템 · 밝게 · 어둡게' 선택이 있습니다.

- **틀**: 왼쪽 메뉴, 가운데 Pod 목록, 오른쪽 상세의 분할 화면입니다. 목록과 상세를 오가지 않고 한 화면에서 원인을 따라갑니다(6장). 왼쪽 메뉴에는 namespace 고르기, Pod, 격리된 Pod, 조치 기록, 자동 규칙(T28), 실시간 연결 상태를 둡니다.
- **목록**: 강조할 Pod(위험, 주의)를 '지금 볼 것'으로 묶어 맨 위에 두고, 그 아래는 정상, SDK 없음처럼 판단별로 묶습니다. Deployment별로 묶어 보기도 둡니다. 항목마다 상태 배지, Pod 이름, 판단 이유, 지표 3개(이벤트 루프 지연 p99, 힙 사용, HTTP 요청 p99)를 보여 줍니다. Java Pod(SDK가 `java@…`로 알림)는 이벤트 루프가 없으므로 첫 칸에 최근 1분 동안 GC에 쓴 시간(`runtime.gc.time_ms`의 증가량)을 보여 주고, '앱 멈춤 의심'과 snapshot 응답 없음의 문장은 'JVM 멈춤'을 말합니다(2026-12-10, `docs/guides/T40.md`). 5xx 응답이 있으면(분당 0보다 크면) 작은 표시를 붙입니다. HTTP 지표를 보내지 않는 앱과, 받은 지 지표 3주기보다 지난 값(요청이 끊긴 Pod의 요청 p99 등)은 '—'로 둡니다. 같은 Deployment의 다른 Pod보다 지표가 높은 Pod(7.6)는 판단이 정상이어도 주의로 '지금 볼 것'에 넣고, 그 지표 칸을 주의 색으로 칠하고 '다른 Pod보다 높음' 한 줄을 붙입니다(2026-11-25, `docs/guides/T34.md`).
- **오른쪽, Pod를 고르기 전**: Deployment별 요약(쿠버네티스 Ready 수와 Glasspod 판단별 수)과 최근 30분 판단 변화 타임라인
- **상세**: 머리줄(상태 배지, Pod 이름, 조치 버튼), '무슨 일이 있었나'(재시작과 원인 후보 event를 시간 순으로), 지표 그래프 4개(같은 Deployment의 다른 Pod 선과 재시작 지점을 함께 그림, 기간 5·15·30분, 기본 30분), snapshot, 이 Pod의 조치 기록. 기본 기간 30분은 서버 보관 기간이자 '재시작' 판단이 남는 시간이라 재시작 전후가 늘 보입니다.
- **조치 버튼**: 오른쪽 서랍에서 확인한 뒤 서버로 요청합니다. 서랍은 대상, 일어날 일, 조치 뒤의 영향(예: 트래픽에서 빼면 트래픽을 받을 Pod와 그 판단)을 보여 줍니다. 브라우저는 쿠버네티스를 직접 호출하지 않고, 권한은 서버에만 있습니다.
- **격리된 Pod**: 격리한 때와 그때의 판단, 지금 판단과 지표, 삭제 버튼
- **조치 기록**: 시각, 조치, 대상, 실행 주체, 결과, 내용. 자동 규칙(확장 기능)이 실행한 조치는 실행 주체에 규칙 이름이 들어갑니다.
- **자동 규칙**(2026-11-27, `docs/guides/T28.md`): 가운데 목록 칸 없이 넓게 씁니다. 위에 규칙 파일 상태(읽은 시각, 틀렸으면 그 이유와 '이전 규칙을 그대로 씁니다'), 규칙마다 카드(모드 배지, 대상 Deployment, 조건, 조치와 쉬는 시간, 지금 조건이 맞는 Pod와 '12초째 · 18초 뒤 발동', 쉬는 중, 미리 알릴 것), 아래에 기록 표(시각, 규칙·모드, 조치, 대상, 결과 '실행했을 것'·'실행함'·'건너뜀', 문장과 그때 값)입니다. 규칙은 화면에서 고치지 않습니다. 한눈에 보기 타임라인과 상세 '무슨 일이 있었나'에도 규칙 기록이 한 줄씩 들어가고, 격리된 Pod 카드의 '격리할 때 판단'에는 그때 다른 Pod보다 높던 값의 이름이 붙습니다.
- **말투**: 화면 글은 '~합니다'로 씁니다.
- **서버 API**(2026-11-16, `docs/guides/T14.md`): 화면은 목록·상세·판단 변화 조회 API와 SSE 하나(`/api/stream`)로 받습니다. 목록 지표는 지금 instance의 마지막 값(받은 지 지표 3주기보다 지난 값은 뺌, 2026-11-25 T34)이고, 5xx/분은 `http.requests.errors_total`의 최근 60초 증가량 합입니다. Pod 항목에는 지표 비교(7.6)의 `outliers`가 있을 때만 붙습니다. 화면의 '몇 초째'는 본문의 `serverTime`(서버 시계)으로 셉니다.
- **목록 화면 구현**(2026-11-17, `docs/guides/T18.md`): 모든 화면이 분할 화면 틀 안에 그려지고 오른쪽 자리만 주소로 바뀝니다(`/` 한눈에 보기, `/pods/:namespace/:name` 상세). 고른 namespace는 주소의 `?namespace=`로 이어 갑니다. 틀이 SSE 연결 하나를 열어 세 칸이 함께 쓰고, 서버 시계로 1초마다 시간을 다시 셉니다. 짧게 지나가는 판단(새 Pod의 1~2초 '준비 안 됨', 크래시 직후의 '연결 끊김')도 거르지 않고 바로 보여 줍니다(거르는 일은 자동 규칙의 지속 시간). 서버의 판단 근거(`reason`)는 코드 값이라 화면 문장은 웹이 판단과 구조 필드로 만듭니다. 격리된 Pod와 조치 기록 메뉴는 그 화면을 만들 때까지 '준비 중'으로 뒀습니다(T21·T23에서 살림). 지표 값은 지표 비교(T34)가 생기기 전까지 색으로 강조하지 않았습니다.
- **상세 화면 구현**(2026-11-17, `docs/guides/T19.md`): '무슨 일이 있었나'는 SDK event, 쿠버네티스 Event(서버가 30분 보관), SDK 연결, 판단 변화, 쿠버네티스 종료 이유로 본 재시작을 늦은 것부터 한 줄씩 두고, 재시작 원인 후보 event(직전 instance의 error·warn, 7.5)에 '후보 N'을 붙입니다. 그래프는 고정 3개(힙 사용, 이벤트 루프 p99, 요청 p99. Java Pod는 이벤트 루프 p99 자리에 GC 시간)와 이 Pod가 보내는 지표에서 고르는 하나이고, counter는 분당 값으로 그립니다. 같은 Deployment의 다른 Pod 선(지금 있는 Pod만, 10개까지)과 새 instance로 붙은 때의 재시작 점선을 함께 그리고, 지표가 3주기보다 오래 비거나 instance가 바뀐 곳에서 선을 끊습니다. 끊긴 곳은 다음 값까지 통째로 비우고, 앞뒤가 끊겨 선이 되지 않는 값은 점으로 그립니다. 그래프 머리글은 마지막 값이 지표 3주기보다 오래되면 '—'입니다. 마우스를 올리면 그 시각의 값을 보입니다(2026-12-17, `docs/guides/T46.md`). 화면은 틀의 SSE에서 그 Pod 항목이 바뀌면 상세와 시계열을 5초에 한 번까지 다시 받습니다. snapshot은 Pod를 열 때 한 번과 '다시 받기'로만 묻고, SDK가 연결되어 있지 않으면 묻지 않습니다. 조치 버튼과 조치 기록 칸은 조치를 만들 때까지 흐리게 뒀고, T21에서 '재시작'과 조치 기록 칸을 살렸습니다. 노드 이름은 넣지 않습니다. 쿠버네티스 종료 이유가 `OOMKilled`인 재시작은 SIGKILL이라 앱이 죽는 순간의 event를 보내지 못하므로, 재시작 줄에 그 안내와 컨테이너 메모리 한도를 적고, 네 번째 그래프의 기본값을 `runtime.memory.rss_bytes`로 둡니다(직접 고른 지표가 있으면 그 지표, 2026-12-04, `docs/guides/T36.md`). 종료 코드가 143인 재시작은 재시작 줄에 '보통 종료 신호(SIGTERM)를 받고 끝났다는 뜻'을 덧붙입니다. JVM은 SIGTERM에 정상으로 끝나도 143이라 쿠버네티스에 `Error`로 남기 때문입니다(2026-12-10, `docs/guides/T40.md`). 원인 후보가 하나도 없는 재시작은 재시작 줄에 직전 instance에서 받은 error·warn event가 없다는 것과 `kubectl -n <namespace> logs <Pod> --previous` 명령을 적습니다. 서버가 직전 instance를 알고 지금 instance의 SDK가 연결되어 있을 때만 적으며, `OOMKilled`는 위의 안내만 씁니다(2026-12-14, `docs/guides/T41.md`). 쿠버네티스가 재시작을 알린 뒤 새 instance가 붙기 전에도 서버가 방금 죽은 instance를 직전으로 보아 후보를 바로 보여 주고, 그동안 재시작 줄은 '새 instance …로 다시 붙음'을 적지 않습니다(안내의 연결 조건은 그대로, 2026-12-18, `docs/guides/T44.md`).
- **조치 화면 구현**(2026-11-21, `docs/guides/T21.md`): 확인 서랍(시안 확정-3)은 대상 카드, '실행하면' 단계, 영향(재시작이면 같은 Deployment에서 트래픽을 받을 Pod와 그 판단, 새 Pod 줄), 경고, 안내, 실행·취소 버튼이고, 실행 결과를 서랍 안에 보여 줍니다. 영향은 화면이 이미 받은 목록으로 계산합니다. 조치 버튼은 쿠버네티스에 없는 Pod, 지워지는 중인 Pod, 조치가 꺼진 namespace에서 꺼지고 이유를 보입니다(목록 본문의 `actionNamespaces`). 조치 기록 화면(`/actions`, 시안 확정-5)은 가운데 목록 칸 없이 넓은 표이고 조치·결과·대상 이름으로 거릅니다. 상세의 조치 기록 칸, '무슨 일이 있었나', 한눈에 보기 타임라인에 조치 줄이 들어갑니다. '트래픽에서 빼기'와 격리된 Pod 메뉴는 T23에서 살렸습니다.
- **격리 화면 구현**(2026-11-23, `docs/guides/T23.md`): 상세 머리줄의 '트래픽에서 빼기'는 서랍(시안 확정-3)을 열고, 서랍은 서버 미리 보기로 뗄 라벨과 빠질 Service, 대신할 Pod를 만들 ReplicaSet을 보여 줍니다. 트래픽에서 뺀 Pod는 판단 배지 옆에 '격리됨' 배지가 붙고, 머리줄 버튼은 '삭제' 하나입니다. 가운데 목록에서는 판단 묶음과 '지금 볼 것'·'문제' 탭에서 빠져 맨 아래 '격리됨' 묶음에 들어가고, Deployment 요약에서도 빠집니다. 격리된 Pod 화면(`/isolated`, 시안 확정-4)은 가운데 목록 칸 없이 Pod마다 카드(원래 Deployment, 격리한 때, 격리할 때 판단, 실행, 지금 판단과 지표 3개, 상세 보기·삭제)이고, 삭제는 확인 서랍을 한 번 더 엽니다. 격리 정보는 Pod의 라벨·주석에서 읽으므로 서버를 다시 시작해도 남습니다. 상세 그래프는 격리된 Pod를 원래 Deployment의 Pod와 함께 그립니다.
- **스케일 화면 구현**(2026-11-24, `docs/guides/T24.md`): '스케일 조정'은 한눈에 보기의 Deployment 카드에만 둡니다(쿠버네티스에 있는 Deployment만). HPA가 붙은 Deployment는 버튼 앞에 'HPA 최소~최대' 칩(주의 색)이 붙고 버튼에 경고가 뜹니다. 서랍(확정-3 틀)은 대상 카드 아래에 replica 수 고르기(−, 숫자, +)를 두고, '실행하면'(늘리면 새 Pod 수, 줄이면 지울 Pod 수와 쿠버네티스가 고르는 순서), 지금 이 Deployment의 Pod와 새 Pod·지울 Pod 줄, HPA·0개 경고를 고른 수에 맞춰 다시 그립니다. 조치 기록과 타임라인에서 Deployment 대상은 육각형 아이콘과 이름이고 한눈에 보기로 잇습니다. Pod 상세의 조치 기록에는 넣지 않습니다.
- **전체 재시작·롤백 화면 구현**(2026-12-05, `docs/guides/T29.md`): Deployment 카드 아랫줄에 '스케일 조정', '전체 재시작', '롤백'을 둡니다. 롤아웃 중이면 '롤아웃 중' 칩, 일시 중지면 '일시 중지' 칩을 붙이고 일시 중지한 Deployment와 이전 revision이 없는 Deployment(롤백)는 버튼을 끕니다. 서랍(확정-3 틀)은 '실행하면' 단계, 지금 이 Deployment의 Pod와 새 Pod 줄, 롤아웃 중·Recreate 경고를 보입니다. 롤백 서랍은 열 때 서버 미리 보기를 받아 '바뀌는 것'(컨테이너 이미지는 지금 값 → 되돌릴 값, 환경변수·라벨·주석·그 밖의 필드는 이름과 생김·없어짐·바뀜)을 먼저 보이고, 되돌릴 ReplicaSet에 Pod가 이미 있으면(멈춘 롤아웃) 그 Pod는 '그대로 남음'으로 둡니다. 바뀌는 것이 재시작 시각 주석뿐이면 경고합니다.

- **지표 비교 화면 구현**(2026-11-25, `docs/guides/T34.md`): 서버가 보낸 `outliers`가 있는 Pod는 목록에서 판단 강조가 없으면 주의(왼쪽 띠, 묶음 점, '지금 볼 것'·'문제' 탭)로 다룹니다. 목록 지표 칸 3개 가운데 높은 것은 주의 색이고 마우스를 올리면 다른 Pod의 중앙값이 보이며, 판단 문장 아래에 '다른 Pod보다 높음 · 요청 p99 1,003 ms (다른 Pod 31 ms)'처럼 한 줄을 둡니다. 판단이 정상이면 판단 문장은 '연결과 쿠버네티스 상태는 정상'입니다. 상세 머리줄 아래에는 '같은 Deployment의 다른 Pod N개보다 높습니다: …' 상자를 두고, 네 번째 그래프의 기본값은 높은 지표 가운데 고를 수 있는 것(`app.*` gauge, 그다음 5xx. `app.*` 먼저는 2026-11-26 T26)이 먼저입니다. 격리된 Pod는 비교하지 않고 강조하지 않습니다. 한눈에 보기의 Deployment 요약은 판단별 수 그대로입니다.
- **M1 점검에서 고친 것**(2026-11-26, `docs/guides/T26.md`): 한눈에 보기의 Deployment 카드 요약(막대와 판단별 수)은 쿠버네티스에서 이미 지워진 Pod를 세지 않아 막대가 지금 있는 Pod 수와 맞습니다(지우는 중인 Pod는 셈). 지운 Pod는 가운데 목록의 '종료됨' 묶음에 30분 남고, 재시작·삭제·스케일 서랍도 그렇게 안내합니다. 새 Pod가 처음 정상이 된 판단 변화(시작 중·SDK 없음 → 정상)는 '다시 정상'이 아니라 '이상 신호가 없습니다'입니다.

### 5.4 쿠버네티스 조치

| 조치 | 쿠버네티스에서 일어나는 일 | 필요한 권한 | 쓰는 상황 |
| --- | --- | --- | --- |
| Pod 재시작 | Pod를 삭제하면 컨트롤러가 새로 만듦 | pods: delete | 한 Pod만 이상할 때 |
| 트래픽에서 빼기 (격리) | Pod 라벨을 바꿔 Service와 ReplicaSet에서 떼어 냄. ReplicaSet이 대신할 새 Pod를 만들고, 기존 Pod는 살아 있는 채로 남음 | pods: patch, services: get·list | 원인 조사 |
| 격리된 Pod 삭제 | 트래픽에서 뺀 Pod만 지움. 다시 만들어지지 않음 | pods: delete | 조사가 끝났을 때 |
| 스케일 조정 | Deployment의 scale 값 수정 | deployments/scale: get, patch | 부하가 늘었을 때 |
| 전체 재시작 | Deployment 템플릿에 재시작 시각 주석 추가 (`kubectl rollout restart`와 같은 방식) | deployments: get, patch | 설정 변경 반영 |
| 롤백 | 바로 이전 revision의 ReplicaSet 템플릿으로 Deployment를 되돌림. API에 롤백 명령이 따로 없어 직접 구현 | replicasets: list, deployments: get, patch | 새 버전 배포 뒤 문제 |

관찰에 필요한 권한은 pods, deployments, replicasets, events, horizontalpodautoscalers의 get/list/watch와 services의 get/list입니다.

SDK 신원 확인을 토큰으로 하면(9장) 서버에 클러스터 범위 권한 `authentication.k8s.io` `tokenreviews: create` 하나가 더 필요합니다(`deploy/server/rbac-tokenreview.yaml`, ClusterRole과 ClusterRoleBinding). TokenReview는 클러스터 범위 자원이라 namespace에 한정된 Role로 줄 수 없습니다. 조치 권한이 아니라 받은 토큰이 유효한지 묻는 검증 권한이고, 자원을 읽거나 바꾸지 못하며 토큰을 만들지도 못합니다. 'ClusterRole로 조치 권한을 주지 않는다'는 규칙의 예외가 아닙니다(2026-12-07 사용자 결정, `docs/guides/T30.md` 결정 4).

주의할 점:

- **격리**: Service selector와 ReplicaSet selector가 함께 쓰는 라벨을 바꿔야 합니다. 어느 라벨을 바꿀지는 실행할 때 두 selector를 읽어 정합니다. 격리된 Pod는 더 이상 Deployment가 관리하지 않으므로 조사가 끝나면 직접 삭제해야 합니다. 화면에 격리된 Pod 목록을 따로 보여 줍니다.
- **격리 구현**(2026-11-23, `docs/guides/T23.md`): 이 Pod를 고르는 Service마다 이미 뗀 키가 없으면 그 selector 키 하나(ReplicaSet `matchLabels`에도 있는 키 먼저, 이름순)를 떼고, ReplicaSet selector의 키가 하나도 떼어지지 않았으면 하나 더 뗍니다(`pod-template-hash`는 마지막). 데모 앱은 `app` 하나입니다. 떼는 것과 함께 표시 라벨 `glasspod/isolated=true`와 주석(격리 시각, 뗀 라벨, 그때 판단, 원래 Deployment·ReplicaSet, 실행 주체)을 붙이고, 읽은 `resourceVersion`을 넣은 merge patch 한 번으로 보냅니다. ReplicaSet 컨트롤러가 ownerReference를 떼고 대신할 Pod를 만듭니다. 이 Pod를 고르는 Service가 없으면 뺄 것이 없으므로 거부합니다. 컨트롤러가 없는 Pod는 Service에서만 빠집니다. 되돌리기 조치는 없고 뗀 라벨은 주석에 남습니다. 이미 맺은 연결(keep-alive)은 라벨을 떼도 끊기지 않습니다.
- **스케일**: HPA가 관리하는 Deployment는 수동으로 바꾼 값을 HPA가 다시 덮어씁니다. HPA가 있으면 버튼에 경고를 표시합니다.
- **스케일 구현**(2026-11-24, `docs/guides/T24.md`): Deployment 본체가 아니라 scale 하위 자원만 읽고 바꿉니다. 읽은 `spec.replicas`를 기록의 from으로 남기고, `{ metadata: { uid }, spec: { replicas } }` merge patch 한 번으로 바꿉니다. uid가 precondition이라 같은 이름으로 다시 만든 Deployment는 건드리지 않고, Deployment status가 자주 바뀌므로 `resourceVersion`은 넣지 않습니다(그사이 다른 쪽이 바꾼 수는 덮어씀). HPA는 watch해 두고 경고만 합니다. HPA는 replica 수가 범위 밖이면 곧 범위 안으로 되돌리고, 지표가 있으면 범위 안에서도 다음 평가 때 바꾸며, replica 수가 0이면 조정을 멈춥니다. 줄일 때 지울 Pod는 ReplicaSet 컨트롤러가 고릅니다(준비 안 된 Pod, 늦게 만든 Pod 먼저). 트래픽에서 뺀 Pod는 Deployment가 놓아주었으므로 replica 수에 들지 않습니다.
- **기록**: 수동이든 자동이든 모든 조치를 기록합니다. 실행 주체(개발자 또는 규칙 이름), 시각, 대상, 조치, 결과를 남깁니다. 서버가 거부한 요청(조치가 꺼진 namespace, 대상이 바뀜 등)도 실패로 남깁니다(2026-11-21, `docs/guides/T21.md`).
- **전체 재시작 구현**(2026-12-05, `docs/guides/T29.md`): Deployment를 새로 읽어 uid와 일시 중지를 확인한 뒤 `metadata.uid`를 넣은 merge patch 한 번으로 `spec.template`의 `kubectl.kubernetes.io/restartedAt` 주석을 지금 시각으로 바꿉니다. 새 ReplicaSet이 배포 방식(RollingUpdate·Recreate)대로 Pod를 바꿉니다. 성공은 patch가 받아들여진 때입니다. 트래픽에서 뺀 Pod는 Deployment가 놓아주었으므로 남습니다.
- **롤백 구현**(2026-12-05, `docs/guides/T29.md`): `kubectl rollout undo`(v1.34.1)와 같게, 이 Deployment가 가진 ReplicaSet 가운데 revision이 가장 큰 것을 지금, 둘째를 이전으로 봅니다. 이전 템플릿에서 `pod-template-hash` 라벨만 빼고 `spec.template`을 통째로 바꾸고, Deployment 주석은 kubectl이 남기는 것(`last-applied-configuration`, `revision` 등)만 지금 값, 나머지는 이전 ReplicaSet의 것으로 둡니다. JSON Patch의 `test`로 uid와 `generation`이 읽은 뒤 그대로일 때만 바꿉니다. 템플릿은 쿠버네티스가 준 JSON 그대로 다룹니다(client-node 모델은 모르는 필드를 버림). 이전 revision이 없거나 템플릿이 지금과 같으면, 컨트롤러가 마지막 변경을 아직 처리하지 않았으면, 일시 중지면, 이전 ReplicaSet이 화면에서 본 것과 다르면 거부합니다. 한 번 더 롤백하면 되돌리기 전 버전으로 돌아갑니다. 매니페스트를 `kubectl apply`하면 매니페스트의 템플릿으로 다시 바뀝니다.
- **재시작**(2026-11-22, `docs/guides/T22.md`): Pod를 지우면 쿠버네티스가 Service에서 빼는 것과 앱에 SIGTERM을 보내는 것이 함께 일어납니다. 앱이 바로 끝나면 빠진 것이 퍼지기 전에 옛 Pod IP로 간 새 연결이 시간 초과로 실패할 수 있으므로, 대상 앱에 preStop 지연을 둡니다(8장). 지연 동안 서버의 판단은 '종료됨'이고 같은 Pod에 다시 보낸 재시작은 `target-terminating`으로 거부합니다.
- **검사**(2026-11-21): 서버는 쿠버네티스를 부르기 전에 namespace 제한(`GLASSPOD_ACTION_NAMESPACES`), 쿠버네티스 연결, 대상이 있는지, 화면이 확인한 uid와 같은지, 이미 지워지는 중인지, 같은 대상에 실행 중인 조치가 있는지를 차례로 봅니다. 전체 재시작과 롤백은 uid 다음에 일시 중지도 봅니다(T29). 쿠버네티스 호출에도 uid를 precondition으로 넣고 10초까지만 기다립니다.

### 5.5 자동 규칙 (확장 기능)

- **구조**: 조건 + 조치 + 안전장치
- **예**: `app.queue.length`가 1,000을 넘은 채 2분 계속되면 replica를 1 늘린다 (최대 5개, 10분에 한 번까지)
- **안전장치**: 조건 지속 시간(순간적으로 튄 값 무시), 쿨다운, 상한(최대 replica, 시간당 실행 횟수), 대상 범위(namespace, Deployment). 시간은 모두 판단용 시계(5.2)로 재서, 벽시계가 뛰거나 서버가 멈췄다 깨어나도 일찍 발동하지 않습니다
- **모드**: 꺼짐(기본) → 알림만 → 자동. "알림만"에서는 조건이 맞으면 실행하지 않고 "이 규칙이 지금 실행됐을 것"을 화면에 표시합니다. 개발자가 판단이 맞는지 확인한 뒤 자동으로 바꿉니다.
- **문법**(2026-11-26 확정, 필드는 2026-11-27 `docs/guides/T28.md`): 규칙은 ConfigMap `glasspod-rules`(`deploy/server/rules.yaml`)의 YAML이고 `kubectl apply`로 바꿉니다. 기준은 `packages/protocol/schema/rules.schema.json`입니다. 조건은 신호 이름을 키로 쓰고(`status`, `outlier`, `metric` + `above`/`below`) 모두 `for`(0s~1h)가 필요하며, 여러 조건은 모두 맞을 때만입니다. 조치는 `restart`(조건이 맞은 Pod 재시작), `isolate`(그 Pod를 트래픽에서 빼기), `scale { by, min, max }`(그 Deployment의 원하는 수에 by를 더하고 범위로 자름)이고 삭제는 하지 않습니다. `cooldown`(30s~24h)은 필수, `maxPerHour`는 선택입니다. 모르는 필드, 이름 겹침, 범위 밖 시간이 있으면 틀린 파일이고, 서버는 이전 규칙을 그대로 쓰고 화면과 로그(`rules invalid`)에 알립니다.
- **신호 읽기**: `status`는 지금 판단, `outlier`는 그 Pod에 켜진 지표 비교 강조(7.6), `metric`은 gauge의 마지막 값, counter의 최근 60초 증가량, `event:error`(error event 분당)입니다. 받은 지 3주기보다 지난 값은 맞지 않는 것으로 봅니다. 조건은 Pod마다이고, 규칙은 대상 Deployment의 Pod 가운데 쿠버네티스에 있고 지워지는 중이 아니며 트래픽에서 빼지 않은 Pod만 봅니다.
- **발동과 넓은 영향 막기**: 조건을 채운 Pod가 있고 쉬는 중이 아니면 먼저 채운 Pod로 발동합니다. 쉬는 시간은 규칙마다이고 알림만·실행·건너뜀 모두에서 시작합니다. 한 판단 주기에 Deployment마다 규칙 하나만 발동하고(그 Deployment에 규칙 조치가 실행 중이면 기다림), Pod 조치는 그 Pod를 뺀 건강한 Pod(Ready, 위험 판단 아님, 이 규칙의 조건에 맞지 않음)가 원하는 replica 수의 절반(올림, 적어도 1)보다 적으면, 트래픽에서 빼기는 그 Deployment에 격리된 Pod가 있으면, 스케일은 HPA가 있거나 이미 한도면 건너뜁니다. 알림만도 같은 검사를 거칩니다.
- **실행과 기록**: 자동은 수동과 같은 조치 길(5.4 '검사')을 실행 주체 '규칙 이름'으로 부르므로 조치 기록과 격리 주석(`glasspod/isolated-by: rule:<이름>`)에 규칙 이름이 남습니다. 규칙 기록(실행했을 것·실행함·건너뜀, 맞은 조건과 그때 값)은 서버 전체 최근 1,000건을 메모리에 남기고, 규칙 상태(조건 시각, 쉬는 시간)도 메모리라 서버를 다시 시작하면 처음부터 셉니다.

```yaml
rules:
  - name: slow-pod-isolate
    mode: notify # off(기본) | notify | auto
    description: 요청 p99가 같은 Deployment의 다른 Pod보다 높은 채 30초가 지나면 트래픽에서 뺍니다.
    target: { namespace: glasspod-demo, deployment: demo-app }
    when:
      - outlier: http.requests.duration_p99_ms
        for: 30s
    action: { isolate: {} }
    cooldown: 10m
    maxPerHour: 2
  - name: queue-scale
    mode: off
    target: { namespace: glasspod-demo, deployment: demo-app }
    when:
      - metric: app.queue.length
        above: 50
        for: 1m
    action: { scale: { by: 1, max: 5 } }
    cooldown: 10m
```

## 6. 대표 시나리오: Pod 하나가 느려질 때

1. Pod A의 큐 길이가 계속 늘어나고, SDK가 이 값을 서버로 보냅니다. 헬스체크는 통과하므로 쿠버네티스는 아무 일도 하지 않습니다.
2. 서버는 Pod A의 값이 다른 Pod보다 높은 것을 보고 화면에 강조합니다(7.6). 같은 Deployment의 다른 Pod 값의 중앙값보다 2배 이상 높은 상태가 15초 이어지면 목록의 '지금 볼 것'에 들어갑니다.
3. 개발자가 Pod A 상세를 열어 마지막 예외가 DB timeout인 것을 확인합니다.
4. "트래픽에서 빼기"를 누르면 서버가 Pod A의 라벨을 바꿉니다. 새 Pod가 트래픽을 받고, Pod A는 그대로 남습니다.
5. 개발자는 Pod A의 상태를 계속 보며 원인을 찾고, 끝나면 "Pod 삭제"를 누릅니다.
6. 같은 일이 반복되면 규칙으로 등록합니다. 처음에는 알림만 받다가 나중에 자동으로 바꿉니다.

첫 마일스톤(M1) 점검(2026-11-26, `docs/guides/T26.md`): 로컬 클러스터에 두 namespace를 처음부터 배포하고 데모 앱(Pod 3개, 부하 초당 20건)으로 1~5단계를 화면에서 따라갔습니다. 한 Pod에 느려짐을 켜자 큐가 초당 약 1.1씩 쌓이는 동안 쿠버네티스는 Ready 그대로였고, 약 20~25초 뒤 요청 p99·5xx·큐·예외가 다른 Pod보다 높아 '지금 볼 것'에 들어갔습니다. 상세에서 `TimeoutError: DB timeout after 1000ms`를 확인하고 트래픽에서 빼자 새 Pod가 1초 안에 정상이 되고 그 Pod는 새 요청 없이 남았으며, 격리된 Pod 화면에서 지웠습니다. 그동안 부하의 연결 실패는 0건입니다. 6단계는 자동 규칙(T28)입니다.

6단계 점검(2026-11-27, `docs/guides/T28.md`): 같은 클러스터에서 `slow-pod-isolate` 규칙을 알림만으로 두고 한 Pod에 느려짐을 켜자 약 50초 뒤(강조 약 20초 + 30초) '실행했을 것'이 남고 조치는 없었습니다. 자동으로 바꿔 apply하자 그 Pod를 규칙이 트래픽에서 뺐고(조치 기록의 실행 주체 `slow-pod-isolate`), 다른 Pod가 느려졌을 때는 이미 격리된 Pod가 있어 건너뛰었습니다.

## 7. SDK–서버 프로토콜 v1 (초안)

### 7.1 흐름

```text
SDK (앱 안)                         서버
  |  connect  ------------------>  |
  |  hello    ------------------>  |  나는 누구인가 (Pod, 인스턴스)
  |  <------------------  welcome  |  서버가 정한 주기와 한도
  |  metrics  ------------------>  |  정해진 주기마다 (heartbeat 겸용)
  |  <----------------  heartbeat  |  정해진 주기마다 (연결 확인)
  |  event    ------------------>  |  일어나자마자
  |  <------------------  request  |  개발자가 상세 화면을 열 때
  |  response ------------------>  |
```

접속(`connect`) 조건(2026-12-13, `docs/guides/T38.md`): SDK는 `Origin` 헤더를 보내지 않거나, 보낸다면 `Glasspod-Sdk` 헤더를 함께 보냅니다(값은 보지 않음). 서버는 `Origin`만 있는 접속을 브라우저로 보고 WebSocket을 열기 전에 HTTP 403으로 거절합니다(9장). Node SDK는 `Glasspod-Sdk: node`를 늘 보내고, Java SDK(JDK 내장 WebSocket)는 `Origin`을 보내지 않습니다. `Origin`을 기본으로 보내는 라이브러리로 다른 언어의 SDK를 만들면 이 헤더를 더해야 합니다.

### 7.2 공통 규칙

- 메시지는 JSON이고, WebSocket 텍스트 메시지 하나에 메시지 하나를 담습니다.
- 메시지 하나는 최대 1MiB이고, WebSocket 조각(프레임) 128개까지 나눠 보낼 수 있습니다. 넘으면 서버가 연결을 닫습니다(1009, 1008). 조각마다 큰 수신 버퍼가 붙들려 서버 메모리가 바닥날 수 있어 둔 한도이고(2026-12-12), 그 문제를 고친 `ws` 8.23.4로 올린 뒤에도 한 겹 더 두는 뜻으로 남겼습니다(2027-01-01, T43). JDK 내장 WebSocket은 16KiB씩 나눠 1MiB가 65조각이고, Node 내장 WebSocket은 나누지 않습니다. 다른 언어의 SDK도 이 한도 안에서 보내야 합니다.
- SDK가 보내는 모든 메시지에는 `type`, `seq`, `ts`를 붙입니다.
  - `seq`: 프로세스가 시작될 때 0부터 셉니다. SDK가 실제로 보낼 때 붙이므로 보낸 순서대로 늘어나고, 재연결해도 이어집니다. SDK는 보낸 메시지를 다시 보내지 않으므로 중복은 없고, 서버는 빈틈으로 누락을 알 수 있습니다(7.4).
  - `ts`: 보낸 시각(epoch ms)입니다. 서버는 받은 시각을 따로 기록합니다. event만은 일어난 시각입니다(7.3, 7.4).
- 서버가 보내는 메시지에는 `type`만 필수입니다.
- 프로토콜 버전은 `hello`에서 한 번만 알립니다.
- 메시지 형식은 JSON Schema(draft-07)로 정의합니다. 기준 파일은 `packages/protocol/schema/`에 있습니다(SDK → 서버, 서버 → SDK, snapshot 응답). 필수 필드와 값의 범위는 이 파일을 따르고, 요약은 `docs/guides/T02.md`의 '필드 규칙'에 있습니다. Node SDK와 서버는 여기서 타입을 만들어 쓰고, 다른 언어의 SDK도 같은 스키마를 따릅니다.
- 받는 쪽은 모르는 필드를 무시합니다. 필드를 추가할 때는 버전을 올리지 않고, 필드를 없애거나 의미를 바꿀 때 `protocol` 번호를 올립니다.
- 서버는 `hello`를 받아들인 뒤 검증에 실패한 메시지를 무시하고 연결을 유지합니다. SDK 버그 하나로 그 Pod의 다른 데이터까지 잃지 않게 하려는 것입니다.

### 7.3 메시지

#### hello (SDK → 서버, 연결 직후 한 번)

```json
{
  "type": "hello", "seq": 0, "ts": 1793873730120,
  "protocol": 1,
  "sdk": { "lang": "node", "version": "0.1.0" },
  "pod": { "namespace": "shop", "name": "orders-7d9f8-x2kq1" },
  "instanceId": "4f1c2a9e",
  "app": { "name": "orders", "version": "1.4.2" },
  "capabilities": ["snapshot"],
  "token": "eyJhbGciOi..."
}
```

- `instanceId`: SDK가 시작할 때 무작위로 만듭니다. Pod 이름은 같은데 `instanceId`가 바뀌었으면 컨테이너가 재시작된 것입니다.
- `capabilities`: 이 SDK가 응답할 수 있는 요청 목록입니다.
- `token`: 앱 Pod에 붙인 ServiceAccount 토큰입니다(1~4096자, 2026-12-07, T30). SDK가 환경변수 `GLASSPOD_TOKEN_FILE`의 파일에서 연결할 때마다 읽어 보냅니다. 서버가 TokenReview로 검증하고(9장) 로그, 연결 기록, API 본문 어디에도 남기지 않습니다. 필드 추가라 `protocol`은 1 그대로이고, 모르는 서버는 무시합니다.
- `app`, `capabilities`, `token`은 선택입니다. 나머지는 필수입니다.

#### welcome / reject (서버 → SDK)

```json
{ "type": "welcome", "metricsIntervalMs": 5000, "maxEventsPerMinute": 120, "heartbeatIntervalMs": 15000 }
```

```json
{ "type": "reject", "reason": "unknown-pod" }
```

- 보내는 주기와 한도를 서버가 정합니다. push 방식이어도 서버가 부하를 조절할 수 있습니다. 두 값은 서버 환경변수 `GLASSPOD_METRICS_INTERVAL_MS`(기본 5000), `GLASSPOD_MAX_EVENTS_PER_MINUTE`(기본 120)로 정합니다.
- `heartbeatIntervalMs`는 서버가 `heartbeat`를 보내는 주기입니다(2026-11-12). 서버 환경변수 `GLASSPOD_HEARTBEAT_INTERVAL_MS`(기본 15000, 1000 이상)로 정합니다. 선택 필드이며, 없으면 heartbeat를 보내지 않는 서버로 보고 SDK는 응답 없는 연결을 판단하지 않습니다(7.4).
- `reject`를 보낸 뒤 서버는 연결을 닫습니다(종료 코드 1008).
- `reason`의 종류
  - `invalid-hello`: 첫 메시지가 올바른 `hello`가 아님
  - `unsupported-protocol`: `protocol`이 서버가 아는 버전이 아님
  - `hello-timeout`: 연결한 뒤 10초 동안 `hello`가 없음
  - `unknown-pod`: 쿠버네티스에 없는 Pod (9장 신원 확인, 2026-12-03)
  - `pod-ip-mismatch`: 접속 IP가 그 Pod의 IP가 아님(Pod에 IP가 없거나 이미 끝난 Pod 포함)
  - `cannot-verify`: 서버가 확인할 방법이 없음(감시하지 않는 namespace, 그 namespace의 Pod 목록을 받지 못함, 토큰 방식에서는 TokenReview를 부를 수 없음·권한 없음·시간 초과)
  - `token-missing`: 토큰으로 확인하는 서버인데 `hello`에 토큰이 없음 (9장 신원 확인, 2026-12-07)
  - `token-invalid`: 토큰을 쿠버네티스가 받지 않음(만료, 서명, audience가 다름, 지워진 Pod의 토큰) 또는 Pod에 묶이지 않은 토큰, JWT 모양이 아님
  - `token-pod-mismatch`: 토큰은 맞지만 `hello`의 Pod가 아닌 다른 Pod의 것(namespace·이름·uid가 다름), 또는 이미 끝난 Pod
- 신원 확인이 켜진 서버는 맞는 것을 확인할 때까지 `welcome`이나 `reject`를 최대 5초 늦춥니다. SDK가 `welcome`을 기다리는 시간(10초, 7.4)보다 짧습니다. 그동안 온 다른 메시지는 버립니다.

#### heartbeat (서버 → SDK, 정해진 주기마다)

```json
{ "type": "heartbeat" }
```

- 서버는 `welcome`을 보낸 뒤 `heartbeatIntervalMs`마다 보냅니다. SDK가 응답 없는 연결(반쯤 열린 연결)을 알아채게 하려는 것입니다(7.4, 2026-11-12).
- SDK는 답하지 않습니다. 서버도 SDK의 응답을 기다리지 않고, 응답이 없다고 연결을 닫지 않습니다. 앱의 이벤트 루프가 막히면 SDK가 답할 수 없어, 서버가 닫아 버리면 '앱 멈춤 의심'(7.5)을 구분할 수 없기 때문입니다.
- 대신 서버는 응답 없는 연결을 판단으로 다룹니다(2026-11-14). 연결이 열려 있어도 metrics가 3주기 동안 없으면 '앱 멈춤 의심'이고, 쿠버네티스에서 그 Pod가 지워졌는데 연결이 남아 있으면 서버가 닫습니다(종료 코드 1000, `pod deleted`). SDK가 답하지 않으면 30초 뒤 소켓을 끊습니다. TCP keepalive는 heartbeat가 흐르는 동안 동작하지 않아 쓰지 않습니다(`docs/guides/T13.md` 결정 4).

#### metrics (SDK → 서버, 정해진 주기마다)

```json
{
  "type": "metrics", "seq": 42, "ts": 1793873735120,
  "values": [
    { "name": "runtime.event_loop.lag_p99_ms", "kind": "gauge", "value": 12.4 },
    { "name": "runtime.heap.used_bytes", "kind": "gauge", "value": 48234496 },
    { "name": "http.requests.total", "kind": "counter", "value": 1532 },
    { "name": "app.queue.length", "kind": "gauge", "value": 1200 }
  ]
}
```

- 이름 접두어로 출처를 구분합니다. `runtime.*`과 `http.*`은 SDK 자동 수집, `app.*`은 개발자 등록입니다. 이름은 소문자, 숫자, `_`로 쓰고(각 단계의 첫 글자는 소문자), 단계는 `.`으로 두 단계 이상 나누고, 단위가 있으면 끝에 붙입니다(`_ms`, `_bytes`).
- `kind`는 `gauge`(지금 값)와 `counter`(누적값) 두 가지입니다.
- counter는 누적값으로 보냅니다. 메시지 하나를 잃어도 다음 값으로 메워집니다. 값이 줄었거나 `instanceId`가 바뀌었으면 서버는 리셋(프로세스 재시작)으로 보고, 그 구간의 증가량을 지금 값(0부터 셈)으로 기록합니다(2026-11-14, `docs/guides/T11.md`).
- 보낼 값이 없어도 주기마다 빈 묶음을 보냅니다. 이것이 heartbeat입니다. Node SDK는 `runtime.*` 값이 늘 있으므로 빈 묶음이 나오지 않습니다.
- SDK는 `welcome`을 받으면 바로 한 번 보내고 그 뒤 한 주기마다 보내며, 연결이 끝나면 멈춥니다(2026-11-12). 측정은 연결과 상관없이 이어 가므로, 다시 연결된 직후의 한 건이 끊긴 동안을 덮습니다(7.4). 주기가 1000ms보다 짧으면 1000ms로 보냅니다(2026-11-09). 서버가 이보다 짧은 주기를 정하면 '3주기째 없음'(7.5)을 셀 때 이 하한을 함께 봅니다.
- Node SDK가 모으는 `runtime.*` 목록과 이벤트 루프 지연을 재는 방법은 `docs/guides/T05.md` 'runtime 지표'에 있습니다. 개발자가 등록하는 이름은 `app.`으로 시작해야 합니다.
- Java SDK는 뜻이 같은 `runtime.heap.*`, `runtime.memory.*`를 같은 이름으로 보내고, `runtime.cpu.total_ms`, `runtime.gc.count`·`time_ms`(counter), `runtime.threads.live`를 더합니다. `runtime.event_loop.*`, `runtime.cpu.user_ms`·`system_ms`, `http.requests.aborted_total`은 보내지 않습니다(2026-12-08, `docs/guides/T31.md` 'runtime 지표'). 같은 이름에 다른 뜻을 담으면 지표 비교(7.6)와 규칙이 틀리기 때문입니다.
- 응답 시간은 v1에서 SDK가 보낼 때마다 지난 전송 뒤에 끝난 요청의 p50, p99, max를 계산해 gauge로 보냅니다. 그동안 끝난 요청이 없으면 보내지 않습니다. 프로토콜 v1에 라벨이 없어 경로별 값은 보내지 않습니다.
- Node SDK의 `http.*` 목록과 세는 기준(오류는 5xx, 응답 전에 끊긴 요청은 따로 셈)은 `docs/guides/T07.md` 'http 지표'에 있습니다(2026-11-12). `express()`를 부르지 않은 앱은 `http.*`를 보내지 않습니다.

#### event (SDK → 서버, 일어나자마자)

```json
{
  "type": "event", "seq": 43, "ts": 1793873733870,
  "level": "error", "name": "exception",
  "message": "DB timeout after 5000ms",
  "count": 1,
  "data": { "errorType": "TimeoutError", "route": "GET /orders", "stack": "..." }
}
```

- `level`은 `info`, `warn`, `error` 가운데 하나입니다. `message`와 `data`는 선택입니다.
- `name`의 종류
  - `exception`: 처리되지 않은 예외, 또는 SDK로 보고한 예외
  - `state`: 개발자가 등록한 상태의 전환 (예: `ready` → `draining`)
  - 그 밖에 개발자가 정의한 이벤트
- 개발자가 정의하는 이벤트 이름은 metrics와 같이 `app.`으로 시작합니다(2026-11-10). `exception`, `state`와 앞으로 SDK가 쓸 이름과 겹치지 않게 하려는 것입니다.
- event의 `ts`는 보낸 시각이 아니라 일어난 시각입니다. 묶어 보낸 event는 그 묶음에서 처음 일어난 것의 시각이고, 연결이 없는 동안 들고 있다가 보낸 event도 원래 시각입니다(7.4). 그래서 다시 연결한 뒤의 event는 `ts`가 그 연결의 `hello`보다 이를 수 있습니다.
- 같은 이벤트가 쏟아지면 SDK가 묶어서 `count`로 보냅니다. 첫 건은 바로 보내고, 그 뒤 10초 동안 같은 것은 세기만 했다가 10초가 끝날 때 센 횟수를 `count`로 한 건 보냅니다. 계속 쏟아지면 10초마다 한 건입니다. 같은 이벤트는 `name`, `level`, `message`, `data.errorType`이 모두 같은 것입니다(2026-11-10).
- 한도는 `welcome`의 `maxEventsPerMinute`를 따릅니다. 최근 60초 동안 보낸 수가 한도에 닿으면 세어 두었다가 한도가 풀린 뒤 묶어 보냅니다. `0`이면 보내지 않습니다.
- 예외 event의 `data`에는 `errorType`과 `stack`이 들어갑니다. 처리되지 않은 예외는 `origin`(`uncaughtException` 또는 `unhandledRejection`)을 더하고, 그 예외로 프로세스가 끝나면 `fatal: true`를 더합니다(2026-11-10).
- 상태 전환 event는 `message`가 `app.mode: ready -> draining`, `data`가 `{ "name": "app.mode", "from": "ready", "to": "draining" }`입니다. 처음 정할 때도 보내며 그때는 `from`이 없습니다.
- 라우트에서 난 예외를 Express가 잡아 응답할 때는 Node SDK의 오류 미들웨어가 exception event로 보내며, `data.route`에 라우트 모양(예: `GET /orders/:id`, 실제 id가 아님)을 더합니다. `status`가 400~499인 오류(404, 잘못된 요청 본문 등)는 보내지 않습니다(2026-11-12).
- 처리되지 않은 예외는 서버로 먼저 보내고 프로세스가 종료되므로, 컨테이너가 교체돼도 직전 예외가 서버에 남습니다. 이 event는 묶기와 한도를 거치지 않고 바로 보내며, 세고 있던 같은 예외의 횟수를 `count`에 더합니다. 이어서 들고 있던 event(7.4)와 세고 있던 다른 event도 함께 보냅니다. 연결이 없으면 보내지 못합니다. OOMKilled는 보낼 틈이 없지만 그 직전 metrics에 메모리(RSS, 힙)가 늘어나는 모습이 남습니다.
- Node SDK의 공개 API, 길이 상한, 사용 실수 처리는 `docs/guides/T06.md`에 있습니다.
- Java SDK의 예외 event도 `errorType`(클래스의 짧은 이름)과 `stack`(원인 `Caused by`까지, 50줄·8,000자 안)을 넣습니다. `route`는 Spring의 매핑 패턴(`GET /orders/{id}`)이고, 처리되지 않은 예외는 `origin: "uncaughtException"`과 `thread`를 더합니다(2026-12-08, `docs/guides/T31.md`).

#### request / response (서버 → SDK → 서버)

```json
{ "type": "request", "id": "r-7", "action": "snapshot" }
```

```json
{
  "type": "response", "seq": 51, "ts": 1793873740020, "replyTo": "r-7", "ok": true,
  "data": {
    "state": { "app.mode": "draining" },
    "inFlight": [{ "route": "GET /orders", "elapsedMs": 8200 }],
    "process": { "uptimeSec": 3600, "heapUsedBytes": 48234496 }
  }
}
```

- v1의 요청은 `snapshot` 하나입니다. 등록된 상태 값, 진행 중인 요청과 경과 시간, 프로세스 정보를 돌려줍니다.
- SDK는 답할 수 있는 요청을 `hello`의 `capabilities`로 알립니다(Node SDK와 Java SDK는 `["snapshot"]`). 서버는 알리지 않은 요청을 보내지 않습니다. 예전 SDK는 `request`를 무시하므로, 보내면 응답 없음으로 앱 멈춤처럼 보이기 때문입니다.
- `inFlight`는 시작한 순서(경과 시간이 긴 것부터)로 적습니다. `route`는 라우트 모양(`GET /orders/:id`)이고, 라우트가 정해지기 전(라우트 앞 미들웨어)이면 메서드만(`GET`) 씁니다. 실제 경로는 id와 개인 정보가 들어갈 수 있어 쓰지 않습니다. Node SDK는 `express()` 미들웨어가 센 요청 가운데 끝나지 않은 것을 100개까지 넣습니다(2026-11-13).
- `action`은 정해진 값 목록이 없는 문자열입니다. SDK는 모르는 `action`을 받으면 `"ok": false`로 답합니다.
- 실패하면 `"ok": false`와 `error` 필드로 이유를 돌려줍니다.
- 서버는 5초 안에 답이 없으면 "응답 없음"으로 표시합니다. 이것도 앱이 멈췄다는 단서입니다(Node는 이벤트 루프 막힘, Java는 JVM 전체의 정지). 그 뒤에 온 답은 버리고, 연결은 닫지 않습니다.
- 개발자는 서버의 HTTP `GET /api/pods/:namespace/:name/snapshot`으로 물어봅니다(2026-11-13). 서버는 가장 최근에 `hello`를 받아들인 그 Pod의 연결로 `request`를 보내고, 결과를 상태 코드로 나눠 돌려줍니다: 200 답함, 404 연결 없음(서버가 판단하는 Pod가 아니면 `pod-not-found`, 2026-11-16), 501 `capabilities`에 없음, 429 기다리는 요청이 이미 5개, 504 응답 없음, 502 기다리는 동안 끊김·SDK가 `ok: false`·`data`가 스키마와 맞지 않음. 서버는 받은 `data`를 `snapshot.schema.json`으로 검증하고 보관하지 않습니다. 자세한 형식은 `docs/guides/T09.md`에 있습니다.
- 서버가 SDK에 보내는 요청은 정보 조회만 허용합니다. 앱 상태를 바꾸는 요청은 만들지 않습니다.

### 7.4 연결이 끊겼을 때 (SDK)

- **재연결 간격**: 1초, 2초, 4초…로 늘려 최대 30초까지 기다리고, 0~1초 무작위 지연을 더합니다. 서버가 재시작될 때 모든 Pod가 한꺼번에 몰려오지 않게 하려는 것입니다. `welcome`을 받으면 다시 1초부터 셉니다.
- **제한 시간**: 연결 시도 뒤 10초 안에 열리지 않거나, `hello`를 보낸 뒤 10초 안에 `welcome`이 없으면 끊고 다시 시도합니다.
- **reject**: 이유와 상관없이 같은 간격으로 다시 시도합니다. 서버를 고치거나 새 버전으로 올리면 SDK가 스스로 다시 붙습니다.
- **응답 없는 연결**(2026-11-12): `welcome`에 `heartbeatIntervalMs`가 있으면, SDK는 서버 메시지(종류 상관없음)가 그 3배 동안 없을 때 연결이 죽은 것으로 보고 끊은 뒤 재연결 간격대로 다시 붙습니다. 주기가 1000ms보다 짧으면 1000ms로 셉니다. 앱의 이벤트 루프가 막혔다 풀린 직후(확인 타이머가 1초 넘게 늦음)에는 판단하지 않습니다. 이것이 없으면 서버 노드가 갑자기 사라졌을 때 운영체제가 끊을 때까지(리눅스 기본 약 15분) 모르고 그동안 보낸 것을 잃습니다. 서버 쪽에서 응답 없는 SDK 연결을 알아채는 일은 하지 않습니다(heartbeat 절).
- **끊긴 동안의 데이터**(2026-11-12)
  - event: `start()` 뒤 연결(`welcome`)이 없는 동안 보낼 차례가 된 event(첫 건과 10초 묶음, 7.3)를 최대 500개까지 들고 있다가, 넘치면 오래된 것부터 버립니다(처음 한 번 경고). 첫 연결 전에 일어난 event도 같습니다. 같은 이벤트 묶기는 끊긴 동안에도 그대로 합니다. `start()` 전과 `stop()` 뒤에는 들고 있지 않습니다.
  - metrics: 쌓지 않습니다. 측정(이벤트 루프 지연·사용률, HTTP 응답 시간)은 `start()`부터 `stop()`까지 연결과 상관없이 이어 가고 값은 보낼 때 읽으므로, 다시 연결된 직후 바로 보내는 한 건이 끊긴 동안을 덮습니다. counter는 누적값이라 잃는 것이 없습니다.
- **재연결 후**: `hello`를 다시 보내고(`instanceId`는 그대로), 들고 있던 event를 오래된 것부터 원래 `ts` 그대로 보냅니다. 1분 한도(`maxEventsPerMinute`) 안에서만 보내고 남은 것은 한도가 풀리면 보내며, 그동안 새 event는 묶음에서 셉니다. 새 서버의 한도가 `0`이면 버립니다. 이어서 metrics를 바로 한 건 보냅니다.
- **전달 보장**: ack는 없습니다. SDK는 소켓에 넘긴 메시지를 보낸 것으로 보고 다시 보내지 않으므로, 끊기기 직전에 넘긴 것은 잃을 수 있지만 중복은 생기지 않습니다. `seq`는 보낸 순서대로 이어지므로 서버는 빈틈으로 누락을 알 수 있습니다(2026-11-12, 처음 초안의 '서버가 중복을 걸러냄'을 고침).

### 7.5 서버의 상태 판단

| SDK 신호 | 쿠버네티스 Pod 상태 | 서버의 판단 |
| --- | --- | --- |
| 정상 | Running | 정상 |
| 연결은 열려 있는데 metrics가 3주기째 없음 | Running | 앱 멈춤 의심 (이벤트 루프 막힘, JVM 정지 등) |
| 연결 끊김 | Running | SDK 연결 문제 또는 앱 멈춤 |
| 연결 끊김 | 종료 중이거나 없음 | 정상 종료 |
| 새 `instanceId`로 `hello` | Running, 재시작 횟수 증가 | 컨테이너 재시작. 직전의 error·warn 이벤트를 원인 후보로 표시 |

서버는 위 표를 넓혀 Pod마다 아래 9가지 가운데 하나로 판단합니다(2026-11-14, `docs/guides/T13.md`). 한 Pod에 여럿이 맞으면 위쪽이 먼저입니다. 판단 코드와 강조 수준은 `@glasspod/protocol`의 `http.ts`에 있습니다.

| 판단 | 조건 | 강조 |
| --- | --- | --- |
| `terminated` 종료됨 | Pod가 종료 중이거나 지워짐, phase `Succeeded` | 없음 |
| `pod-failing` Pod 이상 | phase `Failed`, 시작 중이 아닌 waiting 이유(`CrashLoopBackOff`, `ImagePullBackOff` 등) | 위험 |
| `stalled` 앱 멈춤 의심 | 연결이 열렸는데 metrics가 `3 × max(주기, 1000ms)` 동안 없음(기준은 마지막 metrics, 없으면 연결 시각) | 위험 |
| `disconnected` 연결 끊김 | SDK 연결이 끊겼고 Pod가 시작 중이 아님 | 위험 |
| `restarted` 재시작 | 30분 안에 재시작. 쿠버네티스(재시작 횟수와 마지막 종료 시각)와 SDK(새 `instanceId`) 어느 쪽이 먼저 알려도 됨 | 주의 |
| `not-ready` 준비 안 됨 | SDK 연결이 정상인데 Pod가 Ready가 아님 | 주의 |
| `starting` 시작 중 | SDK 상태가 없거나 끊겼고 Pod가 Pending이거나 컨테이너를 만드는 중 | 없음 |
| `no-sdk` SDK 없음 | Pod는 있는데 SDK가 붙은 적이 없음 | 없음 |
| `ok` 정상 | SDK 연결이 정상이고 Pod가 Running·Ready(또는 쿠버네티스에 없는 Pod) | 없음 |

- 재시작 정보(시각, 쿠버네티스 종료 이유와 종료 코드, 직전 instance)는 판단이 `restarted`가 아니어도 30분 동안 붙습니다. 원인 후보는 직전 instance의 error·warn event를 error 먼저, 같은 수준은 늦게 일어난 것부터 5개 고릅니다. info는 시작 때의 상태처럼 원인이 아닌 것이 대부분이라 후보로 고르지 않습니다(2026-12-14, `docs/guides/T41.md`). 새 instance가 붙기 전에는 SDK가 알려 주는 직전 instance가 아직 없으므로, 쿠버네티스가 알린 종료가 SDK가 마지막으로 본 instance가 붙은 뒤이고 그 연결이 끊겨 있으면 그 instance를 직전으로 봅니다(`awaitingInstance`). 쿠버네티스는 종료 시각을 초 단위로 내려 알리므로 1초 여유를 두고 견주며, 연결된 instance와 지우는 중인 Pod의 종료는 이 규칙에서 뺍니다(2026-12-18, `docs/guides/T44.md`).
- 쿠버네티스에 없는 Pod(watch를 끈 노트북 개발 등)는 SDK 신호만으로 판단합니다. 신원 확인이 켜진 서버(클러스터 안의 기본값)는 그런 SDK를 받지 않습니다(9장).
- 지표로 하는 판단(6장 2단계의 '다른 Pod보다 값이 높음', 예외 폭주, 메모리 증가)은 이 표에 들어 있지 않습니다(2026-11-14 사용자 결정). 같은 Deployment의 다른 Pod와 지표를 비교하는 것은 판단과 따로 7.6에서 합니다(2026-11-25).

snapshot 요청이 응답 없음(504)으로 끝난 것은 판단에 쓰지 않고 상세 화면에만 보여 줍니다. snapshot은 개발자가 상세 화면을 열 때만 요청하므로 주기적인 신호가 아닙니다(2026-11-14).

시나리오 점검(2026-11-28, `docs/guides/T27.md`): 로컬 클러스터의 클러스터 안 서버와 데모 앱(Pod 3개, 부하 초당 20건)으로 판단을 화면까지 확인했습니다.

- 이벤트 루프 막힘(20초): 10초에 readiness 실패로 `not-ready`, 마지막 metrics부터 15초에 `stalled`, 풀리면 `ok`. SDK 연결은 끊기지 않고, 막힌 동안 snapshot은 504, `lag_max_ms`가 약 20,000 ms(p99는 그대로).
- 예외 폭주(초당 50): 판단은 `ok` 그대로, 약 25초 뒤 예외/분 강조. 서로 다른 예외 100가지면 SDK가 1분 한도(120)를 지켜 서버가 받는 메시지는 분당 120건이고, 묶어 둔 것을 늦게 보내 끈 뒤 강조가 약 100초 남습니다.
- 크래시: 처리되지 않은 예외와 Promise 거부 모두 `fatal` event(`origin` `uncaughtException`·`unhandledRejection`)가 연결이 닫히기 전에 서버에 도착해 원인 후보 1번이 됩니다. `disconnected`(1~2초) → `restarted`(Error, exit 1). 연달아 죽으면 kubelet 대기 동안 `pod-failing`(`CrashLoopBackOff`, 두 번째 약 15초, 세 번째 약 25초). 기다리는 동안에도 방금 죽은 instance의 처리되지 않은 예외가 원인 후보 1번이고, 새 instance가 붙으면 그대로 두고 '새 instance …로 다시 붙음'만 더해집니다(2026-12-18, `docs/guides/T44.md`).
- OOM(초당 2MB): 약 45초 뒤 힙 강조, 약 110초 뒤 `OOMKilled`(137)로 `restarted`. SIGKILL이라 SDK는 마지막 event를 보내지 못해 원인 후보는 그 전의 error·warn event뿐이고, 단서는 메모리 그래프입니다. 컨테이너 메모리 한도에 닿는 것은 힙 한도가 아니라 RSS라, 화면은 RSS 그래프를 가리킵니다(5.3, 2026-12-04 `docs/guides/T36.md`).
- 서버 재시작: SDK가 7~8초 안에 다시 붙고, 끊긴 동안 보낼 차례가 된 event는 원래 `ts`로 도착합니다. 앞의 기록은 사라지고(D1), 쿠버네티스 재시작 정보는 다시 `restarted`로 보입니다.

Java 시나리오 점검(2026-12-09, `docs/guides/T39.md`): 같은 서버에 Java 데모 앱(Pod 3개, 부하 초당 20건)을 붙여 확인했습니다. 서버·화면·SDK는 바꾸지 않았습니다.

- 느려짐과 예외 폭주는 Node 데모와 같이 판단 `ok` 그대로이고 약 20~30초 뒤 지표 비교에 드러납니다.
- 요청 스레드 고갈: SDK는 자기 스레드로 `metrics`를 보내 `stalled`가 나오지 않습니다. 약 16초에 readiness 실패로 `not-ready`, 앱이 등록한 `app.threads.busy`·큐 길이가 강조되고, snapshot의 `inFlight`에 오래된 요청이 보입니다.
- 크래시: 처리되지 않은 예외 뒤 `System.exit`이면 그 예외가 원인 후보 1번입니다. `Runtime.halt`는 error 후보가 없습니다. SIGTERM으로 끝난 JVM은 종료 코드 143이라 'Error'로 재시작한 것으로 보입니다. 두 경우에 시작 때의 info가 '후보 1'로 보이던 것은 T41(2026-12-14)에서 고쳤습니다.
- OOM: 힙 한도가 컨테이너 한도보다 크면 Node와 같이 `OOMKilled`(137)입니다. JVM 기본 힙 한도에서는 `OutOfMemoryError`가 event로 오고, 앱이 살아 있으면 판단은 `ok`이며 힙 강조로 보입니다.
- 부하만 있는 15분 동안 지표 비교 오탐은 없었습니다(Pod마다 힙 20~32MB).

지표와 readiness가 알려 주지 않는 스레드 고갈(2026-12-15, `docs/guides/T42.md`): 위의 `not-ready`와 강조는 readiness가 요청 스레드를 지나고 앱이 gauge를 등록했을 때의 것입니다. 관리 포트를 분리하고(`management.server.port`) `app.*` gauge가 없는 같은 데모 앱은 요청 스레드가 모두 막혀도 판단 `ok`, 강조 없음이었고, Service가 계속 그 Pod로 보내 부하의 약 3분의 1이 실패했습니다. 목록에서는 요청 p99가 '—'가 될 뿐이고, 상세의 snapshot(`inFlight`)과 `http.requests.in_flight` 그래프를 열어야 알 수 있습니다. 상세 그래프의 머리글은 막히기 직전의 값을 계속 보이고, 값이 없는 구간에는 끊어진 사선이 그려집니다. 그때는 서버와 화면을 바꾸지 않았고, 처리 중 요청을 지표 비교(7.6)에 더한 뒤에는 같은 구성에서 `hang`을 켠 지 23초에 '처리 중 요청 20건(다른 Pod 0건)' 강조가 켜지고 '지금 볼 것'에 올랐으며, 끈 지 17초에 꺼졌습니다(2026-12-16, `docs/guides/T45.md`). 판단은 `ok` 그대로입니다. 그래프의 두 문제(머리글의 오래된 값, 끊어진 사선)는 2026-12-17에 고쳤습니다(`docs/guides/T46.md`).

침묵 시간은 판단용 시계(5.2)로 잽니다(2026-12-01, `docs/guides/T35.md`). 그 전에는 벽시계로 재서, 노드 시계가 앞으로 뛰면 멀쩡한 Pod가 모두 다음 metrics까지 `stalled`가 되고 자동 규칙이 `for`를 기다리지 않고 발동했으며, 뒤로 뛰면 진짜 멈춤을 뛴 만큼 늦게 알아챘습니다. T27에서 본 점프의 원인은 Docker Desktop을 켠 것이 아니라 맥 잠자기였습니다(VM이 멈췄다 깨어나며 벽시계만 맞춰짐). 시계가 뛰면 화면의 'N초째'와 그래프의 X축은 벽시계라 그만큼 어긋나거나 끊깁니다.

### 7.6 서버의 지표 비교

서버는 판단(7.5)과 따로 같은 Deployment의 다른 Pod보다 지표가 눈에 띄게 높은 Pod를 찾습니다(2026-11-25, `docs/guides/T34.md`). 판단은 한 Pod에 하나라 재시작 같은 판단과 겹치면 가려지므로, 목록 항목의 `outliers`(높은 값마다 이 Pod 값, 다른 Pod 중앙값, 비교한 Pod 수, 시작 시각)로 따로 보냅니다.

| 값 | 읽는 곳 | 최소 차이 |
| --- | --- | --- |
| 이벤트 루프 p99 | `runtime.event_loop.lag_p99_ms` 마지막 값 | 50 ms |
| 힙 사용 | `runtime.heap.used_bytes` 마지막 값 | 50 MiB |
| 요청 p99 | `http.requests.duration_p99_ms` 마지막 값 | 100 ms |
| 5xx/분 | `http.requests.errors_total`의 최근 60초 증가량 합 | 5 |
| 예외/분 | error 수준 SDK event의 최근 60초 `count` 합(`event:error`) | 5 |
| 처리 중 요청 | `http.requests.in_flight` 마지막 값 | 10 |
| 앱 gauge | 앱이 등록한 `app.*` gauge 마지막 값 | 10 |

- 비교 묶음은 같은 namespace·Deployment이고, 트래픽에서 뺀 Pod, 지워지는 중인 Pod, SDK가 끊긴 Pod는 넣지 않습니다. 롤아웃 중이면 옛·새 ReplicaSet의 Pod를 함께 비교합니다.
- 서버가 받은 지 `3 × max(주기, 1000ms)`보다 지난 값은 쓰지 않습니다. 그 값을 가진 다른 Pod가 하나 이상 있어야 비교합니다.
- 이 Pod 값이 다른 Pod 값의 중앙값의 2배 이상이고 최소 차이 이상이면 '높음'입니다. 높은 쪽만 봅니다. 같은 시각의 다른 Pod와 비교하므로 모든 Pod가 함께 튀는 것은 걸리지 않습니다.
- 오래된 값과 이어진 시간은 판단용 시계(5.2)로 잽니다.
- '높음'이 15초(지표 3주기) 이어지면 켜고, 켜진 뒤 아님이 15초 이어지면 끕니다. 비교에서 빠진 Pod는 바로 끕니다. 켜고 끌 때 서버 로그에 한 줄(`pod outlier`, `pod outlier cleared`)을 남기고, 판단 변화 기록에는 남기지 않습니다.
- 기준(2배, 최소 차이, 15초)은 고정입니다. 앱마다 바꾸는 것은 자동 규칙(5.5)에서 다룹니다.
- 처리 중 요청은 끝나는 요청이 하나도 없어 요청 p99가 오지 않는 때를 드러냅니다(2026-12-16, `docs/guides/T45.md`). 두 SDK 모두 응답이 끝날 때까지 세므로, SSE나 롱 폴링의 연결이 Pod마다 고르지 않으면 정상인 Pod가 강조될 수 있습니다. 그런 라우트는 Node는 `glasspod.express()` 앞에 두고, Java는 `glasspod.http.exclude-paths`에 더해(기본값 `/actuator/**`를 대신하므로 함께 적음) 세지 않습니다.

## 8. 앱 배포 설정

감시 대상 앱의 Deployment에 환경변수 세 개를 넣습니다. Pod 정보는 Downward API로 받습니다.

```yaml
env:
  - name: GLASSPOD_SERVER
    value: ws://glasspod-server.glasspod.svc.cluster.local:8080/agent
  - name: POD_NAME
    valueFrom: { fieldRef: { fieldPath: metadata.name } }
  - name: POD_NAMESPACE
    valueFrom: { fieldRef: { fieldPath: metadata.namespace } }
```

세 값 가운데 하나라도 없거나 `GLASSPOD_SERVER`가 `ws://`·`wss://` 주소가 아니면 SDK는 경고 한 줄을 남기고 꺼지며, 앱은 그대로 동작합니다.

서버가 SDK의 신원을 ServiceAccount 토큰으로 확인하면(9장) 선택 환경변수 `GLASSPOD_TOKEN_FILE`(절대 경로)에 토큰 파일을 알려 줍니다. 토큰은 audience를 전용 값으로 정한 projected 토큰이어야 하고, SDK가 도는 컨테이너에만 마운트합니다(2026-12-07, `docs/guides/T30.md`).

```yaml
env:
  - name: GLASSPOD_TOKEN_FILE
    value: /var/run/secrets/glasspod/token
volumeMounts:
  - { name: glasspod-token, mountPath: /var/run/secrets/glasspod, readOnly: true }
volumes:
  - name: glasspod-token
    projected:
      sources:
        - serviceAccountToken: { audience: glasspod, expirationSeconds: 600, path: token }
```

경로가 상대 경로면 SDK가 꺼집니다. 파일을 읽을 수 없으면 경고를 한 번 남기고 토큰 없이 `hello`를 보내며, 토큰으로 확인하는 서버는 `token-missing`으로 거절합니다. 기본 ServiceAccount 토큰 경로로 대신하지 않습니다(그 토큰은 audience가 API 서버라 받은 쪽이 앱 Pod의 쿠버네티스 권한을 쓸 수 있음).

데모 앱의 매니페스트(`deploy/demo/demo-app.yaml`)가 이 설정을 쓰는 예입니다(2026-11-14, `docs/guides/T15.md`).

재시작(5.4)이나 롤아웃 때 요청을 잃지 않으려면 컨테이너에 preStop 지연을 둡니다. Pod가 Service에서 빠진 것이 퍼지는 동안 앱이 계속 답하고, 그 뒤 SIGTERM을 받아 하던 일을 마치고 끝납니다. 지연과 앱의 종료 시간을 합쳐 유예 시간(`terminationGracePeriodSeconds`, 기본 30초) 안에 들게 합니다. 데모 앱은 5초입니다(2026-11-22, `docs/guides/T22.md`). 로컬 클러스터에서 지연이 없을 때 롤아웃 한 번에 초당 50건 가운데 60건이 실패했고, 5초를 두면 0건이었습니다.

```yaml
lifecycle:
  preStop:
    sleep: { seconds: 5 } # 쿠버네티스 1.30부터 기본으로 켜짐. 이미지에 셸이 없어도 됨
```

앱 코드에서 SDK를 쓰는 모습입니다. `start()`와 `stop()`은 T04, `gauge()`와 `counter()`는 T05, `exception()`, `state()`, `event()`는 T06, `express()`와 `expressErrors()`는 T07에서 만들었습니다.

```js
import { glasspod } from '@glasspod/sdk';

glasspod.start({ app: { name: 'orders', version: '1.4.2' } }); // 환경변수에서 서버 주소와 Pod 정보를 읽음. app은 선택
app.use(glasspod.express());                            // HTTP 요청 자동 수집. 세지 않을 라우트(probe) 뒤, 다른 라우트 앞
app.use(glasspod.expressErrors());                      // 라우트 뒤: Express가 잡은 예외를 route와 함께 보냄
glasspod.gauge('app.queue.length', () => queue.length); // 앱 고유 값 등록. 보낼 때마다 콜백을 부름
glasspod.counter('app.orders.created').inc();           // 누적값 등록. 같은 이름이면 같은 counter
glasspod.state('app.mode', 'ready');                    // 상태 등록, 바뀌면 state 이벤트 전송
glasspod.exception(err, { route: 'GET /orders' });      // 앱이 잡은 예외 보고. errorType과 stack은 SDK가 채움
glasspod.event('app.cache.cleared', { level: 'warn' }); // 개발자가 정의한 이벤트. 이름은 app.*
glasspod.stop();                                        // 연결을 닫음. 이벤트 루프가 비기를 기다려 끝나는 앱은 종료 처리에서 부름(5.1)
```

Java(Spring Boot) 앱은 환경변수가 같고, 의존성을 넣으면 켜집니다(2026-12-08, `docs/guides/T31.md`). 아직 Maven 저장소에 올리지 않아 저장소에서 `npm run java:test`로 로컬에 설치해 씁니다.

```xml
<dependency>
  <groupId>io.github.gwangholee507</groupId>
  <artifactId>glasspod-spring-boot-starter</artifactId>
  <version>0.0.0</version>
</dependency>
```

```java
Glasspod.gauge("app.queue.length", queue::size);       // 앱 고유 값 등록
Glasspod.counter("app.orders.created").inc();          // 누적값 등록
Glasspod.state("app.mode", "ready");                   // 상태 등록
Glasspod.exception(error, Map.of("job", "sync"));      // 앱이 잡은 예외 보고
Glasspod.event("app.cache.cleared", EventLevel.WARN, null, null);
```

Spring 속성은 `glasspod.app.name`(없으면 `spring.application.name`), `glasspod.app.version`, `glasspod.http.exclude-paths`(기본 `/actuator/**`)입니다. Spring Boot가 아닌 Java 앱은 `glasspod-sdk`만 넣고 `Glasspod.start()`와 `stop()`을 부릅니다.

## 9. 보안

- **가짜 데이터 막기**: 자동 규칙은 SDK가 보낸 값을 근거로 쿠버네티스를 움직이므로, Pod인 척 접속해 가짜 값을 넣을 수 있으면 안 됩니다.
  - v1(2026-12-03, `docs/guides/T25.md`): `hello`의 Pod를 서버가 watch로 받아 둔 Pod의 IP(`status.podIP`와 `podIPs`)와 실제 접속 IP를 대조해, 같을 때만 `welcome`을 보냅니다. 거절한 연결은 연결 목록과 지금 상태에 닿지 않아 진짜 Pod의 연결을 밀어내거나 '재시작'으로 보이게 하지 못합니다.
    - 로컬 클러스터에서 클러스터 안 서버가 보는 접속 주소는 `::ffff:10.1.0.25`처럼 `::ffff:` 접두어가 붙은 그 Pod의 IP입니다(2026-11-14, T16). 주소는 글자가 아니라 값으로 비교합니다.
    - 새 Pod의 SDK는 쿠버네티스에 Pod IP가 올라오기 전에 먼저 붙습니다(로컬 클러스터의 새 Pod 9개 중 8개, 0.2~0.7초 앞섬). 그래서 맞지 않으면 최대 5초까지 다시 본 뒤 거절합니다. SDK는 거절되어도 계속 다시 시도합니다(7.4).
    - 확인할 방법이 없으면 거절합니다: 감시하지 않는 namespace, 서버가 그 namespace의 Pod 목록을 받지 못함. watch가 도중에 실패하면 받아 둔 Pod는 그대로 대조합니다.
    - 클러스터 안 서버는 기본으로 켜고, 밖에서 띄운 서버는 끕니다. 노트북 서버에는 클러스터 Pod의 접속 주소가 `127.0.0.1`로 보이기 때문입니다(T15). 환경변수 `GLASSPOD_AGENT_VERIFY`(`pod-ip`·`token`·`off`)로 바꿉니다(`token`은 아래 v2). 꺼진 서버는 `hello`의 Pod 이름을 그대로 믿습니다.
    - 막지 못하는 것: 같은 Pod의 다른 컨테이너(IP가 같음), 같은 노드의 `hostNetwork` Pod끼리. 서비스 메시나 NAT처럼 접속 주소가 바뀌는 클러스터에서는 대조할 수 없어 `token`을 쓰거나 꺼야 합니다.
  - v2 토큰(2026-12-07, `docs/guides/T30.md`): `GLASSPOD_AGENT_VERIFY=token`이면 SDK가 `hello`에 ServiceAccount 토큰을 싣고, 서버가 TokenReview API로 검증해 토큰이 묶인 Pod와 `hello`의 Pod가 같을 때만 `welcome`을 보냅니다. 접속 IP는 보지 않습니다.
    - 토큰은 앱 Pod에 projected 볼륨으로 붙인 전용 audience(기본 `glasspod`, 서버 환경변수 `GLASSPOD_TOKEN_AUDIENCE`) 토큰입니다. 기본 자동 마운트 토큰은 audience가 쿠버네티스 API 서버라, 받은 쪽(서버, 잘못 설정된 `GLASSPOD_SERVER`, 평문 ws를 엿본 쪽)이 그 Pod의 권한으로 API를 부를 수 있어 받지 않습니다. 전용 토큰은 API 서버가 받지 않으므로 새어 나가도 Glasspod를 사칭하는 데밖에 쓰지 못합니다.
    - 서버는 TokenReview 요청에 audience를 넣고, 응답의 `authenticated`가 `true`이고 `audiences`에 그 값이 있고 `extra`에 Pod 이름·uid가 있을 때만 받습니다. Pod에 묶이지 않은 토큰은 같은 ServiceAccount의 아무 Pod나 다른 Pod 이름을 댈 수 있어 받지 않습니다. 그 뒤 토큰의 namespace·Pod 이름이 `hello`와 같고, 서버가 watch로 아는 그 Pod의 uid가 토큰의 `pod-uid`와 같을 때 받습니다(Pod가 아직 watch에 오지 않았으면 5초까지 기다림).
    - 막는 것: 같은 Pod의 다른 컨테이너(토큰 볼륨을 마운트하지 않은 컨테이너), `hostNetwork` Pod끼리, 서비스 메시·NAT, 지워진 Pod의 IP를 받은 Pod. 노트북 서버(`GLASSPOD_KUBE_CONTEXT`)도 접속 주소가 `127.0.0.1`이어도 확인합니다.
    - 쿠버네티스를 부르기 전에 감시하는 namespace와 JWT 모양을 보고, 동시 TokenReview는 16개까지(넘으면 `cannot-verify`)입니다. 성공한 결과를 보관하지 않고, 받은 뒤에는 다시 보지 않습니다. 토큰은 어디에도 남기지 않습니다. 막는 것은 동시 개수뿐이고 초당 횟수 제한은 없습니다. `/agent`에 닿는 쪽이 거절될 토큰을 되풀이해 보내면 서버는 동시 16개 안에서 API 서버를 계속 부릅니다.
    - 코드의 기본값은 그대로(클러스터 안 `pod-ip`)이고 `deploy/server/server.yaml`이 `token`을 씁니다. `token`인 서버는 토큰 볼륨이 없는 앱을 모두 거절합니다.
    - 막지 못하는 것: 토큰이 평문 `ws://`로 가므로 같은 클러스터 네트워크에서 엿본 쪽이 토큰 만료(최대 약 10분) 전까지 그 Pod인 척할 수 있습니다(전용 audience와 짧은 수명이 피해를 줄이고, 근본 해결은 `wss`). 지워진 Pod의 토큰은 쿠버네티스 API 서버의 인증 캐시 때문에 삭제 뒤 몇 초 동안 TokenReview를 통과하지만(로컬 측정에서 삭제 뒤 4초까지 통과, 6초부터 거절), 그때도 서버가 watch에서 그 Pod가 없거나 uid가 다르면 거절합니다.
- **SDK로 가는 요청은 읽기 전용**: 서버를 통해 앱 상태를 바꾸는 통로를 만들지 않습니다.
- **서버 권한 최소화**: RBAC로 5.4의 권한만 줍니다. 전체 재시작·롤백의 `deployments: patch`는 Deployment의 이미지·명령·환경변수까지 바꿀 수 있는 권한입니다. 서버는 두 조치의 정해진 patch만 보내지만, 화면에 로그인이 없어 화면을 열 수 있는 사람은 두 조치를 실행할 수 있습니다(2026-12-05, `docs/guides/T29.md` '알려진 한계'). 개발 중에는 조치 대상 namespace를 제한합니다. 서버는 `GLASSPOD_ACTION_NAMESPACES`에 적은 namespace에서만 조치하고, 값이 없으면 조치를 모두 거부합니다(2026-11-21). 노트북에서 띄운 서버는 kubeconfig의 권한을 그대로 쓰므로 RBAC가 아니라 이 값이 막습니다.
- **다른 출처의 요청 막기**: 조치 API는 `Content-Type: application/json`만 받습니다. 다른 출처의 페이지는 CORS 사전 요청 없이 JSON을 보낼 수 없고, 서버는 CORS를 열지 않습니다(2026-11-21).
- **DNS rebinding 막기**: 로그인이 없는 API(D4)를 같은 컴퓨터의 다른 사이트가 부르지 못하게, 서버가 HTTP 요청의 `Host` 헤더를 검사합니다(2026-12-06, `docs/guides/T37.md`). 공격자의 이름이 `localhost:8080`(port-forward)을 가리키게 하면 브라우저가 그 사이트와 서버를 같은 출처로 보지만, 요청의 `Host`는 공격자의 이름입니다.
  - `localhost`와 모든 IP 주소(`127.0.0.1`, `[::1]`, LAN·Pod IP)는 설정 없이 받습니다. 공격에는 호스트 이름이 필요해 IP 주소를 그대로 쓴 `Host`는 공격 경로가 아닙니다. 포트는 보지 않습니다. 그 밖의 이름(Ingress 호스트, Service 이름)은 환경변수 `GLASSPOD_ALLOWED_HOSTS`(쉼표, 포트·스킴·와일드카드 없는 소문자 이름)로 더하고, 검사를 끄는 설정은 없습니다.
  - 모양이 틀린 `Host`(없음, 끝의 점, 포트 오류, 대괄호 없는 IPv6 등)는 거절합니다. 거절은 403 `{ error: "host-not-allowed", detail }`이고, 로그는 서로 다른 `Host`를 처음 볼 때만(20개까지) 남깁니다.
  - `/health`(kubelet probe는 `Host`에 Pod IP를 넣음)와 SDK의 `/agent`(WebSocket 업그레이드)는 `Host`를 보지 않습니다. `/agent`는 아래 `Origin` 검사가 막습니다.
  - 브라우저가 아닌 클라이언트(curl)는 `Host`를 마음대로 보낼 수 있어 이 검사로 막지 못합니다.
- **브라우저의 `/agent` 접속 막기**: WebSocket에는 같은 출처 정책이 없어, 같은 컴퓨터에서 브라우저로 연 다른 사이트가 `ws://localhost:8080/agent`를 열어 가짜 `hello`와 metrics를 보낼 수 있었습니다. 신원 확인이 꺼진 노트북 서버는 그 값을 믿고, 그 값으로 자동 규칙까지 움직일 수 있습니다(2026-12-13, `docs/guides/T38.md`).
  - 서버는 업그레이드 요청에 `Origin`(핸드셰이크 버전 8은 `Sec-WebSocket-Origin`)이 있고 `Glasspod-Sdk` 헤더가 없으면 403으로 거절합니다. 브라우저의 WebSocket API는 `Origin`을 지우거나 임의 헤더를 더할 수 없습니다. 값은 보지 않으므로 `Origin: null`(sandbox iframe, `file://`)과 DNS rebinding으로 같은 출처가 된 페이지도 거절합니다.
  - 신원 확인 방식(`off`·`pod-ip`·`token`)과 상관없이 검사하고, 끄는 설정은 없습니다. 거절 로그는 서로 다른 `Origin`을 처음 볼 때만 20개까지 남깁니다.
  - 브라우저가 아닌 클라이언트(curl, 스크립트)와 요청 헤더를 바꿀 수 있는 브라우저 확장 프로그램은 막지 못합니다. 브라우저가 아닌 상대는 위의 '가짜 데이터 막기'(신원 확인)가 다룹니다.
- **브라우저에는 쿠버네티스 권한이 없음**: 모든 조치는 서버를 거칩니다.

## 10. 미정 사항

지금 미정인 항목은 없습니다. 규칙 문법은 2026-11-26에 정했습니다(3장 '자동 규칙 문법').

## 11. 이후 확장

- Java SDK: 스레드 덤프(`threadDump` 요청), 데드락 감지, 스레드 풀·커넥션 풀 사용량.
- 히스토그램 지표
- 30분보다 긴 기록 보관과 그것을 보여 주는 화면(지금 PostgreSQL 어댑터의 보관 기간은 메모리와 같은 30분, 3장 '서버 데이터 보관')
- 지표 메시지 줄이기: 이름과 `kind`를 `hello`에서 한 번만 알리기

## 12. 브랜드

2026-11-05 확정. 세 시안(Glasspod, Porthole, Podscope) 가운데 골랐습니다.

| 항목 | 결정 |
| --- | --- |
| 이름 | Glasspod (글래스팟) |
| 바꾼 이유 | 작업명 ConMonO는 같은 분야의 컨테이너 런타임 모니터 conmon(`containers/conmon`, Podman과 CRI-O가 사용)과 글자 하나만 달라 검색에 섞이고 파생 프로젝트로 오해받기 쉬움 |
| 뜻 | 오케스트레이터에게 컨테이너는 블랙박스지만, Glasspod는 Pod를 유리 상자처럼 들여다보게 함 |
| 태그라인 | See inside your pods · Pod 속까지 투명하게 |
| 표기 | 문서와 화면 제목은 `Glasspod`. 저장소, 패키지, namespace는 소문자 `glasspod`, 환경변수는 `GLASSPOD_*` |
| 분위기 | 밝고 맑음, 투명함, 가벼움. 경고만 코랄색으로 튀게 해 이상한 Pod가 바로 눈에 띄게 함 |

### 로고

육각형은 Pod, 그 안의 맥박선은 들여다보이는 앱 상태를 뜻합니다.

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <polygon points="32,6 54.5,19 54.5,45 32,58 9.5,45 9.5,19"
           fill="#D9F3F7" stroke="#0E9DB5" stroke-width="3" stroke-linejoin="round"/>
  <polyline points="16,34 24,34 28,24 34,44 38,30 42,34 48,34"
            fill="none" stroke="#0B5F6E" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
```

글자 로고는 소문자 `glasspod`를 Manrope(굵기 500), Deep teal로 씁니다.

### 색

| 이름 | 값 | 쓰임 |
| --- | --- | --- |
| Deep teal | `#0B5F6E` | 글자 로고, 제목, 주요 버튼 |
| Glass cyan | `#0E9DB5` | 로고 테두리, 강조, 링크 |
| Mist | `#D9F3F7` | 로고 면, 선택된 항목 배경 |
| Paper | `#F7FBFC` | 페이지 배경 |
| Coral | `#FF7A59` | 경고, 이상한 Pod 강조 |

위 값은 밝은 화면입니다. 1차 범위는 밝은 화면만 만들었고 어두운 화면은 아래 '다크 모드'에 정했습니다(2026-12-19).

상태 배지와 강조 색(2026-11-15, 5.3 시안에서 정함). 판단의 강조 수준(7.5)에 맞춥니다. 코랄 위의 흰 글자는 대비가 낮아(약 2.6:1) 쓰지 않습니다.

| 강조 | 면 | 글자 | 판단 |
| --- | --- | --- | --- |
| 위험 (critical) | Coral `#FF7A59` | `#4A1608` | Pod 이상, 앱 멈춤 의심, 연결 끊김 |
| 주의 (warning) | `#FFEDE7`, 테두리 `#FFC9B8` | `#B03A1A` | 재시작, 준비 안 됨 |
| 정상 | Mist | Deep teal | 정상 |
| 없음 (그 밖) | `#EEF2F4` | `#475569` | 시작 중, SDK 없음, 종료됨 |
| 격리됨 | 흰색(어두울 때는 Panel), 테두리 Glass cyan | Deep teal | 격리된 Pod(판단이 아니라 조치 결과) |

### 다크 모드

2026-12-19, T33(`docs/guides/T33.md`). 'Glasspod'의 맑고 투명한 분위기를 잇도록 브랜드 Deep teal을 어둡게 내린 청록 기운의 바탕을 씁니다. 경고 코랄과 '위험' 배지(코랄 면, `#4A1608` 글자)는 밝은 화면과 같습니다. 글자 대비는 면 위의 글자 기준이고 `apps/web/src/theme/palette.test.ts`가 4.5:1(선·점은 3:1) 아래로 떨어지지 않게 잠급니다.

| 이름 | 밝은 값 | 어두운 값 | 쓰임 |
| --- | --- | --- | --- |
| Paper | `#F7FBFC` | `#0A191D` | 페이지 바탕 |
| Panel | `#FFFFFF` | `#102329` | 칸·사이드바·카드 바탕 |
| Tab | `#F1F7F8` | `#142B31` | 탭 바탕 |
| Line | `#DDE9EC` | `#25444C` | 테두리·구분선 |
| Mist | `#D9F3F7` | `#12414B` | 선택된 항목, 정상 배지 면 |
| Deep teal | `#0B5F6E` | `#7FD3E3` | 제목·글자(칸 위 9.5:1, 정상 배지 6.6:1) |
| Glass cyan | `#0E9DB5` | `#2BB8D0` | 강조, 이 Pod 선(칸 위 6.9:1) |
| Primary / On primary | `#0B5F6E` / `#FFFFFF` | `#0E7A8C` / `#FFFFFF` | 주요 버튼(5.0:1) |
| 주의 면 / 테두리 / 글자 | `#FFEDE7` / `#FFC9B8` / `#B03A1A` | `#3A1D15` / `#6B3220` / `#FF9D82` | 주의 배지(7.6:1) |
| 없음 면 / 글자 / 점 | `#EEF2F4` / `#475569` / `#B8CBD0` | `#1B2C31` / `#A9BCC3` / `#5B747C` | 없음 배지(7.4:1), 점·막대 |
| 본문·보조 글자 | Tailwind slate 900~400 | `#F1F7F8` `#E3EDF0` `#CDDBE0` `#B0C3CA` `#8FA5AD` `#7A919A` | 본문 13.6:1, 보조 6.3:1 |
| 서랍 뒤 막 | 슬레이트 25% | 검정 55% | |

켜고 끄는 방법: 기본은 브라우저(OS)의 `prefers-color-scheme`을 따르고, 사이드바의 '시스템 · 밝게 · 어둡게'로 직접 고릅니다. 고른 값은 이 브라우저(localStorage `glasspod.theme`)에만 저장하고 서버는 모릅니다. 로고와 파비콘은 그대로입니다.

### 글꼴

| 쓰임 | 글꼴 |
| --- | --- |
| 글자 로고 | Manrope |
| 화면 본문 (한글, 영문) | Pretendard |
| 지표 숫자, 코드 | JetBrains Mono |

글꼴 파일은 npm 패키지로 웹 화면 번들에 넣고 CDN은 쓰지 않습니다. 클러스터 안에서 인터넷 없이도 보이고 외부로 요청이 나가지 않습니다. Pretendard는 화면에 쓰인 글자만 받는 판(dynamic subset)을 씁니다(2026-11-14, 적용은 T18).

### 이름 사용 가능 여부 (2026-11-05 확인)

- npm: `glasspod`, `@glasspod/sdk` 모두 등록되어 있지 않음
- GitHub: `glasspod` 계정·조직 없음. 같은 이름의 저장소는 설명 없는 개인 저장소 하나(별 1개)
- 웹 검색으로 같은 이름의 쿠버네티스 도구를 찾지 못함. 상표 검토는 하지 않음
