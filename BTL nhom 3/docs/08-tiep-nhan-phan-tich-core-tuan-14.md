# Tiếp nhận phân tích Core tuần 14 · issue #47 (T14-C02)

Thực hiện theo [issue #47](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/47),
trên baseline `192ec5f` (C01 · #46), ngày 08/12/2026 (Asia/Saigon).
Triển khai `POST /api/v1/groups/{groupId}/analysis-runs` trong
[`services/core/app/analysis_runs.py`](../services/core/app/analysis_runs.py),
hàng đợi nhận việc bền vững dựa trên PostgreSQL trong
[`services/core/app/analysis_queue.py`](../services/core/app/analysis_queue.py)
và migration bổ sung [`003_analysis_run_claims.sql`](../services/core/migrations/003_analysis_run_claims.sql)
(không sửa `001_core.sql` hoặc `002_analysis_reminders.sql`).

## Thiết kế chống trùng 3 lớp và tiếp nhận bất đồng bộ

| Lớp | Cơ chế triển khai | Bảo đảm khi retry / tranh chấp / sự cố |
| --- | --- | --- |
| **1. Chống tạo run trùng** | `INSERT INTO analysis_runs ... ON CONFLICT (requested_by, group_id, idempotency_key) DO NOTHING RETURNING id, status`, sau đó `SELECT id, status, request_payload = %s` và `connection.commit()` trước khi trả HTTP `202` hoặc đánh thức worker. | Không dùng `SELECT` trước `INSERT`. Khi hai connection cùng khóa chạy song song, PostgreSQL khóa trên unique index: câu lệnh thua nhận `DO NOTHING` mà **không làm hỏng transaction**, rồi đọc snapshot mới thấy bản ghi vừa commit. Cùng payload chuẩn hóa trả cùng `runId` và `status` hiện tại; khác payload trả `409 CONFLICT`. |
| **2. Chống nhận việc trùng & lấp khoảng hở lưu–xử lý** | Bản ghi `analysis_runs` vừa commit chính là mục hàng đợi bền vững (không phụ thuộc `BackgroundTasks` trong RAM). Worker nhận việc bằng một câu lệnh nguyên tử `WITH candidate AS (SELECT id FROM analysis_runs WHERE status = 'queued' OR (status = 'processing' AND claim_expires_at <= now() AND attempt_count < max_attempts) ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED) UPDATE analysis_runs SET status = 'processing', claim_token = gen_random_uuid(), claim_expires_at = ..., attempt_count = attempt_count + 1 RETURNING ...` rồi commit ngay. | `notify_new_run()` chỉ là tín hiệu giảm độ trễ sau `commit()`; luồng `Dispatcher` quét định kỳ theo `ANALYSIS_POLL_SECONDS` nên không mất việc nếu tiến trình khởi động lại ngay sau commit. Trong lúc chạy tác vụ chậm (gọi AI ở C03), không giữ transaction hay row lock nào trên DB. Nếu worker treo quá `ANALYSIS_LEASE_SECONDS`, worker khác thu hồi lease; quá `ANALYSIS_MAX_ATTEMPTS` thì `expire_exhausted_runs()` chốt `failed` với `ANALYSIS_TIMEOUT`. |
| **3. Chống kết quả nghiệp vụ trùng** | `finish_claimed_run(connection, run_id, claim_token, apply)` mở giao dịch mới, khóa dòng `SELECT * FROM analysis_runs WHERE id = %s FOR UPDATE`, bỏ qua nếu đã terminal (`already_terminal`), từ chối nếu `claim_token` đã bị thay thế (`lost_claim` — fencing token), rồi thực thi `apply()` trong cùng một giao dịch. Lỗi trong `apply()` rollback toàn bộ tác dụng phụ và ghi `failed` ở giao dịch riêng. | Worker cũ tỉnh dậy muộn sau khi lease hết hạn bị chặn bởi `claim_token`; retry HTTP `POST` khi run đang `queued`/`processing`/`completed`/`failed` chỉ đọc lại run hiện có, không tăng `attempt_count`, không xếp việc lại và không tạo lịch nhắc thứ hai (`reminders.analysis_run_id UNIQUE` là chốt chặn cuối ở tầng DB). |

## Quy tắc hợp đồng và bàn giao liên thành phần

- **Thứ tự kiểm tra:** xác thực phiên `room_user` (`401` / `403` nếu không phải role `user`) → `groupId` hợp lệ & tồn tại (`404`) → tư cách thành viên phòng (`403`) → header đơn `Idempotency-Key` dài `1..128` (`422`) → JSON object `{triggerMessageId, focusMessageId?}` không chứa trường lạ hoặc `focusMessageId: null` tường minh (`422`) → tất cả tin tham chiếu thuộc đúng `groupId` (`422`). Mọi lỗi trả `{code, message, requestId}` theo schema `Error`.
- **Chuẩn hóa payload:** `{"triggerMessageId": str(UUID), "focusMessageId": str(UUID) | None}` đúng quy ước C01 (#46); UUID chữ hoa hoặc không gạch nối được chuẩn hóa về dạng chuẩn chữ thường trước khi lưu/so sánh JSONB `=`.
- **Bàn giao W01 (#54) / W02 (#55):** trả HTTP `202` với body `{"id": "<runId>", "status": "<status>"}` và header `Location: /api/v1/groups/{groupId}/analysis-runs/{runId}` (đường dẫn tương đối công khai giữ nguyên qua Nginx Gateway `/api/v1/`). Khớp trực tiếp với `resolveAnalysisRunLocation()` và `createAnalysisRun()` trong `web/src/api/client.js`.
- **Bàn giao C03 (#48) và giới hạn hiện tại:** `analysis_queue.register_processor(processor)` là điểm nối cho C03 đăng ký hàm gọi `POST http://ai:8001/internal/analyze` (ngoài transaction) và trả hàm `apply(connection, locked_row)` ghi kết quả + chuyển trạng thái terminal. Vì việc chọn hội thoại gửi AI, gọi AI Service thật, ghi kết quả AI và mở `GET /api/v1/groups/{groupId}/analysis-runs/{runId}` thuộc phạm vi C03 (#48), khi khởi động Core hiện tại chưa đăng ký processor, `start_dispatcher()` ghi log rõ và giữ các run đã tiếp nhận ở trạng thái bền vững `queued` trong PostgreSQL. **Chưa tuyên bố hoàn tất luồng end-to-end Core → AI → GET AnalysisRun ở C02.**

## Lệnh tái hiện trên môi trường riêng

Chạy trong PowerShell tại thư mục `BTL nhom 3` với Docker Desktop đang hoạt động:

```powershell
$project = (Get-Location).Path
docker network create smartschedule-issue47
docker run -d --name smartschedule-issue47-postgres --network smartschedule-issue47 -e POSTGRES_PASSWORD=issue47-local -e POSTGRES_DB=issue47 postgres:17-alpine
docker exec smartschedule-issue47-postgres pg_isready -U postgres -d issue47
docker build -t smartschedule-core-issue47 services/core

# 1. Bộ pytest tích hợp PostgreSQL thật (connection độc lập) + hồi quy C01 & Core API
docker run --rm --network container:smartschedule-issue47-postgres -e CORE_TEST_DSN=postgresql://postgres:issue47-local@127.0.0.1:5432/issue47 -v "${project}:/workspace:ro" smartschedule-core-issue47 sh -c 'pip install --disable-pip-version-check --quiet --root-user-action=ignore pytest==8.3.4 httpx==0.28.1 && python -m pytest -p no:cacheprovider -v /workspace/tests/test_analysis_runs_postgres.py /workspace/tests/test_core_storage_postgres.py /workspace/tests/test_core_api.py'

# 2. Khởi động Core + Nginx Gateway thật, chạy smoke đồng thời qua Gateway và hồi quy tuần 13–14
docker run -d --name smartschedule-issue47-core --network smartschedule-issue47 --network-alias core -e DB_HOST=smartschedule-issue47-postgres -e DB_NAME=issue47 -e DB_USER=postgres -e DB_PASSWORD=issue47-local -e JWT_SECRET=issue47-local-test-secret-0123456789abcdef -e DEMO_PASSWORD=SmartSchedule-demo-13 -e CORE_OPENAPI_FILE=/workspace/docs/api/openapi.yaml -v "${project}:/workspace:ro" smartschedule-core-issue47 sh -c 'python -m app.migrate && python -m app.seed && exec uvicorn app.main:app --host 0.0.0.0 --port 8000'
docker run -d --name smartschedule-issue47-gateway --network smartschedule-issue47 -v "${project}/gateway/default.conf:/etc/nginx/conf.d/default.conf:ro" nginx:alpine

docker exec smartschedule-issue47-core python /workspace/tests/smoke_analysis_runs.py --base-url http://smartschedule-issue47-gateway:8080
docker exec smartschedule-issue47-core python /workspace/tests/smoke_core.py --base-url http://smartschedule-issue47-gateway:8080
docker exec smartschedule-issue47-core python /workspace/tests/smoke_core_storage.py write --snapshot /tmp/issue47-snapshot.json
docker restart smartschedule-issue47-core
docker exec smartschedule-issue47-core python /workspace/tests/smoke_core_storage.py verify --snapshot /tmp/issue47-snapshot.json
docker exec smartschedule-issue47-core python -m app.migrate
```

## Bằng chứng thực tế ngày 08/12/2026

- **Môi trường:** Docker Desktop **29.6.1** trên Windows, PostgreSQL **17.12 Alpine** (`postgres:17-alpine`, khớp image trong `compose.yaml`), Core Python **3.12**, `psycopg` **3.2.9**, Gateway `nginx/1.31.10` (`nginx:alpine`).
- **Phân biệt dịch vụ thật và mô phỏng:**
  - PostgreSQL 17.12, Core FastAPI/Uvicorn, migration `001`–`003` và Nginx Gateway chạy container thật.
  - Các ca kiểm thử cơ chế claim/lease/fencing trong `test_analysis_runs_postgres.py` dùng hàm `processor` giả lập gắn vào `analysis_queue` trên PostgreSQL thật để kiểm chứng hành vi giao dịch, không gọi `services/ai` thật.
  - `test_core_api.py` (13 ca) dùng `FakeDatabase` trong bộ nhớ cho kiểm thử đơn vị nhanh; không dùng để kết luận về tranh chấp DB.

### Kết quả pytest

**64 passed, 1 warning in 37.12s**:
- `tests/test_analysis_runs_postgres.py` (**37 passed** trên PostgreSQL 17.12 thật, mỗi request mở connection riêng): tiếp nhận hợp lệ + commit trước trả về; chuẩn hóa UUID & so sánh JSONB ngữ nghĩa; 14 biến thể lỗi validation `422` và biên độ dài khóa `1`/`128`/`129`; `401`/`403`/`404` và thứ tự kiểm tra quyền trước body; 8 request đồng thời cùng khóa/payload → 1 run duy nhất; 2 request đồng thời cùng khóa/khác payload → một `202`, một `409`; đồng thời khác tài khoản/khác phòng → độc lập; khóa giữ transaction chưa commit (chứng minh connection thứ hai chờ trên unique index cho cả 3 nhánh commit cùng payload, commit khác payload, rollback); retry khi `queued` / `processing` / `completed` / `failed`; 6 worker cạnh tranh claim → chỉ 1 worker nhận được; không giữ row lock trong lúc chạy `processor` (`FOR UPDATE NOWAIT` từ connection khác thành công); thu hồi lease hết hạn và chặn worker cũ bằng `claim_token`; hết lượt retry → `failed` (`ANALYSIS_TIMEOUT`); lỗi giữa giao dịch ghi kết quả rollback sạch lịch nhắc; nâng cấp từ DB C01 có sẵn dòng `processing` sang `003_analysis_run_claims.sql`.
- `tests/test_core_storage_postgres.py` (**14 passed** trên PostgreSQL 17.12 thật): toàn bộ kiểm thử hồi quy lưu trữ C01 (#46).
- `tests/test_core_api.py` (**13 passed**): hồi quy API tuần 13 + kiểm thử hợp đồng `createAnalysisRun` và `/openapi.json`.

### Kết quả cặp request đồng thời qua Nginx Gateway và phép đếm SQL (đã che token)

Trích xuất nguyên văn từ `smoke_analysis_runs.py` chạy qua `http://smartschedule-issue47-gateway:8080`:

```text
base=http://smartschedule-issue47-gateway:8080 group=d51d4e7d-907d-4745-87a9-6c417751cfbc trigger=d338f764-6d00-481d-9370-8a135464853e context=47f96675-8e63-44e8-a89f-53df258c5c08
[same key/same payload #1] POST /api/v1/groups/d51d4e7d-907d-4745-87a9-6c417751cfbc/analysis-runs
  request headers: {'Authorization': 'Bearer ***', 'Idempotency-Key': 'smoke-same-a1328854'}
  -> HTTP 202 headers={'Location': '/api/v1/groups/d51d4e7d-907d-4745-87a9-6c417751cfbc/analysis-runs/de60f19c-c1f3-4f88-865d-a1979c1dc919', 'Content-Type': 'application/json', 'Server': 'nginx/1.31.10'}
     body={'id': 'de60f19c-c1f3-4f88-865d-a1979c1dc919', 'status': 'queued'}
[same key/same payload #2] POST /api/v1/groups/d51d4e7d-907d-4745-87a9-6c417751cfbc/analysis-runs
  request headers: {'Authorization': 'Bearer ***', 'Idempotency-Key': 'smoke-same-a1328854'}
  -> HTTP 202 headers={'Location': '/api/v1/groups/d51d4e7d-907d-4745-87a9-6c417751cfbc/analysis-runs/de60f19c-c1f3-4f88-865d-a1979c1dc919', 'Content-Type': 'application/json', 'Server': 'nginx/1.31.10'}
     body={'id': 'de60f19c-c1f3-4f88-865d-a1979c1dc919', 'status': 'queued'}
  SQL: SELECT count(*) FROM analysis_runs WHERE group_id='d51d4e7d-907d-4745-87a9-6c417751cfbc' AND idempotency_key='smoke-same-a1328854' -> 1 ['de60f19c-c1f3-4f88-865d-a1979c1dc919'] ['queued']
[same key/different payload #1] POST /api/v1/groups/d51d4e7d-907d-4745-87a9-6c417751cfbc/analysis-runs
  request headers: {'Authorization': 'Bearer ***', 'Idempotency-Key': 'smoke-diff-f78a479b'}
  -> HTTP 202 headers={'Location': '/api/v1/groups/d51d4e7d-907d-4745-87a9-6c417751cfbc/analysis-runs/81533f7a-b4d6-45bd-9d5e-225da2c3e1ff', 'Content-Type': 'application/json', 'Server': 'nginx/1.31.10'}
     body={'id': '81533f7a-b4d6-45bd-9d5e-225da2c3e1ff', 'status': 'queued'}
[same key/different payload #2] POST /api/v1/groups/d51d4e7d-907d-4745-87a9-6c417751cfbc/analysis-runs
  request headers: {'Authorization': 'Bearer ***', 'Idempotency-Key': 'smoke-diff-f78a479b'}
  -> HTTP 409 headers={'Content-Type': 'application/json', 'Server': 'nginx/1.31.10'}
     body={'code': 'CONFLICT', 'message': 'Cùng Idempotency-Key nhưng payload khác.', 'requestId': 'd3f8b5b4-941e-49b3-8a19-4da59c9181b4'}
  SQL count for key smoke-diff-f78a479b -> 1 ['81533f7a-b4d6-45bd-9d5e-225da2c3e1ff']
[sequential retry of first key]
  request headers: {'Authorization': 'Bearer ***', 'Idempotency-Key': 'smoke-same-a1328854'}
  -> HTTP 202 headers={'Location': '/api/v1/groups/d51d4e7d-907d-4745-87a9-6c417751cfbc/analysis-runs/de60f19c-c1f3-4f88-865d-a1979c1dc919', 'Content-Type': 'application/json', 'Server': 'nginx/1.31.10'}
     body={'id': 'de60f19c-c1f3-4f88-865d-a1979c1dc919', 'status': 'queued'}
[same key, other account]
  request headers: {'Authorization': 'Bearer ***', 'Idempotency-Key': 'smoke-same-a1328854'}
  -> HTTP 202 headers={'Location': '/api/v1/groups/d51d4e7d-907d-4745-87a9-6c417751cfbc/analysis-runs/fe9b380d-f11b-400a-a991-aff5b42512c6', 'Content-Type': 'application/json', 'Server': 'nginx/1.31.10'}
     body={'id': 'fe9b380d-f11b-400a-a991-aff5b42512c6', 'status': 'queued'}
[missing token] -> HTTP 401 {'code': 'UNAUTHENTICATED', 'message': 'Thông tin xác thực không hợp lệ hoặc phiên đã hết hiệu lực.', 'requestId': '152623ae-f601-42ce-b8e7-daad97df6b18'}
[outsider] -> HTTP 403 {'code': 'FORBIDDEN', 'message': 'Cần tư cách thành viên trong phòng.', 'requestId': '3e703bd9-ea14-4454-a5ef-319bf2202c43'}
[unknown group] -> HTTP 404 {'code': 'NOT_FOUND', 'message': 'Không tìm thấy phòng.', 'requestId': '6a7186f4-456b-4fe0-a34a-ab0eae76dfff'}
[missing Idempotency-Key] -> HTTP 422 {'code': 'VALIDATION_ERROR', 'message': 'Idempotency-Key là bắt buộc, dài 1–128 ký tự.', 'requestId': '44c6e9f3-c4ea-4186-81a4-d8b54e5b25b8'}
[unknown trigger] -> HTTP 422 {'code': 'VALIDATION_ERROR', 'message': 'Tin tham chiếu phải thuộc phòng đang phân tích.', 'requestId': 'a5e5fe37-65d4-452c-a0fd-8bebf57caaf5'}
SQL: SELECT count(*) FROM analysis_runs WHERE group_id='d51d4e7d-907d-4745-87a9-6c417751cfbc' -> 3 (expected 3)
PASS issue #47 gateway smoke
```

- **Hồi quy qua Gateway & khởi động lại:** `smoke_core.py` đạt toàn bộ 6 nhóm PASS (bao gồm kiểm tra `/openapi.json` đã công bố `/groups/{groupId}/analysis-runs` và `/docs` Swagger UI); `smoke_core_storage.py` đối chiếu toàn bộ cột sau `docker restart` đạt PASS; chạy lại `python -m app.migrate` không phát sinh thay đổi và `schema_migrations` có đúng `001_core`, `002_analysis_reminders`, `003_analysis_run_claims`.

### Phần chưa chạy / phụ thuộc mở

- **Tích hợp thật với AI Service (`POST http://ai:8001/internal/analyze`) và `GET /api/v1/groups/{groupId}/analysis-runs/{runId}`:** thuộc phạm vi **C03 (#48)** (người theo dõi: TV1 phối hợp TV3). Khi C03 đăng ký `register_processor(...)`, cần chạy nghiệm thu end-to-end từ `POST .../analysis-runs` qua AI Service thật tới `GET .../analysis-runs/{runId}` và đối chiếu lịch/tin hỏi trong DB.
- **Bộ test Vitest của `web/`:** thư mục `web/` trên máy host hiện chưa cài `node_modules`; hợp đồng `202` + `Location` + `Idempotency-Key` đã được đối chiếu trực tiếp với `web/src/api/client.js` và `web/src/__tests__/ai-trigger-w01.test.jsx`, việc chạy E2E trình duyệt với backend thật thuộc W01 (#54)/W02 (#55)/W05 (#58) sau khi có thêm `GET` của C03.

Dọn tài nguyên kiểm thử sau nghiệm thu:

```powershell
docker rm -f -v smartschedule-issue47-gateway smartschedule-issue47-core smartschedule-issue47-postgres
docker network rm smartschedule-issue47
```
