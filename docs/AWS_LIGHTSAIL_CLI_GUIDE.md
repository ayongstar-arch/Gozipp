# AWS Lightsail CLI User Guide — คู่มือเริ่มต้นใช้งานสำหรับทีม Gozipp

คู่มือนี้ใช้สำหรับเข้าถึง **Linux Server ผ่าน SSH** และจัดการไฟล์บน **Lightsail Object Storage ผ่าน AWS CLI** โดยไม่ต้องเข้าถึง AWS Management Console (อ้างอิงโครงสร้างจริงจาก [AWS_STARTER_KIT_DEPLOYMENT.md](AWS_STARTER_KIT_DEPLOYMENT.md) และ [docker-compose.aws.yml](../docker-compose.aws.yml))

---

## 1. สิ่งที่ต้องติดตั้งบนเครื่องทีมงาน (ทำครั้งเดียว)

| เครื่องมือ | ตรวจสอบเวอร์ชัน | คำสั่งติดตั้ง |
|---|---|---|
| **OpenSSH Client** | `ssh -V` | ติดตั้งมากับ Windows 10/11, macOS และ Linux |
| **AWS CLI v2** | `aws --version` | Windows: `winget install Amazon.AWSCLI` / macOS: `brew install awscli` / Linux: AWS CLI v2 official installer |

---

## 2. การเข้าถึง Linux Server ผ่าน SSH

### 2.1 จัดเก็บไฟล์คีย์ (`.pem`) และกำหนดสิทธิ์

- **Windows (PowerShell):**
  ```powershell
  New-Item -ItemType Directory -Force -Path "$HOME\.ssh" | Out-Null
  Move-Item ".\gozipp-lightsail.pem" "$HOME\.ssh\gozipp-lightsail.pem"
  icacls "$HOME\.ssh\gozipp-lightsail.pem" /inheritance:r /grant:r "$($env:USERNAME):(R)"
  ```
- **macOS / Linux:**
  ```bash
  mkdir -p ~/.ssh && chmod 700 ~/.ssh
  mv ./gozipp-lightsail.pem ~/.ssh/gozipp-lightsail.pem
  chmod 400 ~/.ssh/gozipp-lightsail.pem
  ```

### 2.2 สร้าง SSH Alias ใน `~/.ssh/config`

```sshconfig
Host gozipp-prod
    HostName <LIGHTSAIL_STATIC_IP>
    User ubuntu
    IdentityFile ~/.ssh/gozipp-lightsail.pem
    IdentitiesOnly yes
    ServerAliveInterval 60
    ServerAliveCountMax 3
```

> **ชื่อ User ตาม OS:** Ubuntu = `ubuntu`, Amazon Linux = `ec2-user`, Debian = `admin`, Bitnami = `bitnami`

### 2.3 การเชื่อมต่อ รับ-ส่งไฟล์ และคำสั่งปฏิบัติการจริงของ Gozipp

```bash
# เข้าสู่เซิร์ฟเวอร์และรับ-ส่งไฟล์
ssh gozipp-prod
scp ./.env gozipp-prod:~/Gozipp/.env
scp gozipp-prod:/var/log/gozipp-backup.log ./

# คำสั่งปฏิบัติการหลัง SSH เข้าเครื่อง (M-Growth 2 GB RAM)
node scripts/aws/preflight-go-live.mjs .env
docker compose -f docker-compose.aws.yml ps
docker stats --no-stream
docker compose -f docker-compose.aws.yml logs -f --tail=100 gozipp-api
bash scripts/aws/deploy.sh              # deploy latest
bash scripts/aws/deploy.sh <git-sha>    # pin / rollback
bash scripts/aws/verify-deploy.sh       # smoke test + TLS expiry check
bash scripts/aws/backup-db.sh           # backup to private bucket
bash scripts/aws/restore-db.sh s3://<private-bucket>/backups/db/<file>.sql.gz
```

---

## 3. การจัดการ Lightsail Object Storage ผ่าน AWS CLI

Lightsail Object Storage รองรับโปรโตคอล **Amazon S3** (Region หลัก: `ap-southeast-1`) จึงจัดการได้ด้วย `aws s3` ผ่าน Profile เฉพาะ:

```bash
# ตั้งค่า Profile ครั้งเดียว
aws configure --profile gozipp-storage
# AWS Access Key ID: <ACCESS_KEY_ID>
# AWS Secret Access Key: <SECRET_ACCESS_KEY>
# Default region name: ap-southeast-1
# Default output format: json

# ดูรายการไฟล์และขนาดรวม
aws s3 ls s3://gozipp-media-public/ --recursive --human-readable --summarize --profile gozipp-storage
aws s3 ls s3://gozipp-docs-private/backups/db/ --human-readable --profile gozipp-storage

# อัปโหลด / ดาวน์โหลด
aws s3 cp ./banner.webp s3://gozipp-media-public/assets/banner.webp --profile gozipp-storage
aws s3 cp s3://gozipp-docs-private/backups/db/<backup-file>.sql.gz ./ --profile gozipp-storage

# ซิงค์ทั้งโฟลเดอร์ (ตรวจด้วย --dryrun ก่อนเสมอ)
aws s3 sync ./public-assets s3://gozipp-media-public/assets/ --dryrun --profile gozipp-storage
aws s3 sync ./public-assets s3://gozipp-media-public/assets/ --profile gozipp-storage

# สร้าง Presigned URL ชั่วคราวสำหรับเอกสาร KYC (หมดอายุใน 5 นาที)
aws s3 presign s3://gozipp-docs-private/private/onboarding/<file-name> --expires-in 300 --profile gozipp-storage

# ลบไฟล์เดี่ยว
aws s3 rm s3://gozipp-media-public/assets/old-file.png --profile gozipp-storage
```

---

## 4. กฎความปลอดภัยและการแก้ปัญหาเบื้องต้น

- **ห้าม Commit หรือแชร์** `.pem`, `~/.aws/credentials` และ `.env` ลง Git
- **ห้ามเปิด Public Access** บน `gozipp-docs-private` (เก็บเอกสาร KYC ตาม PDPA และไฟล์สำรองฐานข้อมูล)
- **ใช้ `--dryrun` เสมอ** ก่อนสั่ง `aws s3 sync --delete` หรือ `aws s3 rm --recursive`

| อาการ / Error | สาเหตุ | วิธีแก้ |
|---|---|---|
| `WARNING: UNPROTECTED PRIVATE KEY FILE!` | สิทธิ์ไฟล์ `.pem` เปิดกว้างเกินไป | รัน `icacls` (Windows) หรือ `chmod 400` (macOS/Linux) |
| `Permission denied (publickey)` | ชื่อ `User` หรือ path คีย์ผิด | ตรวจสอบชื่อ User ตาม OS และ `IdentityFile` |
| `AccessDenied` | Key ไม่มีสิทธิ์ใน Bucket หรือระบุผิด Profile | ตรวจชื่อ Bucket และ `--profile gozipp-storage` |
| `RequestTimeTooSkewed` | เวลาเครื่องไม่ตรงมาตรฐาน | เปิด Sync เวลาอัตโนมัติ (NTP) |
