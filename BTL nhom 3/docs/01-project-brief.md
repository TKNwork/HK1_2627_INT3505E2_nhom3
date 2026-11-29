# 1. Project brief · SmartSchedule

## 1.1. Bài toán, người dùng và API consumers

Khi nhóm bàn lịch họp trong phòng chat, các đề xuất đổi giờ và tin nhắn ngoài lề khiến thành viên dễ nhầm lịch đã chốt. Nhóm phải đọc lại cuộc trò chuyện rồi tự tạo lịch và cài nhắc.

SmartSchedule cho phép thành viên gọi AI ngay trong phòng chat. AI phân tích các lượt trao đổi, xác định lịch đã chốt hoặc hỏi lại nếu thông tin còn thiếu. Hệ thống tạo lịch nhắc chung và gửi thông báo qua Telegram cho các thành viên đã liên kết bot.

| Bên sử dụng | Cách tương tác |
|---|---|
| Thành viên nhóm | Dùng ứng dụng web để tham gia phòng, trao đổi, gọi AI và xem lịch chung. |
| Admin | Quản lý tài khoản người dùng. |
| Ứng dụng React | Bên sử dụng chính của REST API `/api/v1` qua API Gateway. |
| Core Service | Gọi AI Service để phân tích hội thoại và đưa yêu cầu đặt hoặc hủy nhắc vào hàng đợi cho Notification Service. |
| Notification Service | Gọi Telegram Bot API để gửi thông báo. |

## 1.2. Use case và luồng demo

| Use case | Kết quả |
|---|---|
| Đăng ký, đăng nhập và quản lý phiên | Mỗi thành viên sử dụng một tài khoản và phiên riêng. |
| Tạo hoặc tham gia phòng | Người tạo làm chủ phòng. Các thành viên có thể tham gia bằng mã mời. |
| Gửi và đọc tin nhắn | Thành viên trao đổi bằng tiếng Việt và có thể trả lời một tin nhắn cụ thể. |
| Gọi AI phân tích hội thoại | AI nhận diện đề xuất, thay đổi và kết luận. Hệ thống tạo lịch nếu đã đủ căn cứ hoặc hỏi lại trong phòng. |
| Xem, đổi giờ hoặc hủy lịch nhắc | Thành viên xem lịch chung. Chủ phòng có thể đổi giờ hoặc hủy để hệ thống cập nhật lượt gửi. |

**Luồng trọng tâm** đi từ `Message` đến `AnalysisRun`, `Reminder` và `Delivery`. A đề xuất họp lúc 8h30. B đề nghị chuyển sang 10h và A chốt giờ mới. Một thành viên gọi `@AI` để nhắc cả nhóm trước 15 phút. Hệ thống tạo một lịch họp lúc 10h và đặt giờ gửi Telegram lúc 9h45.

### 1.2.1. Use case bổ sung sau Design Review tuần 12

Hai use case Admin bổ sung theo góp ý của giảng viên thuộc phạm vi quản trị ngoài MVP. Use case chủ phòng thêm thành viên thuộc MVP của phòng chat.

| Use case | Luồng chính | Kết quả |
|---|---|---|
| Admin xem chi tiết tài khoản người dùng | Admin chọn một tài khoản trong danh sách. Hệ thống kiểm tra quyền Admin và tra cứu theo `userId`. | Admin xem được ID, tên hiển thị, email, vai trò và trạng thái tài khoản. |
| Admin xóa tài khoản người dùng | Admin chọn tài khoản và xác nhận xóa. Hệ thống kiểm tra quyền Admin và xác định tài khoản đích theo `userId`. | Tài khoản đã xóa mất quyền đăng nhập và các phiên hiện có bị thu hồi. |
| Chủ phòng thêm thành viên bằng `userId` | Chủ phòng nhập `userId` của một tài khoản đã tồn tại và chưa thuộc phòng. Hệ thống kiểm tra quyền chủ phòng và tư cách thành viên của tài khoản đích. | Tài khoản được thêm với vai trò `member` và có thể vào phòng ngay, không cần mã mời. |

Hai use case Admin xử lý trường hợp người gọi thiếu quyền hoặc tài khoản đích không tồn tại.

Use case thêm thành viên dùng `POST /api/v1/groups/{groupId}/memberships`. API trả `201` khi thêm thành công, `403` khi người gọi thiếu quyền chủ phòng, `404` khi phòng hoặc tài khoản đích không tồn tại và `409` khi tài khoản đã thuộc phòng. Xem [luồng chi tiết trong hợp đồng API](03-api-contract.md#uc--chủ-phòng-thêm-thành-viên-bằng-id).

#### Quy tắc sau khi xóa tài khoản

- Tài khoản đã xóa hiển thị với tên **Người dùng ứng dụng** ở những nơi còn tham chiếu đến tài khoản, như tên tác giả trong lịch sử chat.
- Phòng và lịch sử tin nhắn được giữ lại. Các thành viên còn lại tiếp tục gửi, đọc và trả lời tin nhắn theo quyền hiện có.
- Nếu tài khoản bị xóa là chủ phòng (`owner`), phòng tiếp tục hoạt động với chủ phòng không còn hoạt động. Hệ thống không tự chuyển quyền chủ phòng. Các thao tác dành riêng cho chủ phòng, như thêm thành viên bằng `userId`, không thể thực hiện trong phòng đó.

## 1.3. Phạm vi MVP

| Phạm vi | Chức năng |
|---|---|
| Trong MVP | Tài khoản, phiên, phòng chat và thành viên, tin nhắn tiếng Việt, phân tích AI, lịch nhắc chung và thông báo qua Telegram. |
| Ngoài MVP | Quản trị người dùng bằng vai trò Admin, hội thoại bằng ngôn ngữ khác và kênh thông báo ngoài Telegram. |
