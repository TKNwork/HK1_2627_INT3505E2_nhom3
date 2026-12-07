# SmartSchedule AI Service

Dịch vụ phân tích hội thoại tiếng Việt nội bộ của SmartSchedule (`POST /internal/analyze`).

> **Trạng thái triển khai hiện tại (Pha 1 — Tuần 14):** AI Service chạy **bộ luật tiếng Việt (`analyzer.py`)**, hoàn toàn offline, không gọi mô hình LLM/Ollama và không lưu trạng thái (stateless). Kiến trúc Hybrid LLM (`context_builder` → `Ollama + Qwen2.5` → `validate_pair` + fallback `analyzer.py`) là định hướng mở rộng ở Pha 2.

## Luồng tích hợp dự kiến và biên AI đã kiểm thử

AI Service đã được kiểm thử độc lập. Điểm nối Core → AI và luồng tới Notification thuộc phần tích hợp của C03 (#48).

```text
Core Service (theo thiết kế lọc senderType=ai và sắp xếp seq tăng dần)
  └─► POST /internal/analyze
        ├─► Lớp 1a (schemas.py): Validate AnalyzeRequest (sai -> HTTP 422)
        ├─► Phân tích (analyzer.py): Bộ luật tiếng Việt R1..R8
        ├─► Lớp 1b (schemas.py): Validate AnalyzeResult
        └─► Lớp 2 (main.py): validate_pair(request, result) (UUID lạ -> HTTP 500 INVALID_AI_OUTPUT)
  ◄─ HTTP 200 AnalyzeResult (outcome, evidenceMessageIds, reminder | question)
```

- **AI Service** chỉ nhận ngữ cảnh hội thoại và trả `AnalyzeResult` (`scheduled` / `needs_clarification` / `no_action`) kèm `evidenceMessageIds`.
- **Core Service** chịu trách nhiệm lọc tin `senderType=ai`, lưu `AnalysisRun`, tạo `Reminder` (tự áp `leadMinutes` mặc định nếu `null`), gửi tin hỏi lại `senderType=ai` và phát sự kiện lịch nhắc qua Redis sang Notification.

## Cấu trúc thư mục

| Tệp / Thư mục | Vai trò |
| --- | --- |
| `main.py` | Ứng dụng FastAPI cung cấp `GET /health` và `POST /internal/analyze`, gọi `validate_pair` trước khi trả kết quả. |
| `schemas.py` | Hợp đồng nội bộ Core–AI (`AnalyzeRequest`, `AnalyzeResult`, `ReminderDraft`, `validate_pair`) với `extra="forbid"`. |
| `analyzer.py` | Bộ luật tiếng Việt trích xuất ngày, giờ, địa điểm, thời gian nhắc trước và phân loại 3 nhánh `outcome`. |
| `evaluate_dataset.py` | Script chạy đánh giá độc lập trên `samples/vn_dataset.json`, tách lỗi phân loại và lỗi trích xuất trường. |
| `run_demo.py` | CLI liệt kê và chạy thử từng ca (`AI-01`..`AI-17`) cho AI/Core/Web. |
| `samples/` | Tập dữ liệu chuẩn hóa `vn_dataset.json` (17 ca) và các cặp JSON mẫu (`resolved`, `clarify`, `no_action`). |
| `tests/` | Bộ kiểm thử tự động (`test_schema.py`, `test_vn_dataset.py`, `test_keep_details.py`, `test_clarify_rules.py`, `test_contract.py`, `test_evaluate_dataset.py`). |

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
