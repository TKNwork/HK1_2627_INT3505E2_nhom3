# Kiểm thử Core tuần 13

Issue #32 bao phủ các API từ #14 đến #21 và giữ các ca hồi quy của luồng phòng chat. Ma trận dưới đây dùng đường dẫn tương đối với `/api/v1` trên Gateway. Swagger được kiểm tra tại `/docs` và `/openapi.json`.

| Issue | API | Ca thành công và ca lỗi |
| --- | --- | --- |
| #14 | `POST /users` | Tạo tài khoản `201`, email trùng `409`, body sai `422`. |
| #15 | `GET /me` | Đúng tài khoản trong phiên `200`, thiếu token hoặc token sai `401`. |
| #16 | `POST /sessions/refresh` | Hai yêu cầu đồng thời dùng cùng cookie trả một `200` và một `401`. Cookie và access token đổi sau mỗi lần refresh thành công. Cookie cũ hoặc thiếu cookie trả `401`. |
| #17 | `DELETE /sessions/current` | Thu hồi phiên và xóa cookie `204`. Gọi lại với cookie cũ hoặc đọc `/me` bằng access token vừa bị thu hồi trả `401`. |
| #18 | `POST /memberships` | Gia nhập đúng phòng `201`, thiếu xác thực `401`, mã không tìm thấy `404`, đã là thành viên `409`. |
| #19 | `GET /me/groups` | Hai trang đúng thứ tự và vai trò `200`. Tài khoản mới thấy danh sách rỗng, rồi chỉ thấy phòng vừa gia nhập. Cursor hoặc giới hạn sai trả `400`. |
| #20 | `GET /groups/{groupId}` | Chủ phòng và thành viên nhận `200`. Mã mời chỉ hiện cho chủ phòng. Người ngoài nhận `403`, phòng không tồn tại trả `404`. |
| #21 | `GET /groups/{groupId}/memberships` | Phân trang và có tên hiển thị `200`. Người ngoài nhận `403`, phòng không tồn tại trả `404`, tham số sai trả `400`. |
| Hồi quy chat | Phiên, phòng, thành viên và tin nhắn | Đăng nhập, tạo phòng, thêm thành viên đồng thời trả `201` và `409`, gửi, trả lời và đọc lại theo trang. Giữ các ca lỗi xác thực, quyền, ID và dữ liệu sai. |

## Chạy với PostgreSQL thật

Từ thư mục dự án, chạy PowerShell với Docker Desktop đã khởi động. Dự án Compose riêng tạo một database trống. Core tự chạy migration khi khởi động và lệnh seed tạo các tài khoản demo. Bộ smoke dùng Gateway và tạo tài khoản, phòng mới mỗi lượt.

```powershell
$env:CORE_JWT_SECRET = [guid]::NewGuid().ToString('N')
$env:CORE_PORT = '19300'
$env:GATEWAY_PORT = '19380'
$env:DEMO_PASSWORD = 'SmartSchedule-demo-13'
$composeOptions = @('--env-file', '.env.example', '-p', 'smartschedule-w1319-check')
docker compose @composeOptions config --quiet
docker compose @composeOptions up -d --build --wait gateway
docker compose @composeOptions exec -T core-db pg_isready -U smartschedule -d smartschedule_core
docker compose @composeOptions exec -T core python -m app.seed
python -B tests/smoke_core.py --base-url http://127.0.0.1:19380
python -B tests/smoke_core.py --base-url http://127.0.0.1:19380
```

Chạy thêm bộ pytest với database giả lập để kiểm tra các nhánh xử lý của Core:

```powershell
$tests = (Resolve-Path -LiteralPath './tests').Path
docker compose @composeOptions run --rm --no-deps -T -v "${tests}:/app/tests:ro" core sh -c 'pip install --disable-pip-version-check --quiet pytest httpx && python -m pytest -p no:cacheprovider -q /app/tests/test_core_api.py'
```

Sau khi chạy xong, `docker compose @composeOptions down --volumes` dọn stack và database thử của dự án Compose này.

## Kết quả ngày 2026-12-01 (UTC)

Baseline `origin/main` tại `df45bff`, cùng phần mở rộng smoke của issue #32. Cấu hình Compose hợp lệ, Gateway và Core báo healthy, PostgreSQL báo `accepting connections` và lệnh seed thoát thành công. Hai lượt smoke liên tiếp trên cùng database đều trả exit code `0` với các dòng sau:

```text
PASS #14, #16, #17: registration, concurrent refresh 200/401, rotation and logout
PASS #15: current account 200 and missing or invalid token 401
PASS #18, #19, #20: invite join, group pagination and isolation, owner-only invite code
PASS #21: membership pagination, display names, access control and invalid query
PASS chat regression: add-member contention, send, reply, history pagination and outsider 403
Core E2E passed: login, persistence, concurrent membership, errors, pagination and live Swagger.
```

Pytest Core với database giả lập trả `12 passed, 1 warning in 9.55s`. Cảnh báo đến từ alias `anyio.abc.BlockingPortal` đã lỗi thời trong Starlette TestClient.
