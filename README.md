# inventory — ShopeeOps Desktop

Ứng dụng Desktop chuyên dụng cho kho Shopee (**Electron.js** — hỗ trợ **macOS `.dmg` / `.zip`** & **Windows `.exe`**), nhúng trực tiếp **`https://kho.fstack.asia`**.

## Tính năng chuyên dụng (v1.1.0)
- **In nhanh 1 chạm (Silent Print)**: Chọn sẵn máy in nhiệt/A4 mặc định và khổ giấy (`Mặc định`, `A4`, `A6`, `100×150mm`) trong `Cmd/Ctrl + ,` → bấm `Cmd/Ctrl + P` in thẳng không hiện hộp thoại (`Cmd/Ctrl + Shift + P` để hiện hộp thoại khi cần).
- **Chống ngủ màn hình (`powerSaveBlocker`) + Khay hệ thống (System Tray)**: Không bị tự tắt màn hình / sleep làm rớt Socket.IO hay ngắt quay video; bấm `X` thu gọn xuống Tray giữ nguyên kết nối phòng quét.
- **Theo dõi thư mục ảnh phiếu (Watch Folder)**: Chọn 1 thư mục trên PC/Mac — cứ có ảnh mới (`.jpg`/`.png`/`.webp`) rơi vào là tự động gửi OCR vào đúng phòng quét hiện tại và tự di chuyển ảnh đã đọc sang `da-xu-ly/`.
- **Thông báo Desktop (Native Notification)**: Cảnh báo góc màn hình ngay khi có **đơn trùng**, **vượt tồn kho**, **phiếu mới** hoặc **video đóng hàng** kể cả khi app đang thu gọn dưới Tray.
- **Tự kiểm tra cập nhật từ GitHub Releases**: Tự báo khi có bản mới kèm link tải đúng kiến trúc máy (`mac-arm64.dmg`, `mac-x64.dmg`, `win-x64.exe`).
- **Phím tắt điều hướng nhanh**: `Cmd/Ctrl + 1..8`, `Cmd/Ctrl + R`, `Cmd/Ctrl + ,`.

## Tải bản cài đặt sẵn
Tải trực tiếp tại: https://github.com/devtruongson/inventory/releases

## Chạy thử & Build local
```bash
npm install
npm start          # Chạy thử
npm run dist:mac   # Build macOS (.dmg / .zip arm64 + x64)
npm run dist:win   # Build Windows (Setup + Portable .exe)
```
