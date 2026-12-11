## Kết quả đo độ trễ bất đồng bộ `@AI` (hybrid / warm)

- **Thời điểm đo (UTC):** `2026-12-11T07:48:12.750661Z` → `2026-12-11T07:48:31.828263Z`
- **Commit / Nhánh:** `a1d6b9b` (`feat/t15-12-async-ai-latency`)
- **Endpoint:** `http://127.0.0.1:8080`
- **Cấu hình:** `AI_ENGINE=hybrid`, `AI_TIMEOUT_SECONDS=75`, `OLLAMA_MODEL=qwen2.5:3b`, `OLLAMA_TIMEOUT=60`
- **Tham số đo:** `runs_per_case=3`, `cases=resolved,clarify,no_action`, `poll_interval=0.2s`, `wait_timeout=90.0s`
- **Tổng kết trạng thái:** `9/9` `completed`, `0` `failed`, `0` `timeout`, `9/9` khớp `outcome` kỳ vọng.
- **Phát hiện fallback từ log AI:** `False`.

### Thống kê tổng hợp (ms)

| Giai đoạn đo | Số lượt | Min (ms) | Avg (ms) | P95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| (a) Nhận `202 Accepted` (`acceptMs`) | 9 | 18.43 | 23.30 | 37.57 | 47.05 |
| (b1) Từ `202` tới kết thúc (`postAcceptMs`) | 9 | 1123.37 | 2003.89 | 3158.59 | 3271.78 |
| (b2) Tổng thời gian chờ (`totalMs`) | 9 | 1141.80 | 2027.19 | 3178.08 | 3291.60 |

### Chi tiết từng lượt

| Lượt | Kịch bản | Trạng thái | Outcome | `acceptMs` | `postAcceptMs` | `totalMs` | Số lần poll | `errorCode` |
| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| 1 | `resolved` | `completed` | `scheduled` | 19.82 | 3271.78 | 3291.60 | 15 | `-` |
| 2 | `clarify` | `completed` | `needs_clarification` | 20.09 | 1600.09 | 1620.17 | 8 | `-` |
| 3 | `no_action` | `completed` | `no_action` | 20.89 | 1185.49 | 1206.38 | 6 | `-` |
| 4 | `resolved` | `completed` | `scheduled` | 18.99 | 2988.81 | 3007.80 | 14 | `-` |
| 5 | `clarify` | `completed` | `needs_clarification` | 47.05 | 1859.22 | 1906.27 | 9 | `-` |
| 6 | `no_action` | `completed` | `no_action` | 19.99 | 1185.92 | 1205.91 | 6 | `-` |
| 7 | `resolved` | `completed` | `scheduled` | 21.14 | 2971.75 | 2992.89 | 14 | `-` |
| 8 | `clarify` | `completed` | `needs_clarification` | 23.34 | 1848.58 | 1871.92 | 9 | `-` |
| 9 | `no_action` | `completed` | `no_action` | 18.43 | 1123.37 | 1141.80 | 6 | `-` |
