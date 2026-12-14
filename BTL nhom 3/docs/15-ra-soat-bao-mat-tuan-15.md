# Rà soát bảo mật và demo phân quyền · T15-03

[Issue #106](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/106) rà soát Core và Gateway trên commit ứng viên `5c37de35ecf84b56dde156d99fdc5b6adf0550fd`. Stack demo dùng Nginx Gateway, Core, PostgreSQL và tài khoản seed. [Mốc đã chốt ở #103](13-ban-ung-vien-tuan-15.md).

## 1. Kịch bản demo qua Gateway

Chủ phòng (`owner`) tạo một phòng thử và một lịch hoạt động tại `09:00 UTC`, phiên bản `1`. Thành viên (`member`) tham gia phòng và đọc được lịch với `200`. Mọi ca ghi dùng cùng endpoint `PATCH /api/v1/groups/{groupId}/reminders/{reminderId}` và `If-Match: "v1"`.

| Ca kiểm tra | Yêu cầu | HTTP và mã lỗi mong đợi | Bản ghi sau yêu cầu |
| --- | --- | --- | --- |
| Thiếu xác thực | Phiên vắng mặt, giờ mới hợp lệ `10:00 UTC` | `401 UNAUTHENTICATED` | `09:00 UTC`, `active`, phiên bản `1` |
| Thành viên đổi giờ | Phiên `member`, cùng giờ mới hợp lệ | `403 FORBIDDEN` | `09:00 UTC`, `active`, phiên bản `1` |
| Dữ liệu đầu vào sai | Phiên `owner`, `startsAt: 2030-01-02T10:00:00` thiếu múi giờ | `422 VALIDATION_ERROR` | `09:00 UTC`, `active`, phiên bản `1` |
| Đối chứng | Phiên `owner`, cùng yêu cầu hợp lệ của thành viên | `200`, `ETag: "v2"` | `10:00 UTC`, `active`, phiên bản `2` |

Trước khi gửi PATCH và sau từng ca bị từ chối, chủ phòng đọc lại lịch bằng `GET /api/v1/groups/{groupId}/reminders`. Script so sánh toàn bộ bản ghi API đọc từ PostgreSQL, gồm ID phòng, ID lịch, ngày giờ, múi giờ, tiêu đề, địa điểm, thời gian nhắc trước, trạng thái và phiên bản. Lỗi trả `requestId` để đối chiếu với log Core. [Hợp đồng API](03-api-contract.md#lịch-nhắc).

### Kết quả ngày 14/12/2026

Chạy trên Windows qua Docker Engine 29.6.1, Compose v5.3.0, Nginx 1.31.10, Core Python 3.12.16 và PostgreSQL 17.12. Ba ca bị từ chối và một ca đối chứng đều đạt. Thành viên đọc được lịch với `200`. Cả ba `requestId` từ Gateway khớp log Core. Kiểm thử hồi quy `python -B tests/smoke_core.py --base-url http://127.0.0.1:19106 --include-week14` cũng đạt. [Phản hồi Gateway và bản ghi trước/sau](assets/kiem-thu-tuan-15/issue-106/gateway-permissions.json) · [Trích log Core theo requestId](assets/kiem-thu-tuan-15/issue-106/core-denials.txt).

Riêng ca thành viên `c3d3772f-fa24-4c7a-bed0-0f06e507f38e`, lịch `a7c57b03-e2fd-4912-b9b3-6149be454e99` giữ `2030-01-02T09:00:00+00:00`, `active`, phiên bản `1` ở cả hai lượt đọc. Chủ phòng gửi cùng giờ mới và nhận `200`, sau đó đọc lại `2030-01-02T10:00:00+00:00`, phiên bản `2`.

## 2. Cơ chế bảo vệ và rủi ro

| Hạng mục | Cơ chế hiện có | Rủi ro và khuyến nghị |
| --- | --- | --- |
| Xác thực và phiên | Core băm mật khẩu bằng Argon2. JWT ký HS256 hết hạn sau 15 phút và mỗi yêu cầu kiểm tra phiên cùng trạng thái tài khoản trong DB. Refresh token được băm trong DB, xoay vòng khi làm mới và gửi qua cookie `HttpOnly`, `SameSite=Lax`. | Gateway demo dùng HTTP loopback. Trước khi triển khai ra ngoài máy, bật HTTPS, truyền `COOKIE_SECURE=true` vào môi trường Core và kiểm tra cờ cookie sau triển khai. [Core auth](../services/core/app/auth.py) · [Compose](../compose.yaml) |
| Phân quyền và dữ liệu đầu vào | API lịch phòng kiểm tra tư cách thành viên khi đọc và yêu cầu chủ phòng khi đổi giờ hoặc hủy. Core kiểm tra `startsAt` theo RFC 3339 có múi giờ, dùng truy vấn tham số hóa, khóa hàng khi cập nhật và kiểm tra phiên bản bằng `If-Match`. | Thay đổi quyền hoặc schema có thể khiến Web và Core xử lý khác nhau. Giữ ca Gateway này trong hồi quy và đối chiếu hợp đồng khi quy tắc quyền thay đổi. [Core reminders](../services/core/app/reminders.py) · [Quyền thành viên](../services/core/app/rooms.py) |
| Dữ liệu nhạy cảm | Email, hội thoại, lịch, địa điểm và liên kết Telegram cần được bảo vệ. Core dựa vào phiên và quyền dữ liệu. Web giữ access token trong `sessionStorage`. Bí mật JWT, AI và Telegram lấy từ môi trường. | JavaScript cùng origin có thể đọc access token. Đặt CSP, rà soát phụ thuộc Web, hạn chế dữ liệu cá nhân đưa vào demo và luồng AI, giới hạn quyền đọc DB và bản sao lưu. Giữ bí mật thật ngoài Git và phân quyền theo môi trường. [Web API client](../web/src/api/client.js) · [Lịch cá nhân](../services/core/app/calendar.py) · [Cấu hình mẫu](../.env.example) |
| Logging | Lỗi Core ghi `requestId`, phương thức, đường dẫn, trạng thái và mã lỗi. Handler dùng thông báo cố định cho lỗi validation, không ghi body, cookie hoặc Authorization vào log lỗi. Gateway dùng access log của Nginx và chưa có định dạng đồng nhất với `requestId` của Core. | Đường dẫn và query string từ access log có thể chứa định danh hoặc dữ liệu nhạy cảm. Dùng log có cấu trúc với danh sách trường cho phép, lọc query và header nhạy cảm, truyền ID tương quan giữa Gateway và Core, giới hạn người đọc và thời gian lưu. [Core error handlers](../services/core/app/errors.py) · [Gateway](../gateway/default.conf) |
| Rate limiting | Cấu hình Gateway của bản ứng viên chưa đặt giới hạn tần suất cho API. Danh sách lịch giới hạn tối đa 100 bản ghi mỗi trang. | Đăng nhập và phân tích AI có thể tiêu tốn CPU hoặc hàng đợi khi lưu lượng tăng. Ưu tiên giới hạn tần suất cho đăng nhập và phân tích, trả `429`, giám sát độ trễ và tỷ lệ lỗi rồi chọn ngưỡng dựa trên tải thực tế. [Gateway](../gateway/default.conf) · [Đo tải #104](assets/kiem-thu-tuan-15/issue-104/README.md) |

Lượt chạy này kiểm tra phân quyền và validation bằng dữ liệu mẫu. Đánh giá rate limiting dựa trên cấu hình ứng viên và số đo danh sách lịch trong #104.

## 3. Chạy lại và bàn giao cho TV4

Chạy từ gốc của checkout chứa báo cáo. Cần PowerShell, Docker Desktop chạy Linux containers, Compose có `--wait` và Python trên máy. Hai cổng loopback 19106 và 19107 phải còn trống. Script chạy bên ngoài checkout ứng viên, với thư mục làm việc là checkout ứng viên để đọc đúng SHA.

```powershell
$runner = (Resolve-Path 'BTL nhom 3/tests/smoke_gateway_permissions.py').Path
$candidateSha = '5c37de35ecf84b56dde156d99fdc5b6adf0550fd'
$runDir = Join-Path (Join-Path $env:LOCALAPPDATA 'Temp') ('ss106-' + [guid]::NewGuid().ToString('N'))
$candidate = Join-Path $runDir 'candidate'
New-Item -ItemType Directory -Path $runDir | Out-Null
git clone --local --no-hardlinks --no-checkout (git rev-parse --show-toplevel) $candidate
if ($LASTEXITCODE) { throw 'Không clone được repo ứng viên' }
git -C $candidate switch --detach $candidateSha
if ($LASTEXITCODE) { throw 'Không checkout được bản ứng viên' }
Set-Location (Join-Path $candidate 'BTL nhom 3')

$env:CORE_JWT_SECRET = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$env:DEMO_PASSWORD = [guid]::NewGuid().ToString('N')
$env:GATEWAY_PORT = '19106'
$env:CORE_PORT = '19107'
$dc = @('--env-file', '.env.example', '-p', (Split-Path -Leaf $runDir))
docker compose @dc up -d --build --wait --wait-timeout 180 gateway
if ($LASTEXITCODE) { throw 'Gateway, Core hoặc PostgreSQL chưa sẵn sàng' }
docker compose @dc exec -T core python -m app.seed
if ($LASTEXITCODE) { throw 'Không tạo được tài khoản demo' }
$evidence = Join-Path $runDir 'gateway-permissions.json'
python -B $runner --port 19106 --output $evidence
if ($LASTEXITCODE) { throw 'Ca kiểm tra phân quyền thất bại' }
```

TV4 lấy `before.reminder` và `denials` trong JSON để đối chiếu với [#109](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/109). Dùng `requestId` của ca `member_edit` để tìm đúng dòng trong `docker compose @dc logs --no-color core` trước khi dừng stack bằng `docker compose @dc down`. JSON chỉ ghi mã kết quả, ID và dữ liệu lịch tổng hợp từ phòng demo. Giữ mật khẩu demo, token, cookie và mã mời riêng trong lúc chạy.
