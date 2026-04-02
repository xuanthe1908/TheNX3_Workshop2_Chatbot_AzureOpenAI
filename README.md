# Azure OpenAI / OpenAI-compatible Chatbot Webapp (Next.js + Go)

Webapp chatbot theo phong cách ChatGPT:

- `frontend/`: Next.js (App Router) UI chat
- `backend/`: Golang API proxy gọi **Azure OpenAI** *hoặc* **OpenAI-compatible API** (ví dụ proxy `base_url`)

## Tính năng hiện có

### UI (na ná ChatGPT)

- **Sidebar hội thoại**: New chat, chuyển hội thoại, xoá hội thoại
- **Lưu localStorage**: refresh trang không mất lịch sử
- **Textarea**: auto-grow, `Enter` để gửi, `Shift+Enter` xuống dòng
- **Streaming**: câu trả lời hiện dần (typing effect)
- **Markdown** cho câu trả lời assistant: list, link, code block
- **Upload ảnh/file + preview**: không show URL trong message (preview thumbnail / file pill)
- **Phân tích ảnh (vision)**: ảnh upload được inline thành `data:image/...;base64,...` để model “nhìn” được (không phụ thuộc `localhost`)

### Backend API

- `GET /healthz`: health check
- `POST /api/uploads`: upload file (multipart field `file`, max ~10MB)
- `GET /uploads/{id}`: serve file đã upload
- `POST /api/chat`: trả lời 1 lần (non-stream)
- `POST /api/chat/stream`: trả lời dạng **SSE** (streaming)

## Kiến trúc

```
Next.js (http://localhost:3000)
   |
   |  POST /api/chat  hoặc  POST /api/chat/stream (SSE)
   v
Go backend (http://localhost:8080)
   |
   |  Azure OpenAI REST (Azure mode)
   |    /openai/deployments/{deployment}/chat/completions?api-version=...
   |  hoặc OpenAI-compatible (Proxy mode)
   |    /v1/chat/completions
   v
Azure OpenAI / Proxy / OpenAI-compatible API
```

## Upload & Vision

### Vì sao không gửi link `http://localhost:8080/...` cho model?

Model ở backend/provider **không truy cập được** `localhost` trên máy, nên nếu chỉ gửi URL thì model sẽ nói “không xem được ảnh”.
- Frontend upload ảnh lên backend qua `POST /api/uploads`
- Khi gửi chat, frontend gửi message dạng **multimodal parts**:
  - `{"type":"text","text":"..."}`
  - `{"type":"image_url","image_url":{"url":"upload:<id>"}}`
- Backend sẽ đổi `upload:<id>` → `data:image/...;base64,...` trước khi gọi provider

Nhờ vậy model có thể phân tích ảnh mà không cần fetch URL.

## Yêu cầu môi trường

- Node.js **18+** (khuyến nghị **20+**)
- Go **1.22+**

Kiểm tra nhanh:

```bash
node -v
npm -v
go version
```

## Cấu hình Model Provider

Backend hỗ trợ **2 chế độ** tuỳ theo `AZURE_OPENAI_ENDPOINT`:

### 1) Azure mode (Azure OpenAI chuẩn)

Khi endpoint có dạng `https://<resource-name>.openai.azure.com` thì backend sẽ gọi Azure OpenAI theo URL:

- `/openai/deployments/{AZURE_OPENAI_DEPLOYMENT}/chat/completions?api-version={AZURE_OPENAI_API_VERSION}`

Env:

- `AZURE_OPENAI_ENDPOINT`: `https://<resource-name>.openai.azure.com`
- `AZURE_OPENAI_API_KEY`: key của Azure OpenAI resource
- `AZURE_OPENAI_DEPLOYMENT`: **deployment name**
- `AZURE_OPENAI_API_VERSION`: ví dụ `2024-10-21`

### 2) Proxy mode (OpenAI-compatible base_url)

Nếu bạn có proxy kiểu OpenAI SDK (ví dụ Python):

```python
import openai

client = openai.OpenAI(
    base_url="https://aiportalapi.stu-platform.live/jpe",
    api_key="sk-..."
)
response = client.chat.completions.create(
    model="GPT-4o-mini",
    messages=[{"role": "user", "content": "Hello!"}]
)
```

Thì backend sẽ gọi:

- `POST {AZURE_OPENAI_ENDPOINT}/v1/chat/completions`
- Header: `Authorization: Bearer {AZURE_OPENAI_API_KEY}`
- Body: `model = {AZURE_OPENAI_DEPLOYMENT}`

Env:

- `AZURE_OPENAI_ENDPOINT`: ví dụ `https://aiportalapi.stu-platform.live/jpe`
- `AZURE_OPENAI_API_KEY`: key dạng `sk-...`
- `AZURE_OPENAI_DEPLOYMENT`: **model name** (ví dụ `GPT-4o-mini`)
- `AZURE_OPENAI_API_VERSION`: không dùng trong proxy mode (có thể để giá trị bất kỳ, nhưng vẫn bắt buộc có trong `.env` hiện tại)

## Cấu hình Azure OpenAI

Bạn cần tạo:

- **Azure OpenAI resource**
- **Model deployment** (ví dụ: `gpt-4o-mini`, `gpt-4.1-mini`, …)

Các biến môi trường backend nằm trong `backend/.env` (copy từ `.env.example`):

- `AZURE_OPENAI_ENDPOINT`: Azure endpoint *hoặc* proxy base_url
- `AZURE_OPENAI_API_KEY`: Azure key *hoặc* `sk-...`
- `AZURE_OPENAI_DEPLOYMENT`: **deployment name** (Azure mode) hoặc **model name** (proxy mode)
- `AZURE_OPENAI_API_VERSION`: ví dụ `2024-10-21` (Azure mode)

## Chạy project (local)

### 1) Backend (Golang)

```bash
cd backend
cp .env.example .env

# (tuỳ chọn) kiểm tra format/build
gofmt -w ./cmd/server/*.go
go test ./...

# chạy server
go run ./cmd/server
```

Backend mặc định chạy tại `http://localhost:8080`.

Test nhanh:

```bash
curl http://localhost:8080/healthz
```

### 2) Frontend (Next.js)

Mở terminal khác:

```bash
cd frontend
cp .env.local.example .env.local
npm install
npm run dev
```

Frontend mặc định chạy tại `http://localhost:3000`.

### Cấu hình `next/image` để preview ảnh upload

Vì preview dùng `next/image` với URL `http://localhost:8080/uploads/...`, bạn cần allowlist host trong `frontend/next.config.ts`.
Dự án đã cấu hình sẵn `remotePatterns` cho:

- `http://localhost:8080/uploads/**`
- `http://127.0.0.1:8080/uploads/**`

Sau khi sửa `next.config.ts`, nhớ **restart** `npm run dev`/`yarn dev`.

## Cấu hình Frontend → Backend

Frontend gọi backend theo biến:

- `frontend/.env.local`: `NEXT_PUBLIC_API_BASE_URL` (mặc định `http://localhost:8080`)

Nếu backend chạy port khác, đổi tại đây.

## API contract

### `POST /api/chat`

Request:

```json
{
  "messages": [
    { "role": "system", "content": "..." },
    { "role": "user", "content": "Hello" }
  ]
}
```

Response:

```json
{
  "message": { "role": "assistant", "content": "..." }
}
```

### `GET /healthz`

Response:

```json
{ "status": "ok" }
```

### `POST /api/chat/stream` (SSE)

Request giống `/api/chat`.

Response là SSE events:

- `event: delta` / `data: {"delta":"..."}`
- `event: done` / `data: {"done":true}`
- `event: error` / `data: {"error":"...","details":...}`

### `POST /api/uploads`

Upload file (ảnh hoặc file thường):

- Content-Type: `multipart/form-data`
- Field: `file`

Response:

```json
{
  "id": "....",
  "name": "Mini Trello.png",
  "size": 12345,
  "contentType": "image/png",
  "url": "/uploads/<id>"
}
```

## CORS (khi gọi từ trình duyệt)

Backend đọc `CORS_ALLOW_ORIGINS` (comma-separated) trong `backend/.env`.
Mặc định đã set `http://localhost:3000`.

Ví dụ:

```env
CORS_ALLOW_ORIGINS=http://localhost:3000,http://127.0.0.1:3000
```

## Troubleshooting (macOS)

### 1) `yarn: command not found`

Project đã chuẩn hoá theo **npm**, nên bạn có thể dùng luôn:

```bash
cd frontend
npm install
npm run dev
```

### 2) Lỗi `EACCES` khi cài Yarn/Corepack/global npm (`/usr/local/...`)

Đây là lỗi quyền ghi vào `/usr/local` trên macOS.
Bạn có 3 lựa chọn:

- **Dùng npm** (khuyến nghị, không cần Yarn)
- **Cài Yarn “global” vào home folder**:

```bash
npm config set prefix "$HOME/.npm-global"
echo 'export PATH="$HOME/.npm-global/bin:$PATH"' >> ~/.zshrc
source ~/.zshrc
npm i -g yarn
```

- **Dùng sudo** (không khuyến nghị nếu không cần):

```bash
sudo npm i -g yarn
```

### 3) Backend báo `missing env vars: ...`

Bạn chưa copy hoặc chưa điền đúng `backend/.env`:

```bash
cd backend
cp .env.example .env
```

Sau đó điền đủ `AZURE_OPENAI_*` rồi chạy lại.

### 4) Frontend gửi chat nhưng nhận lỗi 4xx/5xx

- Kiểm tra backend đang chạy và `NEXT_PUBLIC_API_BASE_URL` đúng.
- Nếu bạn dùng **proxy base_url** (OpenAI-compatible) thì:
  - `AZURE_OPENAI_ENDPOINT` phải là base_url (ví dụ `.../jpe`)
  - `AZURE_OPENAI_DEPLOYMENT` phải là **model** (ví dụ `GPT-4o-mini`)
- Nếu bạn dùng **Azure mode** thì:
  - `AZURE_OPENAI_ENDPOINT` phải là `*.openai.azure.com`
  - `AZURE_OPENAI_DEPLOYMENT` là **deployment name**
  - `AZURE_OPENAI_API_VERSION` đúng với resource của bạn
- Sau khi đổi `.env`, nhớ **restart backend** (Ctrl+C rồi `go run ./cmd/server`).

## Guideline phát triển dự án

### Frontend

- **App shell** + sidebar hội thoại: `frontend/src/components/AppShell.tsx`
- **Chat renderer** (markdown + streaming): `frontend/src/components/Chat.tsx`
- Style global: `frontend/src/app/globals.css`

Quy ước:

- Lưu state hội thoại ở `localStorage` (key: `aoai_conversations_v1`)
- UI chat nên giữ `messages: [{role, content}]` tương thích backend

### Backend

- Entry: `backend/cmd/server/main.go`
- Provider client: `backend/cmd/server/azure_openai.go`

Quy ước:

- `AZURE_OPENAI_DEPLOYMENT` được dùng làm **deployment** (Azure mode) hoặc **model** (proxy mode)
- Endpoint streaming trả SSE theo events: `meta`, `delta`, `error`, `done`

## Roadmap / Next steps

- Thêm **auth + user accounts** và lưu hội thoại server-side
- Thêm **RAG** (Azure AI Search) + upload tài liệu
- Thêm **tool calling / function calling** (nếu provider hỗ trợ)
- Thêm **observability**: request id, latency, structured logs

