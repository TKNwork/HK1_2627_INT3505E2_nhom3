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
| `failed` | Telegram từ chối lâu dài hoặc đã hết số lần thử. |
| `sending` | Worker đã ghi nhận một lần thử và đang gửi. |
| `unknown` | Không xác định được Telegram đã nhận yêu cầu hay chưa. |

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

Xem [bảng các trường bắt buộc và cách chạy validator](../../docs/05-trien-khai-song-song.md#hợp-đồng-sự-kiện-lịch-nhắc-w13-18). `python -m worker --validate-event` kiểm tra từng JSON qua stdin.

## Redis Stream và worker · #67

Core #51 phát JSON sau khi PostgreSQL đã commit bằng `XADD smartschedule:reminders * payload <JSON>`. Khi phát lại, giữ nguyên `eventId` và JSON. Notification dùng consumer group `notification` và bắt đầu đọc từ `0-0` khi tạo group lần đầu. Giữ các entry chưa được xác nhận trong stream để worker có thể đọc lại.

Worker áp dụng cả ba loại sự kiện trong giao dịch PostgreSQL. Sau khi commit thành công hoặc xác định sự kiện cần bỏ qua, worker mới gửi `XACK`. Mỗi lần khởi động có tên consumer riêng. `XAUTOCLAIM` nhận lại các entry chưa được xác nhận sau 30 giây. Nếu lần trước đã commit, khóa DB giữ nguyên các lượt hiện có.

Payload sai được ghi log theo Redis stream ID, tên trường và loại lỗi, sau đó xác nhận để worker tiếp tục. `list_due_deliveries()` chỉ trả các lượt `pending` có `scheduled_at <= now()` theo đồng hồ PostgreSQL. Bước gửi Telegram sẽ dùng dữ liệu này ở issue tiếp theo.

### Quy tắc phiên bản · #68

Worker lấy khóa giao dịch theo `reminderId` trước khi đọc phiên bản đã áp dụng. Sự kiện phát lại được nhận diện theo `eventId`. Bản thấp hơn được bỏ qua. Cùng phiên bản hiện tại với ID khác được ghi log `version_conflict` kèm reminder ID và phiên bản.

Khi áp dụng bản mới, worker chuyển các lượt `pending` của phiên bản cũ sang `cancelled`, kể cả người vắng trong danh sách nhận mới. Lượt đã có kết quả giữ trạng thái lịch sử. Bản đổi tạo lượt theo danh sách người nhận và giờ mới. Bản hủy lưu phiên bản hủy trong bảng sự kiện.

| Kịch bản kiểm thử | Kết quả |
|---|---|
| Phát v1 hai lần, restart worker, phát lại v1 | Fixture một người nhận giữ đúng 1 lượt qua Redis 7 và PostgreSQL 17. |
| v2 đến trước v1, sau đó một ID khác cũng báo v2 | Chỉ có lượt v2 với giờ của v2. Log chứa `version_conflict`, reminder ID và phiên bản. |
| Hai luồng cùng áp dụng v1 với hai người nhận | Một giao dịch áp dụng, một nhận diện replay. Có đúng 2 lượt. Một reminder độc lập cũng chạy được với version 1. |
| Tạo → đổi → hủy | Lượt đang chờ bị hủy. Lượt đã gửi vẫn được lưu. Phiên bản hủy là bản mới nhất. |

Để chạy lại các ca PostgreSQL, đặt `RUN_NOTIFICATION_DB_TESTS=1` và chạy `python -m unittest discover -s tests -p test_reminder_versions.py -v` trong thư mục Notification. Ca Redis dùng ba JSON mẫu. Nghiệm thu sự kiện do Core phát chờ #51.

### Kiểm tra ngay trước khi gửi · #69

`list_due_deliveries()` trả ứng viên để worker chọn. N05 gọi `deliver_if_current(candidate, deliver)` ngay trước mỗi lần gửi hoặc thử lại. Hàm dùng cùng khóa giao dịch theo `reminderId` với consumer, đọc lại lượt và chỉ gọi `deliver(connection, row)` khi lượt còn `pending`, đã đến hạn và thuộc phiên bản đang có hiệu lực.

Callback ghi kết quả lần gửi trên connection được truyền vào. Worker giữ khóa qua lần gọi bot và commit kết quả, vì vậy sự kiện đổi hoặc hủy đã áp dụng sẽ chặn lần gửi từ ứng viên cũ. Nếu lần gửi lấy khóa trước, sự kiện hủy đợi giao dịch đó, rồi giữ lịch sử `sent`. Ranh giới này dựa vào thời điểm Notification **áp dụng** sự kiện, nên ca hủy qua API cần đối chiếu thêm độ trễ phát sự kiện từ Core. Nếu Telegram nhận tin nhưng PostgreSQL chưa commit kết quả, việc đối soát thuộc N05.

| Timeline fixture | Kết quả |
|---|---|
| `33000000-0000-4000-8000-000000000001` · v1 · `09:45 +07:00` → `33000000-0000-4000-8000-000000000002` · v2 · `10:45 +07:00` | Sender đã chọn v1 vẫn bị chặn sau khi v2 áp dụng. Chỉ v2 còn đủ điều kiện. |
| `33000000-0000-4000-8000-000000000003` · v3 · `sendAt=null` trước giờ gửi, sau đó phát lại v1 | Hết hạn vẫn có 0 lần gọi bot mô phỏng, kể cả người vắng trong danh sách hủy. |
| Gửi thành công rồi áp dụng v3 | Bot mô phỏng được gọi đúng một lần và bản ghi `sent` được giữ lại. |

Các ca gọi bot ở trên chạy bằng `test_reminder_versions.py` với PostgreSQL thật. Để kiểm tra timeline Redis, phát ba file mẫu `created → updated → cancelled` rồi phát lại `created` theo lệnh ở trên. Log ghi `applied` cho v1–v3 và `replay` cho v1 phát lại. Ca cập nhật qua API chờ #50 và #51.

### Chạy thử bằng Redis và PostgreSQL

Chạy từ thư mục dự án trong PowerShell với cấu hình Compose demo.

```powershell
docker compose up -d --build notification-worker
Get-Content -Raw services/notification/samples/reminder.created.json |
  docker compose exec -T redis redis-cli -x XADD smartschedule:reminders '*' payload
docker compose logs notification-worker
docker compose exec -T notification-db psql -U smartschedule -d smartschedule_notification -c "SELECT scheduled_at, status, scheduled_at <= now() AS due, count(*) FROM reminder_deliveries GROUP BY 1,2,3 ORDER BY 1"
```

Với lịch mẫu họp lúc 10:00, nhắc trước 15 phút, payload có `09:45:00+07:00` và PostgreSQL trả `02:45:00+00` khi hiển thị ở UTC. Để kiểm tra trước hạn, dùng bản sao fixture với ID mới và `sendAt` trong tương lai. Truy vấn phải trả `pending` và `due = false`. Có thể chạy `docker compose restart notification-worker` rồi kiểm tra lại.

Đã thử bằng Redis 7 và PostgreSQL 17 trong Docker với JSON mẫu. Hai payload lỗi (thiếu trường và `sendAt` là số) có log riêng. Worker vẫn ghi hai lượt cho mỗi lịch hợp lệ. Worker nhận lại một entry do consumer thử nghiệm đã đọc nhưng chưa xác nhận. Sau restart và phát lại, số lượt vẫn giữ nguyên. Ca sự kiện do Core phát qua Redis chờ #51.


## Gửi Telegram và đối soát (N05 · #70)

Worker dùng `TELEGRAM_BOT_TOKEN` và `TELEGRAM_BOT_USERNAME` trong `.env` local. Nếu chưa cấu hình token, worker vẫn nhận và lưu sự kiện Redis. Tái sử dụng bot và tài khoản demo đã liên kết từ tuần 13. Cấu hình bot theo [hướng dẫn dự án](../../docs/05-trien-khai-song-song.md#liên-kết-tài-khoản-với-telegram-w13-16).

- `scheduled_at` là giờ gửi dự kiến. Tin hiển thị **giờ nhắc** theo UTC+07:00 cùng mã phòng và mã lịch. Hợp đồng sự kiện hiện chưa có giờ họp hoặc tiêu đề.
- `sent_at` là thời điểm worker ghi nhận Telegram đã chấp nhận tin. `attempt_count` đếm số lần gửi đã bắt đầu. Người chưa liên kết được ghi `skipped/not_linked` và không phát sinh lần gọi.
- Khi gửi Telegram, Core và Notification worker dùng chung `NOTIFICATION_INTERNAL_API_KEY`. Worker kiểm tra tư cách thành viên hiện tại qua Core trước mỗi lần gửi. Lượt của người đã rời phòng hoặc bị xóa được ghi `cancelled/membership_removed` mà không đổi phiên bản lịch. Khi Core tạm thời không xác minh được, lượt tiếp tục ở `pending` và kiểm tra lại sau 30 giây.
- Khi Telegram trả `429`, thử tối đa ba lần tổng cộng. `next_attempt_at` lấy khoảng chờ lớn hơn giữa backoff (5 giây rồi 10 giây) và `retry_after`. Mỗi lần thử kiểm tra lại phiên bản đã áp dụng trước khi gọi Telegram. Các lỗi 4xx lâu dài như `403` kết thúc ở `failed`.
- Worker ghi `sending` trước khi gọi Telegram và giữ khóa cùng lịch cho đến khi lưu kết quả. Nếu timeout, phản hồi không đủ để xác nhận, hoặc worker chết sau khi ghi `sending`, kết quả thành `unknown` và cần đối chiếu chat demo trước khi xử lý tiếp. Worker chỉ tự retry khi biết Telegram đã từ chối yêu cầu. Phát lại lượt đã lưu `sent` không gọi bot lần nữa.

### Nghiệm thu

1. Từ `services/notification`, đặt `RUN_NOTIFICATION_DB_TESTS=1` và chạy `python -m unittest discover -s tests -p test_telegram_delivery.py -v` với Notification DB thử nghiệm. Trên PowerShell, đặt biến bằng `$env:RUN_NOTIFICATION_DB_TESTS = '1'` trước khi chạy lệnh Python.
2. Trên checkout tích hợp có Core outbox (#51), chạy stack bằng Docker Compose với bot tuần 13 đã cấu hình. Tạo phòng demo gồm một người đã liên kết và một người chưa liên kết, rồi tạo lịch từ Core với giờ gửi nhắc sắp đến hạn.
3. Đối chiếu tin nhắc nhận được với `scheduled_at`, `sent_at`, `attempt_count`, `status` và `result_detail` của từng người trong `reminder_deliveries`. Người đã liên kết có `sent`, người chưa liên kết có `skipped`. Khi bàn giao, thay mã người dùng bằng tên demo và che chat ID, khóa nội bộ và token.
