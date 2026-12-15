# SmartSchedule

SmartSchedule biến hội thoại nhóm thành lịch nhắc. Khi thành viên gọi `@AI`, Core trả `202 Accepted` và header `Location`. Khi đọc kết quả, người dùng thấy lịch đã tạo, câu hỏi làm rõ hoặc kết quả bỏ qua. Hệ thống kết hợp Web React, Nginx Gateway, Core, AI, PostgreSQL, Redis và Notification.

## Chạy bản bảo vệ tuần 15

Dùng commit **`5c37de35ecf84b56dde156d99fdc5b6adf0550fd`** theo [mốc nhóm đã chốt ở #103](docs/13-ban-ung-vien-tuan-15.md). Cần Git, PowerShell và Docker Desktop đang chạy Linux containers. Mở PowerShell ở thư mục chưa có `smartschedule-defense`, rồi chạy:

~~~powershell
$sha = '5c37de35ecf84b56dde156d99fdc5b6adf0550fd'
git clone --no-checkout https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3.git smartschedule-defense
if ($LASTEXITCODE) { throw 'Không tạo được checkout demo' }
Set-Location smartschedule-defense
git switch --detach $sha
if ($LASTEXITCODE -ne 0 -or (git rev-parse HEAD) -ne $sha) { throw 'Sai commit demo' }
Set-Location 'BTL nhom 3'

$env:CORE_JWT_SECRET = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$env:DEMO_PASSWORD = 'SmartSchedule-demo-13'
$env:AI_ENGINE = 'rule'
$env:AI_TIMEOUT_SECONDS = '15'
$env:GATEWAY_PORT = '19480'
$env:CORE_PORT = '19481'
$env:AI_PORT = '19482'
$env:WEB_PORT = '19488'
$dc = @('compose', '--env-file', '.env.example', '-p', 'ss-defense-swagger')
docker @dc up -d --build --wait gateway ai
if ($LASTEXITCODE) { throw 'Kiểm tra docker @dc ps và logs' }
docker @dc exec -T core python -m app.seed
if ($LASTEXITCODE) { throw 'Không tạo được tài khoản demo' }
Invoke-RestMethod http://127.0.0.1:19480/health
~~~

Mở **[Swagger thật qua Gateway](http://127.0.0.1:19480/docs)** hoặc [OpenAPI live](http://127.0.0.1:19480/openapi.json). Bản ứng viên có 23 thao tác live. Nếu cần mở giao diện để đối chiếu với Swagger, chạy `docker @dc up -d --build --wait web` rồi vào [Web demo](http://127.0.0.1:19488/).

Ba tài khoản seed là `owner@smartschedule.example.com`, `member@smartschedule.example.com` và `outsider@smartschedule.example.com`, cùng dùng mật khẩu demo trong lệnh trên. Lệnh seed giữ nguyên tài khoản đã tồn tại. Project Compose riêng giữ dữ liệu PostgreSQL trong volume khi dừng bằng `docker @dc down`.

## Demo Swagger thật · Chat → @AI → lịch

Trong Swagger, chọn server `/api/v1`. Mở từng thao tác và bấm **Try it out → Execute**. Dùng các ID trả về trong lần chạy hiện tại.

1. **Đăng nhập.** Gọi `POST /sessions` với `{"email":"owner@smartschedule.example.com","password":"SmartSchedule-demo-13"}`. Nhận `201`, sao chép `accessToken` vào **Authorize**. Swagger tự thêm tiền tố `Bearer`. Gọi `GET /me` để xác nhận đang dùng đúng tài khoản.
2. **Tạo phòng.** Gọi `POST /groups` với `{"name":"Demo bảo vệ SOA"}`. Nhận `201` và lưu `id` làm `groupId`.
3. **Gửi hội thoại.** Gọi `POST /groups/{groupId}/messages` bốn lần với body `{"text":"…"}`, mỗi lần một dòng dưới đây. Giữ `id` của tin cuối làm `triggerMessageId`. Đây là hội thoại cố định để tái lập.

   ~~~text
   Họp ngày 02/12/2026 lúc 8h30 nhé?
   Chuyển sang 10h được không?
   Chốt 10h ngày 02/12, nhắc trước 15 phút.
   @AI tạo lịch giúp nhóm.
   ~~~

4. **Gọi AI.** Gửi `POST /groups/{groupId}/analysis-runs` với `{"triggerMessageId":"ID_TIN_CUOI"}`. Điền `Idempotency-Key` chưa dùng, ví dụ `defense-ai-luot-01` cho lần chạy đầu trong phòng. Nhận `202`, lưu `id` của lượt và header `Location`.
5. **Đối chiếu lịch.** Dùng `GET /groups/{groupId}/analysis-runs/{runId}` theo `Location` đến khi thấy `completed/scheduled`. Gọi `GET /groups/{groupId}/reminders?status=active`, kiểm tra `reminderId` trùng với lịch đã lưu, giờ họp **10:00 Việt Nam** và `leadMinutes: 15`. API có thể trả `03:00 UTC` cho cùng thời điểm.

Xem [Quickstart và tổng quan API](docs/15-quickstart-api.md) để có lệnh PowerShell chạy trọn luồng, ví dụ đổi giờ với `If-Match` và bảng mã lỗi. Xem [hướng dẫn bản ứng viên](docs/13-ban-ung-vien-tuan-15.md) để chạy smoke test qua Gateway. Khi thử refresh hoặc logout với nhiều vai trò, dùng các phiên trình duyệt độc lập.

## Tài liệu và bằng chứng

| Nội dung | Tài liệu |
| --- | --- |
| Phạm vi, thiết kế và hợp đồng | [Project brief](docs/01-project-brief.md) · [Kiến trúc và mô hình dữ liệu](docs/02-thiet-ke.md) · [Hợp đồng API](docs/03-api-contract.md) · [OpenAPI](docs/api/openapi.yaml) |
| Kiểm thử, hiệu năng và bảo mật | [Báo cáo tuần 14](docs/11-bao-cao-kiem-thu-tuan-14.md) · [Đo tải Gateway](docs/assets/kiem-thu-tuan-15/issue-104/README.md) · [Rà soát bảo mật và demo phân quyền](docs/15-ra-soat-bao-mat-tuan-15.md) |
| AI và tích hợp | [Bàn giao Hybrid Qwen và fallback](docs/12-kiem-thu-ai-tuan-15.md) · [Độ trễ bất đồng bộ](docs/13-do-thoi-gian-xu-ly-ai-tuan-15.md) · [Liên kết và gửi thử Telegram](docs/05-trien-khai-song-song.md#liên-kết-tài-khoản-với-telegram-w13-16) |
| Vòng đời và phát triển | [Minh họa chuyển API v1 → v2](docs/14-chuyen-doi-api-v1-v2.md) · [Kế hoạch triển khai](docs/04.ke-hoach.md.md) · [Backlog](docs/backlog.csv) · [Skill SmartSchedule](../.agents/skills/smartschedule-dev/SKILL.md) |

Để chạy toàn bộ dịch vụ khi phát triển, xem [hướng dẫn thiết lập stack](docs/13-ban-ung-vien-tuan-15.md#2-khởi-động-và-tạo-dữ-liệu-mẫu). Kiểm tra và tạo fixture trên stack demo riêng trước khi dùng token Telegram.

## Swagger mock ngoại tuyến với Prism

Dùng phần này để xem ví dụ từ OpenAPI khi không chạy Docker. Prism trả dữ liệu mẫu với ID cố định. Để xác minh quyền, dữ liệu đã lưu và kết quả AI, dùng Swagger qua Gateway ở trên.

Từ thư mục `BTL nhom 3` trên `main`, mở hai cửa sổ PowerShell:

~~~powershell
# Cửa sổ 1
npx.cmd --yes --package=@stoplight/prism-cli@5.16.0 prism mock -h 127.0.0.1 -p 4010 'docs/api/openapi.yaml'

# Cửa sổ 2
python docs/api/serve_demo.py
~~~

Mở [Swagger mock](http://127.0.0.1:8012/docs/api/), chọn **Authorize** và nhập `demo-owner`. Có thể đổi kết quả mẫu bằng bộ chọn **Kịch bản AI**.
