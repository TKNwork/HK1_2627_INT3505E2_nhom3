# Báo cáo kỹ thuật cuối kỳ · SmartSchedule (T15-07 · Issue #111)

**Học phần:** Kiến trúc hướng dịch vụ (`INT3505E2`) · **Nhóm 3**  
**Repository:** `TKNwork/HK1_2627_INT3505E2_nhom3`  
**Mốc nền tổng hợp:** `main` tại `a1d6b9b` (sau PR `#117`), bổ sung bằng chứng Tuần 15 của AI Service từ `#102` (PR `#118`, nhánh `docs/t15-11-hybrid-handover`) và `#105` (nhánh `feat/t15-12-async-ai-latency`).

> **Nguyên tắc tổng hợp số liệu:** Toàn bộ số liệu và bằng chứng trong báo cáo được trích xuất trực tiếp từ tài liệu, log và lịch sử Git của dự án. Các hạng mục Tuần 15 phụ thuộc thành viên khác chưa merge vào `main` được đánh dấu rõ bằng khung `[Chờ ...]` để nhóm bổ sung khi có kết quả chạy thật, không ước lượng hay điền thay.

---

## 1. Tổng quan & Đối chiếu mục tiêu / phạm vi MVP

### 1.1. Bài toán và mục tiêu hệ thống

SmartSchedule giải quyết vấn đề nhóm thảo luận lịch họp trong phòng chat nhưng các đề xuất đổi giờ, phản đối và tin nhắn ngoài lề khiến thành viên dễ nhầm lịch đã chốt. Thay vì đọc lại hội thoại và tạo lịch thủ công, thành viên gọi `@AI` ngay trong phòng chat để hệ thống phân tích ngữ cảnh tiếng Việt, tạo lịch nhắc chung nếu đã chốt (hoặc đặt câu hỏi làm rõ nếu còn mâu thuẫn/thiếu dữ kiện) và tự động gửi thông báo qua Telegram cho các thành viên đã liên kết.

### 1.2. Đối chiếu phạm vi MVP ban đầu với kết quả thực tế

Đối chiếu từ [01-project-brief.md](01-project-brief.md), [04.ke-hoach.md.md](04.ke-hoach.md.md), [10-ma-tran-api-tuan-14.md](10-ma-tran-api-tuan-14.md) và [11-bao-cao-kiem-thu-tuan-14.md](11-bao-cao-kiem-thu-tuan-14.md):

| Nhóm yêu cầu | Phạm vi ban đầu (Tuần 12–13) | Kết quả thực tế đến hiện tại | Trạng thái & bằng chứng |
| --- | --- | --- | --- |
| **Tài khoản, phiên & phân quyền** | Đăng ký, đăng nhập, refresh token (`HttpOnly` cookie), đăng xuất, xem `/me`; phân vai `owner` / `member`. | Hoàn thiện đủ 5 thao tác tài khoản/phiên và phân quyền phòng; kiểm chứng `401`/`403`/`409` có `requestId`. | Đạt ([06-kiem-thu-core-tuan-13.md](06-kiem-thu-core-tuan-13.md), [10-ma-tran-api-tuan-14.md](10-ma-tran-api-tuan-14.md)). |
| **Phòng chat, thành viên & tin nhắn** | Tạo phòng, tham gia bằng mã mời, thêm thành viên bằng `userId` (bổ sung sau Design Review tuần 12), gửi/trả lời/đọc tin nhắn phân trang. | Hoàn thiện đủ 8 thao tác phòng, thành viên và tin nhắn; chống thêm trùng đồng thời (`201`/`409`), chặn `outsider` (`403`). | Đạt ([10-ma-tran-api-tuan-14.md](10-ma-tran-api-tuan-14.md)). |
| **Phân tích AI & lưu lịch chung** | Gọi `@AI` bất đồng bộ (`202` + `Location`), chống tạo run trùng bằng `Idempotency-Key`; AI trả 3 nhánh `scheduled` / `needs_clarification` / `no_action` kèm `evidenceMessageIds`; đổi giờ/hủy lịch bằng `If-Match`/`ETag`. | Hoàn thiện luồng Core ↔ AI (`POST /internal/analyze`), lưu `AnalysisRun`/`Reminder`, bộ luật đạt `17/17` mẫu chuẩn hóa; tích hợp thêm chế độ `hybrid` (`qwen2.5:3b` qua Ollama + fallback) và đo độ trễ bất đồng bộ 3 pha. | Đạt ([08-tiep-nhan-phan-tich-core-tuan-14.md](08-tiep-nhan-phan-tich-core-tuan-14.md), [12-kiem-thu-ai-tuan-15.md](12-kiem-thu-ai-tuan-15.md), `#102`, `#105`). |
| **Thông báo Telegram (Notification)** | Liên kết bot Telegram, nhận sự kiện tạo/đổi/hủy lịch qua Redis, hủy lượt gửi cũ theo phiên bản lịch, gửi nhắc theo từng người nhận. | Hoàn thiện schema sự kiện, worker, hủy phiên bản cũ và kiểm thử tích hợp Gateway `N06` (`2/2` lượt với bot mô phỏng); tuần 13 có 2 lượt gửi thử Telegram thật. | Đạt ở mức tích hợp/mô phỏng ([09-kiem-thu-tich-hop-gateway-tuan-14.md](09-kiem-thu-tich-hop-gateway-tuan-14.md)); gửi tự động Telegram thật khi lịch đến hạn chờ `#115`. |
| **Giao diện Web React** | Đăng nhập, phòng chat, thêm thành viên bằng `userId`, gọi `@AI`, xem trạng thái run, thẻ lịch, đổi giờ/hủy lịch, xử lý `412`. | Hoàn thiện luồng Tuần 13–14 (`59/59` Vitest, `2/2` live HTTP); mở rộng thêm redesign UI và tính năng **Lịch cá nhân** + tạo tay lịch phòng ở PR `#117`. | Đạt ở kiểm thử tự động ([08-kiem-thu-web-tuan-14.md](08-kiem-thu-web-tuan-14.md), PR `#117`); chờ nghiệm thu cuối kỳ của TV2. |
| **Mở rộng ngoài MVP ban đầu** | 4 thao tác quản trị Admin (`/admin/users...`), ngôn ngữ ngoài tiếng Việt, kênh thông báo ngoài Telegram. | Giữ đúng ranh giới ngoài MVP (4 thao tác Admin giữ trong OpenAPI thiết kế nhưng không công bố ở bản Swagger MVP 17 thao tác). Riêng phần **Lịch cá nhân** (`GET /me/calendar`, CRUD `/me/calendar-events`, `POST /groups/{groupId}/reminders`) được bổ sung và đồng bộ OpenAPI ở PR `#117`. | Đúng phạm vi ([03-api-contract.md](03-api-contract.md), [10-ma-tran-api-tuan-14.md](10-ma-tran-api-tuan-14.md)). |

---

## 2. Kiến trúc hệ thống & AI Service (TV3)

### 2.1. Kiến trúc tổng thể và luồng tích hợp

SmartSchedule được tổ chức theo kiến trúc hướng dịch vụ gồm 4 thành phần chính tách biệt trách nhiệm và cơ sở dữ liệu (xem chi tiết tại [02-thiet-ke.md](02-thiet-ke.md)):

![Sơ đồ kiến trúc SmartSchedule](assets/architecture.png)

- **Web React & Nginx API Gateway:** Ứng dụng web gọi REST API qua đường dẫn tương đối `/api/v1/...`; Nginx Gateway (`gateway/default.conf`) làm điểm vào duy nhất, chuyển tiếp tới Core Service và giữ nguyên các header hợp đồng (`Location`, `ETag`, `If-Match`, `X-Request-ID`).
- **Core Service (Python/FastAPI + Core DB PostgreSQL):** Quản lý tài khoản, phiên, phòng, thành viên, tin nhắn, lần phân tích (`analysis_runs`), lịch chung (`reminders`) và lịch cá nhân (`user_calendar_events`). Khi nhận yêu cầu `@AI`, Core lưu `AnalysisRun` ở trạng thái `queued`, trả ngay `202 Accepted` kèm `Location`, rồi `Dispatcher` nền gọi sang AI Service ngoài transaction DB; khi có lịch mới/đổi/hủy, Core phát sự kiện sang Redis.
- **AI Service (Python/FastAPI, stateless):** Không giữ DB hay trạng thái phiên; nhận hội thoại đã lọc bỏ tin `senderType=ai` qua `POST /internal/analyze`, trả kết quả cấu trúc `AnalyzeResult` đã kiểm tra chéo với request.
- **Notification Service (Python worker + Redis + Notification DB PostgreSQL + Telegram Bot API):** Tiêu thụ sự kiện lịch nhắc theo phiên bản, quản lý liên kết tài khoản Telegram, hủy các lượt gửi của phiên bản cũ và gửi thông báo đến hạn theo từng người nhận.

### 2.2. Tiến hóa kiến trúc AI Service (Tuần 13 – Tuần 15)

AI Service (`services/ai/`) do TV3 (`MinhTuan16-02`) thiết kế và triển khai theo lộ trình 2 pha, giữ nguyên một hợp đồng nội bộ duy nhất (`AnalyzeRequest` → `AnalyzeResult` trong `services/ai/schemas.py`) để không làm gián đoạn Core và Web:

1. **Tuần 13 (`#26`–`#28`, PR `#36`–`#38`) — Chốt hợp đồng biên và 2 nhánh cốt lõi:**
   - Định nghĩa chặt `AnalyzeRequest`, `AnalyzeResult`, `ReminderDraft` với `extra="forbid"` và hàm kiểm tra chéo `validate_pair(request, result)` nhằm cấm hoàn toàn `evidenceMessageIds` không tồn tại trong hội thoại đầu vào.
   - Xây dựng bản nền phân tích nhánh `scheduled` (`#27`) và `needs_clarification` (`#28`).
2. **Tuần 14 (`#60`–`#65`, PR `#75`–`#80`) — Bộ dữ liệu tiếng Việt chuẩn hóa và bộ luật đầy đủ:**
   - Xây dựng tập đánh giá `services/ai/samples/vn_dataset.json` gồm **17 hội thoại tiếng Việt** chuẩn hóa (`9 scheduled`, `6 needs_clarification`, `2 no_action`) ở `#60` (PR `#75`).
   - Xử lý giữ ngữ cảnh khi đổi giờ (`#61`, PR `#76`): sửa 6 nhóm lỗi nghiệp vụ `B-01`–`B-06` (tách giờ nhắc trước dạng `"1 giờ"` khỏi giờ họp, cắt tiểu từ cuối địa điểm, cô lập phạm vi theo `focusMessageId`, nhận lời chốt tự nhiên, lọc tin ngoài lề, gắn bằng chứng khi `leadMinutes` nằm ở tin `@AI`).
   - Hoàn thiện bảng quy tắc quyết định `R1`–`R8` phân biệt `needs_clarification` và `no_action` (`#62`, PR `#77`), sửa 3 nhóm lỗi `B-07`–`B-09` (phản đối sau lời chốt, chốt thiếu ngày hoặc thiếu giờ, phủ định chốt tường minh).
   - Khóa kiểm thử hợp đồng 3 nhóm lỗi biên (`#63`, PR `#78`: Nhóm A HTTP `422`, Nhóm B `ValidationError`, Nhóm C `validate_pair` → HTTP `500 INVALID_AI_OUTPUT`), xây dựng script đánh giá `evaluate_dataset.py` (`#64`, PR `#79`) và tài liệu kiến trúc AI (`#65`, PR `#80`).
   - **Kết quả mốc Tuần 14:** `155 passed` pytest và **17/17 ca khớp hoàn toàn** trên `vn_dataset.json` (xác minh độc lập tại [n07-ai-pytest.log](assets/kiem-thu-tuan-14/n07-ai-pytest.log) và [n07-ai-evaluation.log](assets/kiem-thu-tuan-14/n07-ai-evaluation.log)).
3. **Tuần 15 (PR `#97` merge `75f177a` & Issue `#102` / PR `#118`) — Tích hợp kiến trúc Hybrid `Qwen2.5:3b` qua Ollama có fallback:**
   - Triển khai pipeline 3 lớp cho chế độ `AI_ENGINE=hybrid`:
     - `context_builder.py`: lọc nhiễu ngắn/cảm thán, chuẩn hóa teencode thông dụng, ánh xạ UUID dài sang mã tin ngắn để giảm lỗi hallucination ID và truyền mốc thời gian tham chiếu để giải ngày tương đối (ví dụ `"Tối mai 8h"`).
     - `llm_client.py`: gọi checkpoint `qwen2.5:3b` chạy local qua Ollama OpenAI-compatible API (`/v1/chat/completions`, `temperature=0`, JSON có cấu trúc).
     - Kiểm tra hợp đồng & fallback (`analyzer.py` + `schemas.py`): dịch ngược mã tin ngắn về UUID thật, chạy `validate_pair`; nếu Ollama tắt, lỗi mạng, quá `OLLAMA_TIMEOUT` hoặc sinh JSON/ID không hợp lệ, dịch vụ ghi log `Hybrid LLM fallback` và tự động chạy lại bộ luật `rule` để luôn trả kết quả hợp lệ về Core.

**Cấu hình timeout Core–AI đã chốt trong `compose.yaml` và `.env.example`:**

| Biến môi trường | Dịch vụ | Mặc định (`rule`) | Khi demo `hybrid` | Nguyên tắc vận hành |
| --- | --- | --- | --- | --- |
| `AI_ENGINE` | `ai` | `rule` | `hybrid` | Giữ mặc định `rule` cho bản bảo vệ; chỉ bật `hybrid` khi demo có kiểm soát. |
| `OLLAMA_BASE_URL` | `ai` | `http://host.docker.internal:11434/v1` | Endpoint Ollama local/Docker | Chỉ dùng mạng nội bộ vì payload chứa nội dung chat. |
| `OLLAMA_MODEL` | `ai` | `qwen2.5:3b` | `qwen2.5:3b` | Checkpoint đã huấn luyện sẵn, không fine-tune trên `vn_dataset.json`. |
| `OLLAMA_TIMEOUT` | `ai` | `60` giây | `60` giây | Ngưỡng chờ Ollama trước khi ném `LLMClientError` và fallback sang `rule`. |
| `AI_TIMEOUT_SECONDS` | `core` | `15` giây | `75` giây | Khi bật `hybrid`, bắt buộc `AI_TIMEOUT_SECONDS > OLLAMA_TIMEOUT` để AI kịp trả kết quả fallback về Core. |

### 2.3. Kết quả kiểm thử AI Hybrid & so sánh `rule` vs `Qwen2.5:3b` (PR `#97` & `#102` / PR `#118`)

Tổng hợp từ [12-kiem-thu-ai-tuan-15.md](12-kiem-thu-ai-tuan-15.md) và lượt xác minh bổ sung của `#102` (PR `#118`, nhánh `docs/t15-11-hybrid-handover`):

| Hạng mục kiểm thử | Kết quả PR `#97` (CPU) | Kết quả xác minh `#102` / PR `#118` | Bằng chứng |
| --- | --- | --- | --- |
| Pytest hồi quy AI (`AI_ENGINE=rule`) | **170 đạt**, 3 ca live bỏ qua (`19,28s`, Python 3.12). | **170 đạt**, 3 ca live bỏ qua (`16,26s`, Python 3.13). | [pytest-ai.txt](assets/kiem-thu-ai-tuan-15/pytest-ai.txt) |
| 3 ca live Ollama — **Cold start** (CPU) | **2/3 đạt**: ca tạo lịch chạm timeout `60,01s` → kích hoạt fallback; hỏi lại `15,82s`; bỏ qua `8,82s`. | Giữ log cold start gốc PR `#97` làm bằng chứng rủi ro nạp model trên CPU. | [pytest-ollama-live.txt](assets/kiem-thu-ai-tuan-15/pytest-ollama-live.txt) |
| 3 ca live Ollama — **Warm** | **3/3 đạt** (`39,33s`): tạo lịch `17,53s`, hỏi lại `12,64s`, bỏ qua `8,60s`. | **3/3 đạt** (`31,03s`): tạo lịch `17,33s`, hỏi lại `3,94s`, bỏ qua `3,45s`. | [pytest-ollama-warm.txt](assets/kiem-thu-ai-tuan-15/pytest-ollama-warm.txt) |
| Gateway → Core → AI → Ollama (Docker + PostgreSQL) | **3/3 đạt** (`scheduled`, `needs_clarification`, `no_action`), AI log 3 phản hồi `200 OK`, không fallback. | Kế thừa trace Docker PR `#97` (không đổi Core/Gateway). | [gateway-ollama.txt](assets/kiem-thu-ai-tuan-15/gateway-ollama.txt) |
| **Fallback tự động** khi Ollama không kết nối | **3/3 đạt** qua Gateway (`OLLAMA_BASE_URL=http://127.0.0.1:1/v1`, `AI_TIMEOUT_SECONDS=75`). | **Đạt** trên ca `AI-05` qua CLI (`OLLAMA_TIMEOUT=3`), trả đúng `2026-12-08T10:00:00+07:00`, `Phòng A`, `leadMinutes=15`. | [gateway-fallback.txt](assets/kiem-thu-ai-tuan-15/gateway-fallback.txt) |

**So sánh trực tiếp trên đủ 17 hội thoại `vn_dataset.json`:**

| Chỉ số đánh giá | `rule` (mặc định) | `qwen2.5:3b` (PR `#97`) | `qwen2.5:3b` (T15-11 / `#102`) |
| --- | ---: | ---: | ---: |
| Hợp lệ theo hợp đồng (`validate_pair`) | **17/17** | 17/17 | 17/17 |
| Đúng nhánh nghiệp vụ (`outcome`) | **17/17** | 15/17 | 15/17 |
| Khớp tuyệt đối cả 6 trường theo fixture | **17/17** | 3/17 | 4/17 |
| Lỗi phân loại nhánh (`outcome`) | 0 | 2 (`AI-16`, `AI-17`) | 2 (`AI-16`, `AI-17`) |
| Lỗi trích xuất `startsAt` / `leadMinutes` | 0 / 0 | 1 (`AI-04`) / 1 (`AI-13`) | 0 / 1 (`AI-13`) |
| Lệch câu chữ `question` / danh sách `evidenceMessageIds` | 0 / 0 | 4 / 8 | 4 / 8 |

Bằng chứng JSON: [rule-dataset.json](assets/kiem-thu-ai-tuan-15/rule-dataset.json), [ollama-dataset.json](assets/kiem-thu-ai-tuan-15/ollama-dataset.json).

**Các lỗi thực tế ghi nhận ở `qwen2.5:3b` zero-shot:**
- **Tự điền dữ kiện thiếu (`AI-16`, `AI-17`):** `AI-16` chỉ có giờ `10:00` (thiếu ngày) nhưng mô hình tự lấy ngày chạy (`10/12` hoặc `11/12`); `AI-17` chỉ có ngày `19/12` (thiếu giờ) nhưng mô hình tự bịa giờ (`14:00` hoặc `13:00`) và trả `scheduled` thay vì `needs_clarification`.
- **Sai ngày không ổn định (`AI-04`):** Lượt PR `#97` lấy nhầm ngày hiện tại `10/12` thay vì ngày `06/12` trong ngữ cảnh; lượt T15-11 lại ra đúng `06/12`.
- **Ảo giác `leadMinutes` (`AI-13`):** Hội thoại không đề cập nhắc trước (`null`), nhưng mô hình tự điền `15` ở cả hai lượt do nhiễu từ ví dụ trong prompt.
- **Lệch hình thức không sai lịch:** 8 ca lệch `evidenceMessageIds` (gom thêm tin đề xuất bên cạnh tin chốt, tất cả đều là UUID hợp lệ) và 4 ca diễn đạt `question` tự nhiên khác khuôn mẫu fixture.

### 2.4. Đo thời gian xử lý bất đồng bộ của `@AI` (T15-12 · Issue `#105`)

Nhằm kiểm chứng kiến trúc bất đồng bộ `POST .../analysis-runs` (`202 Accepted` + `Location`) → poll `GET <Location>` đến `completed`/`failed`, TV3 thực hiện đo end-to-end qua toàn bộ stack Docker (`Gateway → Core → AI → Ollama`) trên commit `a1d6b9b` (nhánh `feat/t15-12-async-ai-latency`, tài liệu chi tiết tại `docs/13-do-thoi-gian-xu-ly-ai-tuan-15.md` và log tại `docs/assets/do-thoi-gian-ai-tuan-15/`).

- **Môi trường đo:** Intel Core i7-11850H, RAM 15,3 GB, Docker Engine `29.10.1`, Ollama `0.40.21` chạy `qwen2.5:3b` trên **100% GPU** (`2,2 GB` VRAM, context `4096`).
- **Bộ kịch bản:** 3 hội thoại chuẩn hóa (`resolved` → `scheduled`, `clarify` → `needs_clarification`, `no_action` → `no_action`); tổng **27 lượt đo thật**.

| Chế độ / Pha | Số lượt | `acceptMs` (min / avg / p95 / max) | `postAcceptMs` (min / avg / p95 / max) | `totalMs` (min / avg / p95 / max) | Trạng thái (`completed`/`failed`/`timeout`) | Fallback / Ghi chú |
| --- | ---: | --- | --- | --- | --- | --- |
| `rule` (`standard`) | 15 (5×3) | `19,29 / 21,63 / 24,72 / 30,40` | `135,51 / 148,55 / 166,36 / 177,60` | `155,48 / 170,18 / 188,29 / 199,90` | `15 / 0 / 0` (`15/15` khớp outcome) | Không dùng Ollama (`fallback=False`) |
| `hybrid` (`cold`) | 3 (1×3) | `20,48 / 21,19 / 21,69 / 21,73` | `1159,09 / 5442,27 / 12366,64 / 13562,34` | `1180,82 / 5463,46 / 12387,22 / 13582,83` | `3 / 0 / 0` (`3/3` khớp outcome) | Không timeout, không fallback; lượt đầu nạp model mất `13,58s` (60 lần poll) |
| `hybrid` (`warm`) | 9 (3×3) | `18,43 / 23,30 / 37,57 / 47,05` | `1123,37 / 2003,89 / 3158,59 / 3271,78` | `1141,80 / 2027,19 / 3178,08 / 3291,60` | `9 / 0 / 0` (`9/9` khớp outcome) | Không timeout, không fallback (`fallback=False`) |

**Nhận định kỹ thuật từ số liệu đo `#105`:**
1. **Tách biệt hoàn toàn thời gian tiếp nhận khỏi suy luận AI:** `acceptMs` luôn ổn định quanh `18–47 ms` (trung bình `21,19–23,30 ms`) ở cả 3 pha, chứng minh luồng bất đồng bộ không làm nghẽn kết nối HTTP của người dùng.
2. **Chênh lệch rõ rệt giữa `rule`, `hybrid warm` và `hybrid cold`:** Khi model đã nạp vào GPU (`warm`), `totalMs` trung bình là `2,03s` (chậm hơn `rule` ~12×; riêng kịch bản `resolved` mất `2,99–3,29s`, nhanh hơn ~4,4× so với lượt `cold` `13,58s`). Trên máy chỉ có CPU (Mục 2.3), `cold start` chạm timeout `60s` và `warm` mất `8,6–17,5s`.
3. **Quyết định vận hành chốt cho bản bảo vệ:** Giữ **`AI_ENGINE=rule`** làm mặc định (`totalMs` ~`170 ms`, `17/17` tất định, không có rủi ro tự bịa ngày/giờ); dùng **`AI_ENGINE=hybrid`** kèm warm-up trước khi demo các câu tiếng Việt có ngày tương đối/teencode (mẫu `services/ai/samples/hybrid_demo.request.json`). Unit test script đo đạt `3 passed` (tổng hồi quy AI trên nhánh `#105`: `173 passed, 3 skipped`).

---

## 3. Thiết kế API, Lưu trữ & Bảo mật (TV1)

### 3.1. Phần đã hoàn thiện và xác minh trên `main`

- **Hợp đồng API & đối chiếu Swagger live:** Toàn bộ 17 thao tác MVP được đặc tả song song ở [03-api-contract.md](03-api-contract.md) và [openapi.yaml](api/openapi.yaml), đối chiếu tự động với `/openapi.json` live bằng `tests/check_live_contract.py` và thực thi trực tiếp trên Swagger UI (Chrome) trong [10-ma-tran-api-tuan-14.md](10-ma-tran-api-tuan-14.md) (PR `#93`). Đến PR `#117`, hợp đồng mở rộng thêm nhóm **Lịch cá nhân** (`GET /me/calendar`, CRUD `/me/calendar-events`) và tạo tay lịch phòng (`POST /groups/{groupId}/reminders`) kèm migration `007_user_calendar.sql`.
- **Thiết kế lưu trữ Core DB & chống trùng 3 lớp:** Triển khai qua các migration có phiên bản (`001_core.sql`, `002_analysis_reminders.sql`, `003_analysis_run_claims.sql`, ...), tài liệu hóa tại [07-luu-tru-core-tuan-14.md](07-luu-tru-core-tuan-14.md) (`#46`) và [08-tiep-nhan-phan-tich-core-tuan-14.md](08-tiep-nhan-phan-tich-core-tuan-14.md) (`#47`):
  1. *Chống tạo run trùng:* Ràng buộc `UNIQUE(requested_by, group_id, idempotency_key)` + `INSERT ... ON CONFLICT DO NOTHING` và so sánh JSONB payload chuẩn hóa (`202` trả run cũ nếu cùng payload, `409 CONFLICT` nếu khác payload).
  2. *Chống nhận việc trùng & bền vững sau restart:* Hàng đợi dựa trên PostgreSQL với `FOR UPDATE SKIP LOCKED`, cơ chế lease/claim (`claim_token`, `claim_expires_at`, `attempt_count`), không giữ transaction DB trong lúc gọi AI.
  3. *Chống tác dụng phụ trùng:* `SELECT ... FOR UPDATE` kiểm tra `claim_token` (fencing token) và trạng thái terminal trước khi commit lịch/tin hỏi; khóa cuối `reminders.analysis_run_id UNIQUE` đảm bảo tối đa 1 lịch trên mỗi run.
- **Kiểm soát phiên, phân quyền và đồng thời:** Xác thực Bearer access token kết hợp `refreshToken` trong cookie `HttpOnly` (xoay vòng token khi refresh, thu hồi phiên khi logout); kiểm tra tư cách thành viên và vai trò `owner`/`member` theo phòng; khóa lạc quan khi đổi/hủy lịch bằng `If-Match`/`ETag` (`412 VERSION_MISMATCH`, `428 PRECONDITION_REQUIRED`); mọi phản hồi lỗi tuân thủ `{code, message, requestId}` khớp log server.
- **Kết quả kiểm thử Core đã ghi nhận trên `main`:** C01 đạt `26 passed` trên PostgreSQL 16.15; C02 đạt `64 passed` trên PostgreSQL 17.12 + smoke đồng thời qua Nginx Gateway; chuỗi checkpoint C02–C07 (PR `#93`) đạt `68 passed`.

### 3.2. Phần bảo mật, chuyển đổi phiên bản và phát hành Tuần 15

> **[Chờ TV1 bổ sung từ #106 (T15-03 security review), #107 (T15-04 v1->v2), #108 (T15-05 quickstart/API docs), #110 (T15-06 tag phát hành)]**
> - Kết quả rà soát bảo mật (`#106` — quản lý secret, JWT/cookie, CORS, rate-limit/hardening và các lỗ hổng đã khắc phục).
> - Tài liệu nâng cấp / chiến lược tương thích `v1 → v2` (`#107`).
> - Xác minh quickstart / tài liệu API cho người mới cài đặt từ đầu (`#108`).
> - Tag phát hành ứng viên và ghi chú release cuối kỳ (`#110`).

---

## 4. Giao diện Web & Trải nghiệm người dùng (TV2)

### 4.1. Phần đã hoàn thiện và xác minh trên `main`

- **Kiểm thử 3 tầng và hành trình 3 vai trò (`W05-01` – `W05-09`):** Tài liệu hóa tại [08-kiem-thu-web-tuan-14.md](08-kiem-thu-web-tuan-14.md) (`#58`), bao phủ đầy đủ 3 phiên độc lập (`owner`, `member`, `outsider`): đăng nhập, tạo/tham gia phòng, gửi hội thoại và kích hoạt `@AI`, theo dõi trạng thái qua `Location` polling, hiển thị thẻ lịch + tin căn cứ, đổi giờ `v1 → v2` và hủy `v3` có xử lý xung đột `412`, nhánh hỏi lại `needs_clarification` và chặn `outsider` (`403`).
- **Kết quả tự động & sửa lỗi hồi quy đã merge:**
  - Bộ Vitest đạt **59/59 test** trên 10 tệp (bao gồm hồi quy race condition khi `GET` v1 trả về sau `PATCH` v2 trong PR `#84`), `npm run build` thành công.
  - Kịch bản live `npm run test:live:w14` đạt **2/2 lượt** qua Vite proxy → Nginx Gateway → Core + AI + PostgreSQL 17 (sau khi PR `#85` sửa lỗi so sánh chuỗi giờ UTC+07 với thời điểm UTC từ Core).
- **Nâng cấp giao diện & Lịch cá nhân (PR `#117`, merge `a1d6b9b`):** Làm mới giao diện tổng thể (`AuthScreen`, `RoomSidebar`, `ChatPanel`, `RemindersPanel`, `MembersPanel`, `styles.css`), bổ sung màn hình Lịch cá nhân (`UserCalendarPanel`, `CalendarManualForm`, `CalendarAiFromChatPanel`, `useUserCalendar`), kiểm thử `user-calendar.test.jsx` và sửa cơ chế phục hồi polling theo phiên (`312426a`).

### 4.2. Nghiệm thu giao diện cuối kỳ

> **[Chờ TV2 bổ sung kết quả nghiệm thu Web cuối kỳ]**
> - Kết quả chạy lại bộ Vitest (kèm `user-calendar.test.jsx` sau PR `#117`), `npm run build` và lượt live E2E trên bản ứng viên cuối kỳ.
> - Bộ ảnh chụp / minh chứng diễn tập giao diện 3 phiên trình duyệt độc lập (`owner`, `member`, `outsider`) và màn hình Lịch cá nhân sau redesign.

---

## 5. Kiểm thử tổng hợp, Hiệu năng & Notification (TV4)

### 5.1. Phần đã hoàn thiện và xác minh trên `main`

- **Notification Service (`N01`–`N05`, PR `#39`, `#40`, `#43`, `#83`, `#86`, `#95`, `#96`, `#98`):**
  - Chuẩn hóa hợp đồng sự kiện `ReminderEvent` (`services/notification/REMINDER_EVENT_CONTRACT.md`) cho 3 sự kiện tạo, đổi và hủy lịch.
  - Lưu trữ `deliveries` theo khóa `(reminderId, version, userId)`, áp dụng sự kiện đúng thứ tự phiên bản lịch, tự động hủy lượt gửi của phiên bản cũ, xử lý retry với HTTP `429`/lỗi tạm thời và bỏ qua người nhận chưa liên kết Telegram.
  - Bộ `unittest` + PostgreSQL đạt **34/34 test** ở PR `#98`; tuần 13 xác nhận 2 lượt gửi thử Telegram thật được Telegram Bot API chấp nhận (`#30`).
- **Kiểm thử tích hợp Gateway `N06` & Tổng hợp Tuần 14 `N07` (PR `#99`, `#100`):**
  - Kịch bản `node tests/smoke_notification_w14.mjs` ([09-kiem-thu-tich-hop-gateway-tuan-14.md](09-kiem-thu-tich-hop-gateway-tuan-14.md), [11-bao-cao-kiem-thu-tuan-14.md](11-bao-cao-kiem-thu-tuan-14.md)) chạy **2/2 lượt đạt** trên Docker (Nginx, Core, AI, PostgreSQL 17, Redis 7, worker dùng bot mô phỏng).
  - Truy vết liên thông đầy đủ `triggerMessageId → runId → reminderId → eventId → delivery`: ở mỗi lượt, v1 ghi nhận `1 sent` (đã liên kết) + `1 skipped` (chưa liên kết), sau khi đổi giờ sang v2 và hủy ở v3 thì 2 lượt v2 chuyển `cancelled`; các ca từ chối `401`, `403`, `409`, `412`, `428`, `422` đều trả đúng mã và `requestId`.
- **Hiệu năng độ trễ bất đồng bộ `@AI` (dẫn chéo TV3 — `#105`):**
  - Như trình bày ở Mục 2.4, đo 27 lượt end-to-end qua Gateway xác nhận `acceptMs` luôn ở mức `18–47 ms` (không nghẽn Gateway/Core); tổng thời gian người dùng chờ `totalMs` trung bình là `170,18 ms` ở chế độ `rule`, `2.027,19 ms` ở `hybrid warm` (GPU) và `13.582,83 ms` ở lượt đầu `hybrid cold` (GPU).

### 5.2. Kiểm thử tải, hồi quy cuối kỳ & xác minh Telegram thật Tuần 15

> **[Chờ TV4 bổ sung từ #104 (T15-01 đo tải Gateway), #109 (T15-02 hồi quy bản ứng viên), #115 (T15-09 xác minh Telegram thật)]**
> - Kết quả đo tải API Gateway (Locust / kịch bản chịu tải: RPS, p50/p95/p99, tỷ lệ lỗi và điểm nghẽn) từ `#104`.
> - Kết quả chạy hồi quy toàn luồng trên commit/tag bản ứng viên cuối kỳ từ `#109`.
> - Bằng chứng gửi nhắc tự động qua Telegram thật khi lịch đến hạn (giờ dự kiến, giờ nhận thực tế, đối soát `deliveries` trong DB và ảnh đã che thông tin nhạy cảm) từ `#115`.

---

## 6. Vòng đời API (API Lifecycle)

SmartSchedule áp dụng quy trình **Design-First** xuyên suốt từ Tuần 12 đến Tuần 15:

1. **Thiết kế và đóng băng hợp đồng (Tuần 12–13):** Đặc tả đồng thời bảng nghiệp vụ ở [03-api-contract.md](03-api-contract.md) và đặc tả máy đọc ở [api/openapi.yaml](api/openapi.yaml) với tiền tố phiên bản `/api/v1`, chuẩn lỗi thống nhất `{code, message, requestId}`, phân trang cursor và cơ chế `Idempotency-Key` / `If-Match` / `ETag`.
2. **Phát triển song song theo hợp đồng (Tuần 13–14):** Tách ranh giới bằng dữ liệu mẫu ([05-trien-khai-song-song.md](05-trien-khai-song-song.md)), hợp đồng nội bộ Core–AI (`schemas.py`) và hợp đồng sự kiện Core–Notification (`REMINDER_EVENT_CONTRACT.md`) giúp Core, Web, AI và Notification triển khai độc lập mà vẫn khớp schema khi ghép nối.
3. **Kiểm định tự động hợp đồng live (Tuần 14):** Dùng `tests/check_live_contract.py` đối chiếu trực tiếp `/openapi.json` của Core live qua Nginx Gateway với `03-api-contract.md` và `openapi.yaml`, kết hợp kiểm tra Swagger UI (`smoke_swagger_ui.py`) cho đủ 17 thao tác MVP ([10-ma-tran-api-tuan-14.md](10-ma-tran-api-tuan-14.md)).
4. **Tiến hóa hợp đồng có kiểm soát (Tuần 15):** Khi bổ sung tính năng Lịch cá nhân và tạo tay lịch phòng ở PR `#117`, nhóm cập nhật đồng bộ cả `03-api-contract.md`, `openapi.yaml`, `check_live_contract.py` và bộ test tương ứng — giữ nguyên tương thích ngược cho toàn bộ 17 thao tác `/api/v1` hiện có.

> **[Chờ TV1 bổ sung từ #106 (T15-03 security review), #107 (T15-04 v1->v2), #108 (T15-05 quickstart/API docs), #110 (T15-06 tag phát hành)]**
> - Quy ước versioning, deprecation và lộ trình chuyển tiếp `v1 → v2` (`#107`).
> - Quy trình xuất bản tài liệu API / quickstart (`#108`) và đánh tag phát hành (`#110`).

---

## 7. Hạn chế, Bài học kinh nghiệm & Hướng phát triển

### 7.1. Hạn chế hiện hữu

- **Giới hạn của bộ luật AI mặc định (`rule`):** Chưa phân giải tốt ngày/giờ tương đối (`"tối mai"`, `"thứ 6 tuần sau"` — `L-01`), tiếng Việt không dấu/teencode mạnh (`L-02`), hội thoại hoàn toàn thiếu năm (`L-03`) và tiêu đề lịch mới suy luận 2 nhãn cố định (`"Họp nhóm"` / `"Lịch hẹn nhóm"` — `L-04`).
- **Giới hạn của `Qwen2.5:3b` zero-shot ở chế độ `hybrid`:** Dù đạt `17/17` hợp lệ hợp đồng nhờ tầng `validate_pair`, mô hình gốc vẫn bị ảo giác tự điền ngày/giờ còn thiếu ở `AI-16`, `AI-17`, ảo giác `leadMinutes=15` ở `AI-13`, và dao động ngày ở `AI-04`; ngoài ra lượt `cold start` trên máy chỉ có CPU dễ chạm timeout `60s`.
- **Phạm vi ngoài MVP và hạng mục đang hoàn thiện Tuần 15:** Các use case quản trị Admin (`/admin/users...`), đa ngôn ngữ và kênh thông báo ngoài Telegram chưa nằm trong bản phát hành MVP. Các phần đo tải Gateway (`#104`), rà soát bảo mật (`#106`), chiến lược `v1 → v2` (`#107`), hồi quy bản ứng viên (`#109`) và bằng chứng Telegram thật đến hạn (`#115`) đang chờ ghép kết quả chính thức.

### 7.2. Bài học kinh nghiệm

1. **Hợp đồng rõ ràng và kiểm tra 2 lớp tại biên dịch vụ giảm mạnh lỗi tích hợp:** Việc ép `extra="forbid"` + `validate_pair` tại biên Core–AI và `check_live_contract.py` tại biên Gateway–Core giúp phát hiện ngay sai lệch (như lệch định dạng thời điểm UTC vs UTC+07 ở `#85` hay race condition phiên bản ở `#84`) thay vì để lỗi lan sang tầng khác.
2. **Thiết kế bất đồng bộ và chống trùng ngay ở tầng dữ liệu:** Kết hợp `202 Accepted` + `Location` với hàng đợi PostgreSQL (`FOR UPDATE SKIP LOCKED`, lease/fencing token, `Idempotency-Key`) giữ `acceptMs` dưới `50 ms` ngay cả khi AI chạy LLM mất hàng chục giây, đồng thời tránh tạo trùng lịch khi người dùng bấm lại hoặc mạng retry.
3. **Đánh giá trung thực trên dữ liệu thật trước khi bật LLM mặc định:** So sánh định lượng `rule` vs `qwen2.5:3b` trên 17 hội thoại và đo `cold`/`warm` giúp nhóm đưa ra quyết định kỹ thuật có căn cứ (giữ `rule` làm mặc định, `hybrid` kèm fallback để demo có kiểm soát) thay vì bật LLM một cách cảm tính.

### 7.3. Hướng phát triển

1. **Fine-tune LoRA tiếng Việt cho `Qwen2.5` (trọng tâm nâng cấp AI Service):**
   - Mở rộng tập dữ liệu hội thoại đặt lịch tiếng Việt có gán nhãn (bao phủ đa dạng ngày tương đối, teencode không dấu, nhiều lượt đổi ý/phản đối, tin ngoài lề và các ca cố tình thiếu ngày hoặc thiếu giờ).
   - Huấn luyện adapter **LoRA** cho `Qwen2.5` (`3B`/`7B`) với đầu ra JSON tuân thủ chặt `AnalyzeResult`, tập trung triệt tiêu hai nhóm lỗi đã quan sát ở bản zero-shot: tự bịa ngày/giờ khi thiếu dữ kiện (`AI-16`, `AI-17`) và ảo giác `leadMinutes` (`AI-13`).
   - Đánh giá đối chiếu 3 mô hình (`rule` vs `Qwen2.5 base` vs `Qwen2.5 LoRA`) trên cùng bộ test tách biệt (train/val/test) và tối ưu lượng tử hóa / warm-pool để giảm độ trễ suy luận.
2. **Hoàn thiện quản trị và mở rộng kênh thông báo:** Triển khai 4 API quản trị Admin đã có trong OpenAPI, hỗ trợ thêm kênh gửi nhắc ngoài Telegram (Email, Web Push, Zalo/Slack) trên cùng kiến trúc sự kiện `ReminderEvent`.
3. **Tăng cường vận hành và quan sát hệ thống (Observability):** Chuẩn hóa log có cấu trúc gắn `requestId` xuyên suốt Gateway → Core → AI → Notification, bổ sung dashboard metrics (Prometheus/Grafana) theo dõi độ trễ hàng đợi phân tích, tỷ lệ fallback AI và tỷ lệ gửi Telegram thành công.

---

## 8. Bảng đóng góp cá nhân

Các mục dưới đây tổng hợp dựa trên lịch sử commit/PR đã merge vào `main` (`a1d6b9b`) và các nhánh Tuần 15 của TV3. Phần Tuần 15 của TV1, TV2, TV4 để khung chờ thành viên tự điền đúng PR/commit/review sau khi hoàn tất.

| Thành viên | Vai trò chính | Đóng góp đã xác nhận (Issue / PR / Commit) | Bằng chứng cụ thể |
| --- | --- | --- | --- |
| **TV1** (`Đặng Trần Tiến`, phối hợp điều phối `TKNwork`) | Core Service, CSDL, hợp đồng API & tích hợp Gateway | - Tuần 13: Nền tảng tài khoản, phiên, phòng, thành viên, chat (`#16`, `#21`, PR `#35`, `#44`, commit `b585b40`, `e2ae9b2`).<br>- Tuần 14: Lưu trữ `analysis_runs`/`reminders` (`#46`, PR `#87`, `192ec5f`), tiếp nhận phân tích & chống trùng 3 lớp (`#47`, `1fcaee7`), gọi AI & công bố kết quả (`#48`, `c79a0ed`), lọc/phân trang lịch (`#49`, PR `#90`, `cb01e45`), đổi/hủy lịch với `If-Match` (`#50`, `c0cad0b`), phát sự kiện Notification (`#51`, PR `#92`, `e230493`), đối chiếu 17 thao tác Swagger live (`#52`, PR `#93`, `f84c12a`), tích hợp Core MVP lên `main` (PR `#101`, `49f2db0`).<br>- *[Chờ TV1 bổ sung PR/commit/review Tuần 15 từ `#106`, `#107`, `#108`, `#110`]* | [06-kiem-thu-core-tuan-13.md](06-kiem-thu-core-tuan-13.md), [07-luu-tru-core-tuan-14.md](07-luu-tru-core-tuan-14.md), [08-tiep-nhan-phan-tich-core-tuan-14.md](08-tiep-nhan-phan-tich-core-tuan-14.md), [10-ma-tran-api-tuan-14.md](10-ma-tran-api-tuan-14.md). |
| **TV2** (`DungHz`) | Web React & kiểm thử hành trình UI | - Tuần 13: Màn hình đăng nhập, phòng chat, thêm thành viên bằng `userId` và bộ test nền (PR `#42`, `edc1ae4`).<br>- Tuần 14: Kích hoạt `@AI` (`#54`, PR `#74`, `3a989fd`), poll trạng thái `Location` (`#55`, PR `#81`, `4d37c05`), hiển thị thẻ lịch & tin căn cứ (`#56`, PR `#82`, `952ae03`), đổi/hủy lịch + xử lý xung đột `412` (`#57`, PR `#84`, `1a2838b`), diễn tập UI 3 vai trò & live E2E (`#58`, PR `#85`, `9b453d3`).<br>- Tuần 15 (đã merge): Redesign UI toàn bộ ứng dụng và thêm tính năng Lịch cá nhân (PR `#117`, `4768370`, `3b854c6`).<br>- *[Chờ TV2 bổ sung kết quả nghiệm thu Web cuối kỳ và PR/review Tuần 15]* | [08-kiem-thu-web-tuan-14.md](08-kiem-thu-web-tuan-14.md), PR `#117` (`a1d6b9b`). |
| **TV3** (`MinhTuan16-02` / `MinhTuan`) | AI Service, đánh giá định lượng & tổng hợp báo cáo cuối kỳ | - Tuần 13: Chốt schema Core–AI (`#26`, PR `#36`, `8ed8d98`), xử lý hội thoại chốt giờ (`#27`, PR `#37`, `725bf69`), xử lý nhánh cần hỏi lại (`#28`, PR `#38`, `466dd74`).<br>- Tuần 14: Tập 17 hội thoại tiếng Việt `vn_dataset.json` (`#60`, PR `#75`, `562d1fd`), giữ chi tiết khi đổi giờ (`#61`, PR `#76`, `6a9af70`), quy tắc phân biệt hỏi lại/`no_action` (`#62`, PR `#77`, `ee3b340`), kiểm thử hợp đồng 3 nhóm lỗi (`#63`, PR `#78`, `17d1bd7`), script đánh giá & báo cáo lỗi `B-01..B-10` (`#64`, PR `#79`, `7062863`), tài liệu kiến trúc AI & README (`#65`, PR `#80`, `99f3cbe`).<br>- Tuần 15: Tích hợp `context_builder` + Hybrid Ollama `qwen2.5:3b` có fallback tự động (PR `#97`, merge `75f177a`, commit `38f5702`); chốt kiểm thử & bàn giao Hybrid (`#102` / PR `#118`, nhánh `docs/t15-11-hybrid-handover`); xây dựng script & đo thời gian xử lý bất đồng bộ `@AI` 3 pha `rule`/`hybrid cold`/`hybrid warm` (`#105`, nhánh `feat/t15-12-async-ai-latency`); tổng hợp báo cáo kỹ thuật cuối kỳ (`#111`, nhánh `docs/t15-07-final-technical-report`). | [05-trien-khai-song-song.md](05-trien-khai-song-song.md#kiến-trúc-ai-và-quyết-định-triển-khai-65), [12-kiem-thu-ai-tuan-15.md](12-kiem-thu-ai-tuan-15.md), [assets/kiem-thu-ai-tuan-15/](assets/kiem-thu-ai-tuan-15/pytest-ai.txt), `13-do-thoi-gian-xu-ly-ai-tuan-15.md` (`#105`), [14-bao-cao-ky-thuat-cuoi-ky.md](14-bao-cao-ky-thuat-cuoi-ky.md). |
| **TV4** (`TKNwork`) | Notification Service, kiểm thử tích hợp & review/merge toàn hệ thống | - Tuần 13: Liên kết tài khoản Telegram (`#29`, PR `#39`, `1bdeef2`), gửi tin thử Telegram (`#30`, PR `#40`, `9f6e836`), hợp đồng sự kiện `ReminderEvent` (`#31`, PR `#43`, `a856ae9`), mở rộng smoke kiểm thử Core (`#32`, PR `#45`, `b762991`).<br>- Tuần 14: Lưu `deliveries` (`#66`, PR `#83`, `023fc0e`), consumer Redis (`#67`, PR `#86`, `a353810`), áp dụng sự kiện theo phiên bản (`#68`, PR `#95`, `ff64555`), hủy lượt gửi cũ trước khi gửi (`#69`, PR `#96`, `4768ec0`), gửi nhắc theo người nhận & retry (`#70`, PR `#98`, `8e7b17a`), kiểm thử tích hợp Gateway `N06` (`#71`, PR `#99`, `56d8ff3`), báo cáo kiểm thử Tuần 14 `N07` (`#72`, PR `#100`, `25237ab`); đồng thời review và sửa lỗi hồi quy tích hợp ở các PR `#84`, `#85`, `#97`, `#101`, `#117`.<br>- *[Chờ TV4 bổ sung PR/commit/review Tuần 15 từ `#104`, `#109`, `#115`]* | [09-kiem-thu-tich-hop-gateway-tuan-14.md](09-kiem-thu-tich-hop-gateway-tuan-14.md), [11-bao-cao-kiem-thu-tuan-14.md](11-bao-cao-kiem-thu-tuan-14.md), [assets/kiem-thu-tuan-14/](assets/kiem-thu-tuan-14/n06-gateway-integration.log). |
