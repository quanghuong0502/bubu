# Bubu

Bé nhắc việc trên màn hình: nhân vật hiện lên kèm lời nhắn, theo chu kỳ hoặc theo lịch, và nhắn tin với bạn bè.

| Thư mục | Nội dung |
|---|---|
| `shared-ui/` | Giao diện, GIF và lời nhắn dùng chung. Cũng là Chrome extension (Load unpacked thư mục này). |
| `app-desktop/` | App macOS + Windows (Tauri/Rust). `npm run dev` để chạy thử, `npm run build` để đóng gói. |
| `relay-server/` | Máy chủ chuyển tin (Cloudflare Worker). Xem README trong thư mục. |
| `tools/` | Công cụ xử lý GIF (xóa nền). |
| `dist/` | Bản cài đã build (không đưa vào git). |

Dữ liệu người dùng lưu cục bộ trên máy (app: `store.json` trong thư mục dữ liệu của app; extension: `chrome.storage.local`).
