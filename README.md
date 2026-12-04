# inventory

ShopeeOps Desktop App (**Electron.js** — hỗ trợ **macOS `.dmg` / `.zip`** & **Windows `.exe`**), nhúng trực tiếp giao diện **`https://kho.fstack.asia`**.

## Tính năng tích hợp sẵn
- Giữ phiên đăng nhập & phòng quét (`persist:shopeeops`), nhớ kích thước và vị trí cửa sổ.
- Tự cấp quyền Camera, Microphone, Clipboard, Fullscreen, In ấn (`Cmd/Ctrl + P`) cho `kho.fstack.asia` và `ecommerce.fstack.asia` (Ghép Bill).
- Phím tắt điều hướng nhanh (`Cmd/Ctrl + 1..8`, `Cmd/Ctrl + R`, `Cmd/Ctrl + ,` để đổi URL máy chủ).
- Màn hình báo mất mạng kèm nút thử kết nối lại hoặc đổi địa chỉ máy chủ.

## Chạy thử local
```bash
npm install
npm start
```

## Build bộ cài trực tiếp
- **macOS (Apple Silicon `arm64` + Intel `x64`)**:
  ```bash
  npm install
  npm run dist:mac
  ```
- **Windows (Installer Setup + Portable `.exe`)**:
  ```powershell
  npm install
  npm run dist:win
  ```

## Build tự động trên GitHub Actions (macOS `.dmg` & Windows `.exe`)
1. Vào tab **Actions** → chọn **Build ShopeeOps Desktop (macOS & Windows)** → bấm **Run workflow**.
2. Tải file `.dmg` (macOS) và `.exe` (Windows) ở mục **Artifacts**.
