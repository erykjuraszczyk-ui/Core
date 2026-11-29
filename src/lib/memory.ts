export type MemoryEntry = {
  id: string;
  kind: "semantic" | "episode";
  content: string;
  tags: string[];
  source: string;
  createdAt: string;
  updatedAt: string;
};

export type IdentityMemoryStatus = {
  linked: boolean;
  entries: number;
  createdAt?: string;
};

const TOKEN_KEY = "cortana.memory.token.v1";

function errorMessage(value: unknown, fallback: string): string {
  if (typeof value === "string" && value.trim()) return value;
  if (value && typeof value === "object" && "message" in value) {
    const message = (value as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return fallback;
}

export function readMemoryToken(): string | null {
  try { return window.localStorage.getItem(TOKEN_KEY); }
  catch { return null; }
}

export function storeMemoryToken(token: string): void {
  window.localStorage.setItem(TOKEN_KEY, token);
}

export function clearMemoryToken(): void {
  window.localStorage.removeItem(TOKEN_KEY);
}

async function request<T>(path: string, token?: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body) headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(path, { ...init, headers, cache: "no-store", credentials: "same-origin" });
  const data = await response.json().catch(() => ({})) as T & { error?: unknown };
  if (!response.ok) throw new Error(errorMessage(data.error, `Błąd pamięci (${response.status}).`));
  return data;
}

async function identityRequest<T>(path: string, init?: RequestInit): Promise<T> {
  return request<T>(path, undefined, init);
}

export async function initializeMemory(): Promise<string> {
  const result = await request<{ token: string }>("/api/memory", undefined, {
    method: "POST",
    body: JSON.stringify({ action: "initialize" }),
  });
  return result.token;
}

export async function listMemories(token: string): Promise<MemoryEntry[]> {
  const result = await request<{ entries: MemoryEntry[] }>("/api/memory", token);
  return result.entries;
}

export async function saveMemory(token: string, content: string, kind: MemoryEntry["kind"]): Promise<MemoryEntry> {
  const result = await request<{ entry: MemoryEntry }>("/api/memory", token, {
    method: "POST",
    body: JSON.stringify({ action: "save", content, kind }),
  });
  return result.entry;
}

export async function deleteMemory(token: string, id?: string): Promise<void> {
  const path = id ? `/api/memory?id=${encodeURIComponent(id)}` : "/api/memory";
  await request<{ deleted: boolean }>(path, token, { method: "DELETE" });
}

export async function updateMemory(token: string, id: string, content: string, kind: MemoryEntry["kind"]): Promise<void> {
  await request<{ updated: boolean }>("/api/memory", token, {
    method: "POST",
    body: JSON.stringify({ action: "update", id, content, kind }),
  });
}

export async function getIdentityMemoryStatus(): Promise<IdentityMemoryStatus> {
  return identityRequest<IdentityMemoryStatus>("/api/v1/memory/spaces");
}

export async function linkMemoryToIdentity(token: string): Promise<{ linked: boolean; entries?: number; alreadyLinked?: boolean }> {
  return request("/api/v1/memory/link", token, {
    method: "POST",
    body: JSON.stringify({ consent: true }),
  });
}

export async function createIdentityMemory(): Promise<{ created: boolean; linked: boolean }> {
  return identityRequest("/api/v1/memory/spaces", {
    method: "POST",
    body: JSON.stringify({ consent: true }),
  });
}

export async function listIdentityMemories(): Promise<MemoryEntry[]> {
  const result = await identityRequest<{ entries: MemoryEntry[] }>("/api/v1/memory/entries");
  return result.entries;
}

export async function saveIdentityMemory(
  content: string,
  kind: MemoryEntry["kind"],
): Promise<MemoryEntry> {
  const result = await identityRequest<{ entry: MemoryEntry }>("/api/v1/memory/entries", {
    method: "POST",
    headers: { "Idempotency-Key": crypto.randomUUID().replaceAll("-", "") },
    body: JSON.stringify({ content, kind, tags: [] }),
  });
  return result.entry;
}

export async function updateIdentityMemory(
  id: string,
  content: string,
  kind: MemoryEntry["kind"],
): Promise<MemoryEntry> {
  const result = await identityRequest<{ entry: MemoryEntry }>(`/api/v1/memory/entries/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": crypto.randomUUID().replaceAll("-", "") },
    body: JSON.stringify({ content, kind }),
  });
  return result.entry;
}

export async function deleteIdentityMemory(id: string): Promise<void> {
  await identityRequest<{ deleted: boolean }>(`/api/v1/memory/entries/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function deleteIdentityMemorySpace(): Promise<void> {
  await identityRequest<{ deleted: boolean }>("/api/v1/memory/spaces", { method: "DELETE" });
}
