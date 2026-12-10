# Kiểm thử tích hợp Gateway tuần 14 (N06 · #71)

Từ `BTL nhom 3` trên checkout tích hợp có Core C02–C06, AI A04 và Notification N02–N05, chạy:

```powershell
node tests/smoke_notification_w14.mjs --report n06-trace.json
```

Cần Node.js 18+, Python 3 và Docker Compose 2.24.4+ đang hoạt động. Chạy từ thư mục dự án có `compose.yaml`. Nếu không truyền `--report`, script in JSON kết quả ra terminal. Assertion sai làm lệnh trả mã khác 0.

Script dựng một Docker Compose project riêng, cấp cổng Gateway tạm chỉ trên loopback, nạp tài khoản demo và tạo phòng mới cho mỗi lượt. Hai lượt dùng chung stack. Core, AI, Redis và PostgreSQL chạy thật. Worker dùng bot mô phỏng chỉ chấp nhận chat thử đã khai báo trong fixture. Script dọn container và volume của project thử khi kết thúc.

| Nhóm | Kiểm tra |
| --- | --- |
| Hồi quy tuần 13 | Kiểm tra API và Swagger qua Gateway bằng `tests/smoke_core.py --include-week14`. |
| `scheduled` | Gửi hội thoại chốt lịch, retry cùng khóa trả cùng run. Có đúng một lịch v1. Cùng một event tạo đúng hai lượt theo owner/member. Owner liên kết có `sent` một lần, member chưa liên kết có `skipped`. |
| Đổi/hủy | Giờ gửi v1 đã đến hạn. PATCH v2 chuyển giờ gửi sang tương lai. Hủy v3 khiến hai lượt v2 chuyển `cancelled` với 0 lần gọi bot; v3 không sinh lượt mới, lịch sử v1 giữ nguyên. |
| `needs_clarification` và `no_action` | Nhánh hỏi lại có đúng một tin AI. Hai nhánh đều không tạo lịch và không sinh event Notification. |
| Từ chối | Kiểm tra `422` input sai, `401` thiếu token, `403` outsider/member, `409` khi dùng lại khóa với payload khác, `412` version cũ và `428` thiếu version. Có `requestId`; các PATCH bị từ chối giữ v2 và giờ đã lưu. |

## Đối soát cho N07 (#72)

Mỗi lượt có `runTag`, `triggerMessageId`, `runId`, `reminderId` trong `scheduledJourney`. Ghép với `notification.events` theo từng phiên bản lịch. Script so khớp `eventId` của Core outbox đã xuất với bản ghi Notification đã nhận. Ghép `notification.deliveries` theo khóa `(reminderId, version, userId)` để đọc giờ dự kiến, giờ gửi, trạng thái và số lần thử. `rejections` giữ `requestId` của các ca lỗi.

Bằng chứng Telegram thật từ #70 được ghi riêng trong báo cáo nghiệm thu. Trace N06 dùng dữ liệu demo và bot mô phỏng.
