"use client";

import { useState, useRef } from "react";
import { Send, MessageSquareText, Loader2, ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { db } from "@/lib/db/dexie";
import { fetchAiEndpoint } from "@/lib/api-client";
import { AssistantPlanSchema, analyzeAssistant, localPlan, explicitDetails, type AssistantPlan, type AssistantStats } from "@/lib/assistant-analytics";
import { formatMoney, type Expense } from "@/lib/types/expense";
import { useI18n } from "@/lib/i18n";
import { useLocalApp } from "@/lib/local-mode";
import { cn } from "@/lib/utils";

type Message = {id:string;role:"user"|"assistant";content:string;stats?:AssistantStats;rows?:Expense[]};

export default function AssistantPage(){
  const {activeLedgerId,userId}=useLocalApp();
  return <LedgerAssistant key={JSON.stringify([userId,activeLedgerId])}/>;
}

function LedgerAssistant(){
  const {lang,t}=useI18n();
  const en=lang==="en";
  const {primaryCurrency,rates,isOnline,activeLedgerId,userId}=useLocalApp();
  const [messages,setMessages]=useState<Message[]>([]);
  const [input,setInput]=useState("");
  const [loading,setLoading]=useState(false);
  const lastPlan=useRef<AssistantPlan|undefined>(undefined);
  const busy=useRef(false);
  const suggestions=en?["This month income and spending","Spending trend","Unusual spending","Budget alert","Monthly report","Budget advice"]:["本月收入支出","消费趋势","异常消费","预算预警","月度报告","预算建议"];
  const ask=async(question:string)=>{
    const q=question.trim();
    if(!q||busy.current)return;
    busy.current=true;setLoading(true);setInput("");
    setMessages(m=>[...m,{id:crypto.randomUUID(),role:"user",content:q}]);
    try{
      let p=localPlan(q,lastPlan.current);
      if(!p){
        if(!isOnline)throw new Error(en?"Offline: try a simple monthly summary or trend.":"当前离线，请尝试本月收支、消费趋势等简单查询。");
        const res=await fetchAiEndpoint("/api/ai/chat",{mode:"plan",question:q,lang,previousPlan:lastPlan.current});
        const json=await res.json();
        if(!res.ok||!json.success)throw new Error(en?"Unable to understand this query. Try a simpler question.":"暂时无法理解该查询，请尝试更明确的问题。");
        p=AssistantPlanSchema.parse(json.filter);
      }
      lastPlan.current=p;
      const all=await db.expenses.filter(e=>(e.user_id==="local"||e.user_id===userId)&&(e.ledger_id||"local-default")===activeLedgerId).toArray();
      const budgets=await db.budgets.toArray();
      const allowDetails=explicitDetails(q,p);
      const {stats,localRows}=analyzeAssistant(all,p,primaryCurrency,rates,budgets,allowDetails);
      let content=en?"Calculated locally from confirmed records.":"已根据本地已确认账单精确计算。";
      if(p.intent==="budget"||p.intent==="advice")content+=en?" Budget figures refer to the current month.":" 预算数据以本月为准。";
      if(p.intent==="anomalies")content+=en?" Flags are review candidates, not proof of fraud or duplicates.":" 异常仅为待核查线索，不代表欺诈或实际重复。";
      if(p.intent==="transactions"&&!allowDetails)content+=en?" Ask explicitly for transaction details to display them.":" 如需查看逐笔账单，请明确询问明细。";
      if(isOnline && ["trend","anomalies","budget","report","advice"].includes(p.intent)){
        try{
          const res=await fetchAiEndpoint("/api/ai/chat",{mode:"answer",question:q,lang,stats});
          const json=await res.json();
          if(res.ok&&json.success&&json.reply)content+="\n\n"+json.reply;
          else content+=en?" AI explanation unavailable; the local results are shown below.":" AI 解读暂不可用，下方本地结果仍然有效。";
        }catch{content+=en?" AI explanation unavailable.":" AI 解读暂不可用。";}
      }
      setMessages(m=>[...m,{id:crypto.randomUUID(),role:"assistant",content,stats,rows:localRows}]);
    }catch(e){setMessages(m=>[...m,{id:crypto.randomUUID(),role:"assistant",content:e instanceof Error?e.message:(en?"Query failed.":"查询失败。")}]);}
    finally{busy.current=false;setLoading(false);}
  };
  const money=(v:number,c=primaryCurrency)=>formatMoney(v,c);
  const typeNames={expense:en?"Expense":"支出",income:en?"Income":"收入",refund:en?"Refund":"退款",transfer:en?"Transfer":"转账"};
  return <div className="mx-auto max-w-2xl space-y-6">
    <div className="flex items-start justify-between gap-3">
      <div className="flex items-center gap-2.5"><span className="flex h-9 w-9 items-center justify-center rounded-xl bg-secondary"><MessageSquareText className="h-4 w-4"/></span><div><h1 className="text-2xl font-semibold tracking-tight">{en?"Ledger assistant":"账单助手"}</h1><p className="text-xs text-muted-foreground">{en?"Local calculations first. AI receives summaries by default.":"本地精确计算优先，AI 默认仅接收汇总。"}</p></div></div>
      {messages.length>0&&<Button variant="outline" size="sm" disabled={loading} onClick={()=>{setMessages([]);lastPlan.current=undefined;}}>{en?"Clear":"清空"}</Button>}
    </div>
    {messages.length===0&&<div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">{suggestions.map(s=><button key={s} onClick={()=>void ask(s)} className="rounded-2xl border bg-card p-3.5 text-left text-sm hover:bg-secondary/40 flex justify-between items-center gap-2">{s}<ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground"/></button>)}</div>}
    <div className="space-y-4">{messages.map(m=><div key={m.id} className={cn("space-y-2",m.role==="user"&&"flex justify-end")}>
      <div className={cn("rounded-2xl px-4 py-3 text-sm whitespace-pre-wrap leading-relaxed",m.role==="user"?"bg-primary text-primary-foreground max-w-[88%]":"border bg-card")}>{m.content}</div>
      {m.stats&&<div className="rounded-2xl border bg-card p-4 space-y-3 text-sm">
        <p className="text-xs text-muted-foreground">{m.stats.scope.from??(en?"All history":"全部历史")} – {m.stats.scope.to} · {m.stats.totals.count} {en?"records":"笔账单"} · {m.stats.currency}</p>
        <div className="grid grid-cols-2 gap-3">{[
          [en?"Income":"收入",m.stats.totals.income],
          [en?"Net spending":"净支出",m.stats.totals.spending],
          [en?"Refunds":"退款",m.stats.totals.refund],
          [en?"Transfers (not income/spending)":"转账（不计收支）",m.stats.totals.transfer],
          ...(m.stats.scope.type==="all"?[[en?"Net cash flow":"净现金流",m.stats.totals.balance]]:[]),
        ].map(([label,value])=><div key={String(label)}><div className="text-xs text-muted-foreground">{label}</div><div className="font-semibold tabular-nums">{money(Number(value),m.stats!.currency)}</div></div>)}</div>
        {["trend","report","advice"].includes(m.stats.scope.intent)&&m.stats.comparison&&<div className="border-t pt-3"><div className="text-xs text-muted-foreground">{en?"Previous equal-length period":"上一等长周期"} {m.stats.comparison.from} – {m.stats.comparison.to}</div><div>{en?"Net spending":"净支出"} {money(m.stats.comparison.totals.spending,m.stats.currency)} · {en?"Income":"收入"} {money(m.stats.comparison.totals.income,m.stats.currency)}</div></div>}
        {m.stats.categories.length>0&&<div className="border-t pt-3 space-y-1">{m.stats.categories.slice(0,5).map(c=><div key={c.category} className="flex justify-between"><span>{t.categories[c.category]}</span><span className="tabular-nums">{money(c.spending,m.stats!.currency)}</span></div>)}</div>}
        {m.stats.scope.intent==="anomalies"&&<div className="border-t pt-3">{en?"Large expense candidates / potential duplicate rows":"大额消费线索 / 疑似重复账单"}: {m.stats.anomalies.large} / {m.stats.anomalies.duplicates} <span className="text-xs text-muted-foreground">({en?"sample":"样本"}: {m.stats.anomalies.sample})</span></div>}
        {["budget","advice"].includes(m.stats.scope.intent)&&<div className="border-t pt-3 space-y-1">{m.stats.budget?<>
          <div>{en?"Monthly budget":"本月预算"} {money(m.stats.budget.limit,m.stats.currency)}</div><div>{en?"Remaining":"剩余预算"} {money(m.stats.budget.remaining,m.stats.currency)}</div><div>{en?"Estimated month end":"预计月末支出"} {money(m.stats.budget.projected,m.stats.currency)}</div><div>{en?"Estimated recurring reserve":"预计预留订阅"} {money(m.stats.budget.reserved,m.stats.currency)}</div><div>{en?"Estimated daily allowance":"预计每日可用预算"} {money(m.stats.budget.daily,m.stats.currency)}</div>
        </>:<span>{en?"Set an overall budget first.":"尚未设置总预算，请先在预算中设置。"}</span>}</div>}
      </div>}
      {m.rows?.map(e=><div key={e.id} className="flex items-center justify-between gap-2 rounded-xl border bg-card p-3 text-xs"><div className="min-w-0"><div className="truncate font-medium">{e.merchant_name}</div><span className="text-muted-foreground">{e.transaction_date} · {typeNames[e.type??"expense"]}</span></div><span className="font-semibold tabular-nums">{money(e.total_amount,e.currency)}</span></div>)}
    </div>)}
    {loading&&<div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin"/>{en?"Analyzing records…":"正在分析账单…"}</div>}</div>
    <form onSubmit={e=>{e.preventDefault();void ask(input);}} className="flex items-center gap-2 rounded-2xl border bg-card p-1.5"><Input value={input} maxLength={2000} onChange={e=>setInput(e.target.value)} disabled={loading} placeholder={en?"Ask about your ledger…":"询问你的账单…"} className="h-10 flex-1 border-0 shadow-none"/><Button type="submit" disabled={loading||!input.trim()} aria-label={en?"Send":"发送"} className="h-10 w-10 rounded-xl p-0"><Send className="h-4 w-4"/></Button></form>
  </div>;
}
