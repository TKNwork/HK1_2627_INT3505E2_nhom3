# Triển khai song song tuần 13

| Phụ trách | Điểm bắt đầu và phụ thuộc | Tiêu chí nghiệm thu |
|---|---|---|
| TV1 · Core và Gateway | `services/core/app/auth.py` xử lý phiên và xác thực. `rooms.py` xử lý quyền và chat. Migration SQL trong `services/core/migrations/`, seed trong `app/seed.py`, tuyến `/api/v1` ở `gateway/default.conf`. Dùng OpenAPI làm hợp đồng chung. | Core qua Gateway dùng PostgreSQL thật. Hai tài khoản chat được, người ngoài nhận `403`, thêm trùng nhận `409`. |
| TV2 · Web | `web/` dùng React và proxy Vite. Bắt đầu với Prism, chuyển mục tiêu proxy sang Gateway khi endpoint có backend. Các dữ liệu mock có thể có ID cố định. | Đăng nhập, thấy phòng đã tham gia, gửi và đọc tin. Chủ phòng thêm thành viên bằng `userId`. |
| TV3 · AI | `services/ai/` có HTTP health. Thống nhất schema nội bộ với TV1 dựa trên hai ví dụ bên dưới. Chạy riêng bằng hội thoại mẫu. | Đầu ra đúng schema cho ca đã chốt và cần làm rõ, có ID tin nhắn làm căn cứ. |
| TV4 · Notification và kiểm thử | `services/notification/worker.py` kiểm tra DB và Redis. Dùng các sự kiện mẫu bên dưới để phát triển worker và luồng liên kết Telegram. Bộ kiểm tra Core ở `tests/smoke_core.py`. | Chạy được bộ kiểm tra Core. Xác minh sự kiện thử và hai tài khoản nhận Telegram khi đã có bot token. |

## Core và Gateway

Năm thao tác đã triển khai gồm đăng nhập, tạo phòng, chủ phòng thêm thành viên, gửi hoặc trả lời tin và đọc lịch sử theo cursor. Các thao tác tuần 13 còn lại gồm đăng ký, refresh, đăng xuất, xem tài khoản hiện tại, tham gia bằng mã mời, liệt kê phòng của mình, xem phòng và danh sách thành viên. Thêm route vào module tương ứng, dùng cùng phương thức và đường dẫn như [API contract](03-api-contract.md), rồi bổ sung ca kiểm thử. Giữ migration đã áp dụng. Mọi đổi schema tiếp theo dùng file SQL có số phiên bản mới. UC quản trị tài khoản nằm ngoài MVP.

## Web

| Màn hình hoặc hành động | API |
|---|---|
| Đăng nhập | `POST /api/v1/sessions` |
| Danh sách phòng | `GET /api/v1/me/groups` · dùng mock trong khi TV1 triển khai |
| Gửi và đọc tin | `POST` và `GET /api/v1/groups/{groupId}/messages` |
| Chủ phòng thêm thành viên | `POST /api/v1/groups/{groupId}/memberships` với `{ "userId": "…" }` |

Web gọi đường dẫn tương đối `/api/v1/...`. Vite proxy đến Gateway mặc định. Để dùng Prism từ container Web, khởi động Prism theo README ở `0.0.0.0:4010` trên máy host, đặt `WEB_API_TARGET=http://host.docker.internal:4010` và `WEB_API_STRIP_PREFIX=true` trong `.env`, rồi chạy `docker compose up -d --force-recreate web`. Nếu Web chạy ngoài Docker, đặt `WEB_API_TARGET=http://127.0.0.1:4010` cùng cờ bỏ tiền tố trong môi trường của Vite. Dùng `npm ci` và `npm run dev` trong `web/` để phát triển ngoài Docker. Khi quay lại Gateway, đặt `WEB_API_TARGET=http://gateway:8080` và `WEB_API_STRIP_PREFIX=false` cho Compose.

## Dữ liệu mẫu AI

Đây là ví dụ cho hợp đồng nội bộ để TV1 và TV3 review. Mỗi tin có ID UUID, thứ tự và nội dung. Múi giờ giúp diễn giải giờ địa phương. `triggerMessageId` chỉ tin gọi AI.

**Ca đã chốt giờ**

```json
{
  "groupId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "triggerMessageId": "11000000-0000-4000-8000-000000000004",
  "timezone": "Asia/Ho_Chi_Minh",
  "messages": [
    {"id":"11000000-0000-4000-8000-000000000001","seq":1,"text":"Họp ngày 02/12/2026 lúc 8h30 nhé?"},
    {"id":"11000000-0000-4000-8000-000000000002","seq":2,"text":"Chuyển sang 10h được không?"},
    {"id":"11000000-0000-4000-8000-000000000003","seq":3,"text":"Chốt 10h ngày 02/12, nhắc trước 15 phút."},
    {"id":"11000000-0000-4000-8000-000000000004","seq":4,"text":"@AI tạo lịch giúp nhóm."}
  ]
}
```

```json
{
  "outcome":"scheduled",
  "evidenceMessageIds":["11000000-0000-4000-8000-000000000003"],
  "reminder":{"title":"Họp nhóm","startsAt":"2026-12-02T10:00:00+07:00","timezone":"Asia/Ho_Chi_Minh","leadMinutes":15},
  "question":null
}
```

**Ca cần hỏi lại**

```json
{
  "groupId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "triggerMessageId":"22000000-0000-4000-8000-000000000003",
  "timezone":"Asia/Ho_Chi_Minh",
  "messages":[
    {"id":"22000000-0000-4000-8000-000000000001","seq":1,"text":"Họp ngày 02/12/2026 lúc 8h30 nhé?"},
    {"id":"22000000-0000-4000-8000-000000000002","seq":2,"text":"Mình chỉ họp được lúc 10h."},
    {"id":"22000000-0000-4000-8000-000000000003","seq":3,"text":"@AI nhóm họp lúc nào?"}
  ]
}
```

```json
{
  "outcome":"needs_clarification",
  "evidenceMessageIds":["22000000-0000-4000-8000-000000000001","22000000-0000-4000-8000-000000000002"],
  "reminder":null,
  "question":"Nhóm chọn họp lúc 8h30 hay 10h ngày 02/12?"
}
```

### Schema trao đổi Core–AI (W13-13)

Hợp đồng nội bộ, không công khai qua Gateway. Định nghĩa trong `services/ai/schemas.py`, mẫu trong `services/ai/samples/`, kiểm tra bằng `services/ai/tests/test_schema.py`. Endpoint HTTP của AI thuộc W13-14.

**Request** (`AnalyzeRequest`): `groupId` (uuid), `triggerMessageId` (uuid), `focusMessageId` (uuid hoặc null), `timezone` (tên IANA), `messages` (`[{id: uuid, seq: integer ≥ 1, text: string}]`, tối thiểu 1 tin, tăng dần theo `seq`). `triggerMessageId` và `focusMessageId` phải thuộc `messages`.

**Response** (`AnalyzeResult`): `outcome` (`scheduled` / `needs_clarification` / `no_action`), `evidenceMessageIds` (uuid[]), `reminder` (`{title, startsAt có offset, timezone, leadMinutes: integer ≥ 0 hoặc null, location?}` hoặc null), `question` (string hoặc null).

| `outcome` | `reminder` | `question` | `evidenceMessageIds` |
|---|---|---|---|
| `scheduled` | bắt buộc | `null` | không rỗng |
| `needs_clarification` | `null` | bắt buộc | không rỗng |
| `no_action` | `null` | `null` | rỗng |

Quy tắc:
- Core lọc bỏ tin nhắn `senderType=ai` trước khi gửi sang AI.
- `evidenceMessageIds` chỉ chứa ID có trong request.
- `leadMinutes` là `null` khi hội thoại không nêu rõ. Core tự áp giá trị mặc định.
- Core tự bổ sung `reminderId`, `status`, `errorCode`, xử lý `Idempotency-Key` và phát sự kiện. AI không làm các việc này.

### Bộ dữ liệu hội thoại tiếng Việt dùng chung (#60)

Tệp chuẩn hóa dùng chung cho AI, Core và Web nằm tại `services/ai/samples/vn_dataset.json` (17 ca hợp lệ theo `AnalyzeRequest`/`AnalyzeResult`, kiểm thử bằng `services/ai/tests/test_vn_dataset.py`).

| Mã ca | `outcome` mong đợi | Nội dung kiểm thử |
| --- | --- | --- |
| `AI-01` | `scheduled` | Chốt giờ rõ ràng kèm nhắc trước 15 phút (tương thích 100% mẫu Tuần 13 `resolved`). |
| `AI-02` | `needs_clarification` | Hai mốc giờ mâu thuẫn cùng ngày, chưa chốt (tương thích 100% mẫu Tuần 13 `clarify`). |
| `AI-03` | `scheduled` | Chốt giờ buổi chiều (`2h30 chiều`) kèm địa điểm, không nêu `leadMinutes` (`null`). |
| `AI-04` | `scheduled` | Chốt ngắn gọn kế thừa đề xuất gần nhất, nhắc trước 1 giờ (`leadMinutes: 60`). |
| `AI-05` | `scheduled` | Đổi giờ (`8h30` → `10h`) rồi chốt ngắn gọn, kế thừa đủ ngày, địa điểm (`Phòng A`) và `leadMinutes: 15`. |
| `AI-06` | `scheduled` | Hai lịch trong cùng hội thoại, dùng `focusMessageId` để chọn nhánh cần tạo lịch. |
| `AI-07` | `scheduled` | Đồng thuận tự nhiên không dùng từ khóa `chốt` (`Ok vậy cứ 15h30 ... nha`). |
| `AI-08` | `needs_clarification` | Bất đồng về ngày họp dù cùng một mốc giờ. |
| `AI-09` | `needs_clarification` | Bất đồng cả ngày lẫn giờ với 3 đề xuất khác nhau. |
| `AI-10` | `needs_clarification` | Có lời chốt ban đầu nhưng bị phản đối ngay sau đó và chưa chốt lại (`needsBusinessDecisionA03: true`, liên quan #62). |
| `AI-11` | `no_action` | Phủ định chốt giờ tường minh (`Chưa chốt ...`). |
| `AI-12` | `no_action` | Hội thoại tán gẫu không có lịch hẹn. |
| `AI-13` | `scheduled` | Chốt ban đầu -> bị phản đối -> xác nhận mới chốt giờ cuối (`needsBusinessDecisionA03: true`, liên quan #62). |
| `AI-14` | `scheduled` | Nêu cấu hình nhắc trước (`nhắc trước 15 phút`) ngay trong chính tin gọi `@ai`. |
| `AI-15` | `scheduled` | Lời chốt họp `10h` sau tin ngoài lề rủ đi ăn `19h30`, giữ đúng ngày `14/12`, `10h` và `location: Phòng A`. |
| `AI-16` | `needs_clarification` | Yêu cầu đặt lịch có giờ nhưng thiếu ngày (`needsBusinessDecisionA03: true`, cần chốt giữa `needs_clarification`/`no_action` ở #62). |
| `AI-17` | `needs_clarification` | Yêu cầu đặt lịch có ngày và địa điểm nhưng thiếu giờ (`needsBusinessDecisionA03: true`, cần chốt ở #62). |

Từ thư mục gốc của Git repository, Core/Web có thể liệt kê hoặc chạy lại một ca cụ thể:

```powershell
python "BTL nhom 3/services/ai/run_demo.py" --list-cases
python "BTL nhom 3/services/ai/run_demo.py" --case AI-04
```

### Quy tắc phân biệt hỏi lại và không cần tạo lịch (#62)

Đầu ra của `services/ai/analyzer.py` được quyết định theo bảng dưới đây (kiểm thử tự động tại `services/ai/tests/test_clarify_rules.py` và đạt 17/17 ca khớp hoàn toàn trên `services/ai/samples/vn_dataset.json`):

| Mã luật | Ý định đặt lịch | Tình trạng thống nhất | Thông tin ngày/giờ/phụ | `outcome` | Quy tắc đầu ra (`reminder`, `question`, `evidenceMessageIds`) | Mã ca kiểm thử |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | Có | Đã chốt (từ khóa chốt hoặc đồng thuận tự nhiên), không bị phản đối sau đó | Đủ ngày + giờ (thiếu `location` hoặc `leadMinutes` vẫn hợp lệ -> `null`) | `scheduled` | `reminder` đầy đủ (`location`/`leadMinutes` có thể `null`), `question=null`, `evidenceMessageIds` chứa tin chốt (+ tin đề xuất giờ nếu kế thừa). | `AI-01`, `AI-03`–`AI-07`, `AI-14`, `AI-15` |
| R2 | Có | Chốt cũ -> bị phản đối/đề xuất mốc mới -> **có lời xác nhận mới chốt lại** | Đủ ngày + giờ theo lời chốt mới nhất | `scheduled` | Tạo lịch theo lời chốt mới nhất, `question=null`, `evidenceMessageIds` gắn với lời chốt mới nhất. | `AI-13` |
| R3 | Có | Chốt cũ -> bị phản đối/đề xuất mốc mới và **chưa chốt lại** | Có mốc mâu thuẫn hoặc bị bác bỏ sau lời chốt | `needs_clarification` | `reminder=null`, `question` nêu rõ các lựa chọn cạnh tranh (hoặc hỏi chọn lại mốc), `evidenceMessageIds` gồm tin chốt cũ và tin phản đối. | `AI-10` |
| R4 | Có | Chưa chốt, có từ 2 đề xuất giờ và/hoặc ngày cạnh tranh trở lên | Bất đồng giờ, bất đồng ngày hoặc cả hai | `needs_clarification` | `reminder=null`, `question` liệt kê đủ các lựa chọn, `evidenceMessageIds` gồm đúng các tin bất đồng. | `AI-02`, `AI-08`, `AI-09` |
| R5 | Có | Đã chốt/yêu cầu đặt lịch | Có giờ, **thiếu ngày** | `needs_clarification` | `reminder=null`, `question` hỏi bổ sung ngày, `evidenceMessageIds` gồm tin chốt (+ tin nguồn giờ nếu kế thừa). | `AI-16` |
| R6 | Có | Đã chốt/yêu cầu đặt lịch | Có ngày (có thể kèm `location`), **thiếu giờ** | `needs_clarification` | `reminder=null`, `question` hỏi bổ sung giờ, `evidenceMessageIds` gồm tin chốt (+ tin nguồn ngày nếu kế thừa). | `AI-17` |
| R7 | Có / Nêu giờ | Phủ định chốt tường minh (`chưa chốt`, `không chốt`, `không đồng ý`...) và không có lời chốt lại sau đó | Bất kỳ | `no_action` | `reminder=null`, `question=null`, `evidenceMessageIds=[]`. | `AI-11` |
| R8 | Không rõ / Ngoài chủ đề / 1 đề xuất chưa chốt | Hội thoại tán gẫu, thiếu cả ngày lẫn giờ, hoặc chỉ có 1 đề xuất đơn lẻ chưa chốt & không có mâu thuẫn | Không đủ căn cứ hoặc chưa có đồng thuận/mâu thuẫn | `no_action` | `reminder=null`, `question=null`, `evidenceMessageIds=[]`. | `AI-12` |

**Ví dụ JSON bàn giao cho Core/Web:**

- Nhánh `needs_clarification` — hai đề xuất cạnh tranh: xem `services/ai/samples/clarify.request.json` và `services/ai/samples/clarify.response.json` (ở mục trên).
- Nhánh `needs_clarification` — thiếu thông tin bắt buộc (thiếu giờ ở `AI-17`, hoặc phản đối sau lời chốt ở `AI-10`):

```json
{
  "outcome": "needs_clarification",
  "evidenceMessageIds": [
    "18000000-0000-4000-8000-000000000002"
  ],
  "reminder": null,
  "question": "Nhóm định họp ngày 19/12 tại Phòng B lúc mấy giờ?"
}
```

- Nhánh `no_action` — hội thoại ngoài chủ đề (`AI-12`, cặp mẫu cố định tại `services/ai/samples/no_action.request.json` và `services/ai/samples/no_action.response.json`):

```json
{
  "outcome": "no_action",
  "evidenceMessageIds": [],
  "reminder": null,
  "question": null
}
```

### Kiểm thử hợp đồng Core–AI và ID bằng chứng (#63)

Bộ kiểm thử hợp đồng nằm tại `services/ai/tests/test_contract.py`, kiểm tra đồng thời model (`AnalyzeRequest`, `AnalyzeResult`, `validate_pair` trong `services/ai/schemas.py`) và biên HTTP (`POST /internal/analyze` trong `services/ai/main.py`).

**Ba nhóm lỗi hợp đồng và cách Core (C03 #48) nhận diện:**

| Nhóm lỗi | Nguyên nhân / Ca kiểm thử chính | Phản hồi từ AI / Điểm bắt lỗi | Hành vi khuyến nghị cho Core (C03 #48) |
| --- | --- | --- | --- |
| **Nhóm A — Request sai hợp đồng** | `seq` trùng/đảo thứ tự/nhỏ hơn `1`; `id` tin nhắn trùng; `timezone` không thuộc IANA; `triggerMessageId` hoặc `focusMessageId` không nằm trong `messages`; `messages` rỗng; gửi thừa trường ngoài hợp đồng (ví dụ `senderType`). | AI trả HTTP `422` (`detail` liệt kê trường lỗi từ Pydantic). | Lọc bỏ `senderType=ai` và chỉ ánh xạ `{id, seq, text}` theo `seq` tăng dần trước khi gọi AI; không gửi nếu `triggerMessageId` không thuộc danh sách sau lọc. Nếu nhận `422`, ghi `AnalysisRun.status = "failed"` (ví dụ `errorCode = "AI_INVALID_REQUEST"`). |
| **Nhóm B — Response sai cấu trúc** | `scheduled` thiếu `reminder`/có `question`/rỗng `evidenceMessageIds`; `needs_clarification` thiếu `question`/có `reminder`/rỗng `evidenceMessageIds`; `no_action` có `evidenceMessageIds` không rỗng hoặc có `reminder`/`question`; `startsAt` thiếu offset múi giờ; `leadMinutes < 0`; `evidenceMessageIds` trùng UUID; thừa trường lạ. | Biên AI tự validate bằng `response_model=AnalyzeResult`; phía Core bắt khi parse JSON trả về thành `AnalyzeResult` (hoặc schema tương đương). | Không tạo `Reminder` hay tin hỏi lại; cập nhật `AnalysisRun.status = "failed"` với `errorCode = "AI_INVALID_RESPONSE"`. |
| **Nhóm C — `evidenceMessageIds` lạ** | Response đúng cấu trúc `AnalyzeResult` nhưng có ít nhất 1 UUID không nằm trong `request.messages`. | AI trả HTTP 500 với mã INVALID_AI_OUTPUT trong detail.code, dù lỗi được phát hiện trong analyzer hay tại biên HTTP. Phía Core vẫn cần đối chiếu lại tập ID đã gửi. | Từ chối kết quả, không tạo `Reminder` hay tin AI; cập nhật `AnalysisRun.status = "failed"` với `errorCode = "AI_INVALID_EVIDENCE"` (hoặc `"INVALID_AI_OUTPUT"`). |

**Lưu ý phối hợp C03 (#48):** Trong lần kiểm thử phần AI của #63, `services/core/` chưa có endpoint `POST /api/v1/groups/{groupId}/analysis-runs` và chưa gọi `http://ai:8001/internal/analyze`, nên kiểm thử thực tế qua biên HTTP được xác minh trực tiếp vào AI Service (`uvicorn main:app --port 8001`). Khi TV1 hoàn tất C03, chạy lại 1 lượt thật từ Core sang AI với hội thoại có xen tin `senderType=ai`.

```powershell
python -m pip install -r "BTL nhom 3/services/ai/requirements.txt" pytest httpx tzdata
python -m pytest "BTL nhom 3/services/ai/tests" -v
```

## Dữ liệu mẫu Notification

### Hợp đồng sự kiện lịch nhắc (W13-18)

Core phát một đối tượng JSON cho mỗi lần tạo, đổi hoặc hủy lịch. Notification xác thực bằng [model `ReminderEvent`](../services/notification/worker.py). Cả bảy trường đều bắt buộc và schema từ chối trường bổ sung.

| Trường | Kiểu JSON | Ý nghĩa |
| --- | --- | --- |
| `eventId` | Chuỗi UUID | ID của một sự kiện nghiệp vụ. Core cấp ID mới khi tạo sự kiện và dùng lại ID đó cùng payload khi phát lại. |
| `type` | `reminder.created`, `reminder.updated` hoặc `reminder.cancelled` | Hành động đã xảy ra trên lịch. |
| `reminderId` | Chuỗi UUID | ID của lịch trong Core. Giữ nguyên qua các phiên bản của cùng một lịch. |
| `groupId` | Chuỗi UUID | ID phòng chat của lịch trong Core. |
| `version` | Số nguyên JSON từ `1` trở lên | Giá trị `Reminder.version` sau thay đổi. Core bắt đầu từ `1` khi tạo và tăng khi cập nhật hoặc hủy thành công. |
| `sendAt` | Chuỗi thời điểm ISO 8601 có độ lệch múi giờ hoặc `Z`, hoặc `null` | Với `created` và `updated`, đây là thời điểm gửi do Core tính từ `startsAt` và `leadMinutes`. Với `cancelled`, trường này bắt buộc có giá trị `null`. |
| `recipientUserIds` | Mảng chuỗi UUID | Danh sách ID tài khoản Core hưởng nhắc ở phiên bản này. Khi mảng rỗng, phiên bản đó không có người nhận. Chat ID Telegram được tra tại Notification. |

Ba mẫu mô tả cùng một `reminderId` và `groupId`, với ba `eventId` khác nhau.

| Mẫu JSON | Phiên bản | Kết quả mong đợi |
| --- | ---: | --- |
| [Tạo lịch](../services/notification/samples/reminder.created.json) | 1 | Gửi lúc 09h45 ngày 02/12, theo múi giờ `+07:00`. |
| [Đổi lịch](../services/notification/samples/reminder.updated.json) | 2 | Thay giờ gửi bằng 10h45 cùng ngày. |
| [Hủy lịch](../services/notification/samples/reminder.cancelled.json) | 3 | Hủy lượt gửi chưa thực hiện của lịch theo `reminderId` và `version`. |

TV1 và TV4 dùng [note triển khai cạnh `ReminderEvent`](../services/notification/REMINDER_EVENT_CONTRACT.md) để tra cách phát lại, chọn người nhận, tính `sendAt` và áp dụng các phiên bản.

**Kiểm tra các mẫu.** Từ `BTL nhom 3`, sau khi đã build và chạy Notification, đưa từng đối tượng vào validator qua stdin.

```powershell
foreach ($kind in @('created', 'updated', 'cancelled')) {
  Get-Content -Raw "services/notification/samples/reminder.$kind.json" |
    docker compose exec -T notification python -m worker --validate-event
  if ($LASTEXITCODE -ne 0) { throw "Mẫu $kind không hợp lệ." }
}
```

Chế độ `--validate-event` chỉ kiểm tra JSON. Chạy `docker compose exec -T notification python -m worker` khi cần kiểm tra kết nối PostgreSQL và Redis.

### Liên kết tài khoản với Telegram (W13-16)

Notification tự chạy migration khi container khởi động. API nội bộ dùng header `X-Internal-Api-Key` lấy từ `NOTIFICATION_INTERNAL_API_KEY`. Hai thao tác có thể dùng trực tiếp ở cổng Notification local để thử. Core sẽ gọi chúng qua `http://notification:8003` khi tích hợp.

| Thao tác | Hợp đồng nội bộ đề xuất cho TV1 |
| --- | --- |
| `POST /internal/v1/telegram/link-codes` | Nhận `{"userId":"<UUID>"}`. Trả `201` với `deepLink` và `expiresAt`. Mã có hiệu lực 10 phút. Tạo mã mới làm mã đang chờ cũ hết hiệu lực. Tài khoản đã liên kết trả `409`. |
| `GET /internal/v1/telegram/links/{userId}` | Trả `200` với `linked` và `linkedAt`. Khi chưa liên kết, `linked` là `false` và `linkedAt` là `null`. |

Khóa sai hoặc thiếu khi API đã được cấu hình trả `401`. UUID sai trả `422`. Khi thiếu khóa cấu hình, API trả `503`. Tạo mã cũng trả `503` nếu thiếu username bot hợp lệ. Mỗi tài khoản SmartSchedule liên kết với một chat Telegram riêng. Notification lưu mã dưới dạng hash, giữ `telegram_chat_id` trong DB và chỉ xác nhận `/start` từ chat riêng của tài khoản Telegram.

**Kiểm thử với Telegram mô phỏng.** Trong `.env` local, đặt `TELEGRAM_BOT_USERNAME=SmartScheduleDemoBot` cho ca mock và một giá trị ngẫu nhiên cho `NOTIFICATION_INTERNAL_API_KEY`. Có thể để `TELEGRAM_BOT_TOKEN` trống. Từ thư mục `BTL nhom 3`, dùng dự án Compose riêng và chọn cổng host đang rảnh nếu cần.

```powershell
docker compose -p smartschedule-link-test up -d --build --wait core notification
$notificationPath = (Resolve-Path './services/notification').Path
docker compose -p smartschedule-link-test run --rm --no-deps -T -v "${notificationPath}:/review:ro" notification python -m unittest discover -s /review/tests -v
docker compose -p smartschedule-link-test down
```

Bộ kiểm thử đăng ký hai tài khoản demo riêng qua Core, giả lập Telegram gửi `/start`, kiểm tra trạng thái Notification và lưu dữ liệu trên PostgreSQL. Không bật poller Telegram trong bài test.

**Thử với bot thật.** Tạo bot thử bằng BotFather. Điền `TELEGRAM_BOT_USERNAME` và `TELEGRAM_BOT_TOKEN` vào `.env` local, rồi chạy lại `docker compose up -d --build --wait core notification`. Dùng bot thử dành riêng cho một poller và chưa cấu hình webhook. Chạy lệnh sau trong một terminal để nhận cập nhật Telegram.

```powershell
docker compose exec notification python -m telegram_bot
```

Trong terminal khác, dùng hai UUID tài khoản từ `docker compose exec -T core python -m app.seed`. Chạy lần lượt với mỗi UUID, mở `deepLink` bằng một tài khoản Telegram thử khác nhau và bấm **Start**. Gọi lệnh đọc trạng thái sau khi bot xác nhận. Nếu đổi `NOTIFICATION_PORT`, cập nhật `$base` tương ứng.

```powershell
$keyLine = Get-Content .env | Where-Object { $_ -like 'NOTIFICATION_INTERNAL_API_KEY=*' } | Select-Object -First 1
$key = $keyLine.Substring('NOTIFICATION_INTERNAL_API_KEY='.Length)
$headers = @{ 'X-Internal-Api-Key' = $key }
$base = 'http://127.0.0.1:8003/internal/v1/telegram'
$accountId = '<UUID tài khoản demo>'
Invoke-RestMethod "$base/link-codes" -Method Post -Headers $headers -ContentType 'application/json' -Body (@{userId=$accountId} | ConvertTo-Json)
# Mở deepLink bằng Telegram và bấm Start, rồi chạy lệnh đọc trạng thái.
Invoke-RestMethod "$base/links/$accountId" -Headers $headers
```

Kết quả mong đợi cho cả hai tài khoản là `linked: true` và `linkedAt` có giá trị. [Telegram Bot API và cách nhận cập nhật](https://core.telegram.org/bots/api#getupdates) · [Telegram deep links](https://core.telegram.org/bots/features#deep-linking)

**Điểm phối hợp với TV1.** Chốt đường dẫn và schema cho API công khai trên Core. Core cần xác thực phiên và lấy `userId` từ người đang đăng nhập trước khi gọi Notification bằng khóa nội bộ. Giữ khóa và chat ID Telegram ở phía server. OpenAPI công khai hiện chưa có hai thao tác này.

### Gửi tin thử Telegram (W13-17)

Chạy CLI `send_test_message` trong Notification với UUID của từng tài khoản SmartSchedule đã liên kết. CLI tra chat từ Notification PostgreSQL, xác minh bot trong `.env` và gọi Telegram một lần cho mỗi UUID khác nhau. Lệnh báo kết quả theo từng UUID. Khi Telegram chấp nhận tin, kết quả gồm `telegramMessageId` và `acceptedAt` để lưu làm bằng chứng. Người nhận xác nhận riêng rằng đã thấy tin. [Telegram Bot API](https://core.telegram.org/bots/api#sendmessage)

**Kiểm thử mock.** Chạy cùng stack kiểm thử PostgreSQL của W13-16, với lệnh `python -m unittest discover -s /review/tests -v` bên trong container. Các ca gửi tin mock bao gồm hai tài khoản đã liên kết, tài khoản chưa liên kết, Telegram từ chối, kết quả chưa xác định và UUID bị lặp.

**Thử thật với dữ liệu đã liên kết.** Từ `BTL nhom 3`, giữ nguyên project và volume đã dùng cho W13-16. Ví dụ sau dùng project `smartschedule-telegram-demo`. Xác minh hai UUID là `owner` và `member` đã liên kết trong project đó. Đặt token đang dùng của bot trong `.env` local. Chạy lệnh một lần và lưu kết quả vào tệp ở thư mục tạm của máy.

```powershell
$ownerId = '<UUID owner đã liên kết>'
$memberId = '<UUID member đã liên kết>'
$evidence = Join-Path $env:TEMP 'smartschedule-w13-30-evidence.jsonl'
docker compose -p smartschedule-telegram-demo run --rm --no-deps --build -T notification `
  python -m send_test_message --user-id $ownerId --user-id $memberId | Tee-Object -FilePath $evidence
```

Lệnh chạy một container riêng và dùng Notification DB của project demo. `not_linked` nghĩa là chưa có liên kết. `telegram_rejected` kèm mã lỗi Telegram. `delivery_unknown` nghĩa là chưa xác định được kết quả gửi. Nếu gặp trạng thái này, kiểm tra chat trước khi gửi lại để tránh trùng. Chỉ chạy lại cho tài khoản cần thử lại. Khi bàn giao, dùng kết quả `accepted` và xác nhận của hai người nhận. Giữ token, khóa nội bộ và Telegram chat ID trong cấu hình hoặc database local.
