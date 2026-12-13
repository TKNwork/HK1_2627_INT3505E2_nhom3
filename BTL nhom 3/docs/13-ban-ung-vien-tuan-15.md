# Bản ứng viên bảo vệ tuần 15 · T15-13

**SHA dùng chung** [`5c37de35ecf84b56dde156d99fdc5b6adf0550fd`](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/commit/5c37de35ecf84b56dde156d99fdc5b6adf0550fd) · **AI mặc định** `rule` · **Kết quả** [5/5 bài kiểm tra đạt](assets/ban-ung-vien-tuan-15/ss103-5c37de3.txt).

TV1 chọn mốc này cho [#103](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/103) vì nó chứa cả ba PR đã gộp vào `main`. Dùng đúng SHA trên kể cả khi `main` đã nhận thêm tài liệu hoặc thay đổi khác.

| Phạm vi | Quyết định cho buổi bảo vệ |
| --- | --- |
| [#97](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/pull/97) · Core gọi AI | Giữ Hybrid trong bản ứng viên. Diễn tập chính bằng `AI_ENGINE=rule`, Core chờ tối đa 15 giây. Luồng mẫu đi từ chat đến `202 Accepted`, theo `Location` rồi đọc lịch hoặc câu hỏi. |
| [#117](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/pull/117) · Web và lịch | Dùng giao diện mới, lịch cá nhân và lịch phòng tạo thủ công hoặc từ AI. Mốc đề xuất ban đầu `75f177a` chưa có các thay đổi này. |
| [#118](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/pull/118) · Bàn giao AI của TV3 | Nếu diễn tập Qwen, dùng cùng SHA và tách lượt chạy Hybrid theo [hướng dẫn #102](12-kiem-thu-ai-tuan-15.md). Dùng `qwen2.5:3b`, `AI_ENGINE=hybrid`, `OLLAMA_TIMEOUT=60` và `AI_TIMEOUT_SECONDS=75`. Ghi riêng lượt mô hình thật và lượt chuyển về bộ luật. |
| Notification | Khởi động dịch vụ và worker cùng hệ thống. Gửi Telegram thật thuộc phần tùy chọn #115. |

## 1. Lấy đúng mã nguồn

Dùng PowerShell, Git và Docker Desktop chạy Linux containers với Compose hỗ trợ `--wait`. Các bài kiểm tra dùng Python và Node trong container. Mở một thư mục chưa có thư mục con `ss103-demo` và chạy trong cùng một cửa sổ PowerShell.

```powershell
$sha = '5c37de35ecf84b56dde156d99fdc5b6adf0550fd'
git clone --no-checkout https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3.git ss103-demo
if ($LASTEXITCODE) { throw 'Không tạo được bản sao' }
Set-Location ss103-demo
git switch --detach $sha
if ((git rev-parse HEAD) -ne $sha -or (git status --porcelain)) { throw 'Kiểm tra lại SHA và cây làm việc' }
Set-Location 'BTL nhom 3'
```

## 2. Khởi động và tạo dữ liệu mẫu

Dùng project Compose `ss103` để tách volume khỏi môi trường phát triển. Cần các cổng trống trên `127.0.0.1` cho Web (5173), Gateway (8080), Core (8000), AI (8001) và Notification (8003). Dùng phiên PowerShell mới để tránh biến môi trường cũ ghi đè `.env.example`. Khóa JWT chỉ dùng trong phiên demo này.

```powershell
$env:CORE_JWT_SECRET = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$env:AI_ENGINE = 'rule'
$env:AI_TIMEOUT_SECONDS = '15'
$env:TELEGRAM_BOT_TOKEN = $null
$env:AI_API_KEY = $null
$dc = @('-p', 'ss103', '--env-file', '.env.example')
docker compose @dc config --quiet
if ($LASTEXITCODE) { throw 'Cấu hình Compose không hợp lệ' }
docker compose @dc up -d --build --wait --wait-timeout 180
if ($LASTEXITCODE) { throw 'Kiểm tra docker compose @dc ps và logs' }
docker compose @dc ps
docker compose @dc exec -T core python -m app.seed
if ($LASTEXITCODE) { throw 'Không tạo được tài khoản mẫu' }
```

Kiểm tra 10 dịch vụ đang chạy. Tám dịch vụ có healthcheck phải báo `healthy`, hai tiến trình `core-outbox` và `notification-worker` phải ở trạng thái `Up`. Mở [Web](http://127.0.0.1:5173/) và [Swagger qua Gateway](http://127.0.0.1:8080/docs).

Seed tạo ba tài khoản `owner@smartschedule.example.com`, `member@smartschedule.example.com` và `outsider@smartschedule.example.com`. Đăng nhập bằng `DEMO_PASSWORD` trong [cấu hình mẫu](../.env.example). Seed lại giữ nguyên tài khoản đã có. Các bài kiểm tra bên dưới tự tạo phòng và hội thoại mới.

## 3. Kiểm tra qua Gateway

Chạy từ `BTL nhom 3` trong phiên trên. Các thư mục kiểm thử, mẫu AI và tài liệu được gắn chỉ đọc. Cờ `--include-week14` cho phép Swagger có thêm các đường dẫn lịch cá nhân.

```powershell
$mounts = @(
  '-v', './tests:/workspace/tests:ro',
  '-v', './services/ai/samples:/workspace/services/ai/samples:ro',
  '-v', './docs:/workspace/docs:ro'
)
$gateway = 'http://gateway:8080'
foreach ($test in 'smoke_core', 'smoke_user_calendar', 'smoke_analysis_outcomes', 'check_live_contract') {
  $extra = @()
  if ($test -eq 'smoke_core') { $extra = @('--include-week14') }
  docker compose @dc run --rm --no-deps -T @mounts -e PYTHONPATH=/app core python "/workspace/tests/$test.py" --base-url $gateway @extra
  if ($LASTEXITCODE) { throw "Lỗi $test" }
}
docker compose @dc exec -T web npm run test:live:w14
if ($LASTEXITCODE) { throw 'Lỗi Web qua Gateway' }
```

### Kết quả ngày 13/12/2026

[Log kiểm thử trên `5c37de3`](assets/ban-ung-vien-tuan-15/ss103-5c37de3.txt) ghi phiên bản công cụ, trạng thái dịch vụ và ID để đối chiếu. Các ID sẽ khác khi chạy lại.

| Bài kiểm tra | Kết quả quan sát được |
| --- | --- |
| `smoke_core` | Đạt đăng nhập, phiên, thành viên, chat, phân trang và Swagger qua Gateway. |
| `smoke_user_calendar` | Đạt tạo, sửa, xóa và kiểm tra quyền riêng tư của lịch cá nhân. Thành viên thấy cả lịch phòng tạo thủ công và lịch từ AI. |
| `smoke_analysis_outcomes` | Cả 3 lượt `scheduled`, `needs_clarification`, `no_action` đều `completed` và khớp dữ liệu PostgreSQL. |
| `check_live_contract` | 23 thao tác trên Gateway khớp OpenAPI. Bốn thao tác quản trị chỉ có trong đặc tả. |
| `test:live:w14` | Ba phiên qua proxy Web và Gateway thật. Lượt `d853a2c4` tạo, đổi, hủy lịch và xác minh nhánh hỏi lại. Các mã 401, 403, 409, 412, 428 đúng kỳ vọng. |

Dừng bằng `docker compose @dc down` trong cùng phiên. Các volume dữ liệu mẫu được giữ lại.

## 4. Bàn giao mốc kiểm thử

- **TV4** xác nhận SHA trên PR của #103 trước khi thu số liệu chính thức. Chạy lại #104 trên mốc này. [Số liệu thử trên `a1d6b9b`](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/104#issuecomment-7653294785) chỉ dùng tham khảo.
- **Cả nhóm** ghi kết quả `git rev-parse HEAD`, cấu hình AI, lệnh và log cho từng lượt. Nếu đổi mã nguồn, ghi SHA mới và chạy lại các ca bị ảnh hưởng trước khi tổng hợp #109.
- Lượt kiểm tra này dùng `rule` và HTTP qua proxy Web. Chưa đo tải, chạy Qwen, thao tác giao diện bằng trình duyệt hay gửi Telegram thật. Việc gắn tag ở #110 chờ quickstart #108 và nghiệm thu #109.
