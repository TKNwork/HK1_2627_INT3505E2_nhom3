# Kiểm thử tích hợp AI hybrid tuần 15

## Phạm vi

Bản tích hợp local dùng main `49f2db0`, mã PR [#97](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/pull/97) tại `2696708` và các thay đổi cấu hình trong worktree. PR dùng checkpoint Qwen2.5:3b đã huấn luyện sẵn qua Ollama. Bộ 17 hội thoại tiếng Việt là dữ liệu đánh giá.

## Kết quả đã xác nhận

| Hạng mục | Kết quả | Bằng chứng |
| --- | --- | --- |
| Pytest AI trên Python 3.12 | 170 đạt, 3 ca Ollama live bỏ qua trong lượt chạy hồi quy. | [Log pytest](assets/kiem-thu-ai-tuan-15/pytest-ai.txt) |
| Bộ luật mặc định | 17/17 ca khớp hoàn toàn trên bộ chuẩn hóa. | [Kết quả theo từng ca](assets/kiem-thu-ai-tuan-15/rule-dataset.json) |
| Gateway → Core → AI với Ollama mất kết nối | 3/3 ca đạt trên Docker và PostgreSQL. Ca `scheduled` có đúng một lịch. Ca `needs_clarification` có đúng một câu hỏi. Ca `no_action` không tạo lịch hoặc câu hỏi. | [Phản hồi Core và log fallback của AI](assets/kiem-thu-ai-tuan-15/gateway-fallback.txt) |

Trong lượt mô hình thật, Ollama 0.40.21 chạy Qwen2.5:3b trên CPU với context 4.096 token. [Thông tin checkpoint](assets/kiem-thu-ai-tuan-15/ollama-model.json)

| Hạng mục | Kết quả | Bằng chứng |
| --- | --- | --- |
| Qwen qua Gateway và PostgreSQL | 3/3 ca đạt qua API. Ca tạo lịch lưu 10:00 UTC+07, múi giờ Asia/Ho_Chi_Minh và nhắc trước 15 phút. Log của container AI ghi 3 phản hồi 200 và không ghi fallback. | [Trace và đối soát SQL](assets/kiem-thu-ai-tuan-15/gateway-ollama.txt) |
| Ba ca live khi bắt đầu với model chưa nạp | 2 đạt. Ca tạo lịch tương đối chạm timeout 60 giây, kích hoạt fallback và bị test đánh dấu lỗi. Ca hỏi lại mất 15,82 giây, ca bỏ qua mất 8,82 giây. | [Log lượt cold start](assets/kiem-thu-ai-tuan-15/pytest-ollama-live.txt) |

Lượt kiểm thử fallback qua Gateway dùng `AI_ENGINE=hybrid`, `OLLAMA_BASE_URL=http://127.0.0.1:1/v1` trong container AI và `AI_TIMEOUT_SECONDS=75` ở Core. Endpoint thử cố ý từ chối kết nối để xác minh chuyển sang bộ luật. Tất cả hội thoại trong phép thử là dữ liệu mẫu.

## So sánh trên 17 hội thoại

| Chỉ số | Bộ luật | Qwen2.5:3b gọi trực tiếp |
| --- | ---: | ---: |
| Kết quả hợp lệ theo hợp đồng | 17/17 | 17/17 |
| Đúng nhánh nghiệp vụ | 17/17 | 15/17 |
| Khớp toàn bộ trường theo fixture | 17/17 | 3/17 |

Qwen lệch danh sách tin nhắn căn cứ ở 8 ca, câu hỏi ở 4 ca, thời điểm bắt đầu ở 1 ca và số phút nhắc trước ở 1 ca. Cách tính khớp toàn bộ yêu cầu câu hỏi và danh sách ID trùng với fixture. [Kết quả chi tiết từng ca](assets/kiem-thu-ai-tuan-15/ollama-dataset.json)

- **AI-04:** Mốc ngày 06/12/2026 vẫn có trong ngữ cảnh, nhưng mô hình lấy ngày 10/12/2026 khi kết hợp với giờ 10:30 đã chốt.
- **AI-16:** Hội thoại có giờ 10:00 và thiếu ngày. Mô hình tự dùng ngày hiện tại và trả `scheduled`.
- **AI-17:** Hội thoại có ngày 19/12 và thiếu giờ. Mô hình tự điền 14:00 và trả `scheduled`.

Chạy lại ba ca live sau khi model đã nạp đạt **3/3**, với thời gian 17,53 giây cho tạo lịch, 12,64 giây cho hỏi lại và 8,60 giây cho bỏ qua. Đây là thời gian từng ca trên một máy CPU, chưa bao gồm phép thử dưới tải. [Log lượt warm](assets/kiem-thu-ai-tuan-15/pytest-ollama-warm.txt)

## Kết luận nghiệm thu

Tích hợp kỹ thuật Gateway → Core → AI → Ollama đã chạy được. Giữ `AI_ENGINE=rule` làm mặc định cho bản bảo vệ vì Qwen vẫn có thể tạo lịch sai thời điểm hoặc tự điền ngày giờ còn thiếu, dù đầu ra hợp lệ theo hợp đồng. Chế độ hybrid dùng để demo có kiểm soát. Nạp model trước buổi demo để giảm nguy cơ timeout lượt đầu. Trước khi bật hybrid mặc định, cần kiểm thử lại ba ca tạo lịch sai và bổ sung ca tương tự với hội thoại mới.

Xem [hướng dẫn chạy mô hình và cấu hình Core–AI](../services/ai/README.md#kiểm-thử-qwen25-qua-ollama).
