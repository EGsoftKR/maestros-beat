# Maestro's Beats: Conquer Classic

<p align="center">
  <img src="public/icon-512.png" width="128" height="128" alt="Maestro's Beats" /><br>
  <strong>마에스트로 비츠: 컨커 클래식</strong><br>
  <em>클래식 명곡을 당신의 비트로 깨우는 스토리 리듬게임 · Android / Windows / macOS</em>
</p>

## 다운로드 (v1.0.18)

- **Android APK (직접 다운로드)**: [`MaestrosBeats-1.0.18-android.apk`](https://github.com/EGsoftKR/maestros-beat/releases/download/v1.0.18/MaestrosBeats-1.0.18-android.apk) (Android 9.0 이상)
- **전체 릴리스 페이지**: [GitHub Releases (`v1.0.18`)](https://github.com/EGsoftKR/maestros-beat/releases/tag/v1.0.18)

> Android 기기에서 APK를 내려받은 뒤 실행하고, "알 수 없는 앱 설치" 허용 안내가 나오면 허용해 설치하세요.

---

## 소개

시간의 악보 도서관 '템포리아'에서 깨어난 음악의 정령 **클라라**와, 클래식이 지루하다던 소년 **레오**. 침묵의 마에스트로 **실렌티오**가 박제해 버린 명곡들을 한 곡씩 연주해 되살리는 여정입니다.

- **스토리 모드**: 5막 × 8곡(미니 7 + 보스 1) = 40개 에피소드. 비주얼 노벨식 대사, 막마다 다른 배경과 BGM. 막 안에서는 곡이 빠르기 순으로 놓이고 채보 밀도도 함께 조정되어 뒤로 갈수록 어려워집니다(`docs/EPISODES.md`). 처음 시작하면 프롤로그 뒤에 튜토리얼이 나옵니다.
- **난이도**: 타이틀에서 한 번 고르면 스토리 전체에 적용되며 언제든 바꿀 수 있습니다.

  | 난이도 | 레인 | 기본 키 | 특징 |
  |:---:|:---:|:---:|:---|
  | EASY | 3 | `F` `Space` `J` | 기본 박자 위주, 단타·롱노트, 가끔 2동시치기 |
  | NORMAL | 4 | `D` `F` `J` `K` | 8분음표 흐름, 2동시치기, 다른 레인을 치며 잡는 롱노트, 가끔 슬라이드 |
  | HARD | 5 | `D` `F` `Space` `J` `K` | 16분·셋잇단, 2동시치기, 슬라이드 롱노트 |
  | VIRTUOSO | 7 | `S` `D` `F` `Space` `J` `K` `L` | 고속 스트림, 3동시치기, 복합 슬라이드 |

- **자유 연주**: 스토리에서 클리어한 곡을 랭크/연습 모드로 다시 연주합니다. 연습 모드에서는 재생 속도·시작 위치·노트 밀도·판정 폭·자동 플레이를 바꿀 수 있습니다.
- **내 음악으로 연주하기**: 이용 권리가 있는 오디오 파일을 불러오면 BPM·박자를 분석해 채보를 자동으로 만듭니다. 파일은 기기 밖으로 나가지 않습니다.
- **랭크 모드**: 표준 채보·판정. 미스가 쌓여 라이프가 모두 닳으면 탈락하며(HARD부터는 GREAT·GOOD도 라이프를 조금 깎지만 탈락은 미스로만 납니다), 기록은 로컬 순위표에 남습니다.

### 조작

| 화면 | 키 |
|---|---|
| 대사 | 클릭 · `Space` · `Enter` 진행, `Esc` 건너뛰기 |
| 곡 선택 | `Enter` 시작, `1` `2` `3` `4` 난이도, `R` / `P` 랭크·연습 |
| 게임 중 | `Esc` 일시정지 |
| 데스크톱 | `F11` 또는 `Alt+Enter` 전체 화면 |

싱크가 맞지 않으면 설정 → 싱크 보정 테스트로 오프셋을 맞추세요.

---

## 폴더 구조

| 경로 | 내용 |
|---|---|
| `public/` | 게임 본체 (HTML/CSS/ES 모듈, 수록곡, 스토리 데이터, 아트) |
| `public/data/story.json` | 5막 스토리·대사·곡 배치 |
| `public/songs/catalog.json` | 수록곡 목록과 곡별 라이선스 근거 |
| `public/bgm/` | 메뉴·스토리 BGM (수록곡 발췌 루프) |
| `desktop/` | Electron 데스크톱 셸과 내장 로컬 서버 |
| `android/` | Android WebView 앱 셸 및 APK 빌드 스크립트 (`./android/build.sh`) |
| `toss/` | 앱인토스 미니앱 빌드 (`npm run build` → `.ait`) |
| `songs-src/`, `tools/` | 악보(MIDI) → 음원·분석 데이터 렌더 도구 |
| `docs/` | 스토리 바이블, 에피소드 선곡, 수록곡 기준, 라이선스 원문 |
| `test/` | 수록곡 검사, 분석 정확도, E2E 테스트 |

---

## 개발

### 브라우저에서 실행

```bash
./start.sh            # http://127.0.0.1:8765
```

### Android 앱 (APK)

```bash
./android/build.sh    # dist/MaestrosBeats-<버전>-android.apk
```

### 앱인토스 미니앱

```bash
cd toss
npm install
npm run build         # toss/maestros-beats.ait (콘솔에 올리는 파일)
node ../test/toss-smoke.mjs   # 번들 부팅·저장·재생 스모크 테스트
```

번들 한도(비압축 100MB) 때문에 스토리에 쓰는 40곡만 96kbps로 다시 인코딩해 담습니다(전곡 버전은 제외). `toss/bridge.src.js`가 Android 셸과 같은 `MaestroNative` 인터페이스를 토스 SDK로 구현합니다(저장, 가로 전환, 햅틱, 뒤로가기와 종료 확인). 앱 이름은 `AIT_APP_NAME` 환경 변수로 바꿀 수 있고 콘솔에 등록한 값과 같아야 합니다.

### 데스크톱 앱

```bash
cd desktop
npm install
npm start             # 개발 실행
npm run build:win     # desktop/release/MaestrosBeats-<버전>-win-x64-setup.exe
npm run build:mac     # desktop/release/MaestrosBeats-<버전>-mac-arm64.dmg
```

세이브(스토리 진행·설정·기록)는 OS의 앱 데이터 폴더에 저장되며, 제거해도 지워지지 않습니다.

### 체험판 배포와 자동 업데이트

설치된 Windows 빌드는 실행할 때 공개 저장소 [`yunch0315/maestros-beats-demo`](https://github.com/yunch0315/maestros-beats-demo/releases/latest)의 최신 릴리스를 확인하고, 새 버전이 있으면 내려받아 조용히 설치한 뒤 다시 시작합니다(`desktop/updater.cjs`, electron-updater). 오프라인이거나 8초 안에 확인이 안 되면 현재 버전으로 그냥 실행합니다.

새 버전 배포:

```bash
# 1. desktop/package.json과 package.json의 version을 올린다 (예: 1.0.3)
cd desktop && npm run build:win
# 2. 태그는 v + 버전 그대로(접미사 없이). 세 파일 모두 올려야 자동 업데이트가 동작한다
gh release create v1.0.3 release/MaestrosBeats-1.0.3-win-x64-setup.exe release/MaestrosBeats-1.0.3-win-x64-setup.exe.blockmap release/latest.yml -R yunch0315/maestros-beats-demo --latest
```

### 다국어 (한국어 · English · 日本語 · 简体中文)

언어는 저장된 설정 → OS/브라우저 언어 → 영어 순으로 정해지고, 설정 → 일반 → 언어에서 바꿀 수 있습니다(`?lang=en`으로 강제 가능). 한국어가 원문이자 번역 키이며, 번역이 없는 문장은 한국어로 표시됩니다.

| 위치 | 내용 |
|---|---|
| `i18n/GLOSSARY.md` | 용어집 · 캐릭터 말투 · 표기 규칙 (번역 전에 반드시 확인) |
| `i18n/source/` | 추출된 원문 (UI 문자열, 스토리 대사, 수록곡 제목) |
| `i18n/<lang>/` | 번역 원본 (`ui.json`, `story.json`, `catalog.json`) |
| `public/locales/`, `public/data/i18n/` | 빌드 결과 (게임이 읽는 파일) |
| `desktop/i18n.cjs` | 데스크톱 메뉴·복구 창·업데이트 창 문구 |

```bash
node tools/i18n.mjs extract   # 한국어 문구·스토리·곡 정보를 고친 뒤 원문 다시 추출
node tools/i18n.mjs check     # 언어별 누락·{자리표시자}/태그 불일치 검사
node tools/i18n.mjs build     # 번역 원본 → 게임용 파일
```

스토리 번역은 원문과 함께 저장되므로, 한국어 대사를 고치면 그 줄만 번역이 빠지고(한국어로 표시) 나머지는 그대로 유지됩니다.

### 개발자 전체 해금

테스트용으로 모든 막·에피소드·자유 연주 곡을 엽니다. 실제 클리어 기록은 건드리지 않아서 끄면 원래 진행으로 돌아갑니다. 켜져 있으면 타이틀 로고 옆에 `DEV` 표시가 붙습니다.

- 타이틀 화면에서 `maestro` 입력, 또는 타이틀 로고를 3초 안에 7번 클릭 (한 번 더 하면 꺼짐)
- 개발자 콘솔: `MAESTRO_DEV.unlockAll(true)` / `MAESTRO_DEV.unlockAll(false)`

### 저장

스토리 진행·설정·기록은 브라우저 저장소와 함께 로컬 서버의 `save.json`(데스크톱: 앱 데이터 폴더, 개발 서버: `data/`)에도 기록됩니다. 데스크톱 앱은 고정 포트 47815를 쓰고, 사용 중이면 다른 포트로 뜨되 진행은 `save.json`에서 불러옵니다.

### 테스트

```bash
node test/check-songs.mjs     # 수록곡 파일·라이선스 근거 검사 (릴리스 전 필수)
node test/sync-test.mjs       # 합성 음원으로 BPM·박자·채보 타이밍 검증
node test/e2e.mjs             # 브라우저 E2E (Headless Chrome)
node test/e2e-mobile.mjs      # 터치·화면 회전 E2E
node test/e2e-slide.mjs       # 슬라이드 롱노트 판정
node test/e2e-desktop.mjs     # 패키징된 macOS 앱 검증
```

---

## 수록곡과 라이선스

상업 배포(스팀)를 전제로, **작곡과 녹음 양쪽의 권리가 확인된 곡만** 수록합니다.

- 허용: 퍼블릭 도메인, CC0, CC BY, 그리고 퍼블릭 도메인/CC BY 악보를 직접 렌더링한 음원
- 금지: NC(비영리)·ND(변경 금지) 조건이 붙은 음원
- 곡을 추가할 때는 라이선스 페이지 원문을 `docs/licenses/`에 보관하고 `catalog.json`의 `rights`·`sourceUrl`·`attribution`을 채운 뒤 `node test/check-songs.mjs`를 통과시킵니다. 자세한 기준은 [`docs/SONGS.md`](docs/SONGS.md)에 있습니다.
- 곡별 크레딧은 게임의 설정 → 수록곡 정보에서도 확인할 수 있습니다.

### 하이라이트 편집본

3분이 넘는 곡은 스토리에서 2:30 안팎(보스 3:00~3:30)의 하이라이트 편집본(`*_hl.m4a`)을 연주하고, 자유 연주에서는 하이라이트와 전곡을 골라 연주합니다. 어느 구간을 남겼는지는 `songs-src/highlights.json`에 적혀 있습니다.

```bash
node tools/midi-bars.mjs songs-src/midi/<곡>.mid   # 악보 곡: 마디 번호·반복 구간 보기
node tools/make-highlights.mjs [곡 이름…]           # highlights.json대로 잘라 렌더하고 catalog·story에 등록
```

### 채보 난이도 점검

```bash
node tools/story-difficulty.mjs [--md]   # 에피소드별 EASY/NORMAL/HARD/VIRTUOSO 초당 노트 (스토리 밀도 반영)
node tools/align-analysis.mjs [--dry]    # 악보 연주판 분석을 실제 들리는 온셋에 맞춤 (render-midi가 자동 실행)
```

© 2026 Lee Yun Chang. All rights reserved. 수록곡의 권리는 곡마다 `public/songs/catalog.json`에 적힌 라이선스를 따릅니다.
