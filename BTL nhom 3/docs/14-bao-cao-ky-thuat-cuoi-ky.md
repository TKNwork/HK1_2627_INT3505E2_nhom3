# Báo cáo kỹ thuật cuối kỳ: SmartSchedule

- Học phần: Kiến trúc hướng dịch vụ (INT3505E2) · Nhóm 3
- Repository: `TKNwork/HK1_2627_INT3505E2_nhom3`
- Giảng viên phụ trách: `[CHỜ ĐIỀN]`
- Thời gian: Hà Nội, tháng 12 năm 2026

Mốc đối chiếu: nội dung được tổng hợp từ nhánh `main` hiện tại. Số liệu hiệu năng và kiểm thử Tuần 15 lấy trên bản ứng viên Tuần 15 ([13-ban-ung-vien-tuan-15.md](13-ban-ung-vien-tuan-15.md)).

| TV | Họ tên | MSSV | GitHub | Phần phụ trách |
| --- | --- | --- | --- | --- |
| TV1 | Đặng Trần Tiến | `[CHỜ ĐIỀN]` | `Foster57` | Core, CSDL, hợp đồng API, bản ứng viên |
| TV2 | Nguyễn Tiến Dũng | `[CHỜ ĐIỀN]` | `DungHz` | Web React, tài liệu Quickstart |
| TV3 | Đào Minh Tuấn | `24021656` | `MinhTuan16-02` | AI Service, đo độ trễ, tổng hợp báo cáo |
| TV4 | Nguyễn Khắc Tùng | `[CHỜ ĐIỀN]` | `TKNwork` | Notification, kiểm thử tích hợp, hiệu năng |

## 1. Mục tiêu, phạm vi MVP và kết quả cuối kỳ

SmartSchedule giải quyết việc chốt lịch họp trong phòng chat: các đề xuất đổi giờ và tin nhắn ngoài lề khiến thành viên dễ nhầm lịch đã chốt. Một thành viên gọi `@AI`, AI Service phân tích hội thoại tiếng Việt rồi tạo lịch nhắc chung hoặc hỏi lại nếu thiếu thông tin, và Notification Service gửi nhắc qua Telegram. MVP ban đầu gồm tài khoản và phiên, phòng chat có thành viên, tin nhắn, phân tích AI, lịch nhắc chung và thông báo Telegram, còn quản trị bằng vai trò Admin, ngôn ngữ khác tiếng Việt và kênh thông báo khác Telegram nằm ngoài phạm vi. Sau khi MVP ổn định, nhóm bổ sung ba phần: lịch cá nhân, tạo lịch thủ công qua `POST /groups/{groupId}/reminders` và quản lý thành viên phòng (đổi tên phòng, rời phòng, xóa thành viên, chuyển chủ phòng).

| Nhóm yêu cầu | Phạm vi ban đầu | Kết quả hiện tại | Nguồn đối chiếu |
| --- | --- | --- | --- |
| Tài khoản và phiên | Đăng ký, đăng nhập, làm mới phiên bằng cookie HttpOnly, xem hồ sơ, đăng xuất | Đủ 5 thao tác. Trùng email trả `409`, thiếu token trả `401` kèm `requestId`, hai lần refresh cùng cookie trả `200` rồi `401` | [10-ma-tran-api-tuan-14.md](10-ma-tran-api-tuan-14.md) |
| Phòng, thành viên và tin nhắn | Tạo phòng, tham gia bằng mã mời, chủ phòng thêm thành viên bằng `userId`, gửi và đọc tin có trả lời, phân trang bằng cursor | Đủ luồng. Phân quyền owner, member, outsider đúng (`403` với outsider, `409` khi thêm trùng). Thêm thành viên đồng thời cùng `userId` trả `201` và `409` | [10-ma-tran-api-tuan-14.md](10-ma-tran-api-tuan-14.md), [13-ban-ung-vien-tuan-15.md](13-ban-ung-vien-tuan-15.md) |
| Phân tích AI và lịch chung | `@AI` tạo run bất đồng bộ (`202` kèm `Location`), ba kết quả `scheduled`, `needs_clarification`, `no_action`, xem, đổi giờ và hủy lịch bằng `If-Match` | Đủ luồng. Cả 3 outcome `completed` trên bản ứng viên Tuần 15, đổi giờ cạnh tranh trả `200` và `412`, thiếu `If-Match` trả `428`. AI có 155 test pytest (Tuần 14) và 17/17 mẫu tiếng Việt khớp (Tuần 14) | [11-bao-cao-kiem-thu-tuan-14.md](11-bao-cao-kiem-thu-tuan-14.md), [log kiểm thử bản ứng viên Tuần 15](assets/ban-ung-vien-tuan-15/ss103-5c37de3.txt) |
| Thông báo Telegram | Liên kết bot, nhận sự kiện tạo, đổi, hủy lịch qua Redis, hủy lượt gửi cũ theo phiên bản | Worker và hủy theo phiên bản chạy đạt với bot mô phỏng (Tuần 14: 34/34 test, 2/2 lượt tích hợp). Chưa có bằng chứng gửi tự động tới Telegram thật khi lịch đến hạn. `[CHỜ BỔ SUNG TỪ #115]` | [11-bao-cao-kiem-thu-tuan-14.md](11-bao-cao-kiem-thu-tuan-14.md) |
| Web React | Đăng nhập, phòng chat, gọi `@AI`, theo dõi run, thẻ lịch, đổi và hủy lịch, xử lý `412` | Đủ luồng Tuần 13 và 14 (Tuần 14: 59/59 Vitest, 2/2 lượt live). Tuần 15 thêm giao diện mới, lịch cá nhân và quản lý thành viên phòng. Chưa có ảnh hoặc clip hành trình ba phiên trên trình duyệt. `[CHỜ BỔ SUNG TỪ #116]` | [08-kiem-thu-web-tuan-14.md](08-kiem-thu-web-tuan-14.md), [13-ban-ung-vien-tuan-15.md](13-ban-ung-vien-tuan-15.md) |
| Ngoài MVP | Admin quản lý tài khoản, hội thoại ngôn ngữ khác, kênh ngoài Telegram | Ba phần mở rộng đã làm: lịch cá nhân (5 thao tác `/me/calendar*`), tạo lịch thủ công `POST /groups/{groupId}/reminders` (1 thao tác), quản lý thành viên phòng (4 thao tác). Bốn thao tác Admin chỉ có trong đặc tả. Chưa làm ngôn ngữ khác và kênh khác | [api/openapi.yaml](api/openapi.yaml), [15-quickstart-api.md](15-quickstart-api.md) |

Đối chiếu từ `openapi.yaml` và [log kiểm thử bản ứng viên Tuần 15](assets/ban-ung-vien-tuan-15/ss103-5c37de3.txt): MVP ban đầu có 17 thao tác, bản ứng viên Tuần 15 chạy live 23 thao tác (thêm 5 thao tác lịch cá nhân và 1 thao tác tạo lịch thủ công), còn nhánh `main` hiện tại chạy live 27 thao tác (thêm 4 thao tác quản lý thành viên phòng). Cộng 4 thao tác Admin chỉ có trong đặc tả, `openapi.yaml` khai báo tổng cộng 31 `operationId`.

## 2. Kiến trúc hệ thống và AI Service

### 2.1. Kiến trúc và luồng xử lý chính

SmartSchedule có năm thành phần. Web React là client của REST API `/api/v1` và chỉ đi qua Nginx Gateway. Gateway chuyển request tới Core, nơi giữ tài khoản, phiên, phòng, tin nhắn, lần phân tích và lịch nhắc trong Core DB (PostgreSQL). AI Service là dịch vụ FastAPI không trạng thái, chỉ Core gọi qua `POST /internal/analyze` trong mạng Compose, còn Gateway không công bố đường này ra ngoài. Notification nhận sự kiện lịch nhắc từ Redis, gửi Telegram và lưu trạng thái từng lượt gửi trong Notification DB.

Core và Notification mỗi bên có một database riêng, nên Notification không đọc được bảng của Core. Hai dịch vụ liên kết dữ liệu qua ID (`reminderId`, `userId`) và sự kiện lịch nhắc có số phiên bản. Vì thế khi Core đổi giờ hoặc hủy lịch, Notification tự hủy các lượt gửi của phiên bản cũ dựa trên sự kiện nhận được. Ngoài sự kiện từ Redis, trước khi gửi Telegram `notification-worker` còn gọi HTTP nội bộ sang Core (`GET /internal/v1/groups/{group_id}/members/{user_id}`, kèm `NOTIFICATION_INTERNAL_API_KEY`) để xác minh người nhận vẫn là thành viên phòng, nên người đã rời phòng không nhận nhắc nhầm. Cái giá là dữ liệu nhắc phải đi qua sự kiện kèm bước gọi xác minh nội bộ, nhưng đổi lại hai dịch vụ có thể sửa schema độc lập mà không phá nhau.

Lời gọi AI mất từ vài trăm mili giây đến hơn 60 giây tùy engine và trạng thái model (mục 2.3), quá dài để giữ một kết nối HTTP. Do đó Core ghi lần phân tích vào bảng `analysis_runs`, commit rồi trả ngay `202 Accepted` kèm `Location`. Client poll `GET` trên `Location` đến khi run `completed` hoặc `failed`. Bản ghi vừa commit cũng là mục hàng đợi, nên run không mất khi Core khởi động lại giữa chừng.

![Sơ đồ kiến trúc SmartSchedule](assets/architecture.png)

| Quyết định | Phương án đã chọn | Phương án bị loại | Lý do và cái giá |
| --- | --- | --- | --- |
| Trả kết quả AI | `202` kèm `Location`, client poll | SSE hoặc WebSocket | Chỉ cần HTTP và Gateway có sẵn, retry đơn giản. Cái giá là poll nhiều: lượt chờ 60 giây với chu kỳ 0.2 giây tốn 261 lần `GET`. SSE hoặc WebSocket nằm ở hướng mở trong [Quickstart](15-quickstart-api.md) |
| Hàng đợi phân tích | Bảng `analysis_runs` trong PostgreSQL, nhận việc bằng `FOR UPDATE SKIP LOCKED` kèm lease và `claim_token` | Broker riêng | Run commit cùng dữ liệu nghiệp vụ và không thêm dịch vụ phải vận hành. Worker cũ tỉnh muộn bị chặn bởi `claim_token`. Core phải tự quét định kỳ, còn Redis chỉ dùng để chuyển sự kiện sang Notification ([08-tiep-nhan-phan-tich-core-tuan-14.md](08-tiep-nhan-phan-tich-core-tuan-14.md)) |
| Engine AI | `rule` mặc định, `hybrid` bật có kiểm soát và fallback về `rule` | Gọi LLM trực tiếp | `rule` khớp 17/17 mẫu và tất định, còn Qwen chỉ đúng nhánh 15/17 (mục 2.2). Cái giá là bộ luật chỉ phủ các mẫu câu đã viết luật |
| Đổi và hủy lịch | `ETag` và `If-Match`, trả `412` hoặc `428` | Khóa bi quan | Hai lần sửa cùng phiên bản trả `200` rồi `412` trên PostgreSQL, không giữ khóa giữa các request. Client phải xử lý `412` và tải lại bản mới ([03-api-contract.md](03-api-contract.md)) |

### 2.2. Tiến hóa AI Service và đánh giá chất lượng

Tuần 13 nhóm chốt hợp đồng Core–AI trước khi viết thuật toán. `AnalyzeRequest` đặt `extra="forbid"` nên trường thừa, `seq` trùng hoặc `timezone` sai bị chặn bằng `422` ngay ở biên. Sau khi AI trả `AnalyzeResult`, `validate_pair` kiểm tra mọi UUID trong `evidenceMessageIds` có thật trong hội thoại, nếu không dịch vụ trả `500 INVALID_AI_OUTPUT`. Hai lớp kiểm tra này nằm ở AI Service, nên Core không phải đổi gì khi engine phía sau thay đổi ([05-trien-khai-song-song.md](05-trien-khai-song-song.md)).

Tuần 14 nhóm dùng bộ luật tiếng Việt (`analyzer.py`) làm engine đầu tiên, vì nó chạy offline, không cần GPU hay API key và mỗi lỗi khóa được bằng một unit test. Kết quả là 155 test pytest đạt và 17/17 hội thoại mẫu khớp cả 6 trường (`scheduled` 9/9, `needs_clarification` 6/6, `no_action` 2/2). Giới hạn của bộ luật là chỉ phủ ngày dạng `dd/mm/yyyy` và tiếng Việt có dấu.

Tuần 15 nhóm thêm `AI_ENGINE=hybrid` để thử một mô hình ngôn ngữ. `context_builder` lọc nhiễu và giải ngày tương đối, `qwen2.5:3b` chạy qua Ollama (không fine-tune, 17 hội thoại chỉ dùng để đánh giá), rồi `validate_pair` kiểm tra kết quả và chuyển về `rule` nếu Ollama lỗi hoặc quá `OLLAMA_TIMEOUT=60`. Core phải chờ lâu hơn AI, nên khi bật Hybrid nhóm đặt `AI_TIMEOUT_SECONDS=75`, lớn hơn 60. Nếu hai giá trị này đảo ngược, Core bỏ cuộc trước khi AI kịp fallback. Hồi quy AI ở chế độ `rule` đạt 170 pytest, 3 ca live Ollama bị bỏ qua khi không kết nối Ollama ([12-kiem-thu-ai-tuan-15.md](12-kiem-thu-ai-tuan-15.md)).

| Chỉ số trên 17 hội thoại mẫu | `rule` | `qwen2.5:3b` |
| --- | ---: | ---: |
| Hợp lệ theo `validate_pair` | 17/17 | 17/17 |
| Đúng nhánh nghiệp vụ (`outcome`) | 17/17 | 15/17 |
| Khớp cả 6 trường theo fixture | 17/17 | 3/17 và 4/17 (hai lượt chạy) |
| Lệch `evidenceMessageIds` | 0 | 8 |
| Lệch câu hỏi `question` | 0 | 4 |

Qwen qua `validate_pair` ở cả 17 ca vì mọi UUID đều có thật, nên lỗi nằm ở nghiệp vụ. Hai lỗi đáng ngại nhất là `AI-16` và `AI-17`. Hội thoại `AI-16` thiếu ngày và `AI-17` thiếu giờ, cả hai phải hỏi lại, nhưng Qwen tự lấy ngày chạy cho `AI-16` (10/12 ở lượt đầu, 11/12 ở lượt xác minh) và tự bịa giờ cho `AI-17` (`14:00` ở lượt đầu, `13:00` ở lượt xác minh, cùng ngày 19/12) rồi trả `scheduled`. Hai ca này khiến hệ thống tự tạo lịch với ngày hoặc giờ không có trong hội thoại thay vì hỏi lại nhóm. Chênh lệch giữa 3/17 và 4/17 ở bảng trên đến từ ca `AI-04`: ở lượt đầu (PR #97) Qwen sai ngày `startsAt` (`2026-12-10` thay vì `2026-12-06`), còn lượt xác minh (#102) trả đúng, nên lỗi này không ổn định giữa các lượt chạy. Ca `AI-13` cho thấy lỗi cùng loại ở mức nhẹ hơn: Qwen điền `leadMinutes=15` dù không ai nhắc đến, nhiều khả năng do ví dụ trong prompt. Tám ca lệch `evidenceMessageIds` và bốn ca lệch câu hỏi không làm sai lịch, chỉ khác cách diễn đạt so với fixture ([chi tiết từng ca](12-kiem-thu-ai-tuan-15.md)).

### 2.3. Đo thời gian xử lý bất đồng bộ `@AI` (#105)

Nhóm đo thời gian người dùng chờ qua Gateway, Core, AI Service và Ollama trên bản ứng viên Tuần 15, ngày 13/12/2026, bằng ba hội thoại mẫu `resolved`, `clarify` và `no_action`. Máy đo dùng Intel Core i7-11850H, RAM 15.3 GB, Ollama chạy 100% GPU. Ba chỉ số là `acceptMs` (từ lúc gửi `POST` đến khi nhận `202`), `postAcceptMs` (từ `202` đến khi `GET Location` báo kết thúc) và `totalMs` bằng tổng hai giá trị trên ([13-do-thoi-gian-xu-ly-ai-tuan-15.md](13-do-thoi-gian-xu-ly-ai-tuan-15.md)).

| Chế độ | Số lượt | `acceptMs` trung bình (ms) | `totalMs` trung bình (ms) | Kết quả | Fallback |
| --- | ---: | ---: | ---: | --- | --- |
| `rule` | 15 | 25.33 | 168.69 | 15/15 `completed`, khớp outcome | Không |
| `hybrid` cold | 3 | 22.78 | 33292.98 | 3/3 `completed`, khớp outcome | 1 lượt |
| `hybrid` warm | 9 | 20.69 | 1909.73 | 9/9 `completed`, khớp outcome | Không |

`acceptMs` nằm trong khoảng 17–39 ms ở cả ba pha, kể cả lúc một lượt cold phải chờ hơn 60 giây. Nhờ vậy `202 Accepted` đã tách thời gian nhận yêu cầu khỏi thời gian AI xử lý, đúng mục đích thiết kế ở mục 2.1. Trong chuỗi cold, lượt đầu (`resolved`) mất 60.33 giây, bằng đúng `OLLAMA_TIMEOUT`, log AI ghi `Hybrid LLM fallback: LLMClientError` và bộ luật vẫn trả `scheduled` đúng. Lượt thứ hai mất 38.32 giây và lượt thứ ba còn 1.22 giây khi model đã nạp xong. Chỉ lượt đầu được xác nhận bắt đầu ở trạng thái cold, nên trung bình 33.29 giây của cả chuỗi chỉ để tham khảo.

Khi model đã nạp, `hybrid` warm có `totalMs` trung bình 1909.73 ms, chậm hơn `rule` khoảng 11 lần. Cả 27 lượt đều `completed`, không lượt nào `failed` hay `timeout`. Log AI của pha cold có đúng 1 dòng fallback, pha warm có 0. Script đo có 3 unit test đạt (`3 passed in 1.96s`), còn hồi quy toàn bộ `services/ai/tests` chưa chạy lại trong phiên đo này.

Từ các số liệu trên, bản bảo vệ giữ `AI_ENGINE=rule` làm mặc định. `rule` trả kết quả trong khoảng 170 ms, khớp 17/17 mẫu và không bịa dữ kiện, trong khi `hybrid` có thể mất khoảng 60 giây ở lượt đầu và sai hai ca cần hỏi lại. Nếu demo `hybrid`, cần nạp sẵn model (`ollama run qwen2.5:3b`) và đặt `AI_TIMEOUT_SECONDS=75` trước buổi trình bày.

## 3. API, lưu trữ, bảo mật và tài liệu hướng dẫn

Phân công: TV1 phụ trách các mục 3.1 đến 3.4. Mục 3.5 (#108) do TV2 khởi tạo và TV4 xác minh độc lập qua Gateway.

### 3.1. Hợp đồng API, lưu trữ và chống trùng

Nhóm viết hợp đồng trước khi viết mã. `api/openapi.yaml` (OpenAPI 3.1.1) là nguồn duy nhất: Core nạp trực tiếp file này để phục vụ `/openapi.json` và `/docs`, nên Swagger qua Gateway luôn cùng nội dung với đặc tả. [03-api-contract.md](03-api-contract.md) là bảng hợp đồng để người đọc tra nhanh, còn `tests/check_live_contract.py` so method, path, tập status và schema của từng thao tác live với `/openapi.json`. Nhờ hai chỗ đều được script đối chiếu, một sai lệch giữa bảng, đặc tả và mã hiện ra ngay khi chạy script chứ không đợi đến buổi demo ([10-ma-tran-api-tuan-14.md](10-ma-tran-api-tuan-14.md)).

Bảng `analysis_runs` có ba lớp chống trùng, mỗi lớp xử lý một thời điểm khác nhau. Lúc tiếp nhận, Core chạy `INSERT ... ON CONFLICT (requested_by, group_id, idempotency_key) DO NOTHING` rồi commit trước khi trả `202`. Hai request cùng khóa chạy song song thì request thua đọc lại bản ghi vừa commit: cùng payload chuẩn hóa trả cùng `runId`, khác payload trả `409 CONFLICT`. Lúc nhận việc, worker lấy run bằng một câu lệnh nguyên tử dùng `FOR UPDATE SKIP LOCKED` kèm lease (`claim_expires_at`, `attempt_count`), nên hai worker không nhận cùng một run và run của worker đã chết được nhận lại khi lease hết hạn. Lúc ghi kết quả, `finish_claimed_run` khóa dòng bằng `FOR UPDATE` và từ chối nếu `claim_token` đã bị thay, nên worker cũ tỉnh muộn không ghi đè được. Chốt chặn cuối nằm ở tầng dữ liệu: `reminders.analysis_run_id` là `UNIQUE`, vì thế một run không thể tạo hai lịch ([08-tiep-nhan-phan-tich-core-tuan-14.md](08-tiep-nhan-phan-tich-core-tuan-14.md), [07-luu-tru-core-tuan-14.md](07-luu-tru-core-tuan-14.md)).

Đổi giờ và hủy lịch dùng khóa lạc quan. Client gửi `If-Match: "v1"` với số phiên bản đọc được, Core chỉ `UPDATE` khi `version` khớp rồi tăng `version` và trả `ETag` mới. Thiếu header trả `428`, phiên bản cũ trả `412`. Trên PostgreSQL thật, hai lần sửa cùng phiên bản cho `200` rồi `412`, và lượt hủy trả `ETag: "v3"`. Khóa lạc quan không giữ khóa giữa các request, đổi lại client phải tải lại bản mới sau mỗi lần `412`.

Kiểm thử Core Tuần 14 có hai nhóm số liệu. C01 (lưu trữ, rollback, nâng cấp DB) đạt 26 test pytest gồm 14 test PostgreSQL và 12 test Core dùng DB giả lập. C02–C07 đạt 68 test theo báo cáo checkpoint, và hai nhóm có thể giao nhau nên báo cáo không cộng lại. Cả hai nhóm đều ghi 1 cảnh báo thư viện, không có test lỗi ([11-bao-cao-kiem-thu-tuan-14.md](11-bao-cao-kiem-thu-tuan-14.md)).

### 3.2. Bản ứng viên Tuần 15 (#103)

Bản ứng viên gom ba PR đã gộp (Core gọi AI, Web và lịch, bàn giao AI) để cả nhóm đo và bảo vệ trên cùng một mã nguồn. Nhóm khởi động 10 dịch vụ bằng Docker Compose với project riêng `ss103`, đặt `AI_ENGINE=rule` và `AI_TIMEOUT_SECONDS=15`, seed ba tài khoản mẫu rồi chạy 5 bài kiểm tra qua Gateway ngày 13/12/2026. Cả 5 bài đạt ([13-ban-ung-vien-tuan-15.md](13-ban-ung-vien-tuan-15.md), [log kiểm thử](assets/ban-ung-vien-tuan-15/ss103-5c37de3.txt)).

| Bài kiểm tra | Kết quả quan sát được |
| --- | --- |
| `smoke_core` | Đạt đăng nhập, phiên, thành viên, chat, phân trang và Swagger qua Gateway |
| `smoke_user_calendar` | Đạt tạo, sửa, xóa và quyền riêng tư của lịch cá nhân. Thành viên thấy cả lịch phòng tạo thủ công và lịch từ AI |
| `smoke_analysis_outcomes` | Cả 3 lượt `scheduled`, `needs_clarification`, `no_action` đều `completed` và khớp dữ liệu PostgreSQL |
| `check_live_contract` | 23 thao tác trên Gateway khớp OpenAPI, 4 thao tác quản trị chỉ có trong đặc tả |
| `test:live:w14` | Ba phiên qua proxy Web và Gateway thật tạo, đổi, hủy lịch và xác minh nhánh hỏi lại. Các mã `401`, `403`, `409`, `412`, `428` đúng kỳ vọng |

Lượt kiểm tra này chạy ở chế độ `rule` qua proxy Web và Gateway; các phần đo tải, chạy Qwen, thao tác trên trình duyệt thật và gửi Telegram thật được trình bày riêng ở các mục sau.

### 3.3. Rà soát bảo mật (#106)

Nhóm rà soát Core và Gateway của bản ứng viên bằng một kịch bản gửi cùng một yêu cầu `PATCH /api/v1/groups/{groupId}/reminders/{reminderId}` với `If-Match: "v1"` qua bốn ca kiểm tra với ba danh tính (chưa đăng nhập, `member` và `owner`). Chủ phòng tạo phòng thử và một lịch lúc 09:00 UTC (phiên bản 1), thành viên tham gia rồi đọc được lịch với `200`. Ngày 14/12/2026 ba ca bị từ chối và một ca đối chứng đều ra đúng mã.

| Ca kiểm tra | Yêu cầu | Kết quả | Bản ghi sau yêu cầu |
| --- | --- | --- | --- |
| Thiếu xác thực | Không có phiên, giờ mới hợp lệ 10:00 UTC | `401 UNAUTHENTICATED` | 09:00 UTC, `active`, phiên bản 1 |
| Thành viên đổi giờ | Phiên `member`, cùng giờ mới | `403 FORBIDDEN` | 09:00 UTC, `active`, phiên bản 1 |
| Dữ liệu sai | Phiên `owner`, `startsAt` thiếu múi giờ | `422 VALIDATION_ERROR` | 09:00 UTC, `active`, phiên bản 1 |
| Đối chứng | Phiên `owner`, cùng yêu cầu hợp lệ | `200`, `ETag: "v2"` | 10:00 UTC, `active`, phiên bản 2 |

Trước khi gửi `PATCH` và sau từng ca bị từ chối, script đọc lại lịch bằng `GET` rồi so toàn bộ bản ghi (ID, giờ, múi giờ, tiêu đề, địa điểm, thời gian nhắc trước, trạng thái, phiên bản) với bản trước. Ba ca bị từ chối đều không làm đổi dữ liệu. Ba `requestId` do Gateway trả về khớp với dòng log Core, và `smoke_core.py --include-week14` vẫn đạt sau lượt này ([15-ra-soat-bao-mat-tuan-15.md](15-ra-soat-bao-mat-tuan-15.md)).

Bản ứng viên còn bốn điểm thiếu. Gateway chưa đặt giới hạn tần suất, trong khi đăng nhập và phân tích AI tốn CPU hoặc hàng đợi khi lưu lượng tăng. Gateway demo chạy HTTP trên loopback, nên trước khi triển khai ra ngoài cần bật HTTPS và đặt `COOKIE_SECURE=true` cho Core. Web giữ access token trong `sessionStorage`, nên JavaScript cùng origin đọc được token. Log Nginx chưa mang `requestId` của Core, vì vậy muốn lần theo một lỗi phải đối chiếu thủ công giữa hai log.

### 3.4. Kịch bản chuyển đổi API v1 sang v2 (#107)

Nếu đổi `startsAt` thành `startTime` ngay trên v1, Web hiện tại từ chối cả trang lịch dù HTTP trả `200`. Nguyên nhân là `normalizeReminder` đọc `data.startsAt`, gặp giá trị thiếu thì nhận chuỗi rỗng và ném `ApiRequestError` với `status=502`, `code=INVALID_RESPONSE`. Mã `502` do Web tạo sau khi đọc JSON, nên Nginx vẫn ghi `200` và chỉ phía Web thấy lỗi. OpenAPI v1 bắt buộc `startsAt` và đặt `additionalProperties: false`, nên gửi cả hai tên trong v1 cũng vi phạm hợp đồng.

Nhóm chọn mở `GET /api/v2/groups/{groupId}/reminders` song song với v1, định nghĩa riêng `ReminderPageV2` và `ReminderV2`, còn `POST`, `PATCH`, lịch cá nhân và dữ liệu trong Core giữ nguyên. Web chọn phiên bản cho riêng `listReminders` bằng một cờ cấu hình, mặc định v1. Với trang v2, Web đọc `startTime`, kiểm tra múi giờ rồi truyền giá trị đó vào `normalizeReminder` dưới tên `startsAt`. Nếu giờ họp sai hoặc lỗi tăng, chỉ cần đổi cờ về v1 và tải lại trang đầu.

Bài kiểm tra ngoại tuyến `tests/check_api_versioning.mjs` đạt 6/6 ca: Web hiện tại đọc v1 đúng (họp 09:00, nhắc 08:45), đọc v2 thì báo `502 INVALID_RESPONSE` (ca tái hiện lỗi, tính là đạt), Web có bước chuyển đổi đọc được cả hai phiên bản, đổi nguồn từ v2 về v1 giữ nguyên nội dung, ID và `version`, và dữ liệu thiếu giờ hoặc thiếu múi giờ bị từ chối trước khi hiển thị. Giới hạn hiện tại là repo vẫn chỉ phục vụ v1. Mẫu v2 và đoạn chuyển đổi chỉ chạy trong bài minh họa, chưa kiểm tra bằng trình duyệt và chưa chạy v2 qua Gateway ([14-chuyen-doi-api-v1-v2.md](14-chuyen-doi-api-v1-v2.md)).

### 3.5. Quickstart và tài liệu API (#108)

Quickstart dẫn người mới đi qua bảy bước: khởi động bản ứng viên và seed, đăng nhập, tạo phòng và gửi hội thoại, gửi `@AI` với `Idempotency-Key`, theo `Location` để poll kết quả, đọc lịch và thử đổi giờ bằng `If-Match`, rồi chạy gộp các bước 2–6 bằng một script PowerShell hoặc dùng Prism mock khi chưa có stack. Cuối tài liệu có bảng lỗi khởi động và mã lỗi HTTP thường gặp. Phần tổng quan chốt số thao tác: 31 trong `openapi.yaml`, gồm 23 live trên bản ứng viên, 27 live trên nhánh `main` hiện tại và 4 thao tác Admin chỉ có trong đặc tả.

`tests/check_api_docs_examples.py` đối chiếu `openapi.yaml`, `03-api-contract.md`, các ví dụ JSON trong Quickstart và `/openapi.json`, `/docs` của FastAPI. TV4 chạy lại Quickstart trên bản ứng viên qua Gateway ở chế độ `rule`: run `completed` với outcome `scheduled`, đổi giờ sang 11:00 nhận `ETag: "v2"` ([15-quickstart-api.md](15-quickstart-api.md)). Tag phát hành và ghi chú release cuối kỳ vẫn chờ: `[CHỜ BỔ SUNG TỪ #110]`.

## 4. Giao diện Web (TV2)

Kiểm thử Web chia thành ba tầng để mỗi tầng bắt một loại lỗi. Tầng một là unit test client và component bằng Vitest với jsdom và `fetch` giả (23 test), kiểm tra ETag, múi giờ và từng component riêng lẻ. Tầng hai diễn tập toàn màn hình với React Testing Library và Core giả dựng theo OpenAPI, gồm hành trình ba phiên `owner`, `member`, `outsider`. Tầng ba chạy hành trình đó qua Vite proxy và Gateway thật, đến Core, AI và PostgreSQL, và mỗi lượt tạo phòng mới để tránh dữ liệu cũ che lỗi ([08-kiem-thu-web-tuan-14.md](08-kiem-thu-web-tuan-14.md)).

Sau khi tích hợp #84, bộ Vitest Tuần 14 đạt 59/59 trên 10 tệp, `npm run build` thành công và hai lượt `test:live:w14` đều đạt. Hai lượt live kiểm tra đăng nhập, phân quyền, gửi tin, retry idempotent, kết quả AI, đổi giờ v1 sang v2, hủy ở v3 và nhánh hỏi lại với 0 lịch mới, đồng thời xác nhận các mã `401`, `403`, `409`, `412`, `428` đều có `requestId` ([11-bao-cao-kiem-thu-tuan-14.md](11-bao-cao-kiem-thu-tuan-14.md)).

Hai lỗi tích hợp được phát hiện và sửa trong quá trình này. Lỗi thứ nhất là race phiên bản lịch: nếu `GET` danh sách v1 trả muộn sau khi người dùng đã lưu giờ v2, màn hình quay lại giờ cũ và lần sửa sau gửi `If-Match` sai. PR #84 giữ phiên bản mới hơn và có test hồi quy riêng. Lỗi thứ hai là lệch múi giờ trong script live: script so chuỗi `10:00:00+07:00`, còn Core trả cùng thời điểm đó dưới dạng `03:00:00+00:00` nên script báo sai. PR #85 yêu cầu offset rõ ràng và so theo thời điểm.

Tuần 15 Web có ba nhóm thay đổi chính: giao diện mới cùng màn Lịch cá nhân (PR #117, #119), quản lý thành viên phòng (PR #120), và hỗ trợ bí danh múi giờ IANA trên Core, AI và Web cùng việc gỡ nhãn `Web · Tuần 14` ở topbar (PR #128). Hai PR sau có bản sửa sau review do TV4 bổ sung. Với PR #120, đó là bản sửa race tư cách thành viên khi xóa phòng, liên kết Telegram và Web, trải trên cả Core, Notification và Web. Với PR #128, đó là bản sửa tra cứu bí danh múi giờ và kiểm tra lại ngày địa phương khi đăng nhập. Hai bộ test mới là `user-calendar.test.jsx` và `room-member-management.test.jsx`, nhưng báo cáo chưa có số tổng hợp Vitest mới sau các PR này. Con số 59/59 vì thế chỉ áp dụng cho mốc Tuần 14. Trên bản ứng viên Tuần 15, `test:live:w14` đạt qua ba phiên Web và Gateway thật (mục 3.2).

Hai hạng mục còn chờ: `[CHỜ BỔ SUNG TỪ #109]` cho kết quả Vitest, `npm run build` và lượt live trên bản cuối, và `[CHỜ BỔ SUNG TỪ #116]` cho ảnh hoặc clip hành trình ba phiên trên trình duyệt.

## 5. Kiểm thử, hiệu năng và Notification (TV4)

### 5.1. Notification Service và kiểm thử tích hợp

Core phát một `ReminderEvent` cho mỗi lần tạo, đổi hoặc hủy lịch, sau khi giao dịch đã commit. Sự kiện được ghi vào bảng `reminder_outbox` cùng giao dịch với lịch, rồi tiến trình `core-outbox` đẩy vào Redis Stream `smartschedule:reminders`. Nhờ ghi outbox trong cùng giao dịch, Core không mất sự kiện khi Redis hoặc tiến trình đẩy dừng giữa chừng, và khi phát lại thì `eventId` giữ nguyên. Sự kiện mang `version` của lịch, danh sách người nhận và `sendAt` (bằng `null` khi hủy) ([REMINDER_EVENT_CONTRACT.md](../services/notification/REMINDER_EVENT_CONTRACT.md)).

Worker Notification áp dụng sự kiện trong một giao dịch PostgreSQL rồi mới `XACK`. Mỗi lượt gửi có khóa `(reminderId, version, userId)`, nên khi nhận bản đổi hoặc hủy mới hơn, worker chuyển các lượt `pending` của phiên bản cũ sang `cancelled`. Sự kiện phát lại bị nhận diện qua `eventId`, còn phiên bản thấp hơn bị bỏ qua. Ngay trước mỗi lần gửi hoặc thử lại, worker lấy cùng khóa giao dịch theo `reminderId` và đọc lại lượt, nên một ứng viên cũ không gửi được sau khi bản hủy đã áp dụng. Người chưa liên kết Telegram nhận trạng thái `skipped`, còn lỗi tạm thời như `429` được thử lại có giới hạn trước khi chuyển sang `failed`.

Số liệu Tuần 14: bộ `unittest` Notification đạt 34/34 trên PostgreSQL, gồm hồi quy migration, sự kiện, phiên bản, thử lại và liên kết. `smoke_notification_w14.mjs` đạt 2/2 lượt trên Docker với Core, AI, Redis và PostgreSQL thật, còn worker dùng bot mô phỏng. Mỗi lượt có một lượt `sent` cho người đã liên kết, một lượt `skipped` cho người chưa liên kết ở v1, và hai lượt `cancelled` ở v2 mà bot không bị gọi ([09-kiem-thu-tich-hop-gateway-tuan-14.md](09-kiem-thu-tich-hop-gateway-tuan-14.md), [11-bao-cao-kiem-thu-tuan-14.md](11-bao-cao-kiem-thu-tuan-14.md)). Telegram thật mới có hai lượt gửi thử ở Tuần 13 được Telegram chấp nhận. Báo cáo chưa có bằng chứng Notification tự gửi tin tới Telegram thật khi lịch đến hạn.

### 5.2. Đo tải API danh sách lịch qua Gateway (#104)

Nhóm đo `GET /api/v1/groups/{groupId}/reminders?status=active&limit=20` qua Nginx Gateway. Mỗi lần chạy tạo một phòng mới với 50 lịch hoạt động, và một phản hồi chỉ được tính là đạt khi trả `200`, đủ 20 lịch và có cursor trang sau. Script chạy lần lượt 1, 5 và 15 client đồng thời, mỗi mức làm nóng 5 giây rồi đo 15 giây với timeout 5 giây cho mỗi yêu cầu. Máy đo là Intel Core Ultra 5 125H, Docker Desktop báo 18 CPU logic và 8.12 GB RAM cho máy ảo, và trình đo chạy chung máy với stack ([README của #104](assets/kiem-thu-tuan-15/issue-104/README.md)).

| Client đồng thời | Yêu cầu | p50 (ms) | p95 (ms) | Throughput (req/s) | Tỷ lệ lỗi |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 202 | 61.340 | 136.781 | 13.462 | 0% |
| 5 | 514 | 137.680 | 227.457 | 34.066 | 0% |
| 15 | 552 | 375.388 | 676.095 | 36.094 | 0% |

Từ 5 lên 15 client, throughput gần như đứng yên (34.07 lên 36.09 req/s, tăng khoảng 6%) trong khi p95 tăng gần 3 lần (227.46 lên 676.10 ms). Điều này cho thấy đường xử lý bắt đầu có dấu hiệu bão hòa từ khoảng 5 client, và các client thêm vào chủ yếu xếp hàng chờ. Một giả thuyết hợp lý là `database.py` mở kết nối PostgreSQL mới trong dependency của từng yêu cầu, nên chi phí mở kết nối cộng dồn khi tải tăng. Đây mới là giả thuyết, vì nhóm chưa đo tách riêng thời gian mở kết nối, kiểm tra quyền và chạy truy vấn. Một lượt đo thử trước đó trên `main` cho throughput cao hơn ở cả ba mức, nhưng hai lượt chạy trên máy phát triển có tải nền khác nhau, nên báo cáo không kết luận hồi quy từ chênh lệch này.

### 5.3. Đối chiếu hai bộ số đo hiệu năng và giới hạn phép đo

Hai phép đo chỉ ra hai điểm nghẽn ở hai đường khác nhau. Ở #105, đường tiếp nhận `@AI` ổn định: `acceptMs` chỉ 17–39 ms ở cả ba pha, còn thời gian chờ nằm ở bước suy luận AI (168.69 ms với `rule`, 1909.73 ms với `hybrid` warm). Ở #104, đường đọc đồng bộ của Core và PostgreSQL mới là chỗ độ trễ tăng nhanh theo số client. Vì vậy hướng tối ưu tiếp theo nằm ở đường đọc đồng bộ, bắt đầu bằng việc đo thời gian mở kết nối DB rồi thử connection pool với cùng workload, còn đường `202` không cần chỉnh.

Cả hai phép đo có giới hạn riêng. Chúng chạy trên máy phát triển có tải nền, trình đo và stack dùng chung máy, và lưu lượng đi qua loopback nên chưa tính độ trễ mạng thật. Pha cold của #105 chỉ có 3 lượt và chỉ lượt đầu được xác nhận bắt đầu khi model chưa nạp, nên số liệu cold chỉ mang tính tham khảo. Hai phép đo còn chạy trên hai máy khác nhau (Core Ultra 5 125H cho #104 và i7-11850H cho #105), nên không nên so tuyệt đối giữa hai bảng.

Hai hạng mục còn chờ: `[CHỜ BỔ SUNG TỪ #109]` cho kết quả hồi quy toàn luồng trên bản ứng viên cuối kỳ, và `[CHỜ BỔ SUNG TỪ #115]` cho bằng chứng gửi nhắc tự động qua Telegram thật khi lịch đến hạn.

## 6. Vòng đời API

Hợp đồng API đi trước mã nguồn. Sau Design Review Tuần 12, nhóm chốt `03-api-contract.md` và `api/openapi.yaml` với tiền tố `/api/v1`, dạng lỗi `{code, message, requestId}`, phân trang bằng cursor, `Idempotency-Key` cho phân tích AI và `If-Match` kèm `ETag` cho đổi giờ. Từ Tuần 13 đến 14, bốn thành viên làm song song trên dữ liệu mẫu dùng chung: Web gọi Core theo OpenAPI, AI Service dựng trên `schemas.py`, Notification dựng trên `ReminderEvent`, nên không ai phải đợi dịch vụ khác chạy được ([05-trien-khai-song-song.md](05-trien-khai-song-song.md)).

Cuối Tuần 14, nhóm kiểm định hợp đồng trên hệ thống chạy thật. `check_live_contract.py` đối chiếu `/openapi.json` của Core qua Gateway với `openapi.yaml`, và Swagger UI được dùng để Execute thử đăng nhập và lỗi thiếu token. Nhờ bước này, sai lệch như `requestId` giữa log và body lỗi, hay kiểu `date-time` của bộ lọc thời gian, bị bắt và sửa trước khi vào Tuần 15 ([10-ma-tran-api-tuan-14.md](10-ma-tran-api-tuan-14.md)).

Tuần 15 hợp đồng tiến hóa theo hướng tương thích ngược. Số thao tác live tăng từ 17 lên 23 (lịch cá nhân và tạo lịch thủ công) rồi 27 (quản lý thành viên phòng), và việc đối chiếu với đặc tả được giữ ở từng mốc. `check_live_contract.py` xác nhận khớp ở mốc 17 thao tác (Tuần 14) và 23 thao tác live (bản ứng viên Tuần 15). Mốc 27 thao tác live trên `main`, cộng 4 thao tác Admin trong đặc tả, được kiểm tra khớp 31/31 qua `check_api_docs_examples.py` trong tài liệu Quickstart. Khi cần thay đổi phá vỡ tương thích như đổi `startsAt` thành `startTime`, nhóm mở đường dẫn `/api/v2` song song và giữ nguyên v1 (mục 3.4). Bước gắn tag và ghi chú phát hành cuối kỳ đang chờ: `[CHỜ BỔ SUNG TỪ #110]`.

## 7. Hạn chế, bài học và hướng phát triển

### 7.1. Hạn chế

AI Service còn ba hạn chế. Tập đánh giá gồm 17 hội thoại do nhóm tự soạn, nên chưa phản ánh hết cách người dùng viết trong chat tự do. Bộ luật `rule` có các giới hạn `L-01` đến `L-04`: chưa xử lý đầy đủ ngày tương đối, tiếng Việt không dấu hoặc teencode, ngày thiếu năm, và tiêu đề lịch chỉ có hai giá trị cố định. Còn `qwen2.5:3b` chạy zero-shot vẫn tự điền ngày hoặc giờ ở `AI-16` và `AI-17`, điền thừa `leadMinutes` ở `AI-13`, và có thể chạm timeout 60 giây ở lượt cold start.

Về vận hành và hiệu năng, rà soát #106 chỉ ra bốn điểm thiếu của bản ứng viên: Gateway chưa có rate limiting, chưa bật HTTPS và `COOKIE_SECURE=true`, access token nằm trong `sessionStorage`, và log Nginx không mang `requestId`. Đường đọc lịch có dấu hiệu bão hòa từ khoảng 5 client (#104). Các số đo chạy trên máy phát triển có tải nền, nên chỉ dùng để so sánh tương đối.

Bốn hạng mục vẫn mở, mỗi hạng mục chờ một kết quả cụ thể:

- #109: hồi quy toàn luồng, Vitest và `npm run build` trên bản ứng viên cuối kỳ.
- #110: tag phát hành và ghi chú release cuối kỳ.
- #115: bằng chứng Telegram tự gửi tin thật khi lịch đến hạn.
- #116: ảnh hoặc clip hành trình Web ba phiên trên trình duyệt.

Phạm vi ngoài MVP cũng chưa làm: 4 thao tác Admin mới có trong đặc tả, chưa hỗ trợ hội thoại ngôn ngữ khác tiếng Việt và chưa có kênh thông báo ngoài Telegram.

### 7.2. Bài học kinh nghiệm

Chốt hợp đồng ở ba biên (Gateway–Core, Core–AI và Core–Notification) giúp bốn thành viên làm song song mà không đợi nhau. Biên Core–AI được khóa bằng `extra="forbid"` và `validate_pair`, biên Core–Notification bằng `ReminderEvent` kèm các ca kiểm tra schema, và biên Gateway–Core được đối chiếu tĩnh giữa `/openapi.json` và đặc tả bằng `check_live_contract.py`. Khi một bên lệch hợp đồng, test ở biên đó báo ngay, và lỗi không đi sâu vào dịch vụ khác. Hai lỗi `requestId` lệch giữa log và body lỗi, và kiểu `date-time` của bộ lọc thời gian, được phát hiện qua kiểm thử API và bước Execute trên Swagger UI, vì script đối chiếu tĩnh không thấy được hành vi lúc chạy.

Chống trùng và kiểm soát phiên bản đặt ở tầng dữ liệu đáng tin hơn đặt trong mã ứng dụng khi có nhiều yêu cầu đồng thời. `ON CONFLICT`, `FOR UPDATE SKIP LOCKED`, `claim_token` và `UNIQUE` trên `reminders.analysis_run_id` buộc PostgreSQL phân xử tranh chấp, nên kết quả đúng ngay cả khi hai worker hoặc hai request chạy cùng lúc. `ETag` và `If-Match` cho kết quả tương tự ở đổi giờ: hai lần sửa cùng phiên bản trả `200` rồi `412`. Cách làm này tốn thêm công thiết kế lược đồ ban đầu, nhưng nhóm không phải vá từng lỗi tranh chấp trong mã.

Kiểm thử tích hợp qua Gateway và đo trên hệ thống thật cho thấy những lỗi mà unit test riêng lẻ không bắt được. Race phiên bản lịch trên Web (PR #84) được bắt và khóa bằng test hồi quy Web (Vitest với Core giả), vì chỉ cần dựng thứ tự phản hồi đến muộn. Ngược lại, lỗi lệch múi giờ giữa `+07:00` và `+00:00` (PR #85) chỉ lộ khi cả stack chạy qua Gateway thật, và rủi ro cold start 60 giây của Qwen chỉ thấy khi đo qua Gateway với model chưa nạp. Vì thế các mốc nghiệm thu của nhóm đều yêu cầu một lượt chạy qua Gateway, vì test đạt trong từng dịch vụ riêng lẻ là chưa đủ.

### 7.3. Hướng phát triển

Với AI Service, bước đầu là tinh chỉnh prompt và thêm bước hậu kiểm để chặn việc tự điền ngày hoặc giờ ở `AI-16` và `AI-17`. Sau đó nhóm có thể mở rộng tập hội thoại tiếng Việt và fine-tune LoRA cho Qwen2.5, chia riêng tập train, validation và test, rồi so sánh ba bản: `rule`, Qwen gốc và Qwen LoRA trên cùng tập test.

Với hiệu năng và bảo mật API, việc đầu tiên là đo tách thời gian mở kết nối PostgreSQL ở đường đọc lịch và thử connection pool với cùng workload của #104. Song song đó, Gateway cần rate limiting trả `429`, cần bật HTTPS cùng `COOKIE_SECURE=true`, và log Nginx cần mang `requestId` của Core. Kịch bản v2 của danh sách lịch (#107) cũng cần được triển khai thật qua Gateway, vì hiện chỉ chạy trong bài minh họa ngoại tuyến.

Về tính năng, polling `Location` có thể được thay bằng SSE khi số request `GET` trở thành gánh nặng. Hợp đồng `ReminderEvent` đã tách Notification khỏi Core, nên một kênh thông báo mới có thể thêm vào worker mà Core không phải đổi.

## 8. Bảng đóng góp cá nhân

Bảng dưới liệt kê đóng góp của từng thành viên theo tuần, đối chiếu với `git log origin/main` và các PR đã gộp. Cột Đóng góp ghi mã Issue, số PR và mã commit ngắn 7 ký tự, cột Bằng chứng dẫn tới tài liệu hoặc log trong repo. `TKNwork` là tài khoản của TV4 (Nguyễn Khắc Tùng) và cũng là chủ repository, nên phần lớn merge PR và các commit sửa sau review của repo mang tên tài khoản này. Một số PR (#37, #119, #123) do thành viên khác merge.

| Thành viên | Đóng góp | Bằng chứng |
| --- | --- | --- |
| TV1 · Đặng Trần Tiến (`Foster57`) | Tuần 13: 8 endpoint nền tảng (#14 đến #21, từ `6c74a64` đến `e2ae9b2`, PR #35), sửa token cấp trùng khi refresh cùng giây (#16, `b585b40`, PR #44). Tuần 14: lưu run và lịch (#46, `192ec5f`, PR #87), tiếp nhận phân tích và chống trùng (#47, `1fcaee7`), gọi AI (#48, `c79a0ed`), lọc và phân trang lịch (#49, `cb01e45`, PR #90), đổi và hủy bằng `If-Match` (#50, `c0cad0b`), phát sự kiện (#51, `e230493`, PR #92), đối chiếu Swagger live (#52, `f84c12a`, PR #93). Tuần 15: chốt bản ứng viên (#103, `6c5e23b`, PR #122), kịch bản v1 sang v2 (#107, `69feb78`, PR #123), rà soát bảo mật (#106, `21dfab6`, PR #127). `[CHỜ BỔ SUNG TỪ #110]` cho tag phát hành | [07-luu-tru-core-tuan-14.md](07-luu-tru-core-tuan-14.md), [08-tiep-nhan-phan-tich-core-tuan-14.md](08-tiep-nhan-phan-tich-core-tuan-14.md), [10-ma-tran-api-tuan-14.md](10-ma-tran-api-tuan-14.md), [13-ban-ung-vien-tuan-15.md](13-ban-ung-vien-tuan-15.md), [14-chuyen-doi-api-v1-v2.md](14-chuyen-doi-api-v1-v2.md), [15-ra-soat-bao-mat-tuan-15.md](15-ra-soat-bao-mat-tuan-15.md) |
| TV2 · Nguyễn Tiến Dũng (`DungHz`) | Tuần 13: đăng nhập, phòng chat, thêm thành viên (`edc1ae4`, PR #42). Tuần 14: kích hoạt `@AI` (#54, `3a989fd`, PR #74), poll `Location` (#55, `4d37c05`, PR #81), thẻ lịch (#56, `952ae03`, PR #82), đổi và hủy lịch (#57, `1a2838b`, PR #84), hành trình ba vai trò (#58, `9b453d3`, PR #85). Tuần 15: giao diện mới và lịch cá nhân (`4768370`, `3b854c6`, PR #117), gỡ nút demo lịch offline trên `AuthScreen` (`3a18d1d`, PR #119), quản lý thành viên phòng (`59098e7`, PR #120), khởi tạo Quickstart và tài liệu OpenAPI (#108, `4fea110`, PR #126), bí danh múi giờ IANA và gỡ nhãn topbar (`c482dfd`, `ce1e553`, PR #128). `[CHỜ BỔ SUNG TỪ #116]` cho hành trình Web ba phiên | [08-kiem-thu-web-tuan-14.md](08-kiem-thu-web-tuan-14.md), [15-quickstart-api.md](15-quickstart-api.md) |
| TV3 · Đào Minh Tuấn (`MinhTuan16-02`) | Tuần 13: schema Core–AI (`8ed8d98`, PR #36), hội thoại đã chốt giờ (`725bf69`, PR #37), hội thoại cần hỏi lại (`466dd74`, PR #38). Tuần 14: bộ 17 hội thoại có đáp án (#60, `562d1fd`, PR #75), giữ chi tiết khi đổi giờ (#61, `6a9af70`, PR #76), phân biệt hỏi lại và không tạo lịch (#62, `ee3b340`, PR #77), kiểm thử hợp đồng Core–AI (#63, `17d1bd7`, PR #78), script và báo cáo đo chất lượng (#64, `7062863`, PR #79), tài liệu kiến trúc AI (#65, `99f3cbe`, PR #80). Tuần 14–15: `context_builder` và Hybrid Ollama `qwen2.5:3b` có fallback (`38f5702`, PR #97), chốt tích hợp Hybrid (#102, `f8119a2`, PR #118), đo độ trễ bất đồng bộ `@AI` (#105, `90f647f`, `7462d7b`, PR #125). Tổng hợp báo cáo kỹ thuật cuối kỳ (#111) | [05-trien-khai-song-song.md](05-trien-khai-song-song.md), [12-kiem-thu-ai-tuan-15.md](12-kiem-thu-ai-tuan-15.md), [13-do-thoi-gian-xu-ly-ai-tuan-15.md](13-do-thoi-gian-xu-ly-ai-tuan-15.md), [README AI Service](../services/ai/README.md) |
| TV4 · Nguyễn Khắc Tùng (`TKNwork`) | Tuần 13: liên kết Telegram (`1bdeef2`, PR #39), gửi thử Telegram (`9f6e836`, PR #40), hợp đồng sự kiện (`a856ae9`, PR #43), mở rộng smoke Core (`b762991`, PR #45). Tuần 14: Notification N01 đến N05 (#66 đến #70, `023fc0e`, `a353810`, `ff64555`, `4768ec0`, `8e7b17a`, PR #83, #86, #95, #96, #98), tích hợp Gateway N06 (#71, `56d8ff3`, PR #99), báo cáo kiểm thử N07 (#72, `25237ab`, PR #100). Tuần 15: đo tải Gateway (#104, `2ca00f6`, `23001d4`, PR #121), xác minh độc lập Quickstart (#108, `65feb9c`, `a6724d9`, PR #126). Tích hợp chuỗi checkpoint Core Tuần 14 (#47 đến #52) vào MVP (`fe8001d`, PR #101). Sửa sau review ở PR #97 (`7cec000`), #117 (`312426a`), #120 (`a1a0a20`), #125 (`8c05ce7`) và #128 (`9aef85d`). Merge PR và quản trị repository. `[CHỜ BỔ SUNG TỪ #109]` cho hồi quy bản ứng viên cuối kỳ, `[CHỜ BỔ SUNG TỪ #115]` cho Telegram thật | [09-kiem-thu-tich-hop-gateway-tuan-14.md](09-kiem-thu-tich-hop-gateway-tuan-14.md), [11-bao-cao-kiem-thu-tuan-14.md](11-bao-cao-kiem-thu-tuan-14.md), [README của #104](assets/kiem-thu-tuan-15/issue-104/README.md), [15-quickstart-api.md](15-quickstart-api.md) |
