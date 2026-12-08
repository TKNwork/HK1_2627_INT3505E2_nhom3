# Bộ nộp SmartSchedule · Tuần 14

[Báo cáo tiến độ hai trang (PDF)](bao-cao-tien-do-tuan-14.pdf). Bản Core đã kiểm tra là [`f84c12a`](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/commit/f84c12a9b920726fb4261fca232181ca0d7929f1). [README đúng phiên bản](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/blob/f84c12a9b920726fb4261fca232181ca0d7929f1/BTL%20nhom%203/README.md) hướng dẫn khởi động Compose và seed. Bốn thành viên dùng [kịch bản demo](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/blob/36bce4b575c68daf17cea8cf2d72ef43a6af51c7/BTL%20nhom%203/docs/09-demo-va-du-phong-tuan-14.md) để phân lượt trình bày.

| Thành phần | Tài liệu và phạm vi |
|---|---|
| Slide | [PowerPoint 9 trang, W06 `36bce4b`](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/blob/36bce4b575c68daf17cea8cf2d72ef43a6af51c7/BTL%20nhom%203/docs/demo-tuan-14/SmartSchedule-Tuan-14-Demo.pptx). Bộ nộp giữ bản do TV2 bàn giao. |
| API | [Ma trận 17 thao tác](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/blob/f84c12a9b920726fb4261fca232181ca0d7929f1/BTL%20nhom%203/docs/10-ma-tran-api-tuan-14.md) và [OpenAPI](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/blob/f84c12a9b920726fb4261fca232181ca0d7929f1/BTL%20nhom%203/docs/api/openapi.yaml). Sau khi khởi động stack mặc định, mở [Swagger qua Gateway](http://127.0.0.1:8080/docs). |
| Test report Core | [PR #93](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/pull/93) và bảng kết quả bên dưới. [Tra lỗi và các ca theo endpoint](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/blob/f84c12a9b920726fb4261fca232181ca0d7929f1/BTL%20nhom%203/docs/10-ma-tran-api-tuan-14.md). |
| Web | [Báo cáo W05](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/blob/36bce4b575c68daf17cea8cf2d72ef43a6af51c7/BTL%20nhom%203/docs/08-kiem-thu-web-tuan-14.md) và [trace dự phòng của TV2](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/blob/36bce4b575c68daf17cea8cf2d72ef43a6af51c7/BTL%20nhom%203/docs/demo-tuan-14/backup/w14-proxy-live-trace.json). Trace ở bản Web riêng, không dùng để kết luận hành trình trình duyệt trên commit Core. |
| AI | [Hợp đồng, bộ luật và quyết định kiến trúc của TV3](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/blob/8762199836f1a26ea51f40d16a1740bfdc380160/BTL%20nhom%203/services/ai/README.md). [Bộ dữ liệu dùng chạy lại](../services/ai/samples/vn_dataset.json). |
| Notification | [Ba payload seed và kết quả phát lại](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/pull/92#issuecomment-7505908366), [validator và quy ước gửi lại](../services/notification/REMINDER_EVENT_CONTRACT.md). |
| Phụ thuộc | [Slide và kịch bản #59](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/59), [kiến trúc AI #65](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/65), [test report nhóm #72](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/72) và [phục hồi demo #73](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/73). |

## Test report ngày 08/12/2026

| Đối tượng | Môi trường và kết quả | Tái hiện |
|---|---|---|
| Core `f84c12a` | 68 passed, 1 cảnh báo deprecation Starlette/AnyIO. Test API cơ bản dùng DB giả; lưu trữ, tranh chấp, migration và outbox dùng PostgreSQL 17 riêng. Ca AI sai schema dùng phản hồi giả. | Cài requirements của Core, pytest và httpx. Đặt CORE_TEST_DSN trỏ DB test rồi chạy `python -m pytest tests` bằng Python 3.12. |
| Gateway, Core và AI `f84c12a` | Trả đủ 3 outcome, đọc lại cùng kết quả, số lịch/câu hỏi trong PostgreSQL khớp. Smoke tài khoản, phòng, chat đạt. Swagger trên Chrome gửi 201 và 401. | [Smoke AI](../tests/smoke_analysis_outcomes.py), [smoke Core](../tests/smoke_core.py), [smoke Swagger](../tests/smoke_swagger_ui.py). |
| Bộ phân tích AI `f84c12a` | Chạy lại 17 ca tiếng Việt, đúng 9/9 scheduled, 6/6 needs_clarification, 2/2 no_action. SHA-256 của dataset bắt đầu bằng `1c5ebde4b3f7`. | `docker compose exec -T ai python evaluate_dataset.py --format json` |
| Redis 7 và PostgreSQL 17, PR #92 | Ngắt Redis khi tạo/đổi/hủy, khôi phục, so ba payload với DB và chạy validator Notification. Gửi tin Telegram thật còn chờ TV4. | [Script hai pha](../tests/smoke_reminder_events.py) |
| Bộ slide W06 `36bce4b` | Đã kiểm tra cấu trúc PPTX và đếm 9 trang. Kịch bản W06 là tài liệu ở nhánh bàn giao của TV2. | Tải slide tại liên kết trong bảng trên. |

## Rà soát bàn giao

Ngày 08/12/2026, bộ nộp đã được đối chiếu với các commit ghim, kiểm tra đọc ẩn danh các tài liệu GitHub và chạy Swagger qua Gateway cục bộ. [Hướng dẫn phân vai](../docs/04.ke-hoach.md.md). TV1 phụ trách nhận xác nhận diễn tập từ TV2–TV4 trước buổi học. Báo cáo PDF ghi ảnh hưởng và bước tiếp theo cho các đầu vào còn mở.
