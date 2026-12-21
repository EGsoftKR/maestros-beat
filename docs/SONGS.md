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
| `original` | 직접 만든 곡, 외주 제작 곡 (계약서로 권리 양도) | CC0 1.0, CC BY 4.0, All rights reserved (Maestro's Beats) |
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
5. 데스크톱 빌드에는 `public/` 전체가 `extraResources`로 자동 포함됩니다.

## 4. 곡을 뺄 때

권리 문제로 곡을 내려야 하면 파일과 `catalog.json` 항목을 함께 지우고 새 버전을 릴리스합니다. 이미 설치된 앱에는 옛 버전의 파일이 남아 있으므로, 빠르게 업데이트하도록 앱 내 업데이트 알림을 활용합니다.

## 5. 현재 수록곡 권리 현황 (2026-09-22 기준)

모든 곡의 **작곡 저작권은 만료**되었고, 아래 표는 **녹음(저작인접권)** 기준입니다. 상업 배포(스팀 유료 판매)와 충돌하는 NC/ND/SA 조건은 하나도 없습니다. 증빙 원문은 `docs/licenses/`에 보관되어 있고, 파일은 모두 -16 LUFS로 음량을 맞춘 AAC 160kbps m4a입니다.

| 파일 | 곡 | 연주 | 녹음 라이선스 | 크레딧 표기 |
|---|---|---|---|---|
| `act1_sub1_bach_prelude.m4a` | 바흐 평균율 1권 전주곡 C장조 | Kimiko Ishizaka (Open WTC) | CC0 1.0 | 권장 |
| `act1_sub2_satie_gnossienne.m4a` | 사티 그노시엔느 1번 | Jaan Patterson (FMA) | CC0 1.0 | 권장 |
| `act1_boss_fur_elise.m4a` | 베토벤 엘리제를 위하여 | V. Gao | CC0 1.0 (PD-self) | 권장 |
| `act2_sub1_gossec_gavotte.m4a` | 고섹 가보트 | M. Michailow, 1921 Okeh 78rpm | Public Domain (1923년 이전 미국 음반) | 불필요 |
| `act2_sub2_schubert_marche.m4a` | 슈베르트 군대 행진곡 (타우지히 편곡) | Eugen d'Albert, 1913 Odeon | PD Mark 1.0 | 불필요 |
| `act2_boss_turkish_march.m4a` | 모차르트 터키 행진곡 | Mugur G. Anghelache (PandaCD, 2024) | **CC BY 4.0** | **필수** |
| `act3_sub1_grieg_morning.m4a` | 그리그 아침의 기분 | Musopen Symphony Orchestra | Public Domain (Musopen 기증) | 권장 |
| `act3_sub2_tchaikovsky_sugar_plum.m4a` | 차이콥스키 사탕요정의 춤 | Kevin MacLeod | **CC BY 3.0** | **필수** |
| `act3_boss_beethoven_5th.m4a` | 베토벤 교향곡 5번 1악장 | Skidmore College Orchestra (Musopen) | Public Domain | 권장 |
| `act4_sub1_vivaldi_winter.m4a` | 비발디 사계 '겨울' 1악장 | US Air Force Band (1999) | Public Domain (미 연방정부 저작물) | 권장 |
| `act4_sub2_liszt_campanella.m4a` | 리스트 라 캄파넬라 | Romuald Greiss (VRT 티켓 2007072210009728) | Public Domain (연주자 기증) | 권장 |
| `act4_boss_bumblebee.m4a` | 림스키-코르사코프 왕벌의 비행 | US Army Band | Public Domain (미 연방정부 저작물) | 권장 |

악보 연주판(`a1e*`~`a5e*`, `rights.type: original`)은 Mutopia의 Public Domain / CC BY 조판을 직접 렌더한 것으로, 조판자와 라이선스는 `docs/licenses/mutopia-picks.json`에 곡별로 적혀 있습니다. 2026-10-06에 추가한 5곡(나폴리 춤곡, 로망스 Op.28-2, 강아지 왈츠, 빗방울 전주곡, 즉흥곡 Op.90-3)은 모두 Public Domain 조판입니다. 트로이메라이(`a1e6`)와 전주곡 Op.28-20(`a3e7`)은 같은 날 수록에서 뺐습니다.

**주의**
- CC BY 두 곡(터키 행진곡, 사탕요정의 춤)은 `catalog.json`의 `attribution` 문구를 스팀 스토어 페이지 또는 게임 내 크레딧에 반드시 그대로 표시해야 합니다. 현재 앱의 설정 → 수록곡 정보에 자동 표시됩니다.
- 1913·1921년 78회전 음반 두 곡(군대 행진곡, 가보트)은 권리는 확실하지만 음질이 낮습니다. 음질을 원하면 퍼블릭 도메인 악보를 직접 연주·녹음해 `original`로 교체하는 것을 권장합니다.
- 미 연방정부 저작물(공군·육군 군악대)은 미국 내에서 퍼블릭 도메인이며, 공군은 해당 음원을 'Public Domain Music' 페이지에서 명시적으로 자유 이용으로 배포하고 있습니다.
- 이전에 있던 `songs/classic/*.ogg`(다운로드 실패로 404 HTML이 저장돼 있던 파일)와 출처 불명의 mp3 3곡, 스타터 곡 2곡은 모두 제거했습니다. 스타터 곡은 `node tools/make-starter-songs.mjs`로 다시 만들 수 있습니다.

## 6. 악보 연주판(score render) 파이프라인

퍼블릭 도메인 악보(MIDI)를 직접 연주해 녹음을 만들면 `original`로 등록할 수 있고, 채보도 온셋 검출 대신 **실제 음표**에서 만들어집니다.

```bash
brew install fluid-synth                      # 최초 1회
# 사운드폰트(빌드 도구, 배포에 포함되지 않음, git 제외):
#   https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf3 → songs-src/soundfonts/
node tools/render-midi.mjs songs-src/midi/<곡>.mid <출력이름>
#  → public/songs/<출력이름>.m4a (-16 LUFS, AAC 160k)
#  → public/songs/<출력이름>.analysis.json (MIDI 기반 분석, 앱이 온셋 검출을 건너뜀)
```

- `catalog.json` 항목에 `"analysis": "<출력이름>.analysis.json"`을 넣으면 앱이 그 파일을 읽어 채보를 만듭니다.
- 렌더가 끝나면 `tools/align-analysis.mjs`가 자동으로 실행되어, 실제 들리는 온셋(음색 어택·합성 지연 때문에 MIDI 음표보다 보통 10ms쯤 늦음)에 맞춰 분석 파일을 밀어 둡니다(`audioLag` 필드). 이미 수록된 곡을 다시 맞추려면 `node tools/align-analysis.mjs [이름…] [--dry]`.
- 스토리 전체의 채보 밀도 표는 `node tools/story-difficulty.mjs [--md]`로 뽑습니다(`docs/EPISODES.md`).
- MIDI 출처는 라이선스가 명시된 곳만 씁니다: Mutopia(곡마다 Public Domain / CC 표기), 직접 입력한 악보. 출처 불명 MIDI 사이트와 CC BY-SA MIDI는 쓰지 않습니다.
- 크레딧에는 조판자(Mutopia maintainer)와 사운드폰트 라이선스(MuseScore_General: MIT, FluidR3 by Frank Wen)를 표기합니다.
- 타격음 샘플(`public/assets/sfx/`)도 같은 사운드폰트의 피아노·하프·피치카토·쳄발로·첼레스타·팀파니를 `node tools/make-hit-sounds.mjs`로 렌더한 것입니다(MIT).
- 원본 MIDI·LilyPond 소스는 `songs-src/midi/`에 보관합니다.

## 하이라이트 편집본

- 스토리 템포를 위해 3분이 넘는 곡은 `songs-src/highlights.json`에 적힌 구간만 남긴 `<곡>_hl.m4a`를 만들어 함께 수록합니다(`node tools/make-highlights.mjs`).
- 편집본은 원곡 항목을 복사해 `variantOf`로 원곡을 가리키며, 권리 정보는 원곡과 같습니다. 크레딧 목록에는 원곡만 한 번 표시됩니다.
- 악보 곡은 마디 단위로 잘라 다시 렌더하므로(`tools/cut-midi.mjs`) 채보도 남긴 음표에서 나옵니다. 녹음은 가장 조용한 지점에 맞춰 자르고 80 ms 크로스페이드로 잇습니다(`tools/cut-audio.mjs`).
