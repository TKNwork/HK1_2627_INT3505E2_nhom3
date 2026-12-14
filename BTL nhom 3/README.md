# SmartSchedule

SmartSchedule được thiết kế để chuyển cuộc trao đổi trong phòng chat thành lịch nhắc chung. Khi thành viên gọi `@AI`, hệ thống phân tích các đề xuất, thay đổi và lời chốt. Core tạo lịch nhắc khi đủ thông tin hoặc trả về câu hỏi làm rõ. Theo thiết kế, Notification Service gửi thông báo qua Telegram cho các thành viên đã liên kết bot.

## Bản bảo vệ tuần 15

[Hướng dẫn cho cả nhóm (#103)](docs/13-ban-ung-vien-tuan-15.md) ghim commit `5c37de3`, cách tạo dữ liệu mẫu và chạy kiểm thử qua Gateway bằng Docker Compose. Dùng mốc này khi đối chiếu kết quả giữa các thành viên. Người mới bắt đầu dùng API xem [Quickstart và tổng quan API (#108)](docs/15-quickstart-api.md).

## Chạy nền tảng tuần 13

Cần Docker Desktop với Docker Compose v2 trở lên và Python 3.12 để chạy bộ kiểm tra từ máy host. Từ bản clone mới, chạy trong PowerShell:

```powershell
Set-Location 'BTL nhom 3'
Copy-Item .env.example .env
$secret = python -c "import secrets; print(secrets.token_hex(32))"
(Get-Content -Raw .env).Replace('CORE_JWT_SECRET=', "CORE_JWT_SECRET=$secret") | Set-Content -Encoding ascii .env
docker compose config --quiet
docker compose up -d --build --wait
docker compose exec -T core python -m app.seed
python tests/smoke_core.py
```

Chỉ sao chép `.env.example` khi thiết lập lần đầu. Khoá JWT nên giữ ổn định giữa các lần chạy để phiên hiện tại còn hiệu lực. Compose tự chạy [migration Core](services/core/migrations/) trước khi mở API. Để chạy lại migration, dùng `docker compose exec -T core python -m app.migrate`. Seed có thể chạy nhiều lần và in ID để dùng trong API thêm thành viên. Ba email mẫu là `owner@smartschedule.example.com`, `member@smartschedule.example.com` và `outsider@smartschedule.example.com`. Mật khẩu demo mặc định là `SmartSchedule-demo-13`. Khi đổi mật khẩu trong `.env` trước lần seed đầu, đặt cùng giá trị vào `$env:DEMO_PASSWORD` để bộ test sử dụng. Seed giữ nguyên tài khoản đã có.

| Thành phần | Địa chỉ từ máy host | Địa chỉ nội bộ |
|---|---|---|
| Web React | [127.0.0.1:5173](http://127.0.0.1:5173/) | `web:5173` |
| API Gateway | [Swagger backend thật](http://127.0.0.1:8080/docs) | `gateway:8080` |
| Core | [Core health](http://127.0.0.1:8000/health) | `core:8000` |
| AI | [AI health](http://127.0.0.1:8001/health) | `ai:8001` |
| Notification | [Notification health](http://127.0.0.1:8003/health) | `notification:8003` |
| PostgreSQL Core và Notification | Qua `docker compose exec` | `core-db:5432`, `notification-db:5432` |
| Redis | Qua `docker compose exec` | `redis:6379` |

Swagger qua Gateway hiển thị các thao tác Core đã triển khai. Đăng nhập bằng tài khoản demo và nhập access token vào **Authorize** để chạy thao tác phòng. [Bộ kiểm tra Core](tests/smoke_core.py) tự lấy ID từ phản hồi và tạo dữ liệu thử cho mỗi lần chạy. Có thể truyền `--base-url http://127.0.0.1:<GATEWAY_PORT>` nếu đổi cổng. Xem [kết quả và lệnh chạy trên database riêng](docs/06-kiem-thu-core-tuan-13.md).

Để kiểm tra phụ thuộc của Notification riêng, dùng `docker compose exec -T notification python -m worker`. Các dịch vụ nền tảng khởi động khi chưa có khóa AI hoặc token Telegram. Dừng môi trường bằng `docker compose down`. Dữ liệu PostgreSQL và Redis nằm trong volume Compose.

Để kiểm thử với Telegram, xem [liên kết hai tài khoản cho issue #29](docs/05-trien-khai-song-song.md#liên-kết-tài-khoản-với-telegram-w13-16) và [gửi tin thử cho issue #30](docs/05-trien-khai-song-song.md#gửi-tin-thử-telegram-w13-17).

Các thành viên xem [điểm bắt đầu, phụ thuộc và tiêu chí nghiệm thu](docs/05-trien-khai-song-song.md) trước khi mở nhánh riêng.

## Skill Codex dùng chung

Mở repo hoặc thư mục `BTL nhom 3` trong Codex. Với issue đã chốt, dùng `Dùng $smartschedule-dev để thực hiện issue #23.` Khi cần rà soát, dùng `Dùng $smartschedule-dev để review diff theo checklist của issue #23.` Thay số issue theo phần việc được giao. [Skill SmartSchedule](../.agents/skills/smartschedule-dev/SKILL.md)

## Tài liệu dự án

- [Quickstart và tổng quan API (#108)](docs/15-quickstart-api.md) hướng dẫn người mới khởi động bản ứng viên `5c37de3`, xác thực, gọi `@AI`, theo `Location` và đọc lịch; kèm đối tượng sử dụng, use case, giá trị, KPI và lộ trình phát triển.
- [Rà soát bảo mật và demo phân quyền tuần 15](docs/15-ra-soat-bao-mat-tuan-15.md) ghi ca 401, 403, 422 qua Gateway và cách đối chiếu lịch trước và sau khi bị từ chối.
- [Chuyển API danh sách lịch từ v1 sang v2](docs/14-chuyen-doi-api-v1-v2.md) minh họa tác động lên Web khi đổi `startsAt` thành `startTime`. Chạy `node tests/check_api_versioning.mjs` từ `BTL nhom 3` để xem sáu ca tương thích ngoại tuyến.
- [Project brief](docs/01-project-brief.md) mô tả bài toán, người dùng, bên sử dụng API, các use case và phạm vi MVP.
- [Resource model và kiến trúc](docs/02-thiet-ke.md) mô tả tài nguyên API, kiến trúc hệ thống và công nghệ. Tài liệu có sơ đồ kiến trúc, sơ đồ tài nguyên, ERD của Core DB và Notification DB, cùng lược đồ bảng của hai cơ sở dữ liệu.
- [Hợp đồng API](docs/03-api-contract.md) mô tả các endpoint của Core Service, quyền truy cập, cấu trúc phản hồi, mã lỗi và quy ước phân trang.
- [Lưu trữ Core tuần 14 · issue #46](docs/07-luu-tru-core-tuan-14.md) ghi schema lần phân tích/lịch nhắc, ranh giới giao dịch và bằng chứng kiểm thử PostgreSQL trước/sau nâng cấp.
- [Tiếp nhận phân tích Core tuần 14 · issue #47](docs/08-tiep-nhan-phan-tich-core-tuan-14.md) ghi thiết kế chống trùng 3 lớp, hàng đợi PostgreSQL `SKIP LOCKED` có lease/fencing và bằng chứng kiểm thử đồng thời qua Gateway.
- [Kế hoạch triển khai tuần 13–15](docs/04.ke-hoach.md.md) trình bày phân công, các mốc triển khai và kiểm thử, cùng phương án xử lý rủi ro.
- [Backlog](docs/backlog.csv) liệt kê các đầu việc, tuần dự kiến, người phụ trách đề xuất, phụ thuộc và tiêu chí nghiệm thu.

## Tài liệu demo API

Thư mục `docs/api/` chứa đặc tả OpenAPI 3.1.1 và bản Swagger UI dùng cho cả backend thật tại `http://127.0.0.1:8080/docs` (27 thao tác live trên nhánh hiện tại; 23 thao tác live trên mốc ứng viên `5c37de3`) lẫn chế độ mock ngoại tuyến với Prism tại `http://127.0.0.1:8012/docs/api/`.

- [docs/api/index.html](docs/api/index.html) là trang Swagger UI cho chế độ mock Prism (có bộ chọn **Kịch bản AI**). Xem cách mở ở phần bên dưới.
- [docs/api/openapi.yaml](docs/api/openapi.yaml) là đặc tả OpenAPI của Core Service được cả Core (`/openapi.json`, `/docs`) và Swagger UI demo nạp để trình bày các endpoint và ví dụ.

## Chạy mock và mở Swagger UI trên Windows

Từ thư mục gốc của repo, mở hai cửa sổ PowerShell. Cần Node.js/npm và Python 3.9 trở lên.

Chạy Prism trong cửa sổ thứ nhất. Lần đầu, npm cần tải Prism.

```powershell
npx.cmd --yes --package=@stoplight/prism-cli@5.16.0 prism mock -h 127.0.0.1 -p 4010 'BTL nhom 3/docs/api/openapi.yaml'
```

Chạy Swagger UI trong cửa sổ thứ hai.

```powershell
python 'BTL nhom 3/docs/api/serve_demo.py'
```

Có thể dùng `py` thay cho `python`. Mở [Swagger UI](http://127.0.0.1:8012/docs/api/), chọn **Authorize** và nhập `demo-owner`. Swagger tự thêm tiền tố `Bearer`. Trang và các request `/api/v1` dùng cùng địa chỉ, sau đó máy chủ demo chuyển request API đến Prism.

## Luồng demo tuần 12

Dùng `groupId` là `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa` cho tất cả các bước. Mở từng endpoint và bấm **Try it out → Execute** sau khi nhập dữ liệu.

1. **Gửi tin.** Gọi `POST /groups/{groupId}/messages` với `{"text":"@AI nhắc cả nhóm họp lúc 10h, trước 15 phút."}`. Phản hồi `201` trả `id` của tin nhắn.
2. **Gọi AI.** Gọi `POST /groups/{groupId}/analysis-runs` với header `Idempotency-Key: demo-review-12` và body có `triggerMessageId` bằng `id` ở bước 1. Phản hồi `202` trả `id` của lần phân tích và header `Location`.
3. **Xem hai kết quả.** Gọi `GET /groups/{groupId}/analysis-runs/{runId}` với `runId` bằng `id` ở bước 2. Chọn **Đã chốt giờ** trong bộ chọn **Kịch bản AI** ở đầu trang rồi bấm **Execute** để nhận `200` với `outcome: scheduled`. Chuyển sang **Cần làm rõ** và bấm **Execute** lần nữa để nhận `200` với `outcome: needs_clarification`.
4. **Chủ phòng thêm thành viên.** Gọi `POST /groups/{groupId}/memberships` với `{"userId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}`. Phản hồi `201` trả `Membership` với `role: member`.

Prism trả phản hồi mô phỏng theo OpenAPI với ID cố định. Token minh họa cách truyền Bearer. Demo chạy độc lập với backend, cơ sở dữ liệu, AI và Telegram. Các quy tắc nghiệp vụ như quyền chủ phòng và xử lý thêm trùng cần được kiểm thử trên backend thật.
