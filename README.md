# IFC Revit Lite

Ứng dụng web HTML xem và chỉnh sửa IFC theo giao diện ribbon/cây dự án/bảng Properties quen thuộc của Revit. Phần hình học dùng **IFClite** (`@ifc-lite/geometry` + WASM) và Three.js; chỉ mục dữ liệu STEP, chỉnh sửa và round-trip IFC chạy cục bộ trong trình duyệt.

## Chạy ứng dụng

Ứng dụng phải được phục vụ qua HTTP vì trình duyệt không cho nạp ES module/WASM từ `file://`.

```bash
cd ifc-revit-lite
python3 -m http.server 8080
```

Mở: <http://localhost:8080>

Có thể dùng bất kỳ static server nào (VS Code Live Server, `npx serve`, nginx, GitHub Pages…). Kết nối Internet được dùng để nạp Three.js và các gói IFClite từ jsDelivr. Tệp IFC vẫn được xử lý tại máy người dùng, không upload lên máy chủ.

## Chức năng

- Mở/kéo-thả IFC STEP (`.ifc`), IFC2X3/IFC4/IFC4X3 tùy khả năng hình học của IFClite.
- Kết xuất 3D tăng dần bằng `GeometryProcessor.processAdaptive()`.
- Orbit/pan/zoom, fit, phối cảnh, mặt bằng, mặt đứng, lưới, trục, shaded/wireframe.
- Chọn phần tử từ 3D hoặc cây mô hình; highlight và đồng bộ Properties.
- Ẩn, cô lập, hiện tất cả; mặt cắt theo X/Y/Z; đo khoảng cách 3D.
- Chỉnh sửa `Name`, `Description` và các `IfcPropertySingleValue` hiện có.
- Undo/redo thay đổi dữ liệu; xuất lại IFC với các bản ghi STEP đã sửa.
- Di chuyển/xoay phần tử trực quan trong phiên xem (có undo/redo).
- Xuất GLB qua IFClite; thống kê và kiểm tra cấu trúc IFC nhanh.
- Phím tắt: `Ctrl+O`, `Ctrl+S`, `Ctrl+Z`, `Ctrl+Y`, `Esc`.

## Phạm vi chỉnh sửa

- **Được ghi vào IFC xuất ra:** Name, Description và giá trị property set hiện có.
- **Chỉ trong phiên xem:** Move/Rotate hình học. Việc ghi biến đổi hình học về chuỗi `IfcLocalPlacement` cần xử lý quan hệ placement dùng chung và không được tự động hóa trong bản HTML gọn này.
- **Hide/Isolate/Section/Measure:** trạng thái khung nhìn, không làm thay đổi IFC.
- Kiểm tra IFC tích hợp là kiểm tra cấu trúc nhanh (header/footer/schema/reference), không thay cho IDS/MVD validator đầy đủ.

## Kiến trúc

```text
index.html        Giao diện ribbon, project browser, viewport, properties
styles.css        Giao diện desktop responsive theo phong cách Revit
app.js            IFC STEP index/editor + Three.js + IFClite geometry
```

Luồng tải:

1. Đọc `ArrayBuffer` cục bộ.
2. Lập chỉ mục các bản ghi `#id=IFCTYPE(...)`, quan hệ PropertySet và cây theo type.
3. Nạp IFClite WASM từ CDN và stream mesh.
4. Tạo `THREE.Mesh` theo `expressId` để pick/ẩn/cô lập/cắt/đo.
5. Khi xuất IFC, chỉ thay thế những bản ghi STEP đã sửa; phần còn lại giữ nguyên byte text.

## Nguồn và giấy phép

Thiết kế dựa trên API công khai của kho [LTplus-AG/ifc-lite](https://github.com/LTplus-AG/ifc-lite): parser/geometry/renderer patterns, progressive geometry, mutations overlay và IFC export. IFClite được phát hành theo MPL-2.0; Three.js theo MIT. Ứng dụng này không đóng gói mã nguồn của hai dự án, mà nạp bản phát hành npm từ CDN khi chạy.
