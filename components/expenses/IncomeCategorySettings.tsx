"use client";
import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/lib/db/dexie";
import { useI18n } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardHeader, CardTitle, CardContent, CardDescription } from "@/components/ui/card";
import type { CategoryRecord } from "@/lib/types/expense";

export function IncomeCategorySettings() {
  const {lang}=useI18n();
  const categories=useLiveQuery(()=>db.categories.filter(c=>c.kind==="income").toArray(),[]) ?? [];
  const [name,setName]=useState("");
  const [editing,setEditing]=useState<string|null>(null);
  const [error,setError]=useState("");
  const save=async()=>{
    const value=name.trim();
    if(!value || value.length>60) return;
    if(categories.some(c=>c.id!==editing && !c.archived && c.name.toLowerCase()===value.toLowerCase())) {
      setError(lang==="en"?"Category already exists.":"分类已存在。"); return;
    }
    try {
      if(editing) await db.categories.update(editing,{name:value,name_en:value});
      else await db.categories.put({id:`income-custom:${crypto.randomUUID()}:${encodeURIComponent(value)}`,ledger_id:"local-default",parent_id:null,key:"other",name:value,name_en:value,kind:"income",color:"#059669",is_builtin:false});
      setName("");setEditing(null);setError("");
    } catch {setError(lang==="en"?"Could not save category.":"分类保存失败。");}
  };
  const archive=async(c:CategoryRecord)=>{
    try {await db.categories.update(c.id,{archived:!c.archived});}
    catch {setError(lang==="en"?"Could not update category.":"分类更新失败。");}
  };
  return <Card className="shadow-none" id="income-categories">
    <CardHeader><CardTitle className="text-base">{lang==="en"?"Income categories":"收入分类"}</CardTitle>
      <CardDescription>{lang==="en"?"Customize income categories. Archived categories remain on historical entries.":"管理独立收入分类；归档不会改变历史账目。"}</CardDescription></CardHeader>
    <CardContent className="space-y-3">
      <div className="divide-y divide-border">{categories.map(c=><div key={c.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
        <span className={c.archived?"text-muted-foreground line-through":"flex-1"}>{lang==="en"?c.name_en:c.name}</span>
        {!c.is_builtin && <Button variant="ghost" size="sm" onClick={()=>{setEditing(c.id);setName(lang==="en"?c.name_en:c.name);}}>{lang==="en"?"Rename":"修改"}</Button>}
        {!c.is_builtin && <Button variant="outline" size="sm" onClick={()=>void archive(c)}>{c.archived?(lang==="en"?"Restore":"恢复"):(lang==="en"?"Archive":"归档")}</Button>}
      </div>)}</div>
      <div className="flex items-center gap-2"><Input value={name} maxLength={60} onChange={e=>setName(e.target.value)} placeholder={lang==="en"?"New income category":"新增收入分类"} />
        <Button onClick={()=>void save()} disabled={!name.trim()}>{editing?(lang==="en"?"Save":"保存"):(lang==="en"?"Add":"添加")}</Button>
        {editing && <Button variant="ghost" onClick={()=>{setEditing(null);setName("");}}>{lang==="en"?"Cancel":"取消"}</Button>}
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </CardContent>
  </Card>;
}
