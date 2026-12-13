## Kết quả đo độ trễ bất đồng bộ `@AI` (hybrid / warm)

- **Thời điểm đo (UTC):** `2026-12-13T08:43:19.160209Z` → `2026-12-13T08:43:37.104682Z`
- **Commit / Nhánh:** `65449f7` (`feat/t15-12-async-ai-latency`)
- **Endpoint:** `http://127.0.0.1:8080`
- **Cấu hình:** `AI_ENGINE=hybrid`, `AI_TIMEOUT_SECONDS=75`, `OLLAMA_MODEL=qwen2.5:3b`, `OLLAMA_TIMEOUT=60`
- **Tham số đo:** `runs_per_case=3`, `cases=resolved,clarify,no_action`, `poll_interval=0.2s`, `wait_timeout=90.0s`
- **Tổng kết trạng thái:** `9/9` `completed`, `0` `failed`, `0` `timeout`, `9/9` khớp `outcome` kỳ vọng.
- **Phát hiện fallback từ log AI:** `False`.

### Thống kê tổng hợp (ms)

| Giai đoạn đo | Số lượt | Min (ms) | Avg (ms) | P95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| (a) Nhận `202 Accepted` (`acceptMs`) | 9 | 18.22 | 20.69 | 27.27 | 32.21 |
| (b1) Từ `202` tới kết thúc (`postAcceptMs`) | 9 | 1165.31 | 1889.04 | 2919.99 | 3010.49 |
| (b2) Tổng thời gian chờ (`totalMs`) | 9 | 1183.56 | 1909.73 | 2944.76 | 3030.31 |

### Chi tiết từng lượt

| Lượt | Kịch bản | Trạng thái | Outcome | `acceptMs` | `postAcceptMs` | `totalMs` | Số lần poll | `errorCode` |
| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| 1 | `resolved` | `completed` | `scheduled` | 32.21 | 2784.23 | 2816.44 | 13 | `-` |
| 2 | `clarify` | `completed` | `needs_clarification` | 18.69 | 1639.70 | 1658.39 | 8 | `-` |
| 3 | `no_action` | `completed` | `no_action` | 18.22 | 1165.34 | 1183.56 | 6 | `-` |
| 4 | `resolved` | `completed` | `scheduled` | 19.75 | 2782.03 | 2801.77 | 13 | `-` |
| 5 | `clarify` | `completed` | `needs_clarification` | 19.86 | 1624.79 | 1644.65 | 8 | `-` |
| 6 | `no_action` | `completed` | `no_action` | 18.90 | 1165.31 | 1184.21 | 6 | `-` |
| 7 | `resolved` | `completed` | `scheduled` | 19.82 | 3010.49 | 3030.31 | 14 | `-` |
| 8 | `clarify` | `completed` | `needs_clarification` | 19.09 | 1637.50 | 1656.59 | 8 | `-` |
| 9 | `no_action` | `completed` | `no_action` | 19.67 | 1191.94 | 1211.61 | 6 | `-` |
