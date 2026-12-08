# Báo cáo kiểm thử SmartSchedule tuần 14 (N07 · #72)

**Mốc tổng hợp:** 08/12/2026 UTC. Báo cáo dùng mã và kết quả của từng lần kiểm thử. Trang này là đầu mối để W06 (#59) và C08 (#53) trích dẫn.

## 1. Phiên bản, môi trường và cách đếm

- **Mốc `main` khi tổng hợp:** `f8fd499` (merge #99). Core C02–C07 được kiểm tra trên chuỗi checkpoint kết thúc ở `bc6e09f`. Mốc `main` trên chưa chứa checkpoint này.
- **N06:** dùng cây tích hợp từ `main@313613f` và Core `bc6e09f`, cây gốc `78ced86`, cộng bốn tệp kiểm thử N06. Trace ghi SHA-256 của bốn tệp đã chạy. Hai lượt chạy trên cùng Docker project với dữ liệu phòng mới, qua Nginx, Core, AI, PostgreSQL 17 và Redis 7. Worker dùng bot giả. [Log N06](assets/kiem-thu-tuan-14/n06-gateway-integration.log) · [Trace N06](assets/kiem-thu-tuan-14/n06-gateway-integration.json)
- **Core C01:** nghiệm thu ngày 08/12 trên Docker Desktop Linux, Core Python 3.12, PostgreSQL 16.15. Kết quả Core C07 lấy từ báo cáo PR #93 trên checkpoint riêng. [Báo cáo C01](07-luu-tru-core-tuan-14.md) · [PR Core #93](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/pull/93)
- **Web:** dùng số liệu W05 sau khi tích hợp hồi quy #84, trên Windows và Vitest 3.2.7. Bộ UI dùng jsdom và mock HTTP. Hai lượt live W05 dùng Vite proxy, Nginx và các dịch vụ thật đến PostgreSQL 17. [Báo cáo W05, mục 5](08-kiem-thu-web-tuan-14.md#5-kết-quả-sau-khi-tích-hợp-84)
- **AI A05:** chạy lại thư mục `services/ai` của `f8fd499` trong Docker, Python 3.12, khoảng 18:06–18:07 UTC. Bộ đánh giá ghi `unknown` ở trường Git vì container chỉ mount thư mục AI. Commit nguồn được ghi theo checkout đã mount. [Log pytest](assets/kiem-thu-tuan-14/n07-ai-pytest.log) · [Log đánh giá](assets/kiem-thu-tuan-14/n07-ai-evaluation.log)
- **Notification N05:** bộ kiểm thử của `8e7b17a` chạy trên PostgreSQL 17 với API Core/Notification local. Smoke riêng chạy Redis 7, PostgreSQL và worker thật với Telegram HTTP mô phỏng. [PR #98](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/pull/98)
- **Cách đếm:** một test runner báo bao nhiêu test thì ghi đúng số đó theo từng lần chạy. Một lệnh smoke là một lượt, dù có nhiều assertion. Các lần chạy lặp và các tập test có phần giao nhau giữ số riêng. **Coverage mã nguồn: chưa đo trong các bằng chứng tổng hợp.**

## 2. Bảng số liệu cho W06 và C08

| Nhóm / tầng | Kết quả | Nguồn và đơn vị đếm |
| --- | --- | --- |
| Core tuần 13 / API | Smoke tài khoản, phòng, chat và Swagger đạt | Hồi quy nền qua `smoke_core.py`, xem [báo cáo tuần 13](06-kiem-thu-core-tuan-13.md) và lượt chạy lại trong [log N06](assets/kiem-thu-tuan-14/n06-gateway-integration.log). |
| Core C01 / pytest + PostgreSQL | **26 đạt**, 1 cảnh báo thư viện | 14 test PostgreSQL và 12 test Core dùng DB giả lập. [Báo cáo C01](07-luu-tru-core-tuan-14.md#bằng-chứng-thực-tế-ngày-08122026) |
| Core C02–C07 / checkpoint | **68 test đạt**, 1 cảnh báo thư viện | Số test theo PR #93, có thể giao với bộ C01. Ma trận bao phủ 17 thao tác MVP, 4 thao tác Admin ngoài phạm vi. Chrome chạy 2 thao tác Execute. [PR #93](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/pull/93) · [Ma trận Core](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/blob/bc6e09f/BTL%20nhom%203/docs/10-ma-tran-api-tuan-14.md) |
| AI A05 / pytest | **155 đạt**, 1 cảnh báo thư viện | 155 test được pytest đếm. [Log AI](assets/kiem-thu-tuan-14/n07-ai-pytest.log) |
| AI A05 / đánh giá bộ luật | **17/17 mẫu khớp hoàn toàn** | `scheduled` 9/9, `needs_clarification` 6/6, `no_action` 2/2. Số đo trên fixture tiếng Việt chuẩn hóa, tách khỏi pytest. [Log đánh giá](assets/kiem-thu-tuan-14/n07-ai-evaluation.log) · [PR #79](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/pull/79) |
| Web W05 / Vitest | **59/59 đạt**, 10 tệp | 23 test client/component và 36 test UI. Hai nhóm đã nằm trong tổng 59. [Báo cáo W05](08-kiem-thu-web-tuan-14.md) |
| Web W05 / HTTP live | **2/2 lượt đạt** | Cùng một hành trình với dữ liệu mới. Proxy-check dùng Core stub cũng đạt hai lượt trong báo cáo W05, ghi riêng theo môi trường. [Báo cáo W05](08-kiem-thu-web-tuan-14.md) |
| Notification N01–N05 / unittest + DB | **34/34 đạt** | Bộ của #98 bao gồm hồi quy migration, event, phiên bản, retry và liên kết. Mốc N01 từng ghi 20/20 trên bộ cũ. [PR #98](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/pull/98) · [Hợp đồng Notification](../services/notification/REMINDER_EVENT_CONTRACT.md) |
| N06 / tích hợp qua Gateway | **2/2 lượt đạt** | Một kịch bản tích hợp chạy hai lần. Mỗi lượt có một `sent`, một `skipped` ở v1 và hai `cancelled` ở v2. [Log](assets/kiem-thu-tuan-14/n06-gateway-integration.log) · [PR #99](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/pull/99) |
| N05 / Telegram thật | **Chưa có bằng chứng từ lịch đến hạn** | Tuần 13 có hai lượt gửi thử được Telegram chấp nhận. Ca gửi tự động cần ảnh nhận tin và đối soát DB theo mục 5. [Issue #30](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/30) · [Issue #70](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/70) |

Trong các bộ có số liệu xác minh ở trên, log ghi kết quả đạt như bảng. Cảnh báo deprecation không tính là test fail. Các ca PostgreSQL C01 bị runner đánh dấu `skipped` nếu bỏ `CORE_TEST_DSN`. Kết quả `skipped` trong trace N06 là **trạng thái lượt gửi của người chưa liên kết**. Số test bị bỏ qua được lấy từ bộ đếm của test runner.

## 3. Ma trận yêu cầu và kết quả

| Yêu cầu | Ca kiểm thử | Tầng | Kết quả và bằng chứng |
| --- | --- | --- | --- |
| C01 (#46) lưu lịch, nâng cấp DB, rollback và phục hồi | Gây vi phạm CHECK sau khi ghi lịch. Kiểm tra rollback cả lịch, run cũ vẫn `queued`. Migration nền giữ dữ liệu và restart đọc lại được. | PostgreSQL | Đạt tại [C01](07-luu-tru-core-tuan-14.md). |
| C02 (#47) tiếp nhận phân tích và chống trùng | Retry cùng khóa và payload trả cùng `runId`. Cùng khóa, payload khác trả `409 CONFLICT` có `requestId`. | Gateway/API | Đạt tại `scheduledJourney` và `rejections.idempotencyConflict` trong [trace N06](assets/kiem-thu-tuan-14/n06-gateway-integration.json). |
| C03 (#48), A04 (#63), A05 (#64) gọi AI, công bố kết quả và giữ evidence | Chốt một lịch. Hội thoại mơ hồ tạo đúng một câu hỏi và 0 lịch. Trao đổi thường trả `no_action`, 0 lịch. Kiểm tra thêm từng trường trên bộ tiếng Việt. | API và AI pytest/dataset | Đạt tại [trace N06](assets/kiem-thu-tuan-14/n06-gateway-integration.json), [log AI](assets/kiem-thu-tuan-14/n07-ai-evaluation.log) và [PR A04](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/pull/78). |
| C04 (#49), C05 (#50) đọc và đổi/hủy lịch | Owner/member đọc cùng lịch, đổi giờ từ v1 sang v2, hủy ra v3. Tiêu chí liệt kê, lọc và phân trang có trong ma trận C07. | Gateway/API | Luồng đọc, đổi và hủy đạt tại [N06](09-kiem-thu-tich-hop-gateway-tuan-14.md). [Ma trận API checkpoint](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/blob/bc6e09f/BTL%20nhom%203/docs/10-ma-tran-api-tuan-14.md) |
| Validation, xác thực và phân quyền | Kiểm tra `422` cho tin rỗng, `401` khi thiếu token, `403` cho outsider hoặc member sửa lịch, `412` với version cũ và `428` khi thiếu `If-Match`. | Gateway/API | Đạt. Có `requestId`. Lịch giữ v2 sau yêu cầu ghi bị từ chối. Xem `rejections` trong [trace N06](assets/kiem-thu-tuan-14/n06-gateway-integration.json). |
| C06 (#51), N01–N04 (#66–#69) phát và áp dụng sự kiện theo phiên bản | Core phát tạo/đổi/hủy đã commit. Notification nhận cùng `eventId` và đúng người nhận. Hủy v3 không tạo lượt mới và không gửi v2. Replay, phiên bản cũ và trùng được kiểm thử hồi quy. | PostgreSQL, Redis, worker | Đạt tại [trace N06](assets/kiem-thu-tuan-14/n06-gateway-integration.json) và [hợp đồng Notification](../services/notification/REMINDER_EVENT_CONTRACT.md). |
| C07 (#52) đối chiếu Swagger live | So sánh 17 thao tác MVP với OpenAPI, chạy Execute đăng nhập và thiếu token. | OpenAPI, Gateway, Chrome | Báo cáo checkpoint ghi đạt. [PR #93](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/pull/93) |
| W05 (#58) hành trình UI | Owner/member/outsider, thẻ lịch, tin căn cứ, hỏi lại, xung đột v2 và tải lại. | Vitest/React, HTTP live | Đạt trong phạm vi tự động. Bộ ảnh ba phiên trình duyệt còn thiếu. [Báo cáo W05](08-kiem-thu-web-tuan-14.md) |
| N05 (#70) lượt gửi và tình huống lỗi | Người có liên kết gửi một lần, người chưa liên kết được bỏ qua. Retry 429, lỗi lâu dài, timeout kết quả chưa rõ và phát lại lượt đã gửi. | Worker + PostgreSQL, bot mô phỏng | Đạt ở bộ #98. Sự kiện Core tới worker cũng đạt qua N06. Xác nhận nhận tin Telegram thật còn chờ. [PR #98](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/pull/98) |
| N06 (#71) truy vết qua các dịch vụ | Hai lượt bằng cùng source, tách phòng và giữ mối liên hệ từ tin kích hoạt đến từng lượt gửi. | Tích hợp qua Gateway | Đạt. Bảng ID ở dưới và đầy đủ trong [trace gốc](assets/kiem-thu-tuan-14/n06-gateway-integration.json). |

### Đối soát hai lượt N06

Các mã là dữ liệu demo. Mỗi delivery có khóa `(reminderId, version, userId)`. Danh sách đầy đủ event v1–v3 và khóa từng delivery nằm trong trace.

| Lượt, UTC | `triggerMessageId` | `runId` | `reminderId` | `eventId` tạo lịch | Delivery |
| --- | --- | --- | --- | --- | --- |
| `548c7529`, 16:10:35–16:10:40 | `e694477f-33ec-429d-8e0e-69d482fd5539` | `f5c8f001-a0ff-46d5-864c-7539f8c2d486` | `f08a11f5-b47b-480c-850c-6f32e77bb45a` | `57921302-abc4-4555-94ea-0623cc51e064` | v1 có 1 sent, 1 skipped. v2 có 2 cancelled. |
| `b0579f3a`, 16:10:45–16:10:50 | `38598be7-088f-4eb3-8128-0350a6193710` | `41b1f051-05d7-4cef-b3da-0dae68883798` | `6c49e39d-6bd1-41ed-aa3c-dc9a728db847` | `4021f714-0997-4bbb-86a1-f7edf294f1d7` | v1 có 1 sent, 1 skipped. v2 có 2 cancelled. |

## 4. Lỗi đã sửa và cách tái hiện

| Lỗi | Bước tái hiện | Bản sửa và xác minh |
| --- | --- | --- |
| W05 báo sai giờ ở stack thật | Chốt lịch 10:00 UTC+07, chạy `npm run test:live:w14` qua Vite proxy và Gateway. Core trả 03:00 UTC cho cùng thời điểm, khiến phép so chuỗi cũ báo lỗi. | #85 yêu cầu offset rõ ràng và so theo thời điểm ở v1, v2, member đọc lại và sau PATCH bị từ chối. Hai lượt W05 HTTP và N06 đều đạt. [PR #85](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/pull/85) |
| GET v1 trả muộn có thể làm màn hình quay lại giờ cũ sau PATCH v2 | Bắt đầu tải danh sách v1, lưu giờ để được v2, sau đó cho phản hồi GET v1 trả về. Sửa lần hai và xem ETag được gửi. | #84 giữ phiên bản mới. Hồi quy kiểm tra giờ v2 vẫn hiển thị và lần sửa sau dùng v2. Kịch bản 412 cũng kiểm tra tải bản mới qua trang kế tiếp. [PR #84](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/pull/84) · [Tệp test hồi quy](../web/src/__tests__/reminder-version-races.test.jsx) |

### Chạy lại một ca đạt

Từ `BTL nhom 3` trên checkout tích hợp có Core outbox C06, chạy:

```powershell
node tests/smoke_notification_w14.mjs --report n06-trace.json
```

Mở `scheduledJourney` để lấy `reminderId`, đối chiếu `notification.events` và `notification.deliveries`. Kiểm tra `rejections.staleVersion412` có `requestId`. Lệnh tự dựng stack PostgreSQL/Redis riêng và trả mã lỗi nếu assertion sai. [Hướng dẫn N06](09-kiem-thu-tich-hop-gateway-tuan-14.md)

Từ cùng thư mục, có thể tái hiện ca hồi quy Web #84 bằng `npm ci` trong `web`, sau đó chạy `npm run test:ui`. Để tái hiện số liệu AI, cài `requirements.txt` cùng `pytest httpx tzdata` theo README, chạy `python -m pytest services/ai/tests -q` và `python services/ai/evaluate_dataset.py`. [Hướng dẫn AI](../services/ai/README.md)

## 5. Hạng mục còn mở

| Hạng mục | Trạng thái và ảnh hưởng | Người theo dõi và bước xác minh |
| --- | --- | --- |
| Telegram tự gửi khi lịch đến hạn | Chưa thấy ảnh chat và kết quả DB khớp cùng lịch từ Core. Ảnh hưởng tiêu chí Telegram thật của N07, hiện chỉ có gửi thử tuần 13 và bot giả tuần 14. | TV4 phối hợp TV1. Dùng bot demo đã liên kết, tạo lịch gần hạn từ Core, đối chiếu giờ dự kiến, giờ thực tế, số lần gửi và kết quả từng người. Che chat ID và bí mật trong bằng chứng. |
| Kiểm thử toàn luồng trực tiếp từ `main` | `f8fd499` chưa có Core outbox. Hai lượt N06 đã đạt trên cây tích hợp nêu ở mục 1. | TV1 và TV4 chạy lại cùng lệnh trên một commit `main` chứa C02–C07 rồi lưu trace mới. |
| Ảnh hoặc clip UI W05 ba phiên | W05 có kết quả Vitest và HTTP. Phần ảnh trình duyệt còn thiếu cho hồ sơ demo. | TV2 chạy kịch bản ba phiên tại mục 4.2 của [W05](08-kiem-thu-web-tuan-14.md#42-kịch-bản-diễn-tập-giao-diện-bằng-3-cửa-sổtab-độc-lập--danh-mục-ảnh-cần-chụp) và cung cấp ảnh đã che thông tin riêng. |
