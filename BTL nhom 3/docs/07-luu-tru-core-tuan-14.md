# Lưu trữ Core tuần 14 · issue #46 (T14-C01)

Thực hiện theo [issue #46](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/46),
trên baseline `21b5a03`, ngày 08/12/2026 (Asia/Saigon).
Migration [002_analysis_reminders.sql](../services/core/migrations/002_analysis_reminders.sql)
chỉ thêm hai bảng và index; không sửa migration `001_core.sql` hoặc dữ liệu tài khoản,
phiên, phòng, thành viên, chat. `app.migrate` hiện có dùng advisory lock và một giao dịch
cho DDL cùng bản ghi `schema_migrations`; chạy lại bỏ qua phiên bản đã áp dụng.
Không thay đổi hợp đồng HTTP hoặc thêm endpoint trong C01.

## Quan hệ đã triển khai

![ERD Core DB: các bảng lần phân tích và lịch nhắc nối với tài khoản, phòng và tin nhắn](assets/core-storage-erd.png)

Các quan hệ tuần 13 giữ nguyên. FK kép `(group_id, trigger_message_id)` và
`(group_id, focus_message_id)` buộc tin thuộc đúng phòng. FK kép của lịch đến run
buộc lịch cùng phòng với run. Không cascade xóa dữ liệu lịch sử.

| Dữ liệu | Ràng buộc / cách dùng |
| --- | --- |
| Khóa gọi lại | `UNIQUE(requested_by, group_id, idempotency_key)`, khóa dài 1–128 ký tự. Cùng khóa ở tài khoản hoặc phòng khác là hợp lệ. |
| Payload so sánh | `request_payload` là JSONB object đã chuẩn hóa: UUID dạng chuẩn, luôn có `triggerMessageId` và `focusMessageId` (vắng focus đổi thành `null`). So sánh bằng `=` của JSONB, không so chuỗi JSON hoặc thứ tự key. C02 phải dùng cùng phép chuẩn hóa khi ghi và khi nhận lại request. |
| Kết quả run | `outcome`, `evidence_message_ids`, `question`, `error_code` lưu trực tiếp kết quả/lỗi; `reminderId` lấy từ `reminders.analysis_run_id`, không lưu bản sao FK ngược. |
| Trạng thái run | `queued`, `processing`, `completed`, `failed`. Run chờ/xử lý chưa có kết quả; run lỗi có `error_code`; run hoàn tất có outcome hợp lệ. Nhánh đặt lịch/hỏi lại phải có evidence; hỏi lại có câu hỏi; `no_action` không có evidence/câu hỏi. |
| Thời điểm | `starts_at` dùng `timestamptz` giữ thời điểm tuyệt đối; `timezone` lưu riêng tên múi giờ để hiển thị. Service xác thực offset đầu vào và tên IANA trước khi ghi. PostgreSQL không giữ nguyên chuỗi offset đầu vào. |
| Phút nhắc | `lead_minutes` là số nguyên không âm, không nullable. C03 xác định mặc định khi AI trả `null` trước khi INSERT. |
| Lịch | `analysis_run_id NOT NULL UNIQUE` bảo đảm tối đa một lịch/run ngay cả khi hai giao dịch đồng thời. Trạng thái `active` hoặc `cancelled`, `version >= 1`, mặc định 1. |
| Đọc dữ liệu | Index theo phòng/thời điểm/ID cho run và lịch, index riêng cho run đang chờ/xử lý. |

## Ranh giới giao dịch bàn giao C02–C06 (#47–#51)

1. **Nhận request (C02):** xác thực người gọi và thành viên phòng, chuẩn hóa payload,
   INSERT run `queued` và commit trước khi gọi AI. Khi tranh chấp khóa duy nhất, rollback
   giao dịch/savepoint INSERT rồi đọc lại theo bộ ba tài khoản/phòng/khóa. Cùng payload trả
   run cũ; khác payload trả `409`. Không chạy AI bên trong giao dịch giữ khóa DB.
2. **Lưu kết quả (C03):** sau khi nhận và validate kết quả AI, mở một giao dịch mới,
   `SELECT ... FROM analysis_runs WHERE id = %s FOR UPDATE`. Kiểm tra trạng thái;
   nếu đã terminal (`completed`/`failed`) thì đọc kết quả cũ, không tạo tác dụng phụ lần hai.
   Với `scheduled`, INSERT lịch rồi UPDATE run `completed`/`scheduled` và evidence trong
   **cùng giao dịch**. Với `needs_clarification`, INSERT tin AI (cùng cơ chế seq hiện có)
   và UPDATE kết quả run trong cùng giao dịch. Với `no_action`, chỉ UPDATE run.
   Lỗi trước commit rollback toàn bộ lịch/tin hỏi và kết quả. Chỉ ghi `failed` ở giao dịch
   xử lý lỗi riêng sau rollback. Không ghi `failed` đè một run đã hoàn tất.
3. **Đọc (C04/C05):** JOIN hoặc LEFT JOIN theo `reminders.analysis_run_id = analysis_runs.id`
   và kiểm tra phòng/quyền. Run không đặt lịch trả `reminderId: null`. Evidence cần được
   C03 kiểm tra thuộc hội thoại/phòng; UUID array không có FK từng phần tử ở DB.
4. **Đổi/hủy lịch (C06):** UPDATE với điều kiện `id`, `group_id`, `version` khớp `If-Match`,
   tăng `version = version + 1`, cập nhật `updated_at` trong cùng giao dịch. Không INSERT
   lịch mới cho cùng run. `updated_at` do câu lệnh UPDATE của service quản lý.

DB khóa chặt tính duy nhất và quan hệ phòng; service chịu trách nhiệm chuyển trạng thái
đúng thứ tự và luôn commit lịch cùng kết quả. DB không có trigger buộc run `scheduled`
phải có lịch. Mẫu giao dịch thực thi nằm trong [smoke lưu trữ](../tests/smoke_core_storage.py).
Phát sự kiện Notification/outbox là phần tích hợp tiếp theo. Cơ chế tiếp nhận `POST /groups/{groupId}/analysis-runs`,
chống tạo run trùng và nhận việc nguyên tử bằng lease (`003_analysis_run_claims.sql`) được triển khai và nghiệm thu ở
[issue #47 (T14-C02)](08-tiep-nhan-phan-tich-core-tuan-14.md).

## Tái hiện trên môi trường riêng

PowerShell tại thư mục `BTL nhom 3`, Docker Desktop đang chạy. Tên tài nguyên dưới đây
dành riêng cho kiểm thử, cần chưa được sử dụng. Mật khẩu là giá trị kiểm thử local.

```powershell
$project = (Get-Location).Path
docker network create smartschedule-issue46
docker run -d --name smartschedule-issue46-postgres --network smartschedule-issue46 -e POSTGRES_PASSWORD=issue46-local -e POSTGRES_DB=issue46 postgres:16-alpine
docker exec smartschedule-issue46-postgres pg_isready -U postgres -d issue46
docker build -t smartschedule-core-issue46 services/core

docker run --rm --network container:smartschedule-issue46-postgres -e CORE_TEST_DSN=postgresql://postgres:issue46-local@127.0.0.1:5432/issue46 -v "${project}:/workspace:ro" smartschedule-core-issue46 sh -c 'pip install --disable-pip-version-check --quiet pytest httpx && python -m pytest -p no:cacheprovider -q /workspace/tests/test_core_storage_postgres.py /workspace/tests/test_core_api.py'

docker run -d --name smartschedule-issue46-core --network smartschedule-issue46 --network-alias core -e DB_HOST=smartschedule-issue46-postgres -e DB_NAME=issue46 -e DB_USER=postgres -e DB_PASSWORD=issue46-local -e JWT_SECRET=issue46-local-test-secret-0123456789abcdef -e DEMO_PASSWORD=SmartSchedule-demo-13 -e CORE_OPENAPI_FILE=/workspace/docs/api/openapi.yaml -v "${project}:/workspace:ro" smartschedule-core-issue46 sh -c 'python -m app.migrate && python -m app.seed && exec uvicorn app.main:app --host 0.0.0.0 --port 8000'
docker logs smartschedule-issue46-core
docker exec smartschedule-issue46-core python -c 'import urllib.request; print(urllib.request.urlopen("http://127.0.0.1:8000/health").read())'
docker exec smartschedule-issue46-core python /workspace/tests/smoke_core.py --base-url http://127.0.0.1:8000
docker exec smartschedule-issue46-core python /workspace/tests/smoke_core_storage.py write --snapshot /tmp/issue46-snapshot.json
docker restart smartschedule-issue46-core
docker exec smartschedule-issue46-core python /workspace/tests/smoke_core_storage.py verify --snapshot /tmp/issue46-snapshot.json
docker exec smartschedule-issue46-core python -m app.migrate

docker run -d --name smartschedule-issue46-gateway --network smartschedule-issue46 -v "${project}/gateway/default.conf:/etc/nginx/conf.d/default.conf:ro" nginx:alpine
docker exec smartschedule-issue46-core python /workspace/tests/smoke_core.py --base-url http://smartschedule-issue46-gateway:8080
```

Chờ PostgreSQL báo `accepting connections` trước khi chạy test; chờ Core/Gateway sẵn
sàng trước smoke. Bộ pytest tạo schema UUID riêng mỗi ca và chỉ dọn schema nó đã tạo.
Nếu không đặt `CORE_TEST_DSN`, các ca PostgreSQL được đánh dấu skipped, không tính là đạt.
Snapshot chỉ lưu ở `/tmp` của container kiểm thử, giữ qua `docker restart`.

## Bằng chứng thực tế ngày 08/12/2026

Môi trường: Docker Desktop Linux trên Windows, PostgreSQL **16.15 Alpine**, Core Python
**3.12**, psycopg **3.2.9**; database `issue46` riêng, không phải dữ liệu vận hành.
Compose mặc định dùng PostgreSQL 17; lần nghiệm thu này dùng 16 và chưa chạy lại trên 17.

| Ca | Kết quả |
| --- | --- |
| DB trống → migrate, seed, smoke chat | `001_core.sql`, `002_analysis_reminders.sql` được áp dụng; seed thành công; smoke Core đạt đủ 6 dòng PASS. |
| DB tuần 13 → nâng cấp → migrate lại | Pytest tạo đúng schema 001 và tài khoản, phiên, phòng, thành viên, tin có nội dung tiếng Việt; snapshot toàn bộ các bảng trước/sau bằng nhau; gửi thêm tin và tạo run thành công. |
| Hai migrator đồng thời | Cả hai hoàn tất, mỗi version chỉ được ghi một lần. |
| Hai giao dịch tạo lịch cùng run | Hai connection thật cạnh tranh INSERT: một thành công, một `UniqueViolation`; đọc lại chỉ có một lịch. |
| Lỗi khi ghi kết quả | Vi phạm CHECK ở UPDATE run rollback cả INSERT lịch; run cũ vẫn `queued`, không có lịch dở dang. |
| Restart Core | Run `8c898700-2512-4ab5-afd7-ef1706bc4086`, lịch `413d567f-768f-48ac-b43c-05293841d2d8`; sau restart đối chiếu toàn bộ cột bằng snapshot, PASS. |
| Kết quả khác/lỗi | Các nhánh hỏi lại, không hành động và `AI_INVALID_RESPONSE` đọc lại đúng sau khi đóng/mở connection. |
| Tổng pytest | **26 passed, 1 warning in 8.75s**: 14 ca PostgreSQL, 12 ca hồi quy Core với DB giả lập. Warning là alias `BlockingPortal` deprecated từ Starlette/AnyIO. |
| Gateway thật sau restart | Chạy lại `smoke_core.py` qua Nginx: tất cả các ca PASS; Core health trả `{"status":"ok","database":"ready"}`, migrator chỉ có hai version 001 và 002. |

Các run/lịch trong bộ nghiệm thu là dữ liệu tổng hợp ghi vào PostgreSQL thật. Chưa gọi
AI hoặc Telegram thật; endpoint phân tích/đọc/sửa lịch và kiểm thử tích hợp AI thuộc
C02–C06, người theo dõi TV1 (Core), phối hợp TV3 (AI) khi nối C03.

Sau nghiệm thu, dọn đúng các container/network kiểm thử đã tạo:

```powershell
docker rm -f -v smartschedule-issue46-gateway smartschedule-issue46-core smartschedule-issue46-postgres
docker network rm smartschedule-issue46
```
