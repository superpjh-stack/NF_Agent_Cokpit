# 니즈푸드 V2 AWS 배포

기존 서비스와 분리된 ECS/Fargate + ALB + CloudFront HTTPS 검증 배포다.

- 스택: `NeedsFoodV2Web`
- ECR: `needsfood-v2-web`
- ECS: `needsfood-v2-web`
- SQLite 데모 데이터를 사용하며 운영 PostgreSQL은 연결하지 않는다.
- 현재 V2 화면에 업무 계정 로그인 UI가 없으므로 `V2_REQUIRE_LOGIN=0`으로 기록 조회를 허용한다.
- OpenAI 호출은 Secrets Manager의 `COCKPIT_ACCESS_TOKEN`으로 보호한다.

실제 마이크·OpenAI Realtime 연결은 브라우저에서 HTTPS URL로 별도 확인한다.

## 2026-12-12 대화·연구소 업데이트

연구소 네 모드가 모두 OpenAI로 요약·근거 해석·다음 확인 사항을 작성한다.
음성은 연구노트와 문자 문맥을 공유하고, 맞장구와 질문 끼어들기를 구분한다.
모바일은 대화 전용 화면이며 배달 애니메이션에 멈춤·요청 취소가 추가됐다.

`PublicOrigins`에는 CloudFront HTTPS 주소를 지정한다. ALB에서 보이는 Host가
브라우저 주소와 달라도 동일 출처 검사를 통과하도록 `NEEDSFOOD_PUBLIC_ORIGINS`에 전달한다.
접근 코드는 기존 `needsfood-v2/openai` 값을 사용한다.

검증: `npm --prefix v2/web run build`, `.venv-v2/bin/python -m pytest v2/tests -q`,
`node v2/tests/voice-conversation.cjs`. 브라우저 검증은 `PLAYWRIGHT_MODULE`,
`PLAYWRIGHT_CHANNEL`, `NEEDSFOOD_URL`을 지정해 `browser-voice-upgrade.cjs`와
`browser-mobile-upgrade.cjs`를 실행한다. 브라우저 음성 검증은 WebRTC 이벤트 모의 테스트다.

## V4 하루 급식 준비

`DailyPrepPlans` DynamoDB 테이블과 `DailyPrepAccess` IAM 정책을 추가한다.
태스크에는 `NEEDSFOOD_PREP_TABLE`을 주입하고 GetItem/PutItem/Query만 허용한다.
DynamoDB는 요청량 기반 과금, 시점 복구, 삭제 보존을 사용한다.
V4 이미지와 테이블·권한을 같은 변경 세트에서 배포해야 한다.
사용법과 데이터 한계는 [DAILY_PREP.md](../../v2/DAILY_PREP.md)를 참고한다.
