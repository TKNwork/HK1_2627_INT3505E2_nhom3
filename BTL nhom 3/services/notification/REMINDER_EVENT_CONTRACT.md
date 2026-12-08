# Hợp đồng Core–Notification · W13-18

Core (TV1) phát một đối tượng JSON cho mỗi lần tạo, đổi hoặc hủy lịch. Notification (TV4) đọc sự kiện bằng [`ReminderEvent`](worker.py). Dùng ba mẫu của cùng một lịch để đối chiếu payload từ Core và kiểm thử consumer.

- [`reminder.created`](samples/reminder.created.json) dùng `version: 1`.
- [`reminder.updated`](samples/reminder.updated.json) dùng `version: 2` và giờ gửi mới.
- [`reminder.cancelled`](samples/reminder.cancelled.json) dùng `version: 3` và `sendAt: null`.

## Core phát sự kiện

1. Lưu lịch hoặc thay đổi lịch, rồi phát sự kiện sau khi giao dịch đã commit. Payload dùng `reminderId`, `groupId` và `Reminder.version` đã lưu. Mỗi thay đổi thành công tăng phiên bản một lần. Cấp một UUID `eventId` cho sự kiện mới. Khi phát lại, giữ nguyên `eventId` và toàn bộ payload.
2. Chụp danh sách UUID tài khoản đang hoạt động trong phòng khi lưu phiên bản lịch, gồm chủ phòng và thành viên. Mỗi UUID xuất hiện một lần trong `recipientUserIds`. Notification tra chat ID của người nhận.
3. Khi tạo hoặc đổi lịch, Core áp mặc định nếu thiếu `leadMinutes` và lưu giá trị đã xác định. Tính `sendAt` bằng `startsAt` trừ số phút đã lưu theo thời điểm tuyệt đối. Gửi chuỗi ISO 8601 có độ lệch múi giờ hoặc `Z`. Khi hủy lịch, vẫn gửi trường `sendAt` với giá trị `null`.

### Nâng cấp Core đã có lịch

Migration `006_backfill_reminder_outbox.sql` bổ sung phiên bản hiện tại của các lịch `active` chưa tới giờ nhắc. Trigger và migration dùng chung hàm `enqueue_reminder_snapshot`. Lịch v1 tạo sự kiện `created`, phiên bản lớn hơn tạo `updated`. Thời điểm nâng cấp là lúc lấy danh sách thành viên đang hoạt động cho các lịch chưa có snapshot. Khóa duy nhất theo lịch và phiên bản giữ nguyên payload, eventId và trạng thái phát của các sự kiện đã tồn tại.

## Notification áp dụng sự kiện

Core áp mặc định 15 phút khi AI trả leadMinutes=null. Migration 005 chụp người nhận và payload vào
`reminder_outbox` cùng giao dịch ghi lịch. Service `core-outbox` dùng XADD vào stream
`smartschedule:reminders`, trường `payload`. Worker đánh dấu published_at sau khi Redis nhận.
Nếu worker dừng giữa hai bước, consumer nhận lại cùng eventId. Khi Redis phục hồi, worker
phát tiếp theo thứ tự phiên bản của từng lịch. [Worker Notification #67](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/67).

- Bỏ qua `eventId` đã xử lý. Theo từng `reminderId`, chỉ áp dụng phiên bản lớn hơn phiên bản mới nhất đã lưu. Nếu cùng phiên bản nhưng khác `eventId`, ghi nhận bất nhất và giữ trạng thái hiện tại.
- Khi nhận bản đổi hoặc hủy mới hơn, vô hiệu hóa mọi lượt cũ chưa gửi theo `reminderId` và `version`. Với bản hủy, xử lý cả lượt của người đã rời phòng dù UUID của họ vắng trong payload.

## Bàn giao dữ liệu Notification · #66

Migration `002_reminder_deliveries.sql` lưu sự kiện đã áp dụng vào `applied_reminder_events`.
Tra theo `event_id` để nhận diện phát lại và theo `(reminder_id, version)` để đối chiếu phiên bản.
Lưu cả phiên bản hủy khi không có lượt gửi. Consumer cần tuần tự hóa việc áp dụng theo lịch và ghi sự kiện cùng các thay đổi lượt gửi trong một giao dịch.

Mỗi dòng `reminder_deliveries` ứng với một `(reminder_id, version, user_id)`. Lấy `scheduled_at` từ `sendAt` của sự kiện tạo hoặc đổi. Có thể ghi lượt cho người chưa liên kết bot. Worker tra `telegram_links` theo `user_id` khi cần gửi.

| Trạng thái | Ý nghĩa |
|---|---|
| `pending` | Đang chờ giờ gửi. |
| `sent` | Đã gửi thành công và có thời điểm thực tế ở `sent_at`. |
| `skipped` | Bỏ qua người nhận, ví dụ chưa liên kết Telegram. |
| `cancelled` | Lượt chưa gửi đã bị vô hiệu hóa do lịch đổi hoặc hủy. |
| `failed` | Lần gửi thất bại. |

Ghi số lần thử ở `attempt_count` và nguyên nhân bỏ qua hoặc lỗi ở `result_detail`. Chỉ ghi mã hoặc mô tả đã lọc thông tin nhạy cảm.

### Tái hiện kiểm thử #66

Trong thư mục `services/notification`, cấu hình `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` trỏ tới PostgreSQL thử nghiệm. Đặt `RUN_NOTIFICATION_DB_TESTS=1` rồi chạy `python -m unittest discover -s tests -p test_delivery_migration.py -v`. Mỗi ca tạo một schema riêng rồi dọn khi kết thúc.

Đã kiểm tra bằng PostgreSQL 17 trong Docker với dữ liệu mẫu. Ca nâng cấp so sánh toàn bộ hàng liên kết Telegram trước và sau khi chạy migration hai lần. Chat ID được giữ nguyên và không in ra log. PostgreSQL từ chối lượt trùng cùng khóa nghiệp vụ. Bộ test Notification đạt 20/20 với Telegram mô phỏng.

Khi restart container Notification, truy vấn dưới đây trả cùng kết quả trước và sau restart: phiên bản 1 có một lượt `pending` và một lượt `sent`. Chạy lại `python -m worker` xác nhận kết nối DB và Redis.

```sql
SELECT version, status, count(*)
FROM reminder_deliveries
GROUP BY version, status
ORDER BY version, status;
```

Xem [bảng các trường bắt buộc và cách chạy validator](../../docs/05-trien-khai-song-song.md#hợp-đồng-sự-kiện-lịch-nhắc-w13-18). `python -m worker --validate-event` kiểm tra từng JSON qua stdin. Quy tắc dựa trên lịch sử sự kiện áp dụng khi tích hợp consumer.
