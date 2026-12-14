# Báo cáo kỹ thuật cuối kỳ: Hệ thống SmartSchedule

Học phần: Kiến trúc hướng dịch vụ (`INT3505E2`), Nhóm 3.

Repository: `TKNwork/HK1_2627_INT3505E2_nhom3`.

Giảng viên phụ trách: `[CHỜ ĐIỀN]`.

Thời gian: Hà Nội, tháng 12 năm 2026.

| Thành viên | Họ và tên | MSSV | GitHub | Vai trò |
| --- | --- | --- | --- | --- |
| TV1 | Đặng Trần Tiến | `[CHỜ ĐIỀN]` | `Foster57` | Core, CSDL, hợp đồng API, bản ứng viên |
| TV2 | Nguyễn Tiến Dũng | `[CHỜ ĐIỀN]` | `DungHz` | Web React, tài liệu Quickstart |
| TV3 | Đào Minh Tuấn | `24021656` | `MinhTuan16-02` | AI Service, đo độ trễ, tổng hợp báo cáo |
| TV4 | Nguyễn Khắc Tùng | `[CHỜ ĐIỀN]` | `TKNwork` | Notification, kiểm thử tích hợp, hiệu năng |

Báo cáo tổng hợp từ `main` tại `247b812`, đã gồm các PR #120, #121, #122, #123, #125, #126 và #127. Số liệu hiệu năng và kiểm thử Tuần 15 lấy trên bản ứng viên `5c37de35ecf84b56dde156d99fdc5b6adf0550fd`, mốc TV1 chốt ở Issue #103 và mô tả trong [13-ban-ung-vien-tuan-15.md](13-ban-ung-vien-tuan-15.md). Mọi con số trong báo cáo đều có tài liệu, log hoặc commit làm nguồn.

Chỗ nào Issue còn mở, báo cáo để thẻ `[CHỜ BỔ SUNG TỪ #...]` cho thành viên phụ trách điền khi có kết quả chạy thật.

## Tóm tắt

SmartSchedule là hệ thống đặt lịch nhắc cho nhóm chat: thành viên gọi `@AI` trong phòng, AI Service phân tích hội thoại tiếng Việt để tạo lịch chung hoặc hỏi lại, và Notification Service gửi nhắc qua Telegram. Hệ thống gồm Web React, Nginx Gateway, Core, AI Service và Notification, xây theo Design-First với OpenAPI. Bản ứng viên `5c37de3` phục vụ 23 thao tác live, còn `main` hiện có 27. Luồng `@AI` dùng `202 Accepted` kèm `Location` nên `acceptMs` chỉ 17–39 ms. Tổng thời gian chờ trung bình là 168.69 ms ở chế độ `rule` và 1909.73 ms ở `hybrid warm`, còn lượt cold start đầu tiên chạm timeout 60 s và phải fallback. API đọc lịch đạt 36.09 req/s tại 15 client với 0% lỗi. Bốn hạng mục còn chờ kết quả là #109, #110, #115 và #116.

## Mục lục

- [1. Mục tiêu, phạm vi MVP và kết quả cuối kỳ](#1-mục-tiêu-phạm-vi-mvp-và-kết-quả-cuối-kỳ)
- [2. Kiến trúc hệ thống và AI Service (TV3)](#2-kiến-trúc-hệ-thống-và-ai-service-tv3)
- [3. API, lưu trữ, bảo mật và vòng đời API](#3-api-lưu-trữ-bảo-mật-và-vòng-đời-api)
- [4. Giao diện Web (TV2)](#4-giao-diện-web-tv2)
- [5. Kiểm thử, hiệu năng và Notification (TV4)](#5-kiểm-thử-hiệu-năng-và-notification-tv4)
- [6. Vòng đời API](#6-vòng-đời-api)
- [7. Hạn chế, bài học và hướng phát triển](#7-hạn-chế-bài-học-và-hướng-phát-triển)
- [8. Bảng đóng góp cá nhân](#8-bảng-đóng-góp-cá-nhân)
- [9. Tài liệu tham khảo](#9-tài-liệu-tham-khảo)

---

## 1. Mục tiêu, phạm vi MVP và kết quả cuối kỳ

SmartSchedule giải quyết một việc cụ thể: nhóm bàn lịch họp trong phòng chat, đề xuất bị đổi giờ nhiều lần xen lẫn tin ngoài lề, và thành viên phải đọc lại cả cuộc trò chuyện mới biết giờ nào đã chốt. Hệ thống cho phép một thành viên gọi `@AI` ngay trong phòng.

AI Service đọc hội thoại tiếng Việt, tạo lịch nhắc chung nếu đã đủ căn cứ, hỏi lại trong phòng nếu còn thiếu hoặc còn bất đồng, và Notification Service gửi nhắc qua Telegram cho người đã liên kết bot ([01-project-brief.md](01-project-brief.md)).

Brief chia phạm vi làm hai phần: MVP gồm tài khoản, phòng chat, tin nhắn, phân tích AI, lịch nhắc chung và Telegram; ngoài MVP là quản trị tài khoản bằng vai trò Admin, ngôn ngữ khác tiếng Việt và kênh thông báo khác. Ranh giới này vẫn giữ nguyên ở bản cuối. Các phần mở rộng vượt brief gồm lịch cá nhân, tạo lịch thủ công qua `POST /groups/{groupId}/reminders` và quản lý thành viên phòng. Cả ba được bổ sung sau khi MVP chạy ổn và đều được đồng bộ vào hợp đồng API.

| Nhóm yêu cầu | Phạm vi ban đầu | Kết quả đến `main` hiện tại | Nguồn đối chiếu |
| --- | --- | --- | --- |
| Tài khoản, phiên, phân quyền | Đăng ký, đăng nhập, refresh bằng cookie `HttpOnly`, đăng xuất, vai trò `owner` và `member` | Đủ 5 thao tác tài khoản và phiên. Ca `401`, `403`, `409` đều trả `requestId` khớp log Core | [06-kiem-thu-core-tuan-13.md](06-kiem-thu-core-tuan-13.md), [10-ma-tran-api-tuan-14.md](10-ma-tran-api-tuan-14.md) |
| Phòng, thành viên, tin nhắn | Tạo phòng, vào bằng mã mời, thêm bằng `userId`, gửi và đọc tin phân trang | Đủ 8 thao tác. Thêm trùng đồng thời trả `201` và `409`, `outsider` bị chặn `403`. Tuần 15 thêm đổi tên phòng, rời phòng, xóa thành viên, chuyển quyền chủ phòng và tự xóa phòng khi còn 1 người | [10-ma-tran-api-tuan-14.md](10-ma-tran-api-tuan-14.md), [15-quickstart-api.md](15-quickstart-api.md) |
| Phân tích AI và lịch chung | `@AI` bất đồng bộ, ba nhánh `scheduled`, `needs_clarification`, `no_action`, chống run trùng, đổi và hủy lịch bằng `If-Match` | Đủ luồng Core gọi AI, lưu `AnalysisRun` và `Reminder`. Bộ luật khớp 17/17 hội thoại mẫu. Có thêm chế độ `hybrid` với `qwen2.5:3b` và fallback | [08-tiep-nhan-phan-tich-core-tuan-14.md](08-tiep-nhan-phan-tich-core-tuan-14.md), [12-kiem-thu-ai-tuan-15.md](12-kiem-thu-ai-tuan-15.md) |
| Thông báo Telegram | Liên kết bot, nhận sự kiện tạo, đổi, hủy lịch qua Redis, hủy lượt gửi cũ theo phiên bản | Worker, schema sự kiện và hủy theo phiên bản chạy đạt với bot mô phỏng. Gửi tự động tới Telegram thật khi lịch đến hạn chưa có bằng chứng | [11-bao-cao-kiem-thu-tuan-14.md](11-bao-cao-kiem-thu-tuan-14.md). `[CHỜ BỔ SUNG TỪ #115]` |
| Web React | Đăng nhập, phòng chat, gọi `@AI`, theo dõi run, thẻ lịch, đổi và hủy lịch, xử lý `412` | Đủ luồng Tuần 13–14 (59/59 Vitest, 2/2 lượt live). Tuần 15 thêm giao diện mới, lịch cá nhân và quản lý thành viên phòng | [08-kiem-thu-web-tuan-14.md](08-kiem-thu-web-tuan-14.md). `[CHỜ BỔ SUNG TỪ #116]` |
| Ngoài MVP | 4 thao tác Admin, đa ngôn ngữ, kênh khác Telegram | Giữ trong đặc tả, không công bố qua Swagger live. Lịch cá nhân, tạo lịch thủ công và quản lý thành viên phòng là các phần mở rộng đã đồng bộ hợp đồng | [03-api-contract.md](03-api-contract.md) |

Quy mô API tăng dần qua các tuần. Hợp đồng ban đầu có 17 thao tác MVP. Bản ứng viên `5c37de3` phục vụ 23 thao tác live: 17 thao tác gốc cộng 5 thao tác lịch cá nhân (`GET /me/calendar` và bốn thao tác trên `/me/calendar-events`) và `POST /groups/{groupId}/reminders`.

Sau PR #120, `main` có 27 thao tác live, cộng 4 thao tác Admin chỉ nằm trong đặc tả, tổng 31 `operationId` trong [openapi.yaml](api/openapi.yaml). Kết quả đối chiếu `check_live_contract` trên bản ứng viên ghi 23 thao tác live khớp OpenAPI ([ss103-5c37de3.txt](assets/ban-ung-vien-tuan-15/ss103-5c37de3.txt)).

---

## 2. Kiến trúc hệ thống và AI Service (TV3)

### 2.1. Kiến trúc và luồng tích hợp

Hệ thống gồm Web React, Nginx Gateway, Core Service, AI Service và Notification Service, chạy chung trong một Docker Compose với 10 container ([02-thiet-ke.md](02-thiet-ke.md)). Web chỉ gọi đường dẫn tương đối `/api/v1/...`.

Gateway là điểm vào duy nhất và giữ nguyên các header hợp đồng như `Location`, `ETag`, `If-Match` và `X-Request-ID`. Core và Notification đều theo mẫu Database per Service: Core DB giữ tài khoản, phòng, tin nhắn, `analysis_runs`, `reminders` và lịch cá nhân, còn Notification DB chỉ giữ sự kiện và lượt gửi, tham chiếu sang Core bằng ID chứ không dùng khóa ngoại liên dịch vụ.

![Sơ đồ kiến trúc SmartSchedule](assets/architecture.png)

Điểm quyết định nhất của kiến trúc nằm ở lời gọi AI. Một mô hình ngôn ngữ có thể trả lời sau vài trăm mili giây hoặc sau một phút, nên Core không giữ kết nối HTTP của người dùng chờ AI.

Khi nhận `POST /groups/{groupId}/analysis-runs`, Core ghi một `AnalysisRun` ở trạng thái `queued` vào PostgreSQL rồi trả ngay `202 Accepted` kèm `Location`. Một dispatcher nền nhận việc từ hàng đợi trong DB, gọi `POST /internal/analyze` sang AI Service ngoài transaction, rồi ghi kết quả.

Client poll `GET <Location>` đến khi run ở trạng thái `completed` hoặc `failed`. AI Service là dịch vụ stateless: nó không có DB, chỉ nhận hội thoại đã lọc tin do AI viết và trả `AnalyzeResult` đã được kiểm tra chéo với request.

Luồng lõi của hệ thống được tóm tắt ở sơ đồ tuần tự dưới đây. Phần đồng bộ kết thúc khi Web nhận `202 Accepted`, mọi bước sau đó chạy bất đồng bộ.

```mermaid
sequenceDiagram
    participant W as Web
    participant G as Gateway
    participant C as Core
    participant D as Core DB
    participant Q as Dispatcher
    participant A as AI Service
    participant R as Redis
    participant N as Notification
    W->>G: POST /groups/{groupId}/analysis-runs
    G->>C: chuyển tiếp yêu cầu
    C->>D: ghi AnalysisRun (queued)
    C-->>W: 202 Accepted + Location
    Note over W,C: Hết phần đồng bộ
    Q->>D: nhận việc (FOR UPDATE SKIP LOCKED)
    Q->>A: POST /internal/analyze
    A-->>Q: AnalyzeResult
    Q->>D: ghi kết quả và Reminder
    C->>R: phát ReminderEvent
    R->>N: Notification nhận sự kiện
    loop poll đến completed hoặc failed
        W->>G: GET Location
        G->>C: chuyển tiếp yêu cầu
        C-->>W: trạng thái run
    end
```

Các lựa chọn thiết kế chính và cái giá của từng lựa chọn nằm ở bảng sau.

| Quyết định | Phương án chọn | Phương án thay thế | Lý do và cái giá |
| --- | --- | --- | --- |
| Trả kết quả AI cho client | `202 Accepted` + polling `Location` theo RFC 9110 [1] | SSE hoặc WebSocket | Polling chạy trên HTTP thường qua Nginx, không cần cấu hình thêm. Cái giá là phát sinh thêm request `GET` và độ trễ cảm nhận cộng thêm một chu kỳ poll (0.1–0.2 s ở bản đo) |
| Hàng đợi phân tích | PostgreSQL với `FOR UPDATE SKIP LOCKED` [4] | Broker riêng | Ít thành phần hơn, run bền qua khởi động lại vì claim nằm cùng transaction với dữ liệu. Cái giá là hàng đợi dùng chung DB với đường đọc và giới hạn thông lượng chưa được đo |
| Engine AI | `rule` mặc định, `hybrid` có fallback | Gọi LLM trực tiếp | `rule` trả lời trung bình 168.69 ms và tất định, `hybrid warm` mất 1909.73 ms, cold start có thể chạm timeout. Cái giá là bộ luật phải bảo trì và còn các giới hạn `L-01` đến `L-04` |
| Đổi và hủy lịch đồng thời | Khóa lạc quan bằng `ETag` và `If-Match` | Khóa bi quan | Không giữ khóa DB trong lúc người dùng chỉnh sửa. Cái giá là client nhận `412 VERSION_MISMATCH` phải tải lại bản mới, Web đã có khung xử lý xung đột |
| Lưu trữ giữa các dịch vụ | Database per Service, Notification DB riêng | DB dùng chung | Mỗi dịch vụ đổi schema độc lập. Cái giá là tham chiếu bằng ID không có khóa ngoại liên dịch vụ, nên phải đối soát qua sự kiện có phiên bản |

### 2.2. Tiến hóa của AI Service từ Tuần 13 đến Tuần 15

Tuần 13 chốt hợp đồng biên giữa Core và AI trước khi viết logic phân tích (`#26`, PR #36). `AnalyzeRequest`, `AnalyzeResult` và `ReminderDraft` đều khai báo `extra="forbid"`, và hàm `validate_pair(request, result)` từ chối mọi `evidenceMessageIds` không có trong hội thoại đầu vào.

Nhờ lớp kiểm tra này, kể cả khi sau này thay bộ luật bằng một mô hình sinh văn bản, Core vẫn không nhận được ID bằng chứng bịa. Hai nhánh đầu tiên là hội thoại đã chốt giờ (`#27`, PR #37) và hội thoại cần hỏi lại (`#28`, PR #38).

Tuần 14 biến bản nền thành bộ luật đủ dùng.

Nhóm dựng tập `vn_dataset.json` gồm 17 hội thoại tiếng Việt (9 `scheduled`, 6 `needs_clarification`, 2 `no_action`) rồi sửa dần các lỗi nghiệp vụ lộ ra khi chạy trên tập này: tách giờ nhắc trước như "1 giờ" khỏi giờ họp, cô lập phạm vi theo `focusMessageId`, nhận lời chốt tự nhiên, lọc tin ngoài lề và xử lý phản đối sau lời chốt.

Bảng quyết định `R1`–`R8` tách `needs_clarification` khỏi `no_action`. Ba nhóm lỗi biên được khóa bằng test hợp đồng: HTTP `422` cho request sai, `ValidationError` cho kết quả sai schema, và `INVALID_AI_OUTPUT` (`500`) khi `validate_pair` bắt được ID lạ.

Mốc cuối Tuần 14 là 155 test pytest đạt và 17/17 hội thoại khớp hoàn toàn ([n07-ai-pytest.log](assets/kiem-thu-tuan-14/n07-ai-pytest.log), [n07-ai-evaluation.log](assets/kiem-thu-tuan-14/n07-ai-evaluation.log)).

Tuần 15 thêm chế độ `AI_ENGINE=hybrid` (PR #97, merge `75f177a`, bàn giao ở #102 qua PR #118). Pipeline có ba lớp:

- `context_builder.py` lọc tin ngắn và cảm thán, chuẩn hóa teencode thông dụng, đổi UUID dài thành mã tin ngắn để mô hình ít chép sai ID, và truyền mốc thời gian tham chiếu để giải "tối mai 8h".
- `llm_client.py` gọi `qwen2.5:3b` chạy local qua Ollama (`/v1/chat/completions`, `temperature=0`, đầu ra JSON). Mô hình thuộc họ Qwen2.5 [5].
- Lớp cuối dịch mã ngắn về UUID thật rồi chạy `validate_pair`.

Bất kỳ lỗi nào trong chuỗi này, từ Ollama tắt, timeout, đến JSON hoặc ID không hợp lệ, đều ghi dòng `Hybrid LLM fallback` và chạy lại bộ luật, nên Core luôn nhận được kết quả hợp lệ.

Fallback kéo theo một ràng buộc về timeout giữa hai dịch vụ. Core chờ AI theo `AI_TIMEOUT_SECONDS`, còn AI chờ Ollama theo `OLLAMA_TIMEOUT`. Nếu Core chờ ngắn hơn hoặc bằng AI, Core sẽ bỏ cuộc đúng lúc AI sắp trả kết quả fallback. Vì vậy cấu hình `hybrid` bắt buộc `AI_TIMEOUT_SECONDS` lớn hơn `OLLAMA_TIMEOUT`.

| Biến | Dịch vụ | Mặc định (`rule`) | Khi chạy `hybrid` | Ghi chú |
| --- | --- | --- | --- | --- |
| `AI_ENGINE` | ai | `rule` | `hybrid` | Bản bảo vệ chạy `rule`, `hybrid` chỉ bật khi demo có kiểm soát |
| `OLLAMA_MODEL` | ai | `qwen2.5:3b` | `qwen2.5:3b` | Checkpoint có sẵn, chưa fine-tune |
| `OLLAMA_TIMEOUT` | ai | `60` s | `60` s | Quá ngưỡng này thì AI fallback sang `rule` |
| `AI_TIMEOUT_SECONDS` | core | `15` s | `75` s | Phải lớn hơn `OLLAMA_TIMEOUT` để còn kịp nhận kết quả fallback |

### 2.3. Chất lượng: bộ luật so với `qwen2.5:3b`

Nhóm chạy cả hai engine trên đủ 17 hội thoại và so từng trường theo fixture ([12-kiem-thu-ai-tuan-15.md](12-kiem-thu-ai-tuan-15.md), [rule-dataset.json](assets/kiem-thu-ai-tuan-15/rule-dataset.json), [ollama-dataset.json](assets/kiem-thu-ai-tuan-15/ollama-dataset.json)). Cột `#97` là lượt chạy trên CPU khi tích hợp, cột `#102` là lượt xác minh lại ở bàn giao.

| Chỉ số | `rule` | `qwen2.5:3b` (`#97`) | `qwen2.5:3b` (`#102`) |
| --- | ---: | ---: | ---: |
| Hợp lệ theo `validate_pair` | 17/17 | 17/17 | 17/17 |
| Đúng nhánh `outcome` | 17/17 | 15/17 | 15/17 |
| Khớp tuyệt đối cả 6 trường | 17/17 | 3/17 | 4/17 |
| Lỗi `startsAt` / `leadMinutes` | 0 / 0 | 1 / 1 | 0 / 1 |

Con số đáng đọc nhất là cột hợp lệ: cả ba cột đều 17/17, tức tầng `validate_pair` chặn được mọi kết quả sai cấu trúc, kể cả của một mô hình 3B chạy zero-shot. Lỗi còn lại nằm ở nội dung.

Với `AI-16` (chỉ có giờ, thiếu ngày) và `AI-17` (chỉ có ngày, thiếu giờ), mô hình tự điền phần thiếu và trả `scheduled` trong khi đáp án đúng là `needs_clarification`. Đây là kiểu lỗi nguy hiểm nhất vì tạo ra một lịch sai mà người dùng không hay biết.

`AI-13` không nhắc trước nhưng mô hình điền `leadMinutes=15`, nhiều khả năng do ví dụ trong prompt. `AI-04` lệch ngày ở lượt `#97` nhưng đúng ở lượt `#102`, cho thấy đầu ra không ổn định giữa các lần chạy.

Phần còn lại là lệch hình thức: 8 ca gom thêm tin đề xuất vào `evidenceMessageIds` (vẫn là UUID hợp lệ) và 4 ca diễn đạt `question` khác khuôn fixture.

Ca live `qwen2.5:3b` trên CPU cho thấy rủi ro cold start: ca tạo lịch chạm timeout `60.01 s` và phải fallback, ca warm mất `3.45–17.33 s` tùy lượt. Fallback khi Ollama không kết nối đạt 3/3 qua Gateway ở PR #97 và đạt ca `AI-05` qua CLI ở #102 ([gateway-fallback.txt](assets/kiem-thu-ai-tuan-15/gateway-fallback.txt)).

### 2.4. Đo thời gian xử lý bất đồng bộ của `@AI` (Issue #105, PR #125)

Phép đo này kiểm chứng trực tiếp quyết định `202 Accepted` + `Location` ở mục 2.1.

Script `benchmark_async_latency.py` đi qua Gateway, tạo phòng riêng cho từng lượt, gửi hội thoại mẫu, ghi `acceptMs` (từ lúc gửi `POST` đến khi nhận `202`), `postAcceptMs` (từ `202` đến trạng thái kết thúc) và `totalMs` (tổng hai phần), đồng thời đọc log container AI để phát hiện fallback.

Số liệu chính thức chạy ngày 13/12/2026 trên bản ứng viên `5c37de3`, stack Compose project `ss103`, máy i7-11850H, RAM 15.3 GB, Ollama 0.40.22 chạy `qwen2.5:3b` trên GPU (2.2 GB VRAM). Mã nguồn chạy của Core, AI, Gateway và `compose.yaml` trên nhánh đo không khác `5c37de3`, chỉ thêm file benchmark.

Chi tiết và log thô nằm ở [13-do-thoi-gian-xu-ly-ai-tuan-15.md](13-do-thoi-gian-xu-ly-ai-tuan-15.md).

Mỗi lượt gồm ba hội thoại mẫu: `resolved` (kỳ vọng `scheduled`), `clarify` (`needs_clarification`) và `no_action`. Ba pha đo tổng cộng 27 lượt.

| Pha | Số lượt | `acceptMs` (min / avg / p95 / max) | `totalMs` (min / avg / p95 / max) | `completed` / `failed` / `timeout` | Fallback |
| --- | ---: | --- | --- | --- | --- |
| `rule` | 15 | 17.13 / 25.33 / 38.73 / 38.84 | 58.08 / 168.69 / 195.36 / 205.78 | 15 / 0 / 0 | Không |
| `hybrid cold` | 3 | 19.06 / 22.78 / 26.34 / 26.77 | 1223.26 / 33292.98 / 58132.33 / 60333.45 | 3 / 0 / 0 | Có, 1 lượt |
| `hybrid warm` | 9 | 18.22 / 20.69 / 27.27 / 32.21 | 1183.56 / 1909.73 / 2944.76 / 3030.31 | 9 / 0 / 0 | Không |

Đơn vị là ms, cả 27 lượt khớp `outcome` kỳ vọng. Dữ liệu cho thấy `acceptMs` không phụ thuộc vào AI: nó nằm trong khoảng 17–39 ms ở cả ba pha, kể cả khi lượt `hybrid cold` đầu tiên chờ hơn một phút. Đây chính là lợi ích của việc ghi hàng đợi rồi trả `202` ngay, và nó đúng với cách người dùng cảm nhận: nút gửi phản hồi tức thì, phần chờ nằm ở màn hình trạng thái.

Pha `hybrid cold` là điểm đáng chú ý nhất của lượt đo chính thức, vì nó khác bản nháp ghi ở commit `90f647f` (đo trên `a1d6b9b`, trước khi chốt số liệu chính thức ở PR #125), khi ấy lượt đầu chỉ mất 13.58 s và không fallback. Lần này lượt `resolved` mất 60.33 s, đúng bằng `OLLAMA_TIMEOUT=60`, và log AI ghi `Hybrid LLM fallback: LLMClientError`.

Bộ luật trả lời thay, nên run vẫn `completed` với `outcome=scheduled`, và nhờ `AI_TIMEOUT_SECONDS=75` Core chờ đủ lâu để nhận kết quả đó.

Lượt `clarify` ngay sau đó mất 38.32 s mà log không có thêm fallback, khả năng cao là yêu cầu này đợi model nạp xong, nhưng phép đo không tách riêng được nguyên nhân nên báo cáo chỉ ghi đây là suy luận. Từ lượt thứ ba model đã sẵn sàng và `no_action` còn 1.22 s.

Khi model đã nằm trong GPU, `hybrid` có `totalMs` trung bình 1909.73 ms, chậm hơn `rule` khoảng 11 lần. Theo trade-off này, bản bảo vệ giữ `AI_ENGINE=rule` (trung bình 168.69 ms, 17/17 tất định, không có nguy cơ tự bịa ngày giờ), còn `hybrid` dành cho demo có kiểm soát với bước warm-up trước.

Cỡ mẫu cũng cần nhìn đúng: pha cold chỉ có một lượt cho mỗi kịch bản, nên p95 của pha này gần như trùng giá trị lớn nhất và không nên dùng như một phân phối.

Mốc kiểm thử AI trong Tuần 15 gồm hai phần. Pytest hồi quy ở chế độ `rule` đạt 170 test và bỏ qua 3 ca live Ollama, cả ở lượt tích hợp PR #97 lẫn lượt xác minh #102 ([pytest-ai.txt](assets/kiem-thu-ai-tuan-15/pytest-ai.txt)). Unit test của script đo #105 chạy với mock HTTP server đạt 3/3 (`3 passed in 1.96s`, mục 6 của [13-do-thoi-gian-xu-ly-ai-tuan-15.md](13-do-thoi-gian-xu-ly-ai-tuan-15.md)).

---

## 3. API, lưu trữ, bảo mật và vòng đời API

TV1 phụ trách các mục 3.1 đến 3.4. Mục 3.5 (#108, PR #126) do TV2 khởi tạo (`4fea110`) và TV4 xác minh độc lập (`65feb9c`, `a6724d9`).

### 3.1. Hợp đồng, lưu trữ và chống trùng

Nhóm làm theo Design-First. Bảng nghiệp vụ [03-api-contract.md](03-api-contract.md) và đặc tả máy đọc [openapi.yaml](api/openapi.yaml) được viết trước, rồi Core nạp thẳng `openapi.yaml` (OpenAPI 3.1.1 [2]) để phục vụ `/openapi.json` và `/docs`.

Hai bản được đối chiếu bằng `tests/check_live_contract.py`, script này so method, path, status, tham số, header và schema của từng thao tác live với đặc tả. Ở Tuần 14, ma trận [10-ma-tran-api-tuan-14.md](10-ma-tran-api-tuan-14.md) chạy 17 thao tác MVP, trong đó Swagger UI thực thi đăng nhập và ca thiếu token trên Chrome.

Resource Model của hệ thống đi theo chuỗi `Message → AnalysisRun → Reminder → Delivery`, và Core DB lưu ba mắt xích đầu. Riêng `analysis_runs` có ba lớp chống trùng, mỗi lớp xử lý một kiểu lỗi khác nhau ([07-luu-tru-core-tuan-14.md](07-luu-tru-core-tuan-14.md), [08-tiep-nhan-phan-tich-core-tuan-14.md](08-tiep-nhan-phan-tich-core-tuan-14.md)):

- Chặn client gửi lại: ràng buộc `UNIQUE(requested_by, group_id, idempotency_key)` cùng `INSERT ... ON CONFLICT DO NOTHING`, và so sánh payload đã chuẩn hóa. Cùng payload thì trả lại run cũ với `202`, khác payload thì trả `409 CONFLICT`.
- Chặn hai worker nhận cùng một việc: hàng đợi PostgreSQL dùng `FOR UPDATE SKIP LOCKED` với lease gồm `claim_token`, `claim_expires_at` và `attempt_count`, nên run không mất khi Core khởi động lại.
- Chặn tác dụng phụ trùng: trước khi ghi lịch, Core khóa hàng run bằng `SELECT ... FOR UPDATE` và kiểm tra `claim_token` làm fencing token. Ràng buộc `reminders.analysis_run_id UNIQUE` bảo đảm mỗi run có tối đa một lịch.

Việc đặt cả ba lớp ở tầng dữ liệu có lý do: nếu chỉ kiểm tra trong code ứng dụng, hai tiến trình chạy đồng thời vẫn có thể cùng vượt qua bước kiểm tra.

Đổi và hủy lịch dùng khóa lạc quan. Client gửi `If-Match` với ETag dạng `"v1"`, thiếu header trả `428`, sai phiên bản trả `412 VERSION_MISMATCH`. Mọi lỗi đều theo schema `{code, message, requestId}` và `requestId` khớp log của Core. Kết quả kiểm thử Core đã ghi nhận: C01 đạt 26 test trên PostgreSQL 16.15, chuỗi checkpoint C02–C07 đạt 68 test ([11-bao-cao-kiem-thu-tuan-14.md](11-bao-cao-kiem-thu-tuan-14.md)).

### 3.2. Bản ứng viên `5c37de3` (Issue #103)

TV1 chọn `5c37de3` vì mốc này chứa cả ba PR cần cho buổi bảo vệ: Core gọi AI (#97), giao diện mới và lịch (#117) và bàn giao AI (#118). Mốc đề xuất trước đó là `75f177a` chưa có giao diện mới. Lượt kiểm tra ngày 13/12/2026 chạy 5 bài qua Gateway với `AI_ENGINE=rule`, và cả 5 đạt ([ss103-5c37de3.txt](assets/ban-ung-vien-tuan-15/ss103-5c37de3.txt)).

| Bài kiểm tra | Kết quả |
| --- | --- |
| `smoke_core` | Đạt đăng nhập, phiên, thành viên, chat, phân trang và Swagger |
| `smoke_user_calendar` | Đạt tạo, sửa, xóa và quyền riêng tư của lịch cá nhân |
| `smoke_analysis_outcomes` | Cả 3 outcome `completed` và khớp dữ liệu PostgreSQL |
| `check_live_contract` | 23 thao tác live khớp OpenAPI |
| `test:live:w14` | Ba phiên qua proxy Web và Gateway thật, các mã `401`, `403`, `409`, `412`, `428` đúng kỳ vọng |

Phạm vi lượt này có giới hạn rõ: chạy bằng `rule`, chưa đo tải, chưa chạy Qwen, chưa thao tác bằng trình duyệt và chưa gửi Telegram thật. Phần hồi quy trọn bộ và việc gắn tag thuộc #109 và #110.

### 3.3. Rà soát bảo mật (Issue #106)

Rà soát chạy trên cùng `5c37de3`, tập trung vào Core và Gateway ([15-ra-soat-bao-mat-tuan-15.md](15-ra-soat-bao-mat-tuan-15.md)). Phần này trình bày theo mô hình mối đe dọa ngắn: ranh giới tin cậy, kiểm soát đã xác minh và rủi ro tồn dư.

#### Ranh giới tin cậy

- Trình duyệt là bên không được tin cậy. Mọi quyền và dữ liệu client gửi lên đều được Core kiểm tra lại. Access token nằm trong `sessionStorage`, refresh token nằm trong cookie `HttpOnly`.
- Gateway Nginx là điểm vào duy nhất từ bên ngoài và chuyển tiếp mọi yêu cầu tới Core.
- Mạng nội bộ Compose chứa Core DB, Redis, AI Service và Notification. Các dịch vụ này không mở qua Gateway công khai, và `AI_API_KEY` để trống trong cấu hình demo.

#### Kiểm soát đã xác minh

Kịch bản demo dùng một lịch hoạt động lúc `09:00 UTC` ở phiên bản 1 và gửi cùng một `PATCH` với bốn danh tính khác nhau:

- Không có phiên bị `401 UNAUTHENTICATED`.
- `member` bị `403 FORBIDDEN`.
- `owner` gửi `startsAt` thiếu múi giờ bị `422 VALIDATION_ERROR`.
- `owner` gửi yêu cầu hợp lệ nhận `200` với `ETag: "v2"`.

Sau mỗi ca bị từ chối, script đọc lại toàn bộ bản ghi lịch qua API và xác nhận nó vẫn là `09:00 UTC`, `active`, phiên bản 1, nên việc từ chối không để lại thay đổi nào. Ba `requestId` từ Gateway khớp log Core, và `smoke_core --include-week14` chạy lại vẫn đạt ([gateway-permissions.json](assets/kiem-thu-tuan-15/issue-106/gateway-permissions.json), [core-denials.txt](assets/kiem-thu-tuan-15/issue-106/core-denials.txt)).

#### Rủi ro tồn dư

Báo cáo #106 chỉ ra bốn nhóm rủi ro mà bản ứng viên chưa xử lý. Hai nhóm đầu tương ứng Unrestricted Resource Consumption và Security Misconfiguration trong OWASP API Security Top 10 [3].

- Thiếu rate limiting ở Gateway. Đăng nhập và phân tích AI đều tốn tài nguyên và hiện không có trần tần suất, đây là điểm quan trọng nhất cho vận hành.
- Thiếu HTTPS và cờ `Secure`. Cookie refresh có `HttpOnly` và `SameSite=Lax`, nhưng demo chạy HTTP loopback, nên khi triển khai ra ngoài máy phải bật HTTPS và `COOKIE_SECURE=true`.
- Lưu access token ở `sessionStorage`. JavaScript cùng origin đọc được token này, nên cần thêm CSP.
- Log Nginx thiếu `requestId`. Access log chưa mang `requestId` của Core nên khó nối log hai tầng.

### 3.4. Kịch bản chuyển API v1 sang v2 (Issue #107)

Bài toán được chọn có thật: đổi tên `startsAt` thành `startTime` trong danh sách lịch phòng. Đổi ngay trên v1 sẽ vi phạm OpenAPI (schema đang `additionalProperties: false`), và tệ hơn, Web hiện tại sẽ hỏng dù HTTP vẫn trả `200`.

`normalizeReminder` đọc `data.startsAt`, không thấy thì ném `ApiRequestError` với `status=502` và `code=INVALID_RESPONSE`, và mã `502` này do Web tự tạo sau khi đã đọc JSON. Lỗi này khó thấy nhất ở phía Gateway, vì log Nginx chỉ ghi `200` ([14-chuyen-doi-api-v1-v2.md](14-chuyen-doi-api-v1-v2.md)).

Phương án nhóm đề xuất là mở `GET /api/v2/groups/{groupId}/reminders` song song với v1, định nghĩa riêng `ReminderPageV2` và `ReminderV2`, giữ nguyên `POST`, `PATCH` và dữ liệu lưu trong Core.

Web chọn phiên bản bằng một cờ cấu hình chỉ cho `listReminders`, đọc `startTime` ở trang v2 rồi chuyển sang `startsAt` trước khi gọi `normalizeReminder`, và bỏ cursor cũ mỗi khi đổi phiên bản.

Bài minh họa `tests/check_api_versioning.mjs` chạy sáu ca ngoại tuyến và cả sáu đạt ([compatibility-results.txt](assets/api-versioning/compatibility-results.txt)).

Trong đó ca 02 xác nhận lỗi `502 INVALID_RESPONSE` tái hiện được, ca 04 xác nhận Web có bước chuyển đổi đọc đúng v2 và giữ cursor, ca 05 xác nhận quay về v1 cho cùng nội dung, ID và `version`.

Phạm vi cần nói rõ: repo vẫn chỉ phục vụ v1, mẫu v2 và hàm chuyển đổi chỉ tồn tại trong bài minh họa, và chưa có lượt chạy v2 qua Gateway hay trên trình duyệt.

Kế hoạch phát hành đi qua năm bước: chuẩn bị, chạy song song, theo dõi, xử lý sự cố và ngừng hỗ trợ. Điều kiện gỡ v1 là hết hạn thông báo, các bên đã xác nhận chuyển đổi và không còn lưu lượng v1 hợp lệ. Theo dõi phải đặt ở hai nơi, p95 và tỷ lệ 5xx theo đường dẫn ở Gateway, `INVALID_RESPONSE` ở Web, vì như ca 02 cho thấy một nơi riêng lẻ có thể không thấy lỗi.

### 3.5. Quickstart và tài liệu API (Issue #108)

[15-quickstart-api.md](15-quickstart-api.md) dẫn người mới đi trọn một luồng từ khởi động bản ứng viên, xác thực, gửi hội thoại `@AI`, theo `Location` đến đọc lịch nhắc, kèm các ví dụ copy-paste cho PowerShell và Swagger UI.

Tài liệu ghi khớp 31/31 thao tác (27 live và 4 Admin) với OpenAPI trên nhánh hiện tại và 23/23 thao tác live trên `5c37de3`, đồng thời có script `tests/check_api_docs_examples.py`. TV2 viết bản đầu ở `4fea110`, TV4 hoàn thiện luồng copy-paste đến reminder v2 (`65feb9c`) và ghi lại lượt xác minh độc lập qua Gateway (`a6724d9`), tất cả hợp nhất qua PR #126.

`[CHỜ BỔ SUNG TỪ #110]` Tag phát hành và ghi chú release cuối kỳ.

---

## 4. Giao diện Web (TV2)

Web được kiểm thử ở ba tầng ([08-kiem-thu-web-tuan-14.md](08-kiem-thu-web-tuan-14.md)). Tầng một là unit test client và component trên Vitest với jsdom. Tầng hai diễn tập UI toàn màn hình bằng React Testing Library với Core mô phỏng theo OpenAPI. Tầng ba chạy hành trình thật qua Vite proxy, Gateway, Core, AI và PostgreSQL.

Hành trình `W05-01` đến `W05-09` đi qua ba phiên độc lập `owner`, `member` và `outsider`: đăng nhập, tạo và tham gia phòng, gửi hội thoại chốt giờ, kích hoạt `@AI`, theo dõi trạng thái bằng `Location`, hiển thị thẻ lịch và tin căn cứ, đổi giờ từ v1 sang v2, hủy ở v3, nhánh hỏi lại và chặn `outsider` bằng `403`.

Kết quả Tuần 14 là 59/59 test Vitest trên 10 tệp và 2/2 lượt live. Hai lỗi hồi quy đáng nhớ đều do tầng tích hợp bộc lộ. Ở PR #84, phản hồi `GET` v1 đến muộn sau `PATCH` v2 làm màn hình quay về giờ cũ, nên Web phải giữ phiên bản mới nhất và có test riêng `reminder-version-races.test.jsx`.

Ở PR #85, Core trả `03:00 UTC` cho cùng thời điểm `10:00 UTC+07` khiến phép so chuỗi giờ báo sai, nên Web chuyển sang so theo thời điểm và yêu cầu offset rõ ràng ([11-bao-cao-kiem-thu-tuan-14.md](11-bao-cao-kiem-thu-tuan-14.md)).

Tuần 15 có ba thay đổi lớn ở Web:

- PR #117 làm lại giao diện (`AuthScreen`, `RoomSidebar`, `ChatPanel`, `RemindersPanel`, `MembersPanel`) và thêm màn Lịch cá nhân với `UserCalendarPanel`, `CalendarManualForm`, `CalendarAiFromChatPanel` và `useUserCalendar`. Commit `312426a` sửa cơ chế phục hồi polling theo phiên.
- PR #119 gộp nhánh redesign vào `main`.
- PR #120 thêm quản lý thành viên phòng (đổi tên, rời phòng, xóa thành viên, chuyển chủ phòng, tự xóa phòng khi còn 1 người), kèm `room-member-management.test.jsx` ở Web và `test_room_membership_management.py` ở Core. Commit `a1a0a20` sau đó sửa các race về tư cách thành viên khi xóa phòng, trong luồng Telegram và ở Web.

Số lượng test Web sau các PR trên chưa được chạy lại thành một bản tổng hợp, nên báo cáo không nêu con số mới thay cho 59/59 của Tuần 14. Phần hành trình ba phiên bằng trình duyệt thật cũng chưa có ảnh chụp.

`[CHỜ BỔ SUNG TỪ #109]` Kết quả Vitest, `npm run build` và lượt live trên bản ứng viên cuối kỳ, gồm cả `user-calendar.test.jsx` và `room-member-management.test.jsx`.

`[CHỜ BỔ SUNG TỪ #116]` Bộ ảnh hoặc clip hành trình Web ba phiên (`owner`, `member`, `outsider`) và màn Lịch cá nhân.

---

## 5. Kiểm thử, hiệu năng và Notification (TV4)

### 5.1. Notification Service

Notification làm việc theo sự kiện. Core phát `ReminderEvent` sau khi lưu lịch, theo hợp đồng ở [REMINDER_EVENT_CONTRACT.md](../services/notification/REMINDER_EVENT_CONTRACT.md) với ba loại tạo, đổi và hủy.

Worker lưu `deliveries` theo khóa `(reminderId, version, userId)`, áp dụng sự kiện đúng thứ tự phiên bản và hủy lượt gửi của phiên bản cũ, nên một lịch đổi giờ không còn nhắc theo giờ cũ. Người nhận chưa liên kết Telegram bị bỏ qua có ghi trạng thái `skipped`, còn lỗi tạm thời như HTTP `429` được thử lại có giới hạn.

Bộ `unittest` kèm PostgreSQL đạt 34/34 ở PR #98 (`#66`–`#70`), và Tuần 13 có hai lượt gửi thử Telegram thật được Telegram Bot API chấp nhận (`#30`).

Tích hợp qua Gateway (N06, PR #99) truy vết một luồng dài: `triggerMessageId → runId → reminderId → eventId → delivery`. Kịch bản `smoke_notification_w14.mjs` chạy 2/2 lượt đạt trên Docker.

Ở mỗi lượt, v1 ghi 1 lượt `sent` (người đã liên kết) và 1 `skipped` (người chưa liên kết), sau khi đổi giờ sang v2 rồi hủy ở v3 thì hai lượt v2 chuyển `cancelled`.

Các ca từ chối `401`, `403`, `409`, `412`, `428` và `422` đều đúng mã và có `requestId` ([09-kiem-thu-tich-hop-gateway-tuan-14.md](09-kiem-thu-tich-hop-gateway-tuan-14.md)). Báo cáo Tuần 14 ghi thẳng một điều còn thiếu: chưa có ảnh nhận tin Telegram kèm đối soát DB cho trường hợp lịch tự đến hạn, vì N06 dùng bot mô phỏng.

### 5.2. Đo tải API danh sách lịch qua Gateway (Issue #104, PR #121)

Workload là `GET /api/v1/groups/{groupId}/reminders?status=active&limit=20` qua Nginx Gateway. Script `benchmark_gateway_reminders.py` tạo một phòng mới với 50 lịch hoạt động, rồi chạy tuần tự 1, 5 và 15 client đồng thời.

Mỗi mức làm nóng 5 giây rồi đo 15 giây với timeout 5 giây, và một phản hồi chỉ được tính là đạt khi trả `200`, đủ 20 lịch và có cursor trang sau.

Lượt thử đầu chạy trên `a1d6b9b`, lượt chính thức chạy ngày 13/12/2026 trên `5c37de3` với cùng script và cùng ba mức tải ([issue-104/README.md](assets/kiem-thu-tuan-15/issue-104/README.md)).

| Client | Mốc | Yêu cầu | p50 (ms) | p95 (ms) | Throughput (req/s) | Lỗi |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | `5c37de3` | 202 | 61.340 | 136.781 | 13.462 | 0% |
| 5 | `5c37de3` | 514 | 137.680 | 227.457 | 34.066 | 0% |
| 15 | `5c37de3` | 552 | 375.388 | 676.095 | 36.094 | 0% |
| 1 | `a1d6b9b` (thử) | 276 | 49.228 | 84.059 | 18.359 | 0% |
| 5 | `a1d6b9b` (thử) | 697 | 103.032 | 151.486 | 46.344 | 0% |
| 15 | `a1d6b9b` (thử) | 836 | 264.649 | 346.641 | 55.181 | 0% |

Cả hai lượt đều không có lỗi ở bất kỳ mức nào, nên Gateway và Core giữ đúng chức năng dưới 15 client. Điểm đáng bàn là hình dạng đường cong. Trên bản ứng viên, từ 5 lên 15 client throughput chỉ tăng từ 34.066 lên 36.094 req/s (khoảng 6%) trong khi p95 tăng từ 227.457 lên 676.095 ms, gần 3 lần.

Throughput gần như phẳng còn độ trễ tăng gần tuyến tính theo số client là dấu hiệu một tài nguyên dùng chung đã bão hòa, và các request chỉ xếp hàng chờ nhau.

Nhóm nghi ngờ đường mở kết nối PostgreSQL, vì Core mở kết nối DB trong dependency của mỗi request ([database.py](../services/core/app/database.py)), nhưng chưa đo riêng thời gian mở kết nối nên đây vẫn là giả thuyết.

Bước kế tiếp hợp lý là đo phần này, và nếu nó chiếm tỷ trọng lớn thì thử connection pool rồi chạy lại cùng workload.

Lượt ứng viên có throughput thấp hơn lượt thử ở cả ba mức, dù hai SHA dùng cùng mã Core, Gateway và Compose trên đường đo. Báo cáo #104 không kết luận hồi quy, vì cả hai lượt chạy trên máy phát triển có tải nền chưa cô lập. Số đo của #104 cũng không so trực tiếp được với #105: tải ở #104 là 1–15 client đọc liên tục, còn #105 đo từng lượt phân tích tuần tự.

### 5.3. Đối chiếu hai bộ số đo hiệu năng

Hai phép đo cho thấy hai nơi khác nhau có thể nghẽn. Ở luồng `@AI`, `acceptMs` ổn định 17–39 ms nên đường tiếp nhận chạy ổn, và độ trễ lớn nằm ở bước suy luận của mô hình, nơi polling giúp người dùng không bị chặn.

Ở luồng đọc lịch, độ trễ tăng theo số client và nghẽn nằm trong Core hoặc DB, nơi người dùng chờ trực tiếp vì đây là request đồng bộ. Vì vậy bước tối ưu tiếp theo nên nhắm vào đường đọc đồng bộ ở Core.

### 5.4. Đe dọa tính hợp lệ (Threats to Validity)

Các số đo ở mục 2.4 và 5.2 cần đọc cùng những giới hạn dưới đây.

Tính hợp lệ nội tại:

- Cả hai bộ số đo chạy trên một máy phát triển có tải nền chưa cô lập. Trình đo, Docker và các container khác dùng chung máy, nên chỉ so sánh được các mức trong cùng một lượt đo.
- Pha `hybrid cold` có cỡ mẫu rất nhỏ, 1 lượt cho mỗi kịch bản và 3 lượt tổng cộng. Với cỡ mẫu này p95 gần như trùng giá trị lớn nhất, và con số 60.33 s là một quan sát chứ chưa phải một phân phối.

Tính hợp lệ ngoại suy:

- Tập 17 hội thoại mẫu do chính nhóm biên soạn, nên kết quả 17/17 của `rule` chưa nói được gì về hội thoại tự do của người dùng ngoài nhóm.
- Phép đo #105 chỉ dùng 3 hội thoại mẫu và một máy có GPU. Kết quả cold start và warm trên máy chỉ có CPU khác hẳn, như lượt PR #97 ở mục 2.3.

Tính hợp lệ đo lường:

- Chu kỳ poll 0.1 s (`rule`) và 0.2 s (`hybrid`) cộng thêm sai số tối đa bằng một chu kỳ vào `postAcceptMs` và `totalMs`.
- `acceptMs` tính trên kết nối loopback, nên không gồm độ trễ mạng thật giữa client và Gateway.

### 5.5. Hạng mục chờ bổ sung

`[CHỜ BỔ SUNG TỪ #109]` Kết quả chạy hồi quy toàn luồng trên bản ứng viên cuối kỳ.

`[CHỜ BỔ SUNG TỪ #115]` Bằng chứng gửi nhắc tự động qua Telegram thật khi lịch đến hạn: giờ dự kiến, giờ nhận thực tế, đối soát `deliveries` trong DB và ảnh đã che thông tin nhạy cảm.

---

## 6. Vòng đời API

Quy trình đi theo bốn giai đoạn. Tuần 12–13 đóng băng hợp đồng: bảng nghiệp vụ và OpenAPI viết đồng thời, tiền tố `/api/v1`, schema lỗi chung `{code, message, requestId}`, phân trang cursor, và ba cơ chế điều kiện là `Idempotency-Key`, `If-Match` và `ETag`.

Tuần 13–14 phát triển song song nhờ ranh giới bằng dữ liệu mẫu: hội thoại mẫu trong [05-trien-khai-song-song.md](05-trien-khai-song-song.md), `schemas.py` giữa Core và AI, và hợp đồng `ReminderEvent` giữa Core và Notification. Nhờ đó Web, AI và Notification không phải chờ Core hoàn tất.

Cuối Tuần 14 là kiểm định hợp đồng live bằng `check_live_contract.py` và Swagger UI.

Tuần 15 là lần thử tiến hóa hợp đồng có kiểm soát. Khi thêm lịch cá nhân, `POST /groups/{groupId}/reminders` và các thao tác quản lý thành viên, nhóm cập nhật cùng lúc `03-api-contract.md`, `openapi.yaml`, `check_live_contract.py` và bộ test, giữ nguyên 17 thao tác gốc.

Số thao tác tăng từ 17 lên 23 rồi 27 mà không thao tác cũ nào đổi hình dạng. Chỉ khi một thay đổi phá vỡ tương thích, như `startsAt` thành `startTime`, nhóm mới cần v2 theo kịch bản ở mục 3.4. Phần còn thiếu của vòng đời là bước phát hành: tag và ghi chú release thuộc #110.

---

## 7. Hạn chế, bài học và hướng phát triển

### 7.1. Hạn chế

Bộ luật `rule` đạt 17/17 trên tập mẫu nhưng tập mẫu do chính nhóm viết, nên con số này chỉ cho biết độ khớp với những tình huống nhóm đã nghĩ tới, còn độ phủ ngoài thực tế chưa được đo. Các giới hạn đã ghi nhận:

- Ngày giờ tương đối như "tối mai" hay "thứ 6 tuần sau" (`L-01`).
- Tiếng Việt không dấu và teencode mạnh (`L-02`).
- Hội thoại thiếu năm (`L-03`).
- Tiêu đề lịch mới chỉ có hai nhãn cố định (`L-04`).

`qwen2.5:3b` xử lý được một phần các ca này nhưng tự điền ngày giờ còn thiếu ở `AI-16` và `AI-17`, và cold start có thể kéo dài tới mức chạm timeout 60 giây như lượt đo #105.

Ở phía vận hành, báo cáo #106 liệt kê những việc bản ứng viên chưa có:

- Chưa có rate limiting ở Gateway.
- Cookie chưa bật `Secure` vì demo dùng HTTP.
- Access token nằm trong `sessionStorage`.
- Log Gateway chưa mang `requestId`.

Số đo #104 cho thấy độ trễ đọc lịch tăng theo số client, với giả thuyết về kết nối DB chưa được kiểm chứng. Các số đo hiệu năng đều lấy trên một máy phát triển có tải nền, nên chỉ so sánh trong cùng lượt đo.

Bốn việc kiểm chứng còn mở:

- Telegram thật khi lịch đến hạn (#115).
- Hồi quy trọn bộ trên bản cuối (#109).
- Hành trình Web ba phiên bằng trình duyệt (#116).
- Gắn tag phát hành (#110).

Các use case Admin, đa ngôn ngữ và kênh thông báo khác nằm ngoài MVP và không được triển khai.

### 7.2. Bài học kinh nghiệm

Kiểm tra hợp đồng ở hai biên cho kết quả rõ nhất. Tại biên Core và AI, `extra="forbid"` cùng `validate_pair` biến một mô hình không đáng tin thành một thành phần có thể chấp nhận được, vì kết quả sai cấu trúc bị chặn trước khi chạm vào DB. Tại biên Gateway và Core, `check_live_contract.py` bắt các sai lệch mà test đơn vị không thấy, ví dụ lệch múi giờ ở PR #85 hay cursor ở PR #93.

Đặt tính đúng đắn ở tầng dữ liệu rẻ hơn đặt ở tầng ứng dụng. Ba lớp chống trùng trong PostgreSQL chạy đúng cả khi người dùng bấm hai lần, mạng retry hoặc Core khởi động lại giữa chừng, điều mà kiểm tra trong code khó bảo đảm khi có nhiều tiến trình.

Đo trên dữ liệu thật đổi được quyết định. Bản nháp #105 ghi ở commit `90f647f` (đo trên `a1d6b9b`) cho cold start 13.58 s và không fallback, còn lượt chính thức trên `5c37de3` chạm 60.33 s và phải fallback. Nếu nhóm dừng ở bản nháp, khuyến nghị "nạp sẵn model trước demo" sẽ được viết nhẹ hơn thực tế. Khoảng chênh giữa hai lượt cũng cho thấy một phép đo cold start đơn lẻ không đủ để hứa một con số.

Một bài học về quy trình: phần lớn lỗi tích hợp trong Tuần 14–15 (PR #84, #85, #120) là race condition và lệch định dạng chỉ xuất hiện khi chạy cả stack. Các bài kiểm thử qua Gateway nên được chạy sớm hơn, ngay khi từng dịch vụ xong, chứ không để dồn về cuối tuần.

### 7.3. Hướng phát triển

Hướng có giá trị nhất là fine-tune LoRA tiếng Việt cho Qwen2.5. Hai nhóm lỗi đã đo của bản zero-shot, tự điền ngày giờ khi thiếu dữ kiện (`AI-16`, `AI-17`) và `leadMinutes` ảo (`AI-13`), đều là lỗi hành vi mà dữ liệu huấn luyện đúng chủ đề có thể sửa. Các bước đề xuất:

- Mở rộng tập dữ liệu. Hiện chỉ có 17 hội thoại, quá ít để huấn luyện và vừa đủ để làm tập đánh giá. Cần thêm hội thoại gán nhãn với ngày tương đối, tiếng Việt không dấu, nhiều lượt đổi ý và phản đối, tin ngoài lề, và đặc biệt là các ca cố ý thiếu ngày hoặc thiếu giờ để mô hình học cách hỏi lại khi thiếu dữ kiện.
- Huấn luyện adapter LoRA cho Qwen2.5 3B hoặc 7B với đầu ra ép theo `AnalyzeResult`, chia tập train, validation và test tách biệt, và so ba cấu hình `rule`, Qwen gốc, Qwen LoRA trên cùng bộ test.
- Đặt trước tiêu chí thành công: không còn ca tự điền dữ kiện thiếu, và `totalMs` warm không tệ hơn mức 1909.73 ms đã đo.

Ở tầng API, có ba việc sát nhất:

- Đo thời gian mở kết nối DB để kiểm chứng giả thuyết ở mục 5.2, và nếu đúng thì dùng connection pool.
- Thêm rate limiting cho đăng nhập và phân tích AI tại Gateway (trả `429`) với ngưỡng chọn từ số đo tải.
- Hiện thực hóa v2 của danh sách lịch theo kịch bản #107 qua Gateway, có theo dõi `INVALID_RESPONSE` ở Web.

Ở mức sản phẩm, nhóm có thể:

- Thêm kênh thông báo khác trên cùng kiến trúc `ReminderEvent`.
- Thay polling `Location` bằng Server-Sent Events.
- Dùng log có cấu trúc gắn `requestId` xuyên Gateway, Core, AI, Notification, kèm dashboard theo dõi tỷ lệ fallback AI và tỷ lệ gửi Telegram thành công.

---

## 8. Bảng đóng góp cá nhân

Bảng đối chiếu từ `git log origin/main` (tên tác giả commit) và các PR đã merge. Cột Đóng góp ghi mã Issue, PR và commit theo từng tuần, cột Bằng chứng dẫn tới tài liệu và log trong repo. Link PR có dạng `https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/pull/<số>`, link commit có dạng `.../commit/<sha>`. `TKNwork` là tài khoản của TV4 đồng thời là chủ repository: TV4 thực hiện merge hầu hết PR và là tác giả của các commit tích hợp, sửa lỗi sau review.

| Thành viên | Vai trò | Đóng góp đã merge trên `main` | Bằng chứng |
| --- | --- | --- | --- |
| TV1 (Đặng Trần Tiến) | Core, CSDL, hợp đồng API, bản ứng viên | Tuần 13: 8 endpoint nền tảng (`#14`–`#21`, commit `6c74a64` đến `e2ae9b2`, PR #35, #44). Tuần 14: lưu trữ run và lịch (`#46`, `192ec5f`, PR #87), tiếp nhận phân tích và chống trùng (`#47`, `1fcaee7`), gọi AI (`#48`, `c79a0ed`), lọc và phân trang (`#49`, PR #90), đổi và hủy bằng `If-Match` (`#50`, `c0cad0b`), phát sự kiện (`#51`, PR #92), đối chiếu Swagger live (`#52`, PR #93). Tuần 15: chốt bản ứng viên `5c37de3` (#103, `6c5e23b`, PR #122), kịch bản v1 sang v2 (#107, `69feb78`, PR #123), rà soát bảo mật (#106, `21dfab6`, PR #127). `[CHỜ BỔ SUNG TỪ #110]` tag phát hành | [07-luu-tru-core-tuan-14.md](07-luu-tru-core-tuan-14.md), [10-ma-tran-api-tuan-14.md](10-ma-tran-api-tuan-14.md), [13-ban-ung-vien-tuan-15.md](13-ban-ung-vien-tuan-15.md), [14-chuyen-doi-api-v1-v2.md](14-chuyen-doi-api-v1-v2.md), [15-ra-soat-bao-mat-tuan-15.md](15-ra-soat-bao-mat-tuan-15.md) |
| TV2 (DungHz) | Web React | Tuần 13: đăng nhập, phòng chat, thêm thành viên (`edc1ae4`, PR #42). Tuần 14: kích hoạt `@AI` (`#54`, `3a989fd`, PR #74), poll `Location` (`#55`, `4d37c05`, PR #81), thẻ lịch (`#56`, `952ae03`, PR #82), đổi và hủy (`#57`, `1a2838b`, PR #84), hành trình ba vai trò (`#58`, `9b453d3`, PR #85). Tuần 15: giao diện mới và lịch cá nhân (`4768370`, `3b854c6`, PR #117, #119), quản lý thành viên phòng (`59098e7`, PR #120), quickstart và tài liệu OpenAPI (#108, `4fea110`, PR #126). `[CHỜ BỔ SUNG TỪ #116]` hành trình Web ba phiên | [08-kiem-thu-web-tuan-14.md](08-kiem-thu-web-tuan-14.md), [15-quickstart-api.md](15-quickstart-api.md) |
| TV3 (MinhTuan) | AI Service, đo độ trễ, báo cáo cuối kỳ | Tuần 13: schema Core–AI (`#26`, `8ed8d98`, PR #36), hội thoại đã chốt (`#27`, `725bf69`, PR #37), cần hỏi lại (`#28`, `466dd74`, PR #38). Tuần 14: tập 17 hội thoại (`562d1fd`, PR #75), giữ chi tiết khi đổi giờ (`6a9af70`, PR #76), luật hỏi lại và `no_action` (`ee3b340`, PR #77), test hợp đồng (`17d1bd7`, PR #78), script đánh giá (`7062863`, PR #79), kiến trúc AI (`99f3cbe`, PR #80). Tuần 15: Hybrid `qwen2.5:3b` có fallback (`38f5702`, PR #97), bàn giao (#102, `f8119a2`, PR #118), đo độ trễ bất đồng bộ 3 pha (#105, `90f647f`, `7462d7b`, PR #125), báo cáo này (#111) | [12-kiem-thu-ai-tuan-15.md](12-kiem-thu-ai-tuan-15.md), [13-do-thoi-gian-xu-ly-ai-tuan-15.md](13-do-thoi-gian-xu-ly-ai-tuan-15.md), [05-trien-khai-song-song.md](05-trien-khai-song-song.md) |
| TV4 (TKNwork) | Notification, kiểm thử tích hợp, review và merge | Tuần 13: liên kết Telegram (`1bdeef2`, PR #39), gửi thử (`9f6e836`, PR #40), hợp đồng sự kiện (`a856ae9`, PR #43), mở rộng smoke Core (`b762991`, PR #45). Tuần 14: Notification N01–N05 (`023fc0e`, `a353810`, `ff64555`, `4768ec0`, `8e7b17a`, PR #83, #86, #95, #96, #98), tích hợp Gateway N06 (`56d8ff3`, PR #99), báo cáo N07 (`25237ab`, PR #100). Tuần 15: đo tải Gateway (#104, `2ca00f6`, `23001d4`, PR #121). Sửa sau review ở các PR #97, #101, #117, #120, #125 (`7cec000`, `fe8001d`, `312426a`, `a1a0a20`, `8c05ce7`). Xác minh độc lập quickstart (#108, `65feb9c`, `a6724d9`, PR #126). `[CHỜ BỔ SUNG TỪ #109]` hồi quy bản ứng viên, `[CHỜ BỔ SUNG TỪ #115]` Telegram thật | [09-kiem-thu-tich-hop-gateway-tuan-14.md](09-kiem-thu-tich-hop-gateway-tuan-14.md), [11-bao-cao-kiem-thu-tuan-14.md](11-bao-cao-kiem-thu-tuan-14.md), [issue-104/README.md](assets/kiem-thu-tuan-15/issue-104/README.md) |

---

## 9. Tài liệu tham khảo

1. R. Fielding, M. Nottingham, J. Reschke (biên tập), "HTTP Semantics", RFC 9110, IETF, 2022. https://www.rfc-editor.org/rfc/rfc9110
2. OpenAPI Initiative, "OpenAPI Specification v3.1.1", 2024. https://spec.openapis.org/oas/v3.1.1.html
3. OWASP, "OWASP API Security Top 10 2023". https://owasp.org/API-Security/editions/2023/en/0x00-header/
4. PostgreSQL Global Development Group, "SELECT, mục The Locking Clause (`FOR UPDATE`, `SKIP LOCKED`)", PostgreSQL 17 Documentation. https://www.postgresql.org/docs/17/sql-select.html
5. Qwen Team, "Qwen2.5 Technical Report", arXiv:2412.15115, 2024. https://arxiv.org/abs/2412.15115
