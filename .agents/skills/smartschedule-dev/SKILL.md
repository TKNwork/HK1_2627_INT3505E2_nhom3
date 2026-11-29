---
name: smartschedule-dev
description: Chốt thiết kế, chia việc, triển khai hoặc review issue SmartSchedule dựa trên hợp đồng API và tiêu chí nghiệm thu. Dùng cho công việc trong repo SmartSchedule, từ Core và Gateway đến Web, AI và Notification.
---

# Phát triển SmartSchedule

Thư mục dự án là `BTL nhom 3/` tính từ gốc Git. Kiểm tra bằng `compose.yaml` và `docs/api/openapi.yaml`. Các đường dẫn bên dưới tính từ thư mục dự án. Dùng [milestone Tuần 13](https://github.com/TKNwork/HK1_2627_INT3505E2_nhom3/milestone/1) và `docs/05-trien-khai-song-song.md` để tra issue và phân công khi cần.

Chọn bước theo yêu cầu hiện tại. Issue đã rõ phạm vi và tiêu chí nghiệm thu có thể đi thẳng vào triển khai. Với yêu cầu review, tập trung vào diff và bằng chứng.

## Chốt thiết kế và chia issue

- Đọc code và tài liệu liên quan trước khi hỏi. Nếu còn quyết định ảnh hưởng hành vi API, dữ liệu hoặc quyền, nêu điểm chưa rõ và phương án đề xuất để nhóm chốt. Ghi quyết định đã chốt vào tài liệu sẵn có.
- Với API công khai, đối chiếu `docs/03-api-contract.md` và `docs/api/openapi.yaml`. Nếu sửa hợp đồng theo yêu cầu đã chốt, cập nhật cùng lúc hai bản. Báo rõ nhóm nào bị ảnh hưởng. Các UC quản trị tài khoản thuộc phạm vi ngoài MVP.
- Khi được yêu cầu chia việc, mỗi issue nên có một hành vi kiểm chứng được, tiêu chí có thể quan sát và liên kết đến phần phụ thuộc. Ví dụ, luồng thêm thành viên bằng `userId` có thể nghiệm thu ở API với dữ liệu thật. Phần Web có thể bắt đầu với mock và chỉ cần API thật khi nghiệm thu tích hợp.

## Triển khai theo issue

- Đọc phạm vi, phụ thuộc, checklist và code trên nhánh hiện tại. Chọn một ca cho hành vi cần thay đổi. Với tính năng hoặc lỗi có thể kiểm chứng bằng test, tái hiện ca đó qua điểm vào thật rồi triển khai phần nhỏ nhất để ca chạy đúng. Sau đó chạy lại ca liên quan và các kiểm tra hồi quy phù hợp.
- Dùng điểm vào theo thành phần. Chọn kiểm tra theo checklist của issue và ghi rõ môi trường đã chạy.

| Thành phần | Điểm vào và cách kiểm tra |
| --- | --- |
| Core và Gateway | Xem `services/core/app/auth.py`, `rooms.py`, `errors.py` và `gateway/default.conf`. Tái sử dụng xác thực phiên và kiểm tra vai trò ở Core. Giữ schema lỗi `code`, `message`, `requestId`. Khi schema đổi, thêm migration có phiên bản. Dùng giao dịch và ràng buộc DB khi thao tác có thể chạy đồng thời. Kiểm tra qua Gateway và PostgreSQL. Chạy `python tests/smoke_core.py` để kiểm tra lại luồng chat nền tảng. |
| Web | Làm trong `web/`. Dùng đường dẫn tương đối `/api/v1/...` qua proxy Vite. Có thể dùng Prism khi API còn thiếu. Với ca nghiệm thu qua Gateway thật, kiểm tra mã lỗi và phản hồi từ backend. Chạy build khi có thay đổi frontend. |
| AI | Làm trong `services/ai/` và dùng hai hội thoại mẫu trong `docs/05-trien-khai-song-song.md`. Kiểm tra nhánh đã chốt và cần hỏi lại, kèm ID tin nhắn làm căn cứ. |
| Notification | Làm trong `services/notification/`. Dùng mẫu sự kiện tạo, đổi và hủy lịch trong tài liệu bàn giao. Giữ ID sự kiện và phiên bản lịch khi thêm consumer. Kiểm tra schema và DB/Redis bằng `worker.py`. Đặt token và khóa thật trong cấu hình local. |

## Review và bàn giao

- Đối chiếu diff với hai câu hỏi. Code có đáp ứng từng tiêu chí của issue và hợp đồng API không? Cách triển khai có giữ các quy ước hiện tại về quyền, dữ liệu và tích hợp không? Gắn nhận xét cụ thể với dòng code hoặc yêu cầu tương ứng.
- Khi bàn giao, ghi issue, thay đổi chính, lệnh và kết quả kiểm thử, phần chưa xác minh và phụ thuộc còn mở. Phân biệt kết quả qua mock với kết quả chạy thật. Xem `README.md` để khởi động môi trường local.
- Chỉ commit, push hoặc sửa nội dung GitHub khi người dùng yêu cầu hành động đó.

Tham khảo [AI Hero về làm rõ thiết kế](https://www.aihero.dev/skills-grill-with-docs), [chia issue](https://www.aihero.dev/skills-to-tickets), [triển khai theo test](https://www.aihero.dev/skills-implement) và [review theo đặc tả](https://www.aihero.dev/skills-code-review).
