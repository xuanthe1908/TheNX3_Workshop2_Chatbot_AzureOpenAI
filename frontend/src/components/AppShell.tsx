"use client";

import { useEffect, useMemo, useState } from "react";
import Chat from "@/components/Chat";

type Role = "system" | "user" | "assistant";

export type Attachment = {
  id: string;
  name: string;
  size: number;
  contentType: string;
  url: string; // backend relative (/uploads/:id)
};

export type ChatMessage = {
  role: Role;
  content: string;
  attachments?: Attachment[];
};

type Conversation = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
};

const CONV_KEY = "aoai_conversations_v1";
const ACTIVE_KEY = "aoai_conversations_active_id_v1";

function now() {
  return Date.now();
}

function newId() {
  return `c_${Math.random().toString(16).slice(2)}_${Date.now().toString(16)}`;
}

function defaultSystemPrompt(): ChatMessage {
  return {
    role: "system",
    content:
      "You are a helpful assistant. Keep answers concise, and ask clarifying questions when needed."
  };
}

function makeConversation(): Conversation {
  const ts = now();
  return {
    id: newId(),
    title: "New chat",
    createdAt: ts,
    updatedAt: ts,
    messages: [defaultSystemPrompt()]
  };
}

function safeParse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function sanitizeConversations(input: any): Conversation[] {
  if (!Array.isArray(input)) return [];
  const out: Conversation[] = [];

  for (const c of input) {
    if (!c || typeof c !== "object") continue;
    const id = String((c as any).id ?? "");
    if (!id) continue;
    const title = String((c as any).title ?? "New chat").slice(0, 80);
    const createdAt = Number((c as any).createdAt ?? now());
    const updatedAt = Number((c as any).updatedAt ?? createdAt);
    const msgsRaw = (c as any).messages;
    const msgs: ChatMessage[] = Array.isArray(msgsRaw)
      ? msgsRaw
          .filter((m: any) => m && typeof m === "object")
          .map((m: any) => {
            const attsRaw = (m as any).attachments;
            const attachments: Attachment[] | undefined = Array.isArray(attsRaw)
              ? attsRaw
                  .filter((a: any) => a && typeof a === "object")
                  .map((a: any) => ({
                    id: String(a.id ?? ""),
                    name: String(a.name ?? ""),
                    size: Number(a.size ?? 0),
                    contentType: String(a.contentType ?? ""),
                    url: String(a.url ?? "")
                  }))
                  .filter((a: Attachment) => !!a.id && !!a.url)
              : undefined;

            const msg: ChatMessage = {
              role: m.role as Role,
              content: String(m.content ?? "")
            };
            if (attachments && attachments.length) msg.attachments = attachments;
            return msg;
          })
          .filter(
            (m: any) =>
              (m.role === "system" ||
                m.role === "user" ||
                m.role === "assistant") &&
              typeof m.content === "string"
          )
      : [];

    out.push({
      id,
      title: title || "New chat",
      createdAt: Number.isFinite(createdAt) ? createdAt : now(),
      updatedAt: Number.isFinite(updatedAt) ? updatedAt : now(),
      messages: msgs.length ? msgs : [defaultSystemPrompt()]
    });
  }

  return out;
}

function deriveTitle(messages: ChatMessage[]) {
  const firstUser = messages.find((m) => m.role === "user")?.content?.trim();
  if (!firstUser) return "New chat";
  const oneLine = firstUser.replace(/\s+/g, " ").slice(0, 50);
  return oneLine || "New chat";
}

export default function AppShell() {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string>("");

  useEffect(() => {
    const stored = sanitizeConversations(safeParse<any>(localStorage.getItem(CONV_KEY)));
    const storedActive = String(localStorage.getItem(ACTIVE_KEY) ?? "");

    if (stored.length) {
      setConversations(stored);
      const exists = stored.some((c) => c.id === storedActive);
      setActiveId(exists ? storedActive : stored[0]!.id);
      return;
    }

    const initial = makeConversation();
    setConversations([initial]);
    setActiveId(initial.id);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(CONV_KEY, JSON.stringify(conversations));
      localStorage.setItem(ACTIVE_KEY, activeId);
    } catch {
      // ignore
    }
  }, [conversations, activeId]);

  const active = useMemo(
    () => conversations.find((c) => c.id === activeId) ?? null,
    [conversations, activeId]
  );

  const sorted = useMemo(() => {
    return [...conversations].sort((a, b) => b.updatedAt - a.updatedAt);
  }, [conversations]);

  function newChat() {
    const c = makeConversation();
    setConversations((prev) => [c, ...prev]);
    setActiveId(c.id);
  }

  function deleteChat(id: string) {
    setConversations((prev) => prev.filter((c) => c.id !== id));
    setActiveId((prevActive) => {
      if (prevActive !== id) return prevActive;
      const remaining = conversations.filter((c) => c.id !== id);
      return remaining[0]?.id ?? "";
    });
  }

  function updateMessages(id: string, messages: ChatMessage[]) {
    setConversations((prev) =>
      prev.map((c) => {
        if (c.id !== id) return c;
        const updatedAt = now();
        const title = deriveTitle(messages);
        return { ...c, messages, title, updatedAt };
      })
    );
  }

  return (
    <div className={["gptLayout", sidebarOpen ? "sidebarOpen" : "sidebarClosed"].join(" ")}>
      <aside className={["gptSidebar", sidebarOpen ? "open" : ""].join(" ")}>
        <div className="sidebarTop">
          <button className="iconBtn" onClick={() => setSidebarOpen(false)}>
            ☰
          </button>
          <button className="btn btnPrimary" onClick={newChat}>
            New chat
          </button>
        </div>

        <div className="sidebarList">
          {sorted.map((c) => {
            const isActive = c.id === activeId;
            return (
              <div
                key={c.id}
                className={["convItem", isActive ? "active" : ""].join(" ")}
                onClick={() => setActiveId(c.id)}
                role="button"
                tabIndex={0}
              >
                <div className="convTitle">{c.title}</div>
                <button
                  className="iconBtn danger"
                  title="Delete"
                  onClick={(e) => {
                    e.stopPropagation();
                    deleteChat(c.id);
                  }}
                >
                  ✕
                </button>
              </div>
            );
          })}
        </div>
      </aside>

      <div className="gptMain">
        <div className="topbar">
          <div className="topbarInner">
            <div className="topbarLeft">
              <button className="iconBtn" onClick={() => setSidebarOpen((v) => !v)}>
                ☰
              </button>
              <div className="brand">
                <div className="brandTitle">{active?.title ?? "Azure OpenAI Chat"}</div>
                <div className="brandSub">Next.js • Go • Azure OpenAI</div>
              </div>
            </div>
          </div>
        </div>

        <main className="content">
          <section className="chatFrame">
            {active ? (
              <Chat
                conversationId={active.id}
                messages={active.messages}
                setMessages={(msgs) => updateMessages(active.id, msgs)}
              />
            ) : (
              <div style={{ padding: 18, color: "var(--muted)" }}>No conversation.</div>
            )}
          </section>
        </main>
      </div>
    </div>
  );
}

