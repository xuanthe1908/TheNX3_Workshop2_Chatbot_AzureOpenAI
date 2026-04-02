"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Attachment, ChatMessage } from "@/components/AppShell";
import Image from "next/image";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";

function apiBaseUrl() {
  const raw = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:8080";
  return raw.replace(/\/+$/, "");
}

type ApiContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

type ApiMessage = {
  role: "system" | "user" | "assistant";
  content: string | ApiContentPart[];
};

type UploadedFile = Attachment;

function isImage(contentType: string) {
  return contentType.startsWith("image/");
}

function formatBytes(n: number) {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

async function uploadFile(file: File, signal: AbortSignal): Promise<UploadedFile> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(`${apiBaseUrl()}/api/uploads`, {
    method: "POST",
    body: form,
    signal
  });
  const text = await res.text();
  if (!res.ok) throw new Error(text || `Upload failed (${res.status})`);
  return JSON.parse(text) as UploadedFile;
}

function toApiMessages(messages: ChatMessage[]): ApiMessage[] {
  return messages.map((m) => ({ role: m.role, content: m.content }));
}

async function postChat(messages: ApiMessage[], signal: AbortSignal) {
  const res = await fetch(`${apiBaseUrl()}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages }),
    signal
  });

  const text = await res.text();
  let data: any = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    // leave as text fallback
  }

  if (!res.ok) {
    const msg =
      (data && (data.error || data.message)) ||
      (typeof text === "string" && text) ||
      `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data as { message: ChatMessage };
}

async function streamChat(
  messages: ApiMessage[],
  signal: AbortSignal,
  onDelta: (delta: string) => void
) {
  const res = await fetch(`${apiBaseUrl()}/api/chat/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages }),
    signal
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `Request failed (${res.status})`);
  }
  if (!res.body) {
    const data = await res.json();
    return data;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });

    // SSE events separated by blank line
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const rawEvent = buf.slice(0, idx);
      buf = buf.slice(idx + 2);

      let eventName = "";
      let dataLine = "";
      for (const line of rawEvent.split("\n")) {
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        if (line.startsWith("data:")) dataLine += line.slice(5).trim();
      }
      if (!dataLine) continue;

      let payload: any = null;
      try {
        payload = JSON.parse(dataLine);
      } catch {
        payload = { raw: dataLine };
      }

      if (eventName === "delta") {
        const d = String(payload?.delta ?? "");
        if (d) onDelta(d);
      } else if (eventName === "error") {
        throw new Error(String(payload?.error ?? "stream error"));
      } else if (eventName === "done") {
        return;
      }
    }
  }
}

function defaultSystemPrompt(): ChatMessage {
  return {
    role: "system" as const,
    content:
      "You are a helpful assistant. Keep answers concise, and ask clarifying questions when needed."
  };
}

export default function Chat({
  conversationId,
  messages,
  setMessages
}: {
  conversationId: string;
  messages: ChatMessage[];
  setMessages: (msgs: ChatMessage[]) => void;
}) {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploads, setUploads] = useState<UploadedFile[]>([]);
  const [uploading, setUploading] = useState(false);

  const messagesRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const displayMessages = useMemo(
    () => messages.filter((m) => m.role !== "system"),
    [messages]
  );

  useEffect(() => {
    setError(null);
    setBusy(false);
    setInput("");
    setUploads([]);
    setUploading(false);
  }, [conversationId]);

  useEffect(() => {
    const el = messagesRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [displayMessages.length, busy]);

  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "0px";
    ta.style.height = `${Math.min(180, ta.scrollHeight)}px`;
  }, [input]);

  function clearChat() {
    setError(null);
    setBusy(false);
    setInput("");
    setMessages([defaultSystemPrompt()]);
    setUploads([]);
    textareaRef.current?.focus();
  }

  function buildUserContent(text: string, files: UploadedFile[]) {
    // ChatGPT-like: keep message text clean; render attachments as previews (not raw URLs).
    return text;
  }

  function buildUserApiContent(text: string, files: UploadedFile[]): string | ApiContentPart[] {
    const imgs = files.filter((f) => isImage(f.contentType));
    const docs = files.filter((f) => !isImage(f.contentType));

    if (imgs.length === 0) {
      const docList = docs.length
        ? `\n\nFiles attached (names only):\n${docs.map((d) => `- ${d.name} (${formatBytes(d.size)})`).join("\n")}`
        : "";
      return (text || "") + docList;
    }

    const parts: ApiContentPart[] = [];
    const introText = [
      text?.trim() ? text.trim() : "",
      docs.length
        ? `Files attached (names only):\n${docs.map((d) => `- ${d.name} (${formatBytes(d.size)})`).join("\n")}`
        : ""
    ]
      .filter(Boolean)
      .join("\n\n");

    if (introText) parts.push({ type: "text", text: introText });
    for (const img of imgs) {
      parts.push({ type: "image_url", image_url: { url: `upload:${img.id}` } });
    }
    return parts;
  }

  async function onPickFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    if (busy || uploading) return;

    setError(null);
    setUploading(true);
    const controller = new AbortController();

    try {
      const next: UploadedFile[] = [];
      for (const f of Array.from(files)) {
        // basic client-side guard
        if (f.size > 10 * 1024 * 1024) {
          throw new Error(`File too large: ${f.name} (max 10MB)`);
        }
        const up = await uploadFile(f, controller.signal);
        next.push(up);
      }
      setUploads((prev) => [...prev, ...next]);
    } catch (e: any) {
      setError(e?.message ?? "Upload failed");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function onSend() {
    const text = input.trim();
    if ((!text && uploads.length === 0) || busy || uploading) return;

    setError(null);
    setBusy(true);

    const controller = new AbortController();
    const userContent = buildUserContent(text, uploads);
    const userApiContent = buildUserApiContent(text, uploads);
    const userMsg: ChatMessage = {
      role: "user",
      content: userContent,
      attachments: uploads.length ? uploads : undefined
    };
    const next = [...messages, userMsg];
    // optimistic: add empty assistant message for streaming
    const withAssistant = [...next, { role: "assistant", content: "" } as const];
    setMessages(withAssistant);
    setInput("");
    setUploads([]);

    try {
      const apiMessages: ApiMessage[] = [
        ...toApiMessages(messages),
        { role: "user", content: userApiContent }
      ];

      let acc = "";
      await streamChat(apiMessages, controller.signal, (d) => {
        acc += d;
        setMessages([
          ...next,
          {
            role: "assistant",
            content: acc
          }
        ]);
      });

      if (acc.trim().length === 0) {
        // Fallback to non-stream if upstream didn't stream.
        const data = await postChat(apiMessages, controller.signal);
        setMessages([...next, data.message]);
      }
    } catch (e: any) {
      setError(e?.message ?? "Something went wrong");
      setMessages(next);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="chatBody">
      <div className="messages" ref={messagesRef}>
        {displayMessages.length === 0 ? (
          <div className="row">
            <div className="rowInner">
              <div className="avatar">A</div>
              <div className="bubble" style={{ color: "var(--muted)" }}>
                Hỏi gì đó để bắt đầu.
              </div>
            </div>
          </div>
        ) : null}

        {displayMessages.map((m, idx) => {
          const isUser = m.role === "user";
          const atts = m.attachments ?? [];
          return (
            <div className="row" key={idx}>
              <div className="rowInner">
                <div className={["avatar", isUser ? "avatarUser" : ""].join(" ")}>
                  {isUser ? "U" : "A"}
                </div>
                <div>
                  <div className={["bubble", !isUser ? "md" : ""].join(" ")}>
                    {isUser ? (
                      m.content
                    ) : (
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm]}
                        rehypePlugins={[rehypeHighlight]}
                      >
                        {m.content}
                      </ReactMarkdown>
                    )}
                  </div>

                  {isUser && atts.length ? (
                    <div className="attachments">
                      {atts.map((a) => {
                        const src = `${apiBaseUrl()}${a.url}`;
                        return isImage(a.contentType) ? (
                          <a key={a.id} className="thumb" href={src} target="_blank">
                            <Image src={src} alt={a.name} width={120} height={90} />
                          </a>
                        ) : (
                          <a key={a.id} className="filePill" href={src} target="_blank">
                            <span className="fileIcon">FILE</span>
                            <span className="fileMeta">
                              <span className="fileName">{a.name}</span>
                              <span className="fileSize">{formatBytes(a.size)}</span>
                            </span>
                          </a>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          );
        })}

        {busy ? (
          <div className="row">
            <div className="rowInner">
              <div className="avatar">A</div>
              <div className="bubble" style={{ color: "var(--muted)" }}>
                Đang trả lời…
              </div>
            </div>
          </div>
        ) : null}
      </div>

      <div className="composer">
        <div className="composerInner">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            style={{ display: "none" }}
            onChange={(e) => void onPickFiles(e.target.files)}
          />
          <textarea
            ref={textareaRef}
            className="textarea"
            placeholder="Nhập tin nhắn…"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void onSend();
              }
            }}
            disabled={busy || uploading}
            rows={1}
          />

          <div className="btnRow">
            <button
              className="btn"
              onClick={() => fileInputRef.current?.click()}
              disabled={busy || uploading}
            >
              {uploading ? "Uploading…" : "Attach"}
            </button>
            <button className="btn" onClick={clearChat} disabled={busy}>
              Clear
            </button>
            <button
              className={["btn", "btnPrimary"].join(" ")}
              onClick={() => void onSend()}
              disabled={busy || uploading || (input.trim().length === 0 && uploads.length === 0)}
            >
              Send
            </button>
          </div>
        </div>

        {uploads.length ? (
          <div className="hint" style={{ marginTop: 8 }}>
            Attached:{" "}
            {uploads.map((u) => (
              <span key={u.id} style={{ marginRight: 10 }}>
                <span className="kbd">{u.name}</span>
              </span>
            ))}
          </div>
        ) : null}

        {error ? <div className="error">{error}</div> : null}

        <div className="hint">
          <span className="kbd">Enter</span> để gửi • <span className="kbd">Shift</span>+
          <span className="kbd">Enter</span> xuống dòng • Lưu hội thoại tự động
        </div>
      </div>
    </div>
  );
}

