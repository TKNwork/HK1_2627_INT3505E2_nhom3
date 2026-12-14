# Đo thời gian xử lý bất đồng bộ của `@AI` (T15-12 · Issue #105)

> **Mốc đo chính thức:** Số liệu dưới đây là **kết quả đo thật end-to-end (Gateway → Core → AI → Ollama)** trên bản ứng viên do Issue `#103` chốt: SHA `5c37de35ecf84b56dde156d99fdc5b6adf0550fd`. Mã nguồn chạy của Core, AI, Gateway và `compose.yaml` trên nhánh đo không khác mốc này (chỉ thêm file benchmark của #105).

## 1. Phạm vi và chỉ số đo

Đo thời gian người dùng thực tế chờ từ lúc gửi yêu cầu kích hoạt phân tích `@AI` qua Gateway (`POST /api/v1/groups/{groupId}/analysis-runs`) đến khi nhận được trạng thái kết thúc (`completed` / `failed`) khi poll theo header `Location` (`GET /api/v1/groups/{groupId}/analysis-runs/{runId}`):

- **(a) Thời gian nhận `202 Accepted` (`acceptMs`):** Từ lúc client gửi `POST .../analysis-runs` tới khi Gateway trả về `202 Accepted` kèm header `Location`.
- **(b1) Thời gian xử lý nền sau `202` (`postAcceptMs`):** Từ lúc nhận `202 Accepted` tới khi `GET <Location>` trả về trạng thái kết thúc (`completed` hoặc `failed`).
- **(b2) Tổng thời gian người dùng chờ (`totalMs`):** `acceptMs + postAcceptMs` (tính từ mốc gửi `POST` tới khi thấy kết quả kết thúc).
- **Bộ kịch bản đo:** 3 hội thoại mẫu chuẩn hóa trong `services/ai/samples/`:
  - `resolved` → kỳ vọng `outcome = scheduled`
  - `clarify` → kỳ vọng `outcome = needs_clarification`
  - `no_action` → kỳ vọng `outcome = no_action`
- **Cơ chế phân biệt lỗi:** Ghi nhận riêng `completed`, `failed`, `timeout` (vượt `--wait-timeout`), `errorCode` và kiểm tra log container AI (`Hybrid LLM fallback`) để phát hiện trường hợp Ollama timeout/lỗi dẫn tới fallback về bộ luật.

## 2. Lệnh chạy 1 bước để tái hiện / lấy số liệu chính thức

Thực hiện từ thư mục `BTL nhom 3/` sau khi đã có file `.env` (chứa `CORE_JWT_SECRET`, không commit lên Git) và Ollama trên host đã tải sẵn model `qwen2.5:3b` (`ollama pull qwen2.5:3b`).

### 2.1. Chế độ `rule` (mặc định: `AI_ENGINE=rule`, `AI_TIMEOUT_SECONDS=15`)

```powershell
$env:PYTHONIOENCODING = 'utf-8'
$env:AI_ENGINE = 'rule'
$env:AI_TIMEOUT_SECONDS = '15'
docker compose up -d --build --wait gateway ai
docker compose exec -T core python -m app.seed
python services/ai/benchmark_async_latency.py `
  --mode rule --phase standard --runs 5 --poll-interval 0.1 --wait-timeout 30 --ai-timeout 15 `
  --collect-docker-logs `
  --output-json docs/assets/do-thoi-gian-ai-tuan-15/rule-standard.json `
  --output-md docs/assets/do-thoi-gian-ai-tuan-15/rule-standard.md `
  --raw-log-dir docs/assets/do-thoi-gian-ai-tuan-15
```

### 2.2. Chuỗi Hybrid bắt đầu khi Qwen chưa nạp

Lệnh dưới đây dừng model một lần rồi chạy ba kịch bản tuần tự. Lượt đầu bắt đầu khi model chưa nạp. Các lượt tiếp theo có thể chạy trong lúc model đang nạp hoặc đã nạp xong. Nhãn pha `cold` áp dụng cho cả chuỗi. Để đo cold riêng từng kịch bản, dừng model và xác nhận `ollama ps` trước mỗi lượt `--cases <kịch-bản> --runs 1`.

```powershell
ollama stop qwen2.5:3b
ollama ps
$env:AI_ENGINE = 'hybrid'
$env:OLLAMA_BASE_URL = 'http://host.docker.internal:11434/v1'
$env:OLLAMA_MODEL = 'qwen2.5:3b'
$env:OLLAMA_TIMEOUT = '60'
$env:AI_TIMEOUT_SECONDS = '75'
docker compose up -d --force-recreate --wait core ai gateway
python services/ai/benchmark_async_latency.py `
  --mode hybrid --phase cold --runs 1 --poll-interval 0.2 --wait-timeout 90 --ai-timeout 75 `
  --collect-docker-logs `
  --output-json docs/assets/do-thoi-gian-ai-tuan-15/hybrid-cold.json `
  --output-md docs/assets/do-thoi-gian-ai-tuan-15/hybrid-cold.md `
  --raw-log-dir docs/assets/do-thoi-gian-ai-tuan-15
```

### 2.3. Chế độ `hybrid` — Các lượt Warm (model đã nạp sẵn trong Ollama)

Chạy ngay sau mục 2.2 khi `ollama ps` hiển thị `qwen2.5:3b` đang nằm trong bộ nhớ:

```powershell
ollama ps
python services/ai/benchmark_async_latency.py `
  --mode hybrid --phase warm --runs 3 --poll-interval 0.2 --wait-timeout 90 --ai-timeout 75 `
  --collect-docker-logs `
  --output-json docs/assets/do-thoi-gian-ai-tuan-15/hybrid-warm.json `
  --output-md docs/assets/do-thoi-gian-ai-tuan-15/hybrid-warm.md `
  --raw-log-dir docs/assets/do-thoi-gian-ai-tuan-15
```

### 2.4. Khôi phục cấu hình mặc định `AI_ENGINE=rule`

```powershell
$env:AI_ENGINE = 'rule'
$env:AI_TIMEOUT_SECONDS = '15'
docker compose up -d --force-recreate --wait core ai gateway
```

---

Benchmark ghi báo cáo JSON và Markdown nếu đã chỉ định đường dẫn. Nếu có lượt không hoàn tất hoặc sai outcome kỳ vọng, lệnh trả mã thoát khác 0 sau khi ghi báo cáo.

## 3. Thông tin môi trường đo

| Hạng mục | Giá trị |
| --- | --- |
| Mốc bản ứng viên (Issue `#103`) | `5c37de35ecf84b56dde156d99fdc5b6adf0550fd` |
| Đối chiếu mã nguồn chạy | `git diff 5c37de3..HEAD -- services/core services/ai gateway compose.yaml` chỉ chứa `services/ai/benchmark_async_latency.py` và `services/ai/tests/test_benchmark_async_latency.py` (file của #105); Core, Gateway và `compose.yaml` không đổi so với mốc ứng viên |
| Commit nhánh đo (`gitCommit` trong JSON) | `65449f7` (nhánh `feat/t15-12-async-ai-latency`, đã merge `origin/main`) |
| Thời điểm đo (UTC) | `2026-12-13T08:41:16Z` – `2026-12-13T08:43:37Z` |
| Phần cứng máy đo | `11th Gen Intel(R) Core(TM) i7-11850H @ 2.50GHz`, RAM `15.3 GB`, Ollama chạy `100% GPU` (`2.2 GB` VRAM, context `4096`) |
| Phiên bản Docker / Ollama | Docker Engine `29.10.1` / Ollama `0.40.22` |
| Môi trường Compose | `docker compose -p ss103 --env-file .env.example`; `CORE_JWT_SECRET` sinh ngẫu nhiên trong phiên; `TELEGRAM_BOT_TOKEN`, `AI_API_KEY` để trống; seed bằng `python -m app.seed` |
| `AI_ENGINE` mặc định / khi đo hybrid | `rule` (mặc định) / `hybrid` (đo đối chiếu) |
| `AI_TIMEOUT_SECONDS` | `15` (`rule`) / `75` (`hybrid`) |
| `OLLAMA_MODEL` | `qwen2.5:3b` (`357c53fb659c`, 1.9 GB) |
| `OLLAMA_TIMEOUT` | `60` |
| Số lượt chạy mỗi kịch bản (`--runs`) | `5` (`rule`, tổng 15 lượt), `1` (`hybrid cold`, tổng 3 lượt), `3` (`hybrid warm`, tổng 9 lượt) |

---

## 4. Bảng tổng hợp thời gian xử lý (`rule` vs `hybrid` cold/warm)

| Chế độ / Pha | Số lượt | `acceptMs` (min / avg / p95 / max) | `postAcceptMs` (min / avg / p95 / max) | `totalMs` (min / avg / p95 / max) | Trạng thái (`completed`/`failed`/`timeout`) | Fallback / Ghi chú |
| --- | ---: | --- | --- | --- | --- | --- |
| `rule` (`standard`) | 15 (5×3) | `17.13 / 25.33 / 38.73 / 38.84` | `39.78 / 143.37 / 162.66 / 173.76` | `58.08 / 168.69 / 195.36 / 205.78` | `15 / 0 / 0` (`15/15` khớp outcome) | Không dùng Ollama (`fallback=False`) |
| `hybrid` (`cold`) | 3 (1×3) | `19.06 / 22.78 / 26.34 / 26.77` | `1204.20 / 33270.20 / 58105.99 / 60306.69` | `1223.26 / 33292.98 / 58132.33 / 60333.45` | `3 / 0 / 0` (`3/3` khớp outcome) | **Có fallback** (`fallback=True`): lượt `resolved` chạm `OLLAMA_TIMEOUT=60s`, log AI ghi `Hybrid LLM fallback: LLMClientError`, kết quả vẫn đúng nhờ bộ luật |
| `hybrid` (`warm`) | 9 (3×3) | `18.22 / 20.69 / 27.27 / 32.21` | `1165.31 / 1889.04 / 2919.99 / 3010.49` | `1183.56 / 1909.73 / 2944.76 / 3030.31` | `9 / 0 / 0` (`9/9` khớp outcome) | Không timeout, không fallback (`fallback=False`) |

### 4.1. Bảng chi tiết từng lượt — `rule` (`standard`, 15 lượt)

Nguồn: [rule-standard.json](assets/do-thoi-gian-ai-tuan-15/rule-standard.json) · [rule-standard.md](assets/do-thoi-gian-ai-tuan-15/rule-standard.md)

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

### 4.2. Bảng chi tiết từng lượt Hybrid

Trung bình 33,29 giây là giá trị của ba lượt trong chuỗi khởi đầu khi model chưa nạp. Chỉ lượt đầu được xác nhận bắt đầu ở trạng thái cold.

Nguồn: [hybrid-cold.json](assets/do-thoi-gian-ai-tuan-15/hybrid-cold.json) · [hybrid-warm.json](assets/do-thoi-gian-ai-tuan-15/hybrid-warm.json)

| Pha | Lượt | Kịch bản | Trạng thái | Outcome | `acceptMs` | `postAcceptMs` | `totalMs` | Số lần poll | `errorCode` |
| --- | ---: | --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| `cold` | 1 | `resolved` | `completed` | `scheduled` | 26.77 | 60306.69 | 60333.45 | 261 | `-` |
| `cold` | 2 | `clarify` | `completed` | `needs_clarification` | 22.52 | 38299.72 | 38322.24 | 166 | `-` |
| `cold` | 3 | `no_action` | `completed` | `no_action` | 19.06 | 1204.20 | 1223.26 | 6 | `-` |
| `warm` | 1 | `resolved` | `completed` | `scheduled` | 32.21 | 2784.23 | 2816.44 | 13 | `-` |
| `warm` | 2 | `clarify` | `completed` | `needs_clarification` | 18.69 | 1639.70 | 1658.39 | 8 | `-` |
| `warm` | 3 | `no_action` | `completed` | `no_action` | 18.22 | 1165.34 | 1183.56 | 6 | `-` |
| `warm` | 4 | `resolved` | `completed` | `scheduled` | 19.75 | 2782.03 | 2801.77 | 13 | `-` |
| `warm` | 5 | `clarify` | `completed` | `needs_clarification` | 19.86 | 1624.79 | 1644.65 | 8 | `-` |
| `warm` | 6 | `no_action` | `completed` | `no_action` | 18.90 | 1165.31 | 1184.21 | 6 | `-` |
| `warm` | 7 | `resolved` | `completed` | `scheduled` | 19.82 | 3010.49 | 3030.31 | 14 | `-` |
| `warm` | 8 | `clarify` | `completed` | `needs_clarification` | 19.09 | 1637.50 | 1656.59 | 8 | `-` |
| `warm` | 9 | `no_action` | `completed` | `no_action` | 19.67 | 1191.94 | 1211.61 | 6 | `-` |

---

## 5. Đối chiếu Cold Start vs Warm, Timeout và Fallback

1. **Độ trễ nhận `202 Accepted` (`acceptMs`) tách khỏi độ trễ AI:**
   - Ở cả 3 pha, `acceptMs` chỉ khoảng **17–39 ms** (trung bình `20.69–25.33 ms`), kể cả khi lượt `hybrid cold` chờ tới ~60 giây. `POST` ghi hàng đợi `analysis_runs` rồi trả `202` + `Location` ngay, Dispatcher nền gọi AI sau nên HTTP đầu vào không bị nghẽn.
2. **Chênh lệch Cold Start vs Warm ở chế độ `hybrid`:**
   - Lượt #1 của pha `cold` (`resolved`, `ollama ps` trống trước khi chạy) mất **`60.333,45 ms` (~60,3 giây, 261 lần poll)**, đúng bằng ngưỡng `OLLAMA_TIMEOUT=60s`. Log AI ghi `Hybrid LLM fallback: LLMClientError`, tức Ollama chưa kịp trả lời nên AI quay về bộ luật. Run vẫn `completed` với `outcome=scheduled`.
   - Lượt #2 (`clarify`) mất `38.322,24 ms`, log không có thêm dòng fallback. Nhiều khả năng yêu cầu này chờ model nạp xong nên hoàn tất không qua fallback. Phép đo không tách riêng nguyên nhân, nên đây chỉ là suy luận.
   - Lượt #3 (`no_action`) còn `1.223,26 ms` khi model đã sẵn sàng.
   - Trong pha `warm` (9 lượt), `totalMs` trung bình **`1.909,73 ms`** (~1,91 giây):
     - `resolved` (3 lượt): `2.801,77 – 3.030,31 ms` (nhanh hơn khoảng **20 lần** so với lượt cold `60.333,45 ms`).
     - `clarify` (3 lượt): `1.644,65 – 1.658,39 ms`.
     - `no_action` (3 lượt): `1.183,56 – 1.211,61 ms`.
   - So với `rule` (trung bình `168,69 ms`), `hybrid` warm chậm hơn khoảng **11 lần**; lượt `hybrid` cold đầu tiên chậm hơn khoảng **360 lần**.
   - So với máy chỉ chạy CPU ở [12-kiem-thu-ai-tuan-15.md](12-kiem-thu-ai-tuan-15.md) (cold start chạm timeout `60s`, warm `8.6s–17.5s`), máy có GPU ở pha warm nhanh hơn rõ rệt. Riêng cold start trên máy này vẫn chạm `OLLAMA_TIMEOUT` ở lần đo chính thức.
3. **Timeout và Fallback:**
   - 27/27 lượt qua 3 pha đều `completed`, `0` lượt `failed`, `0` lượt `timeout` (so với `--wait-timeout`), `27/27` khớp `outcome` kỳ vọng.
   - Đối chiếu log container AI: `hybrid-cold-ai.log` có 3 dòng `POST /internal/analyze 200 OK` và **1 dòng** `Hybrid LLM fallback: LLMClientError`; `hybrid-warm-ai.log` có 9 dòng `200 OK` và **0** dòng fallback.
   - Hệ quả: `AI_TIMEOUT_SECONDS=75` đủ để AI vẫn kịp fallback sau khi `OLLAMA_TIMEOUT=60` hết hạn, nên người dùng vẫn nhận kết quả đúng sau khoảng 60 giây thay vì lỗi.
4. **Khuyến nghị vận hành:** Giữ `AI_ENGINE=rule` làm mặc định cho bản bảo vệ. Khi demo có kiểm soát ở chế độ `hybrid`, cần nạp sẵn model (`ollama run qwen2.5:3b` hoặc chạy một lượt warm-up) trước buổi demo, vì lượt cold đầu tiên có thể mất tới ~60 giây và rơi vào fallback.

## 6. Kiểm chứng tự động script đo

- Unit test [test_benchmark_async_latency.py](../services/ai/tests/test_benchmark_async_latency.py) (mock HTTP server), chạy bằng `python -m pytest "BTL nhom 3/services/ai/tests/test_benchmark_async_latency.py" -v` (Python `3.13.16`, pytest `9.1.1`): `3 passed in 1.96s`.
  - `test_summarize_latencies_stats`: PASSED
  - `test_benchmark_end_to_end_with_mock_server`: PASSED
  - `test_benchmark_records_timeout_when_poll_never_completes`: PASSED
- Chưa chạy lại hồi quy toàn bộ `services/ai/tests` trong phiên đo chính thức này.

## 7. Danh mục log thô đính kèm

Tất cả log thô của 3 pha được lưu tại [docs/assets/do-thoi-gian-ai-tuan-15/](assets/do-thoi-gian-ai-tuan-15/README.md):

- Pha 1 (`rule`): [rule-standard.json](assets/do-thoi-gian-ai-tuan-15/rule-standard.json), [rule-standard.md](assets/do-thoi-gian-ai-tuan-15/rule-standard.md), `rule-standard-ai.log`, `rule-standard-core.log`
- Pha 2 (`hybrid cold`): [hybrid-cold.json](assets/do-thoi-gian-ai-tuan-15/hybrid-cold.json), [hybrid-cold.md](assets/do-thoi-gian-ai-tuan-15/hybrid-cold.md), `hybrid-cold-ai.log`, `hybrid-cold-core.log`
- Pha 3 (`hybrid warm`): [hybrid-warm.json](assets/do-thoi-gian-ai-tuan-15/hybrid-warm.json), [hybrid-warm.md](assets/do-thoi-gian-ai-tuan-15/hybrid-warm.md), `hybrid-warm-ai.log`, `hybrid-warm-core.log`

*(Lưu ý: các tệp `*.log` mặc định bị ẩn bởi quy tắc `*.log` trong `BTL nhom 3/.gitignore`; dữ liệu tổng hợp & cờ kiểm tra log đã được ghi đầy đủ trong các tệp `.json` và `.md` tương ứng.)*
