# Kiểm thử hành trình Web tuần 14 (T14-W05 · Issue #58)

Tài liệu này tổng hợp cấu trúc tách lớp kiểm thử Web, bảng ca diễn tập UI với 3 phiên độc lập (`owner`, `member`, `outsider`), kết quả thực tế phân biệt rõ môi trường mô phỏng với dịch vụ thật, và hướng dẫn tái hiện cho **N06 (#71)**, **N07 (#72)** và **W06 (#59)**.

## 1. Phân tách 3 tầng kiểm thử Web

Các bộ kiểm thử trong `web/` được tách thành 3 tầng độc lập theo yêu cầu của issue `#58`:

| Tầng | Lệnh chạy (từ `BTL nhom 3/web`) | Phạm vi & tệp kiểm thử | Loại môi trường |
| --- | --- | --- | --- |
| **1. Unit test client & component** | `npm run test:unit` | `src/__tests__/api-client.test.js`, `src/__tests__/reminder-components.test.jsx` — kiểm tra HTTP client, ETag mạnh, múi giờ/offset/DST và từng component cô lập (`ReminderEditForm`, `ReminderCancelDialog`, `RemindersPanel`, `EvidenceReferences`, `AnalysisRunStatusBanner`). | Vitest + jsdom (mock `fetch`) |
| **2. Diễn tập UI & hồi quy toàn màn hình** | `npm run test:ui` (hoặc riêng hành trình W05: `npm run test:journey`) | `web-issues.test.jsx` (#22–#25), `web-extended-flows.test.jsx`, `ai-trigger-w01.test.jsx` (#54), `ai-status-w02.test.jsx` (#55), `schedule-display-w03.test.jsx` (#56), `schedule-edit-cancel-w04.test.jsx` (#57), `web-journey-w05.test.jsx` (#58), `reminder-version-races.test.jsx` (hồi quy #84). | Vitest + React Testing Library + mock Core theo OpenAPI |
| **3a. Kiểm chứng kịch bản live qua Vite Proxy thật + AI thật** | `npm run test:live:w14:proxy-check` | Khởi động Vite Dev Server thật (`vite.config.js`), proxy `/api/v1` qua TCP/HTTP thật tới Core HTTP stub gọi thẳng bộ phân tích **thật** `services/ai/analyzer.py` + `validate_pair`, chạy `tests/live_web_e2e_w14.mjs` **2 lượt liên tiếp**. | **Vite proxy thật + `services/ai` thật** + Core HTTP stub (không dùng PostgreSQL) |
| **3b. Hành trình live qua Gateway + Core + AI + PostgreSQL thật** | `npm run test:live` (nền W13) và `npm run test:live:w14 -- --report w14-live-trace.json` (hành trình W14) | Chạy trực tiếp qua `http://127.0.0.1:5173` → Vite proxy → Nginx Gateway (`8080`) → Core (`8000`) → AI (`8001`) → PostgreSQL thật. Tạo phòng mới mỗi lượt và xuất JSON đối chiếu ID cho N06/N07. | **Dịch vụ thật toàn stack (Docker Compose)** |

## 2. Bảng ca kiểm thử UI và hành trình (`W05-01` – `W05-09`)

| Mã ca | Điều kiện đầu vào | Bước thao tác chính | Kết quả mong đợi (UI & API) | Kết quả diễn tập UI (Vitest) | Kết quả Vite Proxy + AI thật (`proxy-check`) | Kết quả Gateway + Core thật |
| --- | --- | --- | --- | --- | --- | --- |
| `W05-01` | 3 tài khoản seed (`owner`, `member`, `outsider`), chưa có phiên chung | Đăng nhập từng tài khoản ở 3 phiên độc lập qua `POST /api/v1/sessions` và kiểm tra `GET /api/v1/me`; gọi `/me` không token. | 3 `accessToken` khác nhau; không token trả `401 UNAUTHENTICATED` kèm `requestId`. | **Đạt** (`web-journey-w05.test.jsx`) | **Đạt** (2/2 lượt) | Đạt qua HTTP (2/2 lượt, xem Mục 5) |
| `W05-02` | `owner` đã đăng nhập; `member` đã đăng nhập ở phiên khác | `owner` tạo phòng mới (`POST /groups`) lấy `inviteCode`; `member` tham gia bằng `inviteCode` (`POST /memberships`) và mở phòng. | `owner` có `myRole=owner` + `inviteCode`; `member` có `myRole=member`, không lộ `inviteCode`, mở được phòng mới. | **Đạt** | **Đạt** (2/2 lượt) | Đạt qua HTTP (2/2 lượt, xem Mục 5) |
| `W05-03` | Phòng mới có `owner` và `member` | Gửi 3 tin hội thoại chốt `10h ngày 02/12/2026`, nhắc trước 15 phút; gửi `@AI tạo lịch giúp nhóm.`; thử retry cùng `Idempotency-Key` và xung đột payload khác. | `POST /messages` (`201`) trước `POST /analysis-runs` (`202` + `Location`); retry giữ cùng `runId`; payload khác trả `409 CONFLICT`; poll `Location` kết thúc `scheduled` kèm `reminderId` và `evidenceMessageIds`. | **Đạt** | **Đạt** (`services/ai/analyzer.py` thật, 2/2 lượt) | Đạt qua HTTP (2/2 lượt, xem Mục 5) |
| `W05-04` | Lần phân tích `scheduled` vừa hoàn tất | Ghép `reminderId` trong `GET /reminders`; kiểm tra thẻ lịch trên UI. | UI và response khớp cùng `runId`/`reminderId`, giờ họp `10:00 · 02/12/2026`, giờ nhắc `09:45 · 02/12/2026` (`Asia/Ho_Chi_Minh`), `v1`, đúng tin căn cứ, không bịa địa điểm khi `location=null`. | **Đạt** | **Đạt** (2/2 lượt) | Đạt qua HTTP (2/2 lượt, xem Mục 5) |
| `W05-05` | `owner` xem thẻ lịch `v1` (`10:00`) | `owner` đổi giờ sang `11:00` → gửi `PATCH` kèm `If-Match: "v1"`, `{ startsAt: "2026-12-02T11:00:00+07:00" }`; tải lại Web (refresh) ở cả `owner` và `member`. | Server trả `200`, `ETag: "v2"`, `version: 2`, giữ `leadMinutes=15`; sau refresh cả `owner` và `member` đều thấy `11:00`, nhắc `10:45`, `v2`, khớp đúng `reminderId`. | **Đạt** | **Đạt** (2/2 lượt) | Đạt qua HTTP (2/2 lượt, xem Mục 5) |
| `W05-06` | Lịch đang ở `v2` (`11:00`) | `owner` hủy lịch (`If-Match: "v2"`, `{ status: "cancelled" }`); `member` tải lại trang. | Server trả `200`, `ETag: "v3"`, `status: "cancelled"`; `member` tải lại thấy `Đã hủy` (`cancelled`, `v3`) và không có nút sửa/hủy. | **Đạt** (`schedule-edit-cancel-w04.test.jsx`) | **Đạt** (2/2 lượt) | Đạt qua HTTP (2/2 lượt, xem Mục 5) |
| `W05-07` | Phòng mới thứ hai có `owner` và `member` | Gửi hội thoại mâu thuẫn (`8h30` vs `10h`) rồi gọi `@AI nhóm họp lúc nào?`; làm mới/refresh Web. | `outcome=needs_clarification`, `reminderId=null`; hiển thị duy nhất 1 câu hỏi `senderType=ai` trong luồng chat (không trùng sau refresh), đủ 2 tin căn cứ và `0` thẻ lịch mới. | **Đạt** | **Đạt** (`services/ai/analyzer.py` thật, 2/2 lượt) | Đạt qua HTTP (2/2 lượt, xem Mục 5) |
| `W05-08` | `member` mở phòng; lịch ở `v2` | Trên UI `member` chỉ xem lịch (không có nút sửa/hủy), thử thêm `outsider` từ form thành viên; trên API thử `member` gửi `PATCH /reminders/{id}`, `owner` gửi `If-Match: "v1"` (cũ) và gửi thiếu `If-Match`. | `member` bị chặn `403 FORBIDDEN`; `If-Match` cũ trả `412 VERSION_MISMATCH` (UI tải bản `v2` và hiện khung xung đột); thiếu `If-Match` trả `428 PRECONDITION_REQUIRED`; mọi ca lỗi có `requestId` và không đổi dữ liệu trên server. | **Đạt** | **Đạt** (2/2 lượt) | Đạt qua HTTP (2/2 lượt, xem Mục 5) |
| `W05-09` | `outsider` đăng nhập phiên độc lập, không thuộc phòng | Mở trực tiếp `/groups/{groupId}` trên Web và gọi `GET /groups`, `GET /messages`, `POST /analysis-runs`, `GET /reminders`, `PATCH /reminders/{id}`. | Server chặn tất cả bằng `403 FORBIDDEN` kèm `requestId`; UI hiện banner lỗi `403`, ẩn panel lịch/thành viên và không rò rỉ tin nhắn hay lịch chung. | **Đạt** | **Đạt** (2/2 lượt) | Đạt qua HTTP (2/2 lượt, xem Mục 5) |

## 3. Kết quả trước khi tích hợp #84

- **Môi trường:** Windows, Node `v26.13.1`, Python `3.14.3`, Vitest `v3.2.7`, Vite `v6.3.6`.
- **Nhánh:** `feat/t14-w05-gateway-web-e2e` (xếp chồng trên `feat/t14-w04-schedule-edit-cancel` commit `1a2838b` + đã merge `origin/main` `e47c2df`).
- **Tổng hợp lệnh & kết quả:**
  1. `npm run test:unit` (tầng 1 — client & component cô lập): **23/23 đạt** (**2/2** tệp: `api-client.test.js` 19 test, `reminder-components.test.jsx` 4 test).
  2. `npm run test:ui` (tầng 2 — diễn tập UI & hồi quy toàn màn hình): **32/32 đạt** (**7/7** tệp: `web-journey-w05.test.jsx` 2 test, `schedule-edit-cancel-w04.test.jsx` 6 test, `schedule-display-w03.test.jsx` 6 test, `ai-status-w02.test.jsx` 7 test, `ai-trigger-w01.test.jsx` 5 test, `web-extended-flows.test.jsx` 2 test, `web-issues.test.jsx` 4 test).
  3. Tổng bộ Vitest (`npm test`): **55/55 đạt** (**9/9** tệp test, `0` lỗi).
  4. `npm run test:live:w14:proxy-check` (tầng 3a — Vite HTTP Proxy thật + `services/ai/analyzer.py` thật + Core HTTP stub): **2/2 lượt liên tiếp đạt** (`runTag=45e69371` và `runTag=902a4ff7`).
  5. `npm run build`: **đạt** (`dist/assets/index-Bg4uC1x3.js`, `dist/assets/index-Bs8ppDYN.css`).

### Bảng ID mẫu từ lượt chạy `test:live:w14:proxy-check` (dữ liệu đối chiếu schema cho N06/N07)

> **Lưu ý phân biệt môi trường:** Các ID dưới đây sinh từ **Vite proxy thật + `services/ai/analyzer.py` thật + Core HTTP stub** (chưa phải PostgreSQL thật). Khi chạy trên stack thật bằng `npm run test:live:w14 -- --report w14-live-trace.json`, cập nhật lại bảng này bằng bản ghi thật kèm `eventId` / `deliveryId` từ N06 (`#71`).

| Lượt chạy (`runTag`) | Nhánh | `groupId` | `triggerMessageId` | `runId` | `reminderId` / `aiMessageId` | Phiên bản / ETag / Kết quả |
| --- | --- | --- | --- | --- | --- | --- |
| `45e69371` (Lượt 1) | `scheduled` | `aec40cfd-ed8a-4a45-906c-c1bc03b7f70b` | `a6575434-49d2-45bf-9fe9-b03092095408` | `da6f323e-d76d-4117-b384-9ce5b3b3ed09` | `reminderId`: `671b7a14-371d-43cb-baaa-54d95a152f31` | `v1` (`10:00`) → `v2` (`11:00`, `ETag: "v2"`) → `v3` (`cancelled`, `ETag: "v3"`) |
| `45e69371` (Lượt 1) | `needs_clarification` | `f264e97e-4436-4fdf-8e0b-fddf3e9602bf` | `ce56eab9-887c-428a-9af9-bf9d97df4e5f` | `c5be7d59-a579-45a0-8917-83df98feae8f` | `aiMessageId`: `dc9d784a-4e9d-481d-8d2b-e302a56fae7a` (`reminderId: null`) | 1 câu hỏi AI (`"Nhóm chọn họp lúc 8h30 hay 10h ngày 02/12?"`), `0` thẻ lịch |
| `902a4ff7` (Lượt 2) | `scheduled` | `4aa03099-8063-47f7-9a50-b6e697a50b64` | `9f961431-3f6a-4deb-bf1f-186aa6aa330b` | `5f67ac31-369a-45a7-b316-fcb6336bd2f9` | `reminderId`: `4b6616b3-fba8-416a-a832-42a4eff97a56` | `v1` (`10:00`) → `v2` (`11:00`, `ETag: "v2"`) → `v3` (`cancelled`, `ETag: "v3"`) |
| `902a4ff7` (Lượt 2) | `needs_clarification` | `e52ca17e-cc33-4f08-9765-e64ce6fcbd83` | `48e4e2fe-e579-4112-9188-e335b149033b` | `3596c169-caea-4265-b34d-d9a48b826403` | `aiMessageId`: `10208543-eebe-4b1a-a516-369d5ae8a0ec` (`reminderId: null`) | 1 câu hỏi AI, `0` thẻ lịch |

## 4. Hướng dẫn diễn tập lại trên Gateway + Core + AI thật (dùng cho W05/N06/W06)

Chạy từ nhánh tích hợp có Core C01–C05 (`#46`–`#50`) với Docker đang hoạt động.

### 4.1. Khởi động stack thật và chạy kiểm thử tự động 2 lượt liên tiếp

```powershell
Set-Location 'BTL nhom 3'
docker compose up -d --build --wait
docker compose exec -T core python -m app.seed

Set-Location 'web'
# Lượt nền Tuần 13 (#22-#25)
npm run test:live

# Hai lượt liên tiếp hành trình Tuần 14 (#54-#58) qua Vite Proxy -> Gateway -> Core + AI -> PostgreSQL
npm run test:live:w14 -- --report w14-live-run1.json
npm run test:live:w14 -- --report w14-live-run2.json
```

### 4.2. Kịch bản diễn tập giao diện bằng 3 cửa sổ/tab độc lập & danh mục ảnh cần chụp

Mở `http://127.0.0.1:5173` trên 3 cửa sổ riêng biệt (hoặc 3 hồ sơ/tab ẩn danh để cô lập cookie `refreshToken` và `sessionStorage`):

1. **Cửa sổ 1 (Owner):** đăng nhập `owner@smartschedule.example.com` / `SmartSchedule-demo-13` → tạo phòng mới → sao chép `inviteCode`.
2. **Cửa sổ 2 (Member):** đăng nhập `member@smartschedule.example.com` / `SmartSchedule-demo-13` → dán `inviteCode` vào **Tham gia bằng mã mời** → vào phòng.
3. **Chốt giờ & gọi `@AI` (Chụp ảnh 1 — thẻ lịch `v1` + DevTools Network `202 Location` & `200 GET run`):**
   - Owner: `Họp ngày 02/12/2026 lúc 8h30 nhé?`
   - Member: `Chuyển sang 10h được không?`
   - Owner: `Chốt 10h ngày 02/12, nhắc trước 15 phút.`
   - Owner: `@AI tạo lịch giúp nhóm.`
   - Đối chiếu `runId`, `reminderId`, giờ họp `10:00`, nhắc `09:45`, `v1`, và bấm **Xem trong hội thoại** trên tin căn cứ.
4. **Đổi giờ `10:00 → 11:00` & Refresh 2 tài khoản (Chụp ảnh 2 — DevTools `PATCH If-Match: "v1"` → `200 ETag: "v2"` + màn hình Owner và Member sau `F5`):**
   - Owner bấm **Đổi giờ**, chọn `11:00`, bấm **Lưu giờ mới** → thẻ ghi `11:00`, nhắc `10:45`, `v2`.
   - Nhấn `F5` trên cả Cửa sổ 1 (Owner) và Cửa sổ 2 (Member): cả hai khớp đúng `reminderId`, `11:00`, `10:45`, `v2`; Cửa sổ 2 hiển thị chế độ chỉ xem.
5. **Xung đột 2 tab `412` (Chụp ảnh 3):** mở thêm tab Owner thứ 2 khi lịch ở `v2`, tab A đổi sang `12:00` (`v3`), tab B sửa từ bản cũ `v2` → thấy banner `412 VERSION_MISMATCH` và dữ liệu `12:00 (v3)` được tải lại.
6. **Nhánh hỏi lại `needs_clarification` (Chụp ảnh 4):** tạo phòng mới thứ hai, gửi `Họp ngày 02/12/2026 lúc 8h30 nhé?`, `Mình chỉ họp được lúc 10h.`, `@AI nhóm họp lúc nào?` → thấy đúng 1 câu hỏi AI trong chat, 2 tin căn cứ và `0` thẻ lịch sau `F5`.
7. **Ca từ chối Outsider (Chụp ảnh 5):** **Cửa sổ 3 (Outsider)** đăng nhập `outsider@smartschedule.example.com` / `SmartSchedule-demo-13` → nhập `groupId` vào **Mở phòng theo Group ID** → thấy banner `403 FORBIDDEN` kèm `requestId`, không hiển thị tin nhắn hay lịch.

## 5. Kết quả sau khi tích hợp #84

- Vitest: **59/59 đạt** trên 10 tệp. `test:ui` chạy cả bộ hồi quy trạng thái và phiên bản của #84. `npm run build` thành công.
- `test:live:w14`: **2/2 lượt đạt** qua Vite proxy → Nginx Gateway → Core, AI và PostgreSQL 17. Mỗi lượt tạo phòng mới và xuất trace JSON.
- Cả hai lượt kiểm tra đăng nhập, phân quyền, gửi tin, retry idempotent, kết quả AI, đổi giờ `v1 → v2`, hủy lịch ở `v3` và nhánh AI hỏi lại với 0 lịch mới. Kiểm tra các phản hồi `401`, `403`, `409`, `412` và `428` có `requestId`.
- Còn phần ảnh/clip diễn tập giao diện trên ba phiên trình duyệt theo Mục 4.2. Các lượt live ghi nhận kết quả ở tầng HTTP. TV2 có thể dùng các ID dưới đây để đối chiếu với TV4 khi diễn tập N06/N07.

| Lượt chạy | `runId` tạo lịch | `reminderId` | `runId` hỏi lại | `aiMessageId` |
| --- | --- | --- | --- | --- |
| `3cb82a3a` | `376652c0-4660-4393-958d-f0c5c2ef6a13` | `75e9d111-f570-4ffe-b8d5-561b83f453d1` | `607c3573-9f3b-4db5-a858-0a0bd97cb4d5` | `c39b8b5b-c501-4ef8-a915-9f2cc2772106` |
| `24b7950e` | `d95aa376-a3f6-4a53-a286-1fef71eda707` | `77f866fb-4300-455f-8222-1d75780dd743` | `dbdf3d64-3883-48a4-9643-d35a7d27d016` | `fa14b731-bc30-42fa-8160-73fc87afbf44` |

## 6. Ghi nhận lỗi phát hiện trong quá trình diễn tập

Script live từng so sánh giờ theo chuỗi UTC+07:00. Core trả về UTC, ví dụ `03:00:00+00:00` tương ứng `10:00:00+07:00`, khiến script báo sai. Bốn điểm kiểm tra giờ trong hành trình nay yêu cầu offset rõ ràng và so sánh theo thời điểm.
