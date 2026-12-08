# Kịch bản demo, slide và bản dự phòng Tuần 14 (T14-W06 · Issue #59)

Tài liệu điều phối buổi demo & nghiệm thu Tuần 14 cho cả 4 thành viên (**TV1–TV4**), tổng hợp slide trình chiếu, thứ tự thao tác từng người, cách tra nhanh mọi endpoint OpenAPI, cấu hình chuẩn bị trước giờ demo và phương án dự phòng khi mất mạng hoặc gián đoạn Telegram.

## 1. Thành phần gói bàn giao demo

| Hạng mục | Đường dẫn trong repo (`BTL nhom 3/`) | Mục đích & cách mở |
| --- | --- | --- |
| **Slide cuối (9 slide PowerPoint)** | [`docs/demo-tuan-14/SmartSchedule-Tuan-14-Demo.pptx`](demo-tuan-14/SmartSchedule-Tuan-14-Demo.pptx) | Mở trực tiếp bằng PowerPoint / LibreOffice Impress / Google Slides. |
| **Nguồn JSON biên tập slide** | [`docs/demo-tuan-14/slides-tuan-14.json`](demo-tuan-14/slides-tuan-14.json) | Sửa số liệu khi N07 (`#72`)/C07 (`#52`) cập nhật và dựng lại bằng `slidej generate docs/demo-tuan-14/slides-tuan-14.json -o docs/demo-tuan-14/SmartSchedule-Tuan-14-Demo.pptx`. |
| **Kịch bản thao tác & tra API** | [`docs/09-demo-va-du-phong-tuan-14.md`](09-demo-va-du-phong-tuan-14.md) | Tài liệu này — thứ tự nói, thao tác trực tiếp và dự phòng. |
| **Báo cáo kiểm thử Web W05** | [`docs/08-kiem-thu-web-tuan-14.md`](08-kiem-thu-web-tuan-14.md) | Bảng ca UI `W05-01`–`W05-09`, 3 tầng test và bảng ID đối chiếu. |
| **Bằng chứng dự phòng — Web Proxy + AI thật** | [`docs/demo-tuan-14/backup/w14-proxy-live-trace.json`](demo-tuan-14/backup/w14-proxy-live-trace.json) | 2 lượt trace JSON thật qua Vite HTTP Proxy + `services/ai/analyzer.py`, đóng dấu commit `9b453d3` (`08/12/2026`). |
| **Bằng chứng dự phòng — AI 17/17 ca** | [`docs/demo-tuan-14/backup/ai-eval-report.json`](demo-tuan-14/backup/ai-eval-report.json) | Đầu ra JSON thực tế từ `services/ai/evaluate_dataset.py --format json` (`17/17 = 100%`, `vn_dataset.json` SHA-256 `1c5ebde4b3f7`). |
| **Bằng chứng dự phòng — Notification & Telegram** | [`docs/demo-tuan-14/backup/notification-event-samples.json`](demo-tuan-14/backup/notification-event-samples.json) | Bộ 3 sự kiện chuẩn (`created`/`updated`/`cancelled`) và quy trình đối chứng khi Telegram gián đoạn. |
| **Kiểm thử tự động gói demo** | [`web/tests/verify_w06_demo_package.mjs`](../web/tests/verify_w06_demo_package.mjs) | Chạy `npm run test:demo:check` trong `web/` để xác minh toàn bộ gói slide, kịch bản, OpenAPI và bản dự phòng. |

## 2. Chuẩn bị môi trường trước giờ demo (T-15 phút)

### 2.1. Tài khoản, mật khẩu và cổng dịch vụ

| Thành phần / Tài khoản | Giá trị chuẩn | Ghi chú |
| --- | --- | --- |
| **Owner** | `owner@smartschedule.example.com` / `SmartSchedule-demo-13` | Mở **Cửa sổ 1** (trình duyệt thường). Có quyền tạo phòng, thêm thành viên, đổi/hủy lịch. |
| **Member** | `member@smartschedule.example.com` / `SmartSchedule-demo-13` | Mở **Cửa sổ 2** (ẩn danh / hồ sơ khác để tách cookie `refreshToken` và `sessionStorage`). |
| **Outsider** | `outsider@smartschedule.example.com` / `SmartSchedule-demo-13` | Mở **Cửa sổ 3** (ẩn danh riêng). Dùng cho ca bị chặn `403 FORBIDDEN`. |
| Web React (Vite proxy) | `http://127.0.0.1:5173/` | Gọi tương đối `/api/v1/...` sang Gateway. |
| API Gateway & Swagger live | `http://127.0.0.1:8080/docs` | `openapi.json` tại `http://127.0.0.1:8080/openapi.json`. |
| Core / AI / Notification health | `:8000/health`, `:8001/health`, `:8003/health` | Kiểm tra nhanh toàn bộ service healthy trước khi trình bày. |
| Swagger dự phòng offline (Prism) | Prism `:4010`, Swagger UI `http://127.0.0.1:8012/docs/api/` | Chỉ bật khi cần dự phòng không có Docker/Gateway. |

### 2.2. Khởi động stack và chọn giờ demo gần hiện tại

```powershell
Set-Location 'BTL nhom 3'
docker compose up -d --build --wait
docker compose exec -T core python -m app.seed
```

- **Quy tắc chọn giờ demo để Telegram nổ trong buổi trình bày:**
  1. Lấy **giờ hiện tại + 20 phút** (làm tròn phút, ghi rõ ngày hôm nay dạng `dd/mm/yyyy` và tiếng Việt có dấu để đúng phạm vi Pha 1 `L-01`/`L-02`).
  2. Ví dụ nếu hiện tại là `14:00` ngày `08/12/2026`, dùng câu:
     - Đề xuất 1: `Họp ngày 08/12/2026 lúc 14h10 nhé?`
     - Đề xuất 2: `Chuyển sang 14h20 được không?`
     - Chốt giờ: `Chốt 14h20 ngày 08/12/2026, nhắc trước 15 phút.` → `startsAt = 2026-12-08T14:20:00+07:00`, giờ gửi Telegram `sendAt = 14:05` (sau ~5 phút!).
  3. Chuẩn bị sẵn 2 tài khoản Telegram đã liên kết (xem [mục W13-16 trong `05-trien-khai-song-song.md`](05-trien-khai-song-song.md#liên-kết-tài-khoản-với-telegram-w13-16)).

## 3. Thứ tự thao tác và phân công người nói (12–15 phút)

| Thứ tự | Thời lượng | Người nói | Slide / Công cụ | Nội dung nói & thao tác cụ thể |
| --- | --- | --- | --- | --- |
| **Phần 1** | 2 phút | **TV1** (Nhóm trưởng) | Slide 1–3 (`SmartSchedule-Tuan-14-Demo.pptx`) | Giới thiệu bài toán nhầm lịch trong chat nhóm, phạm vi 17 thao tác MVP (so với 4 thao tác Admin ngoài MVP), sơ đồ kiến trúc 4 dịch vụ tách ranh giới dữ liệu (`Web/Gateway`, `Core`, `AI stateless`, `Notification`). |
| **Phần 2** | 4–5 phút | **TV2** (Web) | Slide 4 + Web 3 cửa sổ (`:5173`) | **Diễn tập liên tục 1 use case chính + 2 nhánh riêng:**<br>1. **Tạo & tham gia phòng:** Cửa sổ 1 (Owner) tạo phòng mới, chép `inviteCode`; Cửa sổ 2 (Member) tham gia bằng mã mời.<br>2. **Nhánh chốt giờ (`scheduled`):** Hai người chat chốt giờ (gần hiện tại + 20 phút, nhắc trước 15 phút) rồi Owner gửi `@AI tạo lịch giúp nhóm.`. Chỉ rõ `POST /messages` → `POST /analysis-runs (202 + Location)` → thẻ lịch chung khớp `reminderId`, giờ họp, giờ nhắc và bấm **Xem trong hội thoại** trên tin làm căn cứ.<br>3. **Nhánh đổi giờ & xung đột (`If-Match` / `412`):** Owner đổi giờ sang mốc mới (`If-Match: "v1"` → `200`, `ETag: "v2"`), bấm `F5` trên cả Owner và Member để chứng minh khớp `version` và Member ở chế độ chỉ xem. Mở thêm tab Owner thứ hai ở cùng phiên bản: tab A lưu trước, tab B sửa từ bản cũ → hiện khung xung đột `412 VERSION_MISMATCH`, tự tải bản mới và giữ dữ liệu tab A. Sau đó demo bước **Hủy lịch** (`status=cancelled`, `v3`) → Member `F5` thấy `Đã hủy`.<br>4. **Nhánh hỏi lại (`needs_clarification`):** Tạo phòng mới thứ hai, gửi `8h30` vs `10h` và `@AI nhóm họp lúc nào?` → chỉ rõ đúng 1 câu hỏi `senderType=ai` trong chat, đủ 2 tin căn cứ và `0` thẻ lịch mới sau `F5`.<br>5. **Ca từ chối Outsider:** Cửa sổ 3 (Outsider) mở phòng theo `groupId` → server chặn `403 FORBIDDEN` kèm `requestId`, không rò rỉ dữ liệu. |
| **Phần 3** | 2 phút | **TV1** (Core) | Slide 5 + Swagger live (`:8080/docs`) | **Giải thích 1 API trọng tâm & chạy request thành công / lỗi trên Swagger:**<br>1. Mở `PATCH /api/v1/groups/{groupId}/reminders/{reminderId}` (`updateReminder`): giải thích vai trò chỉ `owner`, header `If-Match: "vN"`, body `oneOf` (`startsAt` có offset hoặc `status=cancelled`) và schema lỗi thống nhất `{ code, message, requestId }`.<br>2. Bấm **Authorize** nhập token Owner → gửi `If-Match` khớp (`200` + `ETag` mới), sau đó gửi lại cùng `If-Match` cũ (`412 VERSION_MISMATCH`) và bỏ trống `If-Match` (`428 PRECONDITION_REQUIRED`). Đổi token Member để minh họa `403 FORBIDDEN`.<br>3. Sẵn sàng dùng **Bảng tra cứu ở Mục 4** nếu giảng viên hỏi bất kỳ endpoint nào khác. |
| **Phần 4** | 2–3 phút | **TV3** (AI) | Slide 5–8 + Terminal AI | Trình bày quyết định bộ luật tiếng Việt Pha 1 (`analyzer.py`), validation 2 lớp (`AnalyzeRequest`/`AnalyzeResult` + `validate_pair` → `422` / `500 INVALID_AI_OUTPUT`), lỗi `B-01..B-10` đã sửa và giới hạn `L-01..L-04`. Chạy trực tiếp 2 lệnh trên terminal:<br>`python "BTL nhom 3/services/ai/evaluate_dataset.py"` (`17/17 = 100%`) và `python "BTL nhom 3/services/ai/run_demo.py" --case AI-05`. |
| **Phần 5** | 3 phút | **TV4** (Notification & QA) | Slide 6, 8–9 + Telegram + Terminal | 1. Xác nhận tin nhắc Telegram thật đã đến đúng giờ nhắc cho Owner & Member (từ lịch tạo ở Phần 2) và cho thấy lượt cũ đã chuyển `cancelled` sau khi Owner đổi/hủy lịch.<br>2. Chạy một phần bộ test tự động trên terminal để chứng minh khả năng lặp lại: `npm run test:journey` (hoặc `npm run test:live:w14` / `python tests/smoke_core.py`).<br>3. Tóm tắt bảng số liệu kiểm thử (khớp N07 `#72`), các việc còn mở và kết thúc phần trình bày. |

## 4. Cách tra cứu nhanh một endpoint bất kỳ khi giảng viên hỏi

Khi giảng viên yêu cầu giải thích bất kỳ endpoint nào:
1. Mở Swagger (`http://127.0.0.1:8080/docs`, hoặc bản offline `http://127.0.0.1:8012/docs/api/`), bấm `Ctrl+F` nhập `path` hoặc `operationId` trong bảng dưới đây.
2. Nêu nhanh 4 ý: **(1) Ai được gọi** → **(2) Input/Header bắt buộc** → **(3) Response thành công** → **(4) Mã lỗi chính & `requestId`**.
3. Chi tiết schema tham chiếu thẳng trong [`docs/03-api-contract.md`](03-api-contract.md) và [`docs/api/openapi.yaml`](api/openapi.yaml).

### 4.1. Toàn bộ 17 thao tác MVP

| # | Nhóm | Method & Path (`/api/v1...`) | `operationId` | Quyền | Thành công | Mã lỗi tiêu biểu |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | Phiên | `POST /users` | `registerUser` | Công khai | `201` `User` | `409` trùng email, `422` |
| 2 | Phiên | `POST /sessions` | `createSession` | Công khai | `201` `Session` + `Set-Cookie` | `401` sai mật khẩu, `403` khóa, `422` |
| 3 | Phiên | `POST /sessions/refresh` | `refreshSession` | Cookie `refreshToken` | `200` `Session` + xoay vòng cookie | `401` phiên hết hạn/thu hồi |
| 4 | Phiên | `GET /me` | `getMe` | Bearer token | `200` `User` | `401` thiếu/sai token |
| 5 | Phiên | `DELETE /sessions/current` | `deleteCurrentSession` | Cookie `refreshToken` | `204` rỗng + xóa cookie | `401` |
| 6 | Phòng | `POST /groups` | `createGroup` | `user` | `201` `Group` (`myRole=owner`, có `inviteCode`) | `401`, `403`, `422` |
| 7 | Phòng | `POST /memberships` | `joinGroup` | `user` | `201` `Membership` (`member`) | `404` sai mã mời, `409` đã tham gia, `422` |
| 8 | Phòng | `POST /groups/{groupId}/memberships` | `addGroupMember` | `owner` phòng | `201` `Membership` (`member`) | `403` không phải owner, `404`, `409` trùng, `422` |
| 9 | Phòng | `GET /me/groups` | `listMyGroups` | `user` | `200` `GroupPage` (`cursor`, `limit`) | `400` query sai, `401`, `403` |
| 10 | Phòng | `GET /groups/{groupId}` | `getGroup` | Thành viên phòng | `200` `Group` (`inviteCode` chỉ cho `owner`) | `403` outsider, `404` |
| 11 | Phòng | `GET /groups/{groupId}/memberships` | `listGroupMemberships` | Thành viên phòng | `200` `MembershipPage` (có `displayName`) | `400`, `403`, `404` |
| 12 | Chat | `POST /groups/{groupId}/messages` | `createMessage` | Thành viên phòng | `201` `Message` (`seq` tăng dần, hỗ trợ `replyToId`) | `403`, `404`, `422` `replyToId` khác phòng |
| 13 | Chat | `GET /groups/{groupId}/messages` | `listMessages` | Thành viên phòng | `200` `MessagePage` (`after`, `limit`) | `400`, `403`, `404` |
| 14 | AI | `POST /groups/{groupId}/analysis-runs` | `createAnalysisRun` | Thành viên phòng + `Idempotency-Key` | `202` `AnalysisAccepted` + `Location` | `403`, `404`, `409` trùng khóa khác payload, `422` |
| 15 | AI | `GET /groups/{groupId}/analysis-runs/{runId}` | `getAnalysisRun` | Thành viên phòng | `200` `AnalysisRun` (`outcome`, `evidenceMessageIds`) | `403`, `404` |
| 16 | Lịch | `GET /groups/{groupId}/reminders` | `listReminders` | Thành viên phòng | `200` `ReminderPage` (`status`, `from`, `to`, `cursor`) | `400` `from >= to`, `403`, `404` |
| 17 | Lịch | `PATCH /groups/{groupId}/reminders/{reminderId}` | `updateReminder` | `owner` + `If-Match: "vN"` | `200` `Reminder` + `ETag` mới | `403`, `404`, `412` lệch version, `422`, `428` thiếu `If-Match` |

### 4.2. 4 thao tác Admin ngoài phạm vi MVP (đã đặc tả trong OpenAPI)

- `GET /api/v1/admin/users` (`listUsers`) · `GET /api/v1/admin/users/{userId}` (`getAdminUser`) · `PATCH /api/v1/admin/users/{userId}` (`updateUserStatus`) · `DELETE /api/v1/admin/users/{userId}` (`deleteAdminUser`). Tất cả yêu cầu `systemRole=admin`, `userId` sai UUID trả `422`, tài khoản đã xóa hiển thị **Người dùng ứng dụng** và không tự chuyển quyền chủ phòng.

## 5. Phương án dự phòng khi mất mạng hoặc Telegram gián đoạn

Mọi bước dự phòng dưới đây đều **chạy 100% local không cần Internet hay Telegram Bot API**:

| Sự cố giả định | Cách chuyển sang bản dự phòng (< 30 giây) | Lệnh chạy trực tiếp / Tệp mở |
| --- | --- | --- |
| **Telegram gián đoạn / mất mạng ngoài** | 1. Tiếp tục chạy đầy đủ Web + Core + AI trên `127.0.0.1` bình thường.<br>2. Chuyển phần Notification sang minh họa payload sự kiện chuẩn và trạng thái lưu bảng `reminder_deliveries` (`pending` → `cancelled` khi đổi/hủy, `failed`/`delivery_unknown` khi mất mạng). | Mở [`docs/demo-tuan-14/backup/notification-event-samples.json`](demo-tuan-14/backup/notification-event-samples.json) và chạy `unittest` Notification mock theo `docs/05-trien-khai-song-song.md`. |
| **Docker / Core thật gặp sự cố trên máy trình bày** | Chạy bộ kiểm chứng **Vite HTTP Proxy thật + `services/ai/analyzer.py` thật** (2 lượt liên tiếp) và mở tệp JSON bằng chứng đã đóng dấu commit/ngày. | `Set-Location "BTL nhom 3/web"; npm run test:live:w14:proxy-check` và mở [`docs/demo-tuan-14/backup/w14-proxy-live-trace.json`](demo-tuan-14/backup/w14-proxy-live-trace.json). |
| **Swagger Gateway `:8080` không mở được** | Bật Swagger UI offline qua Prism đọc trực tiếp `docs/api/openapi.yaml` (cửa sổ 1 chạy Prism `:4010`, cửa sổ 2 chạy `serve_demo.py` `:8012`). | `npx.cmd --yes --package=@stoplight/prism-cli@5.16.0 prism mock -h 127.0.0.1 -p 4010 "BTL nhom 3/docs/api/openapi.yaml"` và `python "BTL nhom 3/docs/api/serve_demo.py"`. |
| **Cần chứng minh chất lượng AI & Web offline** | Chạy trực tiếp bộ đo AI 17 ca và bộ diễn tập UI 3 phiên của Web ngay trên terminal. | `python "BTL nhom 3/services/ai/evaluate_dataset.py"` (mở thêm [`backup/ai-eval-report.json`](demo-tuan-14/backup/ai-eval-report.json)) và `npm run test:journey` (trong `BTL nhom 3/web`). |

## 6. Ghi chú kết quả diễn tập thử & hạng mục chờ đồng bộ cuối

- **Ngày chạy thử bản dự phòng:** `08/12/2026` · **Commit nền:** `9b453d3` · **Nhánh:** `feat/t14-w06-demo-slides-backup`.
- **Những gì đã chạy thử và xác minh thành công:**
  1. Dựng và kiểm tra round-trip 9 slide PowerPoint ([`SmartSchedule-Tuan-14-Demo.pptx`](demo-tuan-14/SmartSchedule-Tuan-14-Demo.pptx), 102 phần tử, nhúng `architecture.png`, 0 cảnh báo).
  2. Kiểm chứng tự động gói demo & đường dẫn tài liệu/script bằng `npm run test:demo:check` (đối chiếu đủ 17 thao tác MVP khớp `openapi.yaml`).
  3. Diễn tập thành công bản dự phòng khi giả định **mất mạng / Telegram gián đoạn**:
     - `python "BTL nhom 3/services/ai/evaluate_dataset.py" --format json`: đạt **17/17 (`100%`)**, lưu tại `backup/ai-eval-report.json`.
     - `npm run test:live:w14:proxy-check`: đạt **2/2 lượt liên tiếp** qua **Vite HTTP Proxy thật + `services/ai/analyzer.py` thật** (+ Core HTTP stub), lưu tại `backup/w14-proxy-live-trace.json`.
     - `npm test`: đạt **55/55** (**9/9** tệp Vitest: 23 unit + 32 UI).
- **Phần chưa diễn tập trên dịch vụ thật & người theo dõi:**
  - Diễn tập trực tiếp **liên tục từ Web → Gateway → Core thật → AI thật → Notification → Telegram thật** và lưu clip/5 ảnh thật vào `docs/demo-tuan-14/backup/` hiện đang chờ **C01–C07 (`#46`–`#52`, TV1)** và **N02–N07 (`#67`–`#72`, TV4)** hoàn tất merge vào nhánh chung. Khi TV1 và TV4 chốt N05/N07/C07, TV2 chạy lại Mục 2.2, cập nhật số liệu N07 vào `slides-tuan-14.json` rồi chạy lại `slidej generate` để xuất bản `.pptx` cuối cùng trước buổi bảo vệ.
