## Kết quả đo độ trễ bất đồng bộ `@AI` (rule / standard)

- **Thời điểm đo (UTC):** `2026-12-11T07:46:38.063051Z` → `2026-12-11T07:46:42.109602Z`
- **Commit / Nhánh:** `a1d6b9b` (`feat/t15-12-async-ai-latency`)
- **Endpoint:** `http://127.0.0.1:8080`
- **Cấu hình:** `AI_ENGINE=rule`, `AI_TIMEOUT_SECONDS=15`, `OLLAMA_MODEL=qwen2.5:3b`, `OLLAMA_TIMEOUT=60`
- **Tham số đo:** `runs_per_case=5`, `cases=resolved,clarify,no_action`, `poll_interval=0.1s`, `wait_timeout=30.0s`
- **Tổng kết trạng thái:** `15/15` `completed`, `0` `failed`, `0` `timeout`, `15/15` khớp `outcome` kỳ vọng.
- **Phát hiện fallback từ log AI:** `False`.

### Thống kê tổng hợp (ms)

| Giai đoạn đo | Số lượt | Min (ms) | Avg (ms) | P95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| (a) Nhận `202 Accepted` (`acceptMs`) | 15 | 19.29 | 21.63 | 24.72 | 30.40 |
| (b1) Từ `202` tới kết thúc (`postAcceptMs`) | 15 | 135.51 | 148.55 | 166.36 | 177.60 |
| (b2) Tổng thời gian chờ (`totalMs`) | 15 | 155.48 | 170.18 | 188.29 | 199.90 |

### Chi tiết từng lượt

| Lượt | Kịch bản | Trạng thái | Outcome | `acceptMs` | `postAcceptMs` | `totalMs` | Số lần poll | `errorCode` |
| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| 1 | `resolved` | `completed` | `scheduled` | 22.29 | 177.60 | 199.90 | 2 | `-` |
| 2 | `clarify` | `completed` | `needs_clarification` | 19.97 | 135.51 | 155.48 | 2 | `-` |
| 3 | `no_action` | `completed` | `no_action` | 20.98 | 136.16 | 157.14 | 2 | `-` |
| 4 | `resolved` | `completed` | `scheduled` | 19.29 | 136.47 | 155.76 | 2 | `-` |
| 5 | `clarify` | `completed` | `needs_clarification` | 21.37 | 158.33 | 179.70 | 2 | `-` |
| 6 | `no_action` | `completed` | `no_action` | 20.95 | 144.46 | 165.41 | 2 | `-` |
| 7 | `resolved` | `completed` | `scheduled` | 20.76 | 152.93 | 173.68 | 2 | `-` |
| 8 | `clarify` | `completed` | `needs_clarification` | 20.71 | 152.81 | 173.52 | 2 | `-` |
| 9 | `no_action` | `completed` | `no_action` | 21.76 | 161.55 | 183.31 | 2 | `-` |
| 10 | `resolved` | `completed` | `scheduled` | 20.66 | 139.34 | 160.01 | 2 | `-` |
| 11 | `clarify` | `completed` | `needs_clarification` | 21.11 | 136.73 | 157.84 | 2 | `-` |
| 12 | `no_action` | `completed` | `no_action` | 30.40 | 138.95 | 169.35 | 2 | `-` |
| 13 | `resolved` | `completed` | `scheduled` | 21.87 | 153.21 | 175.08 | 2 | `-` |
| 14 | `clarify` | `completed` | `needs_clarification` | 21.15 | 151.71 | 172.87 | 2 | `-` |
| 15 | `no_action` | `completed` | `no_action` | 21.16 | 152.44 | 173.60 | 2 | `-` |
