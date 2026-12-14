# Quickstart và Tổng quan API SmartSchedule · T15-05

**Issue:** [#108](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/108) · **Phiên bản API:** `/api/v1` (OpenAPI 3.1.1) · **Mốc tham chiếu:** Bản ứng viên [`5c37de3`](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/commit/5c37de35ecf84b56dde156d99fdc5b6adf0550fd) ([13-ban-ung-vien-tuan-15.md](13-ban-ung-vien-tuan-15.md)) và nhánh `feat/room-member-management` sau khi gộp `main`

Tài liệu này giúp người mới sử dụng OpenAPI của SmartSchedule hoàn thành trọn vẹn một luồng nghiệp vụ từ **khởi động bản ứng viên → xác thực → gửi hội thoại `@AI` → theo dõi `Location` → đọc lịch nhắc chung**, đồng thời tóm tắt đối tượng sử dụng, use case, giá trị, chỉ số thành công và hướng phát triển tiếp theo của API.

> **Phạm vi thao tác theo nhánh:** Trên nhánh `feat/room-member-management` (đã gộp `main`), đặc tả có **31 thao tác** (**27 thao tác live** gồm 23 thao tác nền + 4 thao tác đổi tên phòng, rời phòng, xóa thành viên, chuyển quyền chủ phòng; và **4 thao tác Admin ngoài MVP**). Trên bản ứng viên [`5c37de3`](13-ban-ung-vien-tuan-15.md), Gateway phục vụ **23 thao tác live** (cộng 4 thao tác Admin trong đặc tả = 27 thao tác). Luồng Quickstart 5 bước bên dưới chạy thống nhất trên cả hai mốc.

**Tài liệu gốc đi kèm:** [Đặc tả OpenAPI](api/openapi.yaml) · [Bảng hợp đồng API](03-api-contract.md) · [Swagger live qua Gateway](http://127.0.0.1:8080/docs) · [Kiến trúc & ERD](02-thiet-ke.md) · [Kịch bản chuyển đổi v1 → v2](14-chuyen-doi-api-v1-v2.md)

---

## 1. Tổng quan sản phẩm API

### 1.1. Đối tượng sử dụng API

| Nhóm đối tượng | Vai trò & cách tương tác | Phạm vi trên `/api/v1` |
| --- | --- | --- |
| **Ứng dụng Web React (`web/`)** | Client chính gọi REST API qua Vite proxy (`/api/v1/...`) và API Gateway (`nginx` tại cổng `8080`). | 27 thao tác live trên nhánh `feat/room-member-management` (23 thao tác live trên bản ứng viên `5c37de3`). |
| **Kỹ sư tích hợp / bên thứ ba / QA** | Dùng [OpenAPI 3.1.1](api/openapi.yaml), Swagger UI hoặc script (`curl`, PowerShell, Python, Newman) để tích hợp và kiểm thử hợp đồng. | 27 thao tác live trên nhánh hiện tại (23 trên `5c37de3`) qua Gateway (`/openapi.json`, `/docs`) hoặc mock qua Prism. |
| **Người dùng cuối (`owner` / `member`)** | Chủ phòng (`owner`) tạo phòng, đổi tên phòng, xem `inviteCode`, thêm/xóa thành viên, chuyển quyền chủ phòng, đổi giờ hoặc hủy lịch nhắc; thành viên (`member`) chat, tự rời phòng, gọi `@AI`, tạo tay lịch phòng và quản lý lịch cá nhân. | Kiểm soát quyền trên từng request tại Core Service. |
| **Quản trị viên (`admin`)** *(ngoài MVP)* | Tra cứu, khóa/mở khóa hoặc xóa tài khoản người dùng (`/admin/users`). | 4 thao tác được đặc tả trong [OpenAPI](api/openapi.yaml) và [03-api-contract.md](03-api-contract.md); **chưa công bố** qua `/openapi.json` trên Gateway. |
| **Dịch vụ nội bộ (`ai`, `notification`)** | Core gọi AI Service (`POST /internal/analyze`) và đẩy sự kiện sang Redis cho Notification Worker gửi Telegram. | Mạng nội bộ Compose; **không** mở qua API Gateway công khai. |

### 1.2. Các trường hợp sử dụng chính

| Nhóm Use Case | Endpoint tiêu biểu (`/api/v1`) | Kết quả nghiệp vụ |
| --- | --- | --- |
| **Tài khoản & phiên** | `POST /users`, `POST /sessions`, `POST /sessions/refresh`, `GET /me`, `DELETE /sessions/current` | Đăng ký, cấp JWT Bearer `accessToken` (`expiresIn: 900` giây) kèm cookie `refreshToken` `HttpOnly` xoay vòng theo phiên. |
| **Phòng chat & thành viên** | `POST /groups`, `PATCH /groups/{groupId}`, `POST /memberships`, `POST /groups/{groupId}/memberships`, `DELETE /groups/{groupId}/memberships/me`, `DELETE /groups/{groupId}/memberships/{userId}`, `PATCH /groups/{groupId}/owner`, `GET /me/groups`, `GET /groups/{groupId}`, `GET /groups/{groupId}/memberships` | Tạo/đổi tên phòng (`owner` nhận `inviteCode`), tham gia bằng mã mời hoặc thêm trực tiếp bằng `userId` (`201` / `409`), tự rời phòng, xóa thành viên, chuyển quyền chủ phòng và tự xóa phòng khi chỉ còn 1 người. |
| **Hội thoại & phân tích `@AI`** | `POST /groups/{groupId}/messages`, `GET /groups/{groupId}/messages`, `POST /groups/{groupId}/analysis-runs`, `GET /groups/{groupId}/analysis-runs/{runId}` | Lưu tin nhắn tiếng Việt theo `seq`, kích hoạt phân tích bất đồng bộ (`202` + `Location`) với `Idempotency-Key`, trả 1 trong 3 `outcome`: `scheduled`, `needs_clarification`, `no_action` (hoặc `status: failed` kèm `errorCode`). |
| **Lịch nhắc chung của phòng** | `POST /groups/{groupId}/reminders`, `GET /groups/{groupId}/reminders`, `PATCH /groups/{groupId}/reminders/{reminderId}` | Xem danh sách lịch phân trang/lọc theo `[from, to)` và `status`; tạo tay lịch chung; `owner` đổi giờ hoặc hủy lịch kèm `If-Match` / `ETag` (`412`, `428`) và phát sự kiện cập nhật nhắc Telegram. |
| **Lịch cá nhân tổng hợp** | `GET /me/calendar`, `GET/POST /me/calendar-events`, `PATCH/DELETE /me/calendar-events/{eventId}` | Gộp sự kiện cá nhân tự tạo (`personalEvents`) với lịch phòng (`roomReminders`) theo bộ lọc `from`, `to`, `source`, `groupId`. |

### 1.3. Giá trị mang lại

- **Chốt lịch tự động kèm bằng chứng truy vết:** AI chuyển hội thoại nhiều lượt (có đề xuất, đổi ý, tin ngoài lề hoặc bất đồng) thành lịch nhắc chung có `evidenceMessageIds` hoặc câu hỏi làm rõ ngay trong phòng chat.
- **Bất đồng bộ, chống trùng và chống ghi đè:** Mẫu `202 Accepted` + `Location` giải phóng kết nối HTTP khi AI xử lý; `Idempotency-Key` chuẩn hóa payload chống tạo lặp lịch khi retry (`202` trả run cũ, `409` nếu khác payload); `If-Match` / `ETag` ngăn ghi đè đồng thời và đồng bộ hủy lượt gửi cũ sang Notification Service.
- **Một nguồn chân lý từ OpenAPI 3.1.1:** Core nạp trực tiếp [docs/api/openapi.yaml](api/openapi.yaml) để phục vụ `/openapi.json` và `/docs`, kết hợp kiểm tra tự động với [03-api-contract.md](03-api-contract.md) và hỗ trợ dựng mock Prism độc lập cho frontend.

### 1.4. Chỉ số thành công (KPIs)

| Chỉ số | Mục tiêu | Kết quả đã ghi nhận trên repo | Nguồn đối chiếu |
| --- | --- | --- | --- |
| **Thời gian làm quen Quickstart** | Người mới hoàn thành luồng 5 bước qua Gateway dưới 10 phút. | Đủ hướng dẫn khởi động 10 dịch vụ, Swagger UI + PowerShell copy-paste trên `5c37de3`. | Tài liệu này (Mục 2) |
| **Độ khớp hợp đồng API** | 100% endpoint live khớp OpenAPI và bảng hợp đồng. | **31/31** thao tác (`27` live + `4` admin) khớp trên nhánh hiện tại; **23/23** thao tác live (`27/27` đặc tả) khớp trên `5c37de3`. | [ss103-5c37de3.txt](assets/ban-ung-vien-tuan-15/ss103-5c37de3.txt), [check_live_contract.py](../tests/check_live_contract.py) |
| **Chất lượng phân tích tiếng Việt (`@AI`)** | Đúng nhánh nghiệp vụ trên hội thoại mẫu tiếng Việt. | `AI_ENGINE=rule`: **17/17** khớp 6/6 trường; `hybrid` (`qwen2.5:3b`): **17/17** hợp lệ schema, **15/17** đúng `outcome`, fallback lỗi **3/3** đạt. | [12-kiem-thu-ai-tuan-15.md](12-kiem-thu-ai-tuan-15.md) |
| **Chống trùng & tranh chấp dữ liệu** | 0 run trùng cùng `Idempotency-Key`; trả đúng `409`/`412`/`428`/`403`. | Đạt toàn bộ ca kiểm tra trên `smoke_core`, `smoke_analysis_outcomes`, `smoke_user_calendar`, `test:live:w14` và bộ test quản lý thành viên. | [13-ban-ung-vien-tuan-15.md](13-ban-ung-vien-tuan-15.md), [test_room_membership_management.py](../tests/test_room_membership_management.py) |
| **Tải Gateway & gửi Telegram thật** | Ghi nhận p95 tải đọc/ghi và tỉ lệ gửi nhắc thật qua Telegram Bot API. | Đang triển khai/tổng hợp riêng tại các issue Tuần 15 (`#104`, `#115`, `#109`). | [13-ban-ung-vien-tuan-15.md](13-ban-ung-vien-tuan-15.md#4-bàn-giao-mốc-kiểm-thử) |

### 1.5. Hướng phát triển tiếp theo

- **Ngắn hạn (hoàn thiện bàn giao Tuần 15):** Hợp nhất nhánh `feat/room-member-management` (đổi tên phòng, xóa/rời thành viên, chuyển chủ phòng và tự xóa phòng 1 người) vào `main`, hoàn tất gửi thông báo Telegram thật khi lịch đến hạn (`#115`), bổ sung số liệu tải Gateway (`#104`) và báo cáo tổng hợp (`#109`), đóng gói bản phát hành gắn tag (`#110`).
- **Trung hạn (nâng cấp hợp đồng & vận hành):** Áp dụng quy trình chuyển đổi không gián đoạn từ `/api/v1` sang `/api/v2` khi thay đổi cấu trúc response (ví dụ `startsAt` → `startTime` trong [14-chuyen-doi-api-v1-v2.md](14-chuyen-doi-api-v1-v2.md)); bổ sung Server-Sent Events hoặc WebSocket để giảm polling `Location`; bật xác thực `AI_API_KEY` nội bộ, rate limiting tại Gateway và triển khai 4 endpoint `/admin/users` nếu mở rộng ra ngoài MVP.
- **Dài hạn (tính năng sản phẩm):** Hỗ trợ lịch lặp lại (recurring), đồng bộ hai chiều Google Calendar / iCal, cải thiện trích xuất `hybrid` LLM cho câu hỏi phức tạp và mở rộng đa kênh thông báo / đa ngôn ngữ ngoài tiếng Việt.

---

## 2. Quickstart từng bước từ bản ứng viên `5c37de3`

Luồng mẫu dưới đây tái hiện hành trình chuẩn trên **bản ứng viên `5c37de3`** với `AI_ENGINE=rule`: đăng nhập tài khoản seed → tạo phòng → gửi 4 tin nhắn chốt họp 10h ngày 02/12 → gọi `@AI` → theo header `Location` lấy kết quả → đọc lịch nhắc chung vừa lưu.

### Điều kiện tiên quyết

- Hệ điều hành Windows với **PowerShell**, **Git**, và **Docker Desktop** (chạy Linux containers, Docker Compose hỗ trợ `--wait`).
- Các cổng trên `127.0.0.1` đang trống: `5173` (Web), `8080` (Gateway), `8000` (Core), `8001` (AI), `8003` (Notification).
- Mật khẩu seed mặc định trong [.env.example](../.env.example): `SmartSchedule-demo-13`.

### Bước 1: Lấy đúng mã nguồn ứng viên, khởi động stack và seed dữ liệu

Mở **cửa sổ PowerShell mới** ở thư mục chưa có thư mục con `ss103-demo` và chạy đúng các lệnh của [#103](13-ban-ung-vien-tuan-15.md):

```powershell
$sha = '5c37de35ecf84b56dde156d99fdc5b6adf0550fd'
git clone --no-checkout https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3.git ss103-demo
if ($LASTEXITCODE) { throw 'Không tạo được bản sao' }
Set-Location ss103-demo
git switch --detach $sha
if ((git rev-parse HEAD) -ne $sha -or (git status --porcelain)) { throw 'Kiểm tra lại SHA và cây làm việc' }
Set-Location 'BTL nhom 3'

$env:CORE_JWT_SECRET = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$env:AI_ENGINE = 'rule'
$env:AI_TIMEOUT_SECONDS = '15'
$env:TELEGRAM_BOT_TOKEN = $null
$env:AI_API_KEY = $null
$dc = @('-p', 'ss103', '--env-file', '.env.example')
docker compose @dc config --quiet
if ($LASTEXITCODE) { throw 'Cấu hình Compose không hợp lệ' }
docker compose @dc up -d --build --wait --wait-timeout 180
if ($LASTEXITCODE) { throw 'Kiểm tra docker compose @dc ps và logs' }
docker compose @dc ps
docker compose @dc exec -T core python -m app.seed
```

Kiểm tra nhanh Gateway trước khi gọi API:
- `docker compose @dc ps` hiển thị 8 dịch vụ có healthcheck ở trạng thái `healthy` và 2 worker (`core-outbox`, `notification-worker`) ở trạng thái `Up`.
- `Invoke-RestMethod http://127.0.0.1:8080/health` trả `ok`.
- Mở **Swagger UI live** tại `http://127.0.0.1:8080/docs`.

> **Ba tài khoản seed có sẵn:** `owner@smartschedule.example.com`, `member@smartschedule.example.com`, `outsider@smartschedule.example.com` (cùng mật khẩu `SmartSchedule-demo-13`).

### Bước 2: Xác thực (`POST /api/v1/sessions`) và kiểm tra phiên (`GET /api/v1/me`)

> **Thao tác trên Swagger UI:** Mở `POST /sessions` → **Try it out** → **Execute** (ví dụ mặc định đã điền sẵn tài khoản `owner`). Sao chép `accessToken` trong phản hồi `201`, bấm nút **Authorize** ở đầu trang và dán giá trị đó (Swagger tự thêm tiền tố `Bearer`). Sau đó thử `GET /me` để xác nhận trả `200`.

Hoặc chạy trong cùng phiên PowerShell:

```powershell
$base = 'http://127.0.0.1:8080'
$loginBody = @{
  email    = 'owner@smartschedule.example.com'
  password = 'SmartSchedule-demo-13'
} | ConvertTo-Json

$session = Invoke-RestMethod -Method Post -Uri "$base/api/v1/sessions" `
  -ContentType 'application/json' -Body $loginBody -SessionVariable webSession
$headers = @{ Authorization = "Bearer $($session.accessToken)" }

$me = Invoke-RestMethod -Method Get -Uri "$base/api/v1/me" -Headers $headers
$me
```

**Request mẫu (`POST /api/v1/sessions`):**

<!-- openapi: POST /sessions request -->
```json
{
  "email": "owner@smartschedule.example.com",
  "password": "SmartSchedule-demo-13"
}
```

**Response `201 Created` (`Session` + header `Set-Cookie` `HttpOnly`):**

<!-- openapi: POST /sessions 201 -->
```json
{
  "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.quickstart.demo",
  "tokenType": "Bearer",
  "expiresIn": 900,
  "user": {
    "id": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    "displayName": "Chủ phòng demo",
    "email": "owner@smartschedule.example.com",
    "systemRole": "user",
    "status": "active"
  }
}
```

**Response `200 OK` từ `GET /api/v1/me`:**

<!-- openapi: GET /me 200 -->
```json
{
  "id": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  "displayName": "Chủ phòng demo",
  "email": "owner@smartschedule.example.com",
  "systemRole": "user",
  "status": "active"
}
```

### Bước 3: Tạo phòng chat (`POST /api/v1/groups`) và gửi hội thoại mẫu (`POST /api/v1/groups/{groupId}/messages`)

Sử dụng 4 tin nhắn chuẩn hóa từ [resolved.request.json](../services/ai/samples/resolved.request.json) (đề xuất 8h30 → đổi 10h → chốt 10h ngày 02/12 nhắc trước 15 phút → gọi `@AI`):

```powershell
$group = Invoke-RestMethod -Method Post -Uri "$base/api/v1/groups" `
  -Headers $headers -ContentType 'application/json' `
  -Body (@{ name = 'Nhóm Quickstart' } | ConvertTo-Json)
$groupId = $group.id

$texts = @(
  'Họp ngày 02/12/2026 lúc 8h30 nhé?',
  'Chuyển sang 10h được không?',
  'Chốt 10h ngày 02/12, nhắc trước 15 phút.',
  '@AI tạo lịch giúp nhóm.'
)

$messages = foreach ($t in $texts) {
  Invoke-RestMethod -Method Post -Uri "$base/api/v1/groups/$groupId/messages" `
    -Headers $headers -ContentType 'application/json' `
    -Body (@{ text = $t } | ConvertTo-Json -Compress)
}
$triggerMessageId = $messages[-1].id
```

**Request & Response `201 Created` khi tạo phòng (`POST /api/v1/groups`):**

<!-- openapi: POST /groups request -->
```json
{
  "name": "Nhóm Quickstart"
}
```

<!-- openapi: POST /groups 201 -->
```json
{
  "id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "name": "Nhóm Quickstart",
  "myRole": "owner",
  "inviteCode": "demo-invite-code-1234"
}
```

**Request & Response `201 Created` của tin nhắn gọi `@AI` (`POST /api/v1/groups/{groupId}/messages`):**

<!-- openapi: POST /groups/{groupId}/messages request -->
```json
{
  "text": "@AI nhắc cả nhóm họp lúc 10h, trước 15 phút."
}
```

<!-- openapi: POST /groups/{groupId}/messages 201 -->
```json
{
  "id": "22222222-2222-4222-8222-222222222222",
  "groupId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "senderType": "user",
  "senderId": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  "text": "@AI nhắc cả nhóm họp lúc 10h, trước 15 phút.",
  "replyToId": null,
  "seq": 4,
  "sentAt": "2026-11-25T02:01:00Z"
}
```

> *Tùy chọn mời thành viên:* Chủ phòng có thể gửi `inviteCode` cho `member@smartschedule.example.com` gọi `POST /api/v1/memberships`, hoặc thêm trực tiếp bằng `POST /api/v1/groups/{groupId}/memberships` với `{"userId": "<memberId>"}`.

### Bước 4: Gửi yêu cầu phân tích AI (`POST /api/v1/groups/{groupId}/analysis-runs`)

Bắt buộc truyền header `Idempotency-Key` (1–128 ký tự). Core commit bản ghi `queued` rồi trả **`202 Accepted`** kèm header **`Location`** để client poll mà không giữ kết nối lâu:

```powershell
$runHeaders = @{
  Authorization     = $headers.Authorization
  'Idempotency-Key' = "quickstart-$([guid]::NewGuid().ToString('N'))"
}
$runBody = @{ triggerMessageId = $triggerMessageId } | ConvertTo-Json

$acceptedResp = Invoke-WebRequest -Method Post `
  -Uri "$base/api/v1/groups/$groupId/analysis-runs" `
  -Headers $runHeaders -ContentType 'application/json' -Body $runBody

$accepted = $acceptedResp.Content | ConvertFrom-Json
$location = [string]$acceptedResp.Headers['Location']
Write-Host "HTTP $($acceptedResp.StatusCode) -> Location: $location"
```

**Request mẫu (`POST /api/v1/groups/{groupId}/analysis-runs`):**

<!-- openapi: POST /groups/{groupId}/analysis-runs request -->
```json
{
  "triggerMessageId": "22222222-2222-4222-8222-222222222222"
}
```

**Response `202 Accepted` (kèm header `Location: /api/v1/groups/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/analysis-runs/11111111-1111-4111-8111-111111111111`):**

<!-- openapi: POST /groups/{groupId}/analysis-runs 202 -->
```json
{
  "id": "11111111-1111-4111-8111-111111111111",
  "status": "queued"
}
```

> **Quy tắc idempotency:** Gửi lại cùng `Idempotency-Key` và cùng payload từ cùng tài khoản/phòng sẽ nhận lại `202` với `id` và `status` hiện tại của run cũ (không xếp xử lý lần hai). Dùng lại cùng khóa nhưng đổi `triggerMessageId` hoặc `focusMessageId` sẽ nhận `409 CONFLICT`.

### Bước 5: Theo header `Location` để poll và đọc kết quả (`GET /api/v1/groups/{groupId}/analysis-runs/{runId}`)

`Location` là đường dẫn tương đối qua Gateway (`/api/v1/groups/{groupId}/analysis-runs/{runId}`). Ghép với `$base` rồi poll tới khi `status` đạt `completed` hoặc `failed`:

```powershell
$deadline = (Get-Date).AddSeconds(20)
do {
  $pollResp = Invoke-WebRequest -Method Get -Uri "$base$location" -Headers $headers
  $run = $pollResp.Content | ConvertFrom-Json
  if ($run.status -in @('completed', 'failed')) { break }
  Start-Sleep -Milliseconds 250
} while ((Get-Date) -lt $deadline)

$requestId = [string]$pollResp.Headers['X-Request-ID']
Write-Host "Status=$($run.status) Outcome=$($run.outcome) X-Request-ID=$requestId"
$run | ConvertTo-Json -Depth 5
```

**Response `200 OK` khi nhóm đã chốt (`outcome: scheduled`, kèm header `X-Request-ID`):**

<!-- openapi: GET /groups/{groupId}/analysis-runs/{runId} 200 -->
```json
{
  "id": "11111111-1111-4111-8111-111111111111",
  "status": "completed",
  "evidenceMessageIds": [
    "22222222-2222-4222-8222-222222222222"
  ],
  "errorCode": null,
  "outcome": "scheduled",
  "reminderId": "33333333-3333-4333-8333-333333333333",
  "question": null
}
```

Các trạng thái kết thúc khác bạn có thể gặp (đều xem được trong [OpenAPI](api/openapi.yaml) hoặc mục chọn **Kịch bản AI** của Swagger UI mock):

- **Nhóm chưa chốt (`needs_clarification`):** Core tự đăng `question` vào phòng chat dưới `senderType: "ai"`. Ví dụ nếu gửi 3 tin của [clarify.request.json](../services/ai/samples/clarify.request.json):

<!-- openapi: GET /groups/{groupId}/analysis-runs/{runId} 200 -->
```json
{
  "id": "11111111-1111-4111-8111-111111111111",
  "status": "completed",
  "evidenceMessageIds": [
    "22222222-2222-4222-8222-222222222222"
  ],
  "errorCode": null,
  "outcome": "needs_clarification",
  "reminderId": null,
  "question": "Nhóm chọn họp 8h30 hay 10h?"
}
```

- **Không dẫn đến lịch (`no_action`)** và **Phân tích lỗi (`status: failed`):**

<!-- openapi: GET /groups/{groupId}/analysis-runs/{runId} 200 -->
```json
{
  "id": "11111111-1111-4111-8111-111111111111",
  "status": "completed",
  "evidenceMessageIds": [],
  "errorCode": null,
  "outcome": "no_action",
  "reminderId": null,
  "question": null
}
```

<!-- openapi: GET /groups/{groupId}/analysis-runs/{runId} 200 -->
```json
{
  "id": "11111111-1111-4111-8111-111111111111",
  "status": "failed",
  "evidenceMessageIds": [],
  "errorCode": "AI_ANALYSIS_FAILED",
  "outcome": null,
  "reminderId": null,
  "question": null
}
```

### Bước 6: Đọc lịch nhắc đã lưu (`GET /api/v1/groups/{groupId}/reminders`) và thử đổi giờ với `If-Match`

Khi `outcome` là `scheduled`, Core đã lưu lịch chung kèm `reminderId`. Đọc danh sách lịch đang hoạt động:

```powershell
$reminders = Invoke-RestMethod -Method Get `
  -Uri "$base/api/v1/groups/$groupId/reminders?status=active&limit=20" `
  -Headers $headers
$reminders | ConvertTo-Json -Depth 5
```

**Response `200 OK` (`ReminderPage`):**

<!-- openapi: GET /groups/{groupId}/reminders 200 -->
```json
{
  "items": [
    {
      "id": "33333333-3333-4333-8333-333333333333",
      "groupId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "title": "Họp nhóm",
      "startsAt": "2026-12-02T03:00:00+00:00",
      "timezone": "Asia/Ho_Chi_Minh",
      "location": null,
      "leadMinutes": 15,
      "status": "active",
      "version": 1
    }
  ],
  "nextCursor": null
}
```

> **Lưu ý múi giờ:** PostgreSQL/Core trả `startsAt` ở UTC (`2026-12-02T03:00:00+00:00`) đi kèm `timezone: "Asia/Ho_Chi_Minh"`, tương đương đúng **10:00 +07:00** ngày `02/12/2026`. Với `leadMinutes: 15`, lượt nhắc gửi vào **09:45 +07:00**.

*(Tùy chọn)* Chủ phòng đổi giờ lịch sang `11:00 +07:00` bằng `If-Match: "v1"` (`version` của lịch):

```powershell
$reminder = $reminders.items[0]
$patchHeaders = @{
  Authorization = $headers.Authorization
  'If-Match'    = "`"v$($reminder.version)`""
}
$patchedResp = Invoke-WebRequest -Method Patch `
  -Uri "$base/api/v1/groups/$groupId/reminders/$($reminder.id)" `
  -Headers $patchHeaders -ContentType 'application/json' `
  -Body (@{ startsAt = '2026-12-02T11:00:00+07:00' } | ConvertTo-Json)
Write-Host "ETag mới: $($patchedResp.Headers['ETag'])"
```

<!-- openapi: PATCH /groups/{groupId}/reminders/{reminderId} request -->
```json
{
  "startsAt": "2026-12-02T11:00:00+07:00"
}
```

<!-- openapi: PATCH /groups/{groupId}/reminders/{reminderId} 200 -->
```json
{
  "id": "33333333-3333-4333-8333-333333333333",
  "groupId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "title": "Họp nhóm",
  "startsAt": "2026-12-02T04:00:00+00:00",
  "timezone": "Asia/Ho_Chi_Minh",
  "location": null,
  "leadMinutes": 15,
  "status": "active",
  "version": 2
}
```

> Bạn cũng có thể đối chiếu lịch vừa tạo trên bảng lịch tổng hợp cá nhân tại `GET /api/v1/me/calendar` hoặc mở giao diện Web tại `http://127.0.0.1:5173/`.

*(Mở rộng trên nhánh `feat/room-member-management`)* Chủ phòng có thể đổi tên phòng (`PATCH /api/v1/groups/{groupId}`) hoặc chuyển quyền chủ phòng (`PATCH /api/v1/groups/{groupId}/owner`) trước khi rời phòng (`DELETE /api/v1/groups/{groupId}/memberships/me`):

<!-- openapi: PATCH /groups/{groupId} request -->
```json
{
  "name": "Nhóm Quickstart (đã đổi tên)"
}
```

<!-- openapi: PATCH /groups/{groupId} 200 -->
```json
{
  "id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "name": "Nhóm Quickstart (đã đổi tên)",
  "myRole": "owner",
  "inviteCode": "demo-invite-code-1234"
}
```

<!-- openapi: PATCH /groups/{groupId}/owner request -->
```json
{
  "userId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
}
```

<!-- openapi: PATCH /groups/{groupId}/owner 200 -->
```json
{
  "id": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  "groupId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "userId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  "role": "owner",
  "joinedAt": "2026-11-25T02:00:00Z"
}
```

### Bước 7: Script chạy trọn luồng & chế độ thử ngoại tuyến với Prism mock

#### Chạy trọn Bước 2–6 bằng một lần dán PowerShell (sau khi xong Bước 1)

```powershell
$base = 'http://127.0.0.1:8080'
$session = Invoke-RestMethod -Method Post -Uri "$base/api/v1/sessions" -ContentType 'application/json' `
  -Body (@{ email = 'owner@smartschedule.example.com'; password = 'SmartSchedule-demo-13' } | ConvertTo-Json)
$headers = @{ Authorization = "Bearer $($session.accessToken)" }
$me = Invoke-RestMethod -Method Get -Uri "$base/api/v1/me" -Headers $headers
$group = Invoke-RestMethod -Method Post -Uri "$base/api/v1/groups" -Headers $headers -ContentType 'application/json' `
  -Body (@{ name = "Quickstart $((Get-Date).ToString('HHmmss'))" } | ConvertTo-Json)
$msgs = @(
  'Họp ngày 02/12/2026 lúc 8h30 nhé?',
  'Chuyển sang 10h được không?',
  'Chốt 10h ngày 02/12, nhắc trước 15 phút.',
  '@AI tạo lịch giúp nhóm.'
) | ForEach-Object {
  Invoke-RestMethod -Method Post -Uri "$base/api/v1/groups/$($group.id)/messages" -Headers $headers -ContentType 'application/json' -Body (@{ text = $_ } | ConvertTo-Json -Compress)
}
$acceptedResp = Invoke-WebRequest -Method Post -Uri "$base/api/v1/groups/$($group.id)/analysis-runs" `
  -Headers (@{ Authorization = $headers.Authorization; 'Idempotency-Key' = [guid]::NewGuid().ToString() }) `
  -ContentType 'application/json' -Body (@{ triggerMessageId = $msgs[-1].id } | ConvertTo-Json)
$location = [string]$acceptedResp.Headers['Location']
$deadline = (Get-Date).AddSeconds(20)
do {
  $pollResp = Invoke-WebRequest -Method Get -Uri "$base$location" -Headers $headers
  $run = $pollResp.Content | ConvertFrom-Json
  if ($run.status -in @('completed', 'failed')) { break }
  Start-Sleep -Milliseconds 250
} while ((Get-Date) -lt $deadline)
if ($run.status -ne 'completed' -or $run.outcome -ne 'scheduled' -or -not $run.reminderId) {
  throw "Không nhận được lịch ở $location ($($run.status), $($run.outcome))."
}

$reminders = Invoke-RestMethod -Method Get -Uri "$base/api/v1/groups/$($group.id)/reminders?status=active&limit=20" -Headers $headers
$reminder = $reminders.items | Where-Object { $_.id -eq $run.reminderId } | Select-Object -First 1
if (-not $reminder -or $reminder.version -ne 1) { throw 'Không tìm thấy lịch vừa tạo ở v1.' }
$patchedResp = Invoke-WebRequest -Method Patch `
  -Uri "$base/api/v1/groups/$($group.id)/reminders/$($reminder.id)" `
  -Headers @{ Authorization = $headers.Authorization; 'If-Match' = '"v1"' } `
  -ContentType 'application/json' -Body (@{ startsAt = '2026-12-02T11:00:00+07:00' } | ConvertTo-Json)
$updated = $patchedResp.Content | ConvertFrom-Json
$etag = [string]$patchedResp.Headers['ETag']
if ($updated.id -ne $run.reminderId -or $updated.version -ne 2 -or $etag -ne '"v2"') {
  throw 'Kết quả đổi giờ không khớp lịch đã tạo hoặc phiên bản v2.'
}

[pscustomobject]@{
  userEmail  = $me.email
  groupId    = $group.id
  location   = $location
  status     = $run.status
  outcome    = $run.outcome
  reminderId = $updated.id
  startsAt   = $updated.startsAt
  version    = $updated.version
  etag       = $etag
} | Format-List
```

#### Chế độ thử ngoại tuyến bằng Prism mock (không cần Docker)

Nếu chỉ muốn xem phản hồi mẫu từ OpenAPI mà không chạy Core/PostgreSQL/AI (lưu ý đây là **mock tĩnh**, không kiểm tra DB hay quyền thực tế), chạy hai lệnh từ `BTL nhom 3` theo [README](../README.md#chạy-mock-và-mở-swagger-ui-trên-windows):

```powershell
# Cửa sổ 1
npx.cmd --yes --package=@stoplight/prism-cli@5.16.0 prism mock -h 127.0.0.1 -p 4010 'docs/api/openapi.yaml'
# Cửa sổ 2
python 'docs/api/serve_demo.py'
```

Sau đó mở `http://127.0.0.1:8012/docs/api/`, chọn **Authorize** với token `demo-owner` và dùng bộ chọn **Kịch bản AI** ở đầu trang. Dừng stack Docker khi xong bằng `docker compose @dc down`.

---

## 3. Xử lý lỗi thường gặp & Checklist bàn giao

### Lỗi khởi động môi trường

| Triệu chứng | Nguyên nhân phổ biến | Cách xử lý |
| --- | --- | --- |
| `docker compose @dc up` báo trùng cổng | Cổng `5173`, `8080`, `8000`, `8001` hoặc `8003` đang bị chiếm bởi stack cũ. | Chạy `docker compose down` ở thư mục cũ hoặc đổi `GATEWAY_PORT`/`WEB_PORT` tạm trong shell. |
| `CORE_JWT_SECRET` hoặc `401 UNAUTHENTICATED` sau khi seed | Chạy lại shell mới không có biến `$env:CORE_JWT_SECRET` hoặc quên chạy `app.seed`. | Giữ nguyên một phiên PowerShell như Bước 1, chạy lại `docker compose @dc exec -T core python -m app.seed`. |
| `failed to connect to the docker API` | Docker Desktop chưa khởi động Linux Engine. | Mở Docker Desktop và chờ trạng thái *Engine running* rồi chạy lại Bước 1. |

### Mã lỗi HTTP từ API

| HTTP | `code` | Khi nào xảy ra & cách xử lý | Ví dụ JSON (`Error`) |
| --- | --- | --- | --- |
| `400` | `INVALID_QUERY` | `limit` ngoài `1..100`, `from >= to` hoặc dùng sai `cursor`/`after`. | Xem [03-api-contract.md](03-api-contract.md#error-response-thống-nhất) |
| `401` | `UNAUTHENTICATED` | Thiếu header `Authorization: Bearer ...` hoặc token hết hạn (> 15 phút). | Đăng nhập lại `POST /sessions` |
| `403` | `FORBIDDEN` | Không phải thành viên phòng, hoặc không phải `owner` khi gọi `PATCH /reminders/{id}` / thêm thành viên. | Dùng đúng tài khoản `owner` |
| `404` | `NOT_FOUND` | Sai `groupId`, `runId`, `reminderId` hoặc `inviteCode`. | Lấy lại ID từ response bước trước |
| `409` | `CONFLICT` | Email đã đăng ký, đã thuộc phòng, hoặc tái sử dụng `Idempotency-Key` với payload khác. | Đổi `Idempotency-Key` mới |
| `412` | `VERSION_MISMATCH` | `If-Match` không khớp `version` hiện tại của lịch. | Đọc lại `GET /reminders` và gửi `"v<version>"` mới |
| `422` | `VALIDATION_ERROR` | Thiếu `Idempotency-Key`, body sai trường/UUID, hoặc `triggerMessageId` không thuộc phòng. | Đối chiếu schema trong OpenAPI |
| `428` | `PRECONDITION_REQUIRED` | Thiếu header `If-Match` khi gọi `PATCH /reminders/{reminderId}`. | Bổ sung `If-Match: "v1"` |

<!-- openapi: POST /groups/{groupId}/analysis-runs 409 -->
```json
{
  "code": "CONFLICT",
  "message": "Cùng Idempotency-Key nhưng payload khác.",
  "requestId": "req-01HZX9"
}
```

### Kiểm chứng tự động & bàn giao `#108` → `#110`

- **Kiểm chứng tài liệu & schema tự động:** chạy `python tests/check_api_docs_examples.py` (từ `BTL nhom 3`) để đối chiếu `openapi.yaml` ↔ `03-api-contract.md` ↔ toàn bộ ví dụ JSON trong tài liệu này ↔ FastAPI `/openapi.json` & `/docs`.
- **Kiểm chứng Gateway thực tế trên bản ứng viên `5c37de3`:** chạy `tests/check_live_contract.py`, `tests/smoke_core.py --include-week14`, `tests/smoke_analysis_outcomes.py`, `tests/smoke_user_calendar.py` theo [13-ban-ung-vien-tuan-15.md](13-ban-ung-vien-tuan-15.md#3-kiểm-tra-qua-gateway).

| Hạng mục bàn giao (#108) | Người thực hiện | Trạng thái / ghi chú kiểm chứng |
| --- | --- | --- |
| Viết quickstart + hoàn thiện `openapi.yaml` + tổng quan API | TV2 (`DungHz`) | Đã hoàn thiện tài liệu, ví dụ OpenAPI và script kiểm chứng `tests/check_api_docs_examples.py`. |
| Review hợp đồng API | TV1 (`Foster57`) | Chờ TV1 rà soát diff trên `docs/api/openapi.yaml`, `docs/03-api-contract.md` và `docs/15-quickstart-api.md`. |
| Thành viên khác chạy thử Quickstart trên `5c37de3` | Thành viên kiểm chứng chéo | Đã kiểm chứng qua Gateway trên `5c37de3` ở chế độ `rule`. `groupId` `4581c668-2279-46af-9ccb-46d87ab33b44`, `Location` `/api/v1/groups/4581c668-2279-46af-9ccb-46d87ab33b44/analysis-runs/3ed07dc0-a5e7-4715-8442-7a501356f0b3`, `reminderId` `bf0477c3-ad0e-44a6-a7a4-78a6cb7545e1`. Kết quả `completed/scheduled`, đổi giờ tới `11:00` và nhận `ETag: "v2"`. |
