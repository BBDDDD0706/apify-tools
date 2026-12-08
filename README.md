# Apify 도구 사업 (2026-12 시작)
Apify Store에 올리는 유료(이벤트당 과금) 도구들. 계획: /mnt/project-files/company/월200-기획-2026-12-06/역산설계.md
- 한 도구 = 한 폴더. 12/7 저장소 공개 전환(사용자 결정) → 새 도구는 Git URL `https://github.com/bbdddd0706/apify-tools.git`, 브랜치 main, 폴더 <폴더>로 키 없이 빌드. 1호만 SSH+배포 키.
- 규칙: 남의 사이트 데이터 수집 도구는 약관·robots·개인정보 점검표 없이는 만들지 않는다. 로그인 필요 페이지, 개인정보, SNS, 국내 사이트 제외.
- 신고된 이슈는 14일 안에 고친다(Apify 게시 약관 8.1).

| 폴더 | 도구 | 상태 |
|---|---|---|
| website-screenshot | Website Screenshot Pro (budle-tools/website-screenshot-pro) | 12/7 스토어 공개, $1.50/1,000장 |
| lighthouse-audit | Bulk Lighthouse Audit (budle-tools/bulk-lighthouse-audit) | 12/7 공개, $0.025/페이지, 기본 4GB(콘솔 설정) |
| document-ocr | Document to Text — PDF & Image OCR (budle-tools/document-ocr-text) | 12/7 공개, PPE text-page $0.0005, ocr-page $0.002 |
| audio-transcribe | Audio & Video Transcriber (budle-tools/audio-video-transcriber) | 12/8 코드·로컬 시험(모델 대역) 완료, 공개 대기. PPE minute-fast $0.006, minute-accurate $0.015 예정(Apify에서 속도 측정 후 확정) |
