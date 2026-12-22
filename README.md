# @the-seeker/madefeed

[MadeFeed](https://madefeed.dev) 토큰 미터예요. 이 컴퓨터에서 AI 코딩 도구로 쓴 토큰 합계를 읽어 MadeFeed 계정에 올려요. 올린 토큰만큼 제품에 투표할 표가 생겨요.

## 쓰는 법

```sh
npx @the-seeker/madefeed@latest
```

처음 실행하면 브라우저에서 기기를 연결하고, 이어서 사용량을 올려요. Node.js 22.15 이상이 필요해요.

한 컴퓨터는 한 번에 한 계정에만 연결할 수 있어요. 계정을 바꾸려면 이전 계정에서 먼저 `npx @the-seeker/madefeed@latest logout`으로 연결을 끊은 뒤 새 계정에 연결해 주세요. 새 연결에는 0.5.0 이상이 필요해요.

첫 연결에서는 `--days`와 관계없이 오늘 포함 지난 30일(KST)의 사용량을 올려요. 연결 전 기록 합산은 **계정당 한 번**이에요. 다시 연결해도 이미 합산한 과거 기록은 중복으로 더하지 않아요. 같은 서버에 다시 로그인하면 새 토큰을 받은 뒤 이전 기기 연결부터 해제해요. 이전 버전에서 연결한 기기도 다음 실제 전송(예약 전송 포함)에서 30일 합산을 한 번 시도해요. 서버가 합산을 마감했어도 이후에는 평소 기간으로 전송해요. `--dry-run`은 네트워크 요청 없이 지정한 `--days` 기간만 보여주며, 첫 합산 상태를 바꾸지 않아요.

전송 결과에는 제외한 기록 수(있을 때), 지난 사용량 합산 여부, 남은 **누적 표**가 표시돼요. 누적 표는 쓰기 전까지 남아 있는 투표 잔액이에요. 예전 서버가 잔액을 보내지 않으면 표시하지 않아요.

0.6.0부터 Codex가 7일이 지난 세션을 압축한 기록도 읽어요. 이전 버전에서는 약 일주일보다 오래된 Codex 사용량이 빠졌어요. 기존 기기는 다음 전송에서 지난 30일을 한 번 다시 합산하며 기존 값보다 줄이지 않아요. 자동 전송은 새 버전을 자동으로 받지 않으므로 `npx @the-seeker/madefeed@latest`를 한 번 실행해 복사본을 갱신하고 재합산해 주세요. Node.js가 22.15 미만이면 재합산을 미루므로 Node.js를 올린 뒤 다시 실행해요. 최초 합산 뒤 연결을 끊고 다시 연결했다면 이전 기록은 그대로 남아요.

0.9.0부터 Grok Build 사용량을 읽고 전송마다 CLI 버전을 보내요. 자동 전송은 새 버전을 받지 않으므로 `npx @the-seeker/madefeed@latest`를 한 번 실행해 주세요. 그 실행이 최근 14일의 Grok Build 사용량을 함께 올리고 자동 전송 복사본도 새 버전으로 바꿔요. 웹의 토큰 미터 기기 목록과 설정 > API 키·MCP가 예전 버전을 쓰는 기기를 알려 줘요.

`login --json`은 연결과 전송을 마친 뒤 표준 출력에 JSON 객체 하나만 출력해요. 예: `{"loggedIn":true,"accepted":12,"ignored":0,"backfill":"applied","weekTokens":3000000,"votesGranted":3,"bankVotes":3}`. 연결 안내는 표준 오류로 나가요. `upload --json`은 `loggedIn` 없이 같은 전송 결과를 출력해요. 예전 서버에서는 `ignored`는 `0`, `backfill`은 `null`이고 `bankVotes`는 생략돼요.

| 명령 | 하는 일 |
| --- | --- |
| `npx @the-seeker/madefeed@latest` 또는 `npx @the-seeker/madefeed@latest upload` | 연결이 없으면 연결하고, 사용량을 올려요. |
| `npx @the-seeker/madefeed@latest login` | 기기를 연결하고 지난 30일 사용량을 올려요. |
| `npx @the-seeker/madefeed@latest status` | 연결과 자동 전송 상태를 보여줘요. |
| `npx @the-seeker/madefeed@latest auto [status]` | 자동 전송 상태를 보여줘요. `--json`도 지원해요. |
| `npx @the-seeker/madefeed@latest auto on` | 연결된 기기의 자동 전송을 켜요. |
| `npx @the-seeker/madefeed@latest auto off` | 자동 전송을 끄고 실행 파일 복사본과 로그를 지워요. 기기 연결은 유지해요. |
| `npx @the-seeker/madefeed@latest logout` | 서버의 기기 연결을 끊고 이 컴퓨터의 연결 정보와 자동 전송을 지워요. |

| 옵션 | 뜻 |
| --- | --- |
| `--dry-run` | 아무것도 보내지 않고 모델 제공사 열과 토큰 구성을 포함한 보낼 내용을 보여줘요. |
| `--days N` | 오늘을 포함해 며칠 치를 셀지 정해요. 기본 14, 최대 35예요. |
| `--json` | 결과를 JSON으로만 출력해요. |
| `--url URL` | 서버 주소예요. 기본은 `https://madefeed.dev`예요. |
| `--no-auto` | 이번 실행에서만 자동 전송 등록·갱신을 건너뛰어요. |

0.11.0은 T3 Code와 Orca를 통해 실행한 기록을 기존 도구의 사용량에 합산해요. 이어서 쓴 Gemini CLI 세션에서 같은 메시지를 두 번 세지 않아요. 기존 기기도 다음 실제 전송에서 지난 30일을 한 번 다시 합산해요(revision 6). 자동 전송은 새 버전을 자동으로 받지 않으므로 `npx @the-seeker/madefeed@latest`를 한 번 실행해 재합산하고 복사본도 갱신해 주세요.

0.12.0부터 Orca, T3 Code, CCS, Claude Code Router, cmux, Agent Orchestrator, Cockpit Tools를 거친 사용량은 확인할 수 있으면 런처 이름으로 표시해요. 다섯 런처(CCS부터 Cockpit Tools까지)의 별도 home도 처음으로 읽어요. 재합산 revision은 6 그대로라 이미 재합산을 마쳤다면 일반 조회 기간만 다시 올려요. 최신 CLI를 한 번 실행해 자동 전송 복사본을 갱신해 주세요.

0.13.0부터 Codex 우선 처리(priority)와 Claude Code 빠른 모드 사용량은 모델 이름 뒤에 `-fast`를 붙여 따로 올려요.

0.14.0은 도구 9종과 Grok Build v2 기록을 추가로 읽어요. `npx @the-seeker/madefeed@latest`를 한 번 실행하면 자동 전송 복사본도 갱신해요. 이미 revision 6을 마친 기기는 지난 30일을 다시 합산하지 않고 일반 조회 기간(기본 14일, `--days`로 최대 35일)만 읽어요.

0.15.0부터 Codex, Claude Code, OpenCode, Antigravity 기록에 남은 추론 강도(effort)별 토큰 수도 올려요. 단계는 `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`이고, 강도가 없거나 이 목록에 없는 호출은 합계에만 들어가요. Claude Code는 2.1.212부터 강도를 기록해요. 모델 이름과 토큰 합계를 세는 방식은 그대로예요. 재합산 revision도 6 그대로라 이미 재합산을 마친 기기는 일반 조회 기간(기본 14일, `--days`로 최대 35일)만 다시 올려요. `npx @the-seeker/madefeed@latest`를 한 번 실행하면 자동 전송 복사본도 갱신해요.

0.10.0은 Amp, Droid, Codebuff, Cline, Kimi CLI, Qwen Code, Goose, Kilo Code, ZCode, OpenClaw, Copilot CLI, DeepSeek Harness를 추가해요. 기록된 제공사가 없으면 모델 이름으로 GLM·DeepSeek·Qwen·Kimi·Muse 등의 제공사를 추정해요. 기존 기기도 지난 30일을 한 번 다시 합산해요(revision 5). 새 도구 중 하나라도 읽지 못하면 revision 4까지만 완료해 나중에 다시 시도할 수 있어요. `npx @the-seeker/madefeed@latest`를 한 번 실행해 재합산하고 자동 전송 복사본도 갱신해 주세요.

## 자동 전송

기기를 연결하면 한 시간마다 최근 3일의 사용량을 자동으로 올려요. 이전 버전에서 연결했다면 다음 `npx @the-seeker/madefeed@latest upload` 실행 때 등록해요. 터미널을 계속 열어 둘 필요가 없어요.

- macOS: `~/Library/LaunchAgents/dev.madefeed.meter.plist`를 launchd에 등록해요. macOS가 **“백그라운드 항목이 추가됨”** 알림을 보여줄 수 있어요.
- Linux: `~/.config/systemd/user/madefeed-meter.service`와 `madefeed-meter.timer`를 등록해요. 사용자 systemd를 사용할 수 없으면 crontab의 `# madefeed-meter` 줄로 실행해요.
- Windows: 작업 스케줄러의 `MadeFeed Meter` 작업과 `~/.config/madefeed/agent/run.cmd`를 등록해요. Windows 경로에서는 `\` 구분자를 사용해요.

실행 파일은 `~/.config/madefeed/agent/cli.mjs`에 복사해 두고 Node.js로 실행해요. 매시간 npx나 npm에 접속하지 않아요. 자동 전송이 켜진 상태에서 `npx @the-seeker/madefeed@latest login` 또는 `npx @the-seeker/madefeed@latest upload`를 실행하면 복사본도 갱신해요. `npx @the-seeker/madefeed@latest status`와 `npx @the-seeker/madefeed@latest auto status`는 조회만 해요. 로그는 `~/.config/madefeed/auto.log`에 남기고, 256 KB를 넘으면 다음 예약 실행 시작 때 마지막 200줄만 남겨요. 토큰과 전송 본문은 로그에 남기지 않아요.

`npx @the-seeker/madefeed@latest auto off`로 끄고, `npx @the-seeker/madefeed@latest auto on`으로 다시 켤 수 있어요. `--no-auto` 또는 `MADEFEED_NO_AUTO=1`은 이번 실행의 등록·갱신만 건너뛰며, 이미 등록한 작업을 끄지는 않아요. `--dry-run`도 등록하지 않아요. 예약 실행에는 `--scheduled`가 붙고, 연결 정보가 없으면 로그인 없이 건너뛰어요. 등록에 실패해도 `npx @the-seeker/madefeed@latest upload`로 직접 올릴 수 있어요.

설치할 때 설정한 `OPENCODE_DATA_DIR`, `XDG_DATA_HOME`, `GEMINI_DATA_DIR`, `MADEFEED_URL`, `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `PI_CODING_AGENT_DIR`, `PI_CODING_AGENT_SESSION_DIR`, `OMO_CODING_AGENT_DIR`, `OMO_CODING_AGENT_SESSION_DIR`, `ANTIGRAVITY_DATA_DIR`, `HERMES_HOME`, `GROK_HOME`, `AMP_DATA_DIR`, `DROID_SESSIONS_DIR`, `CODEBUFF_DATA_DIR`, `CLINE_DATA_DIR`, `XDG_CONFIG_HOME`, `GOOSE_PATH_ROOT`, `OPENCLAW_DIR`, `KILO_DATA_DIR`, `KIMI_DATA_DIR`, `QWEN_DATA_DIR`, `COPILOT_HOME`, `ZCODE_HOME`, `DSH_HOME`, `ORCA_USER_DATA_PATH`, `T3CODE_HOME`은 예약 작업에도 전달해요.

0.14.0부터 `GJC_CODING_AGENT_DIR`, `GJC_CONFIG_DIR`, `PI_CONFIG_DIR`, `KIMCHI_CODING_AGENT_DIR`, `MIMOCODE_DATA_DIR`, `JUNIE_HOME`, `VIBE_HOME`, `ROO_DATA_DIR`, `ASIDE_HOME`, `DEVIN_CLI_HOME`, `APPDATA`도 예약 작업에 전달해요.

## 연결 끊기와 정리

`npx @the-seeker/madefeed@latest logout`은 저장된 서버에 기기 연결 해제를 요청하고, agent 디렉터리·`auto.log`·`cli.json`을 지운 뒤 스케줄을 해제해요. 비어 있는 `~/.config/madefeed` 디렉터리도 지워요. 다른 설정 파일과 `~/.config`는 건드리지 않아요. 올린 사용량은 계정에 그대로 남아요. 서버에 닿지 못해도 로컬 정리는 진행하고, 웹에서 연결을 끊을 주소를 알려줘요.

웹에서 기기 연결을 끊거나 계정을 지우면 다음 전송에서 HTTP 401 `unauthorized`를 받은 CLI가 같은 정리를 스스로 해요. 예약 실행은 안내 한 줄을 남기고 정상 종료하며, 직접 실행한 전송은 다시 연결하라는 오류를 보여줘요. 사용량이 0건이어도 요청을 한 번 보내 연결 상태를 확인해요. 이 자가 정리는 0.3.0 이상 복사본에서 동작하므로, 이전 버전은 `npx @the-seeker/madefeed@latest`를 한 번 실행해 갱신해 주세요.

## 보내는 것과 보내지 않는 것

- 보내는 것: 기기 이름, CLI 버전, 컴퓨터 식별값의 SHA-256 해시, 날짜, 도구 이름, 모델 이름, 모델 제공사(예: anthropic, openai) 이름, 토큰 수와 입력·출력·캐시 읽기·캐시 쓰기·추론 구성, 추론 강도(effort)별 토큰 수. 제공사는 기록된 값을 쓰거나 도구와 모델 이름으로 추정하며, 알 수 없으면 `unknown`이에요. 구성과 추론 강도는 기록에서 알 수 있는 값만 보내요.
- 보내지 않는 것: 프롬프트, 대화 내용, 코드, 파일 이름과 경로

컴퓨터 식별값은 macOS의 IOPlatformUUID, Linux의 machine-id, Windows의 MachineGuid를 읽고 `madefeed-meter:v1:` 접두어를 붙여 해시해요. 원본 식별값은 출력·전송·저장하지 않아요. 식별값을 읽지 못하면 새 연결은 중단하지만, 이미 연결된 기기는 해시 없이 사용량을 올릴 수 있어요.

`--dry-run`은 컴퓨터 식별값을 읽거나 네트워크에 접속하지 않고, 기기 이름과 사용량을 보여줘요. 표에 모델 제공사 열이 나오고 JSON에서 토큰 구성과 추론 강도별 토큰 수(`efforts`)를 확인할 수 있어요. 실제 연결·전송 때에는 컴퓨터 식별값 해시가 추가돼요.

## 읽는 곳

0.14.0부터 Muse Code, Gajae Code, Kimchi Coding, MiMo Code, Junie, Mistral Vibe, Roo Code, Aside, Devin CLI를 더해 총 31개 도구를 읽어요. Muse Code는 자체 로컬 세션을 읽어요. Mistral Vibe는 세션 시작일에 사용량을 합산해요. Aside와 Devin CLI는 로컬 데이터베이스와 세션 로그에서 같은 응답이나 요청으로 확인한 기록을 한 번만 세요.

Grok Build v2는 `~/.grok/agent-host/sessions/<id>/usage.json`의 턴별 사용량을 읽어요. 아래 기존 형식과 같은 턴을 확인하면 v2만 세고 기존 형식에만 있는 턴도 포함해요. `GROK_HOME`은 두 형식 모두에 적용돼요.

Claude Code, Codex, OpenCode, Gemini CLI, Pi, oh-my-pi, OmO, Antigravity, Hermes, Grok Build, Amp, Droid, Codebuff, Cline, Kimi CLI, Qwen Code, Goose, Kilo Code, ZCode, OpenClaw, Copilot CLI, DeepSeek Harness의 로컬 사용 기록을 읽기 전용으로 읽어요. Antigravity는 CLI와 IDE의 대화 기록 데이터베이스(`.db`)를 읽고, 암호화된 `.pb` 파일은 읽지 않아요. Antigravity 안에서 쓴 Gemini 모델 사용량은 Antigravity로 세요. CLI 형식은 공개되지 않아 바뀌면 읽을 수 없는 값을 추측해 세지 않아요. Hermes는 `~/.hermes/state.db`와 프로필의 `state.db`에서 모델별 토큰 기록을 읽어요. 여러 날에 걸친 세션은 같은 폴더의 `logs/agent.log` 호출 기록으로 날짜를 나눠요. 호출 기록이 없으면 처음 쓴 날짜로 세고, 기록이 일부만 남아 날짜를 알 수 없는 사용량은 세지 않아요. Grok Build는 `~/.grok/sessions` 아래 `updates.jsonl`을 읽으며, `GROK_HOME`으로 루트를 바꿀 수 있어요. Cursor는 아직 지원하지 않아요.

같은 기록은 한 번만 세요. 런처를 판별할 수 없으면 기본 도구로 표시해요. T3 Code의 Gemini(Antigravity) 사용량은 T3 프로필이나 턴 기록으로 확인해요. Orca에서 실행한 Gemini CLI와 Pi는 기본 도구로 남아요. 런처 데이터 위치는 `ORCA_USER_DATA_PATH`, `T3CODE_HOME`, `CCS_DIR`, `CCS_HOME`, `AO_DATA_DIR`, `COCKPIT_TOOLS_DATA_DIR`로 지정할 수 있으며, 설치할 때 설정하면 예약 작업에도 전달해요. SSH로 접속한 원격 서버, WSL, 샌드박스 VM(예: OrcaBot)에서 실행한 에이전트의 사용량을 세려면 그 환경에서 CLI를 실행해야 해요. T3 Code의 Cursor(Grok Build SDK)·fx·Kiro·Muse 드라이버, 전용 리더가 없는 범용 ACP 에이전트, `~/.orca`에 세션을 저장하는 별도의 코딩 에이전트는 집계하지 않아요.

Droid와 Goose는 세션 전체를 한 날짜로 세요. Goose는 캐시 구분을 알 수 없어 입력·출력만 보내요. Copilot CLI는 `session-state`의 사용량과 종료 기록만 읽고 OTel은 중복 집계 방지를 위해 읽지 않아요. 따라서 일부 사용량은 빠질 수 있어요.

CLI는 실행 중인 운영체제의 홈을 읽어요. 도구를 WSL에서 실행한다면 CLI도 WSL에서 실행해요. Windows에서 `CODEX_HOME`이나 `CLAUDE_CONFIG_DIR`에 `\\wsl.localhost\Ubuntu\home\me\.codex` 같은 UNC 경로를 쉼표로 구분해 추가할 수 있지만 WSL을 자동으로 찾지는 않아요.

## 개발

이 저장소는 MadeFeed 모노레포의 `packages/cli`를 내보낸 저장소예요. 개발하려면 Node.js 22.15 이상과 pnpm이 필요해요.

```sh
pnpm install
pnpm test
pnpm typecheck
pnpm build
```

설치할 때 pnpm이 esbuild의 빌드 스크립트를 건너뛰었다고 알려줘도 괜찮아요.

코드는 MadeFeed 모노레포에서 수정한 뒤 이 저장소로 내보내요.

## 라이선스

MIT 라이선스예요. 전문은 `LICENSE` 파일에 있어요.
