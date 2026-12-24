import { z } from "zod";
import { CURRENCIES, EXPENSE_CATEGORIES, type Expense, type Currency, type BudgetRecord } from "@/lib/types/expense";
import { netReportingAmount, reportingAmount, summarizeCashFlow } from "@/lib/ledger-money";
import { localDateISO } from "@/lib/spending-trends";
import { computeBudgetForecast } from "@/lib/budget-forecast";
import { detectSubscriptions, upcomingSubscriptions } from "@/lib/subscriptions";
import { convertAmount } from "@/lib/exchange-rates";

const date = z.iso.date();
export const AssistantPlanSchema = z.object({
  intent: z.enum(["summary", "transactions", "trend", "anomalies", "budget", "report", "advice"]),
  type: z.enum(["all", "spending", "expense", "income", "refund", "transfer"]).default("all"),
  dateFrom: date.nullable(), dateTo: date.nullable(),
  category: z.enum(EXPENSE_CATEGORIES).nullable().default(null),
  merchant: z.string().trim().min(1).max(100).nullable().default(null),
  keyword: z.string().trim().min(1).max(100).nullable().default(null),
  sortBy: z.enum(["date_desc", "amount_desc", "amount_asc"]).default("date_desc"),
  limit: z.number().int().min(1).max(10).default(5),
}).refine(p => !p.dateFrom || !p.dateTo || p.dateFrom <= p.dateTo);
export type AssistantPlan = z.infer<typeof AssistantPlanSchema>;
const amount = z.number().finite();
const count = z.number().int().nonnegative();
const totals = z.object({income:amount, spending:amount, balance:amount, expense:amount, refund:amount, transfer:amount, count});
export const AssistantStatsSchema = z.object({
  currency:z.enum(CURRENCIES), scope:z.object({intent:z.enum(["summary","transactions","trend","anomalies","budget","report","advice"]), type:z.string().max(15), from:date.nullable(), to:date, category:z.enum(EXPENSE_CATEGORIES).nullable()}),
  totals, comparison:z.object({from:date,to:date,totals}).nullable(),
  categories:z.array(z.object({category:z.enum(EXPENSE_CATEGORIES),spending:amount})).max(8),
  budget:z.object({limit:amount,spent:amount,remaining:amount,projected:amount,reserved:amount,daily:amount,risk:z.enum(["low","medium","high"])}).nullable(),
  anomalies:z.object({sample:count,large:count,duplicates:count}),
  details:z.array(z.object({merchant:z.string().max(150),date,amount,currency:z.enum(CURRENCIES),type:z.enum(["expense","income","refund","transfer"])})).max(10),
});
export type AssistantStats = z.infer<typeof AssistantStatsSchema>;

export function localPlan(q:string,prev?:AssistantPlan,now=new Date()):AssistantPlan|null {
  const s=q.trim().toLowerCase();
  const m=now.getMonth(),y=now.getFullYear(),today=localDateISO(now);
  const last=/上个?月|上個?月|last month/.test(s), current=/本月|这个月|這個月|this month/.test(s);
  const follow=/^(?:\u90a3(?:\u4e48|\u9ebc)?\s*|and |what about |how about )(?:\u4e0a\u4e2a?\u6708|\u4e0a\u500b?\u6708|\u672c\u6708|\u8fd9\u4e2a\u6708|\u9019\u500b\u6708|last month|this month)(?:\u5462|\s*)[?\uff1f]?$/.test(s);
  const exact=s.match(/\d{4}-\d{2}-\d{2}/g);
  if(exact || /昨天|上周|上週|last week|yesterday|最近\s*\d|last \d|今年|去年|year|\d+月/.test(s)) return null;
  const shortcut=/^(?:(?:\u672c\u6708|\u8fd9\u4e2a\u6708|\u9019\u500b\u6708|\u4e0a\u4e2a\u6708|\u4e0a\u500b\u6708|this month |last month )?\s*(?:\u6d88\u8d39\u8d8b\u52bf|\u5f02\u5e38\u6d88\u8d39|\u9884\u7b97\u9884\u8b66|\u6708\u5ea6\u62a5\u544a|\u9884\u7b97\u5efa\u8bae|\u6700\u5927\u4e00\u7b14\u652f\u51fa|spending trend|unusual spending|budget alert|monthly report|budget advice|largest expense|what was my largest single expense))[?\uff1f]?$/i.test(s);
  if(!shortcut && !follow && /trend|anomal|duplicate|unusual|advice|suggest|budget|report|largest|biggest|\u8d8b\u52bf|\u5f02\u5e38|\u5efa\u8bae|\u9884\u7b97|\u62a5\u544a|\u6700\u5927/.test(s)) return null;
  const p:AssistantPlan={intent:"summary",type:"all",dateFrom:localDateISO(new Date(y,m,1)),dateTo:today,category:null,merchant:null,keyword:null,sortBy:"date_desc",limit:5};
  if(follow && prev) Object.assign(p,prev);
  if(last){p.dateFrom=localDateISO(new Date(y,m-1,1));p.dateTo=localDateISO(new Date(y,m,0));}
  else if(current){p.dateFrom=localDateISO(new Date(y,m,1));p.dateTo=today;}
  if(/全部|历史|歷史|all time|ever/.test(s)){p.dateFrom=null;p.dateTo=today;}
  if(/趋势|趨勢|trend|环比|環比/.test(s)) p.intent="trend";
  else if(/异常|異常|重复|重複|anomal|duplicate|unusual/.test(s)) p.intent="anomalies";
  else if(/建议|建議|advice|suggest|省钱|省錢/.test(s)) p.intent="advice";
  else if(/预算|預算|budget/.test(s)) p.intent="budget";
  else if(/报告|報告|report/.test(s)) p.intent="report";
  else if(/最大|最高|largest|biggest|最贵|最貴/.test(s)){p.intent="transactions";p.type="expense";p.sortBy="amount_desc";p.limit=1;if(!last&&!current)p.dateFrom=null;}
  else if(!follow && !/^(本月|这个月|這個月|上个月|上個月|全部|历史|歷史|this month|last month|all time)?\s*(收入[和与與、]?支出|收支|收入|支出|消费|消費|退款|转账|轉帳|income and (spending|expenses)|income|spending|expenses|refunds|transfers)(总额|總額|统计|統計|多少|多少钱|多少錢|情况|情況|汇总|匯總|\s*(this month|last month|total))?[？?]?$/.test(s)) return null;
  if(/收入|income/.test(s) && !/支出|spending|expenses|收支/.test(s)) p.type="income";
  else if(/退款|refund/.test(s))p.type="refund";
  else if(/转账|轉帳|transfer/.test(s))p.type="transfer";
  else if(/支出|消费|消費|spending|expense/.test(s)&& !/收入|income|收支/.test(s)&&p.intent==="summary")p.type="spending";
  return p;
}
export function explicitDetails(q:string,p:AssistantPlan):boolean {
  return /明细|明細|哪[一几幾]?[笔筆家]|最大|最高|最贵|最貴|列表|逐笔|逐筆|largest|biggest|which|list|details|transactions/i.test(q) || (p.merchant!==null && q.toLowerCase().includes(p.merchant.toLowerCase()));
}
const round=(x:number)=>Number(x.toFixed(2));
export function analyzeAssistant(all:Expense[],p:AssistantPlan,currency:Currency,rates:Record<string,number>,budgets:BudgetRecord[],detailsAllowed:boolean,now=new Date()) {
  const today=localDateISO(now), to=p.dateTo && p.dateTo<today?p.dateTo:today;
  const active=all.filter(e=>e.status==="confirmed"&&!e.is_deleted&&e.transaction_date<=today&&Number.isFinite(e.total_amount));
  const eligible=active.filter(e=>{
    const t=e.type??"expense";
    if(p.type!=="all" && (p.type==="spending"?!["expense","refund"].includes(t):t!==p.type))return false;
    if(p.category&&e.category!==p.category)return false;
    if(p.merchant&&!e.merchant_name.toLowerCase().includes(p.merchant.toLowerCase()))return false;
    if(p.keyword&&![e.merchant_name,e.notes,...e.tags,...e.items.map(i=>i.name)].some(v=>v.toLowerCase().includes(p.keyword!.toLowerCase())))return false;
    return true;
  });
  const range=(list:Expense[],from:string|null,end:string)=>list.filter(e=>(!from||e.transaction_date>=from)&&e.transaction_date<=end);
  const summarize=(list:Expense[])=>{
    const sum=(t:string)=>round(list.filter(e=>(e.type??"expense")===t).reduce((n,e)=>n+reportingAmount(e,currency,rates),0));
    return {...summarizeCashFlow(list,currency,rates),expense:sum("expense"),refund:sum("refund"),transfer:sum("transfer"),count:list.length};
  };
  const matched=range(eligible,p.dateFrom,to);
  const sorted=[...matched].sort((a,b)=>p.sortBy==="date_desc"?b.transaction_date.localeCompare(a.transaction_date):(p.sortBy==="amount_desc"?-1:1)*(reportingAmount(a,currency,rates)-reportingAmount(b,currency,rates)));
  let comparison:AssistantStats["comparison"]=null;
  if(p.dateFrom&&p.dateFrom<=to){const start=new Date(p.dateFrom+"T12:00:00"),end=new Date(to+"T12:00:00");const days=Math.round((end.getTime()-start.getTime())/86400000)+1;
    const prevEnd=new Date(start);prevEnd.setDate(prevEnd.getDate()-1);const prevStart=new Date(start);prevStart.setDate(prevStart.getDate()-days);
    comparison={from:localDateISO(prevStart),to:localDateISO(prevEnd),totals:summarize(range(eligible,localDateISO(prevStart),localDateISO(prevEnd)))};
  }
  const categories=EXPENSE_CATEGORIES.map(category=>({category,spending:round(matched.filter(e=>e.category===category).reduce((n,e)=>n+netReportingAmount(e,currency,rates),0))})).filter(c=>c.spending!==0).sort((a,b)=>b.spending-a.spending);
  const expenses=matched.filter(e=>(e.type??"expense")==="expense");
  const values=expenses.map(e=>reportingAmount(e,currency,rates)).sort((a,b)=>a-b);const median=values.length?(values[Math.floor((values.length-1)/2)]+values[Math.floor(values.length/2)])/2:0;
  const large=values.length>=4&&median>0?expenses.filter(e=>reportingAmount(e,currency,rates)>=median*3):[];
  const groups=new Map<string,Expense[]>();for(const e of expenses){const k=JSON.stringify([e.transaction_date,e.currency,e.total_amount,e.merchant_name.trim().toLowerCase(),e.account_id]);groups.set(k,[...(groups.get(k)??[]),e]);}
  const duplicates=[...groups.values()].filter(g=>g.length>1).flat();
  const monthStart=localDateISO(new Date(now.getFullYear(),now.getMonth(),1)),monthEnd=localDateISO(new Date(now.getFullYear(),now.getMonth()+1,0));
  const configured=budgets.find(b=>b.category==="total"&&b.monthly_limit>0);let budget:AssistantStats["budget"]=null;
  if(configured){const previous=range(active,localDateISO(new Date(now.getFullYear(),now.getMonth()-1,1)),localDateISO(new Date(now.getFullYear(),now.getMonth(),0)));
    const upcoming=upcomingSubscriptions(detectSubscriptions(active,today),today,monthEnd).reduce((n,s)=>n+convertAmount(s.average_amount,s.currency,currency,rates),0);
    const f=computeBudgetForecast({monthlyLimit:convertAmount(configured.monthly_limit,configured.currency,currency,rates),spentThisMonth:summarize(range(active,monthStart,today)).spending,previousMonthSpent:previous.length?summarize(previous).spending:undefined,rolloverEnabled:configured.rollover,upcomingCharges:upcoming,now});
    budget={limit:f.effectiveBudget,spent:f.spentSoFar,remaining:f.remainingBudget,projected:f.projectedMonthEnd,reserved:f.upcomingReserved,daily:f.safeDailySpendToday,risk:f.riskLevel};
  }
  const detailRows=p.intent==="anomalies"?[...new Map([...large,...duplicates].map(e=>[e.id,e])).values()].slice(0,p.limit):sorted.slice(0,p.limit);
  const stats:AssistantStats={currency,scope:{intent:p.intent,type:p.type,from:p.dateFrom,to,category:p.category},totals:summarize(matched),comparison,categories,budget:p.intent==="budget"||p.intent==="advice"?budget:null,anomalies:{sample:expenses.length,large:large.length,duplicates:duplicates.length},details:detailsAllowed?detailRows.map(e=>({merchant:e.merchant_name.slice(0,150),date:e.transaction_date,amount:e.total_amount,currency:e.currency,type:e.type??"expense"})):[]};
  return {stats,localRows: detailsAllowed||p.intent==="anomalies"?detailRows:[]};
}
