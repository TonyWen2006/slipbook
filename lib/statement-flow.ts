import type { Account, Currency, Expense, ReceiptExtractionResult, TransactionType } from "@/lib/types/expense";
export type StatementDirection = "in" | "out" | "unknown";
export type AccountHint = "octopus" | "alipay" | "wechat" | "bank" | "credit" | "cash" | "unknown";
type Row = {type?:TransactionType;account_id?:string;to_account_id?:string|null;merchant_name:string;currency:Currency;transaction_date:string;total_amount:number;statement_direction?:StatementDirection;statement_account_id?:string};
const nameKey=(v:string)=>v.normalize("NFKC").trim().toLowerCase().replace(/[\s\p{P}]+/gu,"");

function hintMatches(hint:AccountHint,a:Account):boolean {
  if(hint==="octopus") return a.id==="acc-octopus" || /octopus|八达通|八達通/i.test(a.name);
  if(hint==="alipay") return a.id==="acc-alipay" || /alipay|支付宝|支付寶/i.test(a.name);
  if(hint==="wechat") return a.id==="acc-wechat" || /wechat|微信/i.test(a.name);
  return hint!=="unknown" && a.type===hint;
}
export function resolveStatementAccount(items:Pick<ReceiptExtractionResult,"statement_account"|"merchant_name">[],accounts:Account[]):string|undefined {
  const hints=[...new Set(items.map(i=>i.statement_account).filter((x):x is AccountHint=>!!x && x!=="unknown"))];
  // A generic Octopus transfer line alone can also appear on a bank statement.
  // Only consistent account evidence from the document is used automatically.
  if(hints.length!==1) return undefined;
  const matches=accounts.filter(a=>!a.archived && hintMatches(hints[0],a));
  return matches.length===1?matches[0].id:undefined;
}
export function preferredCounterparty(statementId:string,direction:StatementDirection,merchant:string,currency:Currency,history:Expense[],accounts:Account[]):string|undefined {
  if(direction==="unknown") return undefined;
  const valid=new Set(accounts.filter(a=>!a.archived).map(a=>a.id));
  const matches=history.filter(e=>e.type==="transfer" && e.status==="confirmed" && !e.is_deleted && e.currency===currency &&
    nameKey(e.merchant_name)===nameKey(merchant) && (direction==="in"?e.to_account_id===statementId:e.account_id===statementId));
  const counts=new Map<string,number>();
  for(const e of matches){const other=direction==="in"?e.account_id:e.to_account_id;if(other && other!==statementId && valid.has(other)) counts.set(other,(counts.get(other)??0)+1);}
  const ranked=[...counts.entries()].sort((a,b)=>b[1]-a[1]);
  return ranked.length && (ranked.length===1 || ranked[0][1]>ranked[1][1]) ? ranked[0][0]:undefined;
}
export function resolveTransferAccounts(statementId:string|undefined,direction:StatementDirection,counterparty?:string):{account_id?:string;to_account_id?:string|null} {
  const other=counterparty!==statementId?counterparty:undefined;
  if(!statementId || direction==="unknown") return {account_id:undefined,to_account_id:null};
  return direction==="in"?{account_id:other,to_account_id:statementId}:{account_id:statementId,to_account_id:other??null};
}
export function applyStatementAccount<T extends Row>(row:T,statementId:string|undefined,history:Expense[],accounts:Account[]):T & {account_id?:string;to_account_id?:string|null;statement_account_id?:string} {
  const direction=row.statement_direction??"unknown";
  return {...row,statement_account_id:statementId,...(row.type==="transfer"
    ? resolveTransferAccounts(statementId,direction,statementId?preferredCounterparty(statementId,direction,row.merchant_name,row.currency,history,accounts):undefined)
    : {account_id:statementId??row.account_id,to_account_id:null})};
}
export function existingTransferMatches(row:Row,history:Expense[]):Expense[] {
  if(row.type!=="transfer"||!row.account_id||!row.to_account_id) return [];
  return history.filter(e=>!e.is_deleted&&e.status==="confirmed"&&e.type==="transfer"&&e.account_id===row.account_id&&e.to_account_id===row.to_account_id&&
    e.transaction_date===row.transaction_date&&e.currency===row.currency&&Math.round(e.total_amount*100)===Math.round(row.total_amount*100));
}
export function summarizeBillRows(rows:Row[],statementId?:string) {
  const map=new Map<Currency,{expense:number;income:number;refund:number;transferIn:number;transferOut:number;unresolvedTransfer:number;net:number;accountNet:number}>();
  for(const row of rows){
    const r=map.get(row.currency)??{expense:0,income:0,refund:0,transferIn:0,transferOut:0,unresolvedTransfer:0,net:0,accountNet:0};
    const v=Number.isFinite(row.total_amount)?Math.max(0,row.total_amount):0;
    if(row.type==="transfer"){
      const scope=row.statement_account_id??statementId;
      const dir=scope?(row.to_account_id===scope?"in":row.account_id===scope?"out":row.statement_direction??"unknown"):row.statement_direction??"unknown";
      if(dir==="in"){r.transferIn+=v;r.accountNet+=v;}else if(dir==="out"){r.transferOut+=v;r.accountNet-=v;}else r.unresolvedTransfer+=v;
    }else if(row.type==="income"){r.income+=v;r.net+=v;r.accountNet+=v;}
    else if(row.type==="refund"){r.refund+=v;r.net+=v;r.accountNet+=v;}
    else {r.expense+=v;r.net-=v;r.accountNet-=v;}
    map.set(row.currency,r);
  }
  return [...map.entries()].map(([currency,v])=>({currency,...Object.fromEntries(Object.entries(v).map(([k,n])=>[k,Number(n.toFixed(2))])) as typeof v}));
}
