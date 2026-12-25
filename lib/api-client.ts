"use client";

let cachedToken: { token: string; expiresAt: number } | null = null;
let tokenRequest: Promise<string> | null = null;
const TOKEN_TIMEOUT_MS = 8_000;
const AI_TIMEOUT_MS = 35_000;

function failure(status:number,error:string):Response {
  return Response.json({success:false,error},{status});
}

/** Bound the entire response (headers and body), including weak-network stalls. */
async function fetchJson(url:string, init:RequestInit, timeoutMs:number):Promise<Response> {
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),timeoutMs);
  try {
    const response=await fetch(url,{...init,signal:controller.signal});
    if(response.headers.get("content-type")?.includes("json")) {
      try {
        const body=await response.text();
        JSON.parse(body);
        return new Response(body,{status:response.status,headers:{"Content-Type":"application/json"}});
      } catch { if(controller.signal.aborted)return failure(504,"Service timed out. Please try again."); }
    }
    const status=response.ok?502:response.status;
    return failure(status>=400&&status<=599?status:502,status===504?"Service timed out. Please try again.":"Service returned an invalid response. Please try again.");
  } catch {
    return controller.signal.aborted?failure(504,"Service timed out. Please try again."):failure(503,"Network unavailable. Check your connection or enter manually.");
  } finally { clearTimeout(timer); }
}

async function getClientApiToken(forceRefresh=false):Promise<string> {
  if(!forceRefresh&&cachedToken&&Date.now()<cachedToken.expiresAt-30_000)return cachedToken.token;
  if(tokenRequest)return tokenRequest;
  tokenRequest=(async()=>{
    const res=await fetchJson("/api/token",{cache:"no-store",credentials:"same-origin"},TOKEN_TIMEOUT_MS);
    if(!res.ok)return "";
    const data=await res.json();
    if(typeof data?.token!=="string"||!data.token)return "";
    cachedToken={token:data.token,expiresAt:Number(data.expiresAt)||Date.now()+300_000};
    return data.token;
  })();
  try{return await tokenRequest;}finally{tokenRequest=null;}
}

/** Retry only an explicit pre-AI 403 token rejection, never a timeout or 5xx. */
export async function fetchAiEndpoint(url:string,payload:unknown):Promise<Response> {
  const send=(token:string)=>fetchJson(url,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json","X-RT-Token":token},body:JSON.stringify(payload)},AI_TIMEOUT_MS);
  const token=await getClientApiToken();
  if(!token)return failure(503,"Unable to obtain an AI request token. Check your connection or enter manually.");
  const res=await send(token);
  if(res.status===403){
    // Don't discard a newer token that a concurrent request already refreshed.
    if(cachedToken?.token===token)cachedToken=null;
    const freshToken=await getClientApiToken();
    if(freshToken)return send(freshToken);
  }
  return res;
}
