# Đấu Trường Cờ Vua Logic V2.0

Ứng dụng tiếng Việt, Node.js >=22.13, SQLite tích hợp trong Node, không cần MongoDB hay thư viện ngoài. Dùng Node 24 LTS nếu có thể. Node 22 có thể hiện cảnh báo SQLite experimental.

## Chạy lần đầu
1. Giải nén. Mở terminal tại thư mục `logic-arena-v2`.
2. `npm i`
3. Sao chép `.env.example` thành `.env`, đổi ADMIN_PASSWORD thành mật khẩu ngẫu nhiên dài tối thiểu 12 ký tự. Có thể đổi port mặc định 3010.
4. `npm start`
5. Mở http://localhost:3010. Quản trị: http://localhost:3010/admin, username admin.
6. Nhấn Đồng bộ giải mới. Theo dõi tiến độ và lỗi. Đối chiếu đủ 64 giải lịch sử với Lichess trước khi công bố. Không có dữ liệu giả được đóng gói.

## Chức năng và quy tắc
- Lọc giải Arena của covualogic, người tạo thaytoancovua, tên chứa Luyện Tập Hằng Ngày, 10+0, 90 phút, đã kết thúc. Cấu hình đội, người tạo và tên qua .env. Nếu giải lịch sử có tên/creator khác, chỉnh bộ lọc và đồng bộ lại; loại trừ giải không thuộc chuỗi trong quản trị.
- Lấy kết quả Top 20 lần lượt; tránh gọi song song, nghỉ khi HTTP 429. Các giải đã nhập được bỏ qua trừ khi tải lại toàn bộ. API có thể giới hạn lịch sử; không mặc định khẳng định đã lấy đủ 64 giải. Không tự xóa giải đã lưu nếu không còn xuất hiện trong API.
- Xếp hạng theo số lần Top 20, vô địch, Top 3, Top 10, tên tài khoản. Tuần từ thứ Hai; ngày theo giờ Việt Nam. Bảng lọc tính thành tích trong khoảng chọn; hồ sơ và huy hiệu trên hồ sơ tính toàn bộ lịch sử.
- Chuỗi ngày tính theo ngày lịch liên tiếp có ít nhất một lần Top 20, nhiều giải trong ngày vẫn tính một ngày. Chuỗi gần nhất là chuỗi kết thúc tại ngày đạt Top 20 gần nhất, không phải chuỗi đang còn hiệu lực hôm nay.
- Trang hồ sơ có biểu đồ tích lũy, danh hiệu 5/10/25/50/100/200/500 lượt, ảnh vinh danh PNG 1080×1080 tạo trong trình duyệt. Phần thưởng được quản trị viên ghi nhận, chỉ trạng thái đã trao hiển thị công khai.
- CSV UTF-8 BOM mở Excel, không phải XLSX. Tự đồng bộ sau 21:45 giờ VN; thử lại nếu lỗi sau khoảng 30 phút. Server phải chạy liên tục.

## Dữ liệu / nâng cấp / sao lưu
- Dừng V1 trước. Sao chép `data/store.json` từ V1 vào `data/store.json` của V2 khi chưa có SQLite. Khởi động V2 sẽ tự nhập dữ liệu cũ. Không ghi đè bản SQLite đang hoạt động. Sao lưu V1 trước.
- SQLite: `data/arena.sqlite`. Có thể đặt DATA_DIR đường dẫn tuyệt đối trong .env. Chỉ chạy một tiến trình ứng dụng trên mỗi thư mục dữ liệu.
- Sao lưu JSON sau đồng bộ, hoặc nút sao lưu trong admin. Giữ 30 ngày có bản sao. Sao lưu ngoài VPS định kỳ. Khi cần phục hồi: dừng server, sao lưu thư mục data hiện tại, chạy `npm run restore -- data/backups/YYYY-MM-DD.json`, rồi khởi động lại. Phục hồi thay thế toàn bộ dữ liệu.

## VPS (không Docker)
- Đặt app ở /opt/logic-arena-v2; tạo user dịch vụ riêng, cấp quyền ghi thư mục data và bảo vệ .env (chmod 600). Chạy npm i. Giữ HOST=127.0.0.1.
- Có thể dùng PM2: `pm2 start npm --name logic-arena -- start`, `pm2 save`, `pm2 startup` (thực hiện lệnh PM2 in ra). Một instance duy nhất.
- Nginx virtual host mẫu (đổi tên miền và port):
```nginx
server {
    listen 80;
    server_name arena.example.com;
    location / {
        proxy_pass http://127.0.0.1:3010;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```
- Cấu hình DNS, kiểm tra nginx -t, bật HTTPS bằng Certbot và chuyển HTTP sang HTTPS trước khi dùng trang quản trị qua Internet. Không công khai port 3010. HTTP Basic Auth không thay thế HTTPS. Nên giới hạn truy cập admin bằng IP/VPN tại reverse proxy và đặt giới hạn request.

## Kiểm thử và giới hạn
`npm test`: 5 kiểm thử tự động cho xếp hạng, bộ lọc, múi giờ, CSV, chuỗi và huy hiệu. Đã thử HTTP cục bộ bằng dữ liệu giả lập tạm thời: nhập V1, truy vấn, auth, phần thưởng, loại trừ/khôi phục, sao lưu, CSV. Chưa kiểm thử trực tiếp API Lichess trong môi trường này; chưa kiểm thử toàn diện trình duyệt, tải lớn hoặc triển khai HTTPS thực tế. Cần nghiệm thu trên VPS trước khi công bố. Không có dữ liệu thử trong ZIP.

## V2.1 — Quét toàn bộ
Trong /admin chọn Quét toàn bộ giải Arena để nhập mọi Arena đã kết thúc do API CLB trả về, yêu cầu max=2147483647 để tránh mặc định 100 của API; máy chủ Lichess có thể áp dụng giới hạn riêng. Giải ngoài bộ lọc luyện tập mặc định bị loại khỏi bảng xếp hạng; có thể Khôi phục thủ công. Quét và tải lại tất cả cập nhật cả giải đã lưu. Đồng bộ tự động cũng quét toàn bộ Arena. Không bao gồm Swiss, giải đang diễn ra hoặc giải không được API CLB trả về. Giữ nguyên thư mục data khi nâng cấp.

## V2.2 — Quét theo ngày và tên giải
Trong /admin, chọn Từ ngày, Đến ngày, nhập một phần tên giải và nhấn Quét theo bộ lọc. Hai ngày đều được tính theo ngày bắt đầu tại Việt Nam. Có thể bỏ trống từng trường. Chọn tải lại nếu muốn cập nhật giải đã lưu. Giải ngoài chuỗi mặc định vẫn không tính vào bảng xếp hạng; dùng Khôi phục để tính. Bộ lọc không thay đổi lịch đồng bộ tự động, không xóa dữ liệu cũ. Chỉ quét Arena đã kết thúc mà API trả về.

## V2.3 — Lịch sử tham gia đầy đủ
Giữ lại data và .env khi nâng cấp. Trong quản trị chọn Quét toàn bộ giải Arena (hoặc quét theo bộ lọc). Các giải cũ chưa có cờ fullResults sẽ được tải lại tự động, không cần xóa dữ liệu. API kết quả không còn giới hạn nb=20. Hồ sơ hiển thị tất cả thứ hạng trong các giải được tính, có bộ lọc Top 20/ngoài Top 20, tổng lượt tham gia và tỷ lệ Top 20. Các giải bị loại trừ không tính. Nếu còn giải chỉ lưu Top 20, hồ sơ cảnh báo dữ liệu thiếu và không hiện tỷ lệ. Tài khoản chưa từng vào Top 20 có thể tra cứu trực tiếp ở trang chủ. Chỉ những kỳ thủ xuất hiện trong kết quả API mới được ghi nhận.

## V2.4
Bổ sung favicon SVG, biểu tượng tiêu đề, nhận diện thương hiệu và footer đồng nhất trên cả ba trang. Liên hệ Thầy Toàn: 0976093810 (bấm để gọi). Không thay đổi cơ sở dữ liệu.

## V2.5 — Phạm vi hiển thị và quản lý giải
- **Phạm vi hiển thị trang chủ**: trong /admin đặt Hiển thị từ ngày / Đến ngày rồi Lưu phạm vi. Trang chủ, hồ sơ kỳ thủ và CSV chỉ dùng giải đang tính có ngày bắt đầu (giờ VN) nằm trong khoảng này; giải ngoài khoảng vẫn được lưu. Nút Hiển thị tất cả bỏ giới hạn. Khi Quét theo bộ lọc, ô "Đặt khoảng ngày này làm phạm vi hiển thị trang chủ" (mặc định bật) tự đặt phạm vi theo khoảng quét. Lưu ý: nếu đặt Đến ngày, giải mới sau ngày đó (kể cả từ đồng bộ tự động) sẽ không hiện cho tới khi nới phạm vi.
- **Quản lý giải đấu**: lọc theo tên/mã/ghi chú, ngày, trạng thái (đang hiện trang chủ, đang tính, không tính, ngoài phạm vi, ngoài chuỗi hằng ngày, thiếu dữ liệu). Chọn nhiều giải để Tính, Loại trừ, Tải lại kết quả hoặc Xóa. Mỗi giải có ghi chú nội bộ (không hiện công khai).
- **Xóa giải**: gỡ khỏi dữ liệu và chặn nhập lại khi quét/đồng bộ tự động. Danh sách Giải đã xóa cho phép Bỏ chặn; sau đó quét lại để nhập.
- Phạm vi hiển thị và danh sách giải đã xóa nằm trong bản sao lưu JSON và được `npm run restore` phục hồi. Không cần thay đổi thư mục data khi nâng cấp.
- **Khoảng ngày đề xuất**: trong /admin, mục Khoảng ngày đề xuất trên trang chủ, chọn Từ ngày, Đến ngày, tên hiển thị (mặc định "Đề xuất") rồi Lưu đề xuất. Ô chọn khoảng thời gian trên trang chủ có thêm lựa chọn dạng "Đề xuất (22/09/2026 – 28/11/2026)", bên cạnh Toàn bộ, Tuần này, Tháng này, Năm nay. Bật "Chọn sẵn khi mở trang chủ" để trang chủ mở thẳng vào khoảng này. Tắt đề xuất để ẩn lựa chọn. Khoảng đề xuất vẫn nằm trong phạm vi hiển thị.

## V3.0 — Cơ sở dữ liệu chuẩn hóa và giao diện quản trị mới
- **Cơ sở dữ liệu**: SQLite `data/arena.sqlite` với các bảng `tournament`, `result` (mỗi kết quả một dòng, có chỉ mục), `reward`, `deleted_tournament`, `setting`. Mỗi thao tác chỉ ghi các dòng thay đổi (trước đây mỗi lần lưu ghi lại toàn bộ dữ liệu). Dữ liệu trang chủ, hồ sơ và CSV được lưu đệm trong bộ nhớ tới lần ghi kế tiếp.
- **Nâng cấp tự động**: lần khởi động đầu, dữ liệu V2 được chuyển sang bảng mới; bảng cũ được giữ lại với tên `legacy_tournaments`, `legacy_meta`. Vẫn nên sao lưu thư mục `data` trước khi nâng cấp. Bản sao lưu JSON giữ định dạng cũ, nên `npm run restore` đọc được cả bản sao lưu từ V2.
- **Mã nguồn**: `lib/db.js` (lớp dữ liệu), `server.js` (HTTP, đồng bộ Lichess), `metrics.js` (xếp hạng, hồ sơ).
- **Quản trị**: chia tab Tổng quan & đồng bộ, Giải đấu, Trang chủ, Phần thưởng, Sao lưu. Bảng giải đấu cuộn trong khung, tiêu đề cố định, phân trang 50 giải, chuyển thành dạng thẻ trên điện thoại. Trang chỉ hỏi trạng thái tiến trình (vài chục byte) và tải lại toàn bộ khi tiến trình kết thúc. Tab Sao lưu có nút tải các bản sao lưu về máy.

## V4.0 — Giao diện hệ sinh thái, tải nhanh, Đợt giải
- **Giao diện**: dùng chung bộ màu, phông, thanh đầu trang và chân trang với covua.online (`public/ecosystem.css`, `icons.svg`, `theme.js`). Có chế độ sáng/tối (ghi nhớ theo trình duyệt). Tên thương hiệu: GIẢI CỜ VUA.ONLINE.
- **Tốc độ**:
  - Tính xếp hạng nhanh hơn khoảng 10–20 lần (không tạo lại bộ định dạng ngày cho mỗi kết quả).
  - `/api/data` chỉ gửi người vô địch của từng giải thay vì toàn bộ Top 20.
  - Mọi phản hồi được nén gzip và có ETag (trả 304 khi không đổi).
  - Khi đồng bộ, bộ đệm chỉ xóa một lần lúc xong; trang chủ và các đợt công khai được tính sẵn.
  - Trang chủ phân trang bảng xếp hạng (50) và lịch sử giải (20).
- **Đồng bộ**: nút “Đồng bộ ngay” và tự đồng bộ hằng ngày chỉ lấy `SYNC_RECENT` (mặc định 100) giải gần nhất. “Quét toàn bộ” (trong mục Nâng cao) mới lấy toàn bộ lịch sử.
- **Đợt giải** thay cho “Phạm vi hiển thị” và “Khoảng đề xuất”. Mỗi đợt có tên, khoảng ngày, cờ Công khai và Mặc định. Khách thấy các đợt công khai; nếu bật “Cho khách xem Toàn bộ” thì thấy mọi giải đang tính. Khi nâng cấp, phạm vi hiển thị cũ thành đợt “Phạm vi hiển thị” (tắt xem Toàn bộ); khoảng đề xuất cũ thành một đợt cùng tên. Mỗi đợt có Xem trước (như khách, kể cả khi chưa công khai), Ảnh Top 10 (PNG 1080×1350) và Trao thưởng.
- **Quản trị**:
  - Tab Tổng quan có “Việc cần làm”: lỗi đồng bộ, giải chờ duyệt, giải thiếu dữ liệu, giải đang tính nhưng khách không thấy, phần thưởng chờ trao, lâu chưa đồng bộ.
  - Giải ngoài chuỗi hằng ngày mới nhập được đánh dấu **Chờ duyệt**; giải có sẵn khi nâng cấp coi như đã duyệt.
  - Bấm tên giải để mở ngăn chi tiết (kết quả, ghi chú, thao tác). Công tắc Tính/Không tính ngay trên từng dòng.
  - Tính, loại trừ và xóa đều có nút **Hoàn tác** (xóa hoàn tác được trong 15 phút khi server chưa khởi động lại).
  - Tab Phần thưởng gợi ý Top 10 của đợt, bấm “Trao” để điền sẵn biểu mẫu.
- **Sao lưu**: định dạng JSON phiên bản 4 (có `seasons`, `showAll`); `npm run restore` vẫn đọc được bản sao lưu V1–V3.
