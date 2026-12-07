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

### Đánh giá chất lượng và tổng hợp lỗi nghiệp vụ (#64)

Đánh giá bộ luật tiếng Việt hiện tại (`services/ai/analyzer.py`) trên tập 17 ca chuẩn hóa (`services/ai/samples/vn_dataset.json`, không dùng LLM ở Pha 1).

**Cố định phiên bản chạy đo và lệnh tái tạo:**
- **Commit của analyzer và bộ mẫu:** `36147cc02f071b27917d8d9fa482c530e637dd50` trên `main`. Script ghi commit của checkout thực tế mỗi lần chạy.
- **Bộ ca kiểm thử:** `services/ai/samples/vn_dataset.json` — phiên bản `1.0`, SHA-256 rút gọn `1c5ebde4b3f7` (`17` ca: `AI-01`..`AI-17`)
- **Script chạy độc lập:** `services/ai/evaluate_dataset.py` (kiểm thử đơn vị tại `services/ai/tests/test_evaluate_dataset.py`)

```powershell
python "BTL nhom 3/services/ai/evaluate_dataset.py"
python "BTL nhom 3/services/ai/evaluate_dataset.py" --format json
```

**Tiêu chí "đúng cả ca":** một ca được tính là đúng chỉ khi `validate_pair(request, actual)` không báo lỗi hợp đồng **và** `actual` khớp hoàn toàn `expected` trên cả 6 trường: `outcome`, `startsAt` (đúng thời điểm và offset múi giờ), `leadMinutes`, `location`, `question` và `evidenceMessageIds` (đúng tập và thứ tự UUID). Khi có sai lệch, lỗi được tách bạch làm hai nhóm: nếu `outcome` sai thì tính vào **lỗi phân loại (`outcome`)**; chỉ khi `outcome` đã đúng mới đếm riêng từng **lỗi trích xuất trường**.

**Tổng hợp theo 3 nhánh `outcome` (tổng 3 nhánh khớp tổng `17` ca chạy):**

| Nhánh `outcome` | Số ca đúng | Tổng số ca | Tỷ lệ đúng | Lỗi phân loại (`outcome`) | Ca lỗi trích xuất trường |
| --- | ---: | ---: | ---: | ---: | ---: |
| `scheduled` | 9 | 9 | 100.0% | 0 | 0 |
| `needs_clarification` | 6 | 6 | 100.0% | 0 | 0 |
| `no_action` | 2 | 2 | 100.0% | 0 | 0 |
| **Tổng cộng** | **17** | **17** | **100.0%** | **0** | **0** |

**Phân loại lỗi chi tiết (tách lỗi phân loại và lỗi trích xuất trường):**

| Nhóm / Trường lỗi | Số lượng | Danh sách mã ca |
| --- | ---: | --- |
| Lỗi phân loại (`outcome`) | 0 | — |
| Lỗi trích xuất `startsAt` | 0 | — |
| Lỗi trích xuất `location` | 0 | — |
| Lỗi trích xuất `leadMinutes` | 0 | — |
| Lỗi trích xuất `question` | 0 | — |
| Lỗi trích xuất `evidenceMessageIds` | 0 | — |
| Lỗi hợp đồng (`validate_pair`) | 0 | — |
| Lỗi chạy bộ phân tích | 0 | — |

**Bảng đối chiếu `expected` / `actual` từng ca (`E=A` nghĩa là `expected` và `actual` khớp nhau hoàn toàn):**

| Mã ca | `outcome` | `startsAt` | `leadMinutes` | `location` | `question` | `evidenceMessageIds` | Kết quả |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `AI-01` | E=A: `scheduled` | E=A: `2026-12-02T10:00:00+07:00` | E=A: `15` | E=A: `null` | E=A: `null` | E=A: `11000000-0000-4000-8000-000000000003` | Đúng |
| `AI-02` | E=A: `needs_clarification` | E=A: `null` | E=A: `null` | E=A: `null` | E=A: Nhóm chọn họp lúc 8h30 hay 10h ngày 02/12? | E=A: `22000000-0000-4000-8000-000000000001`, `22000000-0000-4000-8000-000000000002` | Đúng |
| `AI-03` | E=A: `scheduled` | E=A: `2026-12-05T14:30:00+07:00` | E=A: `null` | E=A: phòng B204 | E=A: `null` | E=A: `03000000-0000-4000-8000-000000000002` | Đúng |
| `AI-04` | E=A: `scheduled` | E=A: `2026-12-06T10:30:00+07:00` | E=A: `60` | E=A: `null` | E=A: `null` | E=A: `04000000-0000-4000-8000-000000000001`, `04000000-0000-4000-8000-000000000002`, `04000000-0000-4000-8000-000000000003` | Đúng |
| `AI-05` | E=A: `scheduled` | E=A: `2026-12-08T10:00:00+07:00` | E=A: `15` | E=A: Phòng A | E=A: `null` | E=A: `05000000-0000-4000-8000-000000000001`, `05000000-0000-4000-8000-000000000003` | Đúng |
| `AI-06` | E=A: `scheduled` | E=A: `2026-12-09T09:00:00+07:00` | E=A: `20` | E=A: `null` | E=A: `null` | E=A: `06000000-0000-4000-8000-000000000002` | Đúng |
| `AI-07` | E=A: `scheduled` | E=A: `2026-12-11T15:30:00+07:00` | E=A: `null` | E=A: `null` | E=A: `null` | E=A: `07000000-0000-4000-8000-000000000002` | Đúng |
| `AI-08` | E=A: `needs_clarification` | E=A: `null` | E=A: `null` | E=A: `null` | E=A: Nhóm chọn họp lúc 9h ngày 12/12 hay 13/12? | E=A: `08000000-0000-4000-8000-000000000001`, `08000000-0000-4000-8000-000000000002` | Đúng |
| `AI-09` | E=A: `needs_clarification` | E=A: `null` | E=A: `null` | E=A: `null` | E=A: Nhóm chọn họp lúc 8h30, 10h hay 14h vào ngày 12/12 hay 13/12? | E=A: `09000000-0000-4000-8000-000000000001`, `09000000-0000-4000-8000-000000000002`, `09000000-0000-4000-8000-000000000003` | Đúng |
| `AI-10` | E=A: `needs_clarification` | E=A: `null` | E=A: `null` | E=A: `null` | E=A: Nhóm chọn họp lúc 9h hay 15h ngày 14/12? | E=A: `10000000-0000-4000-8000-000000000002`, `10000000-0000-4000-8000-000000000003` | Đúng |
| `AI-11` | E=A: `no_action` | E=A: `null` | E=A: `null` | E=A: `null` | E=A: `null` | E=A: `[]` | Đúng |
| `AI-12` | E=A: `no_action` | E=A: `null` | E=A: `null` | E=A: `null` | E=A: `null` | E=A: `[]` | Đúng |
| `AI-13` | E=A: `scheduled` | E=A: `2026-12-16T14:30:00+07:00` | E=A: `null` | E=A: `null` | E=A: `null` | E=A: `14000000-0000-4000-8000-000000000004` | Đúng |
| `AI-14` | E=A: `scheduled` | E=A: `2026-12-18T20:00:00+07:00` | E=A: `15` | E=A: `null` | E=A: `null` | E=A: `15000000-0000-4000-8000-000000000002`, `15000000-0000-4000-8000-000000000003` | Đúng |
| `AI-15` | E=A: `scheduled` | E=A: `2026-12-14T10:00:00+07:00` | E=A: `null` | E=A: Phòng A | E=A: `null` | E=A: `16000000-0000-4000-8000-000000000001`, `16000000-0000-4000-8000-000000000003` | Đúng |
| `AI-16` | E=A: `needs_clarification` | E=A: `null` | E=A: `null` | E=A: `null` | E=A: Nhóm định họp lúc 10h vào ngày nào? | E=A: `17000000-0000-4000-8000-000000000002` | Đúng |
| `AI-17` | E=A: `needs_clarification` | E=A: `null` | E=A: `null` | E=A: `null` | E=A: Nhóm định họp ngày 19/12 tại Phòng B lúc mấy giờ? | E=A: `18000000-0000-4000-8000-000000000002` | Đúng |

**Tổng hợp lỗi nghiệp vụ đã sửa từ baseline Tuần 13 sang A02 (#61) và A03 (#62) (kèm khóa hợp đồng A04 #63):**

| Mã lỗi | Issue sửa | Input tối thiểu tái hiện | Kết quả trước (Baseline W13 / trước sửa) | Kết quả sau | Kiểm thử hồi quy tương ứng |
| --- | --- | --- | --- | --- | --- |
| `B-01` | A02 (#61) | `"Lùi sang 10h30..."` -> `"Nhất trí, nhắc trước 1 giờ nhé."` (`AI-04`) | `_extract_time` bắt nhầm `"1 giờ"` trong cụm nhắc trước thành `01:00` và thiếu ID tin `10h30`. | Loại `_LEAD_RE` trước khi tách giờ -> `10:30`, `leadMinutes=60`, giữ ID tin đề xuất, tin đổi giờ và tin chốt. | [`test_keep_details.py`](../services/ai/tests/test_keep_details.py) (`test_ai04_lead_duration_in_hours_not_misread_as_meeting_time`) |
| `B-02` | A02 (#61) | `"Họp 08/12/2026 lúc 8h30 tại Phòng A nhé mọi người"` -> `"Chốt 10h"` (`AI-05`, `AI-15`) | Regex địa điểm dính tiểu từ cuối câu (`"Phòng A nhé mọi người"`), chưa lọc ngữ cảnh khi kế thừa. | Cắt sạch tiểu từ cuối câu (`_LOCATION_TRAILING_RE`), giữ đúng `location="Phòng A"`, `leadMinutes=15` (hoặc `null` nếu không nêu). | [`test_keep_details.py`](../services/ai/tests/test_keep_details.py) (`test_reschedule_keeps_date_location_and_lead_minutes`, `test_reschedule_without_lead_minutes_returns_null`, `test_ai15_location_strips_trailing_particles`) |
| `B-03` | A02 (#61) | Hai lịch chốt trong cùng phòng (`09/12 9h` và `10/12 18h`) với `focusMessageId` trỏ lịch 1 (`AI-06`) | Bỏ qua `focusMessageId`, luôn lấy tin chốt mới nhất -> tạo nhầm lịch `18h 10/12`. | Cắt `scoped_messages` đến `focusMessageId` -> tạo đúng lịch `09:00 09/12`, vẫn nhận `leadMinutes` nêu ở tin `@ai`. | [`test_keep_details.py`](../services/ai/tests/test_keep_details.py) (`test_ai06_focus_message_id_isolates_schedule_and_allows_trigger_lead_minutes`) |
| `B-04` | A02 (#61) | `"Ok vậy cứ 15h30 ngày 11/12/2026 nha cả nhà."` (`AI-07`) | Chỉ nhận từ khóa cứng `chốt/nhất trí/...` -> trả `no_action`. | Thêm `_NATURAL_CONFIRM_RE` có loại trừ câu hỏi nghi vấn và câu tiếp lời sau phủ định -> `scheduled 15:30`, không bắt nhầm tán gẫu. | [`test_keep_details.py`](../services/ai/tests/test_keep_details.py) (`test_ai07_natural_confirmation_does_not_false_positive_on_negation_followup_or_banter`) |
| `B-05` | A02 (#61) | Xen tin `"Ngoài lề xíu, tối 15/12 lúc 19h30 đi ăn tại Quán B..."` trước lời chốt họp (`AI-15`) | Tin ngoài lề chứa giờ/ngày/địa điểm khác làm lệch giá trị kế thừa của lịch họp. | Thêm `_is_off_topic_message` lọc tin ngoài lề khỏi `relevant_prior` và `_detect_clarification` -> giữ đúng lịch họp. | [`test_keep_details.py`](../services/ai/tests/test_keep_details.py) (`test_off_topic_message_with_other_time_does_not_skew_short_confirmation`) |
| `B-06` | A02 (#61) | `"Chốt 20h ngày 18/12/2026 luôn."` -> `"@ai tạo lịch giúp nhóm, nhắc trước 15 phút."` (`AI-14`) | Đọc được số phút nhắc từ tin `@ai`, nhưng danh sách căn cứ chỉ có tin chốt giờ. | Ưu tiên `confirmed_msg -> trigger_msg -> relevant_prior` -> trả `leadMinutes=15` và giữ ID tin gọi `@ai`. | [`test_keep_details.py`](../services/ai/tests/test_keep_details.py) (`test_vn_dataset_all_17_cases_match_expected[AI-14]`) |
| `B-07` | A03 (#62) | `"Chốt 9h ngày 14/12/2026"` -> `"Khoan, 9h mình kẹt..., chuyển sang 15h được không?"` (`AI-10`, `AI-13`) | Bỏ qua phản đối sau lời chốt, vẫn trả `scheduled 09:00`. | Có phản đối chưa chốt lại -> `needs_clarification` (`AI-10`); có lời chốt mới sau phản đối -> `scheduled` theo mốc mới nhất (`AI-13`). | [`test_clarify_rules.py`](../services/ai/tests/test_clarify_rules.py) (`test_r2_reconfirmation_after_objection_schedules_latest_time`, `test_r3_objection_after_confirmation_with_counter_time_needs_clarification`, `test_r3_objection_after_confirmation_without_counter_time_needs_clarification`) |
| `B-08` | A03 (#62) | `"Chốt họp lúc 10h luôn"` (thiếu ngày, `AI-16`) hoặc `"Chốt ngày 19/12/2026 tại Phòng B"` (thiếu giờ, `AI-17`) | Thiếu 1 trong 2 trường ngày/giờ bị trả `no_action` im lặng. | Thiếu cả 2 -> `no_action`; thiếu đúng 1 trong 2 -> `needs_clarification` hỏi bổ sung ngày hoặc giờ (kèm địa điểm nếu có). | [`test_clarify_rules.py`](../services/ai/tests/test_clarify_rules.py) (`test_r5_confirmed_missing_date_needs_clarification`, `test_r6_confirmed_missing_time_with_and_without_location_needs_clarification`) |
| `B-09` | A03 (#62) | `"Chốt 10h ngày 15/12/2026"` -> `"Chưa chốt 10h ngày 15/12/2026 đâu"` (`AI-11` mở rộng) | `confirmed_idx` cũ không bị hủy khi xuất hiện phủ định chốt tường minh ở sau. | Reset `confirmed_idx = None` khi gặp `_NEGATED_CONFIRM_RE` -> `no_action`, `evidenceMessageIds=[]`. | [`test_clarify_rules.py`](../services/ai/tests/test_clarify_rules.py) (`test_r7_explicit_negated_confirmation_returns_no_action`) |
| `B-10` | A04 (#63) | Request sai (`seq` trùng/ngược, `timezone` sai, thừa `senderType`) hoặc `evidenceMessageIds` lạ | Chưa có bộ test hợp đồng tự động khóa đủ 3 nhóm lỗi biên HTTP Core–AI. | Khóa đủ Nhóm A (`422`), Nhóm B (`ValidationError`), Nhóm C (`validate_pair` + HTTP `500 INVALID_AI_OUTPUT`). | [`test_contract.py`](../services/ai/tests/test_contract.py) (`test_group_a_*`, `test_group_b_*`, `test_group_c_*`, `test_http_endpoint_passes_contract_on_all_17_vn_dataset_cases`) |

**Giới hạn và lỗi mở ngoài phạm vi 17 ca chuẩn hóa:**

| Mã giới hạn | Mô tả | Tác động | Người theo dõi | Mức ảnh hưởng demo |
| --- | --- | --- | --- | --- |
| `L-01` | Chưa phân giải ngày/giờ tương đối (`"tối mai"`, `"thứ 6 tuần sau"`, `"chiều thứ 4"`). | Nếu người dùng gõ ngày tương đối mà không ghi `dd/mm/yyyy`, AI trả `needs_clarification` (thiếu ngày) hoặc `no_action`. | TV3 (AI — Pha 2 `context_builder` + LLM) | **Trung bình** — kịch bản demo Tuần 14 dùng ngày tuyệt đối `dd/mm/yyyy` theo `vn_dataset.json`. |
| `L-02` | Chưa xử lý teencode, viết tắt không dấu hoặc lỗi chính tả mạnh (`"chot 9h mai nhe"`, `"k di dc"`, `"p.B204"`). | Bộ regex có dấu có thể bỏ sót lời chốt, phản đối hoặc địa điểm trong hội thoại không dấu. | TV3 (AI — Pha 2 LLM + fine-tune) | **Thấp–Trung bình** — tránh nhập teencode không dấu khi demo Pha 1. |
| `L-03` | Câu chỉ ghi `dd/mm` không có năm trong toàn hội thoại sẽ suy năm theo `datetime.now(tz).year`. | Kết quả phụ thuộc năm hiện tại của máy chạy nếu không có ít nhất 1 tin nêu năm `yyyy` (ví dụ cuối tháng 12 bàn lịch tháng 1 năm sau). | TV3 (AI — Pha 2 truyền mốc thời gian tham chiếu) | **Thấp** — trong demo luôn ghi rõ năm ở đề xuất đầu tiên. |
| `L-04` | Tiêu đề lịch (`reminder.title`) chỉ suy luận 2 giá trị cố định (`"Họp nhóm"` nếu có từ `"họp"`, ngược lại `"Lịch hẹn nhóm"`). | Chưa tách được tiêu đề chi tiết như `"Họp review slide"` hay `"Bảo vệ đồ án"`. | TV3 (AI — Pha 2 LLM) | **Thấp** — đáp ứng đúng hợp đồng và mẫu Tuần 13/14. |
| `L-05` | Phụ thuộc tích hợp thật với Core (`C03 #48`): `services/core/` chưa nối endpoint `POST /api/v1/groups/{groupId}/analysis-runs` sang `POST /internal/analyze`. | Chưa kiểm chứng end-to-end Core lọc `senderType=ai` -> AI -> lưu `AnalysisRun`/`Reminder` trên stack thật. | TV1 (Core) + TV3 (AI) | **Cao cho tích hợp toàn hệ thống** — riêng AI đã xác minh độc lập qua `uvicorn` và `test_contract.py`; cần chạy lại 1 lượt thật ngay khi C03 xong. |

> **Lưu ý phương pháp:** Tỷ lệ `17/17` (`100.0%`) chỉ phản ánh mức khớp của bộ luật tiếng Việt hiện tại trên **17 ca mẫu chuẩn hóa** trong `vn_dataset.json` (ngày tuyệt đối `dd/mm/yyyy`, câu tiếng Việt có dấu). **Không suy rộng** tỷ lệ này thành độ chính xác cho mọi hội thoại tiếng Việt tự nhiên ngoài tập mẫu. Bộ số liệu trên đã kiểm tra sạch và sẵn sàng bàn giao cho N07 (#72) / W06 (#59) đưa vào báo cáo và slide.

### Kiến trúc AI và quyết định triển khai (#65)

Mục này giải thích ranh giới đã kiểm thử của AI Service và luồng tích hợp dự kiến ở **Pha 1 (mốc MVP Tuần 14)**, lý do chốt bộ luật tiếng Việt (`services/ai/analyzer.py`) thay vì gắn mô hình LLM ngay, các giới hạn hiện hữu và cơ chế bảo vệ biên dịch vụ. Lượt kiểm tra trên Windows với Python 3.12 tại bản ghép `b373dba` đạt 155 test, kèm một cảnh báo deprecation của Starlette. Bộ đo #64 khớp 17/17 ca trong `vn_dataset.json`.

#### 1. Luồng tích hợp dự kiến qua Core, AI và Notification

```mermaid
sequenceDiagram
    actor User as Người dùng (Web / Gateway)
    participant Core as Core Service (FastAPI + Core DB)
    participant AI as AI Service (POST /internal/analyze)
    participant Notif as Redis / Notification Service

    Note over User,Notif: Luồng tích hợp dự kiến<br/>Đã kiểm thử độc lập biên HTTP của AI Service
    User->>Core: Gửi tin nhắn (@AI ...) hoặc yêu cầu phân tích
    Note over Core: Lọc bỏ senderType=ai, sắp xếp seq tăng dần,<br/>gắn triggerMessageId và focusMessageId (nếu có)
    Core->>AI: POST /internal/analyze (AnalyzeRequest)
    Note over AI: Lớp 1a (schemas.py): Validate AnalyzeRequest<br/>Sai hợp đồng -> HTTP 422 (Nhóm A)
    Note over AI: Bộ luật tiếng Việt (analyzer.py)<br/>Trích ngày, giờ, địa điểm, nhắc trước, kiểm tra mâu thuẫn<br/>(Pha 1 không gọi LLM/Ollama)
    Note over AI: Lớp 1b + Lớp 2 (schemas.py + main.py):<br/>Validate AnalyzeResult & validate_pair(request, result)<br/>UUID lạ -> HTTP 500 INVALID_AI_OUTPUT (Nhóm C)
    alt HTTP 200 và kết quả hợp lệ
        AI-->>Core: AnalyzeResult (outcome, evidenceMessageIds, reminder/question)
        Note over Core: Đối chiếu lại evidenceMessageIds, lưu AnalysisRun
        alt outcome = scheduled
            Core->>Core: Tạo Reminder (áp leadMinutes mặc định nếu null)
            Core->>Notif: Phát sự kiện reminder.created qua Redis
        else outcome = needs_clarification
            Core->>Core: Tạo tin nhắn hỏi lại trong phòng (senderType=ai)
        else outcome = no_action
            Core->>Core: Không tạo Reminder và không gửi tin hỏi lại
        end
    else Lỗi HTTP 422 / 500 hoặc sai schema
        AI-->>Core: Phản hồi lỗi hoặc kết quả bị Core từ chối
        Core->>Core: Ghi AnalysisRun.status = failed (kèm errorCode)
    end
```

**Phân định trách nhiệm giữa các dịch vụ:**

| Dịch vụ | Trách nhiệm theo thiết kế tích hợp |
| --- | --- |
| **Core Service** | Xác thực phiên/quyền phòng; lọc bỏ tin `senderType=ai` và chuẩn hóa mảng `messages` tăng dần theo `seq` trước khi gọi AI; xử lý `Idempotency-Key`; đối chiếu lại `evidenceMessageIds`; lưu `AnalysisRun`; tạo `Reminder` (tự áp `leadMinutes` mặc định khi AI trả `null`) hoặc tạo tin nhắn hỏi lại `senderType=ai`; phát sự kiện `reminder.created`/`updated`/`cancelled` qua Redis sang Notification. |
| **AI Service** | Dịch vụ phân tích **không trạng thái (stateless)**, không giữ DB hay phiên người dùng. Nhận `AnalyzeRequest` qua `POST /internal/analyze`, chạy bộ luật tiếng Việt trong `analyzer.py`, kiểm tra đầu ra bằng `AnalyzeResult` và `validate_pair`, rồi trả JSON kết quả về Core. |
| **Notification Service** | Đọc sự kiện lịch nhắc từ Redis, xác thực schema `ReminderEvent`, quản lý liên kết tài khoản Telegram và gửi tin nhắc đến từng người nhận theo `sendAt`. |

> **Trạng thái tích hợp hiện tại (`L-05`):** Biên HTTP của AI Service (`POST /internal/analyze`) đã được kiểm tra độc lập qua FastAPI TestClient (#63). Bộ đo #64 gọi trực tiếp bộ phân tích trên tập mẫu. Điểm gọi nối từ `services/core/` (`POST /api/v1/groups/{groupId}/analysis-runs`) sang AI Service đang chờ hoàn tất C03 (#48) để chạy xác minh end-to-end trên stack chung.

#### 2. So sánh thiết kế SLM/LLM ban đầu với bộ luật tiếng Việt (`analyzer.py`)

Trong [02-thiet-ke.md](02-thiet-ke.md), AI Service được định hướng ở mức kiến trúc là thành phần SLM/LLM. Khi bước vào triển khai mốc MVP Tuần 14 (Pha 1), nhóm chủ động chốt **bộ luật tiếng Việt (`analyzer.py`)** phía sau cùng một hợp đồng nội bộ `schemas.py`, đồng thời giữ sẵn cấu trúc để nâng cấp sang **Hybrid LLM** ở Pha 2 (chỉ là định hướng tương lai, chưa gắn ở Tuần 14):

| Tiêu chí | Thiết kế ban đầu (`02-thiet-ke.md` — SLM/LLM) | Thực tế Pha 1 — Tuần 14 (`analyzer.py`) | Định hướng Pha 2 — Tương lai (Hybrid 3 lớp, chưa gắn) |
| --- | --- | --- | --- |
| **Cơ chế suy luận** | Gọi mô hình ngôn ngữ (SLM/LLM) trực tiếp trên hội thoại. | Bộ luật tiếng Việt bằng biểu thức chính quy và luật ngữ cảnh (`R1`–`R8` ở #62). | `context_builder` → `Ollama + Qwen2.5` (`temperature=0`) → `validate_pair` + fallback `analyzer.py`. |
| **Mức ổn định hợp đồng** | Dễ lệch JSON hoặc sinh UUID bằng chứng không có thật nếu không kiểm soát chặt. | Kiểm tra cấu trúc và ID bằng `AnalyzeResult` + `validate_pair` (`0` lỗi hợp đồng trên toàn bộ test #63). | Ép đầu ra theo `AnalyzeResult`, dịch ngược mã tin ngắn sang UUID thật, tự động rơi về `analyzer.py` khi lỗi/timeout. |
| **Điều kiện chạy & tốc độ** | Cần GPU/RAM cho model local hoặc API key + mạng ổn định; độ trễ cao hơn. | Chạy offline 100%, không cần API key hay GPU. | Chạy local qua Ollama, đánh đổi thời gian suy luận để tăng độ phủ ngôn ngữ tự nhiên. |
| **Khả năng debug & kiểm thử** | Khó tái hiện chính xác từng lỗi trích xuất và khó khóa hồi quy tuyệt đối. | Dễ khoanh vùng và khóa từng lỗi bằng unit test (đã sửa `B-01..B-10`). | So sánh thực nghiệm 3 bản (`Rule-based` vs `LLM gốc` vs `LLM LoRA`) trên cùng tập kiểm thử mở rộng từ `vn_dataset.json`. |

**Vì sao nhóm chọn bộ luật cho mốc MVP Tuần 14:**
1. **Ổn định hợp đồng Core–AI sớm:** TV1 (Core) và TV2 (Web) cần phản hồi đúng schema, nhất quán 3 nhánh `scheduled` / `needs_clarification` / `no_action` để tích hợp song song mà không bị nhiễu bởi đầu ra không xác định của LLM.
2. **Tái hiện offline 100%:** Toàn bộ nhóm và giảng viên có thể chạy lại `pytest` và `evaluate_dataset.py` (`17/17` trên `vn_dataset.json`) sau khi cài dependency mà không phụ thuộc API key, chi phí gọi cloud hay phần cứng GPU.
3. **Tốc độ nhanh và dễ khóa lỗi từng ca:** Mỗi ca nghiệp vụ phát sinh ở A02 (#61) và A03 (#62) đều tái hiện và khóa hồi quy dứt điểm (`B-01..B-10`).

**Giới hạn thực tế còn tồn tại (biểu hiện bằng ca thật, đối chiếu `L-01..L-05` ở #64):**
- **Ngày/giờ tương đối (`L-01`):** Câu như `"Chốt họp tối mai lúc 8h nhé"` hay `"Thứ 6 tuần sau 9h họp"` không có `dd/mm/yyyy` nên `analyzer.py` không phân giải được ngày; hệ thống trả `needs_clarification` (hỏi bổ sung ngày theo luật `R5`) hoặc `no_action`.
- **Teencode và tiếng Việt không dấu (`L-02`):** Các câu như `"chot 9h mai nhe"`, `"k di dc"`, `"p.B204"` dễ bị bộ regex có dấu bỏ sót tín hiệu chốt, phản đối hoặc địa điểm.
- **Câu thiếu năm trong toàn hội thoại (`L-03`):** Nếu cả hội thoại chỉ ghi `"05/01"` mà không có tin nào nêu năm `yyyy`, bộ luật suy năm theo `datetime.now(tz).year` — có thể lệch năm khi cuối tháng 12 bàn lịch tháng 1 năm sau.
- **Diễn đạt tự nhiên ngoài mẫu regex & tiêu đề cố định (`L-04`):** Các câu chốt hoặc phản đối ẩn ý không khớp từ khóa hiện có sẽ không kích hoạt luật; đồng thời `reminder.title` hiện chỉ suy luận 2 giá trị cố định (`"Họp nhóm"` hoặc `"Lịch hẹn nhóm"`), chưa trích tiêu đề chi tiết như `"Họp review slide"`.

#### 3. Hai ví dụ thực tế đầu vào / đầu ra (trích từ `vn_dataset.json`, đã chạy thật ở #63 & #64)

Cả hai ví dụ dưới đây đều trích nguyên văn từ `services/ai/samples/vn_dataset.json` và đã được xác minh khớp hoàn toàn (`E=A`) qua `evaluate_dataset.py` (#64) cũng như biên HTTP `POST /internal/analyze` trong `test_contract.py` (#63).

**Ví dụ 1 — Nhánh `scheduled` (`AI-05`: đổi giờ và chốt ngắn gọn, kế thừa ngày, địa điểm và thời gian nhắc trước)**

*Request (`POST /internal/analyze`):*

```json
{
  "groupId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "triggerMessageId": "05000000-0000-4000-8000-000000000004",
  "timezone": "Asia/Ho_Chi_Minh",
  "messages": [
    {"id": "05000000-0000-4000-8000-000000000001", "seq": 1, "text": "Họp tổng kết ngày 08/12/2026 lúc 8h30 tại Phòng A, nhắc trước 15 phút nhé?"},
    {"id": "05000000-0000-4000-8000-000000000002", "seq": 2, "text": "8h30 hơi sớm, đổi sang 10h được không?"},
    {"id": "05000000-0000-4000-8000-000000000003", "seq": 3, "text": "Chốt 10h nhé."},
    {"id": "05000000-0000-4000-8000-000000000004", "seq": 4, "text": "@AI tạo lịch giúp nhóm."}
  ]
}
```

*Response (`200 OK`):*

```json
{
  "outcome": "scheduled",
  "evidenceMessageIds": [
    "05000000-0000-4000-8000-000000000001",
    "05000000-0000-4000-8000-000000000003"
  ],
  "reminder": {
    "title": "Họp nhóm",
    "startsAt": "2026-12-08T10:00:00+07:00",
    "timezone": "Asia/Ho_Chi_Minh",
    "leadMinutes": 15,
    "location": "Phòng A"
  },
  "question": null
}
```

> **Điểm minh họa:** Tin chốt ở `seq=3` (`"Chốt 10h nhé."`) chỉ nêu giờ mới; bộ luật tự kế thừa ngày `08/12/2026`, `location: "Phòng A"` và `leadMinutes: 15` từ tin `seq=1` (khóa lỗi `B-02` ở #61), đồng thời ghi cả ID của tin cung cấp dữ liệu và ID tin chốt trong `evidenceMessageIds`.

**Ví dụ 2 — Nhánh `needs_clarification` (`AI-10`: đã có lời chốt nhưng bị phản đối sau đó và chưa chốt lại)**

*Request (`POST /internal/analyze`):*

```json
{
  "groupId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "triggerMessageId": "10000000-0000-4000-8000-000000000004",
  "timezone": "Asia/Ho_Chi_Minh",
  "messages": [
    {"id": "10000000-0000-4000-8000-000000000001", "seq": 1, "text": "Ngày 14/12/2026 nhóm họp lúc 9h nhé."},
    {"id": "10000000-0000-4000-8000-000000000002", "seq": 2, "text": "Chốt 9h ngày 14/12/2026 nha."},
    {"id": "10000000-0000-4000-8000-000000000003", "seq": 3, "text": "Khoan, 9h mình kẹt lịch học, chuyển sang 15h được không?"},
    {"id": "10000000-0000-4000-8000-000000000004", "seq": 4, "text": "@AI chốt lịch họp giúp nhóm."}
  ]
}
```

*Response (`200 OK`):*

```json
{
  "outcome": "needs_clarification",
  "evidenceMessageIds": [
    "10000000-0000-4000-8000-000000000002",
    "10000000-0000-4000-8000-000000000003"
  ],
  "reminder": null,
  "question": "Nhóm chọn họp lúc 9h hay 15h ngày 14/12?"
}
```

> **Điểm minh họa:** Dù `seq=2` có từ `"Chốt"`, tin `seq=3` xuất hiện tín hiệu phản đối và đề xuất mốc mới `15h` chưa được xác nhận lại (luật `R3`, sửa lỗi `B-07` ở #62). AI từ chối tạo lịch nhầm, trả `needs_clarification` kèm `question` nêu đủ 2 phương án và `evidenceMessageIds` trỏ đúng cặp tin mâu thuẫn (`seq=2`, `seq=3`).

#### 4. Lý do tách riêng AI Service và vai trò validation hai lớp tại biên dịch vụ

- **Vì sao giữ AI Service độc lập khỏi Core:**
  1. **Tách phụ thuộc và lộ trình tiến hóa:** Core Service chỉ xử lý nghiệp vụ CRUD, phân quyền, giao dịch PostgreSQL và phát sự kiện. Tách riêng AI Service giúp Pha 1 chạy gọn nhẹ và Pha 2 có thể gắn thêm runtime LLM (`Ollama` + `Qwen2.5`) trong phạm vi AI Service nếu giữ nguyên hợp đồng Core–AI.
  2. **Không trạng thái (stateless) và cô lập lỗi:** AI Service không truy cập Core DB, không giữ phiên và không phát sự kiện. Mọi quyết định ghi dữ liệu (`AnalysisRun`, `Reminder`, tin hỏi lại) đều tập trung ở Core, Core có thể kiểm tra kết quả AI trước khi ghi dữ liệu.
- **Vai trò của validation hai lớp tại biên `POST /internal/analyze` (đã kiểm chứng ở #63):**
  1. **Lớp 1 — Kiểm tra cấu trúc schema (`schemas.py`):** `AnalyzeRequest` (với `extra="forbid"`) chặn ngay đầu vào sai hợp đồng như `seq` trùng/đảo thứ tự, `timezone` ngoài IANA, `triggerMessageId` không thuộc `messages` hoặc gửi thừa trường `senderType` (Nhóm A → HTTP `422`). Ở chiều ra, `AnalyzeResult` khóa chặt quan hệ giữa `outcome`, `reminder`, `question` và `evidenceMessageIds` (Nhóm B).
  2. **Lớp 2 — Kiểm tra chéo bằng chứng (`validate_pair` trong `main.py`):** Sau khi `analyzer.py` trả về `AnalyzeResult`, endpoint gọi `validate_pair(request, result)` để bảo đảm mọi UUID trong `evidenceMessageIds` đều tồn tại trong `request.messages`; nếu sai lập tức chặn và trả HTTP `500` với `detail.code = "INVALID_AI_OUTPUT"` (Nhóm C). Hai lớp kiểm tra xác nhận cấu trúc và sự tồn tại của ID trong hội thoại. Một ID hợp lệ vẫn có thể trỏ đến tin sai ngữ cảnh, nên chất lượng căn cứ cần được đánh giá bằng hội thoại có đáp án.

#### 5. Đoạn thuyết minh ngắn dùng trực tiếp cho báo cáo & slide (W06 #59, C08 #53)

> **Bản gọn dùng cho báo cáo / slide:**
> Trong SmartSchedule, **AI Service** được tách thành một dịch vụ FastAPI độc lập, không trạng thái, giao tiếp nội bộ với Core qua `POST /internal/analyze`. Core chịu trách nhiệm lọc tin `senderType=ai`, lưu `AnalysisRun`, tạo `Reminder` hoặc tin hỏi lại và phát sự kiện sang Notification; AI chỉ tập trung phân tích hội thoại và trả kết quả có căn cứ (`evidenceMessageIds`).
> - **Quyết định kỹ thuật Pha 1 (Tuần 14):** Chốt bộ luật tiếng Việt (`analyzer.py`) thay vì gắn LLM ngay để bảo đảm hợp đồng ổn định, chạy offline 100% không cần API key/GPU và khóa hồi quy từng lỗi nghiệp vụ (`B-01..B-10`).
> - **Bằng chứng kiểm chứng:** **155 test đạt trên bản ghép `b373dba`**, gồm kiểm thử hợp đồng ở #63 và **`17/17` (`100%`)** khớp hoàn toàn trên tập 17 ca chuẩn hóa `vn_dataset.json` (#64) ở cả 3 nhánh `scheduled` (9/9), `needs_clarification` (6/6) và `no_action` (2/2).
> - **An toàn biên dịch vụ:** Áp dụng validation hai lớp (`AnalyzeRequest` / `AnalyzeResult` + `validate_pair`), chặn đầu vào sai (`422`) và từ chối UUID bằng chứng không thuộc hội thoại (`500 INVALID_AI_OUTPUT`).
> - **Giới hạn minh bạch & hướng mở Pha 2:** Bộ luật hiện chỉ phủ ngày tuyệt đối `dd/mm/yyyy` và tiếng Việt có dấu (`L-01..L-04`: chưa xử lý `"tối mai"`, teencode không dấu, thiếu năm hay tiêu đề tự do); điểm nối Core → AI (`L-05`) đang hoàn thiện ở C03 (#48). Ở pha tiếp theo, dịch vụ có thể thử nghiệm kiến trúc **Hybrid 3 lớp** (`context_builder` → `Ollama + Qwen2.5` → `validate_pair` + fallback `analyzer.py`) mà không phá vỡ hợp đồng hiện có.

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
