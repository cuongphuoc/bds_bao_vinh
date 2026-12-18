EMERALD BAO VINH VR360 - API BACKEND (Node + Express + MySQL)
=============================================================

Backend nay CHI tra loi API (/api/...), khong phuc vu giao dien nao.
Frontend (tour 360 + trang /admin) la thu muc tinh rieng: C:\Build\BDS Bao Vinh
Hai ben chi noi chuyen qua API.

Can: Node.js >= 20.12


A. CHAY THU TREN MAY
--------------------
1) npm install                 (1 lan; hoac bam dup chay-backend.bat, no tu cai)
2) npm run check-db            kiem tra ket noi CSDL
3) npm start                   (hoac chay-backend.bat) -> API o http://localhost:3423/api
4) Mo tour bang Live Server / http-server bat ky (localhost hoac 127.0.0.1, cong nao cung duoc):
   tour + /admin tu goi http://localhost:3423 (LOCAL_API trong api-config.js).
   Doi PORT trong .env thi sua LOCAL_API cho khop.
Sua .env hoac server.js xong phai tat (Ctrl+C) va chay lai.


B. DUA LEN SERVER (khong can biet truoc cong)
---------------------------------------------
Trinh duyet KHONG goi thang cong cua backend. Web server dang phuc vu tour chuyen
<thu muc tour>/api/ sang backend, nen tour va admin chi goi https://<ten mien>/api/...
Cong cua backend chi nam trong 2 cho tren server: PORT cua backend va file cau hinh web server.

1) Frontend: upload thu muc tour len web server nhu binh thuong (khong can sua gi).
   api-config.js mac dinh goi API cung ten mien voi tour.

2) Backend: chep thu muc nay (tru node_modules) len server, chay  npm install --omit=dev
   - .env: giu DB_*, ADMIN_PASSWORD, SESSION_SECRET.
   - PORT: dat cong con trong (vd 3423). Neu hosting / PM2 tu cap bien PORT thi khong can sua,
     backend tu dung cong do. Cong sai / dang bi dung -> backend bao loi ro rang khi chay.
   - Nen bat HOST=127.0.0.1 de cong backend khong lo ra Internet.
   - Giu backend chay lien tuc: PM2 (deploy/ecosystem.config.js) hoac dich vu Windows (nssm).
   - TREN SERVER chay:  npm run deploy-info
     -> in toan bo cau hinh (mat khau chi bao "da dat"), kiem tra CSDL + cong, va in san doan
        cau hinh nginx / Apache / IIS da dien dung cong de dan vao web server.
     Moi lan backend khoi dong cung in cau hinh + cac dia chi that cua may.

3) Web server chuyen /api/ sang backend - chon mau trong deploy/, thay 3423 bang PORT that:
   - nginx  : deploy/nginx.conf.example
   - Apache : deploy/apache.htaccess.example  -> chep vao thu muc tour, doi ten .htaccess
   - IIS    : deploy/iis-web.config.example   -> chep vao thu muc tour, doi ten web.config
   - Hosting co muc "Node.js App" (cPanel...): Application URL = <ten mien>/<thu muc tour>/api
     Backend tu nhan ca kieu duong dan co tien to (/ebv/api/...) lan bi cat bot (/health).

4) Kiem tra: mo  https://<ten mien>/<thu muc tour>/api/health  -> {"ok":true,"db":true,...}
   roi vao  https://<ten mien>/<thu muc tour>/admin/

Truong hop backend o ten mien RIENG (vd https://api.tenmien.vn):
   - frontend: api-config.js -> API_URL = 'https://api.tenmien.vn'
   - backend .env: ALLOWED_ORIGINS=https://<ten mien cua tour>
   - backend phai co HTTPS neu tour chay HTTPS.

Truong hop backend chay tren Railway (deploy tu GitHub) + MySQL cua Railway:
   - Variables cua service backend (khong dung .env; ${{MySQL...}} do Railway tu dien):
       DB_HOST=${{MySQL.MYSQLHOST}}      DB_PORT=${{MySQL.MYSQLPORT}}
       DB_USER=${{MySQL.MYSQLUSER}}      DB_PASSWORD=${{MySQL.MYSQLPASSWORD}}
       DB_NAME=${{MySQL.MYSQLDATABASE}}  DB_SSL=0   (mang noi bo cua Railway, khong can SSL)
       ADMIN_PASSWORD, SESSION_SECRET, ALLOWED_ORIGINS=*
   - frontend: api-config.js -> API_URL = 'https://<ten>.up.railway.app/'


C. KHI DANH SACH CAN TRONG TOUR THAY DOI
----------------------------------------
   npm run sync-polygons -- "C:\Build\BDS Bao Vinh\config.js"
   (ghi data/polygons.json + data/units.json; can moi co trang thai mac dinh theo config.js)


API
   GET  /hi                                    thu ket noi: hello đã kết nối thành công (qua web server: <thu muc tour>/api/hi)
   GET  /api/health                            cong khai: { ok, db }
   GET  /api/polygons/visibility               cong khai, tour doc: { hidden: { "hs_lk07_01": false, ... } }
   POST /api/admin/login  {"password": "..."}  -> { token, expiresAt }
   GET  /api/admin/me                          header Authorization: Bearer <token>
   GET  /api/admin/visibility                  -> { hidden, updated }
   PUT  /api/admin/visibility  {"changes": {"hs_lk05_01": false}}   (true = an)
   GET  /api/units                             cong khai, tour doc: thong tin cac can da sua tren admin
   GET  /api/admin/units                       -> { units, updated }
   PUT  /api/admin/units/LK07-06  {"eyebrow","model","landArea","floorArea","buildArea","status","statusLink"}
                                               status: '' | available | reserved | deposited | sold | link
                                               link = tour hien "Xem tại đây" mo statusLink (http/https)
   DELETE /api/admin/units/LK07-06             ve du lieu goc (config.js)

Bang CSDL: polygon_visibility (trang thai hien tai), polygon_visibility_log (lich su thay doi),
           unit_info (thong tin can da sua; khong co dong = theo config.js), unit_info_log (lich su).
