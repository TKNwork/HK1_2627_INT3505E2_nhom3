# 3. API contract · SmartSchedule

Đặc tả các API HTTP của **Core Service** (Tuần 15 · nhánh `feat/room-member-management` sau khi gộp `main` / bản ứng viên [`5c37de3`](13-ban-ung-vien-tuan-15.md)). Web React gọi API qua Gateway với tiền tố `/api/v1`; xem [Quickstart & tổng quan API](15-quickstart-api.md) và [kịch bản chuyển đổi v1 → v2](14-chuyen-doi-api-v1-v2.md).

OpenAPI tham chiếu tại [docs/api/openapi.yaml](api/openapi.yaml). Bản đặc tả có **31 thao tác**, gồm **27 thao tác trong phạm vi MVP mở rộng** và **4 thao tác Admin ngoài MVP** theo project brief. Tài liệu dùng tên trường JSON trong OpenAPI, ví dụ `text`, `sentAt`, `startsAt` và `leadMinutes`.

## Quy ước đọc hợp đồng

- Dấu `?` chỉ tham số hoặc trường tùy chọn. Các trường còn lại trong schema là bắt buộc. Trường cho phép `null` có thể có mặt với giá trị `null`.
- ID tài nguyên dùng UUID. Thời gian dùng chuỗi `date-time` có thông tin múi giờ, ví dụ `2026-12-02T10:00:00+07:00`.
- Request body và response body dùng JSON, ngoại trừ `204 No Content` có body rỗng.
- Các API được bảo vệ dùng header `Authorization: Bearer <accessToken>`. Đăng ký và đăng nhập là công khai. Làm mới token và đăng xuất dùng cookie `refreshToken`.
- Admin quản lý tài khoản. API phòng, chat, AI và lịch nhắc áp dụng quyền của User. Truy cập tài nguyên trong phòng còn yêu cầu tư cách thành viên. Chỉ chủ phòng được thêm người dùng khác vào phòng, đổi giờ hoặc hủy lịch.

## Tài khoản và phiên

| Chức năng | Method và URL path | Parameters | Request body | Phản hồi thành công | Mã lỗi HTTP |
|---|---|---|---|---|---|
| Đăng ký tài khoản | `POST /api/v1/users` | — | `{displayName: string tối thiểu 1 ký tự, email: email, password: password tối thiểu 1 ký tự}` | `201` · `User` | `409`, `422`, `500` |
| Đăng nhập | `POST /api/v1/sessions` | — | `{email: email, password: password tối thiểu 1 ký tự}` | `201` · `Session` · Header `Set-Cookie` | `401`, `403`, `422`, `500` |
| Làm mới access token | `POST /api/v1/sessions/refresh` | `refreshToken` (cookie) | — | `200` · `Session` · Header `Set-Cookie` | `401`, `500` |
| Xem tài khoản hiện tại | `GET /api/v1/me` | — | — | `200` · `User` | `401`, `500` |
| Đăng xuất phiên hiện tại | `DELETE /api/v1/sessions/current` | `refreshToken` (cookie) | — | `204` · body rỗng · Header `Set-Cookie` | `401`, `500` |

## Quản trị · Ngoài MVP

| Chức năng | Method và URL path | Parameters | Request body | Phản hồi thành công | Mã lỗi HTTP |
|---|---|---|---|---|---|
| Xem danh sách tài khoản | `GET /api/v1/admin/users` | `status`? (query), `cursor`? (query), `limit`? (query) | — | `200` · `UserPage` | `400`, `401`, `403`, `500` |
| Xem chi tiết tài khoản | `GET /api/v1/admin/users/{userId}` | `userId` (path) | — | `200` · `User` | `401`, `403`, `404`, `422`, `500` |
| Khóa hoặc mở khóa tài khoản | `PATCH /api/v1/admin/users/{userId}` | `userId` (path) | `{status: active / locked}` | `200` · `User` | `401`, `403`, `404`, `422`, `500` |
| Xóa tài khoản | `DELETE /api/v1/admin/users/{userId}` | `userId` (path) | — | `204` · body rỗng | `401`, `403`, `404`, `422`, `500` |

Các API quản trị yêu cầu access token còn hiệu lực và vai trò `admin`. API chi tiết trả các trường trong schema `User`. Với API chi tiết và xóa, `userId` sai định dạng UUID trả `422`. Tài khoản không tồn tại hoặc đã xóa trả `404` khi xem chi tiết, đổi trạng thái hoặc xóa, và được loại khỏi danh sách tài khoản Admin.

Khi xóa thành công, Core thu hồi toàn bộ phiên và từ chối đăng nhập hoặc sử dụng token của tài khoản đã xóa. Phòng và lịch sử tin nhắn được giữ lại. Tên hiển thị của tài khoản ở các tham chiếu còn lại là **Người dùng ứng dụng**. Thành viên còn lại tiếp tục gửi, đọc và trả lời tin nhắn theo quyền hiện có. Nếu tài khoản bị xóa là chủ phòng, phòng tiếp tục hoạt động với chủ phòng đã ngừng hoạt động. Core không tự chuyển quyền chủ phòng. Các thao tác dành riêng cho chủ phòng không khả dụng trong phòng đó.

## Phòng chat

| Chức năng | Method và URL path | Parameters | Request body | Phản hồi thành công | Mã lỗi HTTP |
|---|---|---|---|---|---|
| Tạo phòng chat | `POST /api/v1/groups` | — | `{name: string tối thiểu 1 ký tự}` | `201` · `Group` | `401`, `403`, `422`, `500` |
| Tham gia phòng bằng mã mời | `POST /api/v1/memberships` | — | `{inviteCode: string tối thiểu 1 ký tự}` | `201` · `Membership` | `401`, `403`, `404`, `409`, `422`, `500` |
| Chủ phòng thêm thành viên bằng ID | `POST /api/v1/groups/{groupId}/memberships` | `groupId` (path) | `{userId: uuid}` | `201` · `Membership` | `401`, `403`, `404`, `409`, `422`, `500` |
| Xem các phòng đã tham gia | `GET /api/v1/me/groups` | `cursor`? (query), `limit`? (query) | — | `200` · `GroupPage` | `400`, `401`, `403`, `500` |
| Xem thông tin phòng | `GET /api/v1/groups/{groupId}` | `groupId` (path) | — | `200` · `Group` | `401`, `403`, `404`, `500` |
| Đổi tên phòng chat | `PATCH /api/v1/groups/{groupId}` | `groupId` (path) | `{name: string tối thiểu 1 ký tự}` | `200` · `Group` | `401`, `403`, `404`, `422`, `500` |
| Xem thành viên phòng | `GET /api/v1/groups/{groupId}/memberships` | `groupId` (path), `cursor`? (query), `limit`? (query) | — | `200` · `MembershipPage` | `400`, `401`, `403`, `404`, `500` |
| Thành viên tự rời phòng | `DELETE /api/v1/groups/{groupId}/memberships/me` | `groupId` (path) | — | `200` · `MembershipRemovalResult` | `401`, `403`, `404`, `409`, `500` |
| Chủ phòng xóa thành viên khỏi phòng | `DELETE /api/v1/groups/{groupId}/memberships/{userId}` | `groupId` (path), `userId` (path) | — | `200` · `MembershipRemovalResult` | `401`, `403`, `404`, `409`, `500` |
| Chuyển quyền chủ phòng | `PATCH /api/v1/groups/{groupId}/owner` | `groupId` (path) | `{userId: uuid}` | `200` · `Membership` | `401`, `403`, `404`, `409`, `422`, `500` |
| Gửi hoặc trả lời tin nhắn | `POST /api/v1/groups/{groupId}/messages` | `groupId` (path) | `{text: string tối thiểu 1 ký tự, replyToId?: uuid}` | `201` · `Message` | `401`, `403`, `404`, `422`, `500` |
| Đọc lịch sử hội thoại | `GET /api/v1/groups/{groupId}/messages` | `groupId` (path), `after`? (query), `limit`? (query) | — | `200` · `MessagePage` | `400`, `401`, `403`, `404`, `500` |

### UC · Chủ phòng thêm thành viên bằng ID

1. Chủ phòng mở danh sách thành viên và nhập `userId` của người cần thêm. Web gửi ID này trong request body và lấy `groupId` từ phòng đang mở.
2. Core xác thực người gọi bằng access token, kiểm tra vai trò `owner` trong phòng và tra tài khoản đích theo `userId`.
3. Core tạo một `Membership` cho cặp `(groupId, userId)` với `role: member` và trả `201 Created`. Người được thêm có thể mở phòng ngay mà không cần nhập mã mời.

Nếu người gọi thiếu quyền chủ phòng, Core trả `403`. Nếu phòng hoặc tài khoản đích không tồn tại, hoặc tài khoản đích đã bị xóa, Core trả `404`. Nếu người đó đã thuộc phòng, kể cả khi hai yêu cầu thêm đến đồng thời, Core giữ một membership duy nhất và trả `409` cho yêu cầu trùng. Body thiếu `userId` hoặc chứa `userId` sai định dạng UUID nhận `422`. Các lỗi dùng schema `Error` chung.

### UC · Quản lý thành viên, chuyển chủ phòng và tự rời phòng

- **Đổi tên phòng (`PATCH /api/v1/groups/{groupId}`)**: Chỉ chủ phòng hiện tại có quyền đổi tên phòng; tên sau khi cắt khoảng trắng đầu cuối phải dài từ 1 đến 120 ký tự.
- **Xóa thành viên (`DELETE /api/v1/groups/{groupId}/memberships/{userId}`)**: Chỉ chủ phòng hiện tại được xóa thành viên khác. Nếu chủ phòng tự xóa chính mình, Core trả `409`. Nếu thành viên không thuộc phòng hoặc `userId` không hợp lệ, Core trả `404`.
- **Chuyển quyền chủ phòng (`PATCH /api/v1/groups/{groupId}/owner`)**: Chỉ chủ phòng hiện tại được chuyển quyền cho một thành viên đang hoạt động trong phòng. Core hạ vai trò chủ phòng cũ thành `member` và nâng thành viên đích thành `owner` trong cùng giao dịch.
- **Tự rời phòng (`DELETE /api/v1/groups/{groupId}/memberships/me`)**: Thành viên không phải chủ phòng có thể tự rời phòng bất kỳ lúc nào. Chủ phòng muốn rời phòng phải chuyển quyền chủ phòng cho thành viên khác trước (nếu không Core trả `409`).
- **Tự động xóa phòng chỉ còn 1 người**: Khi thao tác xóa thành viên hoặc rời phòng khiến phòng chỉ còn từ `1` thành viên trở xuống, Core tự động xóa phòng cùng dữ liệu chat/lịch nhắc của phòng (đồng thời phát sự kiện `reminder.cancelled` cho các lịch đang `active` và giữ lại lịch cá nhân bằng cách đặt `groupId = null`), trả `groupDeleted: true` và `remainingMemberCount: 0`.

## Phân tích AI

| Chức năng | Method và URL path | Parameters | Request body | Phản hồi thành công | Mã lỗi HTTP |
|---|---|---|---|---|---|
| Gọi AI phân tích hội thoại | `POST /api/v1/groups/{groupId}/analysis-runs` | `groupId` (path), `Idempotency-Key` (header) | `{triggerMessageId: uuid, focusMessageId?: uuid}` | `202` · `AnalysisAccepted` · Header `Location` | `401`, `403`, `404`, `409`, `422`, `500` |
| Xem kết quả phân tích | `GET /api/v1/groups/{groupId}/analysis-runs/{runId}` | `groupId` (path), `runId` (path) | — | `200` · `AnalysisRun` | `401`, `403`, `404`, `500` |

GET kết quả trả header `X-Request-ID` của run để tra log lỗi AI. GET lặp lại không tạo thêm lịch hoặc câu hỏi.

## Lịch nhắc

| Chức năng | Method và URL path | Parameters | Request body | Phản hồi thành công | Mã lỗi HTTP |
|---|---|---|---|---|---|
| Tạo tay lịch nhắc chung cho phòng | `POST /api/v1/groups/{groupId}/reminders` | `groupId` (path) | `{title: string, startsAt: date-time, timezone?: string, location?: string hoặc null, leadMinutes?: integer ≥ 0}` | `201` · `Reminder` · Header `ETag` | `401`, `403`, `404`, `422`, `500` |
| Xem lịch nhắc của phòng | `GET /api/v1/groups/{groupId}/reminders` | `groupId` (path), `status`? (query), `from`? (query), `to`? (query), `cursor`? (query), `limit`? (query) | — | `200` · `ReminderPage` | `400`, `401`, `403`, `404`, `500` |
| Đổi giờ hoặc hủy lịch nhắc | `PATCH /api/v1/groups/{groupId}/reminders/{reminderId}` | `groupId` (path), `reminderId` (path), `If-Match` (header) | `{startsAt: date-time} hoặc {status: cancelled}` | `200` · `Reminder` · Header `ETag` | `401`, `403`, `404`, `412`, `422`, `428`, `500` |

## Lịch cá nhân

| Chức năng | Method và URL path | Parameters | Request body | Phản hồi thành công | Mã lỗi HTTP |
|---|---|---|---|---|---|
| Xem bảng lịch tổng hợp của user | `GET /api/v1/me/calendar` | `from`? (date), `to`? (date), `source`? (`all`/`manual`/`ai`/`room`), `groupId`? (uuid) | — | `200` · `UserCalendar` | `400`, `401`, `403`, `404`, `500` |
| Liệt kê lịch cá nhân tự tạo | `GET /api/v1/me/calendar-events` | `from`? (date), `to`? (date), `category`? (query), `done`? (bool), `cursor`? (query), `limit`? (query) | — | `200` · `CalendarEventPage` | `400`, `401`, `403`, `500` |
| Tự tạo tay lịch cá nhân | `POST /api/v1/me/calendar-events` | — | `{title: string, date: date, time?: HH:MM, timezone?: string, category?: personal/meeting/deadline, priority?: high/medium/low, location?: string hoặc null, note?: string hoặc null, leadMinutes?: integer ≥ 0, groupId?: uuid hoặc null}` | `201` · `CalendarEvent` | `401`, `403`, `404`, `422`, `500` |
| Sửa hoặc đánh dấu hoàn thành lịch cá nhân | `PATCH /api/v1/me/calendar-events/{eventId}` | `eventId` (path) | Các trường tùy chọn của lịch cá nhân (ít nhất 1 trường) | `200` · `CalendarEvent` | `401`, `403`, `404`, `422`, `500` |
| Xóa lịch cá nhân | `DELETE /api/v1/me/calendar-events/{eventId}` | `eventId` (path) | — | `204` · body rỗng | `401`, `403`, `404`, `500` |

## Cách dùng tham số và header

Cursor danh sách lịch gắn với phòng, status và hai biên thời gian. Biên `from` được lấy, biên `to` bị loại.
Chủ phòng chỉ có thể đổi giờ hoặc hủy khi lịch còn active. Gửi thay đổi cho lịch đã hủy với phiên bản hiện tại nhận 422.

| Tên | Vị trí và quy tắc |
|---|---|
| `userId`, `groupId`, `runId`, `reminderId`, `eventId` | Path, bắt buộc ở các URL có tham số tương ứng. |
| `replyToId` | Body của API gửi tin. Nếu có thì phải tham chiếu một tin trong cùng phòng. |
| `triggerMessageId`, `focusMessageId` | Body của API gọi AI. Trường đầu chỉ tin chứa lệnh `@AI`. Trường thứ hai là tùy chọn (khi có phải là UUID hợp lệ, không truyền `null`) để chỉ ngữ cảnh cần tập trung; cả hai phải là tin do người dùng gửi trong phòng `{groupId}`. |
| `Idempotency-Key` | Header đơn bắt buộc khi gọi AI, chuỗi dài 1–128 ký tự. Phạm vi khóa là `(requested_by, group_id, idempotency_key)`. Payload được chuẩn hóa về UUID chữ thường có gạch nối và `focusMessageId: null` khi vắng trường rồi so sánh JSONB theo ngữ nghĩa. Gửi lại cùng khóa và cùng payload trả `202` với `{id, status}` hiện tại của run cũ mà không xếp xử lý lại; dùng lại khóa với payload khác trả `409`. |
| `Location` | Header phản hồi `202`, đường dẫn công khai tương đối qua Gateway `/api/v1/groups/{groupId}/analysis-runs/{runId}` để xem kết quả phân tích. |
| `X-Request-ID` | Header phản hồi của thao tác xem kết quả phân tích (`/api/v1/groups/{groupId}/analysis-runs/{runId}`) chứa UUID tra log của lượt phân tích trong Core/AI. |
| `If-Match`, `ETag` | Khi sửa hoặc hủy lịch, gửi phiên bản hiện tại dưới dạng `If-Match: "v2"`, với số phiên bản lấy từ `Reminder.version`. Core trả `ETag` mới nếu cập nhật thành công. |
| `Set-Cookie` | Khi đăng nhập hoặc refresh, Core thiết lập cookie `refreshToken` có `HttpOnly`. Khi đăng xuất, Core thu hồi phiên và xóa cookie. |

## Response schema

| Schema | Trường và kiểu dữ liệu |
|---|---|
| `User` | `{id: uuid, displayName: string tối thiểu 1 ký tự, email: email, systemRole: user / admin, status: active / locked}` |
| `Session` | `{accessToken: string tối thiểu 1 ký tự, tokenType: Bearer, expiresIn: integer ≥ 1, user: User}` |
| `Group` | `{id: uuid, name: string tối thiểu 1 ký tự, myRole: owner / member, inviteCode?: string tối thiểu 1 ký tự}` |
| `Membership` | `{id: uuid, groupId: uuid, userId: uuid, role: owner / member, joinedAt: date-time, displayName?: string tối thiểu 1 ký tự}` |
| `MembershipRemovalResult` | `{groupId: uuid, removedUserId: uuid, groupDeleted: boolean, remainingMemberCount: integer ≥ 0}` |
| `Message` | `{id: uuid, groupId: uuid, senderType: user / ai, senderId: uuid hoặc null, senderDisplayName?: string tối thiểu 1 ký tự, text: string tối thiểu 1 ký tự, replyToId: uuid hoặc null, seq: integer ≥ 1, sentAt: date-time}` |
| `AnalysisAccepted` | `{id: uuid, status: queued / processing / completed / failed}` |
| `AnalysisRun` | `{id: uuid, status: queued / processing / completed / failed, outcome: scheduled / needs_clarification / no_action hoặc null, evidenceMessageIds: uuid[], reminderId: uuid hoặc null, question: string hoặc null, errorCode: string hoặc null}` |
| `Reminder` | `{id: uuid, groupId: uuid, title: string tối thiểu 1 ký tự, startsAt: date-time, timezone: string tối thiểu 1 ký tự, location: string hoặc null, leadMinutes: integer ≥ 0, status: active / cancelled, version: integer ≥ 1}` |
| `Error` | `{code: string tối thiểu 1 ký tự, message: string tối thiểu 1 ký tự, requestId: string tối thiểu 1 ký tự, details?: object}` |
| `UserPage` | `{items: User[], nextCursor: string tối thiểu 1 ký tự hoặc null}` |
| `GroupPage` | `{items: Group[], nextCursor: string tối thiểu 1 ký tự hoặc null}` |
| `MembershipPage` | `{items: Membership[], nextCursor: string tối thiểu 1 ký tự hoặc null}` |
| `MessagePage` | `{items: Message[], nextCursor: string tối thiểu 1 ký tự hoặc null}` |
| `ReminderPage` | `{items: Reminder[], nextCursor: string tối thiểu 1 ký tự hoặc null}` |
| `CalendarEvent` | `{id: uuid, source: manual, title: string, date: date, time: HH:MM, timezone: string, category: personal / meeting / deadline, priority: high / medium / low, done: boolean, location: string hoặc null, note: string hoặc null, leadMinutes: integer ≥ 0, groupId: uuid hoặc null, groupName: string hoặc null, createdAt: date-time, updatedAt: date-time}` |
| `CalendarEventPage` | `{items: CalendarEvent[], nextCursor: string tối thiểu 1 ký tự hoặc null}` |
| `CalendarRoomReminder` | `{id: uuid, groupId: uuid, groupName: string, myRole: owner / member, title: string, startsAt: date-time, timezone: string, location: string hoặc null, leadMinutes: integer ≥ 0, status: active / cancelled, version: integer ≥ 1, origin: ai / manual, analysisRunId: uuid hoặc null, evidenceMessageIds: uuid[]}` |
| `UserCalendar` | `{personalEvents: CalendarEvent[], roomReminders: CalendarRoomReminder[]}` |

Trong `Group`, `inviteCode` chỉ xuất hiện với chủ phòng. API danh sách thành viên trả thêm `displayName` trong mỗi `Membership`.

Với tin nhắn do tài khoản đã xóa gửi, Core giữ `senderId` và trả `senderDisplayName` bằng **Người dùng ứng dụng**. Nếu danh sách thành viên còn hiển thị bản ghi của tài khoản đã xóa, `Membership.displayName` dùng cùng giá trị.

`POST /api/v1/groups/{groupId}/analysis-runs` kiểm tra xác thực phiên (`401`), sự tồn tại phòng/định dạng `groupId` (`404`) và tư cách thành viên (`403`) trước khi kiểm tra `Idempotency-Key` và body (`422`). Khi tiếp nhận mới, Core lưu run `queued` đã commit rồi trả `202` kèm `Location`. Khi retry cùng khóa và payload đã chuẩn hóa, Core trả `202` với `id` và `status` hiện tại (`queued`, `processing`, `completed` hoặc `failed`) của run cũ, không tạo run hoặc xếp việc lần hai. Frontend dùng `Location` để lấy kết quả. Khi xử lý xong, `scheduled` đi kèm `reminderId`, `needs_clarification` đi kèm `question`, còn `no_action` nghĩa là hội thoại không dẫn đến lịch nhắc. Lần phân tích có trạng thái `failed` vẫn đọc được bằng `GET` với `200`. Frontend đọc `errorCode` để biết lỗi xử lý của lần phân tích.

## Error response thống nhất

Các phản hồi lỗi của Core dùng schema `Error`. `code` dùng cho logic frontend, `message` dùng để hiển thị, `requestId` dùng để tra log. `details` là đối tượng JSON tùy chọn cho thông tin bổ sung.

Ví dụ User đã đăng nhập nhưng chưa tham gia phòng nhận HTTP `403` khi đọc tin nhắn.

```json
{
  "code": "FORBIDDEN",
  "message": "Cần vai trò user và tư cách thành viên trong phòng.",
  "requestId": "req-01HZX9"
}
```

| HTTP | `code` | Trường hợp |
|---|---|---|
| `400` | `INVALID_QUERY` | Bộ lọc, giới hạn hoặc cursor không hợp lệ. |
| `401` | `UNAUTHENTICATED` | Thông tin xác thực sai, bị thiếu, hết hạn hoặc phiên đã bị thu hồi. |
| `403` | `FORBIDDEN` | Tài khoản bị khóa khi đăng nhập hoặc người gọi thiếu quyền. |
| `404` | `NOT_FOUND` | Tài nguyên hoặc mã mời không tồn tại trong phạm vi yêu cầu. |
| `409` | `CONFLICT` | Email trùng, đã tham gia phòng hoặc trùng khóa idempotency với payload khác. |
| `412` | `VERSION_MISMATCH` | Phiên bản trong `If-Match` không khớp phiên bản lịch hiện tại. |
| `422` | `VALIDATION_ERROR` | Body sai cấu trúc, UUID không hợp lệ ở API quy định kiểm tra tham số path, thiếu khóa idempotency hoặc tin tham chiếu không hợp lệ. |
| `428` | `PRECONDITION_REQUIRED` | Thiếu `If-Match` khi sửa hoặc hủy lịch. |
| `500` | `INTERNAL_ERROR` | Core gặp lỗi nội bộ khi xử lý request. |

## Pagination, filtering và sorting

Mỗi trang mặc định có tối đa **20 mục**. `limit` chấp nhận số nguyên từ **1 đến 100**. Response chứa `items` và `nextCursor`. Nếu `nextCursor` khác `null`, lấy nguyên giá trị đó làm `cursor` hoặc `after` cho trang kế tiếp và giữ nguyên bộ lọc.

| Danh sách | Query phân trang | Bộ lọc tùy chọn | Thứ tự cố định |
|---|---|---|---|
| Tài khoản · Admin | `cursor`, `limit` | `status`: `active` hoặc `locked` | Thời điểm tạo giảm dần, rồi ID tăng dần |
| Phòng đã tham gia | `cursor`, `limit` | — | Thời điểm tham gia giảm dần, rồi ID phòng tăng dần |
| Thành viên phòng | `cursor`, `limit` | — | Thời điểm tham gia tăng dần, rồi ID tăng dần |
| Tin nhắn | `after`, `limit` | — | `seq` tăng dần theo thứ tự gửi |
| Lịch nhắc | `cursor`, `limit` | `status`: `active` hoặc `cancelled`. `from`, `to`: `date-time`. | `startsAt` tăng dần, rồi ID tăng dần |
| Lịch cá nhân tự tạo | `cursor`, `limit` | `from`, `to` (`YYYY-MM-DD`), `category`, `done` (`bool`). | `date` tăng dần, `time` tăng dần, rồi ID tăng dần |

Khi lọc lịch, `from` gồm mốc bắt đầu và `to` loại mốc kết thúc. Nếu gửi cả hai, `from` phải nhỏ hơn `to`. Ví dụ `GET /api/v1/groups/{groupId}/reminders?status=active&limit=20` lấy trang đầu các lịch đang hoạt động.

## Quickstart và tài liệu liên quan

- [Quickstart và tổng quan API (#108)](15-quickstart-api.md): hướng dẫn người mới khởi động bản ứng viên `5c37de3`, xác thực, gọi `@AI`, theo `Location` và đọc kết quả lịch nhắc; kèm đối tượng sử dụng, use case, giá trị, KPI và hướng phát triển.
- [OpenAPI 3.1.1](api/openapi.yaml) và Swagger live tại `http://127.0.0.1:8080/docs` (27 thao tác live trên nhánh hiện tại; 23 thao tác live trên bản ứng viên `5c37de3`).
- [Chuyển API danh sách lịch từ v1 sang v2 (#107)](14-chuyen-doi-api-v1-v2.md): kịch bản thay đổi hợp đồng và cách giữ tương thích cho Web.
