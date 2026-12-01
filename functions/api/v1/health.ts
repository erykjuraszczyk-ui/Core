type Env = {
  CORTANA_LLM_API_KEY?: string;
  CORTANA_DB?: unknown;
  CORTANA_VECTORIZE?: unknown;
  AUTH_ISSUER?: string;
  AUTH_AUDIENCE?: string;
  AUTH_JWKS_URL?: string;
  AUTH_CLIENT_ID?: string;
  AUTH_CLIENT_SECRET?: string;
  AUTH_REDIRECT_URI?: string;
  AUTH_SESSION_ENCRYPTION_KEY?: string;
  AUTH_NATIVE_CLIENT_IDS?: string;
};

export async function onRequestGet(context: { env: Env }): Promise<Response> {
  const { env } = context;
  const languageModel = Boolean(env.CORTANA_LLM_API_KEY);
  const persistentMemory = Boolean(env.CORTANA_DB);
  const identitySession = Boolean(
    env.AUTH_ISSUER && env.AUTH_AUDIENCE && env.AUTH_JWKS_URL &&
    env.AUTH_CLIENT_ID && env.AUTH_CLIENT_SECRET && env.AUTH_REDIRECT_URI &&
    env.AUTH_SESSION_ENCRYPTION_KEY,
  );

  return Response.json({
    service: "cortana-core",
    version: "0.14.0",
    status: languageModel && persistentMemory ? "ok" : "degraded",
    integrations: {
      languageModel,
      persistentMemory,
      vectorMemory: Boolean(env.CORTANA_VECTORIZE && languageModel),
      identitySession,
      nativeIdentityBridge: Boolean(env.AUTH_NATIVE_CLIENT_IDS?.split(",").some((id) => id.trim())),
      identityMemoryBindingConfigured: Boolean(env.CORTANA_DB),
      speechRecognition: "browser-api",
      speechSynthesis: "browser-api",
      vision: false,
      autonomousCodeChanges: false,
    },
    timestamp: new Date().toISOString(),
  }, {
    status: 200,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
