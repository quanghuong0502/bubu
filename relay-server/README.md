# BuDu Relay (miễn phí trên Cloudflare)

1. Tạo tài khoản Cloudflare (miễn phí): https://dash.cloudflare.com/sign-up
2. Trong thư mục này chạy:

       npx wrangler login
       npx wrangler deploy

3. Lệnh deploy in ra địa chỉ dạng `https://bubu-relay.<tên-bạn>.workers.dev`.
   Dán địa chỉ đó vào ô **Server** (tab Friend) của extension, ở cả hai máy.
4. Một người bấm **New** để tạo mã phòng, gửi mã cho người kia (qua tin nhắn riêng), người kia dán vào ô Room code.

Thử local: `npx wrangler dev` rồi dùng server `http://localhost:8787`.

Bảo mật: mã phòng là bí mật duy nhất, ai biết mã đều gửi được tin. Server chỉ chuyển tiếp tin nhắn (tối đa 140 ký tự)
và tên ảnh (chữ, số, `_`, `-`), giới hạn 1 tin/giây/người và chỉ cho extension Chrome và app desktop BuDu (Origin `tauri://localhost`) kết nối.
Sau khi sửa `worker.js` (ví dụ nới điều kiện Origin), chạy lại `npx wrangler deploy` để máy chủ nhận thay đổi.

Hộp thư tạm: để người đang offline không bị mất tin, server **lưu tối đa 20 tin gần nhất của mỗi phòng trong 24 giờ**
(trong Durable Object của tài khoản Cloudflare của bạn), rồi tự xóa. Khi phòng không còn ai kết nối và mọi tin đã đến ít nhất một người khác,
server xóa sạch dữ liệu của phòng ngay; tin chưa ai nhận thì được giữ đến khi có người nhận hoặc hết 24 giờ. Khi người kia vào lại phòng, họ nhận các tin chưa nhận.
Lời nhắc hẹn giờ (`at`, `rid`) được chuyển ngay; máy người nhận tự giữ và hiện đúng giờ. Nếu người nhận đang offline, server giữ lời nhắc đến 24 giờ sau giờ hẹn
(hẹn trước tối đa 8 ngày). Tin `cancel` gỡ lời nhắc đã hẹn. App chỉ bật nút hẹn giờ khi server báo `v >= 2`, nên cần deploy lại server trước.
Mỗi máy có một mã định danh ngẫu nhiên để server biết đã giao đến tin nào; mã này không chứa thông tin cá nhân.
