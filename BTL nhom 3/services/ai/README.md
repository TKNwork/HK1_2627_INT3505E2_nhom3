# SmartSchedule AI Service

Dịch vụ phân tích hội thoại tiếng Việt nội bộ của SmartSchedule (`POST /internal/analyze`).

Chế độ mặc định `AI_ENGINE=rule` chạy bộ luật tiếng Việt. Chế độ `hybrid` chuẩn hóa hội thoại, gọi checkpoint `qwen2.5:3b` có sẵn qua Ollama, ánh xạ lại ID tin nhắn và kiểm tra `AnalyzeResult`. Khi kết nối Ollama hoặc phản hồi không hợp lệ, dịch vụ chạy lại bằng bộ luật. Core lưu kết quả và tạo lịch hoặc câu hỏi theo hợp đồng hiện có.

## Kiểm thử Qwen2.5 qua Ollama

Khởi động Ollama trên máy phát triển và tải model bằng `ollama pull qwen2.5:3b`. Chạy từ thư mục `BTL nhom 3` với các dependency kiểm thử đã cài:

```powershell
$env:OLLAMA_BASE_URL = 'http://localhost:11434/v1'
$env:OLLAMA_MODEL = 'qwen2.5:3b'
python -m pytest services/ai/tests/test_hybrid_ollama.py -k live_ollama -rs --durations=3
python services/ai/evaluate_dataset.py --engine rule --strict --format json
python services/ai/evaluate_dataset.py --engine ollama --strict --format json
```

Ba ca live kiểm tra tạo lịch, hỏi lại và bỏ qua. Kết quả `SKIPPED` nghĩa là test chưa gọi được model. Lệnh `--engine ollama` dùng trực tiếp model trên 17 ca chuẩn hóa và ghi lỗi từng ca. Báo cáo chấm khớp chính xác cả câu hỏi và danh sách ID, nên cần xem cả phần phân loại và trích xuất khi đọc kết quả.

Để chạy Core và AI bằng Docker Desktop với Ollama trên host, thiết lập các biến dưới đây trước khi khởi động Compose. Với Ollama chạy trong một container khác trên cùng mạng Docker, dùng tên container Ollama trong URL. Dùng địa chỉ local hoặc mạng riêng vì request chứa nội dung hội thoại.

```powershell
$env:AI_ENGINE = 'hybrid'
$env:OLLAMA_BASE_URL = 'http://host.docker.internal:11434/v1'
$env:OLLAMA_MODEL = 'qwen2.5:3b'
$env:OLLAMA_TIMEOUT = '60'
$env:AI_TIMEOUT_SECONDS = '75'
docker compose up -d --build --wait gateway ai
```

Giữ thời gian chờ của Core lớn hơn thời gian chờ Ollama để AI còn thời gian trả kết quả dự phòng. Khi nghiệm thu qua Gateway, chạy `tests/smoke_analysis_outcomes.py --wait-timeout 90` từ môi trường có kết nối PostgreSQL của Core. Đối chiếu log `POST /v1/chat/completions` tại Ollama và log `Hybrid LLM fallback` của AI để xác nhận nhánh đã chạy.

Xem [kết quả nghiệm thu tuần 15](../../docs/12-kiem-thu-ai-tuan-15.md) để đối chiếu số liệu mô hình, cold start, bảng so sánh 17 ca và các ca tạo lịch sai đã xác minh.

### Chạy mẫu demo Hybrid và thử fallback cục bộ

Từ thư mục `BTL nhom 3`:

```powershell
# Mẫu demo Hybrid (cần Ollama đang chạy qwen2.5:3b; lưu output tại outputs/hybrid_demo.result.json)
$env:AI_ENGINE = 'hybrid'
$env:OLLAMA_BASE_URL = 'http://localhost:11434/v1'
$env:OLLAMA_MODEL = 'qwen2.5:3b'
$env:OLLAMA_TIMEOUT = '60'
python services/ai/run_demo.py --input services/ai/samples/hybrid_demo.request.json --output services/ai/outputs/hybrid_demo.result.json

# Thử fallback tự động về bộ luật khi Ollama không kết nối được (cổng đóng 127.0.0.1:1)
$env:AI_ENGINE = 'hybrid'
$env:OLLAMA_BASE_URL = 'http://127.0.0.1:1/v1'
$env:OLLAMA_TIMEOUT = '3'
$fallbackOutput = Join-Path $env:TEMP 'smartschedule-ai-05-fallback.json'
python services/ai/run_demo.py --case AI-05 --output $fallbackOutput
```

Lượt CLI đạt khi log có `Hybrid LLM fallback: LLMClientError` và tệp kết quả ghi `outcome: scheduled`, giờ bắt đầu `2026-12-08T10:00:00+07:00`, địa điểm `Phòng A` và nhắc trước 15 phút.

> Giữ mặc định `AI_ENGINE=rule` khi chạy hồi quy hoặc khởi động môi trường bảo vệ. Chỉ bật `AI_ENGINE=hybrid` cho kịch bản demo có kiểm soát (nạp sẵn `qwen2.5:3b` trước khi demo).

## Cấu trúc thư mục

| Tệp / Thư mục | Vai trò |
| --- | --- |
| `main.py` | Ứng dụng FastAPI cung cấp `GET /health` và `POST /internal/analyze`, gọi `validate_pair` trước khi trả kết quả. |
| `schemas.py` | Hợp đồng nội bộ Core–AI (`AnalyzeRequest`, `AnalyzeResult`, `ReminderDraft`, `validate_pair`) với `extra="forbid"`. |
| `analyzer.py` | Bộ luật tiếng Việt trích xuất ngày, giờ, địa điểm, thời gian nhắc trước, phân loại 3 nhánh `outcome`, và bộ điều phối `AI_ENGINE=rule\|hybrid` kèm fallback tự động. |
| `context_builder.py` | Tiền xử lý hội thoại cho nhánh Hybrid: lọc nhiễu, chuẩn hóa teencode, gợi ý ngày/giờ tương đối và ánh xạ Short-ID (`M01..M50`) chống ảo giác UUID. |
| `llm_client.py` | Client gọi Ollama OpenAI-compatible (`/v1/chat/completions`) cho `qwen2.5:3b`, kiểm tra chặt JSON, `AnalyzeResult` và `validate_pair`. |
| `evaluate_dataset.py` | Script chạy đánh giá độc lập trên `samples/vn_dataset.json` (`--engine rule\|ollama`), tách lỗi phân loại và lỗi trích xuất trường. |
| `run_demo.py` | CLI liệt kê và chạy thử từng ca (`AI-01`..`AI-17`) hoặc file JSON riêng (ví dụ `samples/hybrid_demo.request.json`) cho AI/Core/Web. |
| `samples/` | Tập dữ liệu chuẩn hóa `vn_dataset.json` (17 ca), các cặp JSON mẫu (`resolved`, `clarify`, `no_action`) và `hybrid_demo.request.json`. |
| `outputs/` | Kết quả chạy mẫu (`resolved.result.json`, `clarify.result.json`, `hybrid_demo.result.json`). |
| `tests/` | Bộ kiểm thử tự động (`test_schema.py`, `test_vn_dataset.py`, `test_keep_details.py`, `test_clarify_rules.py`, `test_contract.py`, `test_evaluate_dataset.py`, `test_hybrid_ollama.py`). |

## Chạy local và kiểm thử

Từ thư mục gốc repo:

```powershell
# 1. Cài dependency và chạy bộ kiểm thử
python -m pip install -r "BTL nhom 3/services/ai/requirements.txt" pytest httpx tzdata
python -m pytest "BTL nhom 3/services/ai/tests" -v

# 2. Chạy báo cáo đánh giá trên 17 ca chuẩn hóa (17/17 khớp hoàn toàn)
python "BTL nhom 3/services/ai/evaluate_dataset.py"

# 3. Xem danh sách hoặc chạy thử 1 ca cụ thể (ví dụ AI-05, AI-10)
python "BTL nhom 3/services/ai/run_demo.py" --list-cases
python "BTL nhom 3/services/ai/run_demo.py" --case AI-05
```

Chạy HTTP server độc lập tại cổng `8001` (từ thư mục `BTL nhom 3/services/ai`):

```powershell
uvicorn main:app --host 0.0.0.0 --port 8001
```

## Tài liệu chi tiết

Xem đầy đủ sơ đồ luồng Core ↔ AI ↔ Notification, so sánh thiết kế SLM/LLM vs bộ luật, giới hạn thực tế (`L-01..L-05`), 2 ví dụ đầu vào/đầu ra (`AI-05`, `AI-10`) và bảng kết quả đánh giá tại [docs/05-trien-khai-song-song.md](../../docs/05-trien-khai-song-song.md#kiến-trúc-ai-và-quyết-định-triển-khai-65).
