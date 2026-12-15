# Test Report tuần 15 · SmartSchedule

- Phạm vi nghiệm thu [#109](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/109) theo mốc đã chốt ở [#103](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/103).
- **SHA ứng viên** `5c37de35ecf84b56dde156d99fdc5b6adf0550fd`. Các lệnh hồi quy bên dưới chạy từ checkout sạch của SHA này. PR đưa tài liệu và bằng chứng lên `main` để nhóm truy cập khi chốt [tag #110](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/110).
- **Cấu hình chính** `AI_ENGINE=rule`, `AI_TIMEOUT_SECONDS=15`, tài khoản seed owner/member/outsider, dữ liệu demo và Compose cô lập `ss109-candidate`. Gateway cục bộ `127.0.0.1:19609`, Swagger `/docs`, Web `127.0.0.1:19612`. [Phiên bản công cụ và tình trạng dịch vụ](assets/kiem-thu-tuan-15/issue-109/environment.txt).

## Kết quả nghiệm thu

| Tầng | Phép kiểm | Đạt | Lỗi | Bỏ qua | Bằng chứng |
| --- | --- | ---: | ---: | ---: | --- |
| Core | Pytest với PostgreSQL thật | 83 | 0 | 0 | [Log Core](assets/kiem-thu-tuan-15/issue-109/core.txt) |
| Web | Vitest với jsdom, mock tùy ca | 71 | 0 | 0 | [Log Web](assets/kiem-thu-tuan-15/issue-109/web.txt) |
| Web | Build Vite và hành trình HTTP qua proxy Web, Gateway, Core, AI, DB | 2 | 0 | 0 | [Log Web](assets/kiem-thu-tuan-15/issue-109/web.txt) |
| AI | Pytest trên cấu hình rule, gồm fixture và các ca mock | 170 | 0 | 3 | [Log AI](assets/kiem-thu-tuan-15/issue-109/ai.txt) |
| Notification | Unittest, PostgreSQL thật và bot/API Telegram mô phỏng theo ca | 34 | 0 | 0 | [Log Notification](assets/kiem-thu-tuan-15/issue-109/notification.txt) |
| Notification | Smoke N06 qua Gateway, Core outbox, Redis và worker dùng bot mô phỏng | 2 | 0 | 0 | [Log N06](assets/kiem-thu-tuan-15/issue-109/notification-live.txt) |
| Gateway | Năm kiểm tra checkpoint #103, gồm Core, lịch cá nhân, ba outcome AI, OpenAPI và Web proxy | 5 | 0 | 0 | [Log checkpoint](assets/ban-ung-vien-tuan-15/ss103-5c37de3.txt) |
| Gateway | Diễn tập Swagger trên API thật, sáu nhóm, 64 request ngoài bước đăng nhập | 6 | 0 | 0 | [Request/response thực tế](assets/kiem-thu-tuan-15/issue-109/swagger-gateway.json) |

Các dòng đếm theo đơn vị của từng phép kiểm, gồm test, lệnh hoặc nhóm ca. Một số luồng được kiểm ở nhiều tầng. Ba test AI yêu cầu Ollama thật được bỏ qua trong lượt cấu hình rule. Các tệp log là trích đoạn kết quả. Coverage dòng/nhánh chưa thu trong các lượt này.

## Swagger 6/6 và trace đã đối chiếu

Swagger live trên ứng viên công bố **23 thao tác**. Sáu nhóm chạy bằng client HTTP tới đúng Gateway của Swagger; tab Swagger được mở để nhóm chạy lại và trình bày. [Bản ghi JSON theo từng request](assets/kiem-thu-tuan-15/issue-109/swagger-gateway.json).

| Ca | Kết quả quan sát |
| --- | --- |
| Chat → `@AI` → lịch | POST trả `202`, GET theo `Location` trả `completed/scheduled`. Lịch đọc lại khớp ID, 10:00 giờ Việt Nam và nhắc trước 15 phút. |
| Hỏi lại và bỏ qua | Hội thoại chưa chốt trả `needs_clarification` và lưu câu hỏi trong phòng. Hội thoại ngoài lề trả `no_action`. Hai phòng đều không có lịch. |
| Idempotency | Cùng khóa và body trả cùng run và `Location`. Dùng lại khóa với body khác trả `409`. Phòng vẫn có một lịch. |
| Phân quyền và validation | Thiếu Bearer nhận `401`, member sửa nhận `403`, giờ thiếu offset nhận `422`. Đọc lại sau từng lỗi thấy lịch giữ nguyên; owner gửi đúng nhận `200` và `ETag: "v2"`. |
| Xung đột phiên bản và hủy | Thiếu `If-Match` nhận `428`. Lượt A lên `v2`, lượt B dùng `v1` nhận `412`. Hủy hợp lệ lên `v3`, đọc lại qua bộ lọc `cancelled`. |
| Lịch cá nhân và múi giờ | Owner tạo/sửa/lọc/xóa lịch riêng. Member đọc được lịch phòng, sửa lịch riêng của owner nhận `404`. Outsider đọc lịch phòng nhận `403`. `09:00+07:00` trùng `02:00 UTC`. |

### Trace từ lượt AI đến lịch đã lưu

1. POST `/api/v1/groups/a394d0ec-1de7-445e-817d-8fb17a6bc792/analysis-runs` → `202`. Run `a1c0e41b-e628-4c2f-acc1-bc971199ffb0`. Header `Location` trỏ đến route đọc run đó.
2. GET theo nguyên `Location` → `200`, `completed/scheduled`, `reminderId: dffe5f04-1e11-4f6d-b75e-0f2f0813b4b5`.
3. GET `/api/v1/groups/a394d0ec-1de7-445e-817d-8fb17a6bc792/reminders?status=active` → `200`, cùng `reminderId`. `startsAt` tương đương `2026-12-02T10:00:00+07:00`, `leadMinutes:15`.

## Hiệu năng, bảo mật và dịch vụ ngoài

- **Tải #104** đo qua Gateway trên chính `5c37de3`. API đọc `GET /api/v1/groups/{groupId}/reminders?status=active&limit=20`, 50 lịch, 5 giây warm-up và 15 giây đo mỗi mức. Tại 1/5/15 client, p50 lần lượt 61,340 / 137,680 / 375,388 ms, p95 136,781 / 227,457 / 676,095 ms, throughput 13,462 / 34,066 / 36,094 req/s, lỗi đều 0%. Throughput tăng ít từ 5 lên 15 client trong khi p95 tăng gần ba lần. Điểm nghẽn chưa được đo riêng. [Workload, JSON, CSV và cách chạy lại](assets/kiem-thu-tuan-15/issue-104/README.md).
- **Độ trễ #105** có 27/27 lượt đúng outcome. SHA trong JSON là `65449f7`; mã runtime Core, Gateway, AI và Compose dùng cho phép đo tương đương `5c37de3` theo đối chiếu ở báo cáo gốc. Nhận `202` khoảng 17–39 ms; tổng trung bình rule 168,69 ms, hybrid warm 1.909,73 ms. Chuỗi bắt đầu cold trung bình 33,29 giây; chỉ lượt đầu xác nhận model chưa nạp và có fallback sau khi chạm timeout. [Báo cáo và dữ liệu #105](13-do-thoi-gian-xu-ly-ai-tuan-15.md).
- **Bảo mật #106** xác nhận qua Gateway trên `5c37de3` rằng `401/403/422` giữ nguyên bản ghi. Ca owner hợp lệ lên `v2`; cả ba `requestId` khớp log Core. Đánh giá rate limiting dựa trên cấu hình. [Báo cáo #106](15-ra-soat-bao-mat-tuan-15.md) · [JSON trước/sau](assets/kiem-thu-tuan-15/issue-106/gateway-permissions.json) · [Log Core](assets/kiem-thu-tuan-15/issue-106/core-denials.txt).
- **Hybrid và fallback #102** có bằng chứng Ollama thật, chạy warm, timeout cold và fallback được lưu từ các lượt tích hợp #97/#118. Kết quả này bổ sung cho phạm vi rule của #109. [Bằng chứng và cấu hình AI](12-kiem-thu-ai-tuan-15.md).
- **Telegram thật #115** chạy trên `5c37de3`. Telegram Bot API chấp nhận lượt của owner demo đã liên kết sau giờ nhắc 1,33 giây, `sent` và một lần gửi. Thành viên chưa liên kết có `skipped/not_linked` và 0 lần gửi. Ảnh phía người nhận còn thiếu. [Bản ghi đã lọc thông tin nhạy cảm](assets/kiem-thu-tuan-15/issue-109/telegram-real.json).

## Chạy lại trên đúng ứng viên

Dùng [hướng dẫn #103](13-ban-ung-vien-tuan-15.md) để checkout và seed. Từ thư mục `BTL nhom 3`, dùng các biến môi trường của hướng dẫn đó, bật rule và để trống token Telegram cho lượt hồi quy. `$dc` trong ví dụ là mảng tham số Docker Compose, chẳng hạn `@('compose','--env-file','.env.example','-p','ss109-candidate')`. Các bản ghi có token hoặc khóa demo phải được lọc trước khi lưu vào repo.

~~~powershell
# Core với database PostgreSQL của Compose cô lập
docker @dc run --rm --no-deps -T -v './tests:/workspace/tests:ro' -v './services/core:/workspace/services/core:ro' -v './services/ai:/workspace/services/ai:ro' -v './docs:/workspace/docs:ro' -e CORE_TEST_DSN='postgresql://smartschedule:core-local@core-db:5432/smartschedule_core' core sh -c 'pip install --disable-pip-version-check -q pytest httpx && python -B -m pytest -p no:cacheprovider -q /workspace/tests'

# Web và hành trình HTTP từ proxy Web
docker @dc exec -T web npm test -- --maxWorkers=2 --testTimeout=60000 --reporter=dot
docker @dc exec -T web npm run build
docker @dc exec -T web npm run test:live:w14

# AI ở chế độ rule
docker @dc run --rm --no-deps -T -v './services/ai:/workspace/ai:ro' -w /workspace/ai ai sh -c 'pip install --disable-pip-version-check -q pytest httpx && python -B -m pytest -p no:cacheprovider -q tests'

# Notification với DB test, bot mô phỏng và API nội bộ
$env:TELEGRAM_BOT_USERNAME = 'SmartScheduleTestBot'
$env:NOTIFICATION_INTERNAL_API_KEY = [guid]::NewGuid().ToString('N')
docker @dc up -d --no-deps --wait notification
docker @dc run --rm --no-deps -T -v './services/notification/tests:/app/tests:ro' -v './services/notification/samples:/app/samples:ro' -e RUN_NOTIFICATION_DB_TESTS=1 notification python -B -m unittest discover -s tests
node tests/smoke_notification_w14.mjs --report "$env:TEMP/ss109-notification-live.json"
~~~

## Bàn giao cho #110

- **SHA runtime được báo cáo** là `5c37de3`. Các tính năng quản lý phòng của #120 và bản sửa múi giờ #128 nằm ở mốc mới hơn. Nếu chọn SHA khác, TV1 cần đối chiếu phạm vi và nghiệm thu trên mốc đó trước khi gắn tag.
- Quickstart đã chạy độc lập trên ứng viên ở [#108](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/108). Khi tạo release, dẫn [Quickstart](15-quickstart-api.md), báo cáo này và thư mục bằng chứng từ trang release. Tag trên SHA ứng viên có thể không chứa các tài liệu được bổ sung sau đó trên `main`.
- Phạm vi ngoài lượt hồi quy gồm UI trình duyệt thật của cả hành trình ba phiên #116, thu coverage và chạy lại mô hình Ollama thật. Kiểm thử Web live ở đây đi qua HTTP proxy. Ảnh Telegram và clip Web là bằng chứng demo bổ sung.
