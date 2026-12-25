import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import vm from "node:vm";
const token=(value:string)=>Response.json({token:value,expiresAt:Date.now()+300_000});
const reply=()=>Response.json({success:true,data:{total_amount:37}});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();vi.resetModules();});

describe("Client AI failure recovery",()=>{
  it("refreshes one expired token and retries only once",async()=>{
    const fetch=vi.fn().mockResolvedValueOnce(token("old")).mockResolvedValueOnce(Response.json({success:false},{status:403})).mockResolvedValueOnce(token("new")).mockResolvedValueOnce(reply());
    vi.stubGlobal("fetch",fetch);
    const {fetchAiEndpoint}=await import("@/lib/api-client");
    expect((await fetchAiEndpoint("/api/ai/quick-log",{})).ok).toBe(true);
    expect(fetch.mock.calls.map(x=>x[0])).toEqual(["/api/token","/api/ai/quick-log","/api/token","/api/ai/quick-log"]);
    expect(fetch.mock.calls[3][1].headers["X-RT-Token"]).toBe("new");
  });
  it("does not call a billable endpoint when token fetch fails",async()=>{
    const fetch=vi.fn().mockRejectedValue(new TypeError("offline"));vi.stubGlobal("fetch",fetch);
    const {fetchAiEndpoint}=await import("@/lib/api-client");
    const res=await fetchAiEndpoint("/api/ai/quick-log",{});
    expect(res.status).toBe(503);expect(await res.json()).toMatchObject({success:false});expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("does not retry a 504 gateway response and normalizes HTML",async()=>{
    const fetch=vi.fn().mockResolvedValueOnce(token("ok")).mockResolvedValueOnce(new Response("<html>secret upstream</html>",{status:504}));vi.stubGlobal("fetch",fetch);
    const {fetchAiEndpoint}=await import("@/lib/api-client");
    const res=await fetchAiEndpoint("/api/ai/quick-log",{});expect(res.status).toBe(504);expect(await res.json()).toMatchObject({success:false,error:"Service timed out. Please try again."});expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("bounds a stalled connection without duplicating the AI POST",async()=>{
    vi.useFakeTimers();const fetch=vi.fn().mockResolvedValueOnce(token("ok")).mockImplementationOnce((_url,init)=>new Promise((_resolve,reject)=>init.signal.addEventListener("abort",()=>reject(new DOMException("Aborted","AbortError")),{once:true})));vi.stubGlobal("fetch",fetch);
    const {fetchAiEndpoint}=await import("@/lib/api-client");const pending=fetchAiEndpoint("/api/ai/quick-log",{});await vi.advanceTimersByTimeAsync(35_001);const res=await pending;expect(res.status).toBe(504);expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("coalesces token requests for concurrent submissions",async()=>{
    const fetch=vi.fn().mockImplementation(async(url)=>url==="/api/token"?token("one"):reply());vi.stubGlobal("fetch",fetch);
    const {fetchAiEndpoint}=await import("@/lib/api-client");await Promise.all([fetchAiEndpoint("/api/a",{}),fetchAiEndpoint("/api/b",{})]);expect(fetch.mock.calls.filter(x=>x[0]==="/api/token")).toHaveLength(1);
  });
});

const worker=fs.readFileSync(new URL("../public/sw.js",import.meta.url),"utf8");
function serviceWorker(cached:string[]=[],network=vi.fn(async()=>{throw new Error("offline");}) as unknown as typeof fetch){
  const listeners:Record<string,(e:Record<string,unknown>)=>void>={};
  const key=(r:Request|string)=>typeof r==="string"?r:new URL(r.url).pathname+new URL(r.url).search;
  const entries=new Map(cached.map(route=>[route,new Response(`<html>${route}</html>`,{headers:{"Content-Type":"text/html"}})]));
  const cache={match:vi.fn(async(r:Request|string)=>entries.get(key(r))?.clone()),put:vi.fn(async(r:Request|string,res:Response)=>{entries.set(key(r),res)})};
  const ctx=vm.createContext({self:{location:{origin:"https://beta.test"},addEventListener:(name:string,fn:(e:Record<string,unknown>)=>void)=>{listeners[name]=fn},clients:{claim:vi.fn()}},caches:{open:async()=>cache,keys:async()=>[],delete:vi.fn()},URL,Request,Response,AbortController,setTimeout,clearTimeout,fetch:network,console});vm.runInContext(worker,ctx);
  const navigate=(path:string)=>{let response:Promise<Response>|undefined;listeners.fetch({request:{url:"https://beta.test"+path,method:"GET",mode:"navigate",headers:new Headers()},respondWith:(p:Promise<Response>)=>{response=p}});return response;};
  return {navigate,cache,network};
}
describe("Offline service worker navigation",()=>{
  it("returns the exact cached route, not another page's HTML",async()=>{const sw=serviceWorker(["/scan","/dashboard"]);expect(await (await sw.navigate("/scan"))?.text()).toBe("<html>/scan</html>");});
  it("returns an honest offline screen for an uncached route",async()=>{const sw=serviceWorker(["/dashboard"]);const response=await sw.navigate("/settings");expect(response?.status).toBe(503);const html=await response?.text();expect(html).toContain("Slipbook is offline");expect(html).toContain('href="/dashboard"');expect(html).not.toBe("<html>/dashboard</html>");});
  it("does not intercept auth or API navigation",()=>{const sw=serviceWorker();expect(sw.navigate("/auth/callback?code=secret")).toBeUndefined();expect(sw.navigate("/login")).toBeUndefined();expect(sw.navigate("/api/token")).toBeUndefined();});
  it("caches successful HTML without caching query strings or redirects",async()=>{const sw=serviceWorker([],vi.fn(async()=>new Response("<html>ok</html>",{headers:{"Content-Type":"text/html"}})) as unknown as typeof fetch);await sw.navigate("/scan");await sw.navigate("/scan?ingest=1&merchant=private");expect(sw.cache.put).toHaveBeenCalledTimes(1);});
  it("handles the Android share-link query using only the cached scan page",async()=>{const sw=serviceWorker(["/scan"]);expect(await (await sw.navigate("/scan?source=share"))?.text()).toBe("<html>/scan</html>");});
});
