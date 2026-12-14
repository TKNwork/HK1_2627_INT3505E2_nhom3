# Chuyển API danh sách lịch phòng từ v1 sang v2

**T15-04 · [#107](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/107) · TV1 thiết kế, TV2 rà soát phía Web**

Nếu đổi `startsAt` thành `startTime` ngay trên v1, Web hiện tại sẽ từ chối cả trang lịch dù HTTP trả `200`. Phương án đề xuất là mở đường dẫn v2 riêng, giữ v1 trong thời gian chuyển đổi và ánh xạ dữ liệu về `startsAt` trước khi Web xử lý.

Đây là kịch bản thiết kế dựa trên [bản ứng viên `5c37de3`](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/commit/5c37de35ecf84b56dde156d99fdc5b6adf0550fd). Repo hiện chỉ phục vụ v1. Mẫu v2 và đoạn chuyển đổi chỉ chạy trong bài minh họa.

## 1. Hai phản hồi cho cùng một lịch

| | V1 hiện tại | V2 đề xuất |
| --- | --- | --- |
| Đường dẫn | `GET /api/v1/groups/{groupId}/reminders` | `GET /api/v2/groups/{groupId}/reminders` |
| Trường bắt buộc | `items[].startsAt` | `items[].startTime` |
| Phản hồi `200 application/json` | [reminders-v1.json](assets/api-versioning/reminders-v1.json) | [reminders-v2.json](assets/api-versioning/reminders-v2.json) |

Cả hai mẫu dùng `?status=active&limit=20` và cùng `groupId`. Đây là dòng duy nhất thay đổi trong phần tử đầu tiên của `items`.

```diff
- "startsAt": "2026-12-15T09:00:00+07:00",
+ "startTime": "2026-12-15T09:00:00+07:00",
```

Giờ họp vẫn là **09:00 ngày 15/12/2026** tại `Asia/Ho_Chi_Minh`. Với `leadMinutes=15`, giờ nhắc là **08:45**. Giữ nguyên quyền truy cập, bộ lọc, thứ tự, phân trang `nextCursor`, mã lỗi và `version` của bản ghi. `version` dùng khi cập nhật lịch, độc lập với phiên bản API.

[OpenAPI v1](api/openapi.yaml#L2341) bắt buộc `startsAt` và đặt `additionalProperties: false`. Thêm cả hai tên vào JSON v1 cũng vi phạm hợp đồng. Khi triển khai, định nghĩa riêng `ReminderPageV2` và `ReminderV2` cho [thao tác lấy danh sách](03-api-contract.md#L73). Giữ nguyên `POST`, `PATCH`, lịch cá nhân và dữ liệu lưu trong Core.

## 2. Vì sao Web báo lỗi dù HTTP thành công?

1. [`coreApi.listReminders`](../web/src/api/client.js#L792) đọc `items` và gọi `normalizeReminder` cho từng lịch. Một phần tử sai làm cả thao tác đọc trang thất bại.
2. [`normalizeReminder`](../web/src/api/client.js#L213) đọc `data.startsAt`. Nếu chỉ có `startTime`, giá trị nhận được là chuỗi rỗng. Web ném `ApiRequestError` với `status=502` và `code=INVALID_RESPONSE`. **Mã 502 do Web tạo** sau khi đọc JSON.
3. Khi tải lần đầu, [`useRoomReminders`](../web/src/hooks/useRoomReminders.js#L256) xử lý lỗi và [`RemindersPanel`](../web/src/components/RemindersPanel.jsx#L393) hiện “Chưa tải được lịch phòng”. Lịch chưa tới bước [tính giờ họp và giờ nhắc](../web/src/utils/reminderFormat.js#L311).

**Cách chuyển Web.** Chọn phiên bản cho riêng `listReminders` bằng một cờ cấu hình, mặc định v1. Giữ nguyên `API_BASE` của các thao tác khác. Với mỗi trang v2, đọc `startTime`, kiểm tra thời gian có múi giờ, rồi truyền giá trị này dưới tên `startsAt` vào `normalizeReminder`. Trang v1 đọc `startsAt` như cũ. Giữ `nextCursor` và dùng cùng phiên bản cho cả lượt phân trang. Khi đổi phiên bản, bỏ cursor cũ và tải lại trang đầu.

## 3. Minh họa cho slide #113 và diễn tập #114

TV2 có thể đặt hai mẫu JSON cạnh nhau, chỉ ra dòng thay đổi và trình bày ba kết quả **01 → 02 → 04**. Từ thư mục `BTL nhom 3`, dùng Node.js 22 để chạy [bài kiểm tra](../tests/check_api_versioning.mjs).

```sh
node tests/check_api_versioning.mjs
```

| Ca | Dữ liệu và cách đọc | Kết quả cần thấy |
| --- | --- | --- |
| 01 | Web hiện tại, mẫu v1 | Họp 09:00, nhắc 08:45 |
| 02 | Web hiện tại, mẫu v2 trả về trên đường dẫn cũ | HTTP 200, Web báo `502 INVALID_RESPONSE` |
| 03 | Web có bước chuyển đổi, mẫu v1 | Giữ nguyên trang lịch |
| 04 | Web có bước chuyển đổi, mẫu v2 | Giờ họp và giờ nhắc đúng, giữ cursor cả khi có trang sau |
| 05 | Đổi nguồn từ v2 về v1 | Cùng nội dung, ID và `version` |
| 06 | Thiếu giờ, giờ trống hoặc thiếu múi giờ | Từ chối dữ liệu trước khi hiển thị |

[Kết quả 6/6](assets/api-versioning/compatibility-results.txt). Ca 02 đạt khi tái hiện được lỗi. Ca 01–02 dùng client thật với `fetch` mô phỏng. Ca 03–06 dùng hàm chuyển đổi minh họa trong script. Bài này chạy ngoại tuyến, chưa kiểm tra giao diện trên trình duyệt hoặc triển khai v2 qua Gateway.

## 4. Phát hành, theo dõi và quay lại v1

| Mốc đề xuất | Việc cần làm và điều kiện chuyển bước |
| --- | --- |
| Chuẩn bị | TV1 công bố đặc tả, mẫu JSON và hướng dẫn chuyển đổi. TV2 rà lại ca 02 và 04. Trước khi mở v2, kiểm tra qua Gateway với hai phiên bản trên cùng dữ liệu, gồm danh sách rỗng, nhiều trang, bộ lọc và quyền truy cập. |
| Chạy song song | Core và Gateway phục vụ cả hai đường dẫn. Phát hành Web có thể đọc cả hai, thử v2 với nhóm nội bộ trước. So sánh số lịch, ID, giờ họp và giờ nhắc với v1 rồi mới mở rộng. |
| Theo dõi | Tách số request, tỷ lệ HTTP 5xx và p95 theo đường dẫn tại Gateway. Trên Web theo dõi `INVALID_RESPONSE` và tỷ lệ tải lịch thất bại theo phiên bản. Theo dõi cả hai nơi để phát hiện ca 02 ngay cả khi HTTP 200. |
| Xử lý sự cố | Nếu sai giờ, mất lịch hoặc lỗi tăng, dừng mở rộng. TV2 chuyển cờ về v1 và tải lại trang đầu. TV1 giữ v1 hoạt động, đối chiếu log theo thời điểm và mã yêu cầu nếu có, chạy lại ca 01, 03, 05 rồi kiểm tra lịch thật qua Gateway. Sửa và kiểm thử lại trước khi bật v2. |
| Ngừng hỗ trợ | Công bố ngày dự kiến trong changelog và tài liệu API, gửi hướng dẫn cho các bên đang dùng v1. Chỉ gỡ đường dẫn GET cũ khi hết hạn thông báo, các bên đã xác nhận chuyển đổi và không còn lưu lượng v1 hợp lệ trong kỳ theo dõi đã thống nhất. Nếu còn người dùng, gia hạn và thông báo lại. |

**Mẫu thông báo để nhóm điền sau khi thống nhất lịch**

> Từ [ngày mở v2], ứng dụng có thể chuyển sang `GET /api/v2/groups/{groupId}/reminders` và đọc `items[].startTime` thay cho `items[].startsAt`. Đường dẫn GET v1 dự kiến ngừng phục vụ vào [ngày, giờ, múi giờ]. Vui lòng chạy sáu ca ở mục 3 và báo lỗi cho TV1 qua issue của repo trước thời hạn này.
