import type { AIProviderConfig } from "@/lib/ai-provider";

export class AIRequestError extends Error {
  constructor(public readonly status:number, message:string) { super(message); this.name="AIRequestError"; }
}

/** Avoid leaking raw upstream error bodies, URLs, prompts or credentials to browsers. */
export async function readRequestJson(request:Request):Promise<Record<string,unknown>> {
  try { const value:unknown=await request.json();if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("Expected object");return value as Record<string,unknown>; }
  catch { throw new AIRequestError(400,"Invalid JSON request."); }
}

export function parseModelJson(content:string):unknown {
  try { return JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim()); }
  catch { throw new AIRequestError(422,"AI returned incomplete or invalid structured data. Please retry or enter manually."); }
}

export async function requestAIContent(config:AIProviderConfig, body:Record<string,unknown>, timeoutMs=20_000, fetcher:typeof fetch=fetch):Promise<string> {
  try {
    // One timeout covers both headers and the response body; no blind retry of billable requests.
    const res=await fetcher(`${config.baseUrl.replace(/\/+$/, "")}/chat/completions`,{
      method:"POST",signal:AbortSignal.timeout(timeoutMs),headers:{"Content-Type":"application/json",Authorization:`Bearer ${config.apiKey}`},body:JSON.stringify(body),
    });
    if(!res.ok) {
      if(res.status===429)throw new AIRequestError(429,"AI provider is busy. Please try again later.");
      if(res.status===408||res.status===504)throw new AIRequestError(504,"AI provider timed out. Please try again.");
      throw new AIRequestError(502,`AI provider request failed (HTTP ${res.status}). Please try again later.`);
    }
    let json:unknown;
    try { json=await res.json(); } catch(error){
      if(error instanceof Error && ["TimeoutError","AbortError"].includes(error.name))throw error;
      throw new AIRequestError(502,"AI provider returned an invalid response. Please try again later.");
    }
    const choice=(json as {choices?:Array<{finish_reason?:unknown;message?:{content?:unknown}}> }|null)?.choices?.[0];
    if(choice?.finish_reason==="length")throw new AIRequestError(422,"AI output was truncated. Split the document into smaller parts and try again.");
    const content=choice?.message?.content;
    if(typeof content!=="string"||!content.trim())throw new AIRequestError(502,"AI provider returned an empty response. Please try again.");
    return content.trim();
  } catch(error) {
    if(error instanceof AIRequestError)throw error;
    if(error instanceof Error && ["TimeoutError","AbortError"].includes(error.name))throw new AIRequestError(504,"AI provider timed out. Please try again.");
    throw new AIRequestError(502,"AI service connection failed. Please try again later.");
  }
}

export function aiFailure(error:unknown):{status:number;error:string} {
  return error instanceof AIRequestError ? {status:error.status,error:error.message} : {status:500,error:"Unexpected service error. Please try again."};
}
