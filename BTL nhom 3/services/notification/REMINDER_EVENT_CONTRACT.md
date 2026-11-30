# Hợp đồng Core–Notification · W13-18

Core (TV1) phát một đối tượng JSON cho mỗi lần tạo, đổi hoặc hủy lịch. Notification (TV4) đọc sự kiện bằng [`ReminderEvent`](worker.py). Dùng ba mẫu của cùng một lịch để đối chiếu payload từ Core và kiểm thử consumer.

- [`reminder.created`](samples/reminder.created.json) dùng `version: 1`.
- [`reminder.updated`](samples/reminder.updated.json) dùng `version: 2` và giờ gửi mới.
- [`reminder.cancelled`](samples/reminder.cancelled.json) dùng `version: 3` và `sendAt: null`.

## Core phát sự kiện

1. Lưu lịch hoặc thay đổi lịch, rồi phát sự kiện sau khi giao dịch đã commit. Payload dùng `reminderId`, `groupId` và `Reminder.version` đã lưu. Mỗi thay đổi thành công tăng phiên bản một lần. Cấp một UUID `eventId` cho sự kiện mới. Khi phát lại, giữ nguyên `eventId` và toàn bộ payload.
2. Chụp danh sách UUID tài khoản đang hoạt động trong phòng khi lưu phiên bản lịch, gồm chủ phòng và thành viên. Mỗi UUID xuất hiện một lần trong `recipientUserIds`. Notification tra chat ID của người nhận.
3. Khi tạo hoặc đổi lịch, Core áp mặc định nếu thiếu `leadMinutes` và lưu giá trị đã xác định. Tính `sendAt` bằng `startsAt` trừ số phút đã lưu theo thời điểm tuyệt đối. Gửi chuỗi ISO 8601 có độ lệch múi giờ hoặc `Z`. Khi hủy lịch, vẫn gửi trường `sendAt` với giá trị `null`.

## Notification áp dụng sự kiện

- Bỏ qua `eventId` đã xử lý. Theo từng `reminderId`, chỉ áp dụng phiên bản lớn hơn phiên bản mới nhất đã lưu. Nếu cùng phiên bản nhưng khác `eventId`, ghi nhận bất nhất và giữ trạng thái hiện tại.
- Khi nhận bản đổi hoặc hủy mới hơn, vô hiệu hóa mọi lượt cũ chưa gửi theo `reminderId` và `version`. Với bản hủy, xử lý cả lượt của người đã rời phòng dù UUID của họ vắng trong payload.

Xem [bảng các trường bắt buộc và cách chạy validator](../../docs/05-trien-khai-song-song.md#hợp-đồng-sự-kiện-lịch-nhắc-w13-18). `python -m worker --validate-event` kiểm tra từng JSON qua stdin. Quy tắc dựa trên lịch sử sự kiện áp dụng khi tích hợp consumer.
