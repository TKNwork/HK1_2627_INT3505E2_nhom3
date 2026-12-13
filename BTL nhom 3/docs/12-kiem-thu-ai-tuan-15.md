# Kiểm thử tích hợp AI hybrid tuần 15 (Issue #102 / T15-11)

## 1. Phạm vi và đối chiếu PR #97

Tài liệu này chốt kết quả tích hợp, bằng chứng thực tế và nội dung bàn giao cho Issue **#102 (`[T15-11] Chốt tích hợp Hybrid Qwen2.5 cho PR #97`)**.

- **Mã nguồn nền:** PR [#97](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/pull/97) đã merge vào `main` tại `75f177a` (commit tích hợp `7cec000`, gồm 19 file: `context_builder.py`, `llm_client.py`, nhánh `hybrid` + fallback trong `analyzer.py`, cấu hình `compose.yaml` / `.env.example`, mở rộng `evaluate_dataset.py`, bộ test `test_hybrid_ollama.py` và bằng chứng chạy trên Docker/Ollama).
- **Xác minh bổ sung (T15-11):** Chạy lại toàn bộ hồi quy pytest AI, 3 ca live Ollama `qwen2.5:3b`, 1 ca fallback cục bộ, so sánh trực tiếp `rule` vs `hybrid` (`ollama`) trên đủ 17 ca `vn_dataset.json`, và tạo 1 mẫu demo Hybrid hoàn chỉnh. Tất cả tệp bằng chứng gốc của PR #97 được giữ nguyên trong `docs/assets/kiem-thu-ai-tuan-15/`.
- **Mô hình:** Checkpoint `qwen2.5:3b` đã huấn luyện sẵn qua Ollama (không fine-tune trên `vn_dataset.json`; bộ 17 hội thoại tiếng Việt chỉ dùng để đánh giá).

## 2. Cấu hình Docker Compose, Ollama và timeout Core–AI

Cấu hình chuẩn được định nghĩa trong [compose.yaml](../compose.yaml) và [.env.example](../.env.example):

| Biến môi trường | Dịch vụ | Giá trị mặc định | Giá trị khuyến nghị khi bật Hybrid | Vai trò |
| --- | --- | --- | --- | --- |
| `AI_ENGINE` | `ai` | `rule` | `hybrid` (chỉ bật khi demo có kiểm soát) | Chọn bộ luật mặc định (`rule`) hay gọi Ollama kèm fallback (`hybrid`). **Giữ mặc định `rule`.** |
| `OLLAMA_BASE_URL` | `ai` | `http://host.docker.internal:11434/v1` (Compose) / `http://localhost:11434/v1` (local) | Endpoint Ollama chạy trên host hoặc container cùng mạng Docker | API OpenAI-compatible Chat Completions của Ollama (`/v1/chat/completions`). |
| `OLLAMA_MODEL` | `ai` | `qwen2.5:3b` | `qwen2.5:3b` | Checkpoint SLM đã tải sẵn bằng `ollama pull qwen2.5:3b`. |
| `OLLAMA_TIMEOUT` | `ai` | `60` (giây) | `60` (giây) | Thời gian AI Service chờ Ollama trả lời trước khi ném `LLMClientError` và fallback sang `rule`. |
| `AI_TIMEOUT_SECONDS` | `core` | `15` (giây) | `75` (giây) | Thời gian Core chờ `POST /internal/analyze`. Khi bật Hybrid **phải lớn hơn `OLLAMA_TIMEOUT`** (ví dụ `75 > 60`) để AI kịp trả kết quả dự phòng nếu Ollama timeout. |
| `AI_API_KEY` | `ai` | rỗng | Để trống | Compose truyền biến này vào AI Service. Handler `POST /internal/analyze` hiện chưa kiểm tra giá trị này để xác thực. |

## 3. Bằng chứng kiểm thử thực tế đã xác nhận

### 3.1. Bộ kiểm thử hồi quy AI (`AI_ENGINE=rule` mặc định) và 3 ca live Ollama

| Hạng mục | Lượt PR #97 (`49f2db0` + PR #97) | Lượt xác minh T15-11 (`docs/t15-11-hybrid-handover`) | Bằng chứng |
| --- | --- | --- | --- |
| Pytest toàn bộ AI Service (mặc định `rule`) | **170 đạt**, 3 ca live bỏ qua (`19,28s`, Python 3.12). | **170 đạt**, 3 ca live bỏ qua khi không kết nối Ollama (`16,26s`, Python 3.13). | [PR #97](assets/kiem-thu-ai-tuan-15/pytest-ai.txt) · [T15-11](assets/kiem-thu-ai-tuan-15/t15-11-pytest-ai.txt) |
| 3 ca live Ollama — **Cold start** (chưa nạp model) | **2/3 đạt**. Ca tạo lịch tương đối chạm timeout `60,01s` → kích hoạt fallback (test gắn spy nên báo lỗi theo đúng kỳ vọng). Ca hỏi lại `15,82s`, ca bỏ qua `8,82s`. | Giữ nguyên log cold start gốc từ PR #97 để ghi nhận rủi ro nạp model lần đầu trên CPU. | [Log cold start PR #97](assets/kiem-thu-ai-tuan-15/pytest-ollama-live.txt) |
| 3 ca live Ollama — **Warm** (đã nạp model) | **3/3 đạt** (`39,33s`): tạo lịch `17,53s`, hỏi lại `12,64s`, bỏ qua `8,60s`. | **3/3 đạt** (`31,03s`): tạo lịch `17,33s`, hỏi lại `3,94s`, bỏ qua `3,45s`. | [PR #97 warm](assets/kiem-thu-ai-tuan-15/pytest-ollama-warm.txt) · [T15-11 live](assets/kiem-thu-ai-tuan-15/t15-11-pytest-ollama-live.txt) |
| Gateway → Core → AI → Ollama (Docker + PostgreSQL) | **3/3 đạt** (`scheduled`, `needs_clarification`, `no_action`). Ca tạo lịch lưu `10:00 UTC+07`, `Asia/Ho_Chi_Minh`, nhắc trước 15 phút; AI log 3 phản hồi `200 OK`, không fallback. | Tham chiếu trực tiếp trace Docker từ PR #97 (không thay đổi code Core/Gateway). | [Trace & SQL PR #97](assets/kiem-thu-ai-tuan-15/gateway-ollama.txt) · [Checkpoint](assets/kiem-thu-ai-tuan-15/ollama-model.json) |
| **Fallback tự động** khi Ollama lỗi/tắt/timeout | **3/3 đạt** qua Gateway (`AI_ENGINE=hybrid`, `OLLAMA_BASE_URL=http://127.0.0.1:1/v1`, `AI_TIMEOUT_SECONDS=75`). AI ghi `Hybrid LLM fallback: LLMClientError` và trả `200 OK`. | **Đạt** trên ca `AI-05` (`AI_ENGINE=hybrid`, `OLLAMA_BASE_URL=http://127.0.0.1:1/v1`, `OLLAMA_TIMEOUT=3`): log `WARNING:analyzer:Hybrid LLM fallback: LLMClientError`, trả đúng `scheduled` (`2026-12-08T10:00:00+07:00`, `Phòng A`, `leadMinutes: 15`). | [Gateway fallback PR #97](assets/kiem-thu-ai-tuan-15/gateway-fallback.txt) · [CLI fallback T15-11](assets/kiem-thu-ai-tuan-15/t15-11-hybrid-fallback.txt) |

### 3.2. Bảng so sánh trực tiếp `rule` vs `hybrid` (Qwen2.5:3b) trên đủ 17 hội thoại `vn_dataset.json`

Tổng hợp chỉ số trên toàn bộ 17 ca chuẩn hóa (`SHA-256` rút gọn `1c5ebde4b3f7`):

| Chỉ số | `rule` (mặc định) | `ollama` / `qwen2.5:3b` (PR #97) | `ollama` / `qwen2.5:3b` (T15-11) |
| --- | ---: | ---: | ---: |
| Hợp lệ theo hợp đồng (`validate_pair`) | **17/17** | 17/17 | 17/17 |
| Đúng nhánh nghiệp vụ (`outcome`) | **17/17** | 15/17 | 15/17 |
| Khớp toàn bộ 6 trường theo fixture (`exact_match`) | **17/17** | 3/17 | 4/17 |
| Lỗi phân loại (`outcome`) | 0 | 2 (`AI-16`, `AI-17`) | 2 (`AI-16`, `AI-17`) |
| Lỗi trích xuất `startsAt` | 0 | 1 (`AI-04`) | 0 *(lượt này khớp)* |
| Lỗi trích xuất `leadMinutes` | 0 | 1 (`AI-13`) | 1 (`AI-13`) |
| Lỗi trích xuất `location` | 0 | 0 | 0 |
| Lệch câu hỏi (`question`) | 0 | 4 (`AI-02`, `AI-08`, `AI-09`, `AI-10`) | 4 (`AI-02`, `AI-08`, `AI-09`, `AI-10`) |
| Lệch danh sách ID căn cứ (`evidenceMessageIds`) | 0 | 8 | 8 |

Bằng chứng JSON chi tiết: [rule PR #97](assets/kiem-thu-ai-tuan-15/rule-dataset.json), [ollama PR #97](assets/kiem-thu-ai-tuan-15/ollama-dataset.json), [rule T15-11](assets/kiem-thu-ai-tuan-15/t15-11-rule-dataset.json), [ollama T15-11](assets/kiem-thu-ai-tuan-15/t15-11-ollama-dataset.json).

Chi tiết đối chiếu từng ca (`AI-01`..`AI-17`):

| Mã ca | Nhánh chuẩn (`expected`) | `rule` | `hybrid` / Qwen2.5:3b (T15-11) | Đối chiếu PR #97 & ghi chú thực tế |
| --- | --- | --- | --- | --- |
| `AI-01` | `scheduled` | Khớp 6/6 | Đúng nhánh & lịch; lệch `evidenceMessageIds` | Giống PR #97 (Qwen gom cả tin đề xuất + tin chốt). |
| `AI-02` | `needs_clarification` | Khớp 6/6 | Đúng nhánh & ID; lệch câu chữ `question` | Giống PR #97 (diễn đạt câu hỏi tự do). |
| `AI-03` | `scheduled` | Khớp 6/6 | Đúng nhánh & lịch; lệch `evidenceMessageIds` | Giống PR #97. |
| `AI-04` | `scheduled` | Khớp 6/6 | **Khớp 6/6** (`2026-12-06T10:30:00+07:00`) | **Khác PR #97:** ở PR #97 Qwen **sai ngày** (`2026-12-10` thay vì `2026-12-06`), cho thấy tính bất ổn định khi kết hợp ngày từ tin cũ. |
| `AI-05` | `scheduled` | Khớp 6/6 | Đúng nhánh & lịch; lệch `evidenceMessageIds` | Giống PR #97. |
| `AI-06` | `scheduled` | Khớp 6/6 | Đúng nhánh & lịch; lệch `evidenceMessageIds` | Giống PR #97. |
| `AI-07` | `scheduled` | Khớp 6/6 | Đúng nhánh & lịch; lệch `evidenceMessageIds` | Giống PR #97. |
| `AI-08` | `needs_clarification` | Khớp 6/6 | Đúng nhánh & ID; lệch câu chữ `question` | Giống PR #97. |
| `AI-09` | `needs_clarification` | Khớp 6/6 | Đúng nhánh & ID; lệch câu chữ `question` | Giống PR #97. |
| `AI-10` | `needs_clarification` | Khớp 6/6 | Đúng nhánh; lệch `question`, `evidenceMessageIds` | Giống PR #97. |
| `AI-11` | `no_action` | Khớp 6/6 | **Khớp 6/6** | Giống PR #97. |
| `AI-12` | `no_action` | Khớp 6/6 | **Khớp 6/6** | Giống PR #97. |
| `AI-13` | `scheduled` | Khớp 6/6 | **Ảo giác `leadMinutes=15`** (chuẩn `null`); lệch ID | Giống PR #97 (tự điền nhắc trước 15 phút dù chat không nêu). |
| `AI-14` | `scheduled` | Khớp 6/6 | Đúng nhánh & lịch; lệch `evidenceMessageIds` | Giống PR #97. |
| `AI-15` | `scheduled` | Khớp 6/6 | **Khớp 6/6** | Giống PR #97. |
| `AI-16` | `needs_clarification` | Khớp 6/6 | **Sai nhánh → `scheduled`**, tự điền ngày chạy `2026-12-11T10:00:00+07:00` | Giống PR #97 (ở PR #97 tự điền ngày chạy `2026-12-10T10:00:00+07:00`). |
| `AI-17` | `needs_clarification` | Khớp 6/6 | **Sai nhánh → `scheduled`**, tự bịa giờ `2026-12-19T13:00:00+07:00` | Giống PR #97 (ở PR #97 tự bịa giờ `2026-12-19T14:00:00+07:00`). |

## 4. Ghi nhận hiện tượng thực tế khi chạy Qwen2.5:3b

1. **Độ trễ cold start vs warm:**
   - Khi mô hình chưa được nạp vào RAM/VRAM trên máy CPU, lượt gọi đầu chạm ngưỡng `OLLAMA_TIMEOUT=60s` (`60,01s` trong [pytest-ollama-live.txt](assets/kiem-thu-ai-tuan-15/pytest-ollama-live.txt)) và tự động kích hoạt fallback sang `rule`.
   - Sau khi mô hình đã nạp (warm), độ trễ giảm mạnh xuống `8,60s–17,53s` (PR #97) và `3,45s–17,33s` (T15-11). Cần chạy warm-up (nạp sẵn `qwen2.5:3b`) trước buổi demo và giữ `AI_TIMEOUT_SECONDS=75` ở Core khi chạy Hybrid.
2. **Phân tích các ca Qwen làm sai / ảo giác:**
   - **Sai ngày không ổn định (`AI-04`):** Dù ngày `06/12/2026` có trong hội thoại, ở lượt PR #97 mô hình vẫn lấy nhầm ngày `10/12/2026` (ngày hệ thống khi chạy) để ghép với giờ `10:30`; lượt T15-11 lại ra đúng `06/12/2026`.
   - **Tự điền dữ kiện thiếu / ảo giác tạo lịch (`AI-16`, `AI-17`):** `AI-16` chỉ có `10:00` (thiếu ngày) nhưng Qwen tự lấy ngày hiện tại (`10/12` ở PR #97, `11/12` ở T15-11) để tạo lịch. `AI-17` chỉ có ngày `19/12` (thiếu giờ) nhưng Qwen tự bịa giờ (`14:00` ở PR #97, `13:00` ở T15-11) và trả `scheduled` thay vì `needs_clarification`.
   - **Ảo giác số phút nhắc trước (`AI-13`):** Hội thoại không đề cập nhắc trước (`leadMinutes: null`), nhưng Qwen tự điền `15` ở cả hai lượt chạy (nhiễu từ ví dụ minh họa trong prompt).
   - **Lệch hình thức không gây sai lịch:** 8 ca lệch `evidenceMessageIds` (Qwen thường gom thêm tin đề xuất bên cạnh tin chốt, tất cả đều là UUID có thật qua `validate_pair`) và 4 ca lệch câu chữ `question` (diễn đạt tiếng Việt tự nhiên thay vì khuôn mẫu cố định của fixture).

## 5. Mẫu demo Hybrid chuẩn bị sẵn

Mẫu demo thể hiện điểm mạnh của Hybrid + `context_builder` (lọc nhiễu `"haha"`, chuẩn hóa teencode `"mn"`, giải ngày tương đối `"Tối mai 8h"` và trích xuất nền tảng họp online `"Google Meet"`):

- **Input:** [services/ai/samples/hybrid_demo.request.json](../services/ai/samples/hybrid_demo.request.json)
- **Lệnh chạy (từ thư mục `BTL nhom 3`, yêu cầu Ollama đang chạy `qwen2.5:3b`):**
  ```powershell
  $env:AI_ENGINE = 'hybrid'
  $env:OLLAMA_BASE_URL = 'http://localhost:11434/v1'
  $env:OLLAMA_MODEL = 'qwen2.5:3b'
  $env:OLLAMA_TIMEOUT = '60'
  python services/ai/run_demo.py --input services/ai/samples/hybrid_demo.request.json --output services/ai/outputs/hybrid_demo.result.json
  ```
- **Output thực tế đã chạy (ngày 11/12/2026):** [services/ai/outputs/hybrid_demo.result.json](../services/ai/outputs/hybrid_demo.result.json)
  ```json
  {
    "outcome": "scheduled",
    "evidenceMessageIds": [
      "dd000000-0000-4000-8000-000000000001",
      "dd000000-0000-4000-8000-000000000002",
      "dd000000-0000-4000-8000-000000000003"
    ],
    "reminder": {
      "title": "Họp nhóm",
      "startsAt": "2026-12-12T20:00:00+07:00",
      "timezone": "Asia/Ho_Chi_Minh",
      "leadMinutes": 15,
      "location": "Google Meet"
    },
    "question": null
  }
  ```

## 6. Kết luận nghiệm thu và bàn giao

**Quyết định cấu hình mặc định:** Giữ **`AI_ENGINE=rule`** làm mặc định cho bản bảo vệ và kiểm thử hồi quy vì bộ luật đạt 17/17 tất định, không có rủi ro tự bịa ngày/giờ (`AI-16`, `AI-17`), sai ngày (`AI-04`) hay chạm timeout cold start như `qwen2.5:3b`. Chế độ `hybrid` được tích hợp đầy đủ kèm fallback tự động để **demo có kiểm soát** (nhớ warm-up model và đặt `AI_TIMEOUT_SECONDS=75`).

**Đối chiếu PR #97 và bàn giao cho các issue kế tiếp:**

| Issue tiếp nhận | Hạng mục bàn giao từ #102 (T15-11) & PR #97 | Lưu ý tích hợp |
| --- | --- | --- |
| **#103 (`T15-13`)** | Cấu hình `compose.yaml` / `.env.example`, hướng dẫn chạy `AI_ENGINE=rule` mặc định và chuyển sang `hybrid` khi demo; kịch bản mẫu `hybrid_demo.request.json` + lệnh chạy tái hiện được. | Chạy warm-up `qwen2.5:3b` trước buổi demo; nếu tắt Ollama, hệ thống tự fallback về `rule` và vẫn trả `200 OK`. |
| **#105 (`T15-12`)** | Bộ bằng chứng định lượng 17 ca (`rule` 17/17 vs `qwen2.5:3b` 15/17 đúng nhánh, 3–4/17 khớp tuyệt đối), phân tích trung thực lỗi cold start và ảo giác (`AI-04`, `AI-13`, `AI-16`, `AI-17`) để đưa vào báo cáo/slide bảo vệ. | Trình bày rõ vai trò kiến trúc Hybrid (tầng `validate_pair` + fallback bảo vệ hợp đồng Core–AI) và lý do giữ `AI_ENGINE=rule` mặc định. |
| **#111 (`T15-07`)** | Xác nhận hợp đồng `POST /internal/analyze` (`AnalyzeRequest` / `AnalyzeResult`), bộ kiểm thử hồi quy AI (`170 passed` khi `rule`) và ràng buộc timeout `AI_TIMEOUT_SECONDS > OLLAMA_TIMEOUT` khi kiểm thử tích hợp đầu cuối. | Mặc định kiểm thử tích hợp toàn hệ thống dùng `AI_ENGINE=rule` (`AI_TIMEOUT_SECONDS=15`); nếu kiểm thử nhánh Hybrid qua Gateway thì nâng `AI_TIMEOUT_SECONDS=75`. |

Xem thêm [hướng dẫn chạy mô hình và cấu hình Core–AI](../services/ai/README.md#kiểm-thử-qwen25-qua-ollama).
