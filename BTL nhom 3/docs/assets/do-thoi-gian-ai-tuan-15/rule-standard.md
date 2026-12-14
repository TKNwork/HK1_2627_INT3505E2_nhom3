## Kết quả đo độ trễ bất đồng bộ `@AI` (rule / standard)

- **Thời điểm đo (UTC):** `2026-12-13T08:41:16.689435Z` → `2026-12-13T08:41:20.639458Z`
- **Commit / Nhánh:** `65449f7` (`feat/t15-12-async-ai-latency`)
- **Endpoint:** `http://127.0.0.1:8080`
- **Cấu hình:** `AI_ENGINE=rule`, `AI_TIMEOUT_SECONDS=15`, `OLLAMA_MODEL=qwen2.5:3b`, `OLLAMA_TIMEOUT=60`
- **Tham số đo:** `runs_per_case=5`, `cases=resolved,clarify,no_action`, `poll_interval=0.1s`, `wait_timeout=30.0s`
- **Tổng kết trạng thái:** `15/15` `completed`, `0` `failed`, `0` `timeout`, `15/15` khớp `outcome` kỳ vọng.
- **Phát hiện fallback từ log AI:** `False`.

### Thống kê tổng hợp (ms)

| Giai đoạn đo | Số lượt | Min (ms) | Avg (ms) | P95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| (a) Nhận `202 Accepted` (`acceptMs`) | 15 | 17.13 | 25.33 | 38.73 | 38.84 |
| (b1) Từ `202` tới kết thúc (`postAcceptMs`) | 15 | 39.78 | 143.37 | 162.66 | 173.76 |
| (b2) Tổng thời gian chờ (`totalMs`) | 15 | 58.08 | 168.69 | 195.36 | 205.78 |

### Chi tiết từng lượt

| Lượt | Kịch bản | Trạng thái | Outcome | `acceptMs` | `postAcceptMs` | `totalMs` | Số lần poll | `errorCode` |
| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| 1 | `resolved` | `completed` | `scheduled` | 29.50 | 153.74 | 183.24 | 2 | `-` |
| 2 | `clarify` | `completed` | `needs_clarification` | 18.30 | 39.78 | 58.08 | 1 | `-` |
| 3 | `no_action` | `completed` | `no_action` | 18.09 | 144.56 | 162.64 | 2 | `-` |
| 4 | `resolved` | `completed` | `scheduled` | 38.68 | 151.13 | 189.81 | 2 | `-` |
| 5 | `clarify` | `completed` | `needs_clarification` | 30.54 | 152.20 | 182.73 | 2 | `-` |
| 6 | `no_action` | `completed` | `no_action` | 17.13 | 144.35 | 161.48 | 2 | `-` |
| 7 | `resolved` | `completed` | `scheduled` | 32.92 | 141.33 | 174.24 | 2 | `-` |
| 8 | `clarify` | `completed` | `needs_clarification` | 28.48 | 147.97 | 176.45 | 2 | `-` |
| 9 | `no_action` | `completed` | `no_action` | 38.84 | 152.05 | 190.89 | 2 | `-` |
| 10 | `resolved` | `completed` | `scheduled` | 18.53 | 150.29 | 168.82 | 2 | `-` |
| 11 | `clarify` | `completed` | `needs_clarification` | 17.91 | 144.46 | 162.36 | 2 | `-` |
| 12 | `no_action` | `completed` | `no_action` | 22.57 | 157.91 | 180.48 | 2 | `-` |
| 13 | `resolved` | `completed` | `scheduled` | 17.30 | 148.70 | 166.00 | 2 | `-` |
| 14 | `clarify` | `completed` | `needs_clarification` | 19.11 | 148.28 | 167.39 | 2 | `-` |
| 15 | `no_action` | `completed` | `no_action` | 32.02 | 173.76 | 205.78 | 2 | `-` |
