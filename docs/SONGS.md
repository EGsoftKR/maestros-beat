# 기본 수록곡 추가 가이드

기본 수록곡은 앱과 함께 **배포**되는 음원입니다. 사용자가 불러오는 파일과 달리 우리가 직접 복제·배포하는 것이므로, 곡마다 배포 권리를 확인하고 근거를 남겨야 합니다.

> 법률 자문이 아닌 일반적인 기준입니다. 유료 판매·광고 등 수익화 전에는 전문가 확인을 받으세요.

## 1. 음원에는 권리가 두 겹입니다

| 권리 | 대상 | 보호 기간 (한국) |
|---|---|---|
| 저작권 | 작곡·작사·편곡 | 저작자 사후 70년 |
| 저작인접권 | 녹음(음반)·연주 | 발행 후 70년 |

두 가지가 **모두** 자유롭거나 허락된 곡만 수록할 수 있습니다. 예를 들어 베토벤 곡은 작곡 저작권이 끝났지만, 오케스트라가 최근에 녹음한 음원은 음반제작자·연주자의 권리가 남아 있어 쓸 수 없습니다.

## 2. 수록 가능한 곡

| `rights.type` | 예시 | 허용 라이선스 |
|---|---|---|
| `original` | 직접 만든 곡, 외주 제작 곡 (계약서로 권리 양도) | CC0 1.0, CC BY 4.0, All rights reserved (LINKBEAT) |
| `public-domain` | 작곡과 **녹음**이 모두 퍼블릭 도메인 (예: Musopen의 PD 녹음) | Public Domain, PD Mark 1.0, CC0 1.0 |
| `cc` | 자유 라이선스 음원 (Free Music Archive, ccMixter, 공유마당 등) | CC0 1.0, CC BY, CC BY-SA |
| `licensed` | 권리자와 직접 계약한 곡 | `Licensed: <계약명>` |

**수록 불가**
- CC **NC**(비상업): 앱 배포·후원·광고와 충돌할 수 있습니다.
- CC **ND**(변경 금지): 트리밍·재인코딩도 변경으로 볼 여지가 있습니다.
- "No Copyright Music", "무료 BGM" 표기만 있고 라이선스 원문이 없는 곡
- YouTube 오디오 보관함 곡: 약관상 YouTube 영상 안에서만 사용할 수 있습니다.
- 가요·팝·애니 OST 등 상업 음원: 작사·작곡(음저협 등), 음반제작자, 실연자의 허락을 각각 받아야 합니다.

**클래식을 넣는 가장 안전한 방법**: 퍼블릭 도메인 악보(IMSLP 등)를 MIDI·가상악기로 **직접 연주·녹음**하는 것입니다. 녹음 권리가 우리에게 생기므로 `original`로 등록할 수 있습니다.

## 3. 추가 절차

1. 라이선스 원문 페이지를 확인하고 **캡처나 PDF로 보관**합니다. 라이선스가 나중에 바뀌어도 받을 당시의 조건이 근거가 됩니다.
2. 파일을 `public/songs/`에 넣습니다. 권장 형식은 m4a(AAC) 128–192kbps이고, 곡당 12MB 이하여야 합니다. 파일 이름은 영문 소문자와 `-`만 씁니다.
3. `public/songs/catalog.json`에 항목을 추가합니다.

   ```json
   {
     "file": "moonlight-1st.m4a",
     "title": "Moonlight Sonata 1st Mvt.",
     "artist": "Ludwig van Beethoven · 연주: 홍길동",
     "bpm": 54,
     "duration": 360,
     "license": "CC BY 4.0",
     "licenseUrl": "https://creativecommons.org/licenses/by/4.0/deed.ko",
     "sourceUrl": "https://… (다운로드한 원본 페이지)",
     "attribution": "\"Moonlight Sonata\" by 홍길동, CC BY 4.0",
     "rights": {
       "type": "cc",
       "holder": "홍길동",
       "evidence": "2026-09-21 원본 페이지 라이선스 표기 확인, 캡처 보관: docs/licenses/moonlight-1st.png"
     }
   }
   ```

   - `attribution`: CC BY 곡은 필수입니다. 앱의 설정 → 수록곡 정보에 그대로 표시됩니다.
   - `sourceUrl`: 외부 곡(`original`이 아닌 곡)은 필수입니다.

4. `node test/check-songs.mjs`로 누락과 금지 라이선스를 검사합니다. 목록에 없는 파일이 폴더에 있어도 실패합니다.
5. 빌드하면 웹·데스크톱(`extraResources`)·안드로이드(`assets/www`) 모두에 자동으로 포함됩니다.

## 4. 곡을 뺄 때

권리 문제로 곡을 내려야 하면 파일과 `catalog.json` 항목을 함께 지우고 새 버전을 릴리스합니다. 이미 설치된 앱에는 옛 버전의 파일이 남아 있으므로, 빠르게 업데이트하도록 앱 내 업데이트 알림을 활용합니다.
