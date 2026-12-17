// Keep the default aligned with the agent (checked by setup.test.ts).
export const DEFAULT_PI_MODEL = "deepseek/deepseek-v4.1-flash-1017";

// Model IDs are data, never URLs or credentials. Allow variants such as :free.
export function isModelId(id: unknown): id is string {
  return (
    typeof id === "string" &&
    id.length <= 256 &&
    /^([a-z0-9._:@+~-]+\/)+[a-z0-9._:@+~-]+$/i.test(id)
  );
}

export function modelList(data: unknown) {
  if (!Array.isArray(data)) return [];
  return data
    .flatMap((row) => {
      if (!isModelId(row?.id)) return [];
      const params: unknown = row.supported_parameters;
      return [
        {
          id: row.id as string,
          name: typeof row.name === "string" ? String(row.name) : String(row.id),
          tools: Array.isArray(params) ? params.includes("tools") : null,
          reasoning: Array.isArray(params) ? params.includes("reasoning") : null,
        },
      ];
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

// No pagination parameters requests the complete public text-model catalog.
// This request never includes the user's API key or game data.
export async function openRouterModels() {
  const response = await fetch("https://openrouter.ai/api/v1/models", {
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("Model catalog unavailable");
  const result = (await response.json()) as { data: unknown };
  return modelList(result.data);
}
