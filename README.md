# 청년부 셀 기도제목 (설치형 웹앱)

Cloudflare Workers + D1. 비밀번호, PIN, 이름은 이 저장소에 없습니다.

## 배포
`https://deploy.workers.cloudflare.com/?url=<이 저장소 주소>` 를 열어 안내대로 진행합니다.
DB 표와 알림 키는 첫 접속 때 자동으로 만들어지므로 환경변수나 초기화 명령이 필요 없습니다.
배포 직후 `/setup.html`에서 처음 설정을 마칩니다. **설정 전에는 주소를 아는 누구나 설정할 수 있으니 바로 끝내세요.**

명령어로 배포할 때: `npm ci` → `npx wrangler d1 create cell-prayer-db` → `wrangler.jsonc`의 `database_id` 교체 → `npx wrangler deploy`

## 기존 앱에서 옮기기
1. `/setup.html`에서 옮기기 코드를 만듭니다(30분, 처음 설정 전에만 가능).
2. 앱스 스크립트에 `gas/MoveToNewApp.gs`를 새 파일로 추가하고 `moveToNewApp`을 실행한 뒤 시트로 돌아가 주소와 코드를 넣습니다. 배포할 필요는 없습니다.
시트는 바뀌지 않아 그대로 백업이 됩니다. 옮긴 글은 알림을 보내지 않습니다.

## 기준
- 기도 횟수: 같은 브라우저에서 같은 글에 한국 시간 하루 한 번.
- 입장 6시간. 기기 알림은 최대 30일이며 나가기, 셀 전환, 비밀번호 변경 때 끊깁니다.
- 익명 글의 이름은 화면과 응답에 나오지 않지만 DB에는 저장됩니다. DB 관리자는 볼 수 있습니다.
- 알림 키와 잠금용 비밀값도 D1에 있습니다. Cloudflare 계정에 2단계 인증을 켜세요.
- 목사님 비밀번호를 잊었을 때: D1 콘솔에서 `DELETE FROM settings WHERE key='pastor'` 실행 후 `/setup.html`.
- 무료 요금제는 요청 한 번에 외부 호출 50회까지라, 글 하나에 알림 받을 기기가 40대를 넘으면 일부가 빠질 수 있습니다.

## 시험
`npm test` (원본 이전 시험은 `CODE_GS=경로 npm test`)
