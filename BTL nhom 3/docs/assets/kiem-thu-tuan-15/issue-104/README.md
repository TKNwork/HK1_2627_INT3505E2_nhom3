# Issue #104 · Đo thử API danh sách lịch nhắc qua Gateway

Đo trên `main` tại `a1d6b9b28019f4b780748792fb62b068be24e4fc`. Kết quả dùng làm mốc so sánh khi nhóm chốt commit ứng viên. [Issue #104](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/104)

## Workload và môi trường

- `GET /api/v1/groups/{groupId}/reminders?status=active&limit=20` qua Nginx Gateway tại `127.0.0.1:19104`. Core kiểm tra phiên, quyền trong phòng và phân trang trên PostgreSQL.
- Script đăng nhập bằng tài khoản demo, tạo một phòng mới và 50 lịch hoạt động cho mỗi lần chạy. Phép đo chỉ gửi GET. Mỗi phản hồi đạt cần HTTP 200, đủ 20 lịch và có cursor trang tiếp theo.
- Chạy tuần tự **1, 5 và 15 client đồng thời**. Mỗi client gửi yêu cầu tiếp theo sau khi đọc xong phản hồi trước đó, trên kết nối HTTP tái sử dụng khi có thể. Mỗi mức làm nóng 5 giây rồi nhận yêu cầu đo trong 15 giây. Timeout mỗi yêu cầu là 5 giây.
- Máy Windows, Intel Core Ultra 5 125H. Docker Desktop engine 29.6.2 báo 18 CPU logic và 8.12 GB RAM khả dụng cho máy ảo. Gateway dùng Nginx 1.31.10, Core dùng Python 3.12.16 và database PostgreSQL 17.12. Trình đo và stack chạy cùng máy với một số container khác, trong project Compose riêng.
- p50/p95 dùng nearest-rank trên yêu cầu thành công, tính từ lúc gửi đến khi đọc hết body. Throughput là tổng số yêu cầu chia cho thời gian đo thực tế, gồm thời gian chờ các yêu cầu cuối kết thúc. Tỷ lệ lỗi tính trên toàn bộ yêu cầu, gồm lỗi HTTP, lỗi kết nối và phản hồi sai định dạng.

## Kết quả đo thử

| Client đồng thời | Yêu cầu | p50 (ms) | p95 (ms) | Throughput (req/s) | Tỷ lệ lỗi |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 276 | 49.228 | 84.059 | 18.359 | 0% |
| 5 | 697 | 103.032 | 151.486 | 46.344 | 0% |
| 15 | 836 | 264.649 | 346.641 | 55.181 | 0% |

Từ 5 lên 15 client, throughput tăng khoảng **19%**, còn p95 tăng **2,29 lần**. Dấu hiệu đáng theo dõi là độ trễ tăng nhanh khi số client tăng, dù cả 1.809 yêu cầu đều thành công. Để xác định nguyên nhân, đo riêng thời gian mở kết nối PostgreSQL, kiểm tra quyền và chạy truy vấn. Core hiện mở kết nối DB trong dependency của mỗi yêu cầu. Nếu số đo cho thấy phần mở kết nối chiếm tỷ trọng đáng kể, thử dùng pool và chạy lại cùng workload để đối chiếu. [Đường mở kết nối DB](../../../../services/core/app/database.py)

## Kết quả trên commit ứng viên `5c37de3`

Chạy ngày 2026-12-13 UTC sau khi #103 chốt SHA `5c37de35ecf84b56dde156d99fdc5b6adf0550fd`. Dùng nguyên script của lượt thử, fixture mới, cùng cổng loopback và cùng ba mức tải. Stack Compose riêng gồm Gateway, Core và PostgreSQL, với cùng phiên bản Docker, Nginx, Python và PostgreSQL như lượt thử.

| Client đồng thời | Yêu cầu | p50 (ms) | p95 (ms) | Throughput (req/s) | Tỷ lệ lỗi |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 202 | 61.340 | 136.781 | 13.462 | 0% |
| 5 | 514 | 137.680 | 227.457 | 34.066 | 0% |
| 15 | 552 | 375.388 | 676.095 | 36.094 | 0% |

Từ 5 lên 15 client, throughput tăng từ 34,066 lên 36,094 req/s, khoảng 6%, còn p95 tăng từ 227,457 lên 676,095 ms, gần 3 lần. Lượt ứng viên có throughput thấp hơn lượt thử ở cả ba mức. Hai SHA có cùng mã Core, Gateway và cấu hình Compose trên đường đo. Đây là hai lượt đo trên máy phát triển, chưa cô lập tải nền để kết luận hồi quy theo commit.

[Kết quả JSON](candidate-5c37de3/summary.json) · [Dữ liệu từng yêu cầu](candidate-5c37de3/requests.csv) · [Mốc đã chốt trong #103](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/issues/103).

## Chạy lại trên commit ứng viên

Chạy từ thư mục dự án của commit cần đo, với [script benchmark](../../../../tests/benchmark_gateway_reminders.py) có sẵn trong checkout. Dùng tên project Compose và thư mục kết quả riêng cho mỗi đợt so sánh.

```powershell
$env:CORE_JWT_SECRET = [guid]::NewGuid().ToString('N')
$env:CORE_PORT = '19105'
$env:GATEWAY_PORT = '19104'
$env:DEMO_PASSWORD = 'SmartSchedule-demo-13'
docker compose --env-file .env.example -p smartschedule-i104-candidate up -d --build --wait gateway
docker compose --env-file .env.example -p smartschedule-i104-candidate exec -T core python -m app.seed
python -B tests/benchmark_gateway_reminders.py --port 19104 --output docs/assets/kiem-thu-tuan-15/issue-104/candidate
```

So sánh từng mức client trên cùng máy và cùng cấu hình Docker. Khi chạy chung máy với phép đo `@AI` của #105, dùng hai khung giờ riêng. Có thể dùng hậu tố SHA cho thư mục kết quả để giữ nhiều lượt đo. Xem [summary.json](pilot-a1d6b9b/summary.json) và [requests.csv](pilot-a1d6b9b/requests.csv) của lượt đo thử.
