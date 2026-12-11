# Đo thời gian xử lý bất đồng bộ của `@AI` (T15-12 · Issue #105)

> **Lưu ý về mốc commit:** Số liệu dưới đây là **kết quả đo thật end-to-end (Gateway → Core → AI → Ollama)** trên commit hiện tại `a1d6b9b` (nhánh `feat/t15-12-async-ai-latency`). Khi Issue `#103` chốt SHA ứng viên khác, chỉ cần checkout đúng SHA đó và chạy lại bộ lệnh 1 bước ở mục 2 để cập nhật số liệu chính thức.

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

### 2.2. Chế độ `hybrid` — Lượt Cold Start (Qwen chưa nạp vào RAM/VRAM)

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

## 3. Thông tin môi trường đo

| Hạng mục | Giá trị |
| --- | --- |
| Mã commit (`git rev-parse --short HEAD`) | `a1d6b9b` (nhánh `feat/t15-12-async-ai-latency`) |
| Thời điểm đo (UTC) | `2026-12-11T07:46:38Z` – `2026-12-11T07:48:31Z` |
| Phần cứng máy đo | `11th Gen Intel(R) Core(TM) i7-11850H @ 2.50GHz`, RAM `15.3 GB`, Ollama chạy `100% GPU` (`2.2 GB` VRAM, context `4096`) |
| Phiên bản Docker / Ollama | Docker Engine `29.10.1` / Ollama `0.40.21` |
| `AI_ENGINE` mặc định / khi đo hybrid | `rule` (mặc định) / `hybrid` (đo đối chiếu) |
| `AI_TIMEOUT_SECONDS` | `15` (`rule`) / `75` (`hybrid`) |
| `OLLAMA_MODEL` | `qwen2.5:3b` (`357c53fb659c`, 1.9 GB) |
| `OLLAMA_TIMEOUT` | `60` |
| Số lượt chạy mỗi kịch bản (`--runs`) | `5` (`rule`, tổng 15 lượt), `1` (`hybrid cold`, tổng 3 lượt), `3` (`hybrid warm`, tổng 9 lượt) |

---

## 4. Bảng tổng hợp thời gian xử lý (`rule` vs `hybrid` cold/warm)

| Chế độ / Pha | Số lượt | `acceptMs` (min / avg / p95 / max) | `postAcceptMs` (min / avg / p95 / max) | `totalMs` (min / avg / p95 / max) | Trạng thái (`completed`/`failed`/`timeout`) | Fallback / Ghi chú |
| --- | ---: | --- | --- | --- | --- | --- |
| `rule` (`standard`) | 15 (5×3) | `19.29 / 21.63 / 24.72 / 30.40` | `135.51 / 148.55 / 166.36 / 177.60` | `155.48 / 170.18 / 188.29 / 199.90` | `15 / 0 / 0` (`15/15` khớp outcome) | Không dùng Ollama (`fallback=False`) |
| `hybrid` (`cold`) | 3 (1×3) | `20.48 / 21.19 / 21.69 / 21.73` | `1159.09 / 5442.27 / 12366.64 / 13562.34` | `1180.82 / 5463.46 / 12387.22 / 13582.83` | `3 / 0 / 0` (`3/3` khớp outcome) | Không timeout, không fallback (`fallback=False`); ca đầu nạp model mất `13.58s` |
| `hybrid` (`warm`) | 9 (3×3) | `18.43 / 23.30 / 37.57 / 47.05` | `1123.37 / 2003.89 / 3158.59 / 3271.78` | `1141.80 / 2027.19 / 3178.08 / 3291.60` | `9 / 0 / 0` (`9/9` khớp outcome) | Không timeout, không fallback (`fallback=False`) |

### 4.1. Bảng chi tiết từng lượt — `rule` (`standard`, 15 lượt)

Nguồn: [rule-standard.json](assets/do-thoi-gian-ai-tuan-15/rule-standard.json) · [rule-standard.md](assets/do-thoi-gian-ai-tuan-15/rule-standard.md)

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

### 4.2. Bảng chi tiết từng lượt — `hybrid` (Cold Start vs Warm, 12 lượt)

Nguồn: [hybrid-cold.json](assets/do-thoi-gian-ai-tuan-15/hybrid-cold.json) · [hybrid-warm.json](assets/do-thoi-gian-ai-tuan-15/hybrid-warm.json)

| Pha | Lượt | Kịch bản | Trạng thái | Outcome | `acceptMs` | `postAcceptMs` | `totalMs` | Số lần poll | `errorCode` |
| --- | ---: | --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| `cold` | 1 | `resolved` | `completed` | `scheduled` | 20.48 | 13562.34 | 13582.83 | 60 | `-` |
| `cold` | 2 | `clarify` | `completed` | `needs_clarification` | 21.35 | 1605.37 | 1626.72 | 8 | `-` |
| `cold` | 3 | `no_action` | `completed` | `no_action` | 21.73 | 1159.09 | 1180.82 | 6 | `-` |
| `warm` | 1 | `resolved` | `completed` | `scheduled` | 19.82 | 3271.78 | 3291.60 | 15 | `-` |
| `warm` | 2 | `clarify` | `completed` | `needs_clarification` | 20.09 | 1600.09 | 1620.17 | 8 | `-` |
| `warm` | 3 | `no_action` | `completed` | `no_action` | 20.89 | 1185.49 | 1206.38 | 6 | `-` |
| `warm` | 4 | `resolved` | `completed` | `scheduled` | 18.99 | 2988.81 | 3007.80 | 14 | `-` |
| `warm` | 5 | `clarify` | `completed` | `needs_clarification` | 47.05 | 1859.22 | 1906.27 | 9 | `-` |
| `warm` | 6 | `no_action` | `completed` | `no_action` | 19.99 | 1185.92 | 1205.91 | 6 | `-` |
| `warm` | 7 | `resolved` | `completed` | `scheduled` | 21.14 | 2971.75 | 2992.89 | 14 | `-` |
| `warm` | 8 | `clarify` | `completed` | `needs_clarification` | 23.34 | 1848.58 | 1871.92 | 9 | `-` |
| `warm` | 9 | `no_action` | `completed` | `no_action` | 18.43 | 1123.37 | 1141.80 | 6 | `-` |

---

## 5. Đối chiếu Cold Start vs Warm, Timeout và Fallback

1. **Độ trễ nhận `202 Accepted` (`acceptMs`) hoàn toàn tách khỏi độ trễ AI:**
   - Ở cả 3 pha (`rule`, `hybrid cold`, `hybrid warm`), thời gian nhận `202 Accepted` luôn giữ ổn định quanh **18–47 ms** (trung bình `21.19–23.30 ms`). Điều này xác nhận kiến trúc bất đồng bộ (`POST` ghi hàng đợi `analysis_runs` → trả `202` + `Location` ngay, `Dispatcher` nền gọi AI sau) không làm nghẽn phản hồi HTTP đầu vào.
2. **Chênh lệch Cold Start vs Warm ở chế độ `hybrid`:**
   - Ở lượt #1 của pha `cold` (`resolved`, khi `ollama ps` trống trước lúc chạy), tổng thời gian chờ lên tới **`13.582,83 ms` (~13,58 giây, 60 lần poll)** vì Ollama phải nạp `qwen2.5:3b` (2.2 GB) vào GPU trước khi sinh JSON.
   - Ngay từ lượt #2 cùng pha (`clarify`: `1.626,72 ms`) và trong toàn bộ pha `warm` (9 lượt), `totalMs` giảm xuống trung bình **`2.027,19 ms`** (~2,03 giây):
     - `resolved` (warm, 3 lượt): `2.992,89 – 3.291,60 ms` (nhanh hơn **~4,4 lần** so với lượt cold `13.582,83 ms`).
     - `clarify` (warm, 3 lượt): `1.620,17 – 1.906,27 ms`.
     - `no_action` (warm, 3 lượt): `1.141,80 – 1.206,38 ms`.
   - So với `rule` (trung bình `170,18 ms`, 2 lần poll với chu kỳ `0.1s`), `hybrid` warm chậm hơn khoảng **12 lần**, còn `hybrid` cold (ca đầu) chậm hơn khoảng **80 lần**.
   - So với máy chỉ chạy CPU ở [12-kiem-thu-ai-tuan-15.md](12-kiem-thu-ai-tuan-15.md) (cold start chạm timeout `60s`, warm `8.6s–17.5s`), máy có GPU chạy nhanh hơn rõ rệt và không chạm ngưỡng timeout.
3. **Timeout và Fallback:**
   - Cả 27/27 lượt qua 3 pha đều trả `completed`, `0` lượt `failed`, `0` lượt `timeout`, `27/27` khớp đúng `outcome` kỳ vọng.
   - Đối chiếu log container AI (`hybrid-cold-ai.log` có 3 dòng `POST /internal/analyze 200 OK`, `hybrid-warm-ai.log` có 9 dòng `POST /internal/analyze 200 OK`): **không có bất kỳ dòng `Hybrid LLM fallback` nào**.
4. **Khuyến nghị vận hành:** Giữ `AI_ENGINE=rule` làm mặc định cho bản bảo vệ; khi demo có kiểm soát ở chế độ `hybrid`, nên nạp sẵn model (`ollama run qwen2.5:3b` hoặc chạy 1 lượt warm-up) trước buổi demo để tránh độ trễ cold start ~13,6s (hoặc chạm timeout trên máy không có GPU).

## 6. Kiểm chứng tự động script đo

- Unit test [test_benchmark_async_latency.py](../services/ai/tests/test_benchmark_async_latency.py) (mock HTTP server): `3 passed`.
- Hồi quy toàn bộ AI (`python -m pytest "BTL nhom 3/services/ai/tests" -q`): `173 passed, 3 skipped`.

## 7. Danh mục log thô đính kèm

Tất cả log thô của 3 pha được lưu tại [docs/assets/do-thoi-gian-ai-tuan-15/](assets/do-thoi-gian-ai-tuan-15/README.md):

- Pha 1 (`rule`): [rule-standard.json](assets/do-thoi-gian-ai-tuan-15/rule-standard.json), [rule-standard.md](assets/do-thoi-gian-ai-tuan-15/rule-standard.md), `rule-standard-ai.log`, `rule-standard-core.log`
- Pha 2 (`hybrid cold`): [hybrid-cold.json](assets/do-thoi-gian-ai-tuan-15/hybrid-cold.json), [hybrid-cold.md](assets/do-thoi-gian-ai-tuan-15/hybrid-cold.md), `hybrid-cold-ai.log`, `hybrid-cold-core.log`
- Pha 3 (`hybrid warm`): [hybrid-warm.json](assets/do-thoi-gian-ai-tuan-15/hybrid-warm.json), [hybrid-warm.md](assets/do-thoi-gian-ai-tuan-15/hybrid-warm.md), `hybrid-warm-ai.log`, `hybrid-warm-core.log`

*(Lưu ý: các tệp `*.log` mặc định bị ẩn bởi quy tắc `*.log` trong `BTL nhom 3/.gitignore`; dữ liệu tổng hợp & cờ kiểm tra log đã được ghi đầy đủ trong các tệp `.json` và `.md` tương ứng.)*
