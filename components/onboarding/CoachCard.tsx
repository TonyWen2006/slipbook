"use client";

import React from "react";
import { CheckCircle2, Circle, X } from "lucide-react";
import { dismissTaskCoach, type TaskId } from "@/lib/onboarding";
import { useI18n } from "@/lib/i18n";

export function CoachCard({
  task,
  when,
  title,
  children,
}: {
  task: TaskId;
  when: boolean;
  title?: string;
  children: React.ReactNode;
}) {
  const { lang } = useI18n();
  if (!when) return null;

  return (
    <div className="rounded-xl border border-foreground/15 bg-secondary/50 p-4 text-xs space-y-2 relative">
      <div className="flex items-start justify-between gap-3">
        {title && <p className="font-semibold text-sm text-foreground">{title}</p>}
        <button
          type="button"
          onClick={() => dismissTaskCoach(task)}
          aria-label={lang === "en" ? "Dismiss tip" : "关闭提示"}
          className="ml-auto inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground shrink-0"
        >
          <span>{lang === "en" ? "Hide" : "不再显示"}</span>
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <div>{children}</div>
    </div>
  );
}

export interface ChecklistItem {
  label: string;
  done: boolean;
  action?: React.ReactNode;
}

export function TaskChecklist({
  task,
  when,
  title,
  items,
}: {
  task: TaskId;
  when: boolean;
  title: string;
  items: ChecklistItem[];
}) {
  const doneCount = items.filter((i) => i.done).length;
  return (
    <CoachCard task={task} when={when} title={`${title}  (${doneCount} / ${items.length})`}>
      <ol className="space-y-2 pt-1">
        {items.map((item, idx) => (
          <li key={idx} className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {item.done ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
              ) : (
                <Circle className="h-4 w-4 text-muted-foreground shrink-0" />
              )}
              <span
                className={
                  item.done
                    ? "line-through text-muted-foreground"
                    : "text-foreground"
                }
              >
                {idx + 1}. {item.label}
              </span>
            </div>
            {item.action && <div className="shrink-0">{item.action}</div>}
          </li>
        ))}
      </ol>
    </CoachCard>
  );
}
