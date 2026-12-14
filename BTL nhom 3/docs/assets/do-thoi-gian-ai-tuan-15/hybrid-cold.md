## Kết quả đo độ trễ bất đồng bộ `@AI` (hybrid / cold)

- **Thời điểm đo (UTC):** `2026-12-13T08:41:38.383975Z` → `2026-12-13T08:43:18.533961Z`
- **Commit / Nhánh:** `65449f7` (`feat/t15-12-async-ai-latency`)
- **Endpoint:** `http://127.0.0.1:8080`
- **Cấu hình:** `AI_ENGINE=hybrid`, `AI_TIMEOUT_SECONDS=75`, `OLLAMA_MODEL=qwen2.5:3b`, `OLLAMA_TIMEOUT=60`
- **Tham số đo:** `runs_per_case=1`, `cases=resolved,clarify,no_action`, `poll_interval=0.2s`, `wait_timeout=90.0s`
- **Tổng kết trạng thái:** `3/3` `completed`, `0` `failed`, `0` `timeout`, `3/3` khớp `outcome` kỳ vọng.
- **Phát hiện fallback từ log AI:** `True`.

### Thống kê tổng hợp (ms)

| Giai đoạn đo | Số lượt | Min (ms) | Avg (ms) | P95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| (a) Nhận `202 Accepted` (`acceptMs`) | 3 | 19.06 | 22.78 | 26.34 | 26.77 |
| (b1) Từ `202` tới kết thúc (`postAcceptMs`) | 3 | 1204.20 | 33270.20 | 58105.99 | 60306.69 |
| (b2) Tổng thời gian chờ (`totalMs`) | 3 | 1223.26 | 33292.98 | 58132.33 | 60333.45 |

### Chi tiết từng lượt

| Lượt | Kịch bản | Trạng thái | Outcome | `acceptMs` | `postAcceptMs` | `totalMs` | Số lần poll | `errorCode` |
| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| 1 | `resolved` | `completed` | `scheduled` | 26.77 | 60306.69 | 60333.45 | 261 | `-` |
| 2 | `clarify` | `completed` | `needs_clarification` | 22.52 | 38299.72 | 38322.24 | 166 | `-` |
| 3 | `no_action` | `completed` | `no_action` | 19.06 | 1204.20 | 1223.26 | 6 | `-` |
