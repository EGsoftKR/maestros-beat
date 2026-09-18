# 🎵 LINKBEAT

<p align="center">
  <img src="public/icon-512.png" width="128" height="128" alt="LINKBEAT Logo" /><br>
  <strong>오디오 파일이나 링크만으로 즉시 채보를 생성하는 오토차트 리듬게임</strong><br>
  <em>Cross-Platform: Web · Desktop (macOS / Windows) · Mobile (Android)</em>
</p>

<p align="center">
  <a href="https://github.com/yunch0315/linkbeat/releases/latest"><img src="https://img.shields.io/github/v/release/yunch0315/linkbeat?style=for-the-badge&color=3ef0ff&label=Release" alt="Latest Release"></a>
  <img src="https://img.shields.io/badge/Platform-Web%20|%20macOS%20|%20Windows%20|%20Android-blueviolet?style=for-the-badge" alt="Platform">
  <img src="https://img.shields.io/badge/License-MIT-success?style=for-the-badge" alt="License">
</p>

---

## 📌 프로젝트 소개 (Overview)

**LINKBEAT**는 로컬 오디오 파일(MP3, WAV 등) 또는 영상/음원 링크를 입력받아, 실시간 디지털 신호 처리(DSP) 및 음원 분석을 통해 **BPM과 비트 격자를 정밀하게 추출하고 자동으로 리듬게임 채보를 생성**하는 하이퍼 쾌감 리듬게임입니다.

웹 브라우저뿐만 아니라 **Electron 기반의 데스크톱 앱(macOS / Windows)**, **Kotlin 기반의 안드로이드 네이티브 앱**으로 패키징되어 있어 기기 환경에 구애받지 않고 단독으로 실행할 수 있습니다.

---

## 📦 최신 빌드 다운로드 (Dist Downloads)

빌드된 실행 바이너리는 **[GitHub Releases](https://github.com/yunch0315/linkbeat/releases/latest)** 에서 즉시 다운로드할 수 있습니다.

| 플랫폼 | 실행 파일 / 패키지 | 대상 환경 | 다운로드 및 설치 가이드 |
|---|---|---|---|
| **Android** | [`LINKBEAT.apk`](https://github.com/yunch0315/linkbeat/releases/latest/download/LINKBEAT.apk) | Android 9.0+ (arm64-v8a)<br>Galaxy S / Z Fold 최적화 | • APK 파일 다운로드 후 설치<br>• 브라우저의 '출처를 알 수 없는 앱 설치' 허용 |
| **macOS** | [`LINKBEAT-mac-arm64.dmg`](https://github.com/yunch0315/linkbeat/releases/latest/download/LINKBEAT-mac-arm64.dmg) | macOS 12+ (Apple Silicon M1~M4) | • DMG 마운트 후 `Applications` 폴더로 드래그<br>• 첫 실행 시 보안 경고 발생 시: 우클릭 → `열기` |
| **Windows** | **[`LINKBEAT.exe` (무설치 포터블)](https://github.com/yunch0315/linkbeat/releases/latest/download/LINKBEAT-win-x64-portable.zip)** | Windows 10 / 11 (64-bit) | • ZIP 다운로드 후 압축 해제 → **`LINKBEAT.exe`** 즉시 실행 (별도 설치 불필요) |

### 💡 간편 다운로드 방법
1. **GitHub Releases 직속 다운로드**: 위 표의 링크를 클릭하여 다운로드합니다.
2. **원클릭 셸 스크립트**:
   ```bash
   ./download-dist.sh
   ```
   *GitHub CLI(`gh`) 또는 `curl`을 통해 최신 릴리스 바이너리를 로컬 `dist/` 폴더로 자동 다운로드합니다.*
3. **로컬 서버 Wi-Fi 다운로드**:
   로컬에서 `python3 server.py --host 0.0.0.0` 실행 후, 동일 Wi-Fi에 연결된 스마트폰이나 노트북 브라우저에서 `http://<호스트IP>:8765/download` 에 접속하면 웹 UI에서 바로 받을 수 있습니다.

---

## 🛠️ 기술 스택 (Tech Stack)

LINKBEAT는 고성능 오디오 처리, 밀리초 단위의 정확한 입력 판정, 크로스 플랫폼 네이티브 연동을 위해 각 레이어별로 최적의 기술들을 선별하여 구축되었습니다.

### 1. Web Frontend & Game Engine
* **Vanilla JavaScript (ES Modules)**: 외부 UI 프레임워크 오버헤드 없는 순수 모듈러 자바스크립트 구조로, 가비지 컬렉션(GC) 랙을 최소화하고 60~120fps 이상의 부드러운 플레이를 보장합니다.
* **Web Audio API (`AudioContext`, `getOutputTimestamp`)**:
  - 오디오 하드웨어의 출력 지연(Buffer / Output Latency)을 나노초 단위로 추적 보정하는 전용 오디오 시계를 구축하여, 장치별 사운드 밀림 현상을 원천 차단합니다.
* **HTML5 Canvas 2D Rendering Engine**:
  - 레인, 가이드라인, 롱노트 메시, 슬라이드 커브 및 히트 파티클 이펙트를 캔버스 레이어로 분리 렌더링하여 고주사율 디스플레이를 완벽하게 지원합니다.
* **Web Workers (`worker.js`)**:
  - 음원 디코딩 및 STFT 스펙트로그램 연산, 온셋 피크 탐색 등 부하가 큰 DSP 작업을 백그라운드 스레드로 분리하여 게임 UI의 프레임 드랍을 방지합니다.
* **Cyberpunk Neon UI & Responsive Touch Engine**:
  - CSS3 Glassmorphism 및 가로/세로 오리엔테이션 감지, 멀티터치 제스처 트래킹을 지원합니다.

### 2. Audio Analysis & Auto-Chart Algorithm (음원 분석 & 채보 생성)
* **Short-Time Fourier Transform (STFT)**: 음원의 주파수 대역별 에너지 변화를 시간축에 따라 고해상도로 변환합니다.
* **SuperFlux Onset Detection**:
  - 단순 진폭 변화가 아닌 스펙트럼 플럭스(Spectral Flux)의 최대 궤적을 추적하여, 드럼 킥·스네어뿐만 아니라 피아노/신스 어택 지점까지 정밀 검출합니다.
* **BPM & Global Grid Search**:
  - 2:1, 3:2 하모닉 배수 관계를 포함한 다중 템포 후보군을 대상으로 곡 전체에 걸친 전역 격자(Global Grid) 탐색을 수행합니다.
  - 고정 템포 곡은 서브밀리초(Sub-ms) 양자화 격자를 부여하고, 템포가 흔들리는 라이브/어쿠스틱 곡은 동적 온셋 앵커를 자동 적용합니다.
* **Pattern Generator (채보 알고리즘)**:
  - 난이도(3키/5키/7키)에 따라 동시치기 한계치, 롱노트 지속시간, 16분 스트림, 슬라이드 이동 경로를 음악적 프레이즈에 맞춰 지능형으로 분배합니다.

### 3. Desktop Application (macOS & Windows)
* **Electron 44.x & Node.js**: 크로스 플랫폼 데스크톱 런타임 환경.
* **`electron-builder`**: macOS Apple Silicon(`.dmg`), Windows x64 Portable(`.zip`) 최적화 패키징.
* **내장 격리 HTTP 서버 (`desktop/server.cjs`)**:
  - 외부 서버 의존성 없이 로컬 127.0.0.1의 임의 포트에 바인딩되어 데이터베이스(점수/기록) 및 미디어 캐시를 로컬에서 안전하게 관리합니다.
* **임베디드 QuickJS & `yt-dlp`**:
  - 무거운 ffmpeg 트랜스코딩 없이도 브라우저가 기본 지원하는 m4a/webm 컨테이너를 직접 스트리밍 및 재생하여 메모리 사용량과 배터리 소모를 극소화했습니다.

### 4. Mobile Application (Android Native)
* **Kotlin & Android SDK 35 (minSdk 28)**: 최신 안드로이드 OS 기능 및 이전 세대 기기 완벽 대응.
* **AndroidX WebKit**:
  - `onRenderProcessGone` 크래시 자가복구: 시스템 메모리 회수로 인한 WebView 렌더러 종료 시에도 상태와 곡을 보존하여 복원.
  - `singleTop` 액티비티 태스크 관리: 삼성 One UI(AASA/ASKS 보안 정책) 사이드로드 환경에서의 백그라운드 복귀 충돌 원천 방지.
* **Native Haptic Feedback Engine**:
  - 안드로이드 시스템의 `PRIMITIVE_CLICK` 진동 모터를 직결 제어하여 건반 터치마다 즉각적인 햅틱 타격감을 제공.
* **백그라운드 추출 서비스 (`ExtractService` & `ShareActivity`)**:
  - 브라우저나 유튜브 앱에서 **'공유 → LINKBEAT'** 선택 시, 앱을 직접 열지 않아도 백그라운드 포그라운드 서비스가 음원을 다운로드하고 대기열(`pending.json`)에 채보를 자동 등록.
* **`youtubedl-android` (yt-dlp + ffmpeg + QuickJS)**: 모바일 네이티브 C/NDK 라이브러리로 번들링된 독립 추출 엔진 탑재.

### 5. Backend & Server
* **Python 3.9+ (`http.server`, `urllib`)**: 가볍고 의존성 없는 로컬 호스팅 웹 서버 (`server.py`).
* **REST API & Download Hub**: 게임 데이터, 캐시 관리, `/download` 바이너리 서빙 지원.

### 6. Testing & Quality Assurance (E2E)
* **Puppeteer / Headless Chrome**: 데스크톱 브라우저, 모바일 터치 시뮬레이션, 슬라이드 제스처 자동화 E2E 테스트.
* **Synthetic Sound Generator (`make-wav.mjs`, `synth.mjs`)**: 정확한 정답 비트(128 BPM 등)를 인공 합성하여 분석 알고리즘의 오차율을 0.1ms 단위로 검증.

---

## 🏛️ 시스템 구조도 (Architecture)

```mermaid
flowchart TD
    subgraph Inputs["Audio Source Input"]
        A1["로컬 오디오 파일 (MP3, WAV, OGG, FLAC)"]
        A2["온라인 영상/음원 링크 (YouTube, Soundcloud 등)"]
    end

    subgraph Extraction["Media Extraction Layer"]
        B1["yt-dlp + QuickJS Engine"]
        B2["Native Audio Stream (m4a / webm)"]
        A2 --> B1 --> B2
    end

    subgraph Core["Audio Analysis & Chart Engine (Worker)"]
        C1["AudioContext Decoding"]
        C2["STFT & Spectrogram Analysis"]
        C3["SuperFlux Onset Detection"]
        C4["BPM Harmonic & Global Grid Search"]
        C5["Dynamic Chart Generator (3K / 5K / 7K)"]
        A1 --> C1
        B2 --> C1
        C1 --> C2 --> C3 --> C4 --> C5
    end

    subgraph GamePlay["Game Loop & Audio Clock (Main Thread)"]
        D1["Hardware Latency Correction (getOutputTimestamp)"]
        D2["HTML5 Canvas 2D Render Loop"]
        D3["Input Judge Engine (Keyboard / Multi-touch)"]
        C5 --> D2
        D1 -.-> D2
        D3 -.-> D2
    end

    subgraph Platforms["Packaging & Platforms"]
        E1["Web Browser (Local Server)"]
        E2["Desktop App (Electron macOS/Win)"]
        E3["Android App (Kotlin Native + Haptics)"]
        GamePlay --> E1
        GamePlay --> E2
        GamePlay --> E3
    end
```

---

## 🎮 게임 모드 & 조작법 (How to Play)

### 난이도 구성
| 레벨 | 모드명 | 레인 수 | 기본 조작키 (키보드) | 특징 |
|:---:|:---:|:---:|:---:|:---|
| **LV 1** | **EASY** | 3 Keys | `F` · `Space` · `J` | 4박/8분음표 위주, 단타 및 롱노트 |
| **LV 2** | **HARD** | 5 Keys | `D` `F` · `Space` · `J` `K` | 16분음표, 셋잇단음표, 2동시치기, 슬라이드 롱노트 |
| **LV 3** | **INSANE** | 7 Keys | `S` `D` `F` · `Space` · `J` `K` `L` | 16분 고속 스트림, 3동시치기, 복합 슬라이드(2칸 이동) |

### 게임 모드
* **랭크 모드 (Rank)**:
  - 표준 채보 및 엄격한 판정 적용.
  - 곡 전체 정확도(Accuracy)가 65% 미만으로 떨어지는 순간 **GAME OVER**.
  - 로컬 명예의 전당 랭킹 등록.
* **연습 모드 (Practice)**:
  - 재생 속도 미세 조절 (0.5× ~ 1.5×).
  - 시작 구간 탐색, 노트 밀도 조절, 판정 폭 완화, 자동 플레이(Auto-Play) 지원.

### 단축키
* **선곡 화면**: `Enter` (시작), `1/2/3` (난이도 선택), `R/P` (랭크/연습 모드 전환)
* **게임 중**: `Esc` (일시정지 / 일시정지 메뉴)

---

## 🚀 로컬 실행 및 개발 가이드 (Getting Started)

### 1. 웹 서버 실행 (Python)
```bash
# 기본 실행 (http://127.0.0.1:8765)
./start.sh

# 또는 직접 실행
python3 server.py

# 모바일 등 동일 네트워크 기기 접속 허용
python3 server.py --host 0.0.0.0
```

> **링크 추출 모듈 사용 시**: 시스템에 `yt-dlp` 및 `ffmpeg`가 설치되어 있어야 합니다.
> ```bash
> brew install yt-dlp ffmpeg
> ```

### 2. 데스크톱 앱 빌드 (Electron)
```bash
# 개발 모드 실행
cd desktop
npm install
npm start

# macOS DMG 빌드 (Apple Silicon)
npm run build:mac   # -> desktop/release/LINKBEAT-mac-arm64.dmg

# Windows 포터블 ZIP 빌드 (x64)
npm run build:win   # -> desktop/release/LINKBEAT-win-x64-portable.zip
```

### 3. 안드로이드 APK 빌드 (Kotlin)
```bash
# Android SDK 및 Gradle 빌드 스크립트 실행
android/build.sh    # -> dist/LINKBEAT.apk
```

### 4. 자동화 테스트 실행
```bash
node test/sync-test.mjs                          # 합성 음원 7종: BPM·박자·채보 타이밍 검증
node test/make-wav.mjs cache/test_128bpm.wav     # 테스트용 128BPM 음원 생성
node test/e2e.mjs                                # 데스크톱 E2E 테스트 (Headless Chrome)
node test/e2e-mobile.mjs                         # 모바일 터치 및 화면 회전 E2E 테스트
node test/e2e-slide.mjs                          # 슬라이드 롱노트 드래그 판정 검증
node test/e2e-desktop.mjs                        # 패키징된 Electron 데스크톱 앱 검증
node test/e2e-android.mjs                        # 안드로이드 에뮬레이터 E2E 테스트
```

---

## 📄 라이선스 및 저작권 안내 (License)
* 본 프로젝트는 개인 학습 및 비상업적 연구 목적으로 개발되었습니다.
* 링크 추출 기능은 사용자가 합법적인 이용 권리를 보유한 음원의 개인적 활용을 전제로 합니다. 외부 공개 배포나 상업적 용도로 활용 시 라이선스를 준수하십시오.
