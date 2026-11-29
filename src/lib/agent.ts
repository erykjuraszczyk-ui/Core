export type AgentMessage = {
  role: "user" | "assistant";
  content: string;
};

type StreamContent = string | Array<{ type?: string; text?: string }> | undefined;

type StreamHandlers = {
  onToken: (token: string) => void;
  onError?: (message: string) => void;
  signal?: AbortSignal;
  memoryToken?: string;
  useAccountMemory?: boolean;
  personality?: "balanced" | "analytical" | "warm" | "concise";
  mood?: "neutral" | "curious" | "supportive" | "focused" | "positive" | "calm";
};

type StreamChunk = {
  choices?: Array<{
    delta?: { content?: StreamContent };
    finish_reason?: string | null;
  }>;
  error?: { message?: string };
};

function extractText(content: StreamContent): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => typeof part.text === "string" ? part.text : "").join("");
  }
  return "";
}

export async function streamAgentReply(
  messages: AgentMessage[],
  handlers: StreamHandlers,
): Promise<void> {
  const response = await fetch("/api/v1/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Accept": "text/event-stream", ...(handlers.memoryToken ? { Authorization: `Bearer ${handlers.memoryToken}` } : {}) },
    body: JSON.stringify({ messages, ...(handlers.useAccountMemory ? { useMemory: true } : {}), ...(handlers.personality ? { personality: handlers.personality } : {}), ...(handlers.mood ? { mood: handlers.mood } : {}) }),
    signal: handlers.signal,
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({})) as {
      error?: string | { message?: string };
    };
    const message = typeof data.error === "string" ? data.error : data.error?.message;
    throw new Error(message || `Błąd API (${response.status}).`);
  }
  if (!response.body) throw new Error("Dostawca nie zwrócił strumienia odpowiedzi.");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");

      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        for (const line of frame.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (!data || data === "[DONE]") continue;
          try {
            const chunk = JSON.parse(data) as StreamChunk;
            if (chunk.error?.message) throw new Error(chunk.error.message);
            const token = extractText(chunk.choices?.[0]?.delta?.content);
            if (token) handlers.onToken(token);
          } catch (error) {
            if (error instanceof SyntaxError) continue;
            throw error;
          }
        }
        boundary = buffer.indexOf("\n\n");
      }
    }
  } finally {
    reader.releaseLock();
  }
}
