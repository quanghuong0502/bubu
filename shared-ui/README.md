# Kublach Assistant – Chrome Extension

Chrome (Manifest V3) verzija desktop aplikacije.

## Cài đặt
1. Mở `chrome://extensions`, bật **Developer mode**.
2. **Load unpacked** → chọn thư mục `shared-ui/`.

## Thêm nhân vật / ngôn ngữ
Thả thư mục mới vào `characters/` (cùng quy ước đặt tên file như bản desktop), rồi chạy:

    python3 build_characters.py

và bấm **Reload** ở `chrome://extensions`.

## Ghi chú
- Nhân vật hiện ở tab đang hoạt động (http/https/file). Với trang `chrome://`, Web Store… sẽ dùng thông báo hệ thống.
- Chuột phải vào icon extension = menu "tray" (Show now, Randomly, Sound, Pause/Continue).

## Nhắn tin cho bạn bè
Xem `../relay-server/README.md` để deploy server miễn phí (Cloudflare). Sau đó dán địa chỉ server vào tab **Friend**, một người bấm **New** để tạo mã phòng và gửi cho người kia.
Trong tab **Bạn bè**, gõ tin nhắn, chọn thêm một ảnh nếu muốn rồi bấm **Gửi**: tin và ảnh sẽ hiện trên màn hình người kia. Lịch sử chat lưu ngay trong popup.
