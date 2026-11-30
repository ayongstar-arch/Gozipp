# คู่มือการติดตั้งและ Deploy GOZIPP บน AWS Starter Kits (M-Growth)
*เอกสารแนวทางปฏิบัติทางเทคนิคสำหรับการนำระบบขึ้นใช้งานจริง (Production Deployment Guide)*

---

## 1. ภาพรวมสถาปัตยกรรม (Architecture Overview)

ระบบ Gozipp ได้รับการออกแบบให้สอดคล้องและดึงประสิทธิภาพสูงสุดจากแพ็กเกจ **AWS Starter Kits (M-Growth)**:

```
                            [ ผู้โดยสาร / คนขับ / แอดมิน ]
                                           │
                         [ Amazon Route 53 (DNS) / CDN ]
                                           │
                     [ AWS Application Load Balancer (ALB) ]
                         (SSL/TLS ฟรีจาก AWS ACM / WSS)
                                           │
                                  [ gozipp-gateway ]
                             (Nginx Reverse Proxy & SSL)
                                           │
         ┌─────────────────────────┬───────┴─────────────────┬─────────────────────────┐
         ▼                         ▼                         ▼                         ▼
  [ gozipp-passenger ]     [ gozipp-driver ]          [ gozipp-admin ]          [ gozipp-api ]
     (Next.js SSR)            (PWA Static)             (Next.js SSR)             (NestJS API)
      Port: 3001               Port: 3002               Port: 3003                Port: 3000
                                                                                       │
                      ┌────────────────────────────────────────────────────────────────┤
                      ▼                                                                ▼
         [ Amazon RDS (PostgreSQL 15) ]                                    [ Amazon ElastiCache ]
         (เปิด Extension: PostGIS)                                        (Redis Caching & Lock)

                                 [ Object Storage M-Growth ]
                                           │
         ┌─────────────────────────────────┴─────────────────────────────────┐
         ▼                                                                   ▼
[ gozipp-media-public ]                                           [ gozipp-docs-private ]
(Amazon S3 + CloudFront CDN)                                     (S3 Private + Presigned URLs)
รูปโปรไฟล์, รถ, ภาพสาธารณะ                                        บัตรประชาชน, ใบขับขี่, เล่มทะเบียน (PDPA)
```

---

## 2. การจัดเตรียม Starter Kit: Object Storage (M-Growth)

### 2.1 สร้าง S3 Bucket จำนวน 2 ถังบน AWS Console (`ap-southeast-1`)
1. **ถังที่ 1: `gozipp-media-public` (สำหรับรูปภาพสาธารณะ/รูปโปรไฟล์)**
   - **Block Public Access:** ปิดการบล็อก (Allow Public Read) หรือเข้าถึงผ่าน CloudFront OAC
   - **CORS Configuration:**
     ```json
     [
       {
         "AllowedHeaders": ["*"],
         "AllowedMethods": ["GET", "PUT", "POST", "HEAD"],
         "AllowedOrigins": ["https://gozipp.com", "https://driver.gozipp.com", "https://admin.gozipp.com"],
         "ExposeHeaders": ["ETag"]
       }
     ]
     ```
2. **ถังที่ 2: `gozipp-docs-private` (สำหรับเอกสารลับคนขับ ตาม พ.ร.บ. PDPA)**
   - **Block Public Access:** **เปิดใช้งานทั้งหมด (Block ALL public access)** ห้ามเปิดสาธารณะเด็ดขาด
   - **Default Encryption:** เปิดใช้งาน Amazon S3-managed keys (SSE-S3)
   - *หมายเหตุ:* เอกสารในถังนี้จะเข้าถึงได้เฉพาะผ่าน **Presigned URLs** ที่มีอายุจำกัด 15 นาที โดยระบบของ `@gozipp/api` เท่านั้น

### 2.2 เชื่อมต่อ Amazon CloudFront (CDN)
- สร้าง CloudFront Distribution ชี้ Origin ไปที่ `gozipp-media-public`
- จะได้โดเมน เช่น `https://d123456789.cloudfront.net` นำไปผูกกับ CNAME เช่น `https://cdn.gozipp.com`
- นำ URL ดังกล่าวไประบุใน Environment Variable:
  ```env
  S3_PUBLIC_URL=https://cdn.gozipp.com
  ```

### 2.3 สร้าง AWS IAM User & Permissions Policy
สร้าง IAM Policy ชื่อ `GozippStoragePolicy`:
```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "s3:PutObject",
        "s3:GetObject",
        "s3:DeleteObject"
      ],
      "Resource": [
        "arn:aws:s3:::gozipp-media-public/*",
        "arn:aws:s3:::gozipp-docs-private/*"
      ]
    }
  ]
}
```
นำ Access Key ID และ Secret Access Key มาใส่ใน `.env`

---

## 3. การจัดเตรียม Starter Kit: Web Hosting (M-Growth)

### 3.1 การเลือกขนาด Instance (Compute Sizing)
- **แพ็กเกจที่เลือก:** Web Hosting M-Growth (2 vCPU / 2 GB RAM / 60 GB SSD / transfer 3 TB)
- **ข้อบังคับสำหรับเครื่อง 2 GB:**
  - เปิด swap 2 GB ด้วย `setup-vps.sh` ก่อน deploy
  - ห้าม build image บนเซิร์ฟเวอร์ ให้ GitHub Actions (`.github/workflows/build-images.yml`) build แล้ว push ไป `ghcr.io`
  - memory limit ใน `docker-compose.aws.yml` รวม ~1.5 GB ตรวจด้วย `docker stats` หลัง deploy ทุกครั้ง
  - ต้องตั้ง `DB_PASSWORD`, `REDIS_PASSWORD`, `JWT_SECRET`, `WALLET_SECRET` ใน `.env` (ไม่มีค่า default)
- **OS:** Ubuntu 22.04 LTS หรือ Ubuntu 24.04 LTS
- **ถ้าใช้ RAM เกิน 85% ต่อเนื่อง:** ย้ายไป Simple App Hosting M-Growth (4 GB + managed DB)

### 3.2 การตั้งค่า Security Group (Firewall)
เปิดพอร์ตดังนี้:
- `Port 80 (HTTP)`: เปิดสำหรับทุกคน (0.0.0.0/0)
- `Port 443 (HTTPS)`: เปิดสำหรับทุกคน (0.0.0.0/0)
- `Port 22 (SSH)`: เปิดเฉพาะ My IP ของผู้ดูแลระบบเท่านั้น

### 3.3 ติดตั้ง Docker และ Docker Compose บนเครื่องเซิร์ฟเวอร์
รันคำสั่งบนเครื่องเซิร์ฟเวอร์:
```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y curl git ufw

# ติดตั้ง Docker Engine
curl -fsSL https://get.docker.com -o get-docker.sh
sudo sh get-docker.sh
sudo usermod -aG docker $USER

# ทดสอบการทำงาน
docker --version
docker compose version
```

### 3.4 โคลนโค้ดและตั้งค่าคอนฟิก `.env`
```bash
git clone https://github.com/ayongstar-arch/Gozipp.git
cd Gozipp

# คัดลอกไฟล์คอนฟิก
cp .env.example .env

# แก้ไขค่าคอนฟิกด้วย nano หรือ vim
nano .env
```

**ค่าคอนฟิกสำคัญสำหรับ AWS Starter Kit ใน `.env`:**
```env
# Database (หากใช้ RDS ให้ใส่ Endpoint ของ RDS)
DB_HOST=gozipp-db
DB_PORT=5432
DB_USER=gozipp_user
DB_PASSWORD=YOUR_STRONG_PASSWORD_2026
DB_NAME=gozipp_db

# Redis
REDIS_URL=redis://:gozipp_redis_secure_2026@gozipp-redis:6379

# Storage (AWS Starter Kit: Object Storage M-Growth)
AWS_REGION=ap-southeast-1
AWS_ACCESS_KEY_ID=AKIA...YOUR_ACCESS_KEY
AWS_SECRET_ACCESS_KEY=YOUR_SECRET_KEY
AWS_S3_BUCKET=gozipp-media-public
AWS_S3_PRIVATE_BUCKET=gozipp-docs-private
S3_PUBLIC_URL=https://cdn.gozipp.com

# Server & Security
NODE_ENV=production
JWT_SECRET=your_super_secure_jwt_secret_at_least_64_characters_long
PIN_PEPPER=your_32_character_pin_pepper_secret
```

---

## 4. ขั้นตอนการสั่งรันโปรแกรม (Deploy & Launch)

รันคำสั่งสร้างและเปิดระบบทุกส่วนด้วย Docker Compose:
```bash
# 0. ครั้งแรกเท่านั้น: login registry (token ที่มีสิทธิ์ read:packages)
docker login ghcr.io -u <github-user>

# 1. ดึง image จาก CI แล้วสตาร์ตทุกเซอร์วิส (ระบุ git SHA เพื่อ pin หรือ rollback ได้)
scripts/aws/deploy.sh            # หรือ scripts/aws/deploy.sh <git-sha>

# 2. ตรวจสอบสถานะคอนเทนเนอร์ทุกตัว
docker compose -f docker-compose.aws.yml ps

# 3. ดู Log ตรวจสอบความถูกต้อง
docker compose -f docker-compose.aws.yml logs -f gozipp-api
```

เมื่อรันเสร็จสิ้น คอนเทนเนอร์ทั้ง 7 เซอร์วิสจะเริ่มทำงานอัตโนมัติ:
- `gozipp-gateway` (พอร์ต 80, 443)
- `gozipp-api` (พอร์ต 3000)
- `gozipp-passenger` (พอร์ต 3001)
- `gozipp-driver` (พอร์ต 3002)
- `gozipp-admin` (พอร์ต 3003)
- `gozipp-db` (PostgreSQL 15 + PostGIS)
- `gozipp-redis` (Redis 7)

---

## 5. การตั้งค่าโดเมนและใบรับรองความปลอดภัย SSL/TLS

### 5.1 ชี้ DNS Records
ที่ DNS Provider (Route 53 / Cloudflare):
- `gozipp.com` ➔ ชี้ A Record ไปยัง Elastic IP ของ EC2 (หรือ CNAME ไปที่ ALB)
- `www.gozipp.com` ➔ ชี้ CNAME ไปที่ `gozipp.com`
- `driver.gozipp.com` ➔ ชี้ A Record ไปยัง Elastic IP
- `admin.gozipp.com` ➔ ชี้ A Record ไปยัง Elastic IP
- `api.gozipp.com` ➔ ชี้ A Record ไปยัง Elastic IP

### 5.2 ขอฟรี SSL ด้วย Let's Encrypt Certbot (กรณีรันตรงบน EC2)
```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d gozipp.com -d www.gozipp.com -d driver.gozipp.com -d admin.gozipp.com -d api.gozipp.com
```

*(กรณีใช้ AWS Application Load Balancer สามารถขอฟรี SSL จาก AWS Certificate Manager (ACM) แล้วผูกที่ ALB ได้เลยโดยไม่ต้องลง Certbot ในเครื่อง)*

---

## 6. รายการตรวจสอบก่อนเปิดใช้งานสาธารณะ (Production Readiness Checklist)

- [x] **PostGIS Extension:** ติดตั้งและเปิดใช้งานเรียบร้อย (คำนวณพิกัด GPS/ระยะทางได้อย่างแม่นยำ)
- [x] **S3 Storage:** ทดสอบอัปโหลดรูปโปรไฟล์ และดึง URL ผ่าน CloudFront CDN
- [x] **PDPA Compliance:** เอกสารบัตรประชาชนคนขับถูกเก็บใน Private S3 และเข้าถึงผ่าน Presigned URLs
- [x] **WebSocket WSS:** รองรับ Sticky Sessions และอัปเดตตำแหน่งทริปสดได้แบบ Real-time
- [x] **Thai Taxi Statutory Meter:** ระบบคำนวณมิเตอร์ 6 ระยะ + รถติด 3 บาท/นาที + ปัดเศษกฎหมาย พร้อมทำงาน
- [x] **Driver Demand Heatmap:** ระบบ H3 Hexagonal พร้อมแสดงจุดหนาแน่นบนแอปคนขับ
