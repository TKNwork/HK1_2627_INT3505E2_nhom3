## Kết quả đo độ trễ bất đồng bộ `@AI` (hybrid / cold)

- **Thời điểm đo (UTC):** `2026-12-11T07:47:32.158056Z` → `2026-12-11T07:47:48.882685Z`
- **Commit / Nhánh:** `a1d6b9b` (`feat/t15-12-async-ai-latency`)
- **Endpoint:** `http://127.0.0.1:8080`
- **Cấu hình:** `AI_ENGINE=hybrid`, `AI_TIMEOUT_SECONDS=75`, `OLLAMA_MODEL=qwen2.5:3b`, `OLLAMA_TIMEOUT=60`
- **Tham số đo:** `runs_per_case=1`, `cases=resolved,clarify,no_action`, `poll_interval=0.2s`, `wait_timeout=90.0s`
- **Tổng kết trạng thái:** `3/3` `completed`, `0` `failed`, `0` `timeout`, `3/3` khớp `outcome` kỳ vọng.
- **Phát hiện fallback từ log AI:** `False`.

### Thống kê tổng hợp (ms)

| Giai đoạn đo | Số lượt | Min (ms) | Avg (ms) | P95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| (a) Nhận `202 Accepted` (`acceptMs`) | 3 | 20.48 | 21.19 | 21.69 | 21.73 |
| (b1) Từ `202` tới kết thúc (`postAcceptMs`) | 3 | 1159.09 | 5442.27 | 12366.64 | 13562.34 |
| (b2) Tổng thời gian chờ (`totalMs`) | 3 | 1180.82 | 5463.46 | 12387.22 | 13582.83 |

### Chi tiết từng lượt

| Lượt | Kịch bản | Trạng thái | Outcome | `acceptMs` | `postAcceptMs` | `totalMs` | Số lần poll | `errorCode` |
| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| 1 | `resolved` | `completed` | `scheduled` | 20.48 | 13562.34 | 13582.83 | 60 | `-` |
| 2 | `clarify` | `completed` | `needs_clarification` | 21.35 | 1605.37 | 1626.72 | 8 | `-` |
| 3 | `no_action` | `completed` | `no_action` | 21.73 | 1159.09 | 1180.82 | 6 | `-` |
