# Đối chiếu API qua Gateway · T14-C07

Ngày 08/12/2026. Môi trường Docker riêng chạy Nginx, Core, PostgreSQL 17 và AI Service của repo. Tài khoản thử lấy từ `app.seed`. Swagger tại `http://127.0.0.1:8080/docs` với Compose mặc định. Lần nghiệm thu dùng cổng host 58473.

[Bảng hợp đồng](03-api-contract.md) · [OpenAPI nguồn](api/openapi.yaml) · [Script đối chiếu với /openapi.json](../tests/check_live_contract.py). Script kiểm tra method, path và tập status trong 21 hàng Markdown, toàn bộ operation và schema của 17 thao tác live, kể cả tham số, cookie, header, body và ví dụ. Bảng dưới ghi các ca đã chạy. Tiền tố chung là `/api/v1`.

| Method và path | Kết quả thực tế | Bằng chứng |
|---|---|---|
| POST /users | 201 User, trùng email 409, sai body 422 | [Smoke tài khoản](../tests/smoke_core.py) |
| POST /sessions | 201 Session, Bearer và cookie HttpOnly | [Swagger Execute](../tests/smoke_swagger_ui.py) |
| POST /sessions/refresh | Hai request cùng cookie trả 200 và 401, cookie cũ mất hiệu lực | [Smoke phiên](../tests/smoke_core.py) |
| GET /me | Token seed trả 200, thiếu token trả 401 với requestId tra được | [Swagger Execute](../tests/smoke_swagger_ui.py) |
| DELETE /sessions/current | 204, xóa cookie và thu hồi phiên | [Smoke phiên](../tests/smoke_core.py) |
| POST /groups | 201, chủ phòng nhận inviteCode | [Smoke phòng](../tests/smoke_core.py) |
| POST /memberships | Mã mời đúng trả 201, trùng 409, mã sai 404 | [Smoke tham gia](../tests/smoke_core.py) |
| GET /me/groups | 200, hai trang limit=1 đúng thứ tự, cursor lỗi 400 | [Smoke phòng](../tests/smoke_core.py) |
| GET /groups/{groupId} | 200, chỉ owner thấy mã mời, outsider 403 | [Smoke phân quyền](../tests/smoke_core.py) |
| GET /groups/{groupId}/memberships | Hai trang có displayName, cursor lỗi 400 | [Smoke thành viên](../tests/smoke_core.py) |
| POST /groups/{groupId}/memberships | Thêm đồng thời cùng userId trả 201 và 409, member nhận 403 | [Smoke thành viên](../tests/smoke_core.py) |
| POST /groups/{groupId}/messages | 201 với seq tăng và replyToId, tham chiếu sai 422 | [Smoke chat](../tests/smoke_core.py) |
| GET /groups/{groupId}/messages | 200, after lấy tin kế tiếp, outsider 403 | [Smoke chat](../tests/smoke_core.py) |
| POST /groups/{groupId}/analysis-runs | 202 + Location, hai request cùng khóa và payload chỉ tạo một run | [Smoke chống trùng](../tests/smoke_analysis_runs.py) |
| GET /groups/{groupId}/analysis-runs/{runId} | 200 với ba outcome. Ca sai schema AI mô phỏng trả failed | [Ba hội thoại thật](../tests/smoke_analysis_outcomes.py) · [Ca lỗi](../tests/test_analysis_result.py) |
| GET /groups/{groupId}/reminders | 200 sau khi AI tạo lịch, hai lịch cùng giờ phân trang đủ, đúng biên [from,to) | [Smoke AI](../tests/smoke_analysis_outcomes.py) · [Ca biên](../tests/test_reminders.py) |
| PATCH /groups/{groupId}/reminders/{reminderId} | Hai lần sửa cùng version trả 200 và 412, hủy trả ETag "v3" | [Cạnh tranh PostgreSQL](../tests/test_reminders.py) · [Gateway](../tests/smoke_reminder_events.py) |

**Admin ngoài MVP.** OpenAPI nguồn còn có GET /admin/users và GET, PATCH, DELETE /admin/users/{userId}. Bản Swagger của checkpoint chỉ công bố 17 thao tác ở bảng trên.

## Request và response đã đối chiếu

Chrome gửi POST /sessions bằng nút Execute với tài khoản seed owner, nhận 201 và refreshToken HttpOnly. Tiếp theo, Execute GET /me khi chưa điền Bearer trả 401. Core ghi cùng ID trong log.

```text
{"code":"UNAUTHENTICATED","message":"Thông tin xác thực không hợp lệ hoặc phiên đã hết hiệu lực.","requestId":"00a54d5f-f4ea-4adc-9dd4-91535f6d5dfb"}
requestId=00a54d5f-f4ea-4adc-9dd4-91535f6d5dfb method=GET path=/api/v1/me status=401 code=UNAUTHENTICATED
```

**Pattern 202 + Location.** POST gửi triggerMessageId và Idempotency-Key. Core commit run rồi trả 202 để giải phóng kết nối trong lúc AI xử lý. Client cần lưu Location và poll đến completed hoặc failed, phát sinh thêm GET. Trong lần chạy này, GET Location `/api/v1/groups/d2c382ab-89fa-483f-885b-370601563066/analysis-runs/9498e2be-52b9-4820-b2fe-db84ee572d7a` trả 200, outcome scheduled và reminderId `816b16f0-92cf-4ba0-ac1b-5ab9d97a1ae1`. Lần GET tiếp theo trả cùng kết quả.

## Sai lệch đã xử lý và cách chạy lại

- [Core ghi log](../services/core/app/errors.py) đã dùng chung requestId với body lỗi. Hợp đồng GET run bổ sung header X-Request-ID. Hai đặc tả nêu ràng buộc dùng lại cursor lịch.
- [Bộ lọc thời gian](../services/core/app/reminders.py) từ chối giá trị epoch dạng số, đúng kiểu date-time có offset trong OpenAPI. Ca nâng cấp từ C01 bắt đầu bằng schema rỗng để chỉ cài các đối tượng thực sự có ở phiên bản cũ.
- [Smoke Swagger](../tests/smoke_core.py) đã cập nhật ba path còn thiếu trong danh sách kỳ vọng. [Script đối chiếu](../tests/check_live_contract.py) kiểm tra cả method trên những path có nhiều thao tác.
- Từ thư mục dự án, khởi động stack và seed theo [README](../README.md). Chạy `python tests/check_live_contract.py`, `python tests/smoke_core.py` và `python tests/smoke_swagger_ui.py` với DEMO_PASSWORD của môi trường. Smoke UI cần Playwright và Chromium. Với các smoke đọc PostgreSQL, đặt DB_HOST, DB_NAME, DB_USER, DB_PASSWORD cho tiến trình test và truyền `--base-url` của Gateway.
